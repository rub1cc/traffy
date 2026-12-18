import { describe, expect, it } from "vitest";
import { emptyRuleSet, mergeRuleSets, newBreakpoint, newMapLocal } from "../src/shared/rules";

const ml = (id: string, name = id) => newMapLocal({ id, name });

describe("mergeRuleSets", () => {
  it("keeps rules an agent added while the editor had unsaved changes", () => {
    const base = { ...emptyRuleSet(), mapLocal: [ml("a")] };
    const local = { ...base, mapLocal: [ml("a", "edited")] };
    const remote = { ...base, mapLocalEnabled: false, breakpoints: [newBreakpoint({ id: "bp" })] };
    const out = mergeRuleSets(base, local, remote);
    expect(out.mapLocal.map((r) => r.name)).toEqual(["edited"]);
    expect(out.breakpoints.map((r) => r.id)).toEqual(["bp"]);
    expect(out.mapLocalEnabled).toBe(false);
  });

  it("applies local adds, deletes and toggles; local wins on the same rule", () => {
    const base = { ...emptyRuleSet(), mapLocal: [ml("a"), ml("b"), ml("c")] };
    const local = { ...base, rewriteEnabled: false, mapLocal: [ml("a", "mine"), ml("n"), ml("c")] };
    const remote = { ...base, mapLocal: [ml("a", "theirs"), ml("b"), ml("c"), ml("r")] };
    const out = mergeRuleSets(base, local, remote);
    expect(out.mapLocal.map((r) => r.name)).toEqual(["mine", "n", "c", "r"]);
    expect(out.rewriteEnabled).toBe(false);
  });

  it("keeps a local reorder and drops what the agent deleted unless edited here", () => {
    const base = { ...emptyRuleSet(), mapLocal: [ml("a"), ml("b"), ml("c")] };
    const local = { ...base, mapLocal: [ml("c"), ml("b", "kept"), ml("a")] };
    const remote = { ...base, mapLocal: [ml("b"), ml("d")] };
    const out = mergeRuleSets(base, local, remote);
    expect(out.mapLocal.map((r) => r.name)).toEqual(["kept", "d"]);
  });
});
