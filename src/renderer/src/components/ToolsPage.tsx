// Tools: Map Local, Rewrite, Breakpoints, Block/Allow List, Network and SSL Proxying.
// Rules are edited in a local copy of the RuleSet so typing stays smooth; the copy is sent to the engine
// (debounced for text, at once for switches and list changes), which persists and rebroadcasts it.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  AccessRule,
  ActionResult,
  BreakpointRule,
  EngineState,
  MapLocalRule,
  NetworkCondition,
  RewriteAction,
  RewriteRule,
  RuleSet,
  URLMatcher,
} from "@shared/types";
import {
  ACCESS_ACTIONS,
  METHODS,
  NETWORK_PRESETS,
  REWRITE_KINDS,
  accessSummary,
  conditionSummary,
  mergeRuleSets,
  newAccessRule,
  newBreakpoint,
  newId,
  newMapLocal,
  newRewrite,
  newRewriteAction,
} from "@shared/rules";
import { TOOLS_TABS, type ToolsPageProps, type ToolsTab } from "../lib/nav";
import { bridge, engine, useGroups } from "../lib/engine";
import { cx, usePref } from "../lib/util";
import { CodeArea } from "./CodeEditor";
import { Button, Field, Icon, Menu, Modal, Switch, Toggle, notify, useContextMenu, type MenuItem } from "./ui";

const BLURBS: Record<ToolsTab, string> = {
  mapLocal: "Answer matching requests with a local file or text instead of the real server.",
  rewrite: "Change headers, bodies or status codes of matching requests and responses on the fly.",
  breakpoints: "Pause matching requests or responses so you can edit them before they continue.",
  blockList: "Hide noisy traffic from the list, or refuse requests to hosts, paths or apps.",
  allowList: "When on, Traffy only lists traffic that matches one of these rules.",
  network: "Slow down all proxied traffic to test how apps behave on bad connections.",
  ssl: "Choose which HTTPS hosts Traffy decrypts.",
};

/** Hosts skipped by default on macOS (mirrors DEFAULT_BYPASS in the engine's settings.ts). */
const DEFAULT_BYPASS = [
  "*.apple.com",
  "*.icloud.com",
  "*.mzstatic.com",
  "*.apple-cloudkit.com",
  "*.cdn-apple.com",
  "*.icloud-content.com",
  "*.apple.news",
];

// ---------- the local rule store ----------

type UpdateRules = (fn: (rs: RuleSet) => RuleSet, immediate?: boolean) => void;

/**
 * A local copy of the rules. Edits show at once and reach the engine 250 ms after the last keystroke
 * (or at once with `immediate`). Rebroadcasts from the engine replace the copy only when no local edit
 * is waiting and the last send has had time to come back, so a stale echo never undoes typing.
 * A send carries only what changed here, applied on the engine's latest rules, so a rule an agent
 * added or changed in the meantime is kept.
 */
function useRuleStore(remote: RuleSet): [RuleSet, UpdateRules] {
  const [local, setLocal] = useState(remote);
  const localRef = useRef(remote);
  /** The engine's rules that the local copy was last based on, and the newest ones seen. */
  const baseRef = useRef(remote);
  const remoteRef = useRef(remote);
  remoteRef.current = remote;
  const timer = useRef<number | null>(null);
  const lastSend = useRef(0);

  useEffect(() => {
    let wait: number | undefined;
    const sync = () => {
      if (timer.current !== null) return; // the pending send carries the newer state
      const quiet = 400 - (Date.now() - lastSend.current);
      if (quiet > 0) {
        wait = window.setTimeout(sync, quiet);
        return;
      }
      localRef.current = remote;
      baseRef.current = remote;
      setLocal(remote);
    };
    sync();
    return () => window.clearTimeout(wait);
  }, [remote]);

  const flush = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    lastSend.current = Date.now();
    const merged = mergeRuleSets(baseRef.current, localRef.current, remoteRef.current);
    localRef.current = merged;
    baseRef.current = merged;
    setLocal(merged);
    engine.send("setRules", merged);
  }, []);

  const update = useCallback<UpdateRules>(
    (fn, immediate = false) => {
      const next = fn(localRef.current);
      localRef.current = next;
      setLocal(next);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      if (immediate) flush();
      else timer.current = window.setTimeout(flush, 250);
    },
    [flush]
  );

  // Leaving the page sends whatever is still waiting.
  useEffect(
    () => () => {
      if (timer.current !== null) flush();
    },
    [flush]
  );

  return [local, update];
}

function ruleCounts(rs: RuleSet): Partial<Record<ToolsTab, number>> {
  const on = (l: { enabled: boolean }[]) => l.filter((r) => r.enabled).length;
  return {
    mapLocal: on(rs.mapLocal),
    rewrite: on(rs.rewrites),
    breakpoints: on(rs.breakpoints),
    blockList: rs.blockListEnabled ? on(rs.blockList) : 0,
    allowList: rs.allowListEnabled ? on(rs.allowList) : 0,
  };
}

