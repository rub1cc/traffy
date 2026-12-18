// MCP over Streamable HTTP on 127.0.0.1 only.
// Every request needs the access token. Responses are plain JSON (no SSE stream), which the spec allows.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type * as net from "node:net";
import * as path from "node:path";
import type { AgentLogEntry, AgentState } from "@shared/types";
import type { McpHost } from "./host";
import {
  initializeResult,
  prettyClientName,
  rpcError,
  rpcResult,
  SERVER_INFO_VERSION,
  type Json,
  type JsonObject,
} from "./protocol";
import { callTool, permissionsOf, toolDefinitions, type ToolEnv } from "./tools";

const MAX_BODY = 32 * 1024 * 1024;
const LOG_LIMIT = 300;
const ACTIVE_WINDOW = 300_000;

// ---------- access token ----------

export const tokenPath = (dataDir: string) => path.join(dataDir, "agent-token");

export function loadToken(dataDir: string): string | null {
  try {
    const t = fs.readFileSync(tokenPath(dataDir), "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

export function regenerateToken(dataDir: string): string {
  const t = "trf_" + crypto.randomBytes(32).toString("hex");
  const file = tokenPath(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, t, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* not supported on this file system */
  }
  return t;
}

export const loadOrCreateToken = (dataDir: string) => loadToken(dataDir) ?? regenerateToken(dataDir);

function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function isLocalOrigin(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

interface HttpReply {
  status: number;
  body?: string;
  headers?: [string, string][];
}

const jsonError = (status: number, message: string, headers: [string, string][] = []): HttpReply => ({
  status,
  body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }),
  headers,
});

export interface McpServerOptions {
  /** Traffy's version, reported by get_status and in HAR exports. */
  version?: string;
}

export class McpServer {
  private server: http.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private port = 0;
  private running = false;
  private error: string | undefined;
  private token = "";
  private log: AgentLogEntry[] = [];
  private nextLogId = 1;
  /** Agent name → last request time. */
  private lastSeen = new Map<string, number>();
  /** Session id → client name. */
  private sessions = new Map<string, string>();
  private readonly env: ToolEnv;

  constructor(
    private readonly host: McpHost,
    opts: McpServerOptions = {}
  ) {
    this.env = {
      host,
      version: opts.version ?? SERVER_INFO_VERSION,
      record: (agent, tool, ok, detail) => this.record(agent, tool, ok, detail),
    };
  }

  // ---------- lifecycle ----------

  async start(port: number): Promise<void> {
    this.stop();
    this.running = false;
    this.error = undefined;
    this.port = port;
    this.token = loadOrCreateToken(this.host.dataDir);
    const server = http.createServer({ keepAlive: true }, (req, res) => this.onRequest(req, res));
    server.on("connection", (s: net.Socket) => {
      this.sockets.add(s);
      s.once("close", () => this.sockets.delete(s));
    });
    server.on("clientError", (_e, socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      this.error =
        err.code === "EADDRINUSE" ? `Port ${port} is already in use. Choose another port.` : `Couldn't start on port ${port}: ${err.message}`;
      this.host.agentChanged();
      throw new Error(this.error);
    }
    server.on("error", () => {});
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
    this.running = true;
    this.host.agentChanged();
  }

  stop(): void {
    const s = this.server;
    this.server = null;
    this.running = false;
    if (!s) return;
    s.close();
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
  }

  /** The port actually listened on (useful when started on port 0). */
  get listeningPort(): number {
    return this.port;
  }

  state(): AgentState {
    return {
      running: this.running,
      error: this.error,
      endpoint: `http://127.0.0.1:${this.port}/mcp`,
      token: this.token,
      log: this.log,
      active: this.activeAgents(),
    };
  }

  regenerateToken(): string {
    this.token = regenerateToken(this.host.dataDir);
    this.host.agentChanged();
    return this.token;
  }

  clearLog(): void {
    this.log = [];
    this.host.agentChanged();
  }

  // ---------- sessions and activity ----------

  private agentName(session: string | undefined): string {
    return (session && this.sessions.get(session)) || "Agent";
  }

  private record(agent: string, tool: string, ok: boolean, detail: string): void {
    const now = Date.now();
    this.lastSeen.set(agent, now);
    this.log.unshift({ id: this.nextLogId++, date: now, agent, tool, ok, detail });
    if (this.log.length > LOG_LIMIT) this.log.length = LOG_LIMIT;
    this.host.agentChanged();
  }

  private touch(agent: string): void {
    this.lastSeen.set(agent, Date.now());
    this.host.agentChanged();
  }

  /** Agents seen in the last few minutes. */
  activeAgents(now = Date.now()): string[] {
    return [...this.lastSeen]
      .filter(([, t]) => now - t < ACTIVE_WINDOW)
      .map(([name]) => name)
      .sort();
  }

  // ---------- HTTP ----------

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) tooLarge = true;
      else chunks.push(c);
    });
    req.on("error", () => res.destroy());
    req.on("end", () => {
      if (tooLarge) {
        this.write(res, { status: 413 }, false);
        return;
      }
      this.route(req, Buffer.concat(chunks)).then(
        (reply) => this.write(res, reply, true),
        (e) => this.write(res, jsonError(500, String((e as Error)?.message ?? e)), true)
      );
    });
  }

  private write(res: http.ServerResponse, r: HttpReply, keepAlive: boolean): void {
    if (res.destroyed || res.headersSent) return;
    const headers: [string, string][] = [...(r.headers ?? [])];
    const has = (n: string) => headers.some(([k]) => k.toLowerCase() === n);
    if (r.body !== undefined && !has("content-type")) headers.push(["Content-Type", "application/json"]);
    const body = r.body === undefined ? Buffer.alloc(0) : Buffer.from(r.body, "utf8");
    headers.push(["Content-Length", String(body.length)]);
    if (!keepAlive) headers.push(["Connection", "close"]);
    res.writeHead(r.status, headers.flat());
    res.end(body);
  }

  private async route(req: http.IncomingMessage, body: Buffer): Promise<HttpReply> {
    const url = req.url ?? "";
    const p = url.split("?", 1)[0];
    if (p !== "/mcp" && p !== "/mcp/") {
      return { status: 404, body: "Not found. The MCP endpoint is /mcp.\n", headers: [["Content-Type", "text/plain"]] };
    }
    // DNS-rebinding guard: browsers send Origin; only local pages may talk to us.
    const origin = req.headers.origin;
    if (origin !== undefined && !isLocalOrigin(origin)) return jsonError(403, "Origin not allowed");
    const auth = req.headers.authorization;
    if (auth === undefined || !this.token || !constantTimeEqual(auth, `Bearer ${this.token}`)) {
      return jsonError(401, "Missing or wrong access token. Copy the setup from Traffy → Settings → Agents.", [
        ["WWW-Authenticate", "Bearer"],
      ]);
    }
    const sessionHeader = req.headers["mcp-session-id"];
    const session = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
    switch (req.method) {
      case "POST":
        return this.post(body, session);
      case "DELETE":
        if (session) this.sessions.delete(session);
        return { status: 200 };
      default:
        return { status: 405, headers: [["Allow", "POST, DELETE"]] };
    }
  }

  private async post(body: Buffer, session: string | undefined): Promise<HttpReply> {
    let json: unknown;
    try {
      json = JSON.parse(body.toString("utf8"));
    } catch {
      json = undefined;
    }
    // Like JSONSerialization: only an object or an array is a valid top level.
    if (typeof json !== "object" || json === null) {
      return { status: 200, body: JSON.stringify(rpcError(null, -32700, "Parse error")) };
    }
    const batch = Array.isArray(json);
    const messages: unknown[] = batch ? (json as unknown[]) : [json];
    let newSession: string | undefined;
    const replies: JsonObject[] = [];
    for (const m of messages) {
      if (typeof m !== "object" || m === null || Array.isArray(m)) {
        replies.push(rpcError(null, -32600, "Invalid Request"));
        continue;
      }
      const out = await this.handle(m as Record<string, unknown>, session);
      if (out.newSession) newSession = out.newSession;
      if (out.reply) replies.push(out.reply);
    }
    const headers: [string, string][] = newSession ? [["Mcp-Session-Id", newSession]] : [];
    if (!replies.length) return { status: 202, headers };
    return { status: 200, body: JSON.stringify(batch ? replies : replies[0]), headers };
  }

  /** One JSON-RPC message. */
  private async handle(msg: Record<string, unknown>, session: string | undefined): Promise<{ reply?: JsonObject; newSession?: string }> {
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const id = (msg.id ?? null) as Json;
    const method = msg.method;
    if (typeof method !== "string") {
      // A response from the client (we never send requests) or garbage.
      return { reply: hasId ? rpcError(id, -32600, "Invalid Request") : undefined };
    }
    const params = (typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params) ? msg.params : {}) as Record<
      string,
      unknown
    >;
    if (!hasId) return {}; // notification: nothing to answer

    switch (method) {
      case "initialize": {
        const client = params.clientInfo as Record<string, unknown> | undefined;
        const raw = typeof client?.name === "string" ? client.name : "Agent";
        const name = prettyClientName(raw);
        const sid = crypto.randomUUID().toUpperCase();
        this.sessions.set(sid, name);
        this.touch(name);
        return { reply: rpcResult(id, initializeResult(params.protocolVersion)), newSession: sid };
      }
      case "ping":
        return { reply: rpcResult(id, {}) };
      case "tools/list":
        this.touch(this.agentName(session));
        return { reply: rpcResult(id, { tools: toolDefinitions(permissionsOf(this.host)) }) };
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const args = params.arguments;
        const raw = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
        const r = await callTool(this.env, name, raw, this.agentName(session));
        return { reply: rpcResult(id, r) };
      }
      case "resources/list":
        return { reply: rpcResult(id, { resources: [] }) };
      case "resources/templates/list":
        return { reply: rpcResult(id, { resourceTemplates: [] }) };
      case "prompts/list":
        return { reply: rpcResult(id, { prompts: [] }) };
      default:
        return { reply: rpcError(id, -32601, `Method not found: ${method}`) };
    }
  }
}
