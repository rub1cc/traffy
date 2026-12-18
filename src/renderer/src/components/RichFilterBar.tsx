import { useState } from "react";
import type { EngineState, FilterField, FilterOperator, FilterRule } from "@shared/types";
import { FIELD_GROUPS, filterProblem, newFilterRule, operatorsFor, PLACEHOLDERS } from "@shared/filter";
import { newId } from "@shared/rules";
import type { TrafficView, ViewUpdate } from "../App";
import { engine } from "../lib/engine";
import { cmdKey, cx } from "../lib/util";
import { Button, Menu, Modal, notify } from "./ui";

export function RichFilterBar({
  view,
  update,
  state,
  matched,
  total,
}: {
  view: TrafficView;
  update: ViewUpdate;
  state: EngineState;
  matched: number;
  total: number;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const rules = view.rules;
  const presets = state.settings.filterPresets;
  const set = (next: FilterRule[]) => update({ rules: next.length ? next : [newFilterRule()] });
  const patch = (id: string, p: Partial<FilterRule>) => set(rules.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const add = (after?: string) => {
    const i = after ? rules.findIndex((r) => r.id === after) : rules.length - 1;
    const next = [...rules];
    next.splice(i + 1, 0, newFilterRule());
    set(next);
  };

  const save = (name: string) => {
    const kept = rules.filter((r) => r.value.trim());
    const existing = presets.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const preset = { id: existing?.id ?? newId(), name, matchAny: view.matchAny, rules: kept };
    engine.send("updateSettings", {
      filterPresets: existing ? presets.map((p) => (p.id === existing.id ? preset : p)) : [...presets, preset],
    });
    notify(`Saved filter "${name}".`);
  };

  return (
    <div
      className="rich-filter"
      onKeyDown={(e) => {
        if (e.key === "Enter" && cmdKey(e)) {
          e.preventDefault();
          add();
        } else if (e.key === "Escape") {
          update({ showFilters: false });
        }
      }}
    >
      <div className="rf-rows">
        {rules.map((r) => {
          const problem = filterProblem(r);
          return (
            <div key={r.id} className={cx("rf-row", !r.enabled && "off")}>
              <input
                type="checkbox"
                className="rf-check"
                checked={r.enabled}
                title={r.enabled ? "Turn this condition off" : "Turn this condition on"}
                onChange={(e) => patch(r.id, { enabled: e.target.checked })}
              />
              <select
                className="rf-field"
                value={r.field}
                onChange={(e) => {
                  const field = e.target.value as FilterField;
                  const ops = operatorsFor(field);
                  patch(r.id, { field, op: ops.includes(r.op) ? r.op : ops[0] });
                }}
              >
                {FIELD_GROUPS.map((g, i) => (
                  <optgroup key={i} label={["Anywhere", "URL", "Headers", "Bodies", "Request & Response", "Numbers"][i] ?? ""}>
                    {g.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <select className="rf-op" value={r.op} onChange={(e) => patch(r.id, { op: e.target.value as FilterOperator })}>
                {operatorsFor(r.field).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
              <input
                className={cx("rf-value", problem && "invalid")}
                value={r.value}
                placeholder={PLACEHOLDERS[r.field]}
                spellCheck={false}
                title={problem ?? undefined}
                onChange={(e) => patch(r.id, { value: e.target.value })}
              />
              {problem && <span className="rf-problem">{problem}</span>}
              <Button size="sm" variant="ghost" icon="minus" title="Remove condition" onClick={() => set(rules.filter((x) => x.id !== r.id))} />
              <Button size="sm" variant="ghost" icon="plus" title="Add condition (⌘↩)" onClick={() => add(r.id)} />
            </div>
          );
        })}
      </div>
      <div className="rf-foot">
        <select className="rf-match" value={view.matchAny ? "any" : "all"} onChange={(e) => update({ matchAny: e.target.value === "any" })}>
          <option value="all">Match all conditions</option>
          <option value="any">Match any condition</option>
        </select>
        <span className="rf-count">
          {matched.toLocaleString("en-US")} of {total.toLocaleString("en-US")} requests
        </span>
        <div className="toolbar-spacer" />
        <Menu
          size="sm"
          icon=""
          label="Saved"
          title="Saved filters"
          items={
            presets.length
              ? [
                  ...presets.map((p) => ({
                    label: p.name,
                    onSelect: () =>
                      update({
                        matchAny: p.matchAny,
                        rules: p.rules.length ? p.rules.map((r) => ({ ...r, id: newId() })) : [newFilterRule()],
                        showFilters: true,
                      }),
                  })),
                  "separator" as const,
                  {
                    label: "Delete",
                    submenu: presets.map((p) => ({
                      label: p.name,
                      danger: true,
                      onSelect: () => engine.send("updateSettings", { filterPresets: presets.filter((x) => x.id !== p.id) }),
                    })),
                  },
                ]
              : [{ label: "No saved filters", disabled: true }]
          }
        />
        <Button size="sm" variant="ghost" disabled={!rules.some((r) => r.value.trim())} onClick={() => setSaving("")}>
          Save…
        </Button>
        <Button size="sm" variant="ghost" onClick={() => update({ rules: [newFilterRule()], matchAny: false })}>
          Clear
        </Button>
      </div>
      {saving !== null && (
        <Modal
          title="Save filter"
          className="modal-sm"
          onClose={() => setSaving(null)}
          footer={
            <>
              <span />
              <div className="modal-foot-actions">
                <Button onClick={() => setSaving(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  disabled={!saving.trim()}
                  onClick={() => {
                    save(saving.trim());
                    setSaving(null);
                  }}
                >
                  Save
                </Button>
              </div>
            </>
          }
        >
          <input
            autoFocus
            value={saving}
            placeholder="Name, e.g. API errors"
            onChange={(e) => setSaving(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && saving.trim()) {
                save(saving.trim());
                setSaving(null);
              }
            }}
          />
          <span className="hint">Saving with an existing name replaces that filter.</span>
        </Modal>
      )}
    </div>
  );
}