// ---------- page ----------

export function ToolsPage({ state, tab, focus, onNavigate }: ToolsPageProps) {
  const [rules, update] = useRuleStore(state.rules);
  const [selection, setSelection] = useState<Partial<Record<ToolsTab, string>>>(() => (focus ? { [tab]: focus } : {}));

  useEffect(() => {
    if (focus) setSelection((s) => ({ ...s, [tab]: focus }));
  }, [focus, tab]);

  const select = useCallback((id: string | null) => setSelection((s) => ({ ...s, [tab]: id ?? undefined })), [tab]);
  const info = TOOLS_TABS.find((t) => t.tab === tab) ?? TOOLS_TABS[0];
  const counts = ruleCounts(rules);

  let content: ReactNode = null;
  switch (tab) {
    case "mapLocal":
      content = (
        <RuleTool<MapLocalRule>
          key="mapLocal"
          title="Map Local"
          masterOn={rules.mapLocalEnabled}
          setMaster={(on) => update((rs) => ({ ...rs, mapLocalEnabled: on }), true)}
          rules={rules.mapLocal}
          setList={(fn, imm) => update((rs) => ({ ...rs, mapLocal: fn(rs.mapLocal) }), imm)}
          make={() => newMapLocal()}
          subtitle={(r) => r.matcher.pattern}
          selected={selection.mapLocal}
          onSelect={select}
          renderEditor={(r, change) => <MapLocalEditor rule={r} change={change} />}
        />
      );
      break;
    case "rewrite":
      content = (
        <RuleTool<RewriteRule>
          key="rewrite"
          title="Rewrite"
          masterOn={rules.rewriteEnabled}
          setMaster={(on) => update((rs) => ({ ...rs, rewriteEnabled: on }), true)}
          rules={rules.rewrites}
          setList={(fn, imm) => update((rs) => ({ ...rs, rewrites: fn(rs.rewrites) }), imm)}
          make={() => newRewrite()}
          subtitle={(r) => r.matcher.pattern}
          selected={selection.rewrite}
          onSelect={select}
          renderEditor={(r, change) => <RewriteEditor rule={r} change={change} />}
        />
      );
      break;
    case "breakpoints":
      content = (
        <RuleTool<BreakpointRule>
          key="breakpoints"
          title="Breakpoints"
          masterOn={rules.breakpointsEnabled}
          setMaster={(on) => update((rs) => ({ ...rs, breakpointsEnabled: on }), true)}
          rules={rules.breakpoints}
          setList={(fn, imm) => update((rs) => ({ ...rs, breakpoints: fn(rs.breakpoints) }), imm)}
          make={() => newBreakpoint()}
          subtitle={(r) => r.matcher.pattern}
          selected={selection.breakpoints}
          onSelect={select}
          renderEditor={(r, change) => <BreakpointEditor rule={r} change={change} />}
        />
      );
      break;
    case "blockList":
      content = (
        <RuleTool<AccessRule>
          key="blockList"
          title="Block List"
          masterOn={rules.blockListEnabled}
          setMaster={(on) => update((rs) => ({ ...rs, blockListEnabled: on }), true)}
          rules={rules.blockList}
          setList={(fn, imm) => update((rs) => ({ ...rs, blockList: fn(rs.blockList) }), imm)}
          make={() => newAccessRule({ name: "New Block Rule" })}
          subtitle={(r) => `${r.action} · ${accessSummary(r)}`}
          selected={selection.blockList}
          onSelect={select}
          renderEditor={(r, change) => <AccessEditor rule={r} change={change} block listOn={rules.blockListEnabled} />}
        />
      );
      break;
    case "allowList":
      content = (
        <RuleTool<AccessRule>
          key="allowList"
          title="Allow List"
          masterOn={rules.allowListEnabled}
          setMaster={(on) => update((rs) => ({ ...rs, allowListEnabled: on }), true)}
          rules={rules.allowList}
          setList={(fn, imm) => update((rs) => ({ ...rs, allowList: fn(rs.allowList) }), imm)}
          make={() => newAccessRule({ name: "New Allow Rule" })}
          subtitle={(r) => accessSummary(r)}
          selected={selection.allowList}
          onSelect={select}
          renderEditor={(r, change) => <AccessEditor rule={r} change={change} block={false} listOn={rules.allowListEnabled} />}
        />
      );
      break;
    case "network":
      content = <NetworkTool state={state} />;
      break;
    case "ssl":
      content = <SSLTool state={state} />;
      break;
  }

  const ruleTab = tab !== "network" && tab !== "ssl";
  return (
    <div className={cx("page tools-page", ruleTab && "tools-page-rules")}>
      <PageTabs
        tabs={TOOLS_TABS.map((t) => ({ ...t, count: counts[t.tab] }))}
        value={tab}
        onChange={(t) => onNavigate({ kind: "tools", tab: t })}
      />
      <div className="page-head">
        <div>
          <h1>{info.label}</h1>
          <p className="lede">{BLURBS[tab]}</p>
        </div>
      </div>
      {content}
    </div>
  );
}

