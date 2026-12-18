import * as fs from "node:fs";
import * as path from "node:path";
import { Worker } from "node:worker_threads";
import type { AppIdentity } from "@shared/types";
import { ResolverCore } from "./core";

type Done = (app: AppIdentity | undefined) => void;

/**
 * Finds which app opened a proxy connection from the client's TCP source port.
 * Lookups are batched: while one scan runs, new ports queue up and share the next scan.
 */
export class ProcessResolver {
  private worker: Worker | null = null;
  private inline: ResolverCore | null = null;
  private pending = new Map<number, Done[]>();
  private inFlight = false;
  private nextId = 1;
  private replies = new Map<number, (r: Record<number, AppIdentity | null>) => void>();

  constructor(workerFile = path.join(__dirname, "resolver-worker.js")) {
    if (fs.existsSync(workerFile)) {
      this.worker = new Worker(workerFile);
      this.worker.unref();
      this.worker.on("message", (m: { id: number; results: Record<number, AppIdentity | null> }) => {
        this.replies.get(m.id)?.(m.results);
        this.replies.delete(m.id);
      });
      this.worker.on("error", () => {
        // Fall back to resolving on this thread rather than losing app names.
        this.worker = null;
        this.inline = new ResolverCore();
        for (const done of this.replies.values()) done({});
        this.replies.clear();
      });
    } else {
      this.inline = new ResolverCore();
    }
  }

  resolve(clientPort: number, proxyPort: number): Promise<AppIdentity | undefined> {
    return new Promise((resolve) => {
      const list = this.pending.get(clientPort) ?? [];
      list.push(resolve);
      this.pending.set(clientPort, list);
      if (!this.inFlight) void this.flush(proxyPort);
    });
  }

  private async flush(proxyPort: number): Promise<void> {
    if (!this.pending.size) return;
    this.inFlight = true;
    const batch = this.pending;
    this.pending = new Map();
    let results: Record<number, AppIdentity | null> = {};
    try {
      results = await this.lookup([...batch.keys()], proxyPort);
    } catch {
      results = {};
    }
    for (const [port, dones] of batch) for (const d of dones) d(results[port] ?? undefined);
    this.inFlight = false;
    if (this.pending.size) void this.flush(proxyPort);
  }

  private lookup(ports: number[], proxyPort: number): Promise<Record<number, AppIdentity | null>> {
    if (this.worker) {
      const id = this.nextId++;
      return new Promise((resolve) => {
        this.replies.set(id, resolve);
        this.worker!.postMessage({ id, ports, proxyPort });
      });
    }
    return this.inline!.lookup(ports, proxyPort);
  }

  close(): void {
    void this.worker?.terminate();
  }
}
