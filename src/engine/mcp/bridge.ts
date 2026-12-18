// `ELECTRON_RUN_AS_NODE=1 <Traffy> mcp-bridge.js`: an MCP stdio server for agents that launch a
// command. It relays each JSON-RPC message to the running app's HTTP
// endpoint, starting Traffy in the background if needed. When Traffy can't be reached it still
// answers, explaining what to do.
//
// Only node: builtins and pure modules (protocol.ts, @shared types) may be imported here: this file
// is bundled on its own and must not pull in Electron or the engine.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import type { AgentPermission } from "@shared/types";
import {
  allowedPermissions,
  initializeResult,
  rpcError,
  rpcResult,
  toolDefinitions,
  toolErrorResult,
  type Json,
  type JsonObject,
} from "./protocol";

const DEFAULT_MCP_PORT = 9091;
const DEFAULT_PROXY_PORT = 9090;
/** wait_for_request can take up to 300 s. */
const FORWARD_TIMEOUT = 360_000;
const BUNDLE_ID = "local.traffy.app";

/** Electron's userData directory for an app named "Traffy", or TRAFFY_DATA_DIR. */
export function dataDirectory(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.TRAFFY_DATA_DIR) return env.TRAFFY_DATA_DIR;
  const home = os.homedir();
  switch (platform) {
    case "darwin":
      return path.join(home, "Library", "Application Support", "Traffy");
    case "win32":
      return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Traffy");
    default:
      return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Traffy");
  }
}

interface BridgeSettings {
  port: number;
  proxyPort: number;
  enabled: boolean;
  allow: Partial<Record<AgentPermission, boolean>>;
}

const validPort = (v: unknown): number | undefined =>
  Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536 ? (v as number) : undefined;

type Forward = { kind: "ok"; body: Buffer } | { kind: "unreachable" } | { kind: "rejected"; why: string };

export interface BridgeOptions {
  dataDir?: string;
  write?: (line: string) => void;
  /** Starts Traffy; resolves once the launch command ran. Default: launch the app. */
  launch?: () => Promise<boolean>;
  /** Whether Traffy is running at all. Default: something listens on its proxy port. */
  isRunning?: (s: BridgeSettings) => Promise<boolean>;
}

