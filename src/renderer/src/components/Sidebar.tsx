import { memo, useState } from "react";
import type { AppGroup, EngineState, TrafficScope } from "@shared/types";
import { conditionSummary } from "@shared/rules";
import logoUrl from "../logo.png";
import type { TrafficView, ViewUpdate } from "../App";
import { bridge, useAppIcon, useGroups } from "../lib/engine";
import type { Page } from "../lib/nav";
import { cx, usePref } from "../lib/util";
import { decryptHost, dontDecryptHost } from "./actions";
import { Icon, useContextMenu } from "./ui";

const sameScope = (a: TrafficScope, b: TrafficScope) => JSON.stringify(a) === JSON.stringify(b);

export function AppIcon({ path, size = 16 }: { path?: string; size?: number }) {
  const url = useAppIcon(path);
  return url ? (
    <img className="app-icon" src={url} width={size} height={size} alt="" draggable={false} />
  ) : (
    <span className="app-icon app-icon-blank" style={{ width: size, height: size }}>
      <Icon name="app" size={size} />
    </span>
  );
}

const Count = ({ n }: { n: number }) => <span className="side-count">{n.toLocaleString("en-US")}</span>;

const AppRow = memo(function AppRow({
  group,
  scope,
  open,
  onToggle,
  onScope,
  state,
}: {
  group: AppGroup;
  scope: TrafficScope;
  open: boolean;
  onToggle: () => void;
  onScope: (s: TrafficScope) => void;
  state: EngineState;
}) {
  const menu = useContextMenu();
  const active = scope.kind === "app" && scope.id === group.id;
  return (
    <div className="side-group">
      <div className={cx("side-row", active && "active")} onClick={() => onScope({ kind: "app", id: group.id })}>
        <button
          className="side-toggle"
          aria-label={open ? "Collapse" : "Expand"}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <Icon name="chevron" size={11} className={cx("chevron", open && "open")} />
        </button>
        <AppIcon path={group.app?.id} />
        <span className="side-name" title={group.app?.id ?? "Apps Traffy couldn't identify"}>
          {group.name}
        </span>
        <Count n={group.count} />
      </div>
      {open &&
        group.hosts.map((h) => (
          <div
            key={h.host}
            className={cx("side-row side-sub", scope.kind === "appHost" && scope.id === group.id && scope.host === h.host && "active")}
            onClick={() => onScope({ kind: "appHost", id: group.id, host: h.host })}
            onContextMenu={(e) => menu(e, hostMenu(h.host, state))}
          >
            <span className="side-name mono-host">{h.host}</span>
            <Count n={h.count} />
          </div>
        ))}
    </div>
  );
});

function hostMenu(host: string, state: EngineState) {
  const bypassed = state.settings.bypassHosts.some((p) => p.toLowerCase() === host.toLowerCase());
  const pinned = state.settings.pinnedHosts.some((p) => p.toLowerCase() === host.toLowerCase());
  return [
    { label: "Copy Host", icon: "copy", onSelect: () => bridge.copy(host) },
    "separator" as const,
    bypassed || pinned
      ? { label: "Decrypt This Host", icon: "unlock", onSelect: () => decryptHost(state, host) }
      : { label: "Don't Decrypt This Host", icon: "lock", onSelect: () => dontDecryptHost(state, host) },
  ];
}

