import type {
  AccessRule,
  AppIdentity,
  BreakpointRule,
  EditableRequest,
  EditableResponse,
  MapLocalRule,
  RewriteAction,
  RewritePhase,
  RewriteRule,
  RuleSet,
  URLMatcher,
} from "@shared/types";
import { emptyRuleSet } from "@shared/rules";
import { decodeBody } from "./decode";
import { header, removeHeader, setHeader } from "./headers";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Shell-style wildcard (* and ?) → anchored, case-insensitive regex. */
export function wildcard(pattern: string): RegExp {
  let r = "^";
  for (const ch of pattern) r += ch === "*" ? ".*" : ch === "?" ? "." : escape(ch);
  return new RegExp(r + "$", "is");
}

const globCache = new Map<string, RegExp>();
/** Like fnmatch(3) without flags: * and ? also match "/". */
export function glob(pattern: string, text: string): boolean {
  let re = globCache.get(pattern);
  if (!re) {
    re = wildcard(pattern);
    if (globCache.size > 5000) globCache.clear();
    globCache.set(pattern, re);
  }
  return re.test(text);
}

/** SSL bypass entries: "*.apple.com" also covers "apple.com". */
export function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.startsWith("*.") && host === p.slice(2)) return true;
  return glob(p, host);
}

/** Wildcard/regex URL matcher, compiled once per rule-set change. */
export class CompiledMatcher {
  readonly regex: RegExp | null;
  readonly method: string;
  private readonly withoutScheme: boolean;

  constructor(m: URLMatcher) {
    this.method = m.method.toUpperCase();
    const pattern = m.pattern.trim();
    this.withoutScheme = false;
    if (!pattern) this.regex = null;
    else if (m.isRegex) {
      let re: RegExp | null = null;
      try {
        re = new RegExp(pattern, "i");
      } catch {
        re = null;
      }
      this.regex = re;
    } else {
      this.regex = wildcard(pattern);
      this.withoutScheme = !pattern.includes("://");
    }
  }

  matches(url: string, method: string): boolean {
    if (!this.regex) return false;
    if (this.method !== "ANY" && this.method !== method.toUpperCase()) return false;
    let target = url;
    if (this.withoutScheme) {
      const i = target.indexOf("://");
      if (i >= 0) target = target.slice(i + 3);
    }
    return this.regex.test(target);
  }
}

function appMatches(want: string, app: AppIdentity | undefined): boolean {
  if (!app) return false;
  return app.name.toLowerCase() === want || (app.bundleId?.toLowerCase() ?? "") === want;
}

/** An allow/block entry: URL pattern and/or app. A rule with neither matches nothing. */
export class CompiledAccess {
  readonly matcher: CompiledMatcher | null;
  readonly app: string;

  constructor(readonly rule: AccessRule) {
    this.matcher = rule.matcher.pattern.trim() ? new CompiledMatcher(rule.matcher) : null;
    this.app = rule.app.trim().toLowerCase();
  }

  /** Whether some request on this host (from this app) could match, judged before decrypting. */
  couldMatch(host: string, port: number, app: AppIdentity | undefined): boolean {
    if (!this.matcher && !this.app) return false;
    if (this.app && !appMatches(this.app, app)) return false;
    if (!this.matcher) return true;
    if (this.rule.matcher.isRegex) return true; // can't tell from the host alone
    let p = this.rule.matcher.pattern.trim().toLowerCase();
    const s = p.indexOf("://");
    if (s >= 0) p = p.slice(s + 3);
    const hostPart = p.split(/[/?]/, 1)[0];
    if (!hostPart) return true;
    const h = host.toLowerCase();
    if (glob(hostPart, h) || glob(hostPart, `${h}:${port}`)) return true;
    // A trailing * in the host part (e.g. "api.example.com*") may stand for a path too.
    return hostPart.endsWith("*") && glob(hostPart, h + "/");
  }

  /** `app` undefined means "not identified yet": app rules don't match then. */
  matches(url: string, method: string, isTunnel: boolean, app: AppIdentity | undefined): boolean {
    if (!this.matcher && !this.app) return false;
    if (this.app && !appMatches(this.app, app)) return false;
    if (this.matcher) {
      if (isTunnel) {
        // Encrypted tunnels only reveal the host: try it with and without a trailing slash,
        // and only for rules that don't restrict the method.
        if (this.matcher.method !== "ANY") return false;
        return this.matcher.matches(url, "CONNECT") || this.matcher.matches(url + "/", "CONNECT");
      }
      return this.matcher.matches(url, method);
    }
    return true;
  }
}

export interface FlowLike {
  url: string;
  method: string;
  isTunnel: boolean;
}

export class CompiledRules {
  private readonly blocks: CompiledAccess[];
  private readonly allows: CompiledAccess[];
  private readonly mapLocals: [MapLocalRule, CompiledMatcher][];
  private readonly rewrites: [RewriteRule, CompiledMatcher][];
  private readonly breakpoints: [BreakpointRule, CompiledMatcher][];

  constructor(readonly set: RuleSet = emptyRuleSet()) {
    this.mapLocals = set.mapLocalEnabled ? set.mapLocal.filter((r) => r.enabled).map((r) => [r, new CompiledMatcher(r.matcher)]) : [];
    this.rewrites = set.rewriteEnabled ? set.rewrites.filter((r) => r.enabled).map((r) => [r, new CompiledMatcher(r.matcher)]) : [];
    this.breakpoints = set.breakpointsEnabled
      ? set.breakpoints.filter((r) => r.enabled).map((r) => [r, new CompiledMatcher(r.matcher)])
      : [];
    this.blocks = set.blockListEnabled ? set.blockList.filter((r) => r.enabled).map((r) => new CompiledAccess(r)) : [];
    this.allows = set.allowListEnabled ? set.allowList.filter((r) => r.enabled).map((r) => new CompiledAccess(r)) : [];
  }

