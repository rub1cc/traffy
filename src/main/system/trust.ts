// Adds Traffy's root certificate to the OS trust store, checks it, and takes it out again.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CertStatus } from "@shared/types";
import { CA_COMMON_NAME } from "../../engine/ca";
import { hasCommand, run, runElevated, shellQuote } from "./run";

export interface TrustResult {
  ok: boolean;
  message: string;
}

const LOGIN_KEYCHAIN = path.join(os.homedir(), "Library", "Keychains", "login.keychain-db");
const NSS_NICKNAME = CA_COMMON_NAME;
const LINUX_TARGETS = [
  { dir: "/usr/local/share/ca-certificates", file: "traffy-ca.crt", update: "update-ca-certificates" },
  { dir: "/etc/pki/ca-trust/source/anchors", file: "traffy-ca.pem", update: "update-ca-trust extract" },
  { dir: "/etc/ca-certificates/trust-source/anchors", file: "traffy-ca.crt", update: "trust extract-compat" },
];
const NSS_DBS = [path.join(os.homedir(), ".pki", "nssdb"), path.join(os.homedir(), ".local", "share", "pki", "nssdb")];

function sha1Of(pemPath: string): string {
  const pem = fs.readFileSync(pemPath, "utf8");
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64");
  return crypto.createHash("sha1").update(der).digest("hex").toUpperCase();
}

/** SHA-1s of every Traffy root in the macOS keychains. */
async function macKeychainItems(): Promise<string[]> {
  const r = await run("/usr/bin/security", ["find-certificate", "-a", "-c", CA_COMMON_NAME, "-Z"]);
  return [...new Set([...r.stdout.matchAll(/SHA-1 hash:\s*([0-9A-F]{40})/g)].map((m) => m[1]))];
}

async function isTrusted(pemPath: string): Promise<boolean> {
  switch (process.platform) {
    case "darwin":
      return (await run("/usr/bin/security", ["verify-cert", "-c", pemPath, "-p", "ssl", "-L", "-q"])).code === 0;
    case "win32":
      return (await run("certutil", ["-user", "-verifystore", "Root", sha1Of(pemPath)])).code === 0;
    default: {
      const pem = fs.readFileSync(pemPath, "utf8").trim();
      return LINUX_TARGETS.some((t) => {
        try {
          return fs.readFileSync(path.join(t.dir, t.file), "utf8").trim() === pem;
        } catch {
          return false;
        }
      });
    }
  }
}

export async function certStatus(pemPath: string): Promise<CertStatus> {
  try {
    if (await isTrusted(pemPath)) return "trusted";
    if (process.platform === "darwin") return (await macKeychainItems()).length ? "untrusted" : "notInstalled";
    return "notInstalled";
  } catch {
    return "notInstalled";
  }
}

export async function installTrust(pemPath: string): Promise<TrustResult> {
  try {
    switch (process.platform) {
      case "darwin": {
        // The login keychain needs no sudo; macOS asks for the user's password to change trust settings.
        const r = await run(
          "/usr/bin/security",
          ["add-trusted-cert", "-r", "trustRoot", "-p", "ssl", "-p", "basic", "-k", LOGIN_KEYCHAIN, pemPath],
          120_000
        );
        if (await isTrusted(pemPath)) return { ok: true, message: "Certificate installed and trusted." };
        return { ok: false, message: r.stderr.trim() || "The certificate wasn't trusted. Did you cancel the password prompt?" };
      }
      case "win32": {
        // Windows shows its own confirmation dialog for the current-user Root store.
        const r = await run("certutil", ["-user", "-addstore", "Root", pemPath], 120_000);
        if (await isTrusted(pemPath)) return { ok: true, message: "Certificate installed and trusted." };
        return { ok: false, message: r.stdout.trim() || "The certificate wasn't trusted." };
      }
      default:
        await trustLinux(pemPath);
        return { ok: true, message: "Certificate installed and trusted." };
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

async function trustLinux(pemPath: string): Promise<void> {
  let target: (typeof LINUX_TARGETS)[number] | undefined;
  for (const t of LINUX_TARGETS) {
    if (fs.existsSync(t.dir) && (await hasCommand(t.update.split(" ")[0]))) {
      target = t;
      break;
    }
  }
  if (!target) throw new Error(`No supported trust store found. Add ${pemPath} to your system CA bundle manually.`);
  await runElevated(`cp ${shellQuote(pemPath)} ${shellQuote(path.join(target.dir, target.file))} && ${target.update}`);
  // Chrome and Chromium on Linux read the user's NSS database, not the system bundle.
  if (await hasCommand("certutil")) {
    for (const db of NSS_DBS.filter((d) => fs.existsSync(d))) {
      await run("certutil", ["-d", `sql:${db}`, "-D", "-n", NSS_NICKNAME]);
      await run("certutil", ["-d", `sql:${db}`, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", pemPath]);
    }
  }
}

/** Removes every Traffy root (current and regenerated) from the trust store. */
export async function removeTrust(pemPath: string): Promise<TrustResult> {
  try {
    switch (process.platform) {
      case "darwin": {
        const errors: string[] = [];
        for (const sha1 of await macKeychainItems()) {
          const r = await run("/usr/bin/security", ["delete-certificate", "-t", "-Z", sha1], 120_000);
          if (r.code !== 0) errors.push(r.stderr.trim());
        }
        // Trust can outlive the keychain item (e.g. deleted by hand in Keychain Access).
        if (fs.existsSync(pemPath) && (await isTrusted(pemPath))) {
          const r = await run("/usr/bin/security", ["remove-trusted-cert", pemPath], 120_000);
          if (r.code !== 0) errors.push(r.stderr.trim());
        }
        const left = (await macKeychainItems()).length;
        if (left === 0 && !(fs.existsSync(pemPath) && (await isTrusted(pemPath)))) {
          return { ok: true, message: "Traffy's certificate is gone from your keychain." };
        }
        const detail = errors.find(Boolean);
        return {
          ok: false,
          message: `${left} certificate(s) couldn't be removed${detail ? ` (${detail})` : ""}. You can delete "${CA_COMMON_NAME}" in Keychain Access.`,
        };
      }
      case "win32": {
        // Windows confirms each deletion from the Root store; removing by name also covers regenerated roots.
        await run("certutil", ["-user", "-delstore", "Root", CA_COMMON_NAME], 120_000);
        if (fs.existsSync(pemPath) && (await isTrusted(pemPath))) {
          return { ok: false, message: "The certificate is still trusted. The removal was cancelled." };
        }
        return { ok: true, message: "Traffy's certificate was removed." };
      }
      default: {
        const installed = LINUX_TARGETS.filter((t) => fs.existsSync(path.join(t.dir, t.file)));
        if (installed.length) {
          const steps = installed.map((t) => `rm -f ${shellQuote(path.join(t.dir, t.file))}`);
          for (const t of installed) {
            if (await hasCommand(t.update.split(" ")[0])) steps.push(t.update === "update-ca-certificates" ? "update-ca-certificates --fresh" : t.update);
          }
          await runElevated(steps.join(" && "));
        }
        if (await hasCommand("certutil")) {
          for (const db of NSS_DBS.filter((d) => fs.existsSync(d))) await run("certutil", ["-d", `sql:${db}`, "-D", "-n", NSS_NICKNAME]);
        }
        return { ok: true, message: "Traffy's certificate was removed." };
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
