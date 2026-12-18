import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import * as zlib from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BreakpointDecision, RuleSet } from "@shared/types";
import { emptyRuleSet, newAccessRule, newBreakpoint, newMapLocal, newMatcher, newRewrite, newRewriteAction } from "@shared/rules";
import { CertificateAuthority } from "../src/engine/ca";
import type { Flow } from "../src/engine/flow";
import { ProxyServer, type ProxyHost } from "../src/engine/proxy";
import { CompiledRules } from "../src/engine/rules";
import { FlowStore } from "../src/engine/store";
import { Throttle } from "../src/engine/throttle";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "traffy-proxy-"));
const ca = new CertificateAuthority(path.join(dir, "proxy"));
// The upstream HTTPS server's own CA, trusted as if it were a public root.
const upstreamCa = new CertificateAuthority(path.join(dir, "upstream"));

let rules = new CompiledRules(emptyRuleSet());
let caTrusted = true;
let onPause: (f: Flow) => BreakpointDecision = () => ({ kind: "abort" });
const flows = new Map<number, Flow>();
const store = new FlowStore(() => rules);

const host: ProxyHost = {
  rules: () => rules,
  decryption: () => ({ enabled: true, caTrusted, bypass: [], pinned: new Set() }),
  publish: (f) => {
    flows.set(f.id, f);
    store.publish(f);
  },
  pause: async (f) => onPause(f),
  cancelPause: () => {},
  learnedPinned: () => {},
  claimReplay: () => undefined,
  isReplay: () => false,
};

const proxy = new ProxyServer(ca, new Throttle(), null, host);
let upstream: http.Server;
let secureUpstream: https.Server;
let upPort = 0;
let securePort = 0;

function setRules(patch: Partial<RuleSet>) {
  rules = new CompiledRules({ ...emptyRuleSet(), ...patch });
}

const handler: http.RequestListener = (req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString();
    if (req.url === "/gzip") {
      const data = zlib.gzipSync(JSON.stringify({ hello: "gzip" }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
      return res.end(data);
    }
    res.writeHead(200, { "Content-Type": "application/json", "X-Upstream": "yes" });
    res.end(JSON.stringify({ method: req.method, url: req.url, body, ua: req.headers["user-agent"] ?? null }));
  });
};

beforeAll(async () => {
  tls.setDefaultCACertificates([...tls.getCACertificates("default"), upstreamCa.pem]);
  upstream = http.createServer(handler);
  upstream.on("upgrade", (_req, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (d) => socket.write(Buffer.concat([Buffer.from("echo:"), d])));
    socket.on("end", () => socket.end());
  });
  secureUpstream = https.createServer(
    { SNICallback: (n, cb) => cb(null, upstreamCa.secureContext(n)), secureContext: upstreamCa.secureContext("localhost") },
    handler
  );
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => secureUpstream.listen(0, "127.0.0.1", r));
  upPort = (upstream.address() as net.AddressInfo).port;
  securePort = (secureUpstream.address() as net.AddressInfo).port;
  await proxy.listen(0);
});

afterAll(async () => {
  await proxy.close();
  upstream.close();
  secureUpstream.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  setRules({});
  caTrusted = true;
  flows.clear();
});

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function viaProxy(url: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      { host: "127.0.0.1", port: proxy.port, method: opts.method ?? "GET", path: url, headers: { Host: u.host, ...opts.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      }
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

function tunnel(target: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxy.port, method: "CONNECT", path: target });
    req.on("connect", (res, socket) => (res.statusCode === 200 ? resolve(socket) : reject(new Error(`CONNECT ${res.statusCode}`))));
    req.on("error", reject);
    req.end();
  });
}