  get hasAccessRules(): boolean {
    return this.blocks.length > 0 || this.allows.length > 0;
  }

  /** A Block List rule names an app, so requests must wait for the app to be identified. */
  get blocksNeedApp(): boolean {
    return this.blocks.some((b) => b.app !== "");
  }

  /** A rule names an app, so connections wait briefly for the app to be identified. */
  get needsAppAtConnect(): boolean {
    return this.blocksNeedApp || this.allows.some((a) => a.app !== "");
  }

  blockRule(url: string, method: string, isTunnel: boolean, app: AppIdentity | undefined): AccessRule | undefined {
    return this.blocks.find((b) => b.matches(url, method, isTunnel, app))?.rule;
  }

  /** False when the allow list is on and nothing in it matches. */
  isAllowed(url: string, method: string, isTunnel: boolean, app: AppIdentity | undefined): boolean {
    return this.allows.length === 0 || this.allows.some((a) => a.matches(url, method, isTunnel, app));
  }

  /** With the Allow List on, only connections an allow rule could match are decrypted. */
  allowsDecryption(host: string, port: number, app: AppIdentity | undefined): boolean {
    return this.allows.length === 0 || this.allows.some((a) => a.couldMatch(host, port, app));
  }

  /** Whether the traffic list should leave this flow out. */
  hides(f: FlowLike, app: AppIdentity | undefined): boolean {
    if (!this.hasAccessRules) return false;
    if (!this.isAllowed(f.url, f.method, f.isTunnel, app)) return true;
    const r = this.blockRule(f.url, f.method, f.isTunnel, app);
    return !!r && r.action !== "Block & Show";
  }

  mapLocal(url: string, method: string): MapLocalRule | undefined {
    return this.mapLocals.find(([, m]) => m.matches(url, method))?.[0];
  }

  /** First rule that has actions for this phase and matches. */
  rewriteRule(url: string, method: string, phase: RewritePhase): RewriteRule | undefined {
    return this.rewrites.find(([r, m]) => r.actions.some((a) => a.phase === phase) && m.matches(url, method))?.[0];
  }

  rewriteActions(url: string, method: string, phase: RewritePhase): RewriteAction[] {
    const out: RewriteAction[] = [];
    for (const [r, m] of this.rewrites) {
      if (m.matches(url, method)) for (const a of r.actions) if (a.phase === phase) out.push(a);
    }
    return out;
  }

  breakpoint(url: string, method: string, phase: RewritePhase): BreakpointRule | undefined {
    return this.breakpoints.find(([r, m]) => (phase === "Request" ? r.onRequest : r.onResponse) && m.matches(url, method))?.[0];
  }
}

// ---------- applying rewrite actions ----------

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const textOf = (b: Uint8Array): string | null => {
  try {
    return dec.decode(b);
  } catch {
    return null;
  }
};

export function rewriteRequest(actions: RewriteAction[], req: EditableRequest): boolean {
  let changed = false;
  for (const a of actions) {
    if (a.phase !== "Request") continue;
    switch (a.kind) {
      case "Set Header":
        req.headers = setHeader(req.headers, a.key, a.value);
        changed = true;
        break;
      case "Remove Header":
        req.headers = removeHeader(req.headers, a.key);
        changed = true;
        break;
      case "Replace Body":
        req.body = enc.encode(a.value);
        changed = true;
        break;
      case "Find & Replace in Body": {
        const s = a.key ? textOf(req.body) : null;
        if (s !== null) {
          req.body = enc.encode(s.split(a.key).join(a.value));
          changed = true;
        }
        break;
      }
      case "Set Status Code":
        break;
    }
  }
  return changed;
}

/** Replaces an encoded (gzip/br/deflate) body with its plain form so it can be edited. */
export function decodeForEditing(res: EditableResponse): void {
  const e = header(res.headers, "content-encoding");
  if (!e || e.toLowerCase() === "identity") return;
  const decoded = decodeBody(Buffer.from(res.body), e);
  if (decoded) {
    res.body = decoded;
    res.headers = removeHeader(res.headers, "content-encoding");
  }
}

export function rewriteResponse(actions: RewriteAction[], res: EditableResponse): boolean {
  let changed = false;
  for (const a of actions) {
    if (a.phase !== "Response") continue;
    switch (a.kind) {
      case "Set Header":
        res.headers = setHeader(res.headers, a.key, a.value);
        changed = true;
        break;
      case "Remove Header":
        res.headers = removeHeader(res.headers, a.key);
        changed = true;
        break;
      case "Replace Body":
        res.body = enc.encode(a.value);
        res.headers = removeHeader(res.headers, "content-encoding");
        changed = true;
        break;
      case "Find & Replace in Body": {
        if (!a.key) break;
        decodeForEditing(res);
        const s = textOf(res.body);
        if (s !== null) {
          res.body = enc.encode(s.split(a.key).join(a.value));
          changed = true;
        }
        break;
      }
      case "Set Status Code": {
        const code = Number(a.value.trim());
        if (Number.isInteger(code) && code >= 100 && code <= 999) {
          res.status = code;
          changed = true;
        }
        break;
      }
    }
  }
  return changed;
}
