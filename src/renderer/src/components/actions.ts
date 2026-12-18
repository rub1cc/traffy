// Actions shared by the traffic list, the inspector and the sidebar.
import type { AccessAction, CopyFormat, EngineState, FlowRow, FlowTag, RuleSet } from "@shared/types";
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

async function copyAs(ids: number[], format: CopyFormat, done: string): Promise<void> {
  const r = await engine.call("copyAs", ids, format);
  if ("error" in r) return notify(r.error, "warning");
  bridge.copy(r.text);
  notify(done);
}

/** The Copy submenu for one request, or for several (only the formats that combine). */
export function copyMenu(flows: Pick<FlowRow, "id" | "isTunnel" | "status">[]): MenuItem {
  const ids = flows.map((f) => f.id);
  const n = ids.length;
  const one = n === 1 ? flows[0] : null;
  const item = (format: CopyFormat, label: string, done: string, disabled = false): MenuItem => ({
    label,
    disabled,
    onSelect: () => void copyAs(ids, format, done),
  });
  const as = (format: CopyFormat, name: string) =>
    item(format, n > 1 ? `Copy ${n} as ${name}` : `Copy as ${name}`, n > 1 ? `Copied ${n} requests as ${name}.` : `Copied as ${name}.`);
  const url = item("url", n > 1 ? `Copy ${n} URLs` : "Copy URL", n > 1 ? `Copied ${n} URLs.` : "Copied URL.");
  // An encrypted tunnel has a host but no request to repeat.
  if (one?.isTunnel) return { label: "Copy", icon: "copy", submenu: [url] };
  const submenu: MenuItem[] = [url, as("curl", "cURL"), as("powershell", "PowerShell"), as("fetch", "fetch"), as("fetch-node", "fetch (Node.js)")];
  if (one) {
    submenu.push(
      "separator",
      item("request-headers", "Copy request headers", "Copied request headers."),
      item("response-headers", "Copy response headers", "Copied response headers.", one.status === undefined),
      item("request-body", "Copy request body", "Copied request body."),
      item("response-body", "Copy response body", "Copied response body.", one.status === undefined)
    );
  }
  submenu.push("separator", as("har", "HAR"));
  return { label: "Copy", icon: "copy", submenu };
}

const revealers = new Set<(id: number) => void>();
let pendingReveal: number | null = null;
/** The traffic page selects (and scrolls to) a request when asked, e.g. a replay that just finished. */
export function onReveal(fn: (id: number) => void): () => void {
  revealers.add(fn);
  if (pendingReveal !== null) {
    // Asked for before the traffic page was on screen (from the Overview, say).
    fn(pendingReveal);
    pendingReveal = null;
  }
  return () => revealers.delete(fn);
}

/** Select a request on the traffic page, now or as soon as the page opens. */
export function reveal(id: number): void {
  if (revealers.size) for (const fn of revealers) fn(id);
  else pendingReveal = id;
}

export async function replay(id: number): Promise<void> {
  const r = await engine.call("replay", id);
  if (!r.ok) return notify(r.message ?? "Replay failed.", "error");
  if (r.flowId === undefined) return notify("Replayed.");
  reveal(r.flowId);
  notify(`Replayed as #${r.flowId}.`);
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
      copyMenu([f])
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
      ...(f ? [] : [copyMenu(flows)]),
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
