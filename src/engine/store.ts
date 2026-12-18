import type {
  AppGroup,
  BodyPayload,
  FlowDetail,
  FlowRow,
  FlowTag,
  Groups,
  HostCount,
  OverviewStats,
  RuleSet,
  SortKey,
  TrafficWindow,
  ViewQuery,
} from "@shared/types";
import { decodedBody } from "./decode";
import { BodyTextCache, inScope, RichFilter, searchMatches } from "./filter";
import { type BodyBuffer, type Flow } from "./flow";
import { header } from "./headers";
import type { CompiledRules } from "./rules";

const MAX_FLOWS = 25_000;
const TRIM_TO = 23_000;
/** Captured bodies kept in memory before the oldest flows are dropped. */
const BODY_BUDGET = 768 * 1024 * 1024;
const OVERSCAN = 100;
/** Largest decoded body sent to the UI in one go. */
const DISPLAY_LIMIT = 8 * 1024 * 1024;

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const reversedDomain = (h: string) => h.split(".").reverse().join(".");

function comparator(key: SortKey): (a: Flow, b: Flow) => number {
  switch (key) {
    case "id":
      return (a, b) => a.id - b.id;
    case "status":
      return (a, b) => (a.status ?? -1) - (b.status ?? -1) || a.id - b.id;
    case "method":
      return (a, b) => collator.compare(a.method_, b.method_) || a.id - b.id;
    case "host":
      return (a, b) => collator.compare(a.host, b.host) || a.id - b.id;
    case "path":
      return (a, b) => collator.compare(a.path, b.path) || a.id - b.id;
    case "app":
      return (a, b) => collator.compare(a.app?.name ?? "", b.app?.name ?? "") || a.id - b.id;
    case "type":
      return (a, b) => collator.compare(a.category, b.category) || a.id - b.id;
    case "size":
      return (a, b) => a.displaySize - b.displaySize || a.id - b.id;
    case "duration":
      return (a, b) => (a.duration ?? -1) - (b.duration ?? -1) || a.id - b.id;
  }
}

/**
 * All recorded flows, and the one filtered/sorted view the UI shows.
 * Work happens in `tick()`, at most a few times a second, never per network event.
 */
export class FlowStore {
  private flows: Flow[] = [];
  private byId = new Map<number, Flow>();
  /** Flows whose fate (listed or not) was decided on first publish. */
  private seen = new WeakSet<Flow>();
  private bodies = new BodyTextCache();

  private query: ViewQuery = { scope: { kind: "all" }, search: "", rules: [], matchAny: false, sort: { key: "id", desc: true } };
  private matched: Flow[] = [];
  private range = { start: 0, count: 60 };
  private selected: number | null = null;
  private version = 0;

  private listDirty = true;
  private groupsDirty = true;
  private windowDirty = true;
  private selectedDirty = false;
  private lastWindowKey = "";

  constructor(private readonly rules: () => CompiledRules) {}

  get count(): number {
    return this.flows.length;
  }

  get(id: number): Flow | undefined {
    return this.byId.get(id);
  }

  all(): readonly Flow[] {
    return this.flows;
  }

  // ---------- from the proxy ----------

  publish(flow: Flow): void {
    if (this.byId.has(flow.id)) {
      flow.revision++;
      this.listDirty = true;
      if (flow.id === this.selected) this.selectedDirty = true;
      return;
    }
    if (this.seen.has(flow)) return;
    this.seen.add(flow);
    if (flow.suppressed) return;
    const rules = this.rules();
    if (rules.hasAccessRules && rules.hides(flow, flow.app)) return;
    this.flows.push(flow);
    this.byId.set(flow.id, flow);
    this.listDirty = this.groupsDirty = true;
  }

  // ---------- from the UI ----------

  setQuery(q: ViewQuery): void {
    this.query = q;
    this.listDirty = true;
  }

  setRange(start: number, count: number): void {
    this.range = { start: Math.max(0, start), count: Math.max(1, Math.min(count, 500)) };
    this.windowDirty = true;
  }

