// The virtualized request list. The engine sends only the rows around the visible range;
// this component renders ~40 absolutely positioned rows no matter how many requests there are.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FlowRow, SortKey } from "@shared/types";
import { bytes, duration } from "@shared/format";
import { engine, useTrafficWindow } from "../lib/engine";
import { methodColor, statusColor, statusShort, TAG_ICON, TAG_ORDER, tagColor } from "../lib/flowfmt";
import { cmdKey, cx, usePref } from "../lib/util";
import { AppIcon } from "./Sidebar";

import { Icon, useContextMenu, type MenuItem } from "./ui";

const TAG_TITLE: Record<string, string> = {
  "Map Local": "Answered by a Map Local rule",
  Rewritten: "Changed by a Rewrite rule",
  Breakpoint: "Paused at a breakpoint",
  Aborted: "Aborted at a breakpoint",
  Blocked: "Blocked by the Block List",
  Replayed: "Replayed request",
  Throttled: "Throttled",
};

const ROW = 26;
const HEAD = 28;

export type ColumnId = "id" | "status" | "method" | "host" | "path" | "app" | "type" | "size" | "time" | "started";

interface ColumnDef {
  id: ColumnId;
  label: string;
  width: number;
  min: number;
  sort?: SortKey;
  align?: "right";
  /** Flexible columns share leftover space; `width` is then their minimum. */
  flex?: number;
}

const COLUMNS: ColumnDef[] = [
  { id: "id", label: "#", width: 48, min: 36, sort: "id", align: "right" },
  { id: "status", label: "Status", width: 54, min: 44, sort: "status" },
  { id: "method", label: "Method", width: 66, min: 50, sort: "method" },
  { id: "host", label: "Host", width: 120, min: 80, sort: "host", flex: 0.6 },
  { id: "path", label: "Path", width: 140, min: 100, sort: "path", flex: 1 },
  { id: "app", label: "App", width: 104, min: 60, sort: "app" },
  { id: "type", label: "Type", width: 56, min: 44, sort: "type" },
  { id: "size", label: "Size", width: 78, min: 48, sort: "size", align: "right" },
  { id: "time", label: "Time", width: 60, min: 44, sort: "duration", align: "right" },
  { id: "started", label: "Started", width: 92, min: 60, sort: "id" },
];
const BY_ID = Object.fromEntries(COLUMNS.map((c) => [c.id, c])) as Record<ColumnId, ColumnDef>;

interface ColumnPrefs {
  order: ColumnId[];
  widths: Partial<Record<ColumnId, number>>;
  hidden: ColumnId[];
}
const DEFAULT_PREFS: ColumnPrefs = { order: COLUMNS.map((c) => c.id), widths: {}, hidden: ["started"] };