export function Sidebar({
  state,
  page,
  scope,
  onPage,
  onScope,
}: {
  state: EngineState;
  page: Page;
  scope: TrafficScope;
  onPage: (p: Page) => void;
  onScope: (s: TrafficScope) => void;
  view: TrafficView;
  update: ViewUpdate;
}) {
  const groups = useGroups();
  const menu = useContextMenu();
  const [openApps, setOpenApps] = usePref<string[]>("openApps", []);
  const [showDomains, setShowDomains] = usePref("showDomains", true);
  const [showApps, setShowApps] = usePref("showApps", true);
  const [limit, setLimit] = useState(300);
  const total = groups?.apps.reduce((n, g) => n + g.count, 0) ?? 0;
  const onTraffic = page.kind === "traffic";
  const { system, agent, networkCondition } = state;

  const certLine =
    system.certStatus === "trusted"
      ? { text: "HTTPS decryption on", tone: "ok" }
      : { text: system.certStatus === "untrusted" ? "Certificate not trusted" : "Certificate not installed", tone: "warn" };

  return (
    <aside className="sidebar">
      <div className="sidebar-head drag">
        <div className="brand">
          <img src={logoUrl} className="brand-mark" alt="" draggable={false} />
          Traffy
        </div>
      </div>

      <nav className="side-nav">
        <button className={cx("nav-item", page.kind === "overview" && "active")} onClick={() => onPage({ kind: "overview" })}>
          <Icon name="chart" />
          <span className="side-name">Overview</span>
        </button>
        <button
          className={cx("nav-item", onTraffic && scope.kind === "all" && "active")}
          onClick={() => onScope({ kind: "all" })}
        >
          <Icon name="list" />
          <span className="side-name">All Traffic</span>
          <Count n={total} />
        </button>
      </nav>

      <div className="side-scroll">
        <button className="sidebar-section-label" onClick={() => setShowApps(!showApps)}>
          <span>Apps</span>
          <Icon name="chevron" size={11} className={cx("chevron", showApps && "open")} />
        </button>
        {showApps && (
          <div className="side-list">
            {!groups?.apps.length && <p className="sidebar-empty">No traffic yet</p>}
            {groups?.apps.map((g) => (
              <AppRow
                key={g.id}
                group={g}
                scope={onTraffic ? scope : { kind: "all" }}
                open={openApps.includes(g.id)}
                onToggle={() => setOpenApps((o) => (o.includes(g.id) ? o.filter((x) => x !== g.id) : [...o, g.id]))}
                onScope={onScope}
                state={state}
              />
            ))}
          </div>
        )}

        <button className="sidebar-section-label" onClick={() => setShowDomains(!showDomains)}>
          <span>Domains{groups?.hosts.length ? <span className="side-section-count"> {groups.hosts.length}</span> : null}</span>
          <Icon name="chevron" size={11} className={cx("chevron", showDomains && "open")} />
        </button>
        {showDomains && (
          <div className="side-list">
            {!groups?.hosts.length && <p className="sidebar-empty">No domains yet</p>}
            {groups?.hosts.slice(0, limit).map((h) => (
              <div
                key={h.host}
                className={cx("side-row side-domain", onTraffic && sameScope(scope, { kind: "host", host: h.host }) && "active")}
                onClick={() => onScope({ kind: "host", host: h.host })}
                onContextMenu={(e) => menu(e, hostMenu(h.host, state))}
                title={h.host}
              >
                <Icon name="globe" size={14} />
                <span className="side-name mono-host">{h.host}</span>
                <Count n={h.count} />
              </div>
            ))}
            {(groups?.hosts.length ?? 0) > limit && (
              <button className="side-more" onClick={() => setLimit((l) => l + 500)}>
                Show {Math.min(500, groups!.hosts.length - limit)} more
              </button>
            )}
          </div>
        )}
      </div>

      <div className="sidebar-foot">
        <button className={cx("nav-item", page.kind === "tools" && "active")} onClick={() => onPage({ kind: "tools", tab: "mapLocal" })}>
          <Icon name="wrench" />
          <span className="side-name">Tools</span>
        </button>
        <button
          className={cx("nav-item", page.kind === "settings" && "active")}
          onClick={() => onPage({ kind: "settings", tab: "general" })}
        >
          <Icon name="gear" />
          <span className="side-name">Settings</span>
        </button>
        <div className="side-status">
          <button className={cx("side-status-line", certLine.tone)} onClick={() => onPage({ kind: "settings", tab: "certificate" })}>
            <span className="status-dot" />
            {certLine.text}
          </button>
          {agent.running && (
            <button className="side-status-line" onClick={() => onPage({ kind: "settings", tab: "agents" })}>
              <span className={cx("status-dot", agent.active.length ? "live" : "idle")} />
              {agent.active.length ? `${agent.active.join(", ")} connected` : "Agents can connect"}
            </button>
          )}
          {networkCondition && (
            <button className="side-status-line warn" onClick={() => onPage({ kind: "tools", tab: "network" })}>
              <span className="status-dot" />
              Throttling: {networkCondition.name} · {conditionSummary(networkCondition)}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
