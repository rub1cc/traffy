import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineState, FlowRow } from "@shared/types";
import { activeFilterCount, chipOf, CHIPS, withChip } from "@shared/filter";
import { conditionSummary, NETWORK_PRESETS, sameCondition } from "@shared/rules";
import type { TrafficView, ViewUpdate } from "../App";
import { bridge, engine, useTrafficWindow } from "../lib/engine";
import type { Page } from "../lib/nav";
import { cx, isMac, mod, usePref } from "../lib/util";
import { flowMenu, onReveal } from "./actions";
import { Inspector } from "./Inspector";
import { RichFilterBar } from "./RichFilterBar";
import { TrafficTable } from "./TrafficTable";
import { Button, Icon, Menu, notify, Switch, type MenuItem } from "./ui";

type Layout = "right" | "bottom";

function CaptureButton({ state }: { state: EngineState }) {
  const on = state.system.captureOn;
  const busy = state.system.busy === "capture";
  const toggle = async () => {
    const r = await bridge.setCapture(!on);
    if (!r.ok && r.message && r.message !== "Cancelled.") notify(r.message, "error");
  };
  if (!state.system.proxySupported && !on) {
    return (
      <span className="capture-manual" title={state.system.proxyNote}>
        <Icon name="info" size={14} /> Point apps at 127.0.0.1:{state.proxy.port}
      </span>
    );
  }
  return (
    <button
      className={cx("capture-btn", on && "on")}
      disabled={busy || (!on && !state.proxy.running)}
      onClick={toggle}
      title={on ? `Pause: stop routing this computer's traffic through Traffy (${mod}R)` : `Route this computer's HTTP and HTTPS traffic through Traffy (${mod}R)`}
    >
      <span className="capture-dot" />
      <span className="capture-label">{busy ? (on ? "Pausing…" : "Starting…") : on ? "Capturing" : "Start capture"}</span>
      {on && !busy && <span className="capture-hover">Pause capture</span>}
    </button>
  );
}

/** Whether traffic is flowing through Traffy, in words, so a paused or stopped proxy is never a surprise. */
function ProxyStatus({ state }: { state: EngineState }) {
  const { proxy, system } = state;
  const address = `127.0.0.1:${proxy.port}`;
  const [tone, label, title] = !proxy.running
    ? ["off", "Proxy stopped", proxy.error || `Traffy couldn't listen on ${address}.`]
    : !system.proxySupported
      ? ["on", null, `Apps set to use ${address} as their proxy show up here.`]
      : system.captureOn
        ? ["on", "Capturing", `This computer's traffic goes through Traffy at ${address}.`]
        : ["paused", "Paused", `Only apps set to use ${address} as their proxy show up. Start capture to route all traffic.`];
  return (
    <span className={cx("proxy-status", tone)} title={title} role="status">
      <span className="proxy-status-dot" />
      {label && <span className="proxy-status-label">{label}</span>}
      {proxy.running && <span className="proxy-status-addr">Listening on {address}</span>}
    </span>
  );
}

/** Quick on/off for the Block and Allow lists, with a way into each. */
function ListsBar({ state, onNavigate }: { state: EngineState; onNavigate: (p: Page) => void }) {
  const rules = state.rules;
  const item = (tab: "blockList" | "allowList", name: string, icon: string, on: boolean, count: number, key: "blockListEnabled" | "allowListEnabled") => (
    <div className={cx("lists-item", on && "on")}>
      <button className="lists-open" title={`Edit the ${name.toLowerCase()}`} onClick={() => onNavigate({ kind: "tools", tab })}>
        <Icon name={icon} size={13} />
        <span>{name}</span>
        <span className="lists-count">{count === 1 ? "1 rule" : `${count} rules`}</span>
      </button>
      <Switch checked={on} title={`${on ? "Turn off" : "Turn on"} the ${name.toLowerCase()}`} onChange={(v) => engine.send("setRules", { ...rules, [key]: v })} />
    </div>
  );
  return (
    <footer className="lists-bar">
      {item("blockList", "Block list", "block", rules.blockListEnabled, rules.blockList.length, "blockListEnabled")}
      {item("allowList", "Allow list", "allow", rules.allowListEnabled, rules.allowList.length, "allowListEnabled")}
    </footer>
  );
}

