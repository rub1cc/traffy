import type {
  AccessAction,
  AccessRule,
  BreakpointRule,
  MapLocalRule,
  NetworkCondition,
  RewriteAction,
  RewriteKind,
  RewriteRule,
  RuleSet,
  URLMatcher,
} from "./types";

/** Upper-case UUIDs, so ids look the same everywhere they are shown. */
export function newId(): string {
  return crypto.randomUUID().toUpperCase();
}

export const METHODS = ["ANY", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
export const REWRITE_KINDS: RewriteKind[] = [
  "Set Header",
  "Remove Header",
  "Replace Body",
  "Find & Replace in Body",
  "Set Status Code",
];
export const ACCESS_ACTIONS: { action: AccessAction; detail: string }[] = [
  { action: "Hide", detail: "The request goes through normally, but Traffy doesn't list it." },
  { action: "Block & Hide", detail: "Traffy refuses the request (403) and doesn't list it." },
  { action: "Block & Show", detail: "Traffy refuses the request (403) and lists it, marked Blocked." },
];

export const newMatcher = (m: Partial<URLMatcher> = {}): URLMatcher => ({ pattern: "", isRegex: false, method: "ANY", ...m });

export const newMapLocal = (r: Partial<MapLocalRule> = {}): MapLocalRule => ({
  id: newId(),
  name: "New Mapping",
  enabled: true,
  matcher: newMatcher(),
  source: "Text",
  filePath: "",
  body: '{\n  "hello": "world"\n}',
  statusCode: 200,
  headers: "Content-Type: application/json",
  ...r,
});

export const newRewriteAction = (a: Partial<RewriteAction> = {}): RewriteAction => ({
  id: newId(),
  phase: "Response",
  kind: "Set Header",
  key: "",
  value: "",
  ...a,
});

export const newRewrite = (r: Partial<RewriteRule> = {}): RewriteRule => ({
  id: newId(),
  name: "New Rewrite",
  enabled: true,
  matcher: newMatcher(),
  actions: [newRewriteAction()],
  ...r,
});

export const newBreakpoint = (r: Partial<BreakpointRule> = {}): BreakpointRule => ({
  id: newId(),
  name: "New Breakpoint",
  enabled: true,
  matcher: newMatcher(),
  onRequest: true,
  onResponse: true,
  ...r,
});

export const newAccessRule = (r: Partial<AccessRule> = {}): AccessRule => ({
  id: newId(),
  name: "New Rule",
  enabled: true,
  matcher: newMatcher(),
  app: "",
  action: "Hide",
  ...r,
});

export const emptyRuleSet = (): RuleSet => ({
  mapLocalEnabled: true,
  rewriteEnabled: true,
  breakpointsEnabled: true,
  mapLocal: [],
  rewrites: [],
  breakpoints: [],
  blockListEnabled: true,
  blockList: [],
  allowListEnabled: false,
  allowList: [],
});

// ---------- tolerant decoding (rules.json from any version) ----------

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

function matcherFrom(v: unknown): URLMatcher {
  const o = obj(v);
  return { pattern: str(o.pattern, ""), isRegex: bool(o.isRegex, false), method: str(o.method, "ANY") };
}

function oneOf<T extends string>(v: unknown, options: readonly T[], d: T): T {
  return options.includes(v as T) ? (v as T) : d;
}

export function normalizeRuleSet(input: unknown): RuleSet {
  const o = obj(input);
  const d = emptyRuleSet();
  const access = (v: unknown): AccessRule => {
    const r = obj(v);
    return {
      id: str(r.id, newId()),
      name: str(r.name, "New Rule"),
      enabled: bool(r.enabled, true),
      matcher: matcherFrom(r.matcher),
      app: str(r.app, ""),
      action: oneOf(r.action, ["Hide", "Block & Hide", "Block & Show"] as const, "Hide"),
    };
  };
  return {
    mapLocalEnabled: bool(o.mapLocalEnabled, d.mapLocalEnabled),
    rewriteEnabled: bool(o.rewriteEnabled, d.rewriteEnabled),
    breakpointsEnabled: bool(o.breakpointsEnabled, d.breakpointsEnabled),
    mapLocal: arr(o.mapLocal).map((v) => {
      const r = obj(v);
      return {
        id: str(r.id, newId()),
        name: str(r.name, "New Mapping"),
        enabled: bool(r.enabled, true),
        matcher: matcherFrom(r.matcher),
        source: oneOf(r.source, ["File", "Text"] as const, "Text"),
        filePath: str(r.filePath, ""),
        body: str(r.body, ""),
        statusCode: num(r.statusCode, 200),
        headers: str(r.headers, ""),
      };
    }),
    rewrites: arr(o.rewrites).map((v) => {
      const r = obj(v);
      return {
        id: str(r.id, newId()),
        name: str(r.name, "New Rewrite"),
        enabled: bool(r.enabled, true),
        matcher: matcherFrom(r.matcher),
        actions: arr(r.actions).map((x) => {
          const a = obj(x);
          return {
            id: str(a.id, newId()),
            phase: oneOf(a.phase, ["Request", "Response"] as const, "Response"),
            kind: oneOf(a.kind, REWRITE_KINDS, "Set Header"),
            key: str(a.key, ""),
            value: str(a.value, ""),
          };
        }),
      };
    }),
    breakpoints: arr(o.breakpoints).map((v) => {
      const r = obj(v);
      return {
        id: str(r.id, newId()),
        name: str(r.name, "New Breakpoint"),
        enabled: bool(r.enabled, true),
        matcher: matcherFrom(r.matcher),
        onRequest: bool(r.onRequest, true),
        onResponse: bool(r.onResponse, true),
      };
    }),
    blockListEnabled: bool(o.blockListEnabled, d.blockListEnabled),
    blockList: arr(o.blockList).map(access),
    allowListEnabled: bool(o.allowListEnabled, d.allowListEnabled),
    allowList: arr(o.allowList).map(access),
  };
}

/** rules.json text, with sorted keys so the file diffs cleanly. */
export function encodeRuleSet(set: RuleSet): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as Raw)
          .sort()
          .map((k) => [k, sortKeys((v as Raw)[k])])
      );
    }
    return v;
  };
  return JSON.stringify(sortKeys(set), null, 2);
}