// ---------- shared small pieces (also used by SettingsPage) ----------

/** A row of page tabs with icons and optional counts. */
export function PageTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { tab: T; label: string; icon: string; count?: number }[];
  value: T;
  onChange: (tab: T) => void;
}) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const strip = e.currentTarget;
    const i = tabs.findIndex((t) => t.tab === value);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    onChange(next.tab);
    requestAnimationFrame(() => strip.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
  };
  return (
    <div className="tools-tabs" role="tablist" onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.tab}
          role="tab"
          aria-selected={t.tab === value}
          tabIndex={t.tab === value ? 0 : -1}
          className={cx("tools-tab", t.tab === value && "active")}
          onClick={() => onChange(t.tab)}
        >
          <Icon name={t.icon} size={14} />
          <span>{t.label}</span>
          {!!t.count && <span className="tools-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A compact segmented control (local, so it doesn't depend on .segmented styles). */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cx("tools-seg", disabled && "disabled")} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          disabled={disabled}
          className={cx("tools-seg-item", o.value === value && "active")}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A titled group of fields. */
export function Section({
  title,
  hint,
  actions,
  className,
  children,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cx("card tools-section", className)}>
      {(title || actions) && (
        <div className="tools-section-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="tools-section-actions">{actions}</div>}
        </div>
      )}
      {children}
      {hint && <p className="hint tools-section-hint">{hint}</p>}
    </section>
  );
}

