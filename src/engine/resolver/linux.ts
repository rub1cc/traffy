import * as fs from "node:fs";
import * as path from "node:path";
import type { AppIdentity } from "@shared/types";
import type { Scanner } from "./scanner";

/** Inode → client port for loopback connections to the proxy, from /proc/net/tcp{,6}. */
function socketInodes(proxyPort: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10) continue;
      const local = Number.parseInt(f[1].split(":")[1], 16);
      const remote = Number.parseInt(f[2].split(":")[1], 16);
      if (remote === proxyPort && f[9] !== "0") out.set(f[9], local);
    }
  }
  return out;
}

export function createLinuxScanner(): Scanner {
  const me = process.pid;
  const identities = new Map<string, AppIdentity>();
  return {
    native: true,
    scan(proxyPort) {
      const inodes = socketInodes(proxyPort);
      const map = new Map<number, number>();
      if (!inodes.size) return map;
      let pids: string[] = [];
      try {
        pids = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d));
      } catch {
        return map;
      }
      for (const pid of pids) {
        if (Number(pid) === me) continue;
        let fds: string[];
        try {
          fds = fs.readdirSync(`/proc/${pid}/fd`);
        } catch {
          continue; // other users' processes
        }
        for (const fd of fds) {
          let link: string;
          try {
            link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
          } catch {
            continue;
          }
          if (!link.startsWith("socket:[")) continue;
          const port = inodes.get(link.slice(8, -1));
          if (port !== undefined) map.set(port, Number(pid));
        }
        if (map.size === inodes.size) break;
      }
      return map;
    },
    identity(pid) {
      let exe: string;
      try {
        exe = fs.readlinkSync(`/proc/${pid}/exe`);
      } catch {
        return null;
      }
      const cached = identities.get(exe);
      if (cached) return cached;
      let name = path.basename(exe);
      try {
        // AppImages and interpreters: the command name is often friendlier.
        const comm = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim();
        if (comm && /^(node|python\d*(\.\d+)?|java|electron|ld-linux.*)$/.test(name)) name = comm;
      } catch {
        /* gone */
      }
      const identity: AppIdentity = { id: exe, name, isBundle: false };
      identities.set(exe, identity);
      return identity;
    },
  };
}
