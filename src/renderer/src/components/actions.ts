// Actions shared by the traffic list, the inspector and the sidebar.
import type { AccessAction, EngineState, FlowRow, FlowTag, RuleSet } from "@shared/types";
import { newAccessRule, newBreakpoint, newMapLocal, newMatcher, newRewrite } from "@shared/rules";
import { bridge, engine } from "../lib/engine";
import type { Page, ToolsTab } from "../lib/nav";
import { utf8 } from "../lib/util";
import { formatJSON, jsonError, looksLikeJSON } from "./CodeEditor";
import { notify, type MenuItem } from "./ui";

const setRules = (state: EngineState, patch: Partial<RuleSet>) => engine.send("setRules", { ...state.rules, ...patch });

export function decryptHost(state: EngineState, host: string): void {
  const h = host.toLowerCase();
  engine.send("updateSettings", {
    pinnedHosts: state.settings.pinnedHosts.filter((p) => p.toLowerCase() !== h),
    bypassHosts: state.settings.bypassHosts.filter((p) => p.toLowerCase() !== h),
  });
  notify(`New connections to ${host} will be decrypted.`);
}

export function dontDecryptHost(state: EngineState, host: string): void {
  const h = host.toLowerCase();
  if (!state.settings.bypassHosts.some((p) => p.toLowerCase() === h)) {
    engine.send("updateSettings", { bypassHosts: [...state.settings.bypassHosts, h] });
  }
  notify(`New connections to ${host} will pass through without decryption.`);
}

const pathOnly = (f: FlowRow) => f.path.split("?")[0];
export const urlOf = (f: FlowRow) => {
  const def = f.scheme === "https" ? 443 : 80;
  const host = f.host.includes(":") ? `[${f.host}]` : f.host;
  const authority = f.port === def ? host : `${host}:${f.port}`;
  return f.isTunnel ? `${f.scheme}://${authority}` : `${f.scheme}://${authority}${f.path}`;
};

export async function addMapLocal(state: EngineState, f: FlowRow): Promise<string> {
  const d = await engine.call("detail", f.id);
  const keep = (d?.responseHeaders ?? []).filter((h) =>
    ["content-type", "cache-control", "access-control-allow-origin"].includes(h.name.toLowerCase())
  );
  const rule = newMapLocal({
    name: `${f.method} ${f.host}${pathOnly(f)}`,
    matcher: newMatcher({ pattern: urlOf(f), method: f.method }),
    statusCode: f.status ?? 200,
    headers: keep.map((h) => `${h.name}: ${h.value}`).join("\n"),
    body: readable((d && utf8(d.responseBody.bytes)) ?? ""),
  });
  setRules(state, { mapLocal: [...state.rules.mapLocal, rule] });
  return rule.id;
}

/** JSON bodies arrive minified; open them pretty-printed so they're easy to edit. */
function readable(body: string): string {
  return body.length < 1_000_000 && looksLikeJSON(body) && !jsonError(body) ? formatJSON(body, false) : body;
}

export function addBreakpoint(state: EngineState, f: FlowRow): string {
  const rule = newBreakpoint({ name: `${f.host}${pathOnly(f)}`, matcher: newMatcher({ pattern: urlOf(f).split("?")[0] + "*" }) });
  setRules(state, { breakpointsEnabled: true, breakpoints: [...state.rules.breakpoints, rule] });
  return rule.id;
}

export function addRewrite(state: EngineState, f: FlowRow): string {
  const rule = newRewrite({ name: `${f.host}${pathOnly(f)}`, matcher: newMatcher({ pattern: urlOf(f).split("?")[0] + "*" }) });
  setRules(state, { rewrites: [...state.rules.rewrites, rule] });
  return rule.id;
}

