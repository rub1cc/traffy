import * as path from "node:path";
import * as tls from "node:tls";
import type { EngineApi } from "@shared/api";
import type {
  CopyFormat,
  ActionResult,
  BreakpointDecision,
  EditableRequest,
  EditableResponse,
  EngineState,
  FlowDetail,
  Groups,
  NetworkCondition,
  PausedInfo,
  RewritePhase,
  RuleSet,
  Settings,
  SystemState,
  TrafficWindow,
} from "@shared/types";
import { newId } from "@shared/rules";
import { CertificateAuthority } from "./ca";
import { asText, decodedBody } from "./decode";
import type { Flow } from "./flow";
import type { McpHost, McpStatus } from "./mcp/host";
import { curlCommand, harDocument } from "./mcp/json";
import { ReplayRegistry, sendReplay } from "./mcp/replay";
import { McpServer } from "./mcp/server";
import { ProxyServer, type Decryption, type ProxyHost } from "./proxy";
import { ProcessResolver } from "./resolver";
import { CompiledRules } from "./rules";
import { Persistence } from "./settings";
import { fetchFor, headerBlock, powershellFor } from "./snippets";
import { FlowStore } from "./store";
import { Throttle } from "./throttle";

const TICK_MS = 150;
const DETAIL_MIN_INTERVAL = 400;

export interface EnginePush {
  state(s: EngineState): void;
  window(w: TrafficWindow): void;
  groups(g: Groups): void;
  detail(d: FlowDetail | null): void;
  pinned(host: string): void;
}

export interface EngineOptions {
  dataDir: string;
  /** Path of the resolver worker script; null disables app identification. */
  resolverWorker?: string | null;
  /** Asks the main process to switch the system proxy. */
  setCapture?: (on: boolean) => Promise<ActionResult>;
  /** Don't start the MCP server (tests). */
  noAgents?: boolean;
}

const defaultSystem = (dataDir: string): SystemState => ({
  platform: process.platform,
  captureOn: false,
  certStatus: "notInstalled",
  busy: null,
  proxySupported: false,
  exePath: process.execPath,
  bridgeCommand: [],
  bridgeEnv: {},
  dataDir,
  version: "",
});

interface Paused {
  info: PausedInfo;
  resolve: (d: BreakpointDecision) => void;
}

/** Everything that isn't UI or OS integration: proxy, store, rules, agents. Runs in a utility process. */
export class Engine implements McpHost, EngineApi {
  readonly store: FlowStore;
  readonly dataDir: string;
  readonly ca: CertificateAuthority;
  private readonly throttle = new Throttle();
  private readonly persistence: Persistence;
  private readonly resolver: ProcessResolver | null;
  private readonly replays = new ReplayRegistry();
  private proxy: ProxyServer | null = null;
  private mcp: McpServer | null = null;
  private settingsValue: Settings;
  private ruleSet: RuleSet;
  private compiled: CompiledRules;
  private pinned = new Set<string>();
  private system: SystemState;
  private proxyState: EngineState["proxy"];
  private networkCondition: NetworkCondition | null = null;
  private pausedMap = new Map<string, Paused>();
  private flowListeners = new Set<(f: Flow) => void>();
  private pausedListeners = new Set<() => void>();
  private outputs = new Set<Partial<EnginePush>>();
  private timer: NodeJS.Timeout | null = null;
  private stateQueued = false;
  private lastDetail = { id: -1, revision: -1, at: 0 };

