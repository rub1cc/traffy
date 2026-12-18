import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import { Readable } from "node:stream";
import type {
  AppIdentity,
  BreakpointDecision,
  EditableRequest,
  EditableResponse,
  HeaderField,
  MapLocalRule,
  RewritePhase,
} from "@shared/types";
import type { CertificateAuthority } from "./ca";
import { Flow, parseAuthority } from "./flow";
import { fromRaw, header, headersFromText, removeHeader } from "./headers";
import type { ProcessResolver } from "./resolver";
import { decodeForEditing, hostMatches, rewriteRequest, rewriteResponse, type CompiledRules } from "./rules";
import { relay, type Throttle } from "./throttle";

export const REPLAY_HEADER = "X-Traffy-Replay";
const RESPONSE_TIMEOUT = 120_000;
const CONNECT_TIMEOUT = 20_000;
const APP_WAIT = 400;
/** Not forwarded in either direction; Node manages connection reuse and framing itself. */
const HOP_BY_HOP = new Set([
  "proxy-connection",
  "proxy-authorization",
  "keep-alive",
  "expect",
  "connection",
  "upgrade",
  "te",
  "trailer",
  "transfer-encoding",
  "content-length",
]);
const HTTP_PREFIXES = ["GET ", "POST", "PUT ", "HEAD", "DELE", "PATC", "OPTI"];
const TEXT = { name: "Content-Type", value: "text/plain; charset=utf-8" };

interface Target {
  scheme: "http" | "https";
  host: string;
  port: number;
}

/** One client TCP connection to the proxy; decrypted and nested connections share it. */
interface Conn {
  id: number;
  clientPort: number;
  app?: AppIdentity;
  resolved: boolean;
  appReady: Promise<void>;
  /** Flows created before the app was known, to be labelled when it is. */
  waiting: Flow[];
}

export interface Decryption {
  enabled: boolean;
  caTrusted: boolean;
  bypass: string[];
  pinned: Set<string>;
}

/** What the proxy needs from the rest of the engine. */
export interface ProxyHost {
  rules(): CompiledRules;
  decryption(): Decryption;
  /** A flow was created or changed. */
  publish(flow: Flow): void;
  /** Resolves when the user (or an agent) decides; `cancel` is called if the client goes away first. */
  pause(flow: Flow, phase: RewritePhase, request: EditableRequest, response?: EditableResponse): Promise<BreakpointDecision>;
  cancelPause(flowId: number): void;
  learnedPinned(host: string): void;
  claimReplay(token: string, flowId: number): number | undefined;
  /** Whether this X-Traffy-Replay token is one Traffy issued and hasn't used yet (checked, not claimed). */
  isReplay(token: string): boolean;
  /** The app of a captured flow, so its replay is listed under the same app rather than as Traffy's own request. */
  replayApp?(originalId: number): AppIdentity | undefined;
}

const describe = (e: unknown): string => {
  const err = e as NodeJS.ErrnoException;
  switch (err?.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "host not found";
    case "ECONNREFUSED":
      return "connection refused";
    case "ECONNRESET":
      return "connection reset by the server";
    case "ETIMEDOUT":
      return "timed out";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "network unreachable";
    case "CERT_HAS_EXPIRED":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return `the server's certificate isn't valid (${err.message})`;
  }
  return err?.message ?? String(e);
};

const MIME: Record<string, string> = {
  json: "application/json",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  csv: "text/csv",
  yaml: "application/yaml",
  yml: "application/yaml",
};

export function mapLocalResponse(rule: MapLocalRule): EditableResponse {
  const headers = headersFromText(rule.headers);
  if (rule.source === "Text") return { status: rule.statusCode, headers, body: Buffer.from(rule.body, "utf8") };
  const file = rule.filePath.startsWith("~") ? path.join(os.homedir(), rule.filePath.slice(1)) : rule.filePath;
  let body: Buffer;
  try {
    body = fs.readFileSync(file);
  } catch {
    body = Buffer.from(`Map Local: couldn't read ${file}\n`);
  }
  const type = MIME[path.extname(file).slice(1).toLowerCase()];
  if (type && !header(headers, "content-type")) headers.push({ name: "Content-Type", value: type });
  return { status: rule.statusCode, headers, body };
}

