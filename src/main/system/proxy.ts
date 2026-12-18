// Points the OS's HTTP/HTTPS proxy at Traffy, and back.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { hasCommand, run, runSync } from "./run";

export interface ProxyResult {
  ok: boolean;
  message?: string;
}

/**
 * For development and tests: never touch the real system proxy. `1` refuses to start capture;
 * `dry-run` lets capture turn on and off (for demos and UI tests) without changing anything.
 */
const disabled = () => process.env.TRAFFY_NO_SYSTEM_PROXY === "1" || dryRun();
const dryRun = () => process.env.TRAFFY_NO_SYSTEM_PROXY === "dry-run";

// ---------- macOS ----------

const NETWORKSETUP = "/usr/sbin/networksetup";

async function macServices(): Promise<string[]> {
  const r = await run(NETWORKSETUP, ["-listallnetworkservices"]);
  return r.stdout
    .split("\n")
    .slice(1)
    .filter((s) => s && !s.startsWith("*"));
}

function macServicesSync(): string[] {
  try {
    const out = execFileSync(NETWORKSETUP, ["-listallnetworkservices"], { encoding: "utf8", timeout: 5000 });
    return String(out)
      .split("\n")
      .slice(1)
      .filter((s: string) => s && !s.startsWith("*"));
  } catch {
    return [];
  }
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Runs networksetup directly; if macOS wants admin rights, retries all of it behind one password prompt. */
async function macApply(cmds: string[][]): Promise<ProxyResult> {
  let failed = false;
  for (const c of cmds) {
    const r = await run(NETWORKSETUP, c);
    if (r.code !== 0 || /error/i.test(r.stdout)) {
      failed = true;
      break;
    }
  }
  if (!failed) return { ok: true };
  const script = cmds.map((c) => [NETWORKSETUP, ...c].map(quote).join(" ")).join(" && ");
  const apple = `do shell script "${script.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" with administrator privileges`;
  const r = await run("/usr/bin/osascript", ["-e", apple], 120_000);
  if (r.code === 0) return { ok: true };
  return { ok: false, message: /cancel/i.test(r.stderr) ? "Cancelled." : r.stderr.trim() || "Couldn't change the proxy settings." };
}

async function macStatus(port: number): Promise<boolean> {
  const r = await run("/usr/sbin/scutil", ["--proxy"]);
  const v = (k: string) => r.stdout.match(new RegExp(`\\b${k}\\s*:\\s*(\\S+)`))?.[1];
  const on = (p: "HTTP" | "HTTPS") =>
    v(`${p}Enable`) === "1" && ["127.0.0.1", "localhost"].includes(v(`${p}Proxy`) ?? "") && Number(v(`${p}Port`)) === port;
  return on("HTTP") && on("HTTPS");
}

// ---------- Windows ----------

const INTERNET_SETTINGS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

async function regQuery(name: string): Promise<string | undefined> {
  const r = await run("reg", ["query", INTERNET_SETTINGS, "/v", name]);
  return r.stdout.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)`))?.[1]?.trim();
}

/** Tells WinINet (and so Edge, Chrome and most apps) that the settings changed. */
function winRefresh(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require("koffi");
    const wininet = koffi.load("wininet.dll");
    const set = wininet.func("int __stdcall InternetSetOptionW(void *hInternet, uint32_t dwOption, void *lpBuffer, uint32_t dwBufferLength)");
    set(null, 39, null, 0); // INTERNET_OPTION_SETTINGS_CHANGED
    set(null, 37, null, 0); // INTERNET_OPTION_REFRESH
  } catch {
    /* apps pick the change up on their next start */
  }
}

interface WinBackup {
  ProxyServer?: string;
  ProxyOverride?: string;
}

async function winEnable(port: number, backupFile: string): Promise<ProxyResult> {
  const server = await regQuery("ProxyServer");
  if (server !== `127.0.0.1:${port}`) {
    const backup: WinBackup = { ProxyServer: server, ProxyOverride: await regQuery("ProxyOverride") };
    try {
      fs.writeFileSync(backupFile, JSON.stringify(backup));
    } catch {
      /* best effort */
    }
  }
  const steps: string[][] = [
    ["add", INTERNET_SETTINGS, "/v", "ProxyServer", "/t", "REG_SZ", "/d", `127.0.0.1:${port}`, "/f"],
    ["add", INTERNET_SETTINGS, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", "<local>", "/f"],
    ["add", INTERNET_SETTINGS, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"],
  ];
  for (const s of steps) {
    const r = await run("reg", s);
    if (r.code !== 0) return { ok: false, message: r.stderr.trim() || "Couldn't change the proxy settings." };
  }
  winRefresh();
  return { ok: true };
}

function winDisableSync(backupFile: string): void {
  runSync("reg", ["add", INTERNET_SETTINGS, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"]);
  try {
    const b = JSON.parse(fs.readFileSync(backupFile, "utf8")) as WinBackup;
    if (b.ProxyServer) runSync("reg", ["add", INTERNET_SETTINGS, "/v", "ProxyServer", "/t", "REG_SZ", "/d", b.ProxyServer, "/f"]);
    if (b.ProxyOverride) runSync("reg", ["add", INTERNET_SETTINGS, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", b.ProxyOverride, "/f"]);
    fs.rmSync(backupFile, { force: true });
  } catch {
    /* nothing saved */
  }
  winRefresh();
}

async function winStatus(port: number): Promise<boolean> {
  const enabled = await regQuery("ProxyEnable");
  const server = await regQuery("ProxyServer");
  return enabled === "0x1" && !!server && server.split(";").some((s) => s.replace(/^\w+=/, "") === `127.0.0.1:${port}`);
}

// ---------- Linux (GNOME and compatible desktops) ----------

const gsettings = (...args: string[]) => run("gsettings", args);

async function linuxEnable(port: number): Promise<ProxyResult> {
  const steps = [
    ["set", "org.gnome.system.proxy.http", "host", "127.0.0.1"],
    ["set", "org.gnome.system.proxy.http", "port", String(port)],
    ["set", "org.gnome.system.proxy.https", "host", "127.0.0.1"],
    ["set", "org.gnome.system.proxy.https", "port", String(port)],
    ["set", "org.gnome.system.proxy", "mode", "manual"],
  ];
  for (const s of steps) {
    const r = await gsettings(...s);
    if (r.code !== 0) return { ok: false, message: r.stderr.trim() || "gsettings failed." };
  }
  return { ok: true };
}

async function linuxStatus(port: number): Promise<boolean> {
  const get = async (...a: string[]) => (await gsettings("get", ...a)).stdout.trim().replace(/^'|'$/g, "");
  return (
    (await get("org.gnome.system.proxy", "mode")) === "manual" &&
    (await get("org.gnome.system.proxy.http", "host")) === "127.0.0.1" &&
    Number(await get("org.gnome.system.proxy.http", "port")) === port
  );
}

// ---------- public ----------

export class SystemProxy {
  /** In dry-run mode capture is only pretended, so its on/off state lives here. */
  private dryOn = false;
  private readonly backupFile: string;
  supported = process.platform === "darwin" || process.platform === "win32";
  note?: string;

  constructor(dataDir: string) {
    this.backupFile = path.join(dataDir, "proxy-backup.json");
  }

  async detect(): Promise<void> {
    if (process.platform === "linux") {
      this.supported = await hasCommand("gsettings");
      if (!this.supported) this.note = "Set your desktop's HTTP and HTTPS proxy to 127.0.0.1 and Traffy's port.";
    }
    if (disabled() && !dryRun()) this.note = "System proxy changes are disabled (TRAFFY_NO_SYSTEM_PROXY).";
  }

  async enable(port: number): Promise<ProxyResult> {
    if (dryRun()) {
      this.dryOn = true;
      return { ok: true };
    }
    if (disabled()) return { ok: false, message: this.note };
    switch (process.platform) {
      case "darwin": {
        const cmds = (await macServices()).flatMap((s) => [
          ["-setwebproxy", s, "127.0.0.1", String(port), "off"],
          ["-setsecurewebproxy", s, "127.0.0.1", String(port), "off"],
          ["-setwebproxystate", s, "on"],
          ["-setsecurewebproxystate", s, "on"],
        ]);
        return macApply(cmds);
      }
      case "win32":
        return winEnable(port, this.backupFile);
      default:
        return this.supported ? linuxEnable(port) : { ok: false, message: this.note };
    }
  }

  async disable(): Promise<ProxyResult> {
    this.dryOn = false;
    if (disabled()) return { ok: true };
    switch (process.platform) {
      case "darwin":
        return macApply((await macServices()).flatMap((s) => [["-setwebproxystate", s, "off"], ["-setsecurewebproxystate", s, "off"]]));
      case "win32":
        winDisableSync(this.backupFile);
        return { ok: true };
      default: {
        if (!this.supported) return { ok: true };
        const r = await gsettings("set", "org.gnome.system.proxy", "mode", "none");
        return r.code === 0 ? { ok: true } : { ok: false, message: r.stderr.trim() };
      }
    }
  }

  /** On quit, when there's no time to await. */
  disableSync(): void {
    if (disabled()) return;
    switch (process.platform) {
      case "darwin":
        for (const s of macServicesSync()) {
          runSync(NETWORKSETUP, ["-setwebproxystate", s, "off"]);
          runSync(NETWORKSETUP, ["-setsecurewebproxystate", s, "off"]);
        }
        return;
      case "win32":
        return winDisableSync(this.backupFile);
      default:
        if (this.supported) runSync("gsettings", ["set", "org.gnome.system.proxy", "mode", "none"]);
    }
  }

  /** Whether the OS currently sends HTTP and HTTPS to 127.0.0.1:`port`. */
  async isActive(port: number): Promise<boolean> {
    if (dryRun()) return this.dryOn;
    switch (process.platform) {
      case "darwin":
        return macStatus(port);
      case "win32":
        return winStatus(port);
      default:
        return this.supported ? linuxStatus(port) : false;
    }
  }
}
