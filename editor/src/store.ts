import type {
  Automaton,
  Condition,
  Element,
  Kind,
  Neighborhood,
  Point,
  RefType,
  Rule,
  Strategy,
} from "@wonderyard/vivarium";
import {
  assertAutomaton,
  isCount,
  isNeighbor,
  isOutput,
  isPart,
  isWhole,
} from "@/automaton/validate";
import { acceptMap, maxCount } from "@/common/constants";
import { parseColor } from "@/common/utils";
import { convergePoint, migrateAutomaton, type MigrationReport } from "./migrate";

/** The automaton a commit produced, and the commit's sequence number. */
export type CommittedAutomaton = {
  automaton: Automaton;
  revision: number;
};

const isComplete = (condition: Condition): boolean => {
  switch (condition.type) {
    case "count":
      return condition.check !== undefined;
    case "is":
      return condition.compare !== undefined && condition.with !== undefined;
    case "chance":
    case "pointed":
      return true;
  }
};

/**
 * Builds the automaton a commit submits from the current draft. Every call returns a fresh,
 * fully detached structure: incomplete rules (no target yet) and incomplete conditions are
 * dropped, and nothing references the draft or any earlier commit. The cost of a commit
 * therefore depends only on the current draft's size, never on how many edits, rule
 * additions/removals or neighborhood switches happened before it, and no condition data from
 * a previous neighborhood can linger in the result.
 */
export const buildAutomaton = (draft: Automaton): Automaton => {
  const automaton = structuredClone(draft);

  automaton.rules = automaton.rules
    .filter((rule) => rule.to !== undefined)
    .map((rule) => ({ ...rule, when: rule.when.filter(isComplete) }));

  return automaton;
};

/**
 * The editor's document. Holds the draft automaton being edited and the latest committed
 * automaton, and applies every invariant the canvas relies on:
 *
 * - a neighborhood switch migrates the whole draft at once (see {@link migrateAutomaton}),
 *   replacing it rather than patching, so no square-only counts, directions or outputs survive;
 * - removing an element or kind removes every rule and condition that references it;
 * - {@link commit} snapshots the draft with {@link buildAutomaton}, so what the canvas runs
 *   and what the rule list shows is always the same single commit.
 */
export class EditorStore {
  #draft: Automaton;
  #committed: CommittedAutomaton | undefined;
  #migrationReport: MigrationReport | undefined;
  #nextId = 0;
  #dirty = false;
  #listeners = new Set<() => void>();

  constructor(neighborhood: Neighborhood = "square", wrapping = false) {
    this.#draft = { neighborhood, wrapping, elements: [], kinds: [], rules: [] };
  }

  /** The draft being edited. Treat as read-only; mutate through the store's methods. */
  get draft(): Automaton {
    return this.#draft;
  }

  /** The latest commit, if any. The canvas always runs this automaton. */
  get committed(): CommittedAutomaton | undefined {
    return this.#committed;
  }

  /** The report of the latest neighborhood switch, if any. */
  get migrationReport(): MigrationReport | undefined {
    return this.#migrationReport;
  }

  /** Whether the draft has changes the latest commit doesn't include. */
  get dirty(): boolean {
    return this.#dirty;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #emit(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }

  #touch(): void {
    this.#dirty = true;
    this.#emit();
  }

