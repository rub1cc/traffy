// The engine's RPC surface (renderer ↔ engine over a MessagePort, main ↔ engine over parentPort).
import type {
  ActionResult,
  BreakpointDecision,
  CopyFormat,
  EngineState,
  FlowDetail,
  Groups,
  NetworkCondition,
  OverviewStats,
  RuleSet,
  Settings,
  SystemState,
  TrafficWindow,
  ViewQuery,
} from "./types";

export interface EngineApi {
  // the traffic view
  setQuery(q: ViewQuery): void;
  setRange(start: number, count: number): void;
  select(id: number | null): void;
  idsBetween(from: number, to: number): number[];
  /** Flow id at a position in the filtered list (keyboard navigation). */
  idAt(index: number): number | null;
  overview(): OverviewStats;
  detail(id: number): FlowDetail | null;
  clear(): void;
  remove(ids: number[]): void;
  snapshot(): { state: EngineState; groups: Groups };

  // exporting
  urls(ids: number[]): string[];
  har(ids: number[]): string;
  /** Requests as text for the clipboard. Fails with a message, e.g. for a binary body. */
  copyAs(ids: number[], format: CopyFormat): { text: string } | { error: string };
  /** Full decoded body, for saving to a file. */
  body(id: number, which: "request" | "response"): { bytes: Uint8Array; name: string } | null;
  /** Captured responses for these URLs (latest 2xx each, decoded), for rendering an HTML preview offline. */
  assets(urls: string[]): ({ bytes: Uint8Array; type: string } | null)[];

  // settings, rules and controls
  updateSettings(patch: Partial<Settings>): void;
  setRules(set: RuleSet): void;
  setNetworkCondition(c: NetworkCondition | null): void;
  resolvePaused(pauseId: string, decision: BreakpointDecision): boolean;
  replay(id: number): Promise<ActionResult>;
  regenerateCA(): void;
  regenerateAgentToken(): void;
  clearAgentLog(): void;
  restartProxy(): Promise<ActionResult>;
}

export type EngineMethod = keyof EngineApi;

/** Messages on an engine channel. */
export type EngineMessage =
  | { t: "call"; id: number; method: string; args: unknown[] }
  | { t: "reply"; id: number; ok: true; result: unknown }
  | { t: "reply"; id: number; ok: false; error: string }
  | { t: "push"; topic: "state"; data: EngineState }
  | { t: "push"; topic: "window"; data: TrafficWindow }
  | { t: "push"; topic: "groups"; data: Groups }
  | { t: "push"; topic: "detail"; data: FlowDetail | null }
  | { t: "push"; topic: "pinned"; data: string };

/** main → engine */
export type MainToEngine = { t: "system"; data: SystemState } | { t: "shutdown" } | { t: "renderer-port" } | Extract<EngineMessage, { t: "call" | "reply" }>;

/** What the engine asks of the main process. */
export interface MainApi {
  setCapture(on: boolean): Promise<ActionResult>;
}

export type MenuCommand =
  | "toggle-capture"
  | "clear"
  | "filters"
  | "find"
  | "overview"
  | "traffic"
  | "inspector-right"
  | "inspector-bottom"
  | "tools"
  | "breakpoints"
  | "settings"
  | "export-har";

/** What the preload script exposes as `window.traffy`. */
export interface TraffyBridge {
  platform: "darwin" | "win32" | "linux" | (string & {});
  setCapture(on: boolean): Promise<ActionResult>;
  installCert(): Promise<ActionResult>;
  removeCert(): Promise<ActionResult>;
  regenerateCert(): Promise<ActionResult>;
  refreshSystem(): Promise<void>;
  revealPath(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  pickFile(): Promise<string | null>;
  saveFile(name: string, data: Uint8Array | string): Promise<boolean>;
  appIcon(path: string): Promise<string | null>;
  copy(text: string): void;
  onMenu(listener: (cmd: MenuCommand) => void): () => void;
}