export function accessSummary(r: AccessRule): string {
  const url = r.matcher.pattern.trim();
  const app = r.app.trim();
  if (url && app) return `${app} · ${url}`;
  if (url) return url;
  if (app) return `App: ${app}`;
  return "";
}

// ---------- network conditions ----------

export const NETWORK_PRESETS: NetworkCondition[] = [
  { name: "Edge", latencyMs: 400, downKbps: 240, upKbps: 200 },
  { name: "3G", latencyMs: 200, downKbps: 780, upKbps: 330 },
  { name: "Slow 4G", latencyMs: 150, downKbps: 4_000, upKbps: 1_500 },
  { name: "LTE", latencyMs: 50, downKbps: 50_000, upKbps: 10_000 },
  { name: "Very Bad Network", latencyMs: 1_000, downKbps: 100, upKbps: 50 },
  { name: "High Latency", latencyMs: 2_000, downKbps: 0, upKbps: 0 },
];

const mbps = (k: number) => `${+(k / 1000).toFixed(3)} Mbps`;

export function conditionSummary(c: NetworkCondition): string {
  const rate = (k: number) => (k === 0 ? "∞" : k >= 1000 ? mbps(k) : `${k} kbps`);
  return `↓ ${rate(c.downKbps)}  ↑ ${rate(c.upKbps)}  · ${c.latencyMs} ms`;
}

/** "780 kbps down · 330 kbps up · 200 ms delay" */
export function conditionReadable(c: NetworkCondition): string {
  const rate = (k: number) => (k >= 1000 ? mbps(k) : `${k} kbps`);
  const parts: string[] = [];
  if (c.downKbps === 0 && c.upKbps === 0) parts.push("Unlimited speed");
  else {
    parts.push(c.downKbps === 0 ? "Unlimited down" : `${rate(c.downKbps)} down`);
    parts.push(c.upKbps === 0 ? "unlimited up" : `${rate(c.upKbps)} up`);
  }
  const delay = c.latencyMs >= 1000 && c.latencyMs % 1000 === 0 ? `${c.latencyMs / 1000} s` : `${c.latencyMs} ms`;
  parts.push(`${delay} delay`);
  return parts.join(" · ");
}

export const sameCondition = (a: NetworkCondition | null, b: NetworkCondition | null): boolean =>
  a === b ||
  (!!a && !!b && a.name === b.name && a.latencyMs === b.latencyMs && a.downKbps === b.downKbps && a.upKbps === b.upKbps);

type RuleLists = "mapLocal" | "rewrites" | "breakpoints" | "blockList" | "allowList";
const RULE_LISTS: RuleLists[] = ["mapLocal", "rewrites", "breakpoints", "blockList", "allowList"];
const RULE_FLAGS = ["mapLocalEnabled", "rewriteEnabled", "breakpointsEnabled", "blockListEnabled", "allowListEnabled"] as const;

function mergeList<T extends { id: string }>(base: T[], local: T[], remote: T[]): T[] {
  const same = (a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);
  const baseById = new Map(base.map((r) => [r.id, r]));
  const localById = new Map(local.map((r) => [r.id, r]));
  const remoteIds = new Set(remote.map((r) => r.id));
  const edited = (r: T) => !baseById.has(r.id) || !same(baseById.get(r.id)!, r);

  // Start from the latest rules, minus what was deleted here, with what was edited here.
  let out = remote.filter((r) => !(baseById.has(r.id) && !localById.has(r.id))).map((r) => (localById.has(r.id) && edited(localById.get(r.id)!) ? localById.get(r.id)! : r));
  // Rules added here, or edited here after someone else deleted them, go back next to their neighbour.
  local.forEach((r, i) => {
    if (remoteIds.has(r.id) || (baseById.has(r.id) && !edited(r))) return;
    const prev = i > 0 ? out.findIndex((x) => x.id === local[i - 1].id) : -1;
    out.splice(prev + 1 || Math.min(i, out.length), 0, r);
  });
  // A reorder made here wins for the rules both sides have.
  const kept = base.map((r) => r.id).filter((id) => localById.has(id));
  const localOrder = local.map((r) => r.id).filter((id) => baseById.has(id));
  if (kept.join() !== localOrder.join()) {
    const pos = new Map(local.map((r, i) => [r.id, i]));
    const ranked = out.filter((r) => pos.has(r.id)).sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);
    out = [...ranked, ...out.filter((r) => !pos.has(r.id))];
  }
  return out;
}

/**
 * Applies the edits made from `base` to `local` on top of `remote`, so a rule an agent added or
 * changed meanwhile survives an editor save. Where both sides changed the same rule, `local` wins.
 */
export function mergeRuleSets(base: RuleSet, local: RuleSet, remote: RuleSet): RuleSet {
  const out = { ...remote };
  for (const k of RULE_FLAGS) out[k] = local[k] !== base[k] ? local[k] : remote[k];
  for (const k of RULE_LISTS) (out as Record<RuleLists, unknown>)[k] = mergeList<{ id: string }>(base[k], local[k], remote[k]);
  return out;
}
