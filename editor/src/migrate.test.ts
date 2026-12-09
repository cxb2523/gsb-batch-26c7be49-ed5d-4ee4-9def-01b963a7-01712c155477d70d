import { describe, expect, it } from "vitest";
import type { Automaton, Point, Rule } from "@/automaton/types";
import { assertAutomaton } from "@/automaton/validate";
import { Accept } from "@/common/constants";
import { convergeCounts, convergePoint, migrateAutomaton } from "./migrate";

const squareAutomaton = (): Automaton => ({
  neighborhood: "square",
  wrapping: false,
  elements: [
    { type: "element", id: 0, name: "empty", color: "#000000", extensions: [], outputs: [] },
    {
      type: "element",
      id: 1,
      name: "live",
      color: "#ffffff",
      extensions: [2],
      // (1,1) and (1,-1) converge to the same (1,0); (0,2) is already on-axis; (2,2) -> (2,0).
      outputs: [
        { x: 1, y: 1 },
        { x: 1, y: -1 },
        { x: 0, y: 2 },
        { x: 2, y: 2 },
      ],
    },
  ],
  kinds: [{ type: "kind", id: 2, name: "being" }],
  rules: [
    {
      fromId: 0,
      fromType: "element",
      to: { x: 1, y: 1 },
      accept: Accept.ALL,
      when: [
        { type: "count", id: 10, check: { x: -1, y: -1 }, count: [2, 5, 8] },
        { type: "is", id: 11, compare: { x: 1, y: -1 }, with: { x: -1, y: 1 } },
        { type: "pointed", id: 12, count: [1, 6] },
        { type: "chance", id: 13, ratio: { part: 1, whole: 2 } },
      ],
    },
    {
      fromId: 2,
      fromType: "kind",
      to: 1,
      accept: Accept.ANY,
      when: [{ type: "count", id: 14, check: 2, count: [0, 4, 8] }],
    },
  ],
});

describe("convergePoint", () => {
  it("keeps every point in a square neighborhood", () => {
    expect(convergePoint({ x: 1, y: -1 }, "square")).toEqual({ x: 1, y: -1 });
  });

  it("keeps on-axis points in a cross neighborhood", () => {
    expect(convergePoint({ x: 0, y: -2 }, "cross")).toEqual({ x: 0, y: -2 });
    expect(convergePoint({ x: 2, y: 0 }, "cross")).toEqual({ x: 2, y: 0 });
  });

  it("moves diagonals onto the axis with the larger offset, ties keep x", () => {
    expect(convergePoint({ x: 1, y: 1 }, "cross")).toEqual({ x: 1, y: 0 });
    expect(convergePoint({ x: -1, y: -1 }, "cross")).toEqual({ x: -1, y: 0 });
    expect(convergePoint({ x: 1, y: 2 }, "cross")).toEqual({ x: 0, y: 2 });
    expect(convergePoint({ x: -2, y: 1 }, "cross")).toEqual({ x: -2, y: 0 });
  });
});

describe("convergeCounts", () => {
  it("clamps counts into the cross range and removes duplicates", () => {
    expect(convergeCounts([1, 5, 8], "cross")).toEqual({ count: [1, 4], changed: 2 });
    expect(convergeCounts([6, 7], "cross")).toEqual({ count: [4], changed: 2 });
  });

  it("leaves in-range counts untouched", () => {
    expect(convergeCounts([0, 2, 4], "cross")).toEqual({ count: [0, 2, 4], changed: 0 });
    expect(convergeCounts([3, 8], "square")).toEqual({ count: [3, 8], changed: 0 });
  });
});