export class Bridge {
  readonly dataDir: string;
  private sessionId: string | undefined;
  private launching: Promise<string | null> | null = null;
  private readonly out: (line: string) => void;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly opts: BridgeOptions = {}) {
    this.dataDir = opts.dataDir ?? dataDirectory();
    this.out = opts.write ?? ((line) => process.stdout.write(line + "\n"));
  }

  settings(): BridgeSettings {
    let raw: Record<string, unknown> = {};
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dataDir, "settings.json"), "utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) raw = v;
    } catch {
      /* no settings yet: Traffy's defaults */
    }
    const allow = raw.mcpAllow && typeof raw.mcpAllow === "object" ? (raw.mcpAllow as BridgeSettings["allow"]) : {};
    return {
      port: validPort(raw.mcpPort) ?? DEFAULT_MCP_PORT,
      proxyPort: validPort(raw.port) ?? DEFAULT_PROXY_PORT,
      enabled: typeof raw.mcpEnabled === "boolean" ? raw.mcpEnabled : false,
      allow,
    };
  }

  token(): string | null {
    try {
      const t = fs.readFileSync(path.join(this.dataDir, "agent-token"), "utf8").trim();
      return t || null;
    } catch {
      return null;
    }
  }

  /** Handles one line from stdin. */
  receive(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return Promise.resolve();
    const p = this.process(trimmed).catch(() => {});
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
    return p;
  }

  /** Waits for replies still in flight, at most `ms`. */
  async drain(ms: number): Promise<void> {
    await Promise.race([Promise.all([...this.inFlight]), new Promise((r) => setTimeout(r, ms).unref())]);
  }

  private writeJSON(v: JsonObject): void {
    this.out(JSON.stringify(v));
  }

  private async process(data: string): Promise<void> {
    let message: Record<string, unknown> | undefined;
    try {
      const v = JSON.parse(data);
      if (v && typeof v === "object" && !Array.isArray(v)) message = v;
    } catch {
      message = undefined;
    }

    let result = await this.forward(data);
    if (result.kind === "unreachable") {
      const problem = await this.startTraffyIfNeeded();
      if (problem) {
        this.replyLocally(message, problem);
        return;
      }
      result = await this.forward(data);
    }
    switch (result.kind) {
      case "ok":
        if (result.body.length) this.out(result.body.toString("utf8").trimEnd());
        return;
      case "unreachable":
        this.replyLocally(
          message,
          `Traffy isn't answering on 127.0.0.1:${this.settings().port}. Open Traffy → Settings → Agents to check agent access.`
        );
        return;
      case "rejected":
        this.replyLocally(message, result.why);
    }
  }

  forward(data: string): Promise<Forward> {
    const token = this.token();
    if (!token) return Promise.resolve({ kind: "unreachable" });
    const port = this.settings().port;
    const body = Buffer.from(data, "utf8");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "X-Traffy-Bridge": "1",
      "Content-Length": String(body.length),
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    return new Promise((resolve) => {
      let done = false;
      const finish = (f: Forward) => {
        if (!done) {
          done = true;
          resolve(f);
        }
      };
      const req = http.request({ host: "127.0.0.1", port, path: "/mcp", method: "POST", headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", () => finish({ kind: "unreachable" }));
        res.on("end", () => {
          const sid = res.headers["mcp-session-id"];
          if (typeof sid === "string" && sid) this.sessionId = sid;
          const status = res.statusCode ?? 0;
          if (status === 200 || status === 202 || status === 204) finish({ kind: "ok", body: Buffer.concat(chunks) });
          else if (status === 401) {
            finish({
              kind: "rejected",
              why: "Traffy rejected the access token. If you regenerated it, restart this agent's Traffy connection.",
            });
          } else finish({ kind: "rejected", why: `Traffy answered HTTP ${status}.` });
        });
      });
      req.setTimeout(FORWARD_TIMEOUT, () => req.destroy(new Error("timeout")));
      req.on("error", () => finish({ kind: "unreachable" }));
      req.end(body);
    });
  }

  /** Returns a problem description, or null once Traffy should be reachable. */
  private async startTraffyIfNeeded(): Promise<string | null> {
    const s = this.settings();
    if (!s.enabled || !this.token()) {
      return "Agent access is off in Traffy. Ask the user to open Traffy → Settings → Agents and turn on “Allow AI agents to connect”.";
    }
    const running = await (this.opts.isRunning ?? defaultIsRunning)(s);
    if (running) {
      return (await this.waitForPort(3_000)) ? null : `Traffy is open but not answering on port ${s.port}. Check Traffy → Settings → Agents.`;
    }
    if (this.launching) {
      // Another message already started Traffy: wait for the same outcome.
      return this.launching;
    }
    this.launching = (async () => {
      const launched = await (this.opts.launch ?? launchTraffy)().catch(() => false);
      if (!launched) return "Traffy isn't running. Ask the user to open it.";
      return (await this.waitForPort(20_000)) ? null : "Traffy was started but isn't answering yet. Try again in a moment.";
    })();
    return this.launching;
  }

  private async waitForPort(ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if ((await this.forward('{"jsonrpc":"2.0","id":"probe","method":"ping"}')).kind === "ok") return true;
      await new Promise((r) => setTimeout(r, 400));
    }
    return false;
  }

  /** Answers without the app, so the agent sees why Traffy's tools aren't working. */
  private replyLocally(message: Record<string, unknown> | undefined, problem: string): void {
    if (!message || !Object.prototype.hasOwnProperty.call(message, "id")) return; // notifications need no answer
    const id = (message.id ?? null) as Json;
    const params = (message.params && typeof message.params === "object" ? message.params : {}) as Record<string, unknown>;
    switch (message.method) {
      case "initialize":
        this.writeJSON(rpcResult(id, initializeResult(params.protocolVersion, `\n\nRight now Traffy can't be reached: ${problem}`)));
        return;
      case "ping":
        this.writeJSON(rpcResult(id, {}));
        return;
      case "tools/list":
        this.writeJSON(rpcResult(id, { tools: toolDefinitions(allowedPermissions(this.settings().allow)) }));
        return;
      case "tools/call":
        this.writeJSON(rpcResult(id, toolErrorResult(problem)));
        return;
      case "resources/list":
        this.writeJSON(rpcResult(id, { resources: [] }));
        return;
      case "prompts/list":
        this.writeJSON(rpcResult(id, { prompts: [] }));
        return;
      default:
        this.writeJSON(rpcError(id, -32000, problem));
    }
  }
}

/** Traffy is running if something accepts connections on its proxy port. */
function defaultIsRunning(s: BridgeSettings): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port: s.proxyPort });
    const done = (v: boolean) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(500, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

function run(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.once("error", () => resolve(false));
    p.once("exit", (code) => resolve(code === 0));
  });
}

/** Starts Traffy in the background: the .app bundle on macOS, otherwise the executable itself. */
export async function launchTraffy(): Promise<boolean> {
  const exe = process.execPath;
  if (process.platform === "darwin") {
    const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
    const script = process.argv[1] ?? "";
    const devRoot = devAppRoot(script);
    if (m && !devRoot) return run("/usr/bin/open", ["-g", "-j", m[1], "--args", "--background"]);
    if (!devRoot && (await run("/usr/bin/open", ["-g", "-j", "-b", BUNDLE_ID, "--args", "--background"]))) return true;
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const root = devAppRoot(process.argv[1] ?? "");
  const args = root ? [root, "--background"] : ["--background"];
  return new Promise((resolve) => {
    try {
      const child = spawn(exe, args, { detached: true, stdio: "ignore", env, windowsHide: false });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * When running from a development build (out/main/mcp-bridge.js next to package.json, not inside
 * app.asar), the Electron binary needs the app directory as its first argument.
 */
function devAppRoot(script: string): string | null {
  if (!script || script.includes("app.asar")) return null;
  const root = path.resolve(path.dirname(script), "..", "..");
  return fs.existsSync(path.join(root, "package.json")) ? root : null;
}

export async function main(): Promise<void> {
  const bridge = new Bridge();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => void bridge.receive(line));
  await new Promise<void>((resolve) => rl.once("close", () => resolve()));
  await bridge.drain(5_000);
  process.exit(0);
}

if (!process.env.VITEST) void main();
