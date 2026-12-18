// What the MCP server needs from the engine. Implemented by Engine (src/engine/engine.ts).
import type {
  ActionResult,
  BreakpointDecision,
  NetworkCondition,
  PausedInfo,
  RuleSet,
  Settings,
} from "@shared/types";
import type { Flow } from "../flow";
import type { FlowStore } from "../store";
import type { CompiledRules } from "../rules";

export interface McpStatus {
  proxyRunning: boolean;
  port: number;
  proxyError?: string;
  /** The system proxy points at Traffy. */
  capturing: boolean;
  caTrusted: boolean;
  decryptEnabled: boolean;
  networkCondition: NetworkCondition | null;
}

export interface McpHost {
  readonly store: FlowStore;
  readonly dataDir: string;
  /** PEM of Traffy's root CA, for replaying HTTPS through the proxy. */
  caPem(): string;
  settings(): Settings;
  updateSettings(patch: Partial<Settings>): void;
  rules(): RuleSet;
  compiledRules(): CompiledRules;
  /** Persists, recompiles and broadcasts. */
  setRules(set: RuleSet): void;
  status(): McpStatus;
  /** Asks the main process to switch the system proxy. */
  setCapture(on: boolean): Promise<ActionResult>;
  setNetworkCondition(c: NetworkCondition | null): void;
  paused(): PausedInfo[];
  resolvePaused(pauseId: string, decision: BreakpointDecision): boolean;
  /** Called for every flow the store records or updates. Returns an unsubscribe function. */
  onFlow(listener: (f: Flow) => void): () => void;
  /** Called when a breakpoint pauses a flow. Returns an unsubscribe function. */
  onPaused(listener: () => void): () => void;
  /** Register a replay of `originalId`: returns a token for the X-Traffy-Replay header. */
  registerReplay(originalId: number): string;
  /** Agent log/activity/running state changed: rebroadcast to the UI. */
  agentChanged(): void;
}
