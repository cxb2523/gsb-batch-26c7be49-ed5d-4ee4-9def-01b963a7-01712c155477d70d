import type { Automaton, Condition, Neighborhood, Point, Rule } from "@wonderyard/vivarium";
import { maxCount } from "@/common/constants";

/**
 * What a neighborhood switch changed in an automaton. Every field counts individual values,
 * so a rule of three clamped counts adds 3 to {@link MigrationReport.countsConverged}.
 */
export type MigrationReport = {
  from: Neighborhood;
  to: Neighborhood;
  /** Count values clamped into `[0, maxCount(to)]` (5 to 8 become 4 in a cross). */
  countsConverged: number;
  /** Neighbor points (rule targets, count checks, `is` operands) moved onto an axis. */
  pointsConverged: number;
  /** Element outputs moved onto an axis. */
  outputsConverged: number;
  /** Outputs removed because convergence made them duplicates of another output. */
  outputsDropped: number;
};

const key = (point: Point): string => `${point.x},${point.y}`;

/**
 * Converges a point to the ones a neighborhood allows. A square allows every point, so only a
 * cross changes anything: a diagonal moves onto the axis with the larger absolute offset, ties
 * keep the horizontal axis, and the direction and distance along that axis are preserved
 * (e.g. `{ x: 1, y: 1 }` becomes `{ x: 1, y: 0 }`, `{ x: -1, y: 2 }` becomes `{ x: 0, y: 2 }`).
 */
export const convergePoint = (point: Point, neighborhood: Neighborhood): Point => {
  if (neighborhood === "square" || point.x === 0 || point.y === 0) {
    return { x: point.x, y: point.y };
  }

  return Math.abs(point.x) >= Math.abs(point.y) ? { x: point.x, y: 0 } : { x: 0, y: point.y };
};

/**
 * Clamps every count into `[0, maxCount(neighborhood)]`, then removes duplicates and sorts.
 * Returns the converged counts and how many individual values changed.
 */
export const convergeCounts = (
  count: number[],
  neighborhood: Neighborhood,
): { count: number[]; changed: number } => {
  const max = maxCount(neighborhood);
  let changed = 0;

  const converged = count.map((value) => {
    const clamped = Math.min(Math.max(value, 0), max);
    if (clamped !== value) {
      changed++;
    }
    return clamped;
  });

  return { count: [...new Set(converged)].sort((a, b) => a - b), changed };
};

const migrateCondition = (
  condition: Condition,
  to: Neighborhood,
  report: MigrationReport,
): Condition => {
  switch (condition.type) {
    case "count": {
      let check = condition.check;
      if (check !== undefined && typeof check !== "number") {
        const converged = convergePoint(check, to);
        if (key(converged) !== key(check)) {
          report.pointsConverged++;
        }
        check = converged;
      }

      const { count, changed } = convergeCounts(condition.count, to);
      report.countsConverged += changed;

      return { ...condition, check, count };
    }
    case "pointed": {
      const { count, changed } = convergeCounts(condition.count, to);
      report.countsConverged += changed;

      return { ...condition, count };
    }
    case "is": {
      let compare = condition.compare;
      if (compare !== undefined) {
        const converged = convergePoint(compare, to);
        if (key(converged) !== key(compare)) {
          report.pointsConverged++;
        }
        compare = converged;
      }

      let withTarget = condition.with;
      if (withTarget !== undefined && typeof withTarget !== "number") {
        const converged = convergePoint(withTarget, to);
        if (key(converged) !== key(withTarget)) {
          report.pointsConverged++;
        }
        withTarget = converged;
      }

      return { ...condition, compare, with: withTarget };
    }
    case "chance":
      return { ...condition, ratio: { ...condition.ratio } };
  }
};

/**
 * Migrates an automaton to another neighborhood, returning a new automaton and a report of
 * what changed. The source is not modified.
 *
 * The migration is a convergence, not a filter: rules and conditions are never dropped, their
 * out-of-range counts and diagonal directions are moved into the range the new neighborhood
 * allows, so a switch never turns a committable draft into one that fails validation wholesale.
 * Element and kind ids, element order and rule order are preserved, so cells on a running grid
 * keep meaning the same element and the evolution continues without a blank or shifted frame.
 *
 * Migrating to a square changes nothing semantically (every cross value is a valid square
 * value); migrating to a cross is lossy and does not restore on the way back.
 */
export const migrateAutomaton = (
  source: Automaton,
  to: Neighborhood,
): { automaton: Automaton; report: MigrationReport } => {
  const report: MigrationReport = {
    from: source.neighborhood,
    to,
    countsConverged: 0,
    pointsConverged: 0,
    outputsConverged: 0,
    outputsDropped: 0,
  };

  const elements = source.elements.map((element) => {
    const outputs: Point[] = [];
    const seen = new Set<string>();

    for (const output of element.outputs ?? []) {
      const converged = convergePoint(output, to);
      if (key(converged) !== key(output)) {
        report.outputsConverged++;
      }
      if (seen.has(key(converged))) {
        report.outputsDropped++;
        continue;
      }
      seen.add(key(converged));
      outputs.push(converged);
    }

    return { ...element, extensions: [...element.extensions], outputs };
  });

  const rules: Rule[] = source.rules.map((rule) => {
    let target = rule.to;
    if (target !== undefined && typeof target !== "number") {
      const converged = convergePoint(target, to);
      if (key(converged) !== key(target)) {
        report.pointsConverged++;
      }
      target = converged;
    }

    return {
      ...rule,
      to: target,
      when: rule.when.map((condition) => migrateCondition(condition, to, report)),
    };
  });

  return {
    automaton: {
      neighborhood: to,
      wrapping: source.wrapping,
      elements,
      kinds: source.kinds.map((kind) => ({ ...kind })),
      rules,
    },
    report,
  };
};
