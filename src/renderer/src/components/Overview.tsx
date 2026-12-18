// Overview: a few headline numbers, two time charts and breakdowns.
// Chart colours follow the dataviz method: download/upload use validated categorical
// slots (blue #338ced, orange #e76624 pass CVD and contrast on the #111 surface);
// request results use the status tokens and always come with a label.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { EngineState, FilterRule, OverviewStats, TrafficScope } from "@shared/types";
import { bytes, clock, count, duration, percent, span } from "@shared/format";
import { newFilterRule } from "@shared/filter";
import { engine } from "../lib/engine";
import { cx, usePref } from "../lib/util";
import { AppIcon } from "./Sidebar";
import { Button, Empty, Icon, useContextMenu, useDismiss, type MenuItem } from "./ui";

const DOWN = "#338ced";
const UP = "#e76624";
// HTTPS chart: the same validated blue/orange pair (blue/purple fails the colour-blind check);
// plain HTTP is a neutral, always labelled.
const SEALED = {
  decrypted: { color: DOWN, label: "Decrypted HTTPS" },
  encrypted: { color: UP, label: "Not decrypted" },
  plain: { color: "var(--faint)", label: "Plain HTTP" },
} as const;

// ---------- the charts you can add or remove ----------

type ChartId = "requests" | "bandwidth" | "status" | "apps" | "domains" | "types" | "timings" | "errors" | "largest" | "slowest" | "https";
const CHARTS: Record<ChartId, { title: string; about: string; icon: string; wide?: boolean }> = {
  requests: { title: "Requests", about: "Requests over time: success, errors and in progress.", icon: "swap", wide: true },
  bandwidth: { title: "Bandwidth", about: "Download and upload speed over time.", icon: "transfer", wide: true },
  status: { title: "Status codes", about: "How responses ended: 2xx, 3xx, 4xx, 5xx or failed.", icon: "list" },
  apps: { title: "Top apps", about: "The apps that move the most data.", icon: "grid" },
  domains: { title: "Top domains", about: "The domains your apps call most often.", icon: "globe" },
  types: { title: "Content types", about: "What the data is made of: JSON, images, scripts, media…", icon: "layers" },
  timings: { title: "Response times", about: "How many requests finish under 100 ms, under 1 s, or take longer.", icon: "timer" },
  errors: { title: "Errors by domain", about: "The domains with the most failed requests, and their error rate.", icon: "warning" },
  largest: { title: "Largest responses", about: "The biggest downloads, to find heavy payloads.", icon: "download" },
  slowest: { title: "Slowest requests", about: "The requests that took longest to finish, to find what holds things up.", icon: "hourglass" },
  https: { title: "HTTPS decryption", about: "How much HTTPS Traffy can read, and the domains it can't yet.", icon: "lock" },
};
const ALL = Object.keys(CHARTS) as ChartId[];
const DEFAULT_CHARTS: ChartId[] = ["requests", "bandwidth", "status", "apps", "domains", "types"];
const RESULT = {
  ok: { color: "var(--green)", label: "Success" },
  bad: { color: "var(--red)", label: "Errors" },
  pending: { color: "var(--amber)", label: "In progress" },
} as const;
const CLASS_COLOR: Record<string, string> = {
  "1xx": "var(--muted)",
  "2xx": "var(--green)",
  "3xx": "var(--accent)",
  "4xx": "var(--amber)",
  "5xx": "var(--red)",
  tunnel: "var(--purple)",
  failed: "#f18a59",
  pending: "var(--teal)",
};

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Round axis maximum and 3–4 clean ticks. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
const compact = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}K` : count(n));

const PAD = { left: 44, right: 10, top: 8, bottom: 22 };
const HEIGHT = 190;

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: { color: string; label: string; value: string }[];
}

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div className="viz-tip" style={{ left: tip.x, top: tip.y }}>
      <div className="viz-tip-title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div key={r.label} className="viz-tip-row">
          <span className="viz-key" style={{ background: r.color }} />
          <span>{r.label}</span>
          <span className="viz-tip-value">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

function timeTicks(s: OverviewStats, plotW: number): { i: number; label: string }[] {
  const n = s.buckets.length;
  const want = Math.max(2, Math.min(5, Math.floor(plotW / 110)));
  const every = Math.max(1, Math.ceil(n / want));
  const out: { i: number; label: string }[] = [];
  for (let i = 0; i < n; i += every) out.push({ i, label: clock(s.origin + i * s.bucketMs, false) });
  return out;
}

function RequestsChart({ s }: { s: OverviewStats }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = s.buckets.length;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const max = Math.max(1, ...s.buckets.map((b) => b.ok + b.bad + b.pending));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const slot = n ? plotW / n : 0;
  const barW = Math.max(1, Math.min(24, slot * 0.72));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const GAP = 2;

  const tip: Tip | null =
    hover !== null && s.buckets[hover]
      ? {
          x: PAD.left + (hover + 0.5) * slot,
          y: y(s.buckets[hover].ok + s.buckets[hover].bad + s.buckets[hover].pending),
          title: `${clock(s.origin + hover * s.bucketMs, false)} – ${clock(s.origin + (hover + 1) * s.bucketMs, false)}`,
          rows: (["ok", "bad", "pending"] as const)
            .filter((k) => s.buckets[hover][k] > 0 || k === "ok")
            .map((k) => ({ color: RESULT[k].color, label: RESULT[k].label, value: count(s.buckets[hover][k]) })),
        }
      : null;

  return (
    <div className="viz" ref={ref} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={`Requests over time, ${count(s.total)} in total`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="viz-grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="viz-tick" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
                {compact(t)}
              </text>
            </g>
          ))}
          {s.buckets.map((b, i) => {
            const x = PAD.left + i * slot + (slot - barW) / 2;
            let base = PAD.top + plotH;
            const parts = (["ok", "bad", "pending"] as const).filter((k) => b[k] > 0);
            return (
              <g key={i} className={cx(hover !== null && hover !== i && "viz-dim")}>
                {parts.map((k, j) => {
                  const h = (b[k] / top) * plotH;
                  const isTop = j === parts.length - 1;
                  const gap = j > 0 ? GAP : 0;
                  const y0 = base - h;
                  const rectH = Math.max(0, h - gap);
                  base = y0;
                  const r = isTop ? Math.min(4, barW / 2, rectH) : 0;
                  // Rounded data-end, square at the baseline.
                  const d = `M${x},${y0 + rectH} V${y0 + r} Q${x},${y0} ${x + r},${y0} H${x + barW - r} Q${x + barW},${y0} ${x + barW},${y0 + r} V${y0 + rectH} Z`;
                  return <path key={k} d={d} fill={RESULT[k].color} />;
                })}
              </g>
            );
          })}
          {timeTicks(s, plotW).map((t) => (
            <text key={t.i} className="viz-tick" x={PAD.left + (t.i + 0.5) * slot} y={HEIGHT - 6} textAnchor="middle">
              {t.label}
            </text>
          ))}
          {/* Hit targets: the whole column slot, taller than the bar. */}
          {s.buckets.map((_, i) => (
            <rect key={i} x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

function smoothPath(points: [number, number][]): string {
  if (!points.length) return "";
  if (points.length === 1) return `M${points[0][0]},${points[0][1]}`;
  // Monotone cubic (Fritsch–Carlson) so the curve never overshoots below zero.
  const n = points.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1][0] - points[i][0]);
    m.push((points[i + 1][1] - points[i][1]) / (dx[i] || 1));
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
  t.push(m[n - 2]);
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const h = dx[i] / 3;
    d += ` C${x0 + h},${y0 + t[i] * h} ${x1 - h},${y1 - t[i + 1] * h} ${x1},${y1}`;
  }
  return d;
}

function BandwidthChart({ s }: { s: OverviewStats }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = s.buckets.length;
  const sec = s.bucketMs / 1000;
  const plotW = Math.max(0, width - PAD.left - PAD.right - 12);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const ticks = niceTicks(Math.max(1, s.peakRate));
  const top = ticks[ticks.length - 1];
  const left = PAD.left + 12;
  const x = (i: number) => left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const series = [
    { key: "down" as const, color: DOWN, label: "Download" },
    { key: "up" as const, color: UP, label: "Upload" },
  ];
  const tip: Tip | null =
    hover !== null && s.buckets[hover]
      ? {
          x: x(hover),
          y: y(Math.max(s.buckets[hover].down, s.buckets[hover].up) / sec),
          title: clock(s.origin + hover * s.bucketMs, false),
          rows: series.map((se) => ({ color: se.color, label: se.label, value: `${bytes(s.buckets[hover][se.key] / sec, "0 B")}/s` })),
        }
      : null;

  return (
    <div
      className="viz"
      ref={ref}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - r.left - left;
        if (px < -12 || px > plotW + 12 || n === 0) return setHover(null);
        setHover(Math.max(0, Math.min(n - 1, Math.round(n <= 1 ? 0 : (px / plotW) * (n - 1)))));
      }}
    >
      {width > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={`Bandwidth over time, peak ${bytes(s.peakRate)} per second`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="viz-grid" x1={left - 12} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="viz-tick" x={left - 20} y={y(t)} dy="0.32em" textAnchor="end">
                {t === 0 ? "0" : `${bytes(t)}/s`}
              </text>
            </g>
          ))}
          {series.map((se) => {
            const pts = s.buckets.map((b, i) => [x(i), y(b[se.key] / sec)] as [number, number]);
            const line = smoothPath(pts);
            const area = pts.length ? `${line} L${pts[pts.length - 1][0]},${y(0)} L${pts[0][0]},${y(0)} Z` : "";
            return (
              <g key={se.key}>
                <path d={area} fill={se.color} opacity={0.1} />
                <path d={line} fill="none" stroke={se.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            );
          })}
          {hover !== null && (
            <>
              <line className="viz-crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} />
              {series.map((se) => (
                <circle key={se.key} cx={x(hover)} cy={y(s.buckets[hover][se.key] / sec)} r={4} fill={se.color} stroke="var(--surface)" strokeWidth={2} />
              ))}
            </>
          )}
          {timeTicks(s, plotW).map((t) => (
            <text key={t.i} className="viz-tick" x={x(t.i)} y={HEIGHT - 6} textAnchor="middle">
              {t.label}
            </text>
          ))}
        </svg>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

function Panel({
  title,
  subtitle,
  legend,
  table,
  children,
  className,
  onRemove,
  onReset,
}: {
  title: string;
  subtitle?: string;
  legend?: { color: string; label: string; value: string }[];
  table?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  onRemove?: () => void;
  onReset?: () => void;
}) {
  const [asTable, setAsTable] = useState(false);
  const openMenu = useContextMenu();
  const onContextMenu = (e: React.MouseEvent) => {
    if (!onRemove) return;
    const items: MenuItem[] = [];
    if (table) items.push({ label: asTable ? "Show chart" : "Show as table", icon: asTable ? "chart" : "list", onSelect: () => setAsTable(!asTable) }, "separator");
    items.push({ label: "Remove from Overview", icon: "minus", onSelect: onRemove });
    if (onReset) items.push({ label: "Reset to default charts", icon: "refresh", onSelect: onReset });
    openMenu(e, items);
  };
  return (
    <section className={cx("panel", className)} onContextMenu={onContextMenu}>
      <div className="panel-head">
        <div>
          <div className="panel-title">{title}</div>
          {subtitle && <div className="panel-sub">{subtitle}</div>}
        </div>
        {table && (
          <Button size="sm" variant="ghost" icon={asTable ? "chart" : "list"} title={asTable ? "Show chart" : "Show as table"} onClick={() => setAsTable(!asTable)} />
        )}
      </div>
      {legend && (
        <div className="viz-legend">
          {legend.map((l) => (
            <span key={l.label} className="viz-legend-item">
              <span className="viz-key" style={{ background: l.color }} />
              {l.label}
              <strong>{l.value}</strong>
            </span>
          ))}
        </div>
      )}
      {asTable && table ? <div className="viz-table-wrap">{table}</div> : children}
    </section>
  );
}

function BucketTable({ s }: { s: OverviewStats }) {
  const sec = s.bucketMs / 1000;
  return (
    <table className="viz-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Success</th>
          <th>Errors</th>
          <th>In Progress</th>
          <th>Download</th>
          <th>Upload</th>
        </tr>
      </thead>
      <tbody>
        {s.buckets.map((b, i) => (
          <tr key={i}>
            <td>{clock(s.origin + i * s.bucketMs, false)}</td>
            <td>{count(b.ok)}</td>
            <td>{count(b.bad)}</td>
            <td>{count(b.pending)}</td>
            <td>{bytes(b.down / sec, "0 B")}/s</td>
            <td>{bytes(b.up / sec, "0 B")}/s</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Stat({ label, value, detail, icon }: { label: string; value: string; detail?: string; icon: string }) {
  return (
    <div className="stat">
      <div className="stat-label">
        <Icon name={icon} size={13} />
        {label}
      </div>
      <div className="stat-value">{value}</div>
      {detail && <div className="stat-detail">{detail}</div>}
    </div>
  );
}

function UsageRow({
  icon,
  title,
  value,
  detail,
  fraction,
  errors,
  onClick,
  tooltip,
  tone,
}: {
  icon?: React.ReactNode;
  title: string;
  value: string;
  detail: string;
  fraction: number;
  errors: number;
  onClick: () => void;
  tooltip: string;
  tone?: "bad" | "sealed";
}) {
  return (
    <button className={cx("usage-row", tone)} onClick={onClick} title={tooltip}>
      {icon && <span className="usage-icon">{icon}</span>}
      <span className="usage-main">
        <span className="usage-line">
          <span className="usage-title">{title}</span>
          {errors > 0 && (
            <span className="usage-errors">
              <Icon name="warning" size={10} />
              {count(errors)}
            </span>
          )}
          <span className="usage-value">{value}</span>
        </span>
        <span className="usage-bar">
          <span style={{ width: `${Math.max(1.5, fraction * 100)}%` }} />
        </span>
        <span className="usage-detail">{detail}</span>
      </span>
    </button>
  );
}

/** Horizontal bars for a short list of labelled amounts. One series, so no legend: the title names it. */
function HBars({ rows }: { rows: { label: string; value: number; text: string; title: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.label} className="hbar-row" title={r.title}>
          <span className="hbar-label">{r.label}</span>
          <span className="hbar-track">
            {r.value > 0 && <span className="hbar" style={{ width: `${(r.value / max) * 100}%` }} />}
            <span className="hbar-value">{r.text}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function SimpleTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <table className="viz-table">
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Small part of a whole: a segmented bar plus a labelled row per part. */
function Parts({ parts, total }: { parts: { id: string; color: string; label: string; count: number }[]; total: number }) {
  const shown = parts.filter((p) => p.count > 0);
  return (
    <>
      <div className="seg-bar" role="img" aria-label={shown.map((p) => `${p.label} ${p.count}`).join(", ")}>
        {shown.map((p) => (
          <span key={p.id} style={{ flexGrow: p.count, background: p.color }} title={`${p.label}: ${count(p.count)} (${percent(p.count, total)})`} />
        ))}
      </div>
      <div className="class-list">
        {shown.map((p) => (
          <div key={p.id} className="class-row">
            <span className="viz-key round" style={{ background: p.color }} />
            <span className="class-label">{p.label}</span>
            <span className="class-count">{count(p.count)}</span>
            <span className="class-pct">{percent(p.count, total)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

const pathName = (path: string) => (path.length > 1 ? path : "/");

/** The dashed card at the end of the grid, and the list of charts it can add. */
function AddChart({ available, onAdd, onReset }: { available: ChartId[]; onAdd: (id: ChartId) => void; onReset?: () => void }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const root = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root, pop);
  useLayoutEffect(() => {
    if (!open || !root.current || !pop.current) return setPos(null);
    const r = root.current.getBoundingClientRect();
    const w = pop.current.offsetWidth;
    const h = pop.current.offsetHeight;
    const below = r.top + 24 + h <= window.innerHeight - 8;
    setPos({
      left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)),
      top: below ? Math.max(8, r.top + 24) : Math.max(8, r.bottom - 24 - h),
    });
  }, [open, available.length]);

  return (
    <>
      <button ref={root} className={cx("add-chart", open && "is-open")} onClick={() => setOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={open}>
        <Icon name="plus" size={16} />
        Add chart
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className="add-chart-pop"
            role="dialog"
            aria-label="Add a chart"
            style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
          >
            <div className="add-chart-head">Add a chart</div>
            <div className="add-chart-list">
              {available.map((id) => (
                <button key={id} className="add-chart-item" onClick={() => onAdd(id)} title={`Add ${CHARTS[id].title} to the Overview`}>
                  <span className="add-chart-icon">
                    <Icon name={CHARTS[id].icon} size={15} />
                  </span>
                  <span className="add-chart-text">
                    <span className="add-chart-title">{CHARTS[id].title}</span>
                    <span className="add-chart-about">{CHARTS[id].about}</span>
                  </span>
                  <span className="add-chart-plus">
                    <Icon name="plus" size={14} />
                  </span>
                </button>
              ))}
            </div>
            <div className="add-chart-foot">
              <span>Right-click a chart to remove it.</span>
              {onReset && (
                <button
                  className="add-chart-reset"
                  onClick={() => {
                    onReset();
                    close();
                  }}
                >
                  Reset to defaults
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export function Overview({
  state,
  onScope,
  onFilter,
  onOpen,
}: {
  state: EngineState;
  onScope: (scope: TrafficScope) => void;
  onFilter: (rules: FilterRule[]) => void;
  onOpen: (id: number) => void;
}) {
  const [s, setS] = useState<OverviewStats | null>(null);
  const [saved, setSaved] = usePref<string[]>("overviewCharts", DEFAULT_CHARTS);
  const shown = ALL.filter((id) => saved.includes(id)).sort((a, b) => saved.indexOf(a) - saved.indexOf(b));
  useEffect(() => {
    let alive = true;
    const load = () =>
      void engine
        .call("overview")
        .then((o) => alive && setS(o))
        .catch(() => {});
    load();
    const t = setInterval(load, 1000);
    const off = engine.on("reconnect", load);
    return () => {
      alive = false;
      clearInterval(t);
      off();
    };
  }, []);

  if (!s) return <div className="page overview" />;
  const header = (
    <header className="page-head drag">
      <div>
        <h1>Overview</h1>
        <div className="muted">
          {s.first !== undefined && s.last !== undefined
            ? `${clock(s.first, false)} – ${clock(s.last, false)} · ${span(Math.max(1, (s.last - s.first) / 1000))}`
            : "Nothing captured yet"}
        </div>
      </div>
    </header>
  );
  if (s.total === 0) {
    return (
      <div className="page overview">
        {header}
        <Empty icon="chart" title="No traffic yet">
          {state.system.captureOn ? "Requests will be summarized here as they arrive." : "Start capture to see a summary of your traffic."}
        </Empty>
      </div>
    );
  }

  const totalBytes = s.bytesUp + s.bytesDown;
  const errorFilter = () => {
    const r = newFilterRule();
    onFilter([{ ...r, field: "Status Code", op: "≥", value: "400" }]);
  };

  const remove = (id: ChartId) => () => setSaved(shown.filter((x) => x !== id));
  const isDefault = shown.length === DEFAULT_CHARTS.length && shown.every((id, i) => id === DEFAULT_CHARTS[i]);
  const reset = isDefault ? undefined : () => setSaved(DEFAULT_CHARTS);
  const available = ALL.filter((id) => !shown.includes(id));
  const finished = Math.max(1, s.total - s.pending);
  const httpsTotal = s.https.decrypted + s.https.encrypted + s.https.plain;

  const chart = (id: ChartId) => {
    const common = { key: id, title: CHARTS[id].title, onRemove: remove(id), onReset: reset };
    switch (id) {
      case "requests":
        return (
          <Panel
            {...common}
            subtitle={`Started every ${span(s.bucketMs / 1000)}`}
            legend={[
              { color: RESULT.ok.color, label: "Success", value: count(s.successes) },
              { color: RESULT.bad.color, label: "Errors", value: count(s.errors) },
              { color: RESULT.pending.color, label: "In progress", value: count(s.pending) },
            ]}
            table={<BucketTable s={s} />}
          >
            <RequestsChart s={s} />
          </Panel>
        );
      case "bandwidth":
        return (
          <Panel
            {...common}
            subtitle={`Peak ${bytes(s.peakRate, "0 B")}/s · per ${span(s.bucketMs / 1000)}`}
            legend={[
              { color: DOWN, label: "Download", value: bytes(s.bytesDown, "0 B") },
              { color: UP, label: "Upload", value: bytes(s.bytesUp, "0 B") },
            ]}
            table={<BucketTable s={s} />}
          >
            <BandwidthChart s={s} />
          </Panel>
        );
      case "status":
        return (
          <Panel {...common} subtitle={`${count(s.total)} requests`}>
            <Parts parts={s.statusClasses.map((c) => ({ ...c, color: CLASS_COLOR[c.id] }))} total={s.total} />
          </Panel>
        );
      case "apps":
        return (
          <Panel {...common} subtitle="By data transferred">
            <div className="usage-list">
              {s.apps.slice(0, 6).map((a) => (
                <UsageRow
                  key={a.id}
                  icon={<AppIcon path={a.app?.id} size={18} />}
                  title={a.name}
                  value={bytes(a.bytes, "0 B")}
                  detail={`${count(a.requests)} req · ${percent(a.bytes, Math.max(1, totalBytes))}`}
                  fraction={a.bytes / Math.max(1, s.apps[0]?.bytes ?? 1)}
                  errors={a.errors}
                  onClick={() => onScope({ kind: "app", id: a.id })}
                  tooltip={`Show ${a.name}'s requests`}
                />
              ))}
            </div>
          </Panel>
        );
      case "domains":
        return (
          <Panel {...common} subtitle="By number of requests">
            <div className="usage-list">
              {s.domains.slice(0, 6).map((d) => (
                <UsageRow
                  key={d.id}
                  icon={<Icon name="globe" size={15} />}
                  title={d.id}
                  value={`${count(d.requests)} req`}
                  detail={bytes(d.bytes, "0 B")}
                  fraction={d.requests / Math.max(1, s.domains[0]?.requests ?? 1)}
                  errors={d.errors}
                  onClick={() => onScope({ kind: "host", host: d.id })}
                  tooltip={`Show requests to ${d.id}`}
                />
              ))}
            </div>
          </Panel>
        );
      case "types": {
        const top = s.types.slice(0, 6);
        const rest = s.types.slice(6);
        const rows = rest.length
          ? [...top, { label: "Other", count: rest.reduce((n, t) => n + t.count, 0), bytes: rest.reduce((n, t) => n + t.bytes, 0) }]
          : top;
        const typed = s.types.reduce((n, t) => n + t.count, 0);
        return (
          <Panel
            {...common}
            subtitle="Finished responses by type"
            table={<SimpleTable head={["Type", "Responses", "Data"]} rows={s.types.map((t) => [t.label, count(t.count), bytes(t.bytes, "0 B")])} />}
          >
            {rows.length ? (
              <HBars rows={rows.map((t) => ({ label: t.label, value: t.count, text: count(t.count), title: `${t.label}: ${count(t.count)} responses (${percent(t.count, typed)}), ${bytes(t.bytes, "0 B")}` }))} />
            ) : (
              <div className="panel-empty">No finished responses yet.</div>
            )}
          </Panel>
        );
      }
      case "timings": {
        const timed = s.timings.reduce((n, t) => n + t.count, 0);
        return (
          <Panel
            {...common}
            subtitle={s.p50Duration !== undefined ? `Median ${duration(s.p50Duration)} · p95 ${duration(s.p95Duration ?? 0)}` : "Finished requests"}
            table={<SimpleTable head={["Duration", "Requests", "Share"]} rows={s.timings.map((t) => [t.label, count(t.count), percent(t.count, Math.max(1, timed))])} />}
          >
            {timed ? (
              <HBars rows={s.timings.map((t) => ({ label: t.label, value: t.count, text: count(t.count), title: `${t.label}: ${count(t.count)} requests (${percent(t.count, timed)})` }))} />
            ) : (
              <div className="panel-empty">No finished requests yet.</div>
            )}
          </Panel>
        );
      }
      case "errors":
        return (
          <Panel {...common} subtitle={`${count(s.errors)} failed · ${percent(s.errors, finished)} of finished`}>
            {s.errorDomains.length ? (
              <div className="usage-list">
                {s.errorDomains.slice(0, 6).map((d) => (
                  <UsageRow
                    key={d.id}
                    tone="bad"
                    icon={<Icon name="globe" size={15} />}
                    title={d.id}
                    value={`${count(d.errors)} failed`}
                    detail={`${percent(d.errors, d.requests)} of ${count(d.requests)} requests`}
                    fraction={d.errors / Math.max(1, s.errorDomains[0].errors)}
                    errors={0}
                    onClick={() => onScope({ kind: "host", host: d.id })}
                    tooltip={`Show requests to ${d.id}`}
                  />
                ))}
              </div>
            ) : (
              <div className="panel-empty">
                <Icon name="check" size={14} />
                No failed requests.
              </div>
            )}
          </Panel>
        );
      case "largest":
        return (
          <Panel {...common} subtitle="Response body size">
            {s.largest.length ? (
              <div className="usage-list">
                {s.largest.slice(0, 6).map((f) => (
                  <UsageRow
                    key={f.id}
                    title={pathName(f.path)}
                    value={bytes(f.size, "0 B")}
                    detail={`${f.host} · ${f.category}`}
                    fraction={f.size / Math.max(1, s.largest[0].size)}
                    errors={0}
                    onClick={() => onOpen(f.id)}
                    tooltip={`Open ${f.method} ${f.host}${f.path}`}
                  />
                ))}
              </div>
            ) : (
              <div className="panel-empty">No responses with a body yet.</div>
            )}
          </Panel>
        );
      case "slowest":
        return (
          <Panel {...common} subtitle="Time to finish">
            {s.slowest.length ? (
              <div className="usage-list">
                {s.slowest.slice(0, 6).map((f) => (
                  <UsageRow
                    key={f.id}
                    title={pathName(f.path)}
                    value={duration(f.duration)}
                    detail={`${f.host} · ${f.status !== undefined ? f.status : "Failed"}`}
                    fraction={f.duration / Math.max(1, s.slowest[0].duration)}
                    errors={0}
                    onClick={() => onOpen(f.id)}
                    tooltip={`Open ${f.method} ${f.host}${f.path}`}
                  />
                ))}
              </div>
            ) : (
              <div className="panel-empty">No finished requests yet.</div>
            )}
          </Panel>
        );
      case "https":
        return (
          <Panel {...common} subtitle={`${count(httpsTotal)} requests`}>
            <Parts parts={(["decrypted", "encrypted", "plain"] as const).map((k) => ({ id: k, ...SEALED[k], count: s.https[k] }))} total={httpsTotal} />
            {s.https.hosts.length > 0 && (
              <div className="usage-list">
                <div className="usage-heading">Not decrypted</div>
                {s.https.hosts.slice(0, 4).map((h) => (
                  <UsageRow
                    key={h.id}
                    tone="sealed"
                    icon={<Icon name="lock" size={14} />}
                    title={h.id}
                    value={`${count(h.count)}`}
                    detail="Open a request to see why"
                    fraction={h.count / Math.max(1, s.https.hosts[0].count)}
                    errors={0}
                    onClick={() => onScope({ kind: "host", host: h.id })}
                    tooltip={`Show requests to ${h.id}`}
                  />
                ))}
              </div>
            )}
          </Panel>
        );
    }
  };
  const wide = shown.filter((id) => CHARTS[id].wide);
  const small = shown.filter((id) => !CHARTS[id].wide);

  return (
    <div className="page overview">
      {header}
      <div className="overview-body">
        <div className="stats">
          <Stat icon="swap" label="Requests" value={count(s.total)} detail={s.pending ? `${count(s.pending)} in progress` : `${percent(s.successes, s.total)} succeeded`} />
          <Stat icon="transfer" label="Data transferred" value={bytes(totalBytes, "0 B")} detail={`↓ ${bytes(s.bytesDown, "0 B")}  ↑ ${bytes(s.bytesUp, "0 B")}`} />
          <button className="stat-button" onClick={errorFilter} title="Show failed requests">
            <Stat icon="warning" label="Errors" value={count(s.errors)} detail={`${percent(s.errors, Math.max(1, s.total - s.pending))} of finished`} />
          </button>
          <Stat icon="timer" label="Average duration" value={s.avgDuration !== undefined ? duration(s.avgDuration) : "—"} detail={s.p95Duration !== undefined ? `p95 ${duration(s.p95Duration)}` : undefined} />
          <Stat icon="grid" label="Apps" value={count(s.apps.length)} detail={`${count(s.domainCount)} ${s.domainCount === 1 ? "domain" : "domains"}`} />
        </div>

        {wide.length > 0 && <div className="overview-grid two">{wide.map(chart)}</div>}
        <div className="overview-grid three">
          {small.map(chart)}
          {available.length > 0 && <AddChart available={available} onAdd={(id) => setSaved([...shown, id])} onReset={reset} />}
        </div>
      </div>
    </div>
  );
}