function clock(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function Cell({ col, f }: { col: ColumnId; f: FlowRow }) {
  switch (col) {
    case "id":
      return <>{f.id}</>;
    case "status":
      return (
        <span className="cell-status" style={{ color: statusColor(f) }}>
          {statusShort(f)}
        </span>
      );
    case "method":
      return (
        <span className="cell-method" style={{ color: methodColor(f.method) }}>
          {f.method}
        </span>
      );
    case "host":
      return <>{f.host}</>;
    case "path": {
      const tags = TAG_ORDER.filter((t) => f.tags.includes(t));
      return (
        <>
          {tags.map((t) => (
            <span key={t} className="row-tag" style={{ color: tagColor(t) }} title={TAG_TITLE[t]} aria-label={TAG_TITLE[t]}>
              <Icon name={TAG_ICON[t]} size={11} />
            </span>
          ))}
          <span className="cell-path-text">{f.isTunnel ? (f.isWebSocket ? f.path : "") : f.path}</span>
        </>
      );
    }
    case "app":
      return f.app ? (
        <>
          <AppIcon path={f.app.id} size={14} />
          <span className="cell-ellipsis">{f.app.name}</span>
        </>
      ) : null;
    case "type":
      return <>{f.category === "—" ? "" : f.category}</>;
    case "size":
      return <>{f.size ? bytes(f.size) : ""}</>;
    case "time":
      return <>{f.duration !== undefined ? duration(f.duration) : f.state === "paused" ? "paused" : ""}</>;
    case "started":
      return <>{clock(f.startedAt)}</>;
  }
}

const Row = memo(function Row({
  f,
  index,
  cols,
  selected,
  onMouseDown,
  onContextMenu,
}: {
  f: FlowRow;
  index: number;
  cols: ColumnId[];
  selected: boolean;
  onMouseDown: (e: React.MouseEvent, f: FlowRow, index: number) => void;
  onContextMenu: (e: React.MouseEvent, f: FlowRow, index: number) => void;
}) {
  return (
    <div
      className={cx("trow", selected && "selected", index % 2 === 1 && "odd", f.state === "failed" && "failed", f.isTunnel && "tunnel")}
      style={{ transform: `translateY(${index * ROW}px)` }}
      onMouseDown={(e) => onMouseDown(e, f, index)}
      onContextMenu={(e) => onContextMenu(e, f, index)}
    >
      {cols.map((c) => (
        <div key={c} className={cx("tcell", `col-${c}`, BY_ID[c].align === "right" && "right")}>
          <Cell col={c} f={f} />
        </div>
      ))}
    </div>
  );
});

export interface TableHandle {
  selectRelative(delta: number): void;
}

export function TrafficTable({
  sort,
  onSort,
  selectedId,
  onSelect,
  onOpen,
  multi,
  onMulti,
  menuFor,
  empty,
}: {
  sort: { key: SortKey; desc: boolean };
  onSort: (s: { key: SortKey; desc: boolean }) => void;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** A plain click on a row: shows the inspector if it was hidden. */
  onOpen?: () => void;
  /** Extra selection for multi-row actions (⌘/Shift-click). */
  multi: Set<number>;
  onMulti: (ids: Set<number>) => void;
  menuFor: (rows: FlowRow[]) => MenuItem[];
  empty: React.ReactNode;
}) {
  const win = useTrafficWindow();
  const [prefs, setPrefs] = usePref<ColumnPrefs>("columns", DEFAULT_PREFS);
  const cols = useMemo(
    () => prefs.order.filter((c) => BY_ID[c] && !prefs.hidden.includes(c)).concat(COLUMNS.map((c) => c.id).filter((c) => !prefs.order.includes(c) && !prefs.hidden.includes(c))),
    [prefs]
  );
  const width = (c: ColumnId) => prefs.widths[c] ?? BY_ID[c].width;
  // Path always takes leftover space. Host does too until the user gives it a width.
  const template = cols
    .map((c) => {
      const def = BY_ID[c];
      if (c === "path" || (def.flex && prefs.widths[c] === undefined)) return `minmax(${width(c)}px, ${def.flex}fr)`;
      return `${width(c)}px`;
    })
    .join(" ");
  const minWidth = cols.reduce((n, c) => n + width(c), 0);

  const body = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  const anchor = useRef<number>(-1);
  const contextMenu = useContextMenu();

  // Tell the engine which slice we need: at most once per frame while scrolling, or right away (measure).
  const raf = useRef(0);
  const measure = useCallback(() => {
    cancelAnimationFrame(raf.current);
    const el = body.current;
    if (!el) return;
    const top = el.scrollTop;
    const height = el.clientHeight;
    setViewport({ top, height });
    engine.send("setRange", Math.floor(top / ROW), Math.ceil(height / ROW) + 1);
  }, []);
  const report = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(measure);
  }, [measure]);
  useLayoutEffect(() => {
    report();
    const ro = new ResizeObserver(report);
    if (body.current) ro.observe(body.current);
    return () => ro.disconnect();
  }, [report]);
  useEffect(() => engine.on("reconnect", report), [report]);

  const matched = win?.matched ?? 0;
  const first = Math.max(0, Math.floor(viewport.top / ROW) - 4);
  const last = Math.min(matched, Math.ceil((viewport.top + viewport.height) / ROW) + 4);
  const rows: { f: FlowRow; i: number }[] = [];
  if (win) {
    for (let i = first; i < last; i++) {
      const f = win.rows[i - win.start];
      if (f) rows.push({ f, i });
    }
  }

  const rowAt = useCallback((i: number): FlowRow | undefined => (win ? win.rows[i - win.start] : undefined), [win]);

  /** Bring row i into view under the sticky header. `center` puts an off-screen row in the middle (for jumps from elsewhere). */
  const scrollToIndex = useCallback((i: number, center = false) => {
    const el = body.current;
    if (!el) return;
    const head = (el.querySelector(".thead") as HTMLElement | null)?.offsetHeight ?? 0;
    const visible = el.clientHeight - head;
    const top = i * ROW; // row top, measured from the first row
    const inView = top >= el.scrollTop && top + ROW <= el.scrollTop + visible;
    if (inView) return;
    if (center) el.scrollTop = Math.max(0, top + ROW / 2 - visible / 2);
    else if (top < el.scrollTop) el.scrollTop = top;
    else el.scrollTop = top + ROW - visible;
  }, []);

  // When the selection changes from outside the table (a replay, "Replay of #N"), scroll it into view
  // once the engine reports where it is. Clicks and arrow keys are already in view, so this is a no-op for them.
  const reveal = useRef<number | null>(null);
  useEffect(() => {
    reveal.current = selectedId;
  }, [selectedId]);
  useEffect(() => {
    // Wait for the engine's position of *this* selection, not one left over from the previous one.
    if (reveal.current === null || reveal.current !== selectedId || !win || win.selectedId !== selectedId || win.selectedIndex < 0) return;
    reveal.current = null;
    scrollToIndex(win.selectedIndex, true);
    // Ask for the rows there now rather than on the next frame, which a background window may not get soon.
    measure();
  }, [win, selectedId, scrollToIndex, measure]);

  const onRowMouseDown = useCallback(
    (e: React.MouseEvent, f: FlowRow, index: number) => {
      if (e.button !== 0) return;
      body.current?.focus();
      if (e.shiftKey && anchor.current >= 0) {
        void engine.call("idsBetween", anchor.current, index).then((ids) => onMulti(new Set(ids)));
        onSelect(f.id);
        return;
      }
      if (cmdKey(e)) {
        const next = new Set(multi.size ? multi : selectedId !== null ? [selectedId] : []);
        if (next.has(f.id)) next.delete(f.id);
        else next.add(f.id);
        onMulti(next);
        anchor.current = index;
        onSelect(f.id);
        return;
      }
      anchor.current = index;
      if (multi.size) onMulti(new Set());
      onSelect(f.id);
      onOpen?.();
    },
    [multi, onMulti, onSelect, onOpen, selectedId]
  );

  const onRowContext = useCallback(
    (e: React.MouseEvent, f: FlowRow, index: number) => {
      let targets: FlowRow[];
      if (multi.has(f.id) && multi.size > 1) {
        targets = [...multi].map((id) => win?.rows.find((r) => r.id === id)).filter((r): r is FlowRow => !!r);
        // Rows outside the loaded window still count for removal/copy via ids.
        if (targets.length < multi.size) {
          const known = new Set(targets.map((t) => t.id));
          for (const id of multi) if (!known.has(id)) targets.push({ ...f, id });
        }
      } else {
        targets = [f];
        anchor.current = index;
        if (multi.size) onMulti(new Set());
        onSelect(f.id);
      }
      contextMenu(e, menuFor(targets));
    },
    [contextMenu, menuFor, multi, onMulti, onSelect, win]
  );

  const selectRelative = useCallback(
    async (delta: number) => {
      if (!win || !matched) return;
      const cur = win.selectedIndex;
      const next = cur < 0 ? (delta > 0 ? 0 : matched - 1) : Math.max(0, Math.min(matched - 1, cur + delta));
      const row = rowAt(next);
      const id = row ? row.id : await engine.call("idAt", next);
      if (id === null || id === undefined) return;
      anchor.current = next;
      if (multi.size) onMulti(new Set());
      onSelect(id);
      scrollToIndex(next);
    },
    [matched, multi.size, onMulti, onSelect, rowAt, scrollToIndex, win]
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    const page = Math.max(1, Math.floor((body.current?.clientHeight ?? 400) / ROW) - 1);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        void selectRelative(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        void selectRelative(-1);
        break;
      case "PageDown":
        e.preventDefault();
        void selectRelative(page);
        break;
      case "PageUp":
        e.preventDefault();
        void selectRelative(-page);
        break;
      case "Home":
        e.preventDefault();
        void selectRelative(-matched);
        break;
      case "End":
        e.preventDefault();
        void selectRelative(matched);
        break;
      case "Escape":
        onMulti(new Set());
        onSelect(null);
        break;
      case "Backspace":
      case "Delete": {
        const ids = multi.size ? [...multi] : selectedId !== null ? [selectedId] : [];
        if (ids.length) {
          e.preventDefault();
          engine.send("remove", ids);
          onMulti(new Set());
          void selectRelative(0);
        }
        break;
      }
      case "a":
        if (cmdKey(e)) {
          e.preventDefault();
          void engine.call("idsBetween", 0, matched - 1).then((ids) => onMulti(new Set(ids)));
        }
        break;
    }
  };

  // ---------- header: sort, resize, reorder, show/hide ----------

  const resizing = useRef<{ col: ColumnId; x: number; w: number } | null>(null);
  const startResize = (e: React.MouseEvent, col: ColumnId) => {
    e.preventDefault();
    e.stopPropagation();
    // Start from the rendered width: flexible columns are usually wider than their minimum.
    const rendered = (e.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect().width;
    resizing.current = { col, x: e.clientX, w: col === "path" ? width(col) : (rendered ?? width(col)) };
    const move = (ev: MouseEvent) => {
      const r = resizing.current;
      if (!r) return;
      const w = Math.max(BY_ID[r.col].min, r.w + ev.clientX - r.x);
      setPrefs((p) => ({ ...p, widths: { ...p.widths, [r.col]: w } }));
    };
    const up = () => {
      resizing.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("col-resizing");
    };
    document.body.classList.add("col-resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const [dragCol, setDragCol] = useState<ColumnId | null>(null);
  const [dropCol, setDropCol] = useState<ColumnId | null>(null);
  const drop = (target: ColumnId) => {
    if (!dragCol || dragCol === target) return;
    setPrefs((p) => {
      const order = [...cols, ...p.hidden.filter((h) => !cols.includes(h))].filter((c) => c !== dragCol);
      order.splice(order.indexOf(target), 0, dragCol);
      return { ...p, order };
    });
  };

  const headerMenu = (e: React.MouseEvent) =>
    contextMenu(e, [
      { heading: "Columns" },
      ...COLUMNS.map((c) => ({
        label: c.label === "#" ? "# (Number)" : c.label,
        checked: !prefs.hidden.includes(c.id),
        disabled: c.id === "path",
        onSelect: () =>
          setPrefs((p) => ({ ...p, hidden: p.hidden.includes(c.id) ? p.hidden.filter((h) => h !== c.id) : [...p.hidden, c.id] })),
      })),
      "separator",
      { label: "Reset columns", onSelect: () => setPrefs(DEFAULT_PREFS) },
    ]);

  return (
    <div className="traffic-table" style={{ "--cols": template, "--min-width": `${minWidth}px` } as React.CSSProperties}>
      <div
        className="table-scroll"
        ref={body}
        tabIndex={0}
        onScroll={report}
        onKeyDown={onKeyDown}
        aria-label="Requests"
        role="grid"
        aria-rowcount={matched}
      >
        <div className="thead" onContextMenu={headerMenu}>
          {cols.map((c) => {
            const def = BY_ID[c];
            const sorted = def.sort && sort.key === def.sort && (c !== "started" || sort.key !== "id");
            return (
              <div
                key={c}
                className={cx("th", `col-${c}`, def.align === "right" && "right", dropCol === c && dragCol !== c && "drop-target")}
                draggable
                onDragStart={(e) => {
                  setDragCol(c);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropCol(c);
                }}
                onDragLeave={() => setDropCol((d) => (d === c ? null : d))}
                onDrop={() => {
                  drop(c);
                  setDragCol(null);
                  setDropCol(null);
                }}
                onDragEnd={() => {
                  setDragCol(null);
                  setDropCol(null);
                }}
                onClick={() => def.sort && onSort({ key: def.sort, desc: sorted ? !sort.desc : def.sort === "id" })}
              >
                <span className="th-label">{def.label}</span>
                {sorted && <span className="sort-arrow">{sort.desc ? "↓" : "↑"}</span>}
                <span className="col-resize" onMouseDown={(e) => startResize(e, c)} onClick={(e) => e.stopPropagation()} />
              </div>
            );
          })}
        </div>
        <div className="tbody" style={{ height: matched * ROW }}>
          {rows.map(({ f, i }) => (
            <Row
              key={f.id}
              f={f}
              index={i}
              cols={cols}
              selected={f.id === selectedId || multi.has(f.id)}
              onMouseDown={onRowMouseDown}
              onContextMenu={onRowContext}
            />
          ))}
        </div>
        {win && matched === 0 && <div className="table-empty" style={{ top: HEAD }}>{empty}</div>}
      </div>
    </div>
  );
}
