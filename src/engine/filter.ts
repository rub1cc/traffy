import type { FilterRule, TrafficChip, TrafficScope } from "@shared/types";
import { CHIPS, filterProblem, isActive, isBodyField, isNegative, isNumericField, statusPattern } from "@shared/filter";
import { decodedBody } from "./decode";
import type { Flow } from "./flow";

const latin = new TextDecoder("utf-8");

/** Decoded, lower-cased body text, cached per flow until the captured size changes. */
export class BodyTextCache {
  private cache = new Map<number, { req: number; res: number; reqText: string; resText: string }>();

  texts(f: Flow): { req: string; res: string } {
    const c = this.cache.get(f.id);
    if (c && c.req === f.requestBody.kept && c.res === f.responseBody.kept) return { req: c.reqText, res: c.resText };
    const text = (data: Buffer, headers: Flow["requestHeaders"]) =>
      data.length ? latin.decode(decodedBody(data, headers)).toLowerCase() : "";
    const entry = {
      req: f.requestBody.kept,
      res: f.responseBody.kept,
      reqText: text(f.requestBody.bytes, f.requestHeaders),
      resText: text(f.responseBody.bytes, f.responseHeaders),
    };
    this.cache.set(f.id, entry);
    return { req: entry.reqText, res: entry.resText };
  }

  remove(ids: Iterable<number>): void {
    for (const id of ids) this.cache.delete(id);
  }

  clear(): void {
    this.cache.clear();
  }
}

export function chipMatches(chip: TrafficChip, f: Flow): boolean {
  switch (chip) {
    case "All":
      return true;
    case "JSON":
    case "HTML":
    case "JS":
    case "CSS":
    case "Media":
      return f.category === chip;
    case "Images":
      return f.category === "Image";
    case "WebSocket":
      return f.isWebSocket;
    case "Encrypted":
      return f.isTunnel;
    case "Errors":
      return f.isError;
    case "Modified":
      return f.isModified;
  }
}

interface Compiled {
  rule: FilterRule;
  needle: string;
  number: number;
  status: ((code: number) => boolean) | null;
  regex: RegExp | null;
}

/** The active filter rows, compiled once per refilter. */
export class RichFilter {
  private readonly rules: Compiled[];

  constructor(
    rules: FilterRule[],
    readonly matchAny: boolean
  ) {
    this.rules = rules
      .filter((r) => isActive(r) && !filterProblem(r))
      .map((r) => {
        const v = r.value.trim();
        let regex: RegExp | null = null;
        if (r.op === "Matches Regex") {
          try {
            regex = new RegExp(v, "i");
          } catch {
            regex = null;
          }
        }
        return {
          rule: r,
          needle: v.toLowerCase(),
          number: Number(v.replace(",", ".")),
          status: r.field === "Status Code" ? statusPattern(v) : null,
          regex,
        };
      });
  }

  get isEmpty(): boolean {
    return this.rules.length === 0;
  }

  get usesBodies(): boolean {
    return this.rules.some((c) => isBodyField(c.rule.field));
  }

  matches(f: Flow, bodies: BodyTextCache): boolean {
    if (!this.rules.length) return true;
    return this.matchAny ? this.rules.some((c) => this.test(c, f, bodies)) : this.rules.every((c) => this.test(c, f, bodies));
  }

  private test(c: Compiled, f: Flow, bodies: BodyTextCache): boolean {
    const field = c.rule.field;
    if (isNumericField(field)) return this.numeric(c, f);
    let candidates: string[];
    switch (field) {
      case "All":
        candidates = [f.url, f.method_, f.status !== undefined ? String(f.status) : "", f.app?.name ?? ""];
        break;
      case "URL":
        candidates = [f.url];
        break;
      case "Host":
        candidates = [f.host];
        break;
      case "Path":
        candidates = [f.pathOnly];
        break;
      case "Query String":
        candidates = [f.query];
        break;
      case "Request Header":
        candidates = f.requestHeaders.map((h) => `${h.name}: ${h.value}`);
        break;
      case "Response Header":
        candidates = f.responseHeaders.map((h) => `${h.name}: ${h.value}`);
        break;
      case "Request Body":
        candidates = [bodies.texts(f).req];
        break;
      case "Response Body":
        candidates = [bodies.texts(f).res];
        break;
      case "Method":
        candidates = [f.method_];
        break;
      case "Content Type":
        candidates = [f.responseContentType ?? ""];
        break;
      case "Type":
        // Same meaning as the chips above the list, plus the Type column's value.
        candidates = [...CHIPS.filter((ch) => ch !== "All" && chipMatches(ch, f)), f.category];
        break;
      case "App":
        candidates = [f.app?.name ?? "Unknown", f.app?.bundleId ?? ""];
        break;
      default:
        return false;
    }
    const lowered = isBodyField(field) ? candidates : candidates.map((s) => s.toLowerCase());
    const isHeader = field === "Request Header" || field === "Response Header";
    const positive = lowered.some((s) => this.textMatch(c, s, isHeader));
    return isNegative(c.rule.op) ? !positive : positive;
  }

  private textMatch(c: Compiled, s: string, isHeader: boolean): boolean {
    switch (c.rule.op) {
      case "Contains":
      case "Doesn't Contain":
        return s.includes(c.needle);
      case "Equals":
      case "Doesn't Equal": {
        // For headers, "name" alone or "name: value" both count as equal.
        const colon = isHeader ? s.indexOf(":") : -1;
        if (colon >= 0) {
          const name = s.slice(0, colon).trim();
          const value = s.slice(colon + 1).trim();
          return name === c.needle || value === c.needle || `${name}: ${value}` === c.needle;
        }
        return s === c.needle;
      }
      case "Starts With":
        return s.startsWith(c.needle);
      case "Ends With":
        return s.endsWith(c.needle);
      case "Matches Regex":
        return !!c.regex && c.regex.test(s);
      default:
        return false;
    }
  }

  private numeric(c: Compiled, f: Flow): boolean {
    let value: number | undefined;
    switch (c.rule.field) {
      case "Status Code":
        value = f.status;
        break;
      case "Duration (ms)":
        value = f.duration;
        break;
      case "Request Body Size (KB)":
        value = f.requestBodySize / 1024;
        break;
      case "Response Body Size (KB)":
        value = f.displaySize / 1024;
        break;
    }
    const op = c.rule.op;
    if (value === undefined) return op === "≠";
    if (c.status && f.status !== undefined) return op === "≠" ? !c.status(f.status) : c.status(f.status);
    const n = c.number;
    switch (op) {
      case "=":
        return value === n;
      case "≠":
        return value !== n;
      case ">":
        return value > n;
      case "≥":
        return value >= n;
      case "<":
        return value < n;
      case "≤":
        return value <= n;
      default:
        return false;
    }
  }
}

export function inScope(scope: TrafficScope, f: Flow): boolean {
  switch (scope.kind) {
    case "all":
      return true;
    case "app":
      return (f.app?.id ?? "unknown") === scope.id;
    case "appHost":
      return (f.app?.id ?? "unknown") === scope.id && f.host === scope.host;
    case "host":
      return f.host === scope.host;
  }
}

/** The quick search box: method, URL, status and app. */
export function searchMatches(q: string, f: Flow): boolean {
  if (!q) return true;
  const hay = `${f.method_} ${f.url} ${f.status ?? ""} ${f.app?.name ?? ""}`.toLowerCase();
  return hay.includes(q);
}