  #assertUniqueName(name: string): void {
    if (name.trim().length === 0) {
      throw new Error("名称不能为空。");
    }
    if (
      this.#draft.elements.some((element) => element.name === name) ||
      this.#draft.kinds.some((kind) => kind.name === name)
    ) {
      throw new Error(`名称 "${name}" 已被其他元素或类别占用。`);
    }
  }

  #assertElementId(id: number): void {
    if (!this.#draft.elements.some((element) => element.id === id)) {
      throw new Error(`没有 id 为 ${id} 的元素。`);
    }
  }

  #assertKindId(id: number): void {
    if (!this.#draft.kinds.some((kind) => kind.id === id)) {
      throw new Error(`没有 id 为 ${id} 的类别。`);
    }
  }

  #assertRefId(id: number): void {
    if (
      !this.#draft.elements.some((element) => element.id === id) &&
      !this.#draft.kinds.some((kind) => kind.id === id)
    ) {
      throw new Error(`没有 id 为 ${id} 的元素或类别。`);
    }
  }

  #assertCounts(count: number[]): void {
    if (count.length === 0) {
      throw new Error("至少需要一个计数值。");
    }
    const max = maxCount(this.#draft.neighborhood);
    const invalid = count.find((value) => !isCount(value, this.#draft.neighborhood));
    if (invalid !== undefined) {
      throw new Error(`计数 ${invalid} 无效。当前邻域下应为 [0, ${max}] 内的整数。`);
    }
  }

  #assertNeighbor(point: Point): void {
    if (!isNeighbor(point, this.#draft.neighborhood)) {
      throw new Error(
        `方向 ${JSON.stringify(point)} 在${this.#draft.neighborhood === "cross" ? "十字" : "方形"}邻域下无效。`,
      );
    }
  }

  /* Elements */

  addElement(name: string, color: string): Element {
    this.#assertUniqueName(name);
    if (parseColor(color) === undefined) {
      throw new Error(
        `颜色 "${color}" 无效。应为 CSS 颜色名或十六进制值（如 "green"、"#FF7A45"）。`,
      );
    }

    const element: Element = {
      type: "element",
      id: this.#nextId++,
      name,
      color,
      extensions: [],
      outputs: [],
    };
    this.#draft.elements.push(element);
    this.#touch();
    return element;
  }

  removeElement(id: number): void {
    this.#draft.elements = this.#draft.elements.filter((element) => element.id !== id);
    this.#draft.rules = this.#draft.rules
      .filter((rule) => !(rule.fromType === "element" && rule.fromId === id) && rule.to !== id)
      .map((rule) => ({
        ...rule,
        when: rule.when.filter((condition) => !references(condition, id)),
      }));
    this.#touch();
  }

  setElementColor(id: number, color: string): void {
    this.#assertElementId(id);
    if (parseColor(color) === undefined) {
      throw new Error(`颜色 "${color}" 无效。应为 CSS 颜色名或十六进制值。`);
    }
    const element = this.#draft.elements.find((candidate) => candidate.id === id)!;
    element.color = color;
    this.#touch();
  }

  /**
   * Sets the cells an element points at. Each output must be within 2 cells on each axis and
   * not the cell itself; in a cross neighborhood outputs are converged onto an axis, exactly
   * as a neighborhood switch would converge them.
   */
  setElementOutputs(id: number, outputs: Point[]): void {
    this.#assertElementId(id);

    const element = this.#draft.elements.find((candidate) => candidate.id === id)!;
    const seen = new Set<string>();
    const converged: Point[] = [];

    for (const output of outputs) {
      if (!isOutput(output)) {
        throw new Error(`指向 ${JSON.stringify(output)} 无效。应在各轴 2 格以内且不能是自身。`);
      }
      const point = convergePoint(output, this.#draft.neighborhood);
      const pointKey = `${point.x},${point.y}`;
      if (!seen.has(pointKey)) {
        seen.add(pointKey);
        converged.push(point);
      }
    }

    element.outputs = converged;
    this.#touch();
  }

  setElementExtensions(id: number, kindIds: number[]): void {
    this.#assertElementId(id);
    kindIds.forEach((kindId) => this.#assertKindId(kindId));

    const element = this.#draft.elements.find((candidate) => candidate.id === id)!;
    element.extensions = [...new Set(kindIds)];
    this.#touch();
  }

  /* Kinds */

  addKind(name: string): Kind {
    this.#assertUniqueName(name);

    const kind: Kind = { type: "kind", id: this.#nextId++, name };
    this.#draft.kinds.push(kind);
    this.#touch();
    return kind;
  }

  removeKind(id: number): void {
    this.#draft.kinds = this.#draft.kinds.filter((kind) => kind.id !== id);
    this.#draft.elements.forEach((element) => {
      element.extensions = element.extensions.filter((kindId) => kindId !== id);
    });
    this.#draft.rules = this.#draft.rules
      .filter((rule) => !(rule.fromType === "kind" && rule.fromId === id))
      .map((rule) => ({
        ...rule,
        when: rule.when.filter((condition) => !references(condition, id)),
      }));
    this.#touch();
  }

  /* Rules */

  addRule(fromType: RefType, fromId: number): Rule {
    if (fromType === "element") {
      this.#assertElementId(fromId);
    } else {
      this.#assertKindId(fromId);
    }

    const rule: Rule = { fromId, fromType, to: undefined, when: [], accept: acceptMap.all };
    this.#draft.rules.push(rule);
    this.#touch();
    return rule;
  }

  removeRule(index: number): void {
    this.#draft.rules.splice(index, 1);
    this.#touch();
  }

  /** Sets a rule's target: an element id, or a neighbor point of the current neighborhood. */
  setRuleTarget(index: number, to: number | Point): void {
    if (typeof to === "number") {
      this.#assertElementId(to);
    } else {
      this.#assertNeighbor(to);
    }
    this.#draft.rules[index].to = to;
    this.#touch();
  }

  setRuleAccept(index: number, strategy: Strategy): void {
    this.#draft.rules[index].accept = acceptMap[strategy];
    this.#touch();
  }

  /* Conditions */

  #rule(index: number): Rule {
    const rule = this.#draft.rules[index];
    if (rule === undefined) {
      throw new Error(`没有第 ${index} 条规则。`);
    }
    return rule;
  }

  #pushCondition(index: number, condition: Condition): void {
    this.#rule(index).when.push(condition);
    this.#touch();
  }

  addCountCondition(index: number, check: number | Point, count: number[]): void {
    if (typeof check === "number") {
      this.#assertRefId(check);
    } else {
      this.#assertNeighbor(check);
    }
    this.#assertCounts(count);

    this.#pushCondition(index, {
      type: "count",
      id: this.#nextId++,
      check,
      count: [...new Set(count)].sort((a, b) => a - b),
    });
  }

  addIsCondition(index: number, compare: Point, withTarget: number | Point): void {
    this.#assertNeighbor(compare);
    if (typeof withTarget === "number") {
      this.#assertRefId(withTarget);
    } else {
      this.#assertNeighbor(withTarget);
    }

    this.#pushCondition(index, {
      type: "is",
      id: this.#nextId++,
      compare,
      with: withTarget,
    });
  }

  addChanceCondition(index: number, part: number, whole: number): void {
    if (!isWhole(whole)) {
      throw new Error(`概率分母 ${whole} 无效。应为大于 0 的有限数。`);
    }
    if (!isPart(part, whole)) {
      throw new Error(`概率分子 ${part} 无效。应在 [0, ${whole}] 内。`);
    }

    this.#pushCondition(index, {
      type: "chance",
      id: this.#nextId++,
      ratio: { part, whole },
    });
  }

  addPointedCondition(index: number, count: number[]): void {
    this.#assertCounts(count);

    this.#pushCondition(index, {
      type: "pointed",
      id: this.#nextId++,
      count: [...new Set(count)].sort((a, b) => a - b),
    });
  }

  removeCondition(ruleIndex: number, conditionId: number): void {
    const rule = this.#rule(ruleIndex);
    rule.when = rule.when.filter((condition) => condition.id !== conditionId);
    this.#touch();
  }

  /* Neighborhood and wrapping */

  /**
   * Switches the neighborhood, migrating the whole draft in one step. Returns the report of
   * what was converged, or undefined when the neighborhood didn't change. The draft is
   * replaced wholesale, so nothing from the previous neighborhood is carried over.
   */
  setNeighborhood(neighborhood: Neighborhood): MigrationReport | undefined {
    if (neighborhood === this.#draft.neighborhood) {
      return undefined;
    }

    const { automaton, report } = migrateAutomaton(this.#draft, neighborhood);
    this.#draft = automaton;
    this.#migrationReport = report;
    this.#touch();
    return report;
  }

  setWrapping(wrapping: boolean): void {
    this.#draft.wrapping = wrapping;
    this.#touch();
  }

  /**
   * Snapshots the draft into a committed automaton. The result is validated the same way the
   * runtime validates it, so a commit that returns is guaranteed to be accepted by the canvas.
   * Commits are numbered; the canvas and the rule list both render the latest one.
   */
  commit(): CommittedAutomaton {
    const committed = {
      automaton: buildAutomaton(this.#draft),
      revision: (this.#committed?.revision ?? 0) + 1,
    };

    // Validates before anything reads the automaton, throwing on the first bad field.
    assertAutomaton(committed.automaton);

    this.#committed = committed;
    this.#dirty = false;
    this.#emit();
    return committed;
  }
}

const references = (condition: Condition, id: number): boolean => {
  if (condition.type === "count") {
    return condition.check === id;
  }
  if (condition.type === "is") {
    return condition.with === id;
  }
  return false;
};
