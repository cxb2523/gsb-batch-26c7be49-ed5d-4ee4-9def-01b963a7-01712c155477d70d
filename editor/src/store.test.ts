import { describe, expect, it } from "vitest";
import type { Neighborhood } from "@/automaton/types";
import { compileGpuAutomaton } from "@/webgpu/compiler";
import { buildAutomaton, EditorStore } from "./store";

const lifeStore = (): { store: EditorStore; empty: number; alive: number } => {
  const store = new EditorStore();
  const empty = store.addElement("empty", "#000000").id;
  const alive = store.addElement("alive", "#ffffff").id;

  store.addRule("element", empty);
  store.setRuleTarget(0, alive);
  store.addCountCondition(0, alive, [3]);

  store.addRule("element", alive);
  store.setRuleTarget(1, alive);
  store.addCountCondition(1, alive, [2, 3]);

  return { store, empty, alive };
};

describe("commit", () => {
  it("drops incomplete rules and conditions instead of failing", () => {
    const { store, alive } = lifeStore();

    // A rule whose target was never picked, and a complete one.
    store.addRule("element", alive);
    store.addRule("element", alive);
    store.setRuleTarget(3, alive);

    const { automaton } = store.commit();

    expect(automaton.rules).toHaveLength(3);
    expect(automaton.rules[2].to).toBe(alive);
  });

  it("produces a snapshot detached from the draft", () => {
    const { store, alive } = lifeStore();
    const committed = store.commit();

    store.removeRule(0);
    store.setElementColor(alive, "#ff0000");

    expect(committed.automaton.rules).toHaveLength(2);
    expect(committed.automaton.elements[1].color).toBe("#ffffff");
  });

  it("rejects a draft with no elements", () => {
    const store = new EditorStore();
    expect(() => store.commit()).toThrow(/elements/);
  });
});

