import type { FilterField, FilterOperator, FilterRule, TrafficChip } from "./types";
import { newId } from "./rules";

/** Menu sections, separated by dividers. */
export const FIELD_GROUPS: FilterField[][] = [
  ["All"],
  ["URL", "Host", "Path", "Query String"],
  ["Request Header", "Response Header"],
  ["Request Body", "Response Body"],
  ["Type", "Method", "Status Code", "Content Type", "App"],
  ["Duration (ms)", "Request Body Size (KB)", "Response Body Size (KB)"],
];

export const TEXT_OPERATORS: FilterOperator[] = [
  "Contains",
  "Doesn't Contain",
  "Equals",
  "Doesn't Equal",
  "Starts With",
  "Ends With",
  "Matches Regex",
];
export const NUMERIC_OPERATORS: FilterOperator[] = ["=", "≠", ">", "≥", "<", "≤"];

const NUMERIC_FIELDS = new Set<FilterField>(["Status Code", "Duration (ms)", "Request Body Size (KB)", "Response Body Size (KB)"]);

export const isNumericField = (f: FilterField) => NUMERIC_FIELDS.has(f);
export const isBodyField = (f: FilterField) => f === "Request Body" || f === "Response Body";
export const operatorsFor = (f: FilterField) => (isNumericField(f) ? NUMERIC_OPERATORS : TEXT_OPERATORS);
/** Operators that match when the text is absent. */
export const isNegative = (op: FilterOperator) => op === "Doesn't Contain" || op === "Doesn't Equal" || op === "≠";

export const PLACEHOLDERS: Record<FilterField, string> = {
  All: "URL, method, status or app",
  URL: "https://api.example.com/users",
  Host: "api.example.com",
  Path: "/api/users",
  "Query String": "page=2",
  "Request Header": "authorization  or  content-type: application/json",
  "Response Header": "authorization  or  content-type: application/json",
  "Request Body": "Text in the body",
  "Response Body": "Text in the body",
  Method: "POST",
  Type: "JSON, HTML, Images, Errors, Modified…",
  "Status Code": "404, 4xx or 5xx",
  "Content Type": "json",
  App: "Safari",
  "Duration (ms)": "Milliseconds",
  "Request Body Size (KB)": "Kilobytes",
  "Response Body Size (KB)": "Kilobytes",
};

export const newFilterRule = (r: Partial<FilterRule> = {}): FilterRule => ({
  id: newId(),
  enabled: true,
  field: "URL",
  op: "Contains",
  value: "",
  ...r,
});

export const isActive = (r: FilterRule) => r.enabled && r.value.trim() !== "";

/** "4xx", "40x", "404" → a matcher; null when the text isn't such a pattern. */
export function statusPattern(s: string): ((code: number) => boolean) | null {
  const c = s.trim().toLowerCase();
  if (!/^[0-9x]{3}$/.test(c) || !c.includes("x")) return null;
  return (code) => {
    const d = String(code);
    return d.length === 3 && [...c].every((ch, i) => ch === "x" || ch === d[i]);
  };
}

/** Null when valid; a short reason otherwise. */
export function filterProblem(r: FilterRule): string | null {
  if (!isActive(r)) return null;
  const v = r.value.trim();
  if (r.op === "Matches Regex") {
    try {
      new RegExp(v, "i");
    } catch {
      return "Invalid regular expression";
    }
  }
  if (isNumericField(r.field)) {
    if (r.field === "Status Code" && (r.op === "=" || r.op === "≠") && statusPattern(v)) return null;
    if (!Number.isFinite(Number(v.replace(",", ".")))) {
      return r.field === "Status Code" ? "Use a number, or a pattern like 4xx" : "Use a number";
    }
  }
  return null;
}

export const activeFilterCount = (rules: FilterRule[]) => rules.filter((r) => isActive(r) && !filterProblem(r)).length;

// ---------- chips ----------

export const CHIPS: TrafficChip[] = ["All", "JSON", "HTML", "JS", "CSS", "Images", "Media", "WebSocket", "Encrypted", "Errors", "Modified"];

const chipNamed = (v: string): TrafficChip | undefined => CHIPS.find((c) => c.toLowerCase() === v.trim().toLowerCase());

/** The chip row is a shortcut for a "Type · Equals · <chip>" rule. */
export function chipOf(rules: FilterRule[]): TrafficChip {
  for (const r of rules) {
    if (r.enabled && r.field === "Type" && r.op === "Equals") {
      const chip = chipNamed(r.value);
      if (chip && chip !== "All") return chip;
    }
  }
  return "All";
}

export function withChip(rules: FilterRule[], chip: TrafficChip): FilterRule[] {
  let next = rules.filter((r) => !(r.field === "Type" && r.op === "Equals" && chipNamed(r.value)));
  if (chip !== "All") next.unshift(newFilterRule({ field: "Type", op: "Equals", value: chip }));
  // Drop the blank starter row once there's a real rule; keep one row otherwise.
  const nonBlank = next.filter((r) => r.value.trim() !== "");
  if (nonBlank.length) next = nonBlank;
  if (!next.length) next = [newFilterRule()];
  return next;
}
