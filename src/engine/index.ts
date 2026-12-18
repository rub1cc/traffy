// Utility-process entry: owns the proxy and all traffic data, talks to main over parentPort
// and to the renderer over a MessagePort that main hands over.
import * as path from "node:path";
import type { EngineMessage } from "@shared/api";
import type { ActionResult, SystemState } from "@shared/types";
import { Engine } from "./engine";

interface Port {
  postMessage(msg: unknown): void;
  on(event: "message", cb: (e: { data: unknown; ports: Port[] }) => void): void;
  on(event: "close", cb: () => void): void;
  start?(): void;
  close?(): void;
}

const parent = (process as unknown as { parentPort: Port }).parentPort;
const dataDir = process.env.TRAFFY_DATA_DIR!;

let nextCall = 1;
const mainReplies = new Map<number, (r: ActionResult) => void>();

const engine = new Engine({
  dataDir,
  resolverWorker: path.join(__dirname, "resolver-worker.js"),
  setCapture: (on) =>
    new Promise((resolve) => {
      const id = nextCall++;
      mainReplies.set(id, resolve);
      parent.postMessage({ t: "call", id, method: "setCapture", args: [on] });
    }),
});

const PUBLIC = new Set([
  "setQuery", "setRange", "select", "idsBetween", "idAt", "overview", "detail", "clear", "remove", "snapshot",
  "urls", "har", "body", "assets", "copyAs", "updateSettings", "setRules", "setNetworkCondition",
  "resolvePaused", "replay", "regenerateCA", "regenerateAgentToken", "clearAgentLog", "restartProxy",
]);

async function handleCall(port: Port, msg: Extract<EngineMessage, { t: "call" }>): Promise<void> {
  try {
    if (!PUBLIC.has(msg.method)) throw new Error(`Unknown method ${msg.method}`);
    const fn = (engine as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.method];
    const result = await fn.apply(engine, msg.args);
    port.postMessage({ t: "reply", id: msg.id, ok: true, result });
  } catch (e) {
    port.postMessage({ t: "reply", id: msg.id, ok: false, error: (e as Error).message ?? String(e) });
  }
}

let rendererOff: (() => void) | null = null;

function attachRenderer(port: Port): void {
  rendererOff?.();
  port.on("message", (e) => {
    const msg = e.data as EngineMessage;
    if (msg?.t === "call") void handleCall(port, msg);
  });
  port.start?.();
  const push = (topic: string) => (data: unknown) => port.postMessage({ t: "push", topic, data });
  rendererOff = engine.subscribe({
    state: push("state"),
    window: push("window"),
    groups: push("groups"),
    detail: push("detail"),
    pinned: push("pinned"),
  });
  port.on("close", () => {
    rendererOff?.();
    rendererOff = null;
  });
}

parent.on("message", (e) => {
  const msg = e.data as { t: string; data?: unknown };
  switch (msg?.t) {
    case "renderer-port":
      if (e.ports[0]) attachRenderer(e.ports[0]);
      break;
    case "system":
      engine.setSystem(msg.data as SystemState);
      break;
    case "call":
      void handleCall(parent, msg as unknown as Extract<EngineMessage, { t: "call" }>);
      break;
    case "reply": {
      const r = msg as unknown as Extract<EngineMessage, { t: "reply" }>;
      mainReplies.get(r.id)?.(r.ok ? (r.result as ActionResult) : { ok: false, message: r.error });
      mainReplies.delete(r.id);
      break;
    }
    case "shutdown":
      void engine.stop().finally(() => process.exit(0));
      break;
  }
});

// Main only needs the state (port, CA path, settings) to drive OS integration.
engine.subscribe({ state: (s) => parent.postMessage({ t: "push", topic: "state", data: s }) });

process.on("uncaughtException", (e) => {
  // A bad connection must never take the proxy down.
  console.error("[engine]", e);
});

void engine.start();