  select(id: number | null): void {
    this.selected = id;
    this.selectedDirty = true;
    this.windowDirty = true;
  }

  get selectedId(): number | null {
    return this.selected;
  }

  clear(): void {
    this.flows = [];
    this.byId.clear();
    this.bodies.clear();
    this.selected = null;
    this.listDirty = this.groupsDirty = this.selectedDirty = true;
  }

  remove(ids: number[]): void {
    const set = new Set(ids);
    this.flows = this.flows.filter((f) => !set.has(f.id));
    for (const id of ids) this.byId.delete(id);
    this.bodies.remove(ids);
    if (this.selected !== null && set.has(this.selected)) {
      this.selected = null;
      this.selectedDirty = true;
    }
    this.listDirty = this.groupsDirty = true;
  }

  /** Block/Allow List or rule names changed: re-evaluate what the list shows. */
  rulesChanged(): void {
    this.listDirty = this.groupsDirty = true;
    this.selectedDirty = this.selected !== null;
  }

  // ---------- periodic work ----------

  private visible(f: Flow, rules: CompiledRules): boolean {
    return !rules.hasAccessRules || !rules.hides(f, f.app);
  }

  private trim(): void {
    let drop = this.flows.length > MAX_FLOWS ? this.flows.length - TRIM_TO : 0;
    let bytes = 0;
    for (const f of this.flows) bytes += f.requestBody.kept + f.responseBody.kept;
    if (bytes > BODY_BUDGET) {
      let excess = bytes - BODY_BUDGET * 0.9;
      let i = 0;
      while (excess > 0 && i < this.flows.length - 1) {
        excess -= this.flows[i].requestBody.kept + this.flows[i].responseBody.kept;
        i++;
      }
      drop = Math.max(drop, i);
    }
    if (!drop) return;
    const gone = this.flows.splice(0, drop);
    for (const f of gone) this.byId.delete(f.id);
    this.bodies.remove(gone.map((f) => f.id));
    this.groupsDirty = true;
  }

  private refilter(): void {
    const rules = this.rules();
    const q = this.query;
    const search = q.search.trim().toLowerCase();
    const rich = new RichFilter(q.rules, q.matchAny);
    const out: Flow[] = [];
    for (const f of this.flows) {
      if (!inScope(q.scope, f)) continue;
      if (!this.visible(f, rules)) continue;
      if (!searchMatches(search, f)) continue;
      if (!rich.matches(f, this.bodies)) continue;
      out.push(f);
    }
    const cmp = comparator(q.sort.key);
    // flows are already in id order; skip sorting for the default.
    if (q.sort.key !== "id") out.sort(cmp);
    if (q.sort.desc) out.reverse();
    this.matched = out;
    this.version++;
  }

  /** A new view connected: the next tick sends everything again. */
  resend(): void {
    this.groupsDirty = true;
    this.windowDirty = true;
    this.selectedDirty = true;
    this.lastWindowKey = "";
  }

  /** Recomputes what changed; returns what the UI needs to hear about. */
  tick(): { window?: TrafficWindow; groups?: Groups; selectedChanged: boolean } {
    const result: { window?: TrafficWindow; groups?: Groups; selectedChanged: boolean } = { selectedChanged: false };
    if (this.listDirty) {
      this.trim();
      this.refilter();
      this.listDirty = false;
      this.windowDirty = true;
    }
    if (this.groupsDirty) {
      result.groups = this.groups();
      this.groupsDirty = false;
    }
    if (this.windowDirty) {
      const w = this.window();
      const key = `${w.version}:${w.start}:${w.rows.length}:${w.selectedId}@${w.selectedIndex}:${w.total}:${w.rows.map((r) => r.id).join(",")}`;
      // Rows can change without the list changing (status arrives), so revisions count too.
      const revs = w.rows.reduce((n, r) => n + (this.byId.get(r.id)?.revision ?? 0), 0);
      const fullKey = `${key}:${revs}`;
      if (fullKey !== this.lastWindowKey) {
        this.lastWindowKey = fullKey;
        result.window = w;
      }
      this.windowDirty = false;
    }
    if (this.selectedDirty) {
      result.selectedChanged = true;
      this.selectedDirty = false;
    }
    return result;
  }

