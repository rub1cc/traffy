// Replaying requests through Traffy's own proxy, so active rules apply
// and the replay shows up in the list. The proxy recognises the X-Traffy-Replay header and calls
// `claim` to link the new flow to the original.
import * as crypto from "node:crypto";
import * as http from "node:http";
import * as net from "node:net";
import * as tls from "node:tls";
import type { EditableRequest, HeaderField } from "@shared/types";
import { REPLAY_HEADER } from "../proxy";

export { REPLAY_HEADER };

/** Unclaimed or unfinished tokens are forgotten after this long. */
const TOKEN_TTL = 5 * 60_000;

/** Links a replayed request (marked with a one-off header) to the flow the proxy creates for it. */
export class ReplayRegistry {
  /** token → flow id it replays. */
  private pending = new Map<string, { original: number; at: number }>();
  /** token → new flow id. */
  private created = new Map<string, { flowId: number; at: number }>();

  constructor(private readonly ttl = TOKEN_TTL) {}

  private prune(now: number): void {
    for (const [k, v] of this.pending) if (now - v.at > this.ttl) this.pending.delete(k);
    for (const [k, v] of this.created) if (now - v.at > this.ttl) this.created.delete(k);
  }

  /** A fresh token for the X-Traffy-Replay header. */
  register(originalId: number): string {
    const now = Date.now();
    this.prune(now);
    const token = crypto.randomUUID().toUpperCase();
    this.pending.set(token, { original: originalId, at: now });
    return token;
  }

  isPending(token: string): boolean {
    this.prune(Date.now());
    return this.pending.has(token);
  }

  /** Called by the proxy. Returns the original flow id if this token is ours (and still fresh). */
  claim(token: string, flowId: number): number | undefined {
    const now = Date.now();
    this.prune(now);
    const p = this.pending.get(token);
    if (!p) return undefined;
    this.pending.delete(token);
    this.created.set(token, { flowId, at: now });
    return p.original;
  }

  /** The replay finished: forget the token and return the new flow id, if the proxy saw it. */
  finish(token: string): number | undefined {
    this.pending.delete(token);
    const c = this.created.get(token);
    this.created.delete(token);
    return c?.flowId;
  }
}

/**
 * The roots the proxy itself trusts upstream: the process default, which the Engine widens to the OS
 * store. So a server whose certificate only the OS trusts (mkcert, a company CA) replays the same way
 * it was captured, even when the tunnel is passed through rather than decrypted.
 */
function trustedRoots(): readonly string[] {
  try {
    return tls.getCACertificates("default");
  } catch {
    return tls.rootCertificates;
  }
}

export interface ReplayOptions {
  /** Traffy's proxy port on 127.0.0.1. */
  port: number;
  /** PEM of Traffy's root CA, trusted for HTTPS replays. */
  caPem: string;
  /** Value for X-Traffy-Replay (from ReplayRegistry.register / McpHost.registerReplay). */
  token?: string;
  /** With `token`, used to look up the new flow id once the replay is done. */
  registry?: ReplayRegistry;
  timeoutMs?: number;
}

export interface ReplayResult {
  status: number;
  statusText: string;
  /** Sorted by lower-cased name. */
  headers: HeaderField[];
  /** As received (still Content-Encoded, if the server compressed it). */
  body: Buffer;
  durationMs: number;
  /** The flow the proxy recorded for this replay, when known. */
  flowId?: number;
}

const HOP_BY_HOP = new Set([
  "host",
  "content-length",
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "proxy-authorization",
]);

export class ReplayError extends Error {}

/**
 * Sends a request through Traffy's proxy at 127.0.0.1:`port`. Plain HTTP goes as an absolute-URL
 * request; HTTPS as CONNECT, then TLS (trusting Traffy's CA) over the tunnel. Redirects are not followed.
 */
export async function sendReplay(req: EditableRequest, opts: ReplayOptions): Promise<ReplayResult> {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new ReplayError(`Not a valid http(s) URL: ${req.url}`);
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if ((scheme !== "http" && scheme !== "https") || !url.hostname) throw new ReplayError(`Not a valid http(s) URL: ${req.url}`);
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port ? Number(url.port) : scheme === "https" ? 443 : 80;
  const authority = url.host; // keeps brackets and a non-default port

  const raw: string[] = ["Host", authority];
  for (const h of req.headers) {
    const n = h.name.toLowerCase();
    if (HOP_BY_HOP.has(n) || n === REPLAY_HEADER.toLowerCase()) continue;
    raw.push(h.name, h.value);
  }
  const method = req.method.toUpperCase();
  const body = Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength);
  const sendBody = body.length > 0 || !["GET", "HEAD"].includes(method);
  if (sendBody) raw.push("Content-Length", String(body.length));
  if (opts.token) raw.push(REPLAY_HEADER, opts.token);

  const start = Date.now();
  const sockets: net.Socket[] = [];
  let timer: NodeJS.Timeout | undefined;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    for (const s of sockets) s.destroy();
  };

  const work = new Promise<ReplayResult>((resolve, reject) => {
    const fail = (e: unknown) => reject(e instanceof ReplayError ? e : new ReplayError(`Replay failed: ${(e as Error)?.message ?? e}`));
    timer = setTimeout(() => fail(new Error("The request timed out.")), timeoutMs);

    const issue = (createConnection: (() => net.Socket) | null) => {
      const options: http.RequestOptions = {
        host: "127.0.0.1",
        port: opts.port,
        method,
        path: createConnection ? url.pathname + url.search || "/" : url.href.replace(/#.*$/, ""),
        headers: raw,
        setHost: false,
      };
      // With an agent (even `agent: false`), Node ignores createConnection.
      if (createConnection) options.createConnection = createConnection;
      else options.agent = false;
      const r = http.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", fail);
        res.on("end", () => {
          const headers: HeaderField[] = [];
          for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) headers.push({ name: res.rawHeaders[i], value: res.rawHeaders[i + 1] });
          headers.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            headers,
            body: Buffer.concat(chunks),
            durationMs: Date.now() - start,
          });
        });
      });
      r.on("socket", (s) => sockets.push(s));
      r.on("error", fail);
      r.end(sendBody ? body : undefined);
    };

    if (scheme === "http") {
      issue(null);
      return;
    }
    const target = `${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}`;
    const connect = http.request({
      host: "127.0.0.1",
      port: opts.port,
      method: "CONNECT",
      path: target,
      // The token on CONNECT tells the proxy to decrypt this tunnel (it can't see the inner request yet).
      headers: opts.token ? { Host: target, [REPLAY_HEADER]: opts.token } : { Host: target },
      agent: false,
    });
    connect.on("error", fail);
    connect.on("connect", (res, socket) => {
      sockets.push(socket);
      if (res.statusCode !== 200) {
        fail(new Error(`the proxy answered ${res.statusCode} to CONNECT`));
        return;
      }
      const secure = tls.connect({
        socket,
        servername: net.isIP(hostname) ? undefined : hostname,
        ca: [opts.caPem, ...trustedRoots()],
        ALPNProtocols: ["http/1.1"],
      });
      sockets.push(secure);
      secure.on("error", fail);
      secure.once("secureConnect", () => issue(() => secure));
    });
    connect.end();
  });

  try {
    const result = await work;
    if (opts.token && opts.registry) result.flowId = opts.registry.finish(opts.token);
    return result;
  } catch (e) {
    if (opts.token && opts.registry) opts.registry.finish(opts.token);
    throw e;
  } finally {
    cleanup();
  }
}