describe("migrateAutomaton", () => {
  it("converges square-only counts, directions and outputs into the cross range", () => {
    const source = squareAutomaton();
    const { automaton, report } = migrateAutomaton(source, "cross");

    // The result is an automaton the runtime accepts as is.
    expect(() => assertAutomaton(automaton)).not.toThrow();
    expect(automaton.neighborhood).toBe("cross");

    // Element and kind ids, element order and extensions are preserved,
    // so cells on a running grid keep meaning the same element.
    expect(automaton.elements.map((element) => element.id)).toEqual([0, 1]);
    expect(automaton.elements[1].extensions).toEqual([2]);
    expect(automaton.kinds).toEqual([{ type: "kind", id: 2, name: "being" }]);

    // Outputs converged onto axes, duplicates removed.
    expect(automaton.elements[1].outputs).toEqual([
      { x: 1, y: 0 },
      { x: 0, y: 2 },
      { x: 2, y: 0 },
    ]);

    const [elementRule, kindRule] = automaton.rules as [Rule, Rule];

    // Diagonal rule target and condition points moved onto axes.
    expect(elementRule.to).toEqual({ x: 1, y: 0 });
    expect(elementRule.when[0]).toMatchObject({ check: { x: -1, y: 0 }, count: [2, 4] });
    expect(elementRule.when[1]).toMatchObject({
      compare: { x: 1, y: 0 },
      with: { x: -1, y: 0 },
    });

    // Pointed and kind-rule counts clamped; the chance condition is untouched.
    expect(elementRule.when[2]).toMatchObject({ count: [1, 4] });
    expect(elementRule.when[3]).toMatchObject({ ratio: { part: 1, whole: 2 } });
    expect(kindRule.when[0]).toMatchObject({ count: [0, 4] });

    // No diagonal point survives anywhere.
    const points = [
      elementRule.to,
      ...elementRule.when.flatMap((condition) => {
        if (condition.type === "count") return [condition.check];
        if (condition.type === "is") return [condition.compare, condition.with];
        return [];
      }),
    ];
    const diagonals = points.filter(
      (point): point is Point =>
        typeof point === "object" && point !== undefined && point.x !== 0 && point.y !== 0,
    );
    expect(diagonals).toEqual([]);

    expect(report).toEqual({
      from: "square",
      to: "cross",
      countsConverged: 4,
      pointsConverged: 4,
      outputsConverged: 3,
      outputsDropped: 1,
    });
  });

  it("does not modify the source automaton", () => {
    const source = squareAutomaton();
    migrateAutomaton(source, "cross");

    expect(source.neighborhood).toBe("square");
    expect(source.rules[0].to).toEqual({ x: 1, y: 1 });
    expect(source.rules[0].when[0]).toMatchObject({ count: [2, 5, 8] });
    expect(source.elements[1].outputs).toHaveLength(4);
  });

  it("migrating to a square is a semantic no-op", () => {
    const { automaton: cross } = migrateAutomaton(squareAutomaton(), "cross");
    const { automaton: square, report } = migrateAutomaton(cross, "square");

    expect(() => assertAutomaton(square)).not.toThrow();
    expect(square.neighborhood).toBe("square");
    expect(report.countsConverged).toBe(0);
    expect(report.pointsConverged).toBe(0);
    expect(report.outputsConverged).toBe(0);
    expect(report.outputsDropped).toBe(0);
    expect(square.rules).toEqual(cross.rules);
    expect(square.elements).toEqual(cross.elements);
  });

  it("leaves no data of the previous neighborhood behind after a round trip", () => {
    const { automaton: cross } = migrateAutomaton(squareAutomaton(), "cross");
    const { automaton: squareAgain } = migrateAutomaton(cross, "square");

    // The migration is lossy by design: converged counts stay converged and no
    // diagonal direction reappears.
    const counts = squareAgain.rules
      .flatMap((rule) => rule.when)
      .flatMap((condition) =>
        condition.type === "count" || condition.type === "pointed" ? condition.count : [],
      );
    expect(Math.max(...counts)).toBeLessThanOrEqual(4);
    expect(squareAgain.elements[1].outputs).toEqual([
      { x: 1, y: 0 },
      { x: 0, y: 2 },
      { x: 2, y: 0 },
    ]);
  });
});