function NetworkMenu({ state }: { state: EngineState }) {
  const current = state.networkCondition;
  const items: MenuItem[] = [
    { label: "No throttling", checked: !current, onSelect: () => engine.send("setNetworkCondition", null) },
    "separator",
    ...NETWORK_PRESETS.map((p) => ({
      label: `${p.name}  ·  ${conditionSummary(p)}`,
      checked: sameCondition(current, p),
      onSelect: () => engine.send("setNetworkCondition", p),
    })),
    "separator",
    {
      label: `Custom  ·  ${conditionSummary(state.settings.customCondition)}`,
      checked: !!current && sameCondition(current, state.settings.customCondition),
      onSelect: () => engine.send("setNetworkCondition", state.settings.customCondition),
    },
  ];
  return (
    <Menu
      items={items}
      icon="network"
      size="sm"
      title="Simulate a slow network"
      className={cx("toolbar-menu", current && "throttling")}
      label={current ? current.name : "Network"}
      align="left"
    />
  );
}

function Banners({ state }: { state: EngineState }) {
  const { proxy, system, settings } = state;
  if (!proxy.running) {
    return (
      <div className="banner banner-error">
        <Icon name="warning" />
        <span className="banner-text">
          <strong>Proxy isn't running.</strong> {proxy.error}
        </span>
        <Button size="sm" onClick={() => void engine.call("restartProxy")}>
          Retry
        </Button>
      </div>
    );
  }
  if (settings.decryptEnabled && system.certStatus !== "trusted") {
    const untrusted = system.certStatus === "untrusted";
    return (
      <div className="banner banner-warn">
        <Icon name="shield" />
        <span className="banner-text">
          <strong>{untrusted ? "Certificate isn't trusted." : "HTTPS is encrypted."}</strong> Trust the Traffy certificate to see HTTPS headers
          and bodies. You can remove it any time in Settings.
        </span>
        <Button
          size="sm"
          variant="primary"
          disabled={system.busy === "trust"}
          onClick={async () => {
            const r = await bridge.installCert();
            notify(r.message ?? (r.ok ? "Certificate trusted." : "Couldn't trust the certificate."), r.ok ? "info" : "error");
          }}
        >
          {untrusted ? "Trust certificate" : "Install certificate"}
        </Button>
      </div>
    );
  }
  return null;
}

function FilterBar({ view, update, focusSearch }: { view: TrafficView; update: ViewUpdate; focusSearch: number }) {
  const chip = chipOf(view.rules);
  const search = useRef<HTMLInputElement>(null);
  const [visibleChips, setVisibleChips] = useState(CHIPS.length);
  const bar = useRef<HTMLDivElement>(null);
  const count = activeFilterCount(view.rules);

  useEffect(() => {
    if (focusSearch) search.current?.select();
  }, [focusSearch]);

  // Chips that don't fit move into a "More" menu.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth;
      setVisibleChips(w > 760 ? CHIPS.length : w > 640 ? 8 : w > 520 ? 6 : 4);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = CHIPS.slice(0, visibleChips);
  const hidden = CHIPS.slice(visibleChips);
  return (
    <div className="filter-bar" ref={bar}>
      <div className="chips">
        {shown.map((c) => (
          <button key={c} className={cx("chip", chip === c && "active")} onClick={() => update({ rules: withChip(view.rules, c) })}>
            {c}
          </button>
        ))}
        {hidden.length > 0 && (
          <Menu
            size="sm"
            icon=""
            className={cx("chip-more", hidden.includes(chip) && "active")}
            label={hidden.includes(chip) ? chip : "More"}
            title="More filters"
            align="left"
            items={hidden.map((c) => ({ label: c, checked: chip === c, onSelect: () => update({ rules: withChip(view.rules, c) }) }))}
          />
        )}
      </div>
      <div className="search">
        <Icon name="search" size={13} />
        <input
          ref={search}
          value={view.search}
          placeholder="Search"
          spellCheck={false}
          title="Search URL, method, status and app. Esc clears."
          onChange={(e) => update({ search: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              update({ search: "" });
              e.currentTarget.blur();
            }
          }}
        />
        {view.search && (
          <button className="search-clear" title="Clear search" onClick={() => update({ search: "" })}>
            <Icon name="close" size={11} />
          </button>
        )}
      </div>
      <Button
        size="sm"
        variant="ghost"
        icon="filter"
        className={cx("filter-toggle", (view.showFilters || count > 0) && "is-open")}
        title={`Filter by field, header, body, status… (${isMac ? "⇧⌘F" : "Ctrl+Shift+F"})`}
        onClick={() => update({ showFilters: !view.showFilters })}
      >
        Filters{count > 0 && <span className="filter-count">{count}</span>}
      </Button>
    </div>
  );
}

