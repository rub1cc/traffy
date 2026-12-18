import type { Readable, Writable } from "node:stream";
import type { NetworkCondition } from "@shared/types";

/** Global bandwidth/latency budget shared by all proxied connections. */
export class Throttle {
  private condition: NetworkCondition | null = null;
  private nextDown = 0;
  private nextUp = 0;

  get current(): NetworkCondition | null {
    return this.condition;
  }

  set(c: NetworkCondition | null): void {
    this.condition = c;
    this.nextDown = this.nextUp = performance.now();
  }

  /** Milliseconds to hold a chunk of `bytes` before delivering it, or 0 when throttling is off. */
  reserve(bytes: number, upload: boolean): number {
    const c = this.condition;
    if (!c) return 0;
    const now = performance.now();
    const kbps = upload ? c.upKbps : c.downKbps;
    let finish = now;
    if (kbps > 0) {
      const ms = (bytes / ((kbps * 1000) / 8)) * 1000;
      const start = Math.max(now, upload ? this.nextUp : this.nextDown);
      finish = start + ms;
      if (upload) this.nextUp = finish;
      else this.nextDown = finish;
    }
    return finish - now + c.latencyMs / 2;
  }
}

/**
 * Copies `src` into `dst` with backpressure, counting bytes and applying the throttle per chunk.
 * Order is kept: the source is paused while a delayed chunk waits.
 */
export function relay(
  src: Readable,
  dst: Writable,
  throttle: Throttle,
  upload: boolean,
  onChunk: (chunk: Buffer) => void,
  onEnd?: () => void
): void {
  const write = (chunk: Buffer) => {
    if (dst.destroyed) return;
    if (!dst.write(chunk)) {
      src.pause();
      dst.once("drain", () => src.resume());
    }
  };
  src.on("data", (chunk: Buffer) => {
    onChunk(chunk);
    const delay = throttle.reserve(chunk.length, upload);
    if (delay <= 0) return write(chunk);
    src.pause();
    setTimeout(() => {
      write(chunk);
      if (dst.writableNeedDrain !== true) src.resume();
    }, delay);
  });
  // A paused source can't end, so a delayed last chunk is always written before this runs.
  src.once("end", () => {
    onEnd?.();
    if (!dst.destroyed) dst.end();
  });
}