  constructor(private readonly opts: EngineOptions) {
    this.dataDir = opts.dataDir;
    this.persistence = new Persistence(opts.dataDir);
    this.settingsValue = this.persistence.loadSettings();
    this.pinned = new Set(this.settingsValue.pinnedHosts.map((h) => h.toLowerCase()));
    this.ruleSet = this.persistence.loadRules();
    this.compiled = new CompiledRules(this.ruleSet);
    this.ca = new CertificateAuthority(opts.dataDir);
    this.store = new FlowStore(() => this.compiled);
    this.system = defaultSystem(opts.dataDir);
    this.proxyState = { running: false, port: this.settingsValue.port };
    this.resolver = opts.resolverWorker === null ? null : new ProcessResolver(opts.resolverWorker ?? undefined);
    // Upstream TLS trusts the OS store too, so corporate roots work.
    try {
      tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]);
    } catch {
      /* older runtimes: bundled roots only */
    }
  }

  async start(): Promise<void> {
    await this.startProxy();
    if (!this.opts.noAgents) await this.applyAgents();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.queueState();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.persistence.flush();
    for (const p of this.pausedMap.values()) p.resolve({ kind: "abort" });
    this.pausedMap.clear();
    this.mcp?.stop();
    await this.proxy?.close();
    this.resolver?.close();
  }

  subscribe(out: Partial<EnginePush>): () => void {
    this.outputs.add(out);
    out.state?.(this.state());
    if (out.window || out.groups) this.store.resend();
    return () => this.outputs.delete(out);
  }

  private emit<K extends keyof EnginePush>(key: K, ...args: Parameters<EnginePush[K]>): void {
    for (const o of this.outputs) (o[key] as ((...a: unknown[]) => void) | undefined)?.(...args);
  }

  // ---------- proxy ----------

  private proxyHost(): ProxyHost {
    return {
      rules: () => this.compiled,
      decryption: (): Decryption => ({
        enabled: this.settingsValue.decryptEnabled,
        caTrusted: this.system.certStatus === "trusted",
        bypass: this.settingsValue.bypassHosts,
        pinned: this.pinned,
      }),
      publish: (f) => {
        this.store.publish(f);
        if (this.flowListeners.size && this.store.get(f.id)) for (const l of this.flowListeners) l(f);
      },
      pause: (f, phase, req, res) => this.pause(f, phase, req, res),
      cancelPause: (flowId) => this.cancelPause(flowId),
      learnedPinned: (host) => {
        if (this.pinned.has(host)) return;
        this.pinned.add(host);
        this.updateSettings({ pinnedHosts: [...this.settingsValue.pinnedHosts, host] });
        this.emit("pinned", host);
      },
      claimReplay: (token, flowId) => this.replays.claim(token, flowId),
      isReplay: (token) => this.replays.isPending(token),
      replayApp: (id) => this.store.get(id)?.app,
    };
  }

  private async startProxy(): Promise<void> {
    await this.proxy?.close();
    const port = this.settingsValue.port;
    const proxy = new ProxyServer(this.ca, this.throttle, this.resolver, this.proxyHost());
    try {
      await proxy.listen(port);
      this.proxy = proxy;
      this.proxyState = { running: true, port: proxy.port };
    } catch (e) {
      this.proxy = null;
      const code = (e as NodeJS.ErrnoException).code;
      this.proxyState = {
        running: false,
        port,
        error:
          code === "EADDRINUSE"
            ? `Port ${port} is already in use. Choose another port in Settings.`
            : code === "EACCES"
              ? `Not allowed to use port ${port}. Choose a port above 1024.`
              : `Couldn't start the proxy: ${(e as Error).message}`,
      };
    }
    this.queueState();
  }

  async restartProxy(): Promise<ActionResult> {
    await this.startProxy();
    return this.proxyState.running ? { ok: true } : { ok: false, message: this.proxyState.error };
  }

  get proxyPort(): number {
    return this.proxyState.port;
  }

  // ---------- breakpoints ----------

  private pause(flow: Flow, phase: RewritePhase, request: EditableRequest, response?: EditableResponse): Promise<BreakpointDecision> {
    return new Promise((resolve) => {
      const pauseId = newId();
      this.pausedMap.set(pauseId, {
        info: { pauseId, flowId: flow.id, phase, request, response, app: flow.app?.name },
        resolve,
      });
      this.queueState();
      for (const l of this.pausedListeners) l();
    });
  }

  private cancelPause(flowId: number): void {
    for (const [id, p] of this.pausedMap) {
      if (p.info.flowId === flowId) {
        this.pausedMap.delete(id);
        p.resolve({ kind: "abort" });
        this.queueState();
      }
    }
  }

  paused(): PausedInfo[] {
    return [...this.pausedMap.values()].map((p) => p.info);
  }

  resolvePaused(pauseId: string, decision: BreakpointDecision): boolean {
    const p = this.pausedMap.get(pauseId);
    if (!p) return false;
    this.pausedMap.delete(pauseId);
    p.resolve(decision);
    this.queueState();
    return true;
  }

  // ---------- state ----------

  setSystem(s: SystemState): void {
    this.system = s;
    this.queueState();
  }

  private state(): EngineState {
    return {
      settings: this.settingsValue,
      rules: this.ruleSet,
      proxy: this.proxyState,
      networkCondition: this.networkCondition,
      paused: this.paused(),
      agent: this.mcp?.state() ?? {
        running: false,
        endpoint: `http://127.0.0.1:${this.settingsValue.mcpPort}/mcp`,
        token: "",
        log: [],
        active: [],
      },
      system: this.system,
      ca: { path: this.ca.certPath, sha1: this.ca.sha1, expires: this.ca.expires },
      flowCount: this.store.count,
    };
  }

  private queueState(): void {
    if (this.stateQueued) return;
    this.stateQueued = true;
    setImmediate(() => {
      this.stateQueued = false;
      this.emit("state", this.state());
    });
  }

  private tick(): void {
    const r = this.store.tick();
    if (r.groups) this.emit("groups", r.groups);
    if (r.window) this.emit("window", r.window);
    const id = this.store.selectedId;
    const f = id === null ? undefined : this.store.get(id);
    const now = Date.now();
    if (r.selectedChanged || (f && f.revision !== this.lastDetail.revision)) {
      const idChanged = (id ?? -1) !== this.lastDetail.id;
      // A growing body re-sends the detail at most a few times a second.
      if (idChanged || now - this.lastDetail.at >= DETAIL_MIN_INTERVAL || f?.isFinished) {
        this.lastDetail = { id: id ?? -1, revision: f?.revision ?? -1, at: now };
        this.emit("detail", f ? this.store.detail(f.id, this.ruleSet) : null);
      }
    }
  }

  snapshot(): { state: EngineState; groups: Groups } {
    return { state: this.state(), groups: this.store.groups() };
  }

  // ---------- EngineApi: view ----------

  setQuery(q: Parameters<EngineApi["setQuery"]>[0]): void {
    this.store.setQuery(q);
  }

  setRange(start: number, count: number): void {
    this.store.setRange(start, count);
  }

  select(id: number | null): void {
    this.store.select(id);
    this.lastDetail.id = -2; // force a push
  }

  idsBetween(from: number, to: number): number[] {
    return this.store.idsBetween(from, to);
  }

  idAt(index: number): number | null {
    return this.store.idAt(index) ?? null;
  }

  overview() {
    return this.store.overview();
  }

  detail(id: number): FlowDetail | null {
    return this.store.detail(id, this.ruleSet);
  }

  clear(): void {
    this.store.clear();
    this.queueState();
  }

  remove(ids: number[]): void {
    this.store.remove(ids);
  }

  // ---------- EngineApi: exporting ----------

  copyAs(ids: number[], format: CopyFormat): { text: string } | { error: string } {
    const flows = ids.map((id) => this.store.get(id)).filter((f): f is Flow => !!f && (format === "url" || !f.isTunnel));
    if (!flows.length) return { error: "These requests are no longer available." };
    if (format === "har") return { text: JSON.stringify(harDocument(flows), null, 2) };
    const request = (f: Flow) => ({ method: f.method, url: f.url, headers: f.requestHeaders, body: f.requestBody.bytes });
    const many = (fn: (f: Flow) => string, sep: string) => ({ text: flows.map(fn).join(sep) });
    switch (format) {
      case "url":
        return many((f) => f.url, "\n");
      case "curl":
        return many((f) => curlCommand(f), "\n\n");
      case "powershell":
        return many((f) => powershellFor(request(f)), "\n\n");
      case "fetch":
        return many((f) => fetchFor(request(f), "browser"), "\n\n");
      case "fetch-node":
        return many((f) => fetchFor(request(f), "node"), "\n\n");
    }
    const f = flows[0];
    switch (format) {
      case "request-headers":
        return { text: headerBlock(`${f.method} ${f.path} HTTP/1.1`, f.requestHeaders) };
      case "response-headers":
        if (f.status === undefined) return { error: "There's no response yet." };
        return { text: headerBlock(`HTTP/1.1 ${f.status} ${f.statusText ?? ""}`.trimEnd(), f.responseHeaders) };
      case "request-body":
      case "response-body": {
        const req = format === "request-body";
        const bytes = decodedBody(req ? f.requestBody.bytes : f.responseBody.bytes, req ? f.requestHeaders : f.responseHeaders);
        if (!bytes.length) return { error: req ? "This request has no body." : "This response has no body." };
        const text = asText(bytes);
        return text === null ? { error: "The body is binary. Use Save in the Body tab instead." } : { text };
      }
    }
    return { error: "Unknown copy format." };
  }

  urls(ids: number[]): string[] {
    return ids.map((id) => this.store.get(id)?.url).filter((u): u is string => !!u);
  }

  har(ids: number[]): string {
    const flows = ids.map((id) => this.store.get(id)).filter((f): f is Flow => !!f);
    return JSON.stringify(harDocument(flows), null, 2);
  }

  assets(urls: string[]): ({ bytes: Uint8Array; type: string } | null)[] {
    const want = new Set(urls.slice(0, 400));
    const found = new Map<string, Flow>();
    const flows = this.store.all();
    for (let i = flows.length - 1; i >= 0 && found.size < want.size; i--) {
      const f = flows[i];
      const status = f.status ?? 0;
      if (status < 200 || status >= 300 || f.state !== "completed" || found.has(f.url) || !want.has(f.url)) continue;
      found.set(f.url, f);
    }
    let budget = 16 * 1024 * 1024; // inlined as base64 into the preview, so keep it modest
    return urls.map((url) => {
      const f = found.get(url);
      if (!f || !want.has(url)) return null;
      const bytes = decodedBody(f.responseBody.bytes, f.responseHeaders);
      if (!bytes.length || bytes.length > 8 * 1024 * 1024 || bytes.length > budget) return null;
      budget -= bytes.length;
      return { bytes, type: (f.responseContentType ?? "").split(";")[0].trim().toLowerCase() };
    });
  }

  body(id: number, which: "request" | "response"): { bytes: Uint8Array; name: string } | null {
    const f = this.store.get(id);
    if (!f) return null;
    const buf = which === "request" ? f.requestBody : f.responseBody;
    const headers = which === "request" ? f.requestHeaders : f.responseHeaders;
    const bytes = decodedBody(buf.bytes, headers);
    const ct = (which === "request" ? f.requestContentType : f.responseContentType)?.toLowerCase() ?? "";
    let base = path.posix.basename(f.pathOnly) || f.host;
    base = base.replace(/[^\w.-]+/g, "_").slice(0, 80) || "body";
    const ext = ct.includes("json")
      ? ".json"
      : ct.includes("html")
        ? ".html"
        : ct.includes("javascript")
          ? ".js"
          : ct.includes("css")
            ? ".css"
            : ct.includes("xml")
              ? ".xml"
              : ct.startsWith("image/")
                ? `.${ct.slice(6).split(/[;+]/)[0]}`
                : ct.startsWith("text/")
                  ? ".txt"
                  : "";
    const name = path.extname(base) || !ext ? base : base + ext;
    return { bytes: new Uint8Array(bytes), name };
  }

  // ---------- settings, rules and controls ----------

  settings(): Settings {
    return this.settingsValue;
  }

  updateSettings(patch: Partial<Settings>): void {
    const before = this.settingsValue;
    this.settingsValue = { ...before, ...patch };
    if (patch.pinnedHosts) this.pinned = new Set(this.settingsValue.pinnedHosts.map((h) => h.toLowerCase()));
    this.persistence.saveSettings(this.settingsValue);
    if (patch.port !== undefined && patch.port !== before.port) void this.startProxy();
    if (
      (patch.mcpEnabled !== undefined && patch.mcpEnabled !== before.mcpEnabled) ||
      (patch.mcpPort !== undefined && patch.mcpPort !== before.mcpPort)
    ) {
      void this.applyAgents();
    }
    this.queueState();
  }

  rules(): RuleSet {
    return this.ruleSet;
  }

  compiledRules(): CompiledRules {
    return this.compiled;
  }

  setRules(set: RuleSet): void {
    this.ruleSet = set;
    this.compiled = new CompiledRules(set);
    this.persistence.saveRules(set);
    this.store.rulesChanged();
    this.queueState();
  }

  setNetworkCondition(c: NetworkCondition | null): void {
    this.networkCondition = c;
    this.throttle.set(c);
    this.queueState();
  }

  setCapture(on: boolean): Promise<ActionResult> {
    return this.opts.setCapture ? this.opts.setCapture(on) : Promise.resolve({ ok: false, message: "Not available." });
  }

  regenerateCA(): void {
    this.ca.regenerate();
    this.queueState();
  }

  async replay(id: number): Promise<ActionResult> {
    const f = this.store.get(id);
    if (!f) return { ok: false, message: "That request is no longer in the list." };
    if (f.isTunnel) return { ok: false, message: "Encrypted tunnels can't be replayed." };
    if (!this.proxyState.running) return { ok: false, message: this.proxyState.error ?? "Traffy's proxy isn't running." };
    const req: EditableRequest = { method: f.method, url: f.url, headers: f.requestHeaders, body: f.requestBody.bytes };
    try {
      const r = await sendReplay(req, { port: this.proxyState.port, token: this.replays.register(f.id), registry: this.replays, caPem: this.ca.pem, timeoutMs: 60_000 });
      return { ok: true, flowId: r.flowId };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  // ---------- agents (MCP) ----------

  private async applyAgents(): Promise<void> {
    this.mcp?.stop();
    this.mcp = null;
    if (this.settingsValue.mcpEnabled) {
      this.mcp = new McpServer(this, { version: process.env.TRAFFY_VERSION || undefined });
      try {
        await this.mcp.start(this.settingsValue.mcpPort);
      } catch {
        /* state() carries the error */
      }
    }
    this.queueState();
  }

  regenerateAgentToken(): void {
    this.mcp?.regenerateToken();
    this.queueState();
  }

  clearAgentLog(): void {
    this.mcp?.clearLog?.();
    this.queueState();
  }

  agentChanged(): void {
    this.queueState();
  }

  caPem(): string {
    return this.ca.pem;
  }

  status(): McpStatus {
    return {
      proxyRunning: this.proxyState.running,
      port: this.proxyState.port,
      proxyError: this.proxyState.error,
      capturing: this.system.captureOn,
      caTrusted: this.system.certStatus === "trusted",
      decryptEnabled: this.settingsValue.decryptEnabled,
      networkCondition: this.networkCondition,
    };
  }

  onFlow(listener: (f: Flow) => void): () => void {
    this.flowListeners.add(listener);
    return () => this.flowListeners.delete(listener);
  }

  onPaused(listener: () => void): () => void {
    this.pausedListeners.add(listener);
    return () => this.pausedListeners.delete(listener);
  }

  registerReplay(originalId: number): string {
    return this.replays.register(originalId);
  }
}
