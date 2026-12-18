// Types shared by the engine (utility process), the main process and the renderer.
// Rule types are also the JSON shape of rules.json.

export interface HeaderField {
  name: string;
  value: string;
}

export type FlowState = "pending" | "paused" | "receiving" | "completed" | "tunnel" | "failed";

/** What "Copy" puts on the clipboard. The first five and "har" work on several requests at once. */
export type CopyFormat =
  | "url"
  | "curl"
  | "powershell"
  | "fetch"
  | "fetch-node"
  | "har"
  | "request-headers"
  | "response-headers"
  | "request-body"
  | "response-body";

export type FlowTag = "Map Local" | "Rewritten" | "Breakpoint" | "Aborted" | "Throttled" | "Replayed" | "Blocked";

export type ContentCategory =
  | "JSON" | "HTML" | "JS" | "CSS" | "Image" | "Font" | "Media" | "XML" | "Text" | "Form" | "Binary"
  | "WebSocket" | "Tunnel" | "—";

export interface AppIdentity {
  /** Bundle path for macOS apps, executable path otherwise. */
  id: string;
  name: string;
  bundleId?: string;
  isBundle: boolean;
}

/** One row of the traffic list: everything the table shows, nothing heavy. */
export interface FlowRow {
  id: number;
  connectionId: number;
  startedAt: number;
  /** Milliseconds, once finished. */
  duration?: number;
  scheme: string;
  host: string;
  port: number;
  method: string;
  path: string;
  isTunnel: boolean;
  isWebSocket: boolean;
  status?: number;
  state: FlowState;
  error?: string;
  tags: FlowTag[];
  /** Rule that caused each tag, for "Show … Rule". */
  ruleIds: Partial<Record<FlowTag, string>>;
  category: ContentCategory;
  /** Response body size, or bytes received for tunnels and WebSockets. */
  size: number;
  requestSize: number;
  app?: AppIdentity;
  replayOf?: number;
}

export interface BodyPayload {
  /** Decoded (decompressed) bytes, possibly cut to a display limit. */
  bytes: Uint8Array;
  /** Size on the wire. */
  size: number;
  /** Size after decoding, when known. */
  decodedSize: number;
  /** The capture kept only part of the body (20 MB limit). */
  captureTruncated: boolean;
  /** `bytes` holds only the start of the decoded body. */
  displayTruncated: boolean;
  contentType?: string;
  encoding?: string;
}

export interface FlowDetail extends FlowRow {
  statusText?: string;
  note?: string;
  endedAt?: number;
  requestHeaders: HeaderField[];
  responseHeaders: HeaderField[];
  requestBody: BodyPayload;
  responseBody: BodyPayload;
  bytesSent: number;
  bytesReceived: number;
  /** Rule names per tag, for rules that still exist. */
  ruleNames: Partial<Record<FlowTag, string>>;
}

// ---------- rules (rules.json) ----------

export interface URLMatcher {
  pattern: string;
  isRegex: boolean;
  method: string;
}

export interface MapLocalRule {
  id: string;
  name: string;
  enabled: boolean;
  matcher: URLMatcher;
  source: "File" | "Text";
  filePath: string;
  body: string;
  statusCode: number;
  headers: string;
}

export type RewritePhase = "Request" | "Response";
export type RewriteKind = "Set Header" | "Remove Header" | "Replace Body" | "Find & Replace in Body" | "Set Status Code";

export interface RewriteAction {
  id: string;
  phase: RewritePhase;
  kind: RewriteKind;
  /** Header name, or the text to find. */
  key: string;
  /** Header value, replacement body/text, or status code. */
  value: string;
}

export interface RewriteRule {
  id: string;
  name: string;
  enabled: boolean;
  matcher: URLMatcher;
  actions: RewriteAction[];
}

export interface BreakpointRule {
  id: string;
  name: string;
  enabled: boolean;
  matcher: URLMatcher;
  onRequest: boolean;
  onResponse: boolean;
}

export type AccessAction = "Hide" | "Block & Hide" | "Block & Show";

export interface AccessRule {
  id: string;
  name: string;
  enabled: boolean;
  matcher: URLMatcher;
  /** App name or bundle id; empty means any app. */
  app: string;
  action: AccessAction;
}

export interface RuleSet {
  mapLocalEnabled: boolean;
  rewriteEnabled: boolean;
  breakpointsEnabled: boolean;
  mapLocal: MapLocalRule[];
  rewrites: RewriteRule[];
  breakpoints: BreakpointRule[];
  blockListEnabled: boolean;
  blockList: AccessRule[];
  allowListEnabled: boolean;
  allowList: AccessRule[];
}

export interface NetworkCondition {
  name: string;
  /** Extra round-trip delay; one-way latency is half of this. */
  latencyMs: number;
  /** 0 means unlimited. */
  downKbps: number;
  upKbps: number;
}

// ---------- filtering ----------

export type FilterField =
  | "All" | "URL" | "Host" | "Path" | "Query String" | "Request Header" | "Response Header"
  | "Request Body" | "Response Body" | "Method" | "Status Code" | "Type" | "Content Type" | "App"
  | "Duration (ms)" | "Request Body Size (KB)" | "Response Body Size (KB)";

export type FilterOperator =
  | "Contains" | "Doesn't Contain" | "Equals" | "Doesn't Equal" | "Starts With" | "Ends With" | "Matches Regex"
  | "=" | "≠" | ">" | "≥" | "<" | "≤";

export interface FilterRule {
  id: string;
  enabled: boolean;
  field: FilterField;
  op: FilterOperator;
  value: string;
}

export interface FilterPreset {
  id: string;
  name: string;
  matchAny: boolean;
  rules: FilterRule[];
}

