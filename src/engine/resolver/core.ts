import type { AppIdentity } from "@shared/types";
import { createScanner, type Scanner } from "./scanner";

/** Port → pid map from the last scan, rescanned when stale or when a port is missing. */
export class ResolverCore {
  private scanner: Promise<Scanner | null> = createScanner();
  private map = new Map<number, number>();
  private lastScan = 0;

  async lookup(ports: number[], proxyPort: number): Promise<Record<number, AppIdentity | null>> {
    const scanner = await this.scanner;
    const out: Record<number, AppIdentity | null> = {};
    if (!scanner) {
      for (const p of ports) out[p] = null;
      return out;
    }
    if (ports.some((p) => !this.map.has(p)) || Date.now() - this.lastScan > 2000) {
      try {
        this.map = scanner.scan(proxyPort);
      } catch {
        this.map = new Map();
      }
      this.lastScan = Date.now();
    }
    for (const p of ports) {
      const pid = this.map.get(p);
      let identity: AppIdentity | null = null;
      if (pid) {
        try {
          identity = scanner.identity(pid);
        } catch {
          identity = null;
        }
      }
      out[p] = identity;
    }
    return out;
  }
}