async function viaTunnel(hostname: string, port: number, pathname: string, ca: string): Promise<Reply> {
  const raw = await tunnel(`${hostname}:${port}`);
  const secure = tls.connect({ socket: raw, servername: hostname, ca });
  await new Promise<void>((r, j) => {
    secure.once("secureConnect", r);
    secure.once("error", j);
  });
  return new Promise((resolve, reject) => {
    const req = http.request({ createConnection: () => secure, host: hostname, port, path: pathname, headers: { Host: hostname } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end();
  });
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const lastFlow = () => [...flows.values()].at(-1)!;

describe("proxy", () => {
  it("answers requests that aren't proxy requests", async () => {
    const body = await new Promise<string>((resolve) =>
      http.get({ host: "127.0.0.1", port: proxy.port, path: "/" }, (res) => {
        let s = "";
        res.on("data", (c) => (s += c));
        res.on("end", () => resolve(s));
      })
    );
    expect(body).toContain("Traffy is running");
  });

  it("proxies plain HTTP and records the flow", async () => {
    const r = await viaProxy(`http://127.0.0.1:${upPort}/hello?x=1`, { method: "POST", body: "ping" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ method: "POST", url: "/hello?x=1", body: "ping" });
    await settle();
    const f = lastFlow();
    expect(f.status).toBe(200);
    expect(f.state).toBe("completed");
    expect(f.requestBody.bytes.toString()).toBe("ping");
    expect(f.responseBody.bytes.toString()).toBe(r.body);
    expect(f.category).toBe("JSON");
  });

  it("decodes gzip bodies for the inspector", async () => {
    await viaProxy(`http://127.0.0.1:${upPort}/gzip`);
    await settle();
    const f = lastFlow();
    store.tick();
    const detail = store.detail(f.id, emptyRuleSet())!;
    expect(Buffer.from(detail.responseBody.bytes).toString()).toBe('{"hello":"gzip"}');
  });

  it("detects loops back into itself", async () => {
    const r = await viaProxy(`http://127.0.0.1:${proxy.port}/`);
    expect(r.status).toBe(508);
  });

  it("decrypts HTTPS with a certificate from its CA", async () => {
    const r = await viaTunnel("localhost", securePort, "/secure", ca.pem);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).url).toBe("/secure");
    await settle();
    const f = lastFlow();
    expect(f.url).toBe(`https://localhost:${securePort}/secure`);
    expect(f.isTunnel).toBe(false);
  });

  it("passes TLS through untouched when the CA isn't trusted", async () => {
    caTrusted = false;
    const r = await viaTunnel("localhost", securePort, "/raw", upstreamCa.pem);
    expect(JSON.parse(r.body).url).toBe("/raw");
    await new Promise((res) => setTimeout(res, 50));
    const f = lastFlow();
    expect(f.isTunnel).toBe(true);
    expect(f.note).toContain("isn't trusted");
    expect(f.bytesReceived).toBeGreaterThan(0);
  });

  it("serves Map Local rules", async () => {
    setRules({ mapLocal: [newMapLocal({ matcher: newMatcher({ pattern: "*/mocked*" }), body: "mock!", headers: "Content-Type: text/plain" })] });
    const r = await viaProxy(`http://127.0.0.1:${upPort}/mocked/1`);
    expect(r.body).toBe("mock!");
    expect(r.headers["content-type"]).toBe("text/plain");
    expect(lastFlow().tags.has("Map Local")).toBe(true);
  });

  it("rewrites requests and responses", async () => {
    setRules({
      rewrites: [
        newRewrite({
          matcher: newMatcher({ pattern: "*/rw*" }),
          actions: [
            newRewriteAction({ phase: "Request", kind: "Set Header", key: "User-Agent", value: "traffy-test" }),
            newRewriteAction({ phase: "Response", kind: "Find & Replace in Body", key: "traffy-test", value: "REPLACED" }),
            newRewriteAction({ phase: "Response", kind: "Set Status Code", value: "418" }),
          ],
        }),
      ],
    });
    const r = await viaProxy(`http://127.0.0.1:${upPort}/rw`);
    expect(r.status).toBe(418);
    expect(JSON.parse(r.body).ua).toBe("REPLACED");
    expect(lastFlow().tags.has("Rewritten")).toBe(true);
  });

  it("blocks requests and CONNECT tunnels", async () => {
    setRules({
      blockListEnabled: true,
      blockList: [newAccessRule({ name: "No ads", matcher: newMatcher({ pattern: "*/ads*" }), action: "Block & Show" })],
    });
    const r = await viaProxy(`http://127.0.0.1:${upPort}/ads/1`);
    expect(r.status).toBe(403);
    expect(r.body).toContain("No ads");
    setRules({
      blockListEnabled: true,
      blockList: [newAccessRule({ name: "No host", matcher: newMatcher({ pattern: "blocked.example" }), action: "Block & Hide" })],
    });
    await expect(tunnel("blocked.example:443")).rejects.toThrow("403");
  });

  it("pauses at breakpoints and applies the edited request", async () => {
    setRules({ breakpoints: [newBreakpoint({ matcher: newMatcher({ pattern: "*/bp*" }), onRequest: true, onResponse: false })] });
    onPause = (f) => {
      expect(f.state).toBe("paused");
      return { kind: "request", request: { method: "PUT", url: f.url, headers: f.requestHeaders, body: new TextEncoder().encode("edited") } };
    };
    const r = await viaProxy(`http://127.0.0.1:${upPort}/bp`, { method: "POST", body: "original" });
    expect(JSON.parse(r.body)).toMatchObject({ method: "PUT", body: "edited" });
    setRules({ breakpoints: [newBreakpoint({ matcher: newMatcher({ pattern: "*/bp*" }), onRequest: true, onResponse: false })] });
    onPause = () => ({ kind: "abort" });
    await expect(viaProxy(`http://127.0.0.1:${upPort}/bp`)).rejects.toThrow();
    await settle();
    expect(lastFlow().tags.has("Aborted")).toBe(true);
  });

  it("relays WebSocket upgrades and counts bytes", async () => {
    const reply = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: proxy.port,
        path: `http://127.0.0.1:${upPort}/ws`,
        headers: { Host: `127.0.0.1:${upPort}`, Connection: "Upgrade", Upgrade: "websocket" },
      });
      req.on("upgrade", (res, socket) => {
        expect(res.statusCode).toBe(101);
        socket.once("data", (d) => {
          resolve(d.toString());
          socket.destroy();
        });
        socket.write("hi");
      });
      req.on("error", reject);
      req.end();
    });
    expect(reply).toBe("echo:hi");
    await new Promise((r) => setTimeout(r, 50));
    const f = lastFlow();
    expect(f.isWebSocket).toBe(true);
    expect(f.bytesSent).toBe(2);
    expect(f.endedAt).toBeDefined();
  });

  it("serves plain HTTP sent inside a CONNECT tunnel", async () => {
    const socket = await tunnel(`127.0.0.1:${upPort}`);
    const text = await new Promise<string>((resolve) => {
      let s = "";
      socket.on("data", (d) => {
        s += d;
        if (s.includes('"url":"/inner"')) resolve(s);
      });
      socket.write(`GET /inner HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\n\r\n`);
    });
    socket.destroy();
    expect(text).toContain("200 OK");
  });
});
