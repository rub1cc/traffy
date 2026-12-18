import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentPermission, FilterPreset, NetworkCondition, RuleSet, Settings } from "@shared/types";
import { encodeRuleSet, normalizeRuleSet } from "@shared/rules";

export const DEFAULT_BYPASS = [
  "*.apple.com",
  "*.icloud.com",
  "*.mzstatic.com",
  "*.apple-cloudkit.com",
  "*.cdn-apple.com",
  "*.icloud-content.com",
  "*.apple.news",
];

export const PERMISSIONS: AgentPermission[] = ["read", "replay", "rules", "control", "breakpoints"];

export function defaultSettings(): Settings {
  return {
    port: 9090,
    captureOnLaunch: true,
    captureWasOn: false,
    decryptEnabled: true,
    bypassHosts: process.platform === "darwin" ? [...DEFAULT_BYPASS] : [],
    pinnedHosts: [],
    onboarded: false,
    filterPresets: [],
    customCondition: { name: "Custom", latencyMs: 300, downKbps: 1000, upKbps: 500 },
    mcpEnabled: false,
    mcpPort: 9091,
    mcpShowSecrets: false,
    mcpAllow: { read: true, replay: true, rules: true, control: true, breakpoints: true },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
const port = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536 ? (v as number) : undefined);

function normalizePresets(v: unknown): FilterPreset[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).map((p) => ({
    id: String(p.id ?? crypto.randomUUID()).toUpperCase(),
    name: String(p.name ?? "Untitled"),
    matchAny: !!p.matchAny,
    rules: (Array.isArray(p.rules) ? p.rules : []).filter(isObj).map((r) => ({
      id: String(r.id ?? crypto.randomUUID()).toUpperCase(),
      enabled: r.enabled !== false,
      field: (r.field as Settings["filterPresets"][number]["rules"][number]["field"]) ?? "URL",
      op: (r.op as Settings["filterPresets"][number]["rules"][number]["op"]) ?? "Contains",
      value: String(r.value ?? ""),
    })),
  }));
}

function normalizeCondition(v: unknown, fallback: NetworkCondition): NetworkCondition {
  if (!isObj(v)) return fallback;
  const n = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : d);
  return {
    name: typeof v.name === "string" ? v.name : fallback.name,
    latencyMs: n(v.latencyMs, fallback.latencyMs),
    downKbps: n(v.downKbps, fallback.downKbps),
    upKbps: n(v.upKbps, fallback.upKbps),
  };
}

export function normalizeSettings(input: unknown): Settings {
  const d = defaultSettings();
  if (!isObj(input)) return d;
  const b = (k: keyof Settings) => (typeof input[k] === "boolean" ? (input[k] as boolean) : (d[k] as boolean));
  const allow = isObj(input.mcpAllow) ? input.mcpAllow : {};
  return {
    port: port(input.port) ?? d.port,
    captureOnLaunch: b("captureOnLaunch"),
    captureWasOn: b("captureWasOn"),
    decryptEnabled: b("decryptEnabled"),
    bypassHosts: strings(input.bypassHosts) ?? d.bypassHosts,
    pinnedHosts: strings(input.pinnedHosts) ?? d.pinnedHosts,
    onboarded: b("onboarded"),
    filterPresets: normalizePresets(input.filterPresets),
    customCondition: normalizeCondition(input.customCondition, d.customCondition),
    mcpEnabled: b("mcpEnabled"),
    mcpPort: port(input.mcpPort) ?? d.mcpPort,
    mcpShowSecrets: b("mcpShowSecrets"),
    mcpAllow: Object.fromEntries(PERMISSIONS.map((p) => [p, typeof allow[p] === "boolean" ? allow[p] : true])) as Settings["mcpAllow"],
  };
}

function writeAtomic(file: string, data: string, mode?: number): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

/** settings.json and rules.json in the data directory. */
export class Persistence {
  readonly settingsPath: string;
  readonly rulesPath: string;
  private savedRules = "";
  private timer: NodeJS.Timeout | null = null;
  private pending: Settings | null = null;

  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.settingsPath = path.join(dir, "settings.json");
    this.rulesPath = path.join(dir, "rules.json");
  }

  loadSettings(): Settings {
    try {
      return normalizeSettings(JSON.parse(fs.readFileSync(this.settingsPath, "utf8")));
    } catch {
      const s = defaultSettings();
      this.saveSettingsNow(s);
      return s;
    }
  }

  saveSettings(s: Settings): void {
    this.pending = s;
    this.timer ??= setTimeout(() => this.flush(), 300);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending) this.saveSettingsNow(this.pending);
    this.pending = null;
  }

  private saveSettingsNow(s: Settings): void {
    try {
      writeAtomic(this.settingsPath, JSON.stringify(s, null, 2) + "\n");
    } catch {
      /* read-only disk: keep going in memory */
    }
  }

  loadRules(): RuleSet {
    try {
      const text = fs.readFileSync(this.rulesPath, "utf8");
      const set = normalizeRuleSet(JSON.parse(text));
      this.savedRules = encodeRuleSet(set);
      return set;
    } catch {
      return normalizeRuleSet({});
    }
  }

  /** Writes rules.json only when the rules actually changed. */
  saveRules(set: RuleSet): void {
    const text = encodeRuleSet(set);
    if (text === this.savedRules) return;
    try {
      writeAtomic(this.rulesPath, text);
      this.savedRules = text;
    } catch {
      /* ignore */
    }
  }
}