describe("neighborhood switch", () => {
  it("migrates out-of-range counts and directions so the commit stays valid", () => {
    const { store, empty, alive } = lifeStore();

    // Square-only data: a count above 4 and a diagonal `is` condition.
    store.addCountCondition(1, alive, [5, 8]);
    store.addIsCondition(1, { x: 1, y: 1 }, empty);
    store.addRule("element", alive);
    store.setRuleTarget(2, { x: -1, y: -1 });

    const report = store.setNeighborhood("cross")!;

    expect(report.countsConverged).toBe(2);
    expect(report.pointsConverged).toBe(2);
    expect(store.draft.neighborhood).toBe("cross");
    expect(store.draft.rules[1].when[1]).toMatchObject({ count: [4] });
    expect(store.draft.rules[1].when[2]).toMatchObject({
      compare: { x: 1, y: 0 },
    });
    expect(store.draft.rules[2].to).toEqual({ x: -1, y: 0 });

    // The commit validates the same way the runtime does: no wholesale failure.
    const { automaton } = store.commit();
    expect(automaton.neighborhood).toBe("cross");
  });

  it("keeps the canvas and the rule list on the same commit through alternating switches", () => {
    const { store } = lifeStore();

    const neighborhoods: Neighborhood[] = ["cross", "square", "cross", "square"];
    for (const [round, neighborhood] of neighborhoods.entries()) {
      store.setNeighborhood(neighborhood);
      const committed = store.commit();

      // What would be submitted to the canvas is exactly what the rule list shows,
      // stamped with the same revision.
      expect(committed.revision).toBe(round + 1);
      expect(committed.automaton.neighborhood).toBe(neighborhood);
      expect(committed.automaton).toEqual(buildAutomaton(store.draft));
      expect(store.dirty).toBe(false);
    }
  });

  it("does not accumulate condition data across repeated switches, edits and commits", () => {
    const { store, empty, alive } = lifeStore();

    for (let i = 0; i < 200; i++) {
      store.setNeighborhood(i % 2 === 0 ? "cross" : "square");
      store.addRule("element", alive);
      const index = store.draft.rules.length - 1;
      store.setRuleTarget(index, empty);
      store.addCountCondition(index, alive, [1, 2]);
      store.removeRule(index);
      if (i % 10 === 0) {
        store.commit();
      }
    }

    store.addRule("element", alive);
    const last = store.draft.rules.length - 1;
    store.setRuleTarget(last, empty);
    store.addCountCondition(last, alive, [1, 2]);

    const committed = store.commit();

    // The committed automaton reflects only the current draft, not the operation history.
    expect(committed.revision).toBe(21);
    expect(committed.automaton.rules).toHaveLength(3);
    expect(committed.automaton.rules.flatMap((rule) => rule.when)).toHaveLength(3);
    expect(committed.automaton).toEqual(buildAutomaton(store.draft));
  });

  it("commits in time independent of the edit history length", () => {
    const { store, empty, alive } = lifeStore();

    for (let i = 0; i < 2000; i++) {
      store.setNeighborhood(i % 2 === 0 ? "cross" : "square");
      store.addRule("element", alive);
      const index = store.draft.rules.length - 1;
      store.setRuleTarget(index, empty);
      store.addCountCondition(index, alive, [1, 2]);
      store.removeRule(index);
    }

    const started = performance.now();
    store.commit();
    // Generous bound: a history-linear commit would take orders of magnitude longer.
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("element and kind rules", () => {
  it("shares kind rules across elements, with element rules taking priority", () => {
    const store = new EditorStore();
    const a = store.addElement("a", "#111111").id;
    const b = store.addElement("b", "#222222").id;
    const kind = store.addKind("k").id;
    store.setElementExtensions(a, [kind]);
    store.setElementExtensions(b, [kind]);

    // The kind rule comes first in the draft, the element rule second.
    store.addRule("kind", kind);
    store.setRuleTarget(0, a);
    store.addCountCondition(0, a, [1]);

    store.addRule("element", a);
    store.setRuleTarget(1, b);
    store.addCountCondition(1, b, [2]);

    const gpu = compileGpuAutomaton(store.commit().automaton);

    // Element a gets its own rule first, then the shared kind rule; b gets only the kind rule.
    expect([gpu.gpuElements[0].ruleStart, gpu.gpuElements[0].ruleEnd]).toEqual([0, 2]);
    expect([gpu.gpuElements[1].ruleStart, gpu.gpuElements[1].ruleEnd]).toEqual([2, 3]);

    // First match wins, so a's own rule (to b, element index 1) precedes the kind rule (to a).
    expect(gpu.gpuRules[0].toId).toBe(1);
    expect(gpu.gpuRules[1].toId).toBe(0);
    expect(gpu.gpuRules[2].toId).toBe(0);

    // The kind rule's conditions are compiled once and shared by both elements,
    // under the same conditions for every element of the kind.
    expect(gpu.gpuConditions).toHaveLength(2);
    expect(gpu.gpuRules[1].conditionsStart).toBe(gpu.gpuRules[2].conditionsStart);
    expect(gpu.gpuRules[1].conditionsEnd).toBe(gpu.gpuRules[2].conditionsEnd);
  });
});

describe("removal", () => {
  it("removing an element removes its rules, targets and condition references", () => {
    const { store, empty, alive } = lifeStore();
    store.addIsCondition(1, { x: 0, y: -1 }, empty);

    store.removeElement(empty);

    expect(store.draft.elements.map((element) => element.id)).toEqual([alive]);
    // The birth rule (from empty) and the death rule (to empty... none here) are gone,
    // and the `is` condition referencing empty was dropped from the surviving rule.
    expect(store.draft.rules).toHaveLength(1);
    expect(store.draft.rules[0].when).toHaveLength(1);
    expect(() => store.commit()).not.toThrow();
  });

  it("removing a kind removes memberships, kind rules and condition references", () => {
    const store = new EditorStore();
    const a = store.addElement("a", "#111111").id;
    const b = store.addElement("b", "#222222").id;
    const kind = store.addKind("k").id;
    store.setElementExtensions(a, [kind]);
    store.setElementExtensions(b, [kind]);

    store.addRule("kind", kind);
    store.setRuleTarget(0, a);
    store.addCountCondition(0, kind, [1]);

    store.addRule("element", a);
    store.setRuleTarget(1, b);
    store.addCountCondition(1, kind, [2]);

    store.removeKind(kind);

    expect(store.draft.kinds).toHaveLength(0);
    expect(store.draft.elements[0].extensions).toEqual([]);
    expect(store.draft.rules).toHaveLength(1);
    expect(store.draft.rules[0].when).toHaveLength(0);
    expect(() => store.commit()).not.toThrow();
  });
});
