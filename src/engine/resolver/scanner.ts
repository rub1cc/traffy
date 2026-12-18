import type { AppIdentity } from "@shared/types";

/** Platform-specific, synchronous; runs in the resolver worker thread. */
export interface Scanner {
  /** Whether the fast native path is in use (vs. a command-line fallback). */
  native: boolean;
  /** Client port → pid, for every TCP connection whose remote port is the proxy's. */
  scan(proxyPort: number): Map<number, number>;
  identity(pid: number): AppIdentity | null;
}

export async function createScanner(): Promise<Scanner | null> {
  switch (process.platform) {
    case "darwin":
      return (await import("./darwin")).createDarwinScanner();
    case "win32":
      return (await import("./win32")).createWindowsScanner();
    case "linux":
      return (await import("./linux")).createLinuxScanner();
    default:
      return null;
  }
}
