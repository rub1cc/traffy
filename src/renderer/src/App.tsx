import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MenuCommand } from "@shared/api";
import type { FilterRule, SortKey, TrafficScope, ViewQuery } from "@shared/types";
import { newFilterRule } from "@shared/filter";
import { reveal } from "./components/actions";
import { BreakpointModal } from "./components/BreakpointModal";
import { Onboarding } from "./components/Onboarding";
import { Overview } from "./components/Overview";
import { SettingsPage } from "./components/SettingsPage";
import { Sidebar } from "./components/Sidebar";
import { ToolsPage } from "./components/ToolsPage";
import { TrafficPage } from "./components/TrafficPage";
import { ContextMenuProvider, notify, Toasts } from "./components/ui";
import { bridge, engine, useEngineState } from "./lib/engine";
import type { Page } from "./lib/nav";
import { usePref } from "./lib/util";

export interface TrafficView {
  scope: TrafficScope;
  search: string;
  rules: FilterRule[];
  matchAny: boolean;
  sort: { key: SortKey; desc: boolean };
  showFilters: boolean;
}

export type ViewUpdate = (patch: Partial<TrafficView>) => void;

export function App() {
  const state = useEngineState();
  const [page, setPage] = useState<Page>({ kind: "traffic" });
  const [sort, setSort] = usePref<TrafficView["sort"]>("sort", { key: "id", desc: true });
  const [view, setView] = useState<Omit<TrafficView, "sort">>({
    scope: { kind: "all" },
    search: "",
    rules: [newFilterRule()],
    matchAny: false,
    showFilters: false,
  });
  const fullView = useMemo<TrafficView>(() => ({ ...view, sort }), [view, sort]);
  const update = useCallback<ViewUpdate>(
    (patch) => {
      if (patch.sort) setSort(patch.sort);
      const { sort: _s, ...rest } = patch;
      if (Object.keys(rest).length) setView((v) => ({ ...v, ...rest }));
    },
    [setSort]
  );

  // The engine filters and sorts; it only needs to hear when the query changes.
  const query = useMemo<ViewQuery>(
    () => ({ scope: view.scope, search: view.search, rules: view.rules, matchAny: view.matchAny, sort }),
    [view.scope, view.search, view.rules, view.matchAny, sort]
  );
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    const t = setTimeout(() => engine.send("setQuery", query), query.search ? 60 : 0);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => engine.on("reconnect", () => engine.send("setQuery", queryRef.current)), []);

  useEffect(
    () =>
      engine.on("pinned", (host) =>
        notify(`${host} rejected Traffy's certificate (likely SSL pinning). It's now passed through without decryption.`, "warning")
      ),
    []
  );

  const stateRef = useRef(state);
  stateRef.current = state;
  const [focusSearch, setFocusSearch] = useState(0);
  const [inspectorCmd, setInspectorCmd] = useState<{ cmd: "right" | "bottom"; n: number } | null>(null);

  useEffect(
    () =>
      bridge.onMenu((cmd: MenuCommand) => {
        const s = stateRef.current;
        switch (cmd) {
          case "toggle-capture":
            if (s) void bridge.setCapture(!s.system.captureOn).then((r) => !r.ok && r.message && notify(r.message, "error"));
            break;
          case "clear":
            engine.send("clear");
            break;
          case "filters":
            setPage({ kind: "traffic" });
            setView((v) => ({ ...v, showFilters: !v.showFilters }));
            break;
          case "find":
            setPage({ kind: "traffic" });
            setFocusSearch((n) => n + 1);
            break;
          case "overview":
            setPage({ kind: "overview" });
            break;
          case "traffic":
            setPage({ kind: "traffic" });
            setView((v) => ({ ...v, scope: { kind: "all" } }));
            break;
          case "inspector-right":
          case "inspector-bottom":
            setPage({ kind: "traffic" });
            setInspectorCmd((c) => ({ cmd: cmd === "inspector-right" ? "right" : "bottom", n: (c?.n ?? 0) + 1 }));
            break;
          case "tools":
            setPage({ kind: "tools", tab: "mapLocal" });
            break;
          case "breakpoints":
            setPage({ kind: "tools", tab: "breakpoints" });
            break;
          case "settings":
            setPage({ kind: "settings", tab: "general" });
            break;
          case "export-har":
            void engine
              .call("idsBetween", 0, Number.MAX_SAFE_INTEGER)
              .then((ids) => engine.call("har", ids))
              .then((har) => bridge.saveFile("traffy.har", har));
            break;
        }
      }),
    []
  );

  if (!state) return <div className="loading">Starting Traffy…</div>;

  return (
    <ContextMenuProvider>
      <div className="app">
        <Sidebar
          state={state}
          page={page}
          scope={view.scope}
          onPage={setPage}
          onScope={(scope) => {
            setPage({ kind: "traffic" });
            update({ scope });
          }}
          view={fullView}
          update={update}
        />
        <main className="main">
          {page.kind === "traffic" && (
            <TrafficPage state={state} view={fullView} update={update} onNavigate={setPage} focusSearch={focusSearch} inspectorCmd={inspectorCmd} />
          )}
          {page.kind === "overview" && (
            <Overview
              state={state}
              onScope={(scope) => {
                setPage({ kind: "traffic" });
                update({ scope });
              }}
              onFilter={(rules) => {
                setPage({ kind: "traffic" });
                update({ scope: { kind: "all" }, rules, showFilters: true });
              }}
              onOpen={(id) => {
                // Show everything so the request is in the list, then select it.
                setPage({ kind: "traffic" });
                update({ scope: { kind: "all" }, search: "", rules: [newFilterRule()] });
                reveal(id);
              }}
            />
          )}
          {page.kind === "tools" && <ToolsPage state={state} tab={page.tab} focus={page.focus} onNavigate={setPage} />}
          {page.kind === "settings" && <SettingsPage state={state} tab={page.tab} onNavigate={setPage} />}
        </main>
      </div>
      {state.paused.length > 0 && <BreakpointModal state={state} />}
      {!state.settings.onboarded && state.paused.length === 0 && <Onboarding state={state} />}
      <Toasts />
    </ContextMenuProvider>
  );
}