export function addAccessRule(state: EngineState, f: FlowRow, byApp: boolean, action: AccessAction): string {
  const authority = urlOf({ ...f, isTunnel: true }).replace(/^\w+:\/\//, "");
  const rule =
    byApp && f.app
      ? newAccessRule({ action, app: f.app.bundleId ?? f.app.name, name: `${action} ${f.app.name}` })
      : newAccessRule({ action, name: `${action} ${f.host}`, matcher: newMatcher({ pattern: `${authority}/*` }) });
  setRules(state, { blockListEnabled: true, blockList: [...state.rules.blockList, rule] });
  return rule.id;
}

export const TAG_TAB: Partial<Record<FlowTag, ToolsTab>> = {
  "Map Local": "mapLocal",
  Rewritten: "rewrite",
  Breakpoint: "breakpoints",
  Blocked: "blockList",
};

export const TAG_SHORT: Record<FlowTag, string> = {
  "Map Local": "Map Local",
  Rewritten: "Rewrite",
  Breakpoint: "Breakpoint",
  Aborted: "Aborted",
  Throttled: "Throttled",
  Replayed: "Replayed",
  Blocked: "Block",
};

export async function copyCurl(id: number): Promise<void> {
  const c = await engine.call("curl", id);
  if (c) {
    bridge.copy(c);
    notify("Copied as cURL.");
  }
}

export async function replay(id: number): Promise<void> {
  const r = await engine.call("replay", id);
  if (!r.ok) notify(r.message ?? "Replay failed.", "error");
}

/** The right-click menu of one or more requests. */
export function flowMenu(
  state: EngineState,
  flows: FlowRow[],
  nav: (p: Page) => void,
  showOnly: (host: string) => void
): MenuItem[] {
  const items: MenuItem[] = [];
  const f = flows.length === 1 ? flows[0] : null;
  if (f) {
    items.push(
      { label: "Copy URL", icon: "copy", onSelect: () => bridge.copy(urlOf(f)) },
      { label: "Copy as cURL", onSelect: () => void copyCurl(f.id) }
    );
    if (!f.isTunnel) items.push({ label: "Replay", icon: "replay", onSelect: () => void replay(f.id) });
    items.push("separator");
    const applied = f.tags.filter((t) => TAG_TAB[t]);
    if (applied.length) {
      for (const t of applied) {
        items.push({
          label: `Show ${TAG_SHORT[t]} rule`,
          onSelect: () => {
            const id = f.ruleIds[t];
            if (!id) return notify(`The ${TAG_SHORT[t]} rule used for this request no longer exists.`, "warning");
            nav({ kind: "tools", tab: TAG_TAB[t]!, focus: id });
          },
        });
      }
      items.push("separator");
    }
    if (!f.isTunnel) {
      items.push(
        { label: "Map Local…", icon: "override", onSelect: () => void addMapLocal(state, f).then((id) => nav({ kind: "tools", tab: "mapLocal", focus: id })) },
        { label: "Add breakpoint…", icon: "breakpoint", onSelect: () => nav({ kind: "tools", tab: "breakpoints", focus: addBreakpoint(state, f) }) },
        { label: "Add rewrite…", icon: "rewrite", onSelect: () => nav({ kind: "tools", tab: "rewrite", focus: addRewrite(state, f) }) },
        "separator"
      );
    }
    items.push({ label: `Show only ${f.host}`, icon: "filter", onSelect: () => showOnly(f.host) });
    items.push(
      f.isTunnel
        ? { label: `Decrypt ${f.host}`, icon: "unlock", onSelect: () => decryptHost(state, f.host) }
        : { label: `Don't decrypt ${f.host}`, icon: "lock", onSelect: () => dontDecryptHost(state, f.host) }
    );
    items.push("separator");
    const block = (byApp: boolean, action: AccessAction) => () => nav({ kind: "tools", tab: "blockList", focus: addAccessRule(state, f, byApp, action) });
    items.push({
      label: "Hide or block",
      icon: "block",
      submenu: [
        { label: `Hide requests to ${f.host}`, onSelect: block(false, "Hide") },
        ...(f.app ? [{ label: `Hide requests from ${f.app.name}`, onSelect: block(true, "Hide") }] : []),
        "separator" as const,
        { label: `Block ${f.host}`, onSelect: block(false, "Block & Show") },
        ...(f.app ? [{ label: `Block ${f.app.name}`, onSelect: block(true, "Block & Show") }] : []),
      ],
    });
    items.push("separator");
  }
  if (flows.length) {
    items.push(
      { label: flows.length > 1 ? `Copy ${flows.length} URLs` : "Copy URLs", onSelect: () => bridge.copy(flows.map(urlOf).join("\n")) },
      {
        label: flows.length > 1 ? `Export ${flows.length} as HAR…` : "Export as HAR…",
        icon: "download",
        onSelect: () => void engine.call("har", flows.map((x) => x.id)).then((har) => bridge.saveFile("traffy.har", har)),
      },
      { label: flows.length > 1 ? `Remove ${flows.length}` : "Remove", icon: "trash", danger: true, onSelect: () => engine.send("remove", flows.map((x) => x.id)) }
    );
  }
  return items;
}
