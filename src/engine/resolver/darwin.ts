import { execFileSync } from "node:child_process";
import * as path from "node:path";
import type { AppIdentity } from "@shared/types";
import { loadKoffi } from "./ffi";
import type { Scanner } from "./scanner";

// Offsets from <sys/proc_info.h> (checked with offsetof on arm64 and x86_64; the layout is fixed).
const PROC_PIDLISTFDS = 1;
const PROC_PIDFDSOCKETINFO = 3;
const PROX_FDTYPE_SOCKET = 2;
const SOCKINFO_TCP = 2;
const SOCKET_FDINFO_SIZE = 792;
const SOI_KIND = 256;
const INSI_FPORT = 264;
const INSI_LPORT = 268;

type Fn = (...args: unknown[]) => number;

interface LibProc {
  listAllPids: Fn;
  pidInfo: Fn;
  pidFdInfo: Fn;
  pidPath: Fn;
  responsible?: Fn;
}

function loadLibProc(): LibProc | null {
  try {
    const koffi = loadKoffi();
    if (!koffi) return null;
    const lib = koffi.load("/usr/lib/libSystem.B.dylib");
    const out: LibProc = {
      listAllPids: lib.func("int proc_listallpids(void *buffer, int buffersize)"),
      pidInfo: lib.func("int proc_pidinfo(int pid, int flavor, uint64_t arg, void *buffer, int buffersize)"),
      pidFdInfo: lib.func("int proc_pidfdinfo(int pid, int fd, int flavor, void *buffer, int buffersize)"),
      pidPath: lib.func("int proc_pidpath(int pid, void *buffer, uint32_t buffersize)"),
    };
    try {
      out.responsible = lib.func("int responsibility_get_pid_responsible_for_pid(int pid)");
    } catch {
      /* private API; optional */
    }
    return out;
  } catch {
    return null;
  }
}

/** Outermost `.app` in the path, so helper apps group under their parent app. */
function bundleRoot(exe: string): string | null {
  const i = exe.indexOf(".app/");
  return i < 0 ? null : exe.slice(0, i + 4);
}

function readPlist(file: string): Record<string, unknown> {
  try {
    return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8", timeout: 3000 }));
  } catch {
    // Plists with <data> or <date> can't become JSON; read the keys we need one by one.
    const out: Record<string, unknown> = {};
    for (const key of ["CFBundleDisplayName", "CFBundleName", "CFBundleIdentifier"]) {
      try {
        out[key] = execFileSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", file], {
          encoding: "utf8",
          timeout: 3000,
        }).trim();
      } catch {
        /* missing key */
      }
    }
    return out;
  }
}

export function createDarwinScanner(): Scanner {
  const lib = loadLibProc();
  const me = process.pid;
  const identities = new Map<string, AppIdentity>();
  const pathBuf = Buffer.alloc(4096);

  const exePath = (pid: number): string | null => {
    if (lib) {
      const n = lib.pidPath(pid, pathBuf, pathBuf.length);
      return n > 0 ? pathBuf.toString("utf8", 0, n) : null;
    }
    try {
      return execFileSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
    } catch {
      return null;
    }
  };

  const scanLibProc = (proxyPort: number): Map<number, number> => {
    const map = new Map<number, number>();
    const l = lib!;
    const count = l.listAllPids(null, 0);
    if (count <= 0) return map;
    const pids = Buffer.alloc((count + 64) * 4);
    const n = l.listAllPids(pids, pids.length);
    let fds = Buffer.alloc(64 * 1024);
    const info = Buffer.alloc(SOCKET_FDINFO_SIZE);
    for (let i = 0; i < n; i++) {
      const pid = pids.readInt32LE(i * 4);
      if (pid <= 0 || pid === me) continue;
      let used = l.pidInfo(pid, PROC_PIDLISTFDS, 0, fds, fds.length);
      if (used >= fds.length) {
        fds = Buffer.alloc(used * 2);
        used = l.pidInfo(pid, PROC_PIDLISTFDS, 0, fds, fds.length);
      }
      for (let off = 0; off + 8 <= used; off += 8) {
        if (fds.readUInt32LE(off + 4) !== PROX_FDTYPE_SOCKET) continue;
        const fd = fds.readInt32LE(off);
        if (l.pidFdInfo(pid, fd, PROC_PIDFDSOCKETINFO, info, SOCKET_FDINFO_SIZE) !== SOCKET_FDINFO_SIZE) continue;
        if (info.readInt32LE(SOI_KIND) !== SOCKINFO_TCP) continue;
        // Each port is an int holding the port in network byte order in its low (first, on
        // little-endian) two bytes.
        if (info.readUInt16BE(INSI_FPORT) !== proxyPort) continue;
        map.set(info.readUInt16BE(INSI_LPORT), pid);
      }
    }
    return map;
  };

  const scanLsof = (proxyPort: number): Map<number, number> => {
    const map = new Map<number, number>();
    let out = "";
    try {
      out = execFileSync("/usr/sbin/lsof", ["-nP", `-iTCP:${proxyPort}`, "-sTCP:ESTABLISHED", "-Fpn"], {
        encoding: "utf8",
        timeout: 5000,
      });
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? "");
    }
    let pid = 0;
    for (const line of out.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n") && pid !== me) {
        const m = line.match(/:(\d+)->[^:]+:(\d+)$/);
        if (m && Number(m[2]) === proxyPort) map.set(Number(m[1]), pid);
      }
    }
    return map;
  };

  return {
    native: !!lib,
    scan: (proxyPort) => (lib ? scanLibProc(proxyPort) : scanLsof(proxyPort)),
    identity(pid) {
      let exe = exePath(pid);
      if (!exe) return null;
      // XPC services and daemons act on behalf of an app (e.g. Safari's WebKit networking process).
      if (!bundleRoot(exe) && (exe.includes(".xpc/") || exe.includes(".appex/")) && lib?.responsible) {
        const rp = lib.responsible(pid);
        const rpath = rp > 0 && rp !== pid ? exePath(rp) : null;
        if (rpath) exe = rpath;
      }
      const root = bundleRoot(exe);
      const key = root ?? exe;
      const cached = identities.get(key);
      if (cached) return cached;
      let identity: AppIdentity;
      if (root) {
        const plist = readPlist(path.join(root, "Contents", "Info.plist"));
        const str = (k: string) => (typeof plist[k] === "string" && plist[k] ? (plist[k] as string) : undefined);
        identity = {
          id: root,
          name: str("CFBundleDisplayName") ?? str("CFBundleName") ?? path.basename(root, ".app"),
          bundleId: str("CFBundleIdentifier"),
          isBundle: true,
        };
      } else {
        identity = { id: exe, name: path.basename(exe), isBundle: false };
      }
      identities.set(key, identity);
      return identity;
    },
  };
}