/** Copyable code with a title and an optional note. `copyText` overrides what goes to the clipboard. */
export function Snippet({ title, text, copyText, note }: { title?: ReactNode; text: string; copyText?: string; note?: ReactNode }) {
  return (
    <div className="snippet">
      <div className="snippet-head">
        <span className="snippet-title">{title}</span>
        <Button
          size="sm"
          icon="copy"
          onClick={() => {
            bridge.copy(copyText ?? text);
            notify("Copied to the clipboard.");
          }}
        >
          Copy
        </Button>
      </div>
      <pre className="snippet-code mono">{text}</pre>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** Integer input that keeps its own text while typing and reports valid values (debounced by `delay`). */
export function NumberInput({
  value,
  onCommit,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  delay = 0,
  className,
  placeholder,
  ariaLabel,
}: {
  value: number;
  onCommit: (n: number) => void;
  min?: number;
  max?: number;
  delay?: number;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const parse = (t: string): number | null => {
    const s = t.trim();
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return n >= min && n <= max ? n : null;
  };
  const commit = (t: string) => {
    window.clearTimeout(timer.current);
    const n = parse(t);
    if (n !== null && n !== latest.current) onCommit(n);
  };

  return (
    <input
      className={cx("tools-mono", className)}
      inputMode="numeric"
      spellCheck={false}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={text}
      onFocus={() => (focused.current = true)}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        window.clearTimeout(timer.current);
        if (delay > 0) timer.current = window.setTimeout(() => commit(t), delay);
        else commit(t);
      }}
      onBlur={() => {
        focused.current = false;
        commit(text);
        setText(String(parse(text) ?? latest.current));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(text);
      }}
    />
  );
}

// ---------- certificate card (used here and in Settings → Certificate) ----------

async function runAction(fn: () => Promise<ActionResult>): Promise<void> {
  try {
    const r = await fn();
    if (r.message) notify(r.message, r.ok ? "info" : "error");
    else if (!r.ok) notify("That didn't work. Try again.", "error");
  } catch (e) {
    notify((e as Error).message || "That didn't work. Try again.", "error");
  }
}

/** Certificate status with one obvious next action. */
export function CertificateCard({ state }: { state: EngineState }) {
  const status = state.system.certStatus;
  const busy = state.system.busy === "trust";
  const platform = state.system.platform;
  const [confirm, setConfirm] = useState(false);

  const ask =
    platform === "win32" ? "Windows will ask you to confirm." : platform === "darwin" ? "macOS will ask for your password." : "You'll be asked for your password.";
  const removal = platform === "win32" ? "Removing it takes one click." : "Removing it takes one click and your password.";
  const view = {
    trusted: {
      icon: "shield",
      tone: "ok",
      title: "Certificate installed",
      text: `HTTPS traffic can be decrypted. ${removal}`,
    },
    untrusted: {
      icon: "warning",
      tone: "warn",
      title: "Certificate not trusted",
      text:
        platform === "darwin"
          ? "It's in your keychain but macOS doesn't trust it, so HTTPS can't be decrypted."
          : "It's installed but this computer doesn't trust it, so HTTPS can't be decrypted.",
    },
    notInstalled: {
      icon: "shield",
      tone: "off",
      title: "No certificate installed",
      text: `Install it to see inside HTTPS traffic. ${ask}`,
    },
  }[status];

  return (
    <div className="card cert-card">
      <div className="cert-head">
        <span className={cx("cert-icon", `cert-${view.tone}`)}>
          <Icon name={view.icon} size={22} />
        </span>
        <div className="cert-text">
          <h2>{view.title}</h2>
          <p className="muted">{view.text}</p>
        </div>
      </div>
      <div className="cert-actions">
        {status === "notInstalled" && (
          <Button variant="primary" disabled={busy} onClick={() => void runAction(bridge.installCert)}>
            Install certificate…
          </Button>
        )}
        {status === "untrusted" && (
          <>
            <Button variant="primary" disabled={busy} onClick={() => void runAction(bridge.installCert)}>
              Trust certificate…
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => setConfirm(true)}>
              Remove
            </Button>
          </>
        )}
        {status === "trusted" && (
          <Button variant="danger" icon="trash" disabled={busy} onClick={() => setConfirm(true)}>
            Remove certificate…
          </Button>
        )}
        {busy && <span className="hint">Waiting…</span>}
      </div>
      {confirm && (
        <div className="confirm-box cert-confirm">
          <p>Remove the Traffy certificate from this computer? HTTPS traffic shows as encrypted tunnels until you install it again.</p>
          <div className="confirm-actions">
            <Button size="sm" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setConfirm(false);
                void runAction(bridge.removeCert);
              }}
            >
              Remove
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- rule list + editor ----------

interface BaseRule {
  id: string;
  name: string;
  enabled: boolean;
  matcher: URLMatcher;
}

type Change<R> = (fn: (r: R) => R, immediate?: boolean) => void;

function cloneRule<R extends BaseRule>(r: R): R {
  const c = structuredClone(r) as R & { actions?: RewriteAction[] };
  c.id = newId();
  c.name = `${r.name} copy`;
  if (Array.isArray(c.actions)) c.actions = c.actions.map((a) => ({ ...a, id: newId() }));
  return c;
}

function RuleTool<R extends BaseRule>({
  title,
  masterOn,
  setMaster,
  rules,
  setList,
  make,
  subtitle,
  selected,
  onSelect,
  renderEditor,
}: {
  title: string;
  masterOn: boolean;
  setMaster: (on: boolean) => void;
  rules: R[];
  setList: (fn: (l: R[]) => R[], immediate?: boolean) => void;
  make: () => R;
  subtitle: (r: R) => string;
  selected: string | undefined;
  onSelect: (id: string | null) => void;
  renderEditor: (r: R, change: Change<R>) => ReactNode;
}) {
  const openContext = useContextMenu();
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; over: number; after: boolean } | null>(null);
  const current = rules.find((r) => r.id === selected) ?? rules[0];
  const index = current ? rules.indexOf(current) : -1;

  useEffect(() => {
    if (!current) return;
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(current.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = () => {
    const r = make();
    setList((l) => [...l, r], true);
    onSelect(r.id);
  };
  const remove = (id: string) => {
    const i = rules.findIndex((r) => r.id === id);
    if (i < 0) return;
    if (current?.id === id) {
      const neighbour = rules[i + 1] ?? rules[i - 1];
      onSelect(neighbour?.id ?? null);
    }
    setList((l) => l.filter((r) => r.id !== id), true);
  };
  const duplicate = (r: R) => {
    const copy = cloneRule(r);
    setList((l) => {
      const i = l.findIndex((x) => x.id === r.id);
      const next = [...l];
      next.splice(i < 0 ? next.length : i + 1, 0, copy);
      return next;
    }, true);
    onSelect(copy.id);
  };
  const setEnabled = (id: string, on: boolean) => setList((l) => l.map((r) => (r.id === id ? { ...r, enabled: on } : r)), true);
  const move = (id: string, to: number) =>
    setList((l) => {
      const from = l.findIndex((r) => r.id === id);
      if (from < 0) return l;
      const next = [...l];
      const [item] = next.splice(from, 1);
      next.splice(Math.max(0, Math.min(next.length, to > from ? to - 1 : to)), 0, item);
      return next;
    }, true);

  const change: Change<R> = (fn, immediate) => {
    if (!current) return;
    const id = current.id;
    setList((l) => l.map((r) => (r.id === id ? fn(r) : r)), immediate);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys typed into a row's switch belong to the switch.
    if (!rules.length || e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = rules[Math.max(0, Math.min(rules.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) onSelect(next.id);
    } else if ((e.key === "Delete" || e.key === "Backspace") && current) {
      e.preventDefault();
      remove(current.id);
    } else if (e.key === " " && current) {
      e.preventDefault();
      setEnabled(current.id, !current.enabled);
    }
  };

  const menuFor = (r: R): MenuItem[] => {
    const i = rules.indexOf(r);
    return [
      { label: r.enabled ? "Turn off" : "Turn on", icon: r.enabled ? "pause" : "play", onSelect: () => setEnabled(r.id, !r.enabled) },
      { label: "Duplicate", icon: "copy", onSelect: () => duplicate(r) },
      "separator",
      { label: "Move up", icon: "upload", disabled: i <= 0, onSelect: () => move(r.id, i - 1) },
      { label: "Move down", icon: "download", disabled: i >= rules.length - 1, onSelect: () => move(r.id, i + 2) },
      "separator",
      { label: "Delete", icon: "trash", danger: true, onSelect: () => remove(r.id) },
    ];
  };

  return (
    <div className="rule-split">
      <div className="rule-list-pane">
        <label className="rule-master">
          <span>Enable {title}</span>
          <Switch checked={masterOn} onChange={setMaster} />
        </label>
        <div
          className="rule-list"
          ref={listRef}
          role="listbox"
          aria-label={`${title} rules`}
          tabIndex={0}
          onKeyDown={onKey}
        >
          {rules.length === 0 ? (
            <div className="rule-empty">
              <span>No rules yet.</span>
              <span>Click + to add one, or right-click a request.</span>
            </div>
          ) : (
            rules.map((r, i) => (
              <div
                key={r.id}
                data-id={r.id}
                role="option"
                aria-selected={r.id === current?.id}
                className={cx(
                  "rule-row",
                  r.id === current?.id && "selected",
                  !(masterOn && r.enabled) && "off",
                  drag && drag.id !== r.id && drag.over === i && (drag.after ? "drop-after" : "drop-before")
                )}
                draggable
                onClick={() => onSelect(r.id)}
                onContextMenu={(e) => {
                  onSelect(r.id);
                  openContext(e, menuFor(r));
                }}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", r.name);
                  setDrag({ id: r.id, over: i, after: false });
                }}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > box.top + box.height / 2;
                  if (drag.over !== i || drag.after !== after) setDrag({ ...drag, over: i, after });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag) move(drag.id, drag.after ? i + 1 : i);
                  setDrag(null);
                }}
                onDragEnd={() => setDrag(null)}
              >
                <Switch checked={r.enabled} onChange={(v) => setEnabled(r.id, v)} title={r.enabled ? "Turn off" : "Turn on"} />
                <span className="rule-row-text">
                  <span className="rule-row-name">{r.name || "Untitled"}</span>
                  <span className="rule-row-sub">{subtitle(r).trim() || "No pattern"}</span>
                </span>
              </div>
            ))
          )}
        </div>
        <div className="rule-list-foot">
          <Button variant="ghost" size="sm" icon="plus" title="Add rule" onClick={add} />
          <Button variant="ghost" size="sm" icon="minus" title="Delete rule" disabled={!current} onClick={() => current && remove(current.id)} />
          <Button variant="ghost" size="sm" icon="copy" title="Duplicate" disabled={!current} onClick={() => current && duplicate(current)} />
        </div>
      </div>
      <div className="rule-editor-pane">
        {current ? (
          <div className="rule-editor" key={current.id}>
            {renderEditor(current, change)}
          </div>
        ) : (
          <div className="rule-placeholder">
            <Icon name="list" size={22} />
            <div className="rule-placeholder-title">No rule selected</div>
            <div className="hint">Select or add a rule to edit it.</div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- editors ----------

function regexError(m: URLMatcher): string | null {
  if (!m.isRegex || !m.pattern) return null;
  try {
    new RegExp(m.pattern, "i");
    return null;
  } catch (e) {
    return `Not a valid regular expression: ${(e as Error).message.replace(/^Invalid regular expression: /, "")}`;
  }
}

const matchHint = (m: URLMatcher) =>
  m.isRegex
    ? "Matched against the full URL, case-insensitive."
    : "* matches anything, ? matches one character. Without a scheme, the pattern matches host + path.";

function MatcherFields<R extends BaseRule>({
  rule,
  change,
  placeholder = "https://api.example.com/users/*",
  showHint = true,
}: {
  rule: R;
  change: Change<R>;
  placeholder?: string;
  showHint?: boolean;
}) {
  const setMatcher = (m: Partial<URLMatcher>, immediate?: boolean) => change((r) => ({ ...r, matcher: { ...r.matcher, ...m } }), immediate);
  return (
    <>
      <Field label="Name">
        <input value={rule.name} placeholder="Name" onChange={(e) => change((r) => ({ ...r, name: e.target.value }))} />
      </Field>
      <div className="row">
        <Field label="URL" error={regexError(rule.matcher)} hint={showHint ? matchHint(rule.matcher) : undefined}>
          <input
            className="tools-mono"
            spellCheck={false}
            placeholder={placeholder}
            value={rule.matcher.pattern}
            onChange={(e) => setMatcher({ pattern: e.target.value })}
          />
        </Field>
        <Field label="Method">
          <select value={rule.matcher.method} onChange={(e) => setMatcher({ method: e.target.value }, true)}>
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Toggle label="Use regular expression" checked={rule.matcher.isRegex} onChange={(v) => setMatcher({ isRegex: v }, true)} />
    </>
  );
}

function MapLocalEditor({ rule, change }: { rule: MapLocalRule; change: Change<MapLocalRule> }) {
  const choose = async () => {
    const p = await bridge.pickFile().catch(() => null);
    if (p) change((r) => ({ ...r, filePath: p }), true);
  };
  return (
    <>
      <Section title="Match">
        <MatcherFields rule={rule} change={change} />
      </Section>
      <Section title="Response">
        <div className="tools-inline">
          <Field label="Status code">
            <NumberInput
              className="tools-status-input"
              value={rule.statusCode}
              min={100}
              max={999}
              onCommit={(n) => change((r) => ({ ...r, statusCode: n }))}
            />
          </Field>
          <div className="field tools-field-auto">
            <span className="field-label">Body from</span>
            <Seg
              value={rule.source}
              options={[
                { value: "Text", label: "Text" },
                { value: "File", label: "File" },
              ]}
              onChange={(v) => change((r) => ({ ...r, source: v }), true)}
            />
          </div>
        </div>
        {rule.source === "File" && (
          <Field label="File" hint="The file is read each time a request matches, so edits show up on the next request.">
            <div className="input-group">
              <input
                className="tools-mono"
                spellCheck={false}
                placeholder="~/mocks/users.json"
                value={rule.filePath}
                onChange={(e) => change((r) => ({ ...r, filePath: e.target.value }))}
              />
              <Button onClick={() => void choose()}>Choose…</Button>
            </div>
          </Field>
        )}
      </Section>
      <Section title="Headers" hint="One header per line, as Name: Value.">
        <CodeArea
          value={rule.headers}
          onChange={(v) => change((r) => ({ ...r, headers: v }))}
          language="plain"
          rows={4}
          placeholder="Content-Type: application/json"
        />
      </Section>
      {rule.source === "Text" && (
        <Section title="Body" className="tools-section-grow">
          <CodeArea
            value={rule.body}
            onChange={(v) => change((r) => ({ ...r, body: v }))}
            rows={18}
            title={rule.name ? `${rule.name} — Response Body` : "Response Body"}
          />
        </Section>
      )}
    </>
  );
}

function RewriteEditor({ rule, change }: { rule: RewriteRule; change: Change<RewriteRule> }) {
  const setAction = (id: string, fn: (a: RewriteAction) => RewriteAction, immediate?: boolean) =>
    change((r) => ({ ...r, actions: r.actions.map((a) => (a.id === id ? fn(a) : a)) }), immediate);
  return (
    <>
      <Section title="Match">
        <MatcherFields rule={rule} change={change} />
      </Section>
      <Section
        title="Actions"
        hint="Actions run in order. Body changes on compressed responses are applied to the decompressed body."
        actions={
          <Button size="sm" icon="plus" onClick={() => change((r) => ({ ...r, actions: [...r.actions, newRewriteAction()] }), true)}>
            Add action
          </Button>
        }
      >
        {rule.actions.length === 0 && <p className="hint tools-none">No actions. This rule changes nothing until you add one.</p>}
        {rule.actions.map((a, i) => (
          <div className="rewrite-action" key={a.id}>
            <div className="rewrite-action-head">
              <span className="rewrite-action-num">{i + 1}</span>
              <select
                className="tools-select-auto"
                aria-label="Phase"
                value={a.phase}
                disabled={a.kind === "Set Status Code"}
                onChange={(e) => setAction(a.id, (x) => ({ ...x, phase: e.target.value as RewriteAction["phase"] }), true)}
              >
                <option value="Request">Request</option>
                <option value="Response">Response</option>
              </select>
              <select
                className="tools-select-auto"
                aria-label="Action"
                value={a.kind}
                onChange={(e) => {
                  const kind = e.target.value as RewriteAction["kind"];
                  setAction(a.id, (x) => ({ ...x, kind, phase: kind === "Set Status Code" ? "Response" : x.phase }), true);
                }}
              >
                {REWRITE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <span className="tools-spacer" />
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                title="Remove action"
                onClick={() => change((r) => ({ ...r, actions: r.actions.filter((x) => x.id !== a.id) }), true)}
              />
            </div>
            <RewriteActionFields action={a} set={(fn, imm) => setAction(a.id, fn, imm)} />
          </div>
        ))}
      </Section>
    </>
  );
}

function RewriteActionFields({ action: a, set }: { action: RewriteAction; set: (fn: (a: RewriteAction) => RewriteAction, immediate?: boolean) => void }) {
  const input = (field: "key" | "value", placeholder: string, label: string) => (
    <input
      className="tools-mono"
      spellCheck={false}
      aria-label={label}
      placeholder={placeholder}
      value={a[field]}
      onChange={(e) => set((x) => ({ ...x, [field]: e.target.value }))}
    />
  );
  switch (a.kind) {
    case "Set Header":
      return (
        <div className="tools-pair">
          {input("key", "Header name", "Header")}
          {input("value", "Value", "Value")}
        </div>
      );
    case "Remove Header":
      return input("key", "Header name", "Header");
    case "Replace Body":
      return <CodeArea value={a.value} onChange={(v) => set((x) => ({ ...x, value: v }))} rows={8} title="Rewrite Value" />;
    case "Find & Replace in Body":
      return (
        <div className="tools-stack">
          {input("key", "Find", "Find")}
          {input("value", "Replace with", "Replace")}
        </div>
      );
    case "Set Status Code":
      return <div className="tools-status-input">{input("value", "e.g. 500", "Status")}</div>;
  }
}

function BreakpointEditor({ rule, change }: { rule: BreakpointRule; change: Change<BreakpointRule> }) {
  return (
    <>
      <Section title="Match">
        <MatcherFields rule={rule} change={change} />
      </Section>
      <Section
        title="When"
        hint="Paused requests open in the breakpoint editor, where you can edit them and choose Execute or Abort."
      >
        <Toggle label="Pause on request" checked={rule.onRequest} onChange={(v) => change((r) => ({ ...r, onRequest: v }), true)} />
        <Toggle label="Pause on response" checked={rule.onResponse} onChange={(v) => change((r) => ({ ...r, onResponse: v }), true)} />
      </Section>
    </>
  );
}

function AccessEditor({ rule, change, block, listOn }: { rule: AccessRule; change: Change<AccessRule>; block: boolean; listOn: boolean }) {
  const groups = useGroups();
  const apps = (groups?.apps ?? []).filter((g) => g.app);
  const empty = !rule.matcher.pattern.trim() && !rule.app.trim();
  const appItems = (): MenuItem[] => [
    { label: "Any app", onSelect: () => change((r) => ({ ...r, app: "" }), true) },
    "separator",
    ...(apps.length
      ? apps.map(
          (g): MenuItem => ({
            label: g.app!.name,
            icon: "app",
            onSelect: () => change((r) => ({ ...r, app: g.app!.bundleId ?? g.app!.name }), true),
          })
        )
      : [{ label: "No apps seen yet", disabled: true } as MenuItem]),
  ];
  const detail = ACCESS_ACTIONS.find((a) => a.action === rule.action)?.detail;

  return (
    <>
      <Section
        title="Match"
        hint="Fill in a URL, an app, or both. * matches anything; without a scheme the pattern matches host + path, so example.com/* covers a whole host (encrypted connections included). Apps match by name or bundle id."
      >
        <MatcherFields rule={rule} change={change} placeholder="api.example.com/*   (empty = any URL)" showHint={false} />
        <Field label="App">
          <div className="input-group">
            <input value={rule.app} placeholder="Any app" spellCheck={false} onChange={(e) => change((r) => ({ ...r, app: e.target.value }))} />
            <Menu items={appItems} icon="app" title="Pick an app seen in the traffic" />
          </div>
        </Field>
      </Section>
      {block && (
        <Section title="Action">
          <Seg
            value={rule.action}
            options={ACCESS_ACTIONS.map((a) => ({ value: a.action, label: a.action }))}
            onChange={(v) => change((r) => ({ ...r, action: v }), true)}
          />
          {detail && <p className="muted tools-detail">{detail}</p>}
        </Section>
      )}
      {empty && (
        <div className="banner banner-warn tools-banner">
          <Icon name="warning" />
          <span className="banner-text">This rule matches nothing until you fill in a URL or an app.</span>
        </div>
      )}
      {!block && !listOn && (
        <div className="banner tools-banner">
          <Icon name="info" />
          <span className="banner-text">The Allow List is off. Turn it on at the top left to only list matching traffic.</span>
        </div>
      )}
    </>
  );
}

// ---------- Network ----------

function NetworkTool({ state }: { state: EngineState }) {
  const current = state.networkCondition;
  const custom = state.settings.customCondition;

  const row = (c: NetworkCondition | null, title: string, detail: string) => {
    const selected = current?.name === c?.name;
    return (
      <button
        key={title}
        role="radio"
        aria-checked={selected}
        className={cx("net-row", selected && "selected")}
        onClick={() => engine.send("setNetworkCondition", c)}
      >
        <span className="net-radio" />
        <span className="net-title">{title}</span>
        <span className="net-detail mono">{detail}</span>
      </button>
    );
  };

  const setCustom = (patch: Partial<NetworkCondition>) => {
    const next = { ...custom, ...patch, name: "Custom" };
    engine.send("updateSettings", { customCondition: next });
    if (current?.name === "Custom") engine.send("setNetworkCondition", next);
  };

  return (
    <>
      <Section
        title="Profile"
        hint="Applies to all traffic that goes through Traffy, including encrypted tunnels. Bandwidth is shared by every connection."
      >
        <div className="net-list" role="radiogroup" aria-label="Network profile">
          {row(null, "No throttling", "Full speed")}
          {NETWORK_PRESETS.map((p) => row(p, p.name, conditionSummary(p)))}
          {row(custom, "Custom", conditionSummary(custom))}
        </div>
      </Section>
      <Section title="Custom profile" hint="Use 0 for unlimited bandwidth.">
        <div className="net-custom">
          <label className="net-field">
            <span className="field-label">Added latency</span>
            <NumberInput value={custom.latencyMs} max={60_000} delay={250} onCommit={(n) => setCustom({ latencyMs: n })} ariaLabel="Added latency" />
            <span className="hint">ms</span>
          </label>
          <label className="net-field">
            <span className="field-label">Download</span>
            <NumberInput value={custom.downKbps} delay={250} onCommit={(n) => setCustom({ downKbps: n })} ariaLabel="Download" />
            <span className="hint">kbps</span>
          </label>
          <label className="net-field">
            <span className="field-label">Upload</span>
            <NumberInput value={custom.upKbps} delay={250} onCommit={(n) => setCustom({ upKbps: n })} ariaLabel="Upload" />
            <span className="hint">kbps</span>
          </label>
        </div>
      </Section>
    </>
  );
}

// ---------- SSL Proxying ----------

function SSLTool({ state }: { state: EngineState }) {
  const s = state.settings;
  const [newHost, setNewHost] = useState("");
  const mac = state.system.platform === "darwin";
  const set = (patch: Partial<typeof s>) => engine.send("updateSettings", patch);

  const addHost = () => {
    const h = newHost.trim().toLowerCase();
    if (!h) return;
    if (!s.bypassHosts.includes(h)) set({ bypassHosts: [...s.bypassHosts, h] });
    setNewHost("");
  };
  const decrypt = (host: string) => {
    const h = host.toLowerCase();
    set({ pinnedHosts: s.pinnedHosts.filter((x) => x.toLowerCase() !== h), bypassHosts: s.bypassHosts.filter((x) => x.toLowerCase() !== h) });
  };
  const sameList = s.bypassHosts.length === DEFAULT_BYPASS.length && s.bypassHosts.every((h, i) => h === DEFAULT_BYPASS[i]);

  return (
    <>
      <CertificateCard state={state} />
      <Section hint="Hosts that aren't decrypted still appear in the list as encrypted tunnels, so you see every connection.">
        <Toggle label="Decrypt HTTPS traffic" checked={s.decryptEnabled} onChange={(v) => set({ decryptEnabled: v })} />
      </Section>
      <Section
        title="Don't decrypt"
        hint={
          mac
            ? "Apple services pin their certificates, so they're skipped by default."
            : "Connections to these hosts pass through untouched. *.example.com covers every subdomain."
        }
        actions={
          mac && (
            <Button variant="ghost" size="sm" disabled={sameList} onClick={() => set({ bypassHosts: [...DEFAULT_BYPASS] })}>
              Restore defaults
            </Button>
          )
        }
      >
        {s.bypassHosts.length > 0 && (
          <ul className="host-list">
            {s.bypassHosts.map((h) => (
              <li key={h} className="host-row">
                <span className="mono">{h}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  icon="minus"
                  title={`Decrypt ${h} again`}
                  onClick={() => set({ bypassHosts: s.bypassHosts.filter((x) => x !== h) })}
                />
              </li>
            ))}
          </ul>
        )}
        <div className="input-group">
          <input
            className="tools-mono"
            spellCheck={false}
            placeholder="*.example.com"
            value={newHost}
            onChange={(e) => setNewHost(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addHost()}
          />
          <Button disabled={!newHost.trim()} onClick={addHost}>
            Add
          </Button>
        </div>
      </Section>
      <Section
        title="Auto-skipped (SSL pinning)"
        hint="When an app rejects Traffy's certificate, its host is added here so the app keeps working."
        actions={
          s.pinnedHosts.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => set({ pinnedHosts: [] })}>
              Clear all
            </Button>
          )
        }
      >
        {s.pinnedHosts.length === 0 ? (
          <p className="muted tools-none">None yet</p>
        ) : (
          <ul className="host-list">
            {s.pinnedHosts.map((h) => (
              <li key={h} className="host-row">
                <span className="mono">{h}</span>
                <Button variant="ghost" size="sm" onClick={() => decrypt(h)}>
                  Try again
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