  private window(): TrafficWindow {
    const start = Math.max(0, this.range.start - OVERSCAN);
    const end = Math.min(this.matched.length, this.range.start + this.range.count + OVERSCAN);
    const rows: FlowRow[] = [];
    for (let i = start; i < end; i++) rows.push(this.matched[i].toRow());
    const sel = this.selected === null ? -1 : this.matched.findIndex((f) => f.id === this.selected);
    return { total: this.flows.length, matched: this.matched.length, start, rows, version: this.version, selectedIndex: sel, selectedId: this.selected };
  }

  /** Ids of matched flows in [from, to] (inclusive), for range selection. */
  idsBetween(from: number, to: number): number[] {
    const a = Math.max(0, Math.min(from, to));
    const b = Math.min(this.matched.length - 1, Math.max(from, to));
    const out: number[] = [];
    for (let i = a; i <= b; i++) out.push(this.matched[i].id);
    return out;
  }

  indexOf(id: number): number {
    return this.matched.findIndex((f) => f.id === id);
  }

  idAt(index: number): number | undefined {
    return this.matched[index]?.id;
  }

  matchedFlows(): readonly Flow[] {
    return this.matched;
  }

  groups(): Groups {
    const rules = this.rules();
    const apps = new Map<string, { group: AppGroup; hosts: Map<string, number> }>();
    const hosts = new Map<string, number>();
    for (const f of this.flows) {
      if (!this.visible(f, rules)) continue;
      const key = f.app?.id ?? "unknown";
      let entry = apps.get(key);
      if (!entry) {
        entry = { group: { id: key, app: f.app, name: f.app?.name ?? "Unknown", count: 0, hosts: [] }, hosts: new Map() };
        apps.set(key, entry);
      }
      entry.group.count++;
      entry.hosts.set(f.host, (entry.hosts.get(f.host) ?? 0) + 1);
      hosts.set(f.host, (hosts.get(f.host) ?? 0) + 1);
    }
    const toList = (m: Map<string, number>): HostCount[] => [...m].map(([host, count]) => ({ host, count }));
    const groups = [...apps.values()].map(({ group, hosts }) => ({
      ...group,
      hosts: toList(hosts).sort((a, b) => collator.compare(a.host, b.host)),
    }));
    groups.sort((a, b) => (a.app ? 0 : 1) - (b.app ? 0 : 1) || collator.compare(a.name, b.name));
    return {
      apps: groups,
      hosts: toList(hosts).sort((a, b) => collator.compare(reversedDomain(a.host), reversedDomain(b.host))),
    };
  }

  // ---------- detail ----------

  private payload(buf: BodyBuffer, size: number, headers: Flow["requestHeaders"]): BodyPayload {
    const raw = buf.bytes;
    const enc = header(headers, "content-encoding");
    const decoded = decodedBody(raw, headers);
    const displayTruncated = decoded.length > DISPLAY_LIMIT;
    return {
      bytes: new Uint8Array(displayTruncated ? decoded.subarray(0, DISPLAY_LIMIT) : decoded),
      size,
      decodedSize: decoded.length,
      captureTruncated: buf.truncated,
      displayTruncated,
      contentType: header(headers, "content-type"),
      encoding: enc,
    };
  }

  detail(id: number, ruleSet: RuleSet): FlowDetail | null {
    const f = this.byId.get(id);
    if (!f) return null;
    const names: Partial<Record<FlowTag, string>> = {};
    const lookup = (tag: FlowTag, list: { id: string; name: string }[]) => {
      const rid = f.ruleIds[tag];
      const r = rid ? list.find((x) => x.id === rid) : undefined;
      if (r) names[tag] = r.name || "Untitled";
    };
    lookup("Map Local", ruleSet.mapLocal);
    lookup("Rewritten", ruleSet.rewrites);
    lookup("Breakpoint", ruleSet.breakpoints);
    lookup("Blocked", ruleSet.blockList);
    return {
      ...f.toRow(),
      statusText: f.statusText,
      note: f.note,
      endedAt: f.endedAt,
      requestHeaders: f.requestHeaders,
      responseHeaders: f.responseHeaders,
      requestBody: this.payload(f.requestBody, f.requestBodySize, f.requestHeaders),
      responseBody: this.payload(f.responseBody, f.responseBodySize, f.responseHeaders),
      bytesSent: f.bytesSent,
      bytesReceived: f.bytesReceived,
      ruleNames: names,
    };
  }

