// The renderer's direct line to the engine (a MessagePort handed over by main).
import { useEffect, useState, useSyncExternalStore } from "react";
import type { EngineApi, EngineMessage, TraffyBridge } from "@shared/api";
import type { EngineState, FlowDetail, Groups, TrafficWindow } from "@shared/types";

declare global {
  interface Window {
    traffy: TraffyBridge;
  }
}

export const bridge = window.traffy;

type Topic = "state" | "window" | "groups" | "detail" | "pinned";

class EngineClient {
  private port: MessagePort | null = null;
  private queue: unknown[] = [];
  private nextId = 1;
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<Topic, Set<(data: unknown) => void>>();
  /** Last value of each topic, so late subscribers start with data. */
  readonly latest: { state?: EngineState; window?: TrafficWindow; groups?: Groups; detail?: FlowDetail | null } = {};

  constructor() {
    window.addEventListener("message", (e) => {
      if (e.data !== "engine-port" || !e.ports[0]) return;
      this.attach(e.ports[0]);
    });
  }

  private attach(port: MessagePort): void {
    this.port?.close();
    this.port = port;
    port.onmessage = (e) => this.onMessage(e.data as EngineMessage);
    port.start();
    for (const m of this.queue) port.postMessage(m);
    this.queue = [];
    // A new port means a fresh (or restarted) engine: re-send the view.
    this.emit("reconnect" as Topic, null);
  }

  private onMessage(msg: EngineMessage): void {
    if (msg.t === "reply") {
      const c = this.calls.get(msg.id);
      this.calls.delete(msg.id);
      if (!c) return;
      if (msg.ok) c.resolve(msg.result);
      else c.reject(new Error(msg.error));
    } else if (msg.t === "push") {
      if (msg.topic !== "pinned") (this.latest as Record<string, unknown>)[msg.topic] = msg.data;
      this.emit(msg.topic, msg.data);
    }
  }

  private emit(topic: Topic, data: unknown): void {
    for (const l of this.listeners.get(topic) ?? []) l(data);
  }

  on(topic: Topic | "reconnect", listener: (data: unknown) => void): () => void {
    const set = this.listeners.get(topic as Topic) ?? new Set();
    set.add(listener);
    this.listeners.set(topic as Topic, set);
    return () => set.delete(listener);
  }

  call<K extends keyof EngineApi>(method: K, ...args: Parameters<EngineApi[K]>): Promise<Awaited<ReturnType<EngineApi[K]>>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      const msg = { t: "call", id, method, args };
      if (this.port) this.port.postMessage(msg);
      else this.queue.push(msg);
    });
  }

  /** Fire and forget, for calls whose result doesn't matter. */
  send<K extends keyof EngineApi>(method: K, ...args: Parameters<EngineApi[K]>): void {
    this.call(method, ...args).catch(() => {});
  }
}

export const engine = new EngineClient();

function useTopic<T>(topic: Topic): T | undefined {
  return useSyncExternalStore(
    (cb) => engine.on(topic, cb),
    () => (engine.latest as Record<string, unknown>)[topic] as T | undefined
  );
}

export const useEngineState = () => useTopic<EngineState>("state");
export const useTrafficWindow = () => useTopic<TrafficWindow>("window");
export const useGroups = () => useTopic<Groups>("groups");
export const useDetail = () => useTopic<FlowDetail | null>("detail");

/** App icons, fetched once per path. */
const iconCache = new Map<string, string | null>();
const iconWaiters = new Map<string, Promise<string | null>>();

export function useAppIcon(path: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(() => (path ? (iconCache.get(path) ?? null) : null));
  useEffect(() => {
    if (!path) return setUrl(null);
    if (iconCache.has(path)) return setUrl(iconCache.get(path) ?? null);
    let live = true;
    let p = iconWaiters.get(path);
    if (!p) {
      p = bridge.appIcon(path).catch(() => null);
      iconWaiters.set(path, p);
    }
    void p.then((u) => {
      iconCache.set(path, u);
      if (live) setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [path]);
  return url;
}
