import { useMemo } from "react";
import type { EngineState, FlowDetail, FlowTag, HeaderField } from "@shared/types";
import { bytes, clock, duration } from "@shared/format";
import { bridge, useDetail } from "../lib/engine";
import type { Page } from "../lib/nav";
import { methodColor, statusColor, statusLabel, TAG_ICON, tagColor } from "../lib/flowfmt";
import { cx, usePref, utf8 } from "../lib/util";
import { addBreakpoint, addMapLocal, addRewrite, copyCurl, decryptHost, replay, TAG_SHORT, TAG_TAB, urlOf } from "./actions";
import { BodyView, KeyValues } from "./BodyView";
import { AppIcon } from "./Sidebar";
import { Button, Empty, Icon, Menu, notify, Segmented } from "./ui";

type Side = "request" | "response";
type Tab = "headers" | "query" | "body" | "raw";

function queryItems(path: string): { name: string; value: string }[] {
  const q = path.indexOf("?");
  if (q < 0) return [];
  return path
    .slice(q + 1)
    .split("&")
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf("=");
      const dec = (s: string) => {
        try {
          return decodeURIComponent(s.replace(/\+/g, " "));
        } catch {
          return s;
        }
      };
      return i < 0 ? { name: dec(p), value: "" } : { name: dec(p.slice(0, i)), value: dec(p.slice(i + 1)) };
    });
}

