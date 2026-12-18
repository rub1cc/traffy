import { execFileSync } from "node:child_process";
import * as path from "node:path";
import type { AppIdentity } from "@shared/types";
import { loadKoffi } from "./ffi";
import type { Scanner } from "./scanner";

const AF_INET = 2;
const TCP_TABLE_OWNER_PID_CONNECTIONS = 4;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const ROW_SIZE = 24; // MIB_TCPROW_OWNER_PID: state, localAddr, localPort, remoteAddr, remotePort, pid

type Fn = (...args: unknown[]) => number;

function load(): { table: Fn; open: Fn; image: Fn; close: Fn } | null {
  try {
    const koffi = loadKoffi();
    if (!koffi) return null;
    const iphlp = koffi.load("iphlpapi.dll");
    const kernel = koffi.load("kernel32.dll");
    return {
      table: iphlp.func(
        "uint32_t __stdcall GetExtendedTcpTable(void *pTcpTable, _Inout_ uint32_t *pdwSize, int bOrder, uint32_t ulAf, int TableClass, uint32_t Reserved)"
      ),
      open: kernel.func("void * __stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)"),
      image: kernel.func(
        "int __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, void *lpExeName, _Inout_ uint32_t *lpdwSize)"
      ),
      close: kernel.func("int __stdcall CloseHandle(void *hObject)"),
    };
  } catch {
    return null;
  }
}

/** Ports in MIB rows are in network byte order in the low 16 bits. */
const port = (buf: Buffer, at: number) => buf.readUInt16BE(at);

export function createWindowsScanner(): Scanner {
  const lib = load();
  const me = process.pid;
  const identities = new Map<string, AppIdentity>();
  let table = Buffer.alloc(256 * 1024);

  const scanNative = (proxyPort: number): Map<number, number> => {
    const map = new Map<number, number>();
    const size = [table.length];
    let r = lib!.table(table, size, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    if (r === 122 /* ERROR_INSUFFICIENT_BUFFER */) {
      table = Buffer.alloc(size[0] * 2);
      size[0] = table.length;
      r = lib!.table(table, size, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    }
    if (r !== 0) return map;
    const n = table.readUInt32LE(0);
    for (let i = 0; i < n; i++) {
      const at = 4 + i * ROW_SIZE;
      if (port(table, at + 16) !== proxyPort) continue;
      const pid = table.readUInt32LE(at + 20);
      if (pid !== me) map.set(port(table, at + 8), pid);
    }
    return map;
  };

  const scanNetstat = (proxyPort: number): Map<number, number> => {
    const map = new Map<number, number>();
    let out = "";
    try {
      out = execFileSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    } catch {
      return map;
    }
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+:(\d+)\s+ESTABLISHED\s+(\d+)$/i);
      if (m && Number(m[2]) === proxyPort && Number(m[3]) !== me) map.set(Number(m[1]), Number(m[3]));
    }
    return map;
  };

  const exePath = (pid: number): string | null => {
    if (lib) {
      const h = lib.open(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) as unknown;
      if (!h) return null;
      try {
        const buf = Buffer.alloc(32768 * 2);
        const len = [32768];
        return lib.image(h, 0, buf, len) ? buf.toString("utf16le", 0, len[0] * 2) : null;
      } finally {
        lib.close(h);
      }
    }
    try {
      const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
      const m = out.match(/^"([^"]+)"/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  };

  return {
    native: !!lib,
    scan: (proxyPort) => (lib ? scanNative(proxyPort) : scanNetstat(proxyPort)),
    identity(pid) {
      const exe = exePath(pid);
      if (!exe) return null;
      const cached = identities.get(exe);
      if (cached) return cached;
      const identity: AppIdentity = { id: exe, name: path.win32.basename(exe).replace(/\.exe$/i, ""), isBundle: false };
      identities.set(exe, identity);
      return identity;
    },
  };
}