export function TrafficPage({
  state,
  view,
  update,
  onNavigate,
  focusSearch,
  inspectorCmd,
}: {
  state: EngineState;
  view: TrafficView;
  update: ViewUpdate;
  onNavigate: (p: Page) => void;
  focusSearch: number;
  inspectorCmd: { cmd: Layout; n: number } | null;
}) {
  const win = useTrafficWindow();
  const [layout, setLayout] = usePref<Layout>("inspectorLayout", "right");
  const [hidden, setHidden] = usePref("inspectorHidden", false);
  const [size, setSize] = usePref<{ right: number; bottom: number }>("inspectorSize", { right: 480, bottom: 340 });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [multi, setMulti] = useState<Set<number>>(new Set());

  const select = useCallback((id: number | null) => setSelectedId(id), []);
  // The engine follows the selection from here, not from each caller: an effect re-sends it after
  // anything that cleared it (React's development double-mount runs the unmount cleanup below).
  useEffect(() => {
    engine.send("select", selectedId);
  }, [selectedId]);
  useEffect(() => engine.on("reconnect", () => engine.send("select", selectedId)), [selectedId]);
  useEffect(
    () =>
      onReveal((id) => {
        select(id);
        setHidden(false);
      }),
    [select, setHidden]
  );
  useEffect(() => () => engine.send("select", null), []);

  // Clicking the active layout button hides the inspector; the other one moves it.
  const place = useCallback(
    (l: Layout) => {
      if (l === layout && !hidden) setHidden(true);
      else {
        setLayout(l);
        setHidden(false);
      }
    },
    [hidden, layout, setHidden, setLayout]
  );
  // Reopens where it was last placed (layout is remembered while hidden).
  const openInspector = useCallback(() => {
    if (hidden) setHidden(false);
  }, [hidden, setHidden]);
  useEffect(() => {
    if (inspectorCmd) place(inspectorCmd.cmd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorCmd?.n]);

  const menuFor = useCallback(
    (rows: FlowRow[]) =>
      flowMenu(state, rows, onNavigate, (host) => update({ scope: { kind: "host", host } })),
    [state, onNavigate, update]
  );

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const start = layout === "right" ? e.clientX : e.clientY;
    const initial = size[layout];
    const move = (ev: MouseEvent) => {
      const delta = start - (layout === "right" ? ev.clientX : ev.clientY);
      const max = layout === "right" ? window.innerWidth - 560 : window.innerHeight - 220;
      setSize((s) => ({ ...s, [layout]: Math.max(layout === "right" ? 340 : 160, Math.min(max, initial + delta)) }));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove(layout === "right" ? "col-resizing" : "row-resizing");
    };
    document.body.classList.add(layout === "right" ? "col-resizing" : "row-resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const total = win?.total ?? 0;
  const empty =
    total === 0 ? (
      <div className="empty">
        <Icon name={state.system.captureOn ? "network" : "pause"} size={22} />
        <div className="empty-title">{state.system.captureOn ? "Listening for traffic" : "Capture is off"}</div>
        <div className="empty-text">
          {state.system.captureOn
            ? "Requests from apps on this computer will appear here."
            : state.system.proxySupported
              ? "Start capture to route this computer's HTTP and HTTPS traffic through Traffy."
              : `Set your HTTP and HTTPS proxy to 127.0.0.1:${state.proxy.port} and requests will appear here.`}
        </div>
        {!state.system.captureOn && state.system.proxySupported && (
          <Button variant="primary" size="sm" disabled={!state.proxy.running || !!state.system.busy} onClick={() => void bridge.setCapture(true)}>
            Start capture
          </Button>
        )}
      </div>
    ) : (
      <div className="empty">
        <Icon name="search" size={22} />
        <div className="empty-title">No matching requests</div>
        <div className="empty-text">Nothing in {total.toLocaleString("en-US")} requests matches the current filters.</div>
      </div>
    );

  const scopeLabel =
    view.scope.kind === "all"
      ? null
      : view.scope.kind === "host"
        ? view.scope.host
        : view.scope.kind === "appHost"
          ? view.scope.host
          : null;

  return (
    <div className="traffic-page">
      <header className="toolbar drag">
        <CaptureButton state={state} />
        <NetworkMenu state={state} />
        {scopeLabel && (
          <span className="scope-pill">
            {scopeLabel}
            <button title="Show all traffic" onClick={() => update({ scope: { kind: "all" } })}>
              <Icon name="close" size={10} />
            </button>
          </span>
        )}
        <div className="toolbar-spacer" />
        <ProxyStatus state={state} />
        <div className="toolbar-sep" />
        <span className="toolbar-count">
          {win ? (win.matched === win.total ? `${win.total.toLocaleString("en-US")} requests` : `${win.matched.toLocaleString("en-US")} of ${win.total.toLocaleString("en-US")}`) : ""}
        </span>
        <Button size="sm" variant="ghost" icon="trash" title={`Clear (${mod}K)`} onClick={() => engine.send("clear")} />
        <div className="toolbar-sep" />
        <Button
          size="sm"
          variant="ghost"
          icon="panelRight"
          className={cx(layout === "right" && !hidden && "is-open")}
          title={`Inspector on the right (${isMac ? "⌥⌘]" : "Ctrl+Alt+]"})`}
          onClick={() => place("right")}
        />
        <Button
          size="sm"
          variant="ghost"
          icon="panelBottom"
          className={cx(layout === "bottom" && !hidden && "is-open")}
          title={`Inspector at the bottom (${isMac ? "⌥⌘[" : "Ctrl+Alt+["})`}
          onClick={() => place("bottom")}
        />
      </header>
      <Banners state={state} />
      <FilterBar view={view} update={update} focusSearch={focusSearch} />
      {view.showFilters && <RichFilterBar view={view} update={update} state={state} matched={win?.matched ?? 0} total={total} />}
      <div className={cx("split", `split-${layout}`, hidden && "split-hidden")}>
        <div className="split-main">
          <TrafficTable
            sort={view.sort}
            onSort={(sort) => update({ sort })}
            selectedId={selectedId}
            onSelect={select}
            onOpen={openInspector}
            multi={multi}
            onMulti={setMulti}
            menuFor={menuFor}
            empty={empty}
          />
        </div>
        {!hidden && (
          <>
            <div className="split-handle" onMouseDown={startDrag} />
            <div className="split-side" style={layout === "right" ? { width: size.right } : { height: size.bottom }}>
              <Inspector state={state} selectedId={selectedId} onNavigate={onNavigate} onSelect={select} />
            </div>
          </>
        )}
      </div>
      <ListsBar state={state} onNavigate={onNavigate} />
    </div>
  );
}