/** The URL with the host emphasized and the query's parameter names in the accent colour. */
function UrlLine({ d }: { d: FlowDetail }) {
  const url = urlOf(d);
  const m = url.match(/^(\w+:\/\/)([^/?#]+)([^?#]*)(\?.*)?$/);
  if (!m) return <div className="insp-url">{url}</div>;
  const [, scheme, authority, path, query] = m;
  return (
    <div className="insp-url">
      <span className="u-faint">{scheme}</span>
      <span className="u-host">{authority}</span>
      <span>{path}</span>
      {query && (
        <span className="u-faint">
          {query.split(/([?&][^=&]*)/).map((part, i) =>
            /^[?&]/.test(part) ? (
              <span key={i}>
                {part[0]}
                <span className="u-param">{part.slice(1)}</span>
              </span>
            ) : (
              <span key={i}>{part}</span>
            )
          )}
        </span>
      )}
    </div>
  );
}

function rawText(d: FlowDetail, side: Side): string {
  const lines: string[] = [];
  const hs = (h: HeaderField[]) => h.map((x) => `${x.name}: ${x.value}`);
  if (side === "request") {
    lines.push(`${d.method} ${d.path || "/"} HTTP/1.1`, ...hs(d.requestHeaders));
  } else {
    if (d.status === undefined) return "No response yet.";
    lines.push(`HTTP/1.1 ${d.status} ${d.statusText ?? ""}`.trimEnd(), ...hs(d.responseHeaders));
  }
  const body = side === "request" ? d.requestBody : d.responseBody;
  const text = utf8(body.bytes);
  lines.push("", text ?? `<${bytes(body.decodedSize, "0 B")} of binary data>`);
  return lines.join("\n");
}

function ConnectionInfo({ d, state }: { d: FlowDetail; state: EngineState }) {
  const host = d.host.toLowerCase();
  const skipped =
    state.settings.pinnedHosts.some((p) => p.toLowerCase() === host) ||
    state.settings.bypassHosts.some((p) => {
      const q = p.toLowerCase();
      return q === host || (q.startsWith("*.") && (host === q.slice(2) || host.endsWith(q.slice(1))));
    });
  return (
    <div className="conn-info">
      <div className="conn-head">
        <span className={cx("conn-icon", d.isWebSocket && "ws")}>
          <Icon name={d.isWebSocket ? "bolt" : "lock"} size={18} />
        </span>
        <div>
          <div className="conn-title">{d.isWebSocket ? "WebSocket Connection" : "Encrypted Connection"}</div>
          <div className="muted">
            {d.isWebSocket
              ? "The upgrade request was captured. Frames are relayed but not decoded."
              : "Traffy relayed this connection without decrypting it."}
          </div>
        </div>
      </div>
      {d.note && <div className="note-box">{d.note}</div>}
      <div className="facts-grid">
        <span>Host</span>
        <span className="mono">{urlOf({ ...d, isTunnel: true }).replace(/^\w+:\/\//, "")}</span>
        <span>Sent</span>
        <span className="mono">{bytes(d.bytesSent, "0 B")}</span>
        <span>Received</span>
        <span className="mono">{bytes(d.bytesReceived, "0 B")}</span>
        <span>Duration</span>
        <span className="mono">{d.endedAt === undefined ? "Open" : duration(d.duration)}</span>
      </div>
      {d.isTunnel && (
        <div className="conn-actions">
          {state.system.certStatus !== "trusted" ? (
            <Button
              variant="primary"
              size="sm"
              onClick={async () => {
                const r = await bridge.installCert();
                notify(r.message ?? "", r.ok ? "info" : "error");
              }}
            >
              Install certificate…
            </Button>
          ) : skipped ? (
            <>
              <Button variant="primary" size="sm" onClick={() => decryptHost(state, d.host)}>
                Decrypt {d.host}
              </Button>
              <span className="hint">Takes effect on the next connection.</span>
            </>
          ) : null}
        </div>
      )}
      {d.isWebSocket && d.requestHeaders.length > 0 && (
        <>
          <div className="section-title">Upgrade request headers</div>
          <KeyValues rows={d.requestHeaders} empty="" />
        </>
      )}
    </div>
  );
}

export function Inspector({
  state,
  selectedId,
  onNavigate,
  onSelect,
}: {
  state: EngineState;
  selectedId: number | null;
  onNavigate: (p: Page) => void;
  onSelect: (id: number) => void;
}) {
  const detail = useDetail();
  const d = detail && detail.id === selectedId ? detail : null;
  const [side, setSide] = usePref<Side>("inspectorSide", "response");
  const [tab, setTab] = usePref<Tab>("inspectorTab", "body");
  const query = useMemo(() => (d ? queryItems(d.path) : []), [d]);

  if (selectedId === null) return <Empty icon="list" title="No request selected">Select a request to see its headers and body.</Empty>;
  if (!d) return <div className="insp-loading" />;

  const effectiveTab: Tab = side === "response" && tab === "query" ? "body" : tab;
  const headers = side === "request" ? d.requestHeaders : d.responseHeaders;
  const body = side === "request" ? d.requestBody : d.responseBody;

  const showRule = (t: FlowTag) => {
    const id = d.ruleIds[t];
    if (!id || !d.ruleNames[t]) return notify(`The ${TAG_SHORT[t]} rule used for this request no longer exists.`, "warning");
    onNavigate({ kind: "tools", tab: TAG_TAB[t]!, focus: id });
  };

  return (
    <div className="inspector">
      <div className="insp-head">
        <div className="insp-badges">
          <span className="method-badge" style={{ color: methodColor(d.method), background: `color-mix(in srgb, ${methodColor(d.method)} 13%, transparent)` }}>
            {d.method}
          </span>
          <span className="status-badge" style={{ "--tone": statusColor(d) } as React.CSSProperties}>
            <span className="status-dot-sm" />
            {statusLabel(d)}
          </span>
          <div className="toolbar-spacer" />
          <Menu
            size="sm"
            items={[
              { label: "Copy URL", icon: "copy", onSelect: () => bridge.copy(urlOf(d)) },
              { label: "Copy as cURL", onSelect: () => void copyCurl(d.id) },
              ...(!d.isTunnel ? [{ label: "Replay", icon: "replay", onSelect: () => void replay(d.id) }] : []),
              "separator" as const,
              ...(!d.isTunnel
                ? [
                    { label: "Map Local…", icon: "override", onSelect: () => void addMapLocal(state, d).then((id) => onNavigate({ kind: "tools", tab: "mapLocal", focus: id })) },
                    { label: "Add breakpoint…", icon: "breakpoint", onSelect: () => onNavigate({ kind: "tools", tab: "breakpoints", focus: addBreakpoint(state, d) }) },
                    { label: "Add rewrite…", icon: "rewrite", onSelect: () => onNavigate({ kind: "tools", tab: "rewrite", focus: addRewrite(state, d) }) },
                  ]
                : []),
            ]}
          />
        </div>
        <UrlLine d={d} />
        <div className="insp-chips">
          <span className="chip-info">
            <AppIcon path={d.app?.id} size={13} />
            {d.app?.name ?? "Unknown app"}
          </span>
          <span className="chip-info" title={new Date(d.startedAt).toString()}>
            <Icon name="dot" size={8} />
            {clock(d.startedAt)}
          </span>
          {d.duration !== undefined && <span className="chip-info">{duration(d.duration)}</span>}
          {d.size > 0 && (
            <span className="chip-info">
              <Icon name="download" size={11} />
              {bytes(d.size)}
            </span>
          )}
          {[...d.tags].sort().map((t) =>
            TAG_TAB[t] ? (
              <button
                key={t}
                className="chip-tag"
                style={{ "--tone": tagColor(t) } as React.CSSProperties}
                title={`Open the ${TAG_SHORT[t]} rule${d.ruleNames[t] ? `: ${d.ruleNames[t]}` : ""}`}
                onClick={() => showRule(t)}
              >
                <Icon name={TAG_ICON[t]} size={11} />
                {t}
              </button>
            ) : t === "Replayed" && d.replayOf !== undefined ? (
              <button key={t} className="chip-tag" style={{ "--tone": tagColor(t) } as React.CSSProperties} title={`Replay of #${d.replayOf}`} onClick={() => onSelect(d.replayOf!)}>
                <Icon name={TAG_ICON[t]} size={11} />
                Replay of #{d.replayOf}
              </button>
            ) : (
              <span key={t} className="chip-tag static" style={{ "--tone": tagColor(t) } as React.CSSProperties}>
                <Icon name={TAG_ICON[t]} size={11} />
                {t}
              </span>
            )
          )}
        </div>
        {d.state === "failed" && !d.isTunnel && d.error && (
          <div className="insp-error">
            <Icon name="warning" size={13} />
            {d.error}
          </div>
        )}
      </div>
      {d.isTunnel || d.isWebSocket ? (
        <ConnectionInfo d={d} state={state} />
      ) : (
        <>
          <div className="insp-tabs">
            <Segmented
              size="sm"
              value={side}
              onChange={setSide}
              options={[
                { value: "request", label: "Request" },
                { value: "response", label: "Response" },
              ]}
            />
            <div className="insp-subtabs">
              {(["headers", "query", "body", "raw"] as Tab[])
                .filter((t) => t !== "query" || side === "request")
                .map((t) => (
                  <button key={t} className={cx("subtab", effectiveTab === t && "active")} onClick={() => setTab(t)}>
                    {t === "headers" ? "Headers" : t === "query" ? "Query" : t === "body" ? "Body" : "Raw"}
                    {t === "headers" && <span className="subtab-count">{headers.length}</span>}
                    {t === "query" && query.length > 0 && <span className="subtab-count">{query.length}</span>}
                  </button>
                ))}
            </div>
          </div>
          <div className="insp-pane">
            {effectiveTab === "headers" && (
              <KeyValues rows={headers} empty={side === "response" && d.status === undefined ? "No response yet" : "No headers"} />
            )}
            {effectiveTab === "query" && <KeyValues rows={query} empty="No query parameters" />}
            {effectiveTab === "body" &&
              (side === "response" && d.status === undefined && d.state !== "failed" ? (
                <div className="pane-empty">{d.state === "paused" ? "Paused at a breakpoint" : "Waiting for the response…"}</div>
              ) : (
                <BodyView key={`${d.id}-${side}`} body={body} flowId={d.id} which={side} headers={headers} url={urlOf(d)} />
              ))}
            {effectiveTab === "raw" && <pre className="code raw">{rawText(d, side)}</pre>}
          </div>
        </>
      )}
    </div>
  );
}
