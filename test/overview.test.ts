import { describe, expect, it } from "vitest";
import { Flow } from "../src/engine/flow";
import { FlowStore } from "../src/engine/store";
import { CompiledRules } from "../src/engine/rules";
import { emptyRuleSet } from "../src/shared/rules";

function flow(o: { scheme?: string; host: string; path?: string; status?: number; size?: number; ms?: number; tunnel?: boolean; failed?: boolean }): Flow {
  const f = new Flow(1, o.scheme ?? "https", o.host, 443, "GET", o.path ?? "/");
  f.startedAt = 1_000_000;
  f.endedAt = f.startedAt + (o.ms ?? 50);
  f.isTunnel = !!o.tunnel;
  if (o.tunnel) f.bytesReceived = o.size ?? 0;
  else f.responseBodySize = o.size ?? 0;
  if (o.failed) f.state = "failed";
  else {
    f.status = o.status ?? 200;
    f.state = "completed";
  }
  return f;
}

describe("overview stats for the optional charts", () => {
  const store = new FlowStore(() => new CompiledRules(emptyRuleSet()));
  const add = (f: Flow) => store.publish(f);
  add(flow({ host: "api.example.com", ms: 40, size: 100 }));
  add(flow({ host: "api.example.com", ms: 250, size: 9_000, path: "/big.json" }));
  add(flow({ host: "api.example.com", ms: 700, status: 500, size: 10 }));
  add(flow({ host: "cdn.example.com", ms: 2_000, size: 50_000, path: "/video.mp4" }));
  add(flow({ host: "cdn.example.com", ms: 5_000, failed: true }));
  add(flow({ host: "pinned.example.com", tunnel: true, size: 1_000_000 }));
  add(flow({ scheme: "http", host: "old.example.com", ms: 20, status: 404, size: 5 }));
  const s = store.overview(1_000_000 + 10_000);

  it("bins finished requests by duration, leaving out tunnels", () => {
    expect(s.timings.map((t) => t.count)).toEqual([2, 1, 1, 1, 1]);
    expect(s.p50Duration).toBe(250);
  });

  it("ranks domains by failed requests, then by error rate", () => {
    expect(s.errorDomains.map((d) => [d.id, d.errors, d.requests])).toEqual([
      ["old.example.com", 1, 1],
      ["cdn.example.com", 1, 2],
      ["api.example.com", 1, 3],
    ]);
  });

  it("keeps the largest decoded responses, biggest first, never a tunnel", () => {
    expect(s.largest.map((l) => l.path)).toEqual(["/video.mp4", "/big.json", "/", "/", "/"]);
    expect(s.largest[0]).toMatchObject({ host: "cdn.example.com", size: 50_000 });
  });

  it("keeps the slowest finished requests, slowest first, never a tunnel", () => {
    expect(s.slowest.map((l) => l.duration)).toEqual([5_000, 2_000, 700, 250, 40, 20]);
    expect(s.slowest[0]).toMatchObject({ host: "cdn.example.com", status: undefined });
    expect(s.slowest[1]).toMatchObject({ path: "/video.mp4", status: 200 });
  });

  it("splits traffic into decrypted HTTPS, not decrypted and plain HTTP", () => {
    expect(s.https).toMatchObject({ decrypted: 5, encrypted: 1, plain: 1 });
    expect(s.https.hosts).toEqual([{ id: "pinned.example.com", count: 1 }]);
  });

  it("adds the data size to content types", () => {
    expect(s.types.every((t) => typeof t.bytes === "number")).toBe(true);
  });
});
