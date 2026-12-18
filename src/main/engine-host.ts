import * as path from "node:path";
import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from "electron";
import type { EngineApi, EngineMessage } from "@shared/api";
import type { ActionResult, EngineState, SystemState } from "@shared/types";

type Handler = (state: EngineState) => void;

/** Runs the engine in a utility process, restarts it if it dies, and wires renderers to it directly. */
export class EngineHost {
  private child: UtilityProcess | null = null;
  private stopping = false;
  private nextId = 1;
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Set<Handler>();
  private system: SystemState | null = null;
  private renderer: WebContents | null = null;
  state: EngineState | null = null;
  onCrash: (() => void) | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly mainApi: { setCapture(on: boolean): Promise<ActionResult> }
  ) {}

  start(): void {
    this.stopping = false;
    const child = utilityProcess.fork(path.join(__dirname, "engine.js"), [], {
      serviceName: "Traffy Engine",
      env: { ...process.env, TRAFFY_DATA_DIR: this.dataDir, TRAFFY_VERSION: process.env.TRAFFY_VERSION ?? "" },
      stdio: "inherit",
    });
    this.child = child;
    child.on("message", (msg: EngineMessage) => this.onMessage(msg));
    child.once("exit", () => {
      if (this.child !== child) return;
      this.child = null;
      for (const c of this.calls.values()) c.reject(new Error("The engine stopped."));
      this.calls.clear();
      if (this.stopping) return;
      this.onCrash?.();
      setTimeout(() => {
        if (this.stopping) return;
        this.start();
        if (this.system) this.sendSystem(this.system);
        if (this.renderer && !this.renderer.isDestroyed()) this.connect(this.renderer);
      }, 500);
    });
  }

  private onMessage(msg: EngineMessage): void {
    switch (msg.t) {
      case "push":
        if (msg.topic === "state") {
          this.state = msg.data;
          for (const l of this.listeners) l(msg.data);
        }
        break;
      case "reply": {
        const c = this.calls.get(msg.id);
        this.calls.delete(msg.id);
        if (!c) break;
        if (msg.ok) c.resolve(msg.result);
        else c.reject(new Error(msg.error));
        break;
      }
      case "call":
        if (msg.method === "setCapture") {
          void this.mainApi
            .setCapture(Boolean(msg.args[0]))
            .then((result) => this.child?.postMessage({ t: "reply", id: msg.id, ok: true, result }));
        }
        break;
    }
  }

  onState(l: Handler): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Gives the renderer its own channel to the engine, so traffic data never passes through main. */
  connect(contents: WebContents): void {
    this.renderer = contents;
    if (!this.child) return;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ t: "renderer-port" }, [port1]);
    contents.postMessage("engine-port", null, [port2]);
  }

  sendSystem(s: SystemState): void {
    this.system = s;
    this.child?.postMessage({ t: "system", data: s });
  }

  call<K extends keyof EngineApi>(method: K, ...args: Parameters<EngineApi[K]>): Promise<Awaited<ReturnType<EngineApi[K]>>> {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error("The engine isn't running."));
      const id = this.nextId++;
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.child.postMessage({ t: "call", id, method, args });
    });
  }

  /** Asks the engine to flush and exit; kills it if it takes too long. */
  stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ t: "shutdown" });
    });
  }
}