function flat(headers: HeaderField[], skip: (lower: string) => boolean): string[] {
  const out: string[] = [];
  for (const h of headers) if (!skip(h.name.toLowerCase())) out.push(h.name, h.value);
  return out;
}

const noBodyStatus = (s: number) => s < 200 || s === 204 || s === 304;

export class ProxyServer {
  private server: http.Server | null = null;
  /** Serves requests from decrypted (or plain-HTTP-in-CONNECT) connections. */
  private readonly inner: http.Server;
  private readonly conns = new WeakMap<net.Socket, Conn>();
  private readonly targets = new WeakMap<net.Socket, Target>();
  private readonly sockets = new Set<net.Socket>();
  private readonly strikes = new Map<string, number>();
  private readonly agents = {
    http: new http.Agent({ keepAlive: true, maxSockets: 64, scheduling: "lifo" }),
    https: new https.Agent({ keepAlive: true, maxSockets: 64, scheduling: "lifo" }),
  };
  private nextConn = 1;
  port = 0;

  constructor(
    private readonly ca: CertificateAuthority,
    private readonly throttle: Throttle,
    private readonly resolver: ProcessResolver | null,
    private readonly host: ProxyHost
  ) {
    this.inner = http.createServer(this.serverOptions());
    this.inner.on("request", (req, res) => void this.onRequest(req, res, this.targets.get(req.socket) ?? null));
    this.inner.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket as net.Socket, head, this.targets.get(req.socket) ?? null));
    this.inner.on("clientError", (_e, socket) => socket.destroy());
    this.inner.keepAliveTimeout = 60_000;
  }

  private serverOptions(): http.ServerOptions {
    return { requireHostHeader: false, requestTimeout: 0, maxHeaderSize: 256 * 1024, keepAlive: true };
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer(this.serverOptions());
      server.keepAliveTimeout = 60_000;
      server.on("connection", (s: net.Socket) => this.onConnection(s));
      server.on("request", (req, res) => void this.onRequest(req, res, null));
      server.on("connect", (req, socket, head) => this.onConnect(req, socket as net.Socket, head));
      server.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket as net.Socket, head, null));
      server.on("clientError", (_e, socket) => socket.destroy());
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        server.on("error", () => {});
        this.server = server;
        this.port = (server.address() as net.AddressInfo).port;
        resolve();
      });
    });
  }

  close(): Promise<void> {
    const s = this.server;
    this.server = null;
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    this.agents.http.destroy();
    this.agents.https.destroy();
    return new Promise((resolve) => (s ? s.close(() => resolve()) : resolve()));
  }

  get listening(): boolean {
    return !!this.server;
  }

  // ---------- connections and apps ----------

  private onConnection(socket: net.Socket): void {
    socket.setNoDelay(true);
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.on("error", () => {});
    const conn: Conn = {
      id: this.nextConn++,
      clientPort: socket.remotePort ?? 0,
      resolved: false,
      waiting: [],
      appReady: Promise.resolve(),
    };
    conn.appReady = this.resolver
      ? this.resolver.resolve(conn.clientPort, this.port).then((app) => {
          conn.app = app;
          conn.resolved = true;
          for (const f of conn.waiting) {
            if (!f.app && app) {
              f.app = app;
              this.host.publish(f);
            }
          }
          conn.waiting = [];
        })
      : Promise.resolve().then(() => {
          conn.resolved = true;
        });
    this.conns.set(socket, conn);
  }

  private connOf(socket: net.Socket): Conn {
    let c = this.conns.get(socket);
    if (!c) {
      c = { id: this.nextConn++, clientPort: 0, resolved: true, waiting: [], appReady: Promise.resolve() };
      this.conns.set(socket, c);
    }
    return c;
  }

  /** Waits briefly for the app when rules depend on it. */
  private async awaitApp(conn: Conn, needed: boolean): Promise<void> {
    if (!needed || conn.resolved) return;
    await Promise.race([conn.appReady, new Promise((r) => setTimeout(r, APP_WAIT))]);
  }

  private attachApp(conn: Conn, flow: Flow): void {
    flow.app = conn.app;
    if (!conn.resolved) conn.waiting.push(flow);
  }

  private isLoop(t: Target): boolean {
    return ["127.0.0.1", "localhost", "::1"].includes(t.host.toLowerCase()) && t.port === this.port;
  }

  // ---------- HTTP requests ----------

  private plain(res: http.ServerResponse, status: number, text: string): void {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  }

  private parseTarget(req: http.IncomingMessage, fixed: Target | null): { target: Target; path: string } | null {
    const raw = req.url ?? "/";
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
    if (fixed) {
      if (absolute) {
        try {
          const u = new URL(raw);
          return { target: fixed, path: u.pathname + u.search };
        } catch {
          /* fall through */
        }
      }
      return { target: fixed, path: raw || "/" };
    }
    if (!absolute) return null;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    const scheme = u.protocol === "https:" || u.protocol === "wss:" ? "https" : "http";
    if (!u.hostname) return null;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    return { target: { scheme, host, port: u.port ? Number(u.port) : scheme === "https" ? 443 : 80 }, path: u.pathname + u.search };
  }

  private startFlow(conn: Conn, req: http.IncomingMessage, t: Target, path: string): Flow {
    const flow = new Flow(conn.id, t.scheme, t.host, t.port, (req.method ?? "GET").toUpperCase(), path);
    let headers = fromRaw(req.rawHeaders);
    const token = header(headers, REPLAY_HEADER);
    if (token !== undefined) {
      // Agent replay: strip the marker and link the new flow to the original.
      headers = removeHeader(headers, REPLAY_HEADER);
      const original = this.host.claimReplay(token, flow.id);
      if (original !== undefined) {
        flow.tags.add("Replayed");
        flow.replayOf = original;
      }
    }
    flow.requestHeaders = headers;
    if (this.throttle.current) flow.tags.add("Throttled");
    this.attachApp(conn, flow);
    // Traffy sent it, but on the original app's behalf: keep it in that app's list, filters and rules.
    const app = flow.replayOf !== undefined ? this.host.replayApp?.(flow.replayOf) : undefined;
    if (app) flow.app = app;
    return flow;
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse, fixed: Target | null): Promise<void> {
    const parsed = this.parseTarget(req, fixed);
    if (!parsed) return this.plain(res, 200, `Traffy is running. Use 127.0.0.1:${this.port} as your HTTP/HTTPS proxy.\n`);
    if (this.isLoop(parsed.target)) return this.plain(res, 508, "Request loops back into the proxy.\n");
    const conn = this.connOf(req.socket);
    let rules = this.host.rules();
    await this.awaitApp(conn, rules.blocksNeedApp);
    rules = this.host.rules();
    const flow = this.startFlow(conn, req, parsed.target, parsed.path); // sets flow.app
    res.on("close", () => {
      if (!res.writableFinished && !flow.isFinished) {
        flow.fail("Client closed the connection");
        this.host.cancelPause(flow.id);
        this.host.publish(flow);
      }
    });

    const block = rules.blockRule(flow.url, flow.method, false, flow.app);
    if (block && block.action !== "Hide") {
      flow.tags.add("Blocked");
      flow.ruleIds.Blocked = block.id;
      flow.suppressed = block.action === "Block & Hide";
      await this.readBody(req, flow);
      this.host.publish(flow);
      return this.respond(flow, res, { status: 403, headers: [TEXT], body: Buffer.from(`Blocked by Traffy (rule: ${block.name})\n`) });
    }

    const url = flow.url;
    const mapLocal = rules.mapLocal(url, flow.method);
    if (mapLocal) {
      flow.tags.add("Map Local");
      flow.ruleIds["Map Local"] = mapLocal.id;
      await this.readBody(req, flow);
      this.host.publish(flow);
      return this.respond(flow, res, mapLocalResponse(mapLocal));
    }

    const actions = rules.rewriteActions(url, flow.method, "Request");
    const breakpoint = rules.breakpoint(url, flow.method, "Request");
    if (!actions.length && !breakpoint) {
      return this.forward(flow, req, res, { method: flow.method, url, headers: flow.requestHeaders, body: new Uint8Array() }, true);
    }

    let edit: EditableRequest = { method: flow.method, url, headers: flow.requestHeaders, body: await this.readBody(req, flow) };
    if (actions.length && rewriteRequest(actions, edit)) {
      flow.tags.add("Rewritten");
      flow.ruleIds.Rewritten = rules.rewriteRule(url, flow.method, "Request")?.id;
    }
    if (breakpoint) {
      const decision = await this.pause(flow, "Request", edit, undefined);
      if (flow.isFinished) return; // client went away while paused
      if (decision.kind === "abort") return this.abort(flow, res);
      if (decision.kind === "response") return this.respond(flow, res, decision.response);
      edit = decision.request;
    }
    this.forward(flow, req, res, edit, false);
  }

  private readBody(req: http.IncomingMessage, flow: Flow): Promise<Buffer> {
    if (req.readableEnded) return Promise.resolve(flow.requestBody.bytes);
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        chunks.push(c);
        flow.requestBody.append(c);
        flow.requestBodySize += c.length;
      });
      req.once("end", () => resolve(Buffer.concat(chunks)));
      req.once("error", () => resolve(Buffer.concat(chunks)));
    });
  }

  private pause(flow: Flow, phase: RewritePhase, request: EditableRequest, response?: EditableResponse) {
    const rules = this.host.rules();
    flow.state = "paused";
    flow.tags.add("Breakpoint");
    flow.ruleIds.Breakpoint = rules.breakpoint(flow.url, flow.method, phase)?.id;
    this.host.publish(flow);
    return this.host.pause(flow, phase, request, response);
  }

  private abort(flow: Flow, res: http.ServerResponse): void {
    flow.tags.add("Aborted");
    flow.fail("Aborted at breakpoint");
    this.host.publish(flow);
    res.destroy();
  }

  /** Sends the request upstream. With `stream`, the client's body is piped through as it arrives. */
  private forward(flow: Flow, req: http.IncomingMessage, res: http.ServerResponse, edit: EditableRequest, stream: boolean): void {
    let u: URL;
    try {
      u = new URL(edit.url);
    } catch {
      return this.fail(flow, res, `Invalid URL: ${edit.url}`);
    }
    const scheme = u.protocol === "https:" ? "https" : "http";
    flow.method = edit.method.toUpperCase();
    flow.scheme = scheme;
    flow.host = u.hostname.replace(/^\[|\]$/g, "");
    flow.port = u.port ? Number(u.port) : scheme === "https" ? 443 : 80;
    flow.path = (u.pathname || "/") + u.search;
    flow.requestHeaders = edit.headers;
    if (!stream) {
      flow.requestBody.set(Buffer.from(edit.body));
      flow.requestBodySize = edit.body.length;
    }
    flow.state = "pending";
    this.host.publish(flow);

    const out = flat(edit.headers, (n) => HOP_BY_HOP.has(n) || n === "host");
    out.unshift("Host", header(edit.headers, "host") ?? flow.authority);
    if (stream) {
      const length = req.headers["content-length"];
      if (length !== undefined) out.push("Content-Length", length);
    } else if (edit.body.length > 0 || ["POST", "PUT", "PATCH"].includes(flow.method)) {
      out.push("Content-Length", String(edit.body.length));
    }

    const upstream = (scheme === "https" ? https : http).request({
      host: flow.host,
      port: flow.port,
      method: flow.method,
      path: flow.path,
      headers: out,
      setHost: false,
      agent: scheme === "https" ? this.agents.https : this.agents.http,
      servername: net.isIP(flow.host) ? undefined : flow.host,
      timeout: CONNECT_TIMEOUT,
    });
    let gotResponse = false;
    const timer = setTimeout(() => {
      upstream.destroy();
      this.fail(flow, res, `The server didn't respond within ${RESPONSE_TIMEOUT / 1000} seconds`, 504);
    }, RESPONSE_TIMEOUT);
    upstream.once("socket", (s) => s.setTimeout(0));
    upstream.on("timeout", () => upstream.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
    upstream.on("error", (e) => {
      clearTimeout(timer);
      if (flow.isFinished) return;
      const msg = gotResponse ? "The server closed the connection" : `Couldn't connect to ${flow.host}: ${describe(e)}`;
      this.fail(flow, res, msg);
    });
    res.once("close", () => {
      clearTimeout(timer);
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on("response", (up) => {
      clearTimeout(timer);
      gotResponse = true;
      this.onResponse(flow, res, up, edit);
    });

    if (stream) {
      relay(req, upstream, this.throttle, true, (c) => {
        flow.requestBody.append(c);
        flow.requestBodySize += c.length;
      });
    } else {
      const body = Buffer.from(edit.body);
      const delay = body.length ? this.throttle.reserve(body.length, true) : 0;
      if (delay > 0) setTimeout(() => upstream.end(body), delay);
      else upstream.end(body);
    }
  }

  private onResponse(flow: Flow, res: http.ServerResponse, up: http.IncomingMessage, sent: EditableRequest): void {
    flow.status = up.statusCode ?? 0;
    flow.statusText = up.statusMessage;
    flow.responseHeaders = fromRaw(up.rawHeaders);
    flow.state = "receiving";
    const rules = this.host.rules();
    const url = flow.url;
    const actions = rules.rewriteActions(url, flow.method, "Response");
    const breakpoint = rules.breakpoint(url, flow.method, "Response");
    const capture = (c: Buffer) => {
      flow.responseBody.append(c);
      flow.responseBodySize += c.length;
    };
    up.on("error", () => {
      if (!flow.isFinished) this.fail(flow, res, "The server closed the connection");
    });
    up.on("aborted", () => {
      if (!flow.isFinished) this.fail(flow, res, "The server closed the connection");
    });

    if (!actions.length && !breakpoint) {
      const out = flat(flow.responseHeaders, (n) => HOP_BY_HOP.has(n) && n !== "content-length");
      try {
        res.writeHead(flow.status, flow.statusText ?? "", out);
      } catch (e) {
        up.destroy();
        return this.fail(flow, res, `Invalid response from the server: ${(e as Error).message}`);
      }
      this.host.publish(flow);
      relay(up, res, this.throttle, false, capture, () => {
        flow.complete();
        this.host.publish(flow);
      });
      return;
    }

    this.host.publish(flow);
    const chunks: Buffer[] = [];
    up.on("data", (c: Buffer) => {
      chunks.push(c);
      capture(c);
    });
    up.once("end", async () => {
      let edit: EditableResponse = { status: flow.status!, headers: flow.responseHeaders, body: Buffer.concat(chunks) };
      if (actions.length && rewriteResponse(actions, edit)) {
        flow.tags.add("Rewritten");
        flow.ruleIds.Rewritten ??= rules.rewriteRule(url, flow.method, "Response")?.id;
      }
      if (breakpoint) {
        decodeForEditing(edit);
        const decision = await this.pause(flow, "Response", sent, edit);
        if (flow.isFinished) return;
        if (decision.kind === "abort") return this.abort(flow, res);
        if (decision.kind === "response") edit = decision.response;
      }
      this.respond(flow, res, edit);
    });
  }

  /** Answers the client with a complete response (Map Local, block, rewrite, breakpoint, errors). */
  private respond(flow: Flow, res: http.ServerResponse, r: EditableResponse, failure?: string): void {
    const body = Buffer.from(r.body);
    flow.status = r.status;
    flow.statusText = http.STATUS_CODES[r.status] ?? "";
    flow.responseHeaders = r.headers;
    flow.responseBody.set(body);
    flow.responseBodySize = body.length;
    flow.state = "receiving";
    const isHead = flow.method === "HEAD";
    const out = flat(r.headers, (n) => HOP_BY_HOP.has(n));
    if (!isHead && !noBodyStatus(r.status)) out.push("Content-Length", String(body.length));
    const finish = () => {
      if (failure) flow.fail(failure);
      else flow.complete();
      this.host.publish(flow);
    };
    if (res.headersSent || res.destroyed) {
      flow.fail(failure ?? "Client closed the connection");
      this.host.publish(flow);
      res.destroy();
      return;
    }
    try {
      res.writeHead(r.status, flow.statusText, out);
    } catch (e) {
      flow.fail(`Invalid response: ${(e as Error).message}`);
      this.host.publish(flow);
      res.destroy();
      return;
    }
    const send = () => {
      res.end(isHead || noBodyStatus(r.status) ? undefined : body);
      finish();
    };
    const delay = this.throttle.current ? this.throttle.reserve(body.length, false) : 0;
    if (delay > 0) setTimeout(send, delay);
    else send();
  }

  private fail(flow: Flow, res: http.ServerResponse, message: string, status = 502): void {
    if (res.headersSent) {
      flow.fail(message);
      this.host.publish(flow);
      res.destroy();
      return;
    }
    this.respond(flow, res, { status, headers: [TEXT], body: Buffer.from(`Traffy: ${message}\n`) }, message);
  }

  // ---------- WebSocket and other upgrades ----------

  private onUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer, fixed: Target | null): void {
    socket.on("error", () => {});
    const parsed = this.parseTarget(req, fixed);
    if (!parsed || this.isLoop(parsed.target)) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const conn = this.connOf(req.socket);
    const flow = this.startFlow(conn, req, parsed.target, parsed.path);
    const rules = this.host.rules();
    const block = rules.blockRule(flow.url, flow.method, false, flow.app);
    if (block && block.action !== "Hide") {
      flow.tags.add("Blocked");
      flow.ruleIds.Blocked = block.id;
      flow.suppressed = block.action === "Block & Hide";
      flow.status = 403;
      flow.complete();
      this.host.publish(flow);
      const text = `Blocked by Traffy (rule: ${block.name})\n`;
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`);
      return;
    }
    this.host.publish(flow);
    const t = parsed.target;
    const out = flat(flow.requestHeaders, (n) => n === "proxy-connection" || n === "proxy-authorization" || n === "keep-alive" || n === "host");
    out.unshift("Host", header(flow.requestHeaders, "host") ?? flow.authority);
    const upstream = (t.scheme === "https" ? https : http).request({
      host: t.host,
      port: t.port,
      method: flow.method,
      path: flow.path,
      headers: out,
      setHost: false,
      agent: false,
      servername: net.isIP(t.host) ? undefined : t.host,
      timeout: CONNECT_TIMEOUT,
    });
    upstream.on("timeout", () => upstream.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
    upstream.on("error", (e) => {
      if (flow.isFinished || flow.state === "tunnel") return;
      const msg = `Couldn't connect to ${t.host}: ${describe(e)}`;
      flow.fail(msg);
      this.host.publish(flow);
      const text = `Traffy: ${msg}\n`;
      socket.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`);
    });
    socket.once("close", () => upstream.destroy());

    const writeHead = (up: http.IncomingMessage) => {
      let s = `HTTP/1.1 ${up.statusCode} ${up.statusMessage ?? ""}\r\n`;
      for (let i = 0; i + 1 < up.rawHeaders.length; i += 2) s += `${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}\r\n`;
      socket.write(s + "\r\n");
    };

    upstream.on("upgrade", (up, upSocket: net.Socket, upHead: Buffer) => {
      upSocket.setTimeout(0);
      upSocket.setNoDelay(true);
      flow.status = up.statusCode;
      flow.statusText = up.statusMessage;
      flow.responseHeaders = fromRaw(up.rawHeaders);
      flow.isWebSocket = /websocket/i.test(String(up.headers.upgrade ?? ""));
      flow.state = "tunnel";
      writeHead(up);
      if (upHead.length) {
        socket.write(upHead);
        flow.bytesReceived += upHead.length;
      }
      if (head.length) {
        upSocket.write(head);
        flow.bytesSent += head.length;
      }
      this.host.publish(flow);
      this.pipeTunnel(flow, socket, upSocket);
    });
    upstream.on("response", (up) => {
      // The server declined the upgrade: pass its answer back and close.
      flow.status = up.statusCode;
      flow.statusText = up.statusMessage;
      flow.responseHeaders = fromRaw(up.rawHeaders);
      writeHead(up);
      up.on("data", (c: Buffer) => {
        flow.responseBody.append(c);
        flow.responseBodySize += c.length;
        socket.write(c);
      });
      up.once("end", () => {
        flow.complete();
        this.host.publish(flow);
        socket.end();
      });
    });
    upstream.end();
  }

  /** Relays both directions, counting bytes; publishes at most once a second. */
  private pipeTunnel(flow: Flow, client: net.Socket, server: net.Socket): void {
    let timer: NodeJS.Timeout | null = null;
    const changed = () => {
      timer ??= setTimeout(() => {
        timer = null;
        this.host.publish(flow);
      }, 1000);
    };
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      flow.endedAt = Date.now();
      client.destroy();
      server.destroy();
      this.host.publish(flow);
    };
    relay(client, server, this.throttle, true, (c) => {
      flow.bytesSent += c.length;
      changed();
    });
    relay(server, client, this.throttle, false, (c) => {
      flow.bytesReceived += c.length;
      changed();
    });
    client.once("close", close);
    server.once("close", close);
    server.on("error", () => {});
    // After one side finishes, give the other a moment to finish too, then close.
    const halfClosed = () => setTimeout(close, 10_000).unref();
    client.once("end", halfClosed);
    server.once("end", halfClosed);
  }

  // ---------- CONNECT ----------

  private onConnect(req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    socket.on("error", () => {});
    const auth = parseAuthority(req.url ?? "", 443);
    if (!auth) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    if (this.isLoop({ scheme: "https", ...auth })) {
      socket.end("HTTP/1.1 508 Loop Detected\r\nConnection: close\r\n\r\n");
      return;
    }
    const conn = this.connOf(socket);
    void this.connect(conn, req, socket, head, auth.host, auth.port);
  }

  private async connect(conn: Conn, req: http.IncomingMessage, socket: net.Socket, head: Buffer, host: string, port: number) {
    // Traffy's own replay of a request it already decrypted: decrypt it again, whatever the app,
    // Allow List or pinning state, so the replay is recorded and sees the same server.
    const token = req.headers[REPLAY_HEADER.toLowerCase()];
    const isReplay = typeof token === "string" && this.host.isReplay(token);
    let rules = this.host.rules();
    await this.awaitApp(conn, rules.needsAppAtConnect);
    rules = this.host.rules();
    const scheme = port === 80 ? "http" : "https";
    const tunnelUrl = `${scheme}://${host}${port === (scheme === "https" ? 443 : 80) ? "" : `:${port}`}`;
    const block = rules.blockRule(tunnelUrl, "CONNECT", true, conn.app);
    if (block && block.action !== "Hide") {
      const flow = new Flow(conn.id, scheme, host, port, "CONNECT", "");
      flow.isTunnel = true;
      flow.tags.add("Blocked");
      flow.ruleIds.Blocked = block.id;
      flow.suppressed = block.action === "Block & Hide";
      this.attachApp(conn, flow);
      flow.fail(`Blocked by Traffy (rule: ${block.name})`);
      this.host.publish(flow);
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const first = head.length ? Promise.resolve(head) : this.firstChunk(socket);
    const data = await first;
    if (!data) return;
    if (data[0] === 0x16) {
      const reason = isReplay ? null : this.passthroughReason(host, port, conn.app, rules);
      if (reason) return this.tunnel(conn, socket, data, host, port, reason);
      socket.unshift(data);
      return this.decrypt(conn, socket, host, port);
    }
    const prefix = data.subarray(0, 4).toString("latin1");
    if (HTTP_PREFIXES.some((p) => prefix.startsWith(p))) {
      socket.unshift(data);
      this.targets.set(socket, { scheme: "http", host, port });
      this.inner.emit("connection", socket);
      socket.resume();
      return;
    }
    this.tunnel(conn, socket, data, host, port, "Not HTTP or TLS traffic, so it's passed through as raw bytes.");
    void req;
  }

  private firstChunk(socket: net.Socket): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const onData = (d: Buffer) => {
        socket.pause();
        cleanup();
        resolve(d);
      };
      const onEnd = () => {
        cleanup();
        resolve(null);
      };
      const cleanup = () => {
        socket.off("data", onData);
        socket.off("end", onEnd);
        socket.off("close", onEnd);
      };
      socket.on("data", onData);
      socket.once("end", onEnd);
      socket.once("close", onEnd);
    });
  }

  private passthroughReason(host: string, port: number, app: AppIdentity | undefined, rules: CompiledRules): string | null {
    const d = this.host.decryption();
    const h = host.toLowerCase();
    if (!d.enabled) return "HTTPS decryption is turned off.";
    if (!rules.allowsDecryption(h, port, app)) return "Not on the Allow List, so Traffy passes it through without decrypting.";
    if (!d.caTrusted) return "The Traffy certificate isn't trusted yet, so HTTPS can't be decrypted.";
    if (d.pinned.has(h)) return "This app rejected Traffy's certificate earlier (likely SSL pinning), so the host is passed through untouched.";
    if (d.bypass.some((p) => hostMatches(h, p))) return "Host is on the SSL bypass list.";
    return null;
  }

  private decrypt(conn: Conn, socket: net.Socket, host: string, port: number): void {
    let ctx: tls.SecureContext;
    try {
      ctx = this.ca.secureContext(host);
    } catch (e) {
      return this.tunnel(conn, socket, Buffer.alloc(0), host, port, `Couldn't create a certificate: ${(e as Error).message}`);
    }
    const tlsSocket = new tls.TLSSocket(socket, {
      isServer: true,
      secureContext: ctx,
      ALPNProtocols: ["http/1.1"],
      SNICallback: (name, cb) => {
        try {
          cb(null, this.ca.secureContext(name || host));
        } catch (e) {
          cb(e as Error);
        }
      },
    });
    // TLSSocket reads the unshifted ClientHello itself; resuming the raw socket would steal it.
    let secure = false;
    tlsSocket.once("secure", () => {
      secure = true;
      this.strikes.delete(host.toLowerCase());
      this.conns.set(tlsSocket, conn);
      this.targets.set(tlsSocket, { scheme: "https", host, port });
      this.inner.emit("connection", tlsSocket);
    });
    tlsSocket.on("error", (e: Error & { code?: string }) => {
      if (secure) return;
      const msg = e.message || String(e);
      const explicit = /alert/i.test(msg) || /ALERT/.test(e.code ?? "");
      this.handshakeFailed(conn, host, port, explicit, msg.replace(/^.*?:\s*/, ""));
      tlsSocket.destroy();
    });
    tlsSocket.once("close", () => {
      if (!secure) this.handshakeFailed(conn, host, port, false, "the client closed the connection during the handshake");
      secure = true;
    });
  }

  /** The client refused our certificate. After two strikes (or one TLS alert) the host passes through from then on. */
  private handshakeFailed(conn: Conn, host: string, port: number, explicit: boolean, detail: string): void {
    const h = host.toLowerCase();
    const d = this.host.decryption();
    if (!d.caTrusted || d.pinned.has(h)) return;
    const strikes = (this.strikes.get(h) ?? 0) + (explicit ? 2 : 1);
    const learned = strikes >= 2;
    if (learned) {
      this.strikes.delete(h);
      this.host.learnedPinned(h);
    } else this.strikes.set(h, strikes);
    if (!explicit && !learned) return;
    const flow = new Flow(conn.id, "https", host, port, "CONNECT", "");
    flow.isTunnel = true;
    this.attachApp(conn, flow);
    flow.note = learned
      ? `The client rejected Traffy's certificate (${detail}). This usually means SSL pinning. Future connections to this host will pass through without decryption.`
      : `TLS handshake failed: ${detail}`;
    flow.fail("TLS handshake failed");
    this.host.publish(flow);
  }

  private tunnel(conn: Conn, client: net.Socket, first: Buffer, host: string, port: number, reason: string): void {
    const flow = new Flow(conn.id, port === 80 ? "http" : "https", host, port, "CONNECT", "");
    flow.isTunnel = true;
    flow.note = reason;
    flow.state = "tunnel";
    if (this.throttle.current) flow.tags.add("Throttled");
    this.attachApp(conn, flow);
    this.host.publish(flow);
    const server = net.connect({ host, port, timeout: CONNECT_TIMEOUT });
    server.once("timeout", () => server.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
    server.once("error", (e) => {
      if (flow.endedAt === undefined && !connected) {
        flow.fail(`Couldn't connect: ${describe(e)}`);
        this.host.publish(flow);
        client.destroy();
      }
    });
    let connected = false;
    server.once("connect", () => {
      connected = true;
      server.setTimeout(0);
      server.setNoDelay(true);
      if (first.length) {
        server.write(first);
        flow.bytesSent += first.length;
      }
      this.pipeTunnel(flow, client, server);
      client.resume();
    });
    client.once("close", () => {
      if (!connected) server.destroy();
    });
  }
}