  // ---------- overview ----------

  overview(now = Date.now()): OverviewStats {
    const rules = this.rules();
    const flows = this.flows.filter((f) => this.visible(f, rules));
    const s: OverviewStats = {
      total: flows.length,
      pending: 0,
      errors: 0,
      successes: 0,
      bytesUp: 0,
      bytesDown: 0,
      bucketMs: 15_000,
      origin: now,
      buckets: [],
      peakRate: 0,
      statusClasses: [],
      apps: [],
      domains: [],
      domainCount: 0,
      types: [],
      timings: [],
      errorDomains: [],
      largest: [],
      slowest: [],
      https: { decrypted: 0, encrypted: 0, plain: 0, hosts: [] },
    };
    if (!flows.length) return s;
    let first = Infinity;
    let last = 0;
    for (const f of flows) {
      first = Math.min(first, f.startedAt);
      last = Math.max(last, f.endedAt ?? f.startedAt);
    }
    s.first = first;
    s.last = last;
    // ~40 buckets over the captured span, at a readable interval.
    const end = Math.max(now, last);
    const spanSec = Math.max((end - first) / 1000, 1);
    const size = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find((b) => spanSec / b <= 40) ?? 14_400;
    s.bucketMs = size * 1000;
    s.origin = Math.floor(first / s.bucketMs) * s.bucketMs;
    const count = Math.floor((end - s.origin) / s.bucketMs) + 1;
    s.buckets = Array.from({ length: count }, () => ({ ok: 0, bad: 0, pending: 0, up: 0, down: 0 }));

    const durations: number[] = [];
    const classes = new Map<string, number>();
    const apps = new Map<string, OverviewStats["apps"][number]>();
    const hosts = new Map<string, OverviewStats["domains"][number]>();
    const types = new Map<string, { count: number; bytes: number }>();
    const sealed = new Map<string, number>();
    const largest: OverviewStats["largest"] = [];
    const slowest: OverviewStats["slowest"] = [];
    const TOP = 8;
    for (const f of flows) {
      const b = s.buckets[Math.min(count - 1, Math.max(0, Math.floor((f.startedAt - s.origin) / s.bucketMs)))];
      const sent = f.isTunnel || f.isWebSocket ? f.bytesSent : f.requestBodySize;
      const received = f.displaySize;
      s.bytesUp += sent;
      s.bytesDown += received;
      b.up += sent;
      b.down += received;
      const pending = f.state === "pending" || f.state === "paused" || f.state === "receiving";
      if (pending) {
        s.pending++;
        b.pending++;
      } else if (f.isError) {
        s.errors++;
        b.bad++;
      } else {
        s.successes++;
        b.ok++;
      }
      if (!pending && !f.isTunnel && !f.isWebSocket && f.duration !== undefined) durations.push(f.duration);
      const cls = pending
        ? "pending"
        : f.state === "failed"
          ? "failed"
          : f.isTunnel
            ? "tunnel"
            : f.status !== undefined
              ? `${Math.floor(f.status / 100)}xx`
              : "failed";
      classes.set(cls, (classes.get(cls) ?? 0) + 1);

      const appId = f.app?.id ?? "unknown";
      let a = apps.get(appId);
      if (!a) apps.set(appId, (a = { id: appId, app: f.app, name: f.app?.name ?? "Unknown", requests: 0, errors: 0, bytes: 0, up: 0 }));
      a.requests++;
      a.bytes += sent + received;
      a.up += sent;
      if (!pending && f.isError) a.errors++;

      let h = hosts.get(f.host);
      if (!h) hosts.set(f.host, (h = { id: f.host, requests: 0, errors: 0, bytes: 0 }));
      h.requests++;
      h.bytes += sent + received;
      if (!pending && f.isError) h.errors++;

      if (!pending && f.category !== "—") {
        const t = types.get(f.category) ?? { count: 0, bytes: 0 };
        t.count++;
        t.bytes += received;
        types.set(f.category, t);
      }

      if (f.isTunnel) {
        s.https.encrypted++;
        sealed.set(f.host, (sealed.get(f.host) ?? 0) + 1);
      } else if (f.scheme === "https") s.https.decrypted++;
      else s.https.plain++;

      // Keep the top few by size with an insertion into a short sorted list: O(n·8), no full sort.
      if (!f.isTunnel && !f.isWebSocket && received > 0 && (largest.length < TOP || received > largest[largest.length - 1].size)) {
        const row = { id: f.id, method: f.method, host: f.host, path: f.pathOnly, category: f.category, size: received };
        let i = largest.length;
        while (i > 0 && largest[i - 1].size < received) i--;
        largest.splice(i, 0, row);
        if (largest.length > TOP) largest.pop();
      }
      const took = f.duration;
      if (!pending && !f.isTunnel && !f.isWebSocket && took !== undefined && (slowest.length < TOP || took > slowest[slowest.length - 1].duration)) {
        const row = { id: f.id, method: f.method, host: f.host, path: f.pathOnly, status: f.status, duration: took };
        let i = slowest.length;
        while (i > 0 && slowest[i - 1].duration < took) i--;
        slowest.splice(i, 0, row);
        if (slowest.length > TOP) slowest.pop();
      }
    }
    if (durations.length) {
      s.avgDuration = durations.reduce((x, y) => x + y, 0) / durations.length;
      durations.sort((x, y) => x - y);
      s.p95Duration = durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))];
      s.p50Duration = durations[Math.floor((durations.length - 1) / 2)];
      const edges: [number, string][] = [
        [100, "Under 100 ms"],
        [300, "100–300 ms"],
        [1000, "300 ms–1 s"],
        [3000, "1–3 s"],
        [Infinity, "3 s or more"],
      ];
      const bins = edges.map(() => 0);
      for (const d of durations) bins[edges.findIndex(([max]) => d < max)]++;
      s.timings = edges.map(([, label], i) => ({ label, count: bins[i] }));
    }
    for (const b of s.buckets) s.peakRate = Math.max(s.peakRate, b.down / size, b.up / size);
    const order: [string, string][] = [
      ["1xx", "1xx Informational"],
      ["2xx", "2xx Success"],
      ["3xx", "3xx Redirect"],
      ["4xx", "4xx Client Error"],
      ["5xx", "5xx Server Error"],
      ["tunnel", "Encrypted (not decrypted)"],
      ["failed", "Failed"],
      ["pending", "In Progress"],
    ];
    s.statusClasses = order.filter(([k]) => classes.has(k)).map(([id, label]) => ({ id, label, count: classes.get(id)! }));
    s.apps = [...apps.values()].sort((x, y) => y.bytes - x.bytes || y.requests - x.requests).slice(0, 20);
    s.domains = [...hosts.values()].sort((x, y) => y.requests - x.requests || y.bytes - x.bytes).slice(0, 20);
    s.domainCount = hosts.size;
    s.types = [...types].map(([label, t]) => ({ label, count: t.count, bytes: t.bytes })).sort((x, y) => y.count - x.count);
    s.errorDomains = [...hosts.values()]
      .filter((h) => h.errors > 0)
      .sort((x, y) => y.errors - x.errors || y.errors / y.requests - x.errors / x.requests)
      .slice(0, 8)
      .map(({ id, requests, errors }) => ({ id, requests, errors }));
    s.largest = largest;
    s.slowest = slowest;
    s.https.hosts = [...sealed].map(([id, c]) => ({ id, count: c })).sort((x, y) => y.count - x.count).slice(0, 6);
    return s;
  }
}