export type TrafficChip =
  | "All" | "JSON" | "HTML" | "JS" | "CSS" | "Images" | "Media" | "WebSocket" | "Encrypted" | "Errors" | "Modified";

export type TrafficScope =
  | { kind: "all" }
  | { kind: "app"; id: string }
  | { kind: "appHost"; id: string; host: string }
  | { kind: "host"; host: string };

export type SortKey = "id" | "status" | "method" | "host" | "path" | "app" | "type" | "size" | "duration";

export interface ViewQuery {
  scope: TrafficScope;
  search: string;
  rules: FilterRule[];
  matchAny: boolean;
  sort: { key: SortKey; desc: boolean };
}

/** The visible window of the filtered, sorted list. */
export interface TrafficWindow {
  /** All recorded flows. */
  total: number;
  /** Flows that pass the current view. */
  matched: number;
  /** Index of rows[0] within the matched list. */
  start: number;
  rows: FlowRow[];
  /** Bumped whenever the matched list changes, so the UI can keep its selection stable. */
  version: number;
  /** Position of the selected flow in the matched list, or -1. */
  selectedIndex: number;
  /** Which flow selectedIndex belongs to, so the UI never scrolls to a previous selection's position. */
  selectedId: number | null;
}

export interface HostCount {
  host: string;
  count: number;
}

export interface AppGroup {
  /** App id, or "unknown". */
  id: string;
  app?: AppIdentity;
  name: string;
  count: number;
  hosts: HostCount[];
}

export interface Groups {
  apps: AppGroup[];
  hosts: HostCount[];
}

// ---------- breakpoints ----------

export interface EditableRequest {
  method: string;
  url: string;
  headers: HeaderField[];
  body: Uint8Array;
}

export interface EditableResponse {
  status: number;
  headers: HeaderField[];
  body: Uint8Array;
}

export interface PausedInfo {
  pauseId: string;
  flowId: number;
  phase: RewritePhase;
  request: EditableRequest;
  response?: EditableResponse;
  app?: string;
}

export type BreakpointDecision =
  | { kind: "abort" }
  | { kind: "request"; request: EditableRequest }
  | { kind: "response"; response: EditableResponse };

// ---------- settings and state ----------

export type AgentPermission = "read" | "replay" | "rules" | "control" | "breakpoints";

export interface Settings {
  port: number;
  captureOnLaunch: boolean;
  captureWasOn: boolean;
  decryptEnabled: boolean;
  bypassHosts: string[];
  pinnedHosts: string[];
  onboarded: boolean;
  filterPresets: FilterPreset[];
  customCondition: NetworkCondition;
  mcpEnabled: boolean;
  mcpPort: number;
  mcpShowSecrets: boolean;
  mcpAllow: Record<AgentPermission, boolean>;
}

export type CertStatus = "trusted" | "untrusted" | "notInstalled";

/** Owned by the main process (OS integration), mirrored into the engine state. */
export interface SystemState {
  platform: "darwin" | "win32" | "linux" | (string & {});
  captureOn: boolean;
  certStatus: CertStatus;
  /** Set while a system action runs ("capture", "trust", …). */
  busy: string | null;
  /** Whether Traffy can switch the system proxy on this platform. */
  proxySupported: boolean;
  proxyNote?: string;
  /** Path of the Traffy executable, for agent setup commands. */
  exePath: string;
  /** How agents launch the MCP bridge: [command, ...args]. */
  bridgeCommand: string[];
  bridgeEnv: Record<string, string>;
  dataDir: string;
  version: string;
}

export interface AgentLogEntry {
  id: number;
  date: number;
  agent: string;
  tool: string;
  ok: boolean;
  detail: string;
}

export interface AgentState {
  running: boolean;
  error?: string;
  endpoint: string;
  token: string;
  log: AgentLogEntry[];
  active: string[];
}

export interface EngineState {
  settings: Settings;
  rules: RuleSet;
  proxy: { running: boolean; port: number; error?: string };
  networkCondition: NetworkCondition | null;
  paused: PausedInfo[];
  agent: AgentState;
  system: SystemState;
  ca: { path: string; sha1: string; expires: number };
  flowCount: number;
}

// ---------- overview ----------

export interface OverviewStats {
  total: number;
  pending: number;
  errors: number;
  successes: number;
  bytesUp: number;
  bytesDown: number;
  avgDuration?: number;
  p95Duration?: number;
  first?: number;
  last?: number;
  bucketMs: number;
  origin: number;
  buckets: { ok: number; bad: number; pending: number; up: number; down: number }[];
  peakRate: number;
  statusClasses: { id: string; label: string; count: number }[];
  apps: { id: string; app?: AppIdentity; name: string; requests: number; errors: number; bytes: number; up: number }[];
  domains: { id: string; requests: number; errors: number; bytes: number }[];
  domainCount: number;
  types: { label: string; count: number; bytes: number }[];
  /** Median finish time of finished requests, for the response-times chart. */
  p50Duration?: number;
  /** Finished requests by how long they took: under 100 ms, 100–300 ms, 300 ms–1 s, 1–3 s, 3 s or more. */
  timings: { label: string; count: number }[];
  /** Hosts with the most failed requests. */
  errorDomains: { id: string; requests: number; errors: number }[];
  /** The biggest responses, largest first. */
  largest: { id: number; method: string; host: string; path: string; category: string; size: number }[];
  /** The slowest finished requests, slowest first. */
  slowest: { id: number; method: string; host: string; path: string; status?: number; duration: number }[];
  /** How much HTTPS Traffy could read: decrypted, passed through still encrypted, or plain HTTP. */
  https: { decrypted: number; encrypted: number; plain: number; hosts: { id: string; count: number }[] };
}

export interface ActionResult {
  ok: boolean;
  message?: string;
  /** For a replay: the new request's id. */
  flowId?: number;
}
