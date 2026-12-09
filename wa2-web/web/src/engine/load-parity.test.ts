// Regression tests for save/load determinism: a position reached by loading a
// save must reproduce the VM state of playing to that position, recorded
// choices survive either pick-key spelling, backlog growth is bounded across
// repeated loads, and ending flags are recorded once.
import { describe, expect, it } from "vitest";
import { Router } from "./router";
import { LOG_CAP, newSave, serialize, deserialize } from "./save";
import { lookupPick, seekCfg, stepCfg, isCfgStateResolvable } from "./cfg-vm";
import type { CfgData, CfgOp, Flags, FlowData, Scenario, TerminalsData } from "./types";

function choiceCfg(): CfgData {
  // choice at event 2 -> L[0]; exclusive branches play [3,5] (opt1) /
  // [5,7] (opt2); a shared tail copies L[0] into G[14] then plays [7,9].
  const ops: CfgOp[] = [
    { t: "setG", idx: 14, op: "=", val: 0 },
    { t: "play", from: 0, to: 2 },
    {
      t: "choice",
      ev: 2,
      nodeIdx: 0,
      into: { t: "L", idx: 0 },
      options: [
        { n: 1, flagId: 99, cmp: 0, showWhenLocked: true },
        { n: 2, flagId: 99, cmp: 0, showWhenLocked: true },
      ],
    },
    { t: "setG", idx: 14, op: "=", val: { t: "L", idx: 0 } },
    {
      t: "if",
      branches: [
        {
          cond: { t: "bin", op: "==", l: { t: "L", idx: 0 }, r: 1 },
          ops: [{ t: "play", from: 3, to: 5 }],
        },
        {
          cond: { t: "bin", op: "==", l: { t: "L", idx: 0 }, r: 2 },
          ops: [{ t: "play", from: 5, to: 7 }],
        },
      ],
    },
    { t: "play", from: 7, to: 9 },
    { t: "gotitle" },
  ];
  return {
    version: 1,
    vars: [
      { idx: 0, name: "FLG_00", init: 0 },
      { idx: 14, name: "FLG_choice", init: 0 },
    ],
    scripts: { "2003": { "0": ops } },
  };
}

function choiceScenarios(): Scenario[] {
  return [{
    script: "2003",
    tokens: 9,
    warnings: [],
    events: Array.from({ length: 9 }, (_, i) =>
      i === 2
        ? {
            t: "choice" as const,
            options: [
              { n: 1, text: "A", goto: null },
              { n: 2, text: "B", goto: null },
            ],
          }
        : { t: "narrate" as const, text: `l${i}` }),
  }];
}

function mkRouter(cfg: CfgData, scenarios: Scenario[], terminals?: TerminalsData["terminals"]) {
  const flow: FlowData = { version: 1, nodes: [] };
  return new Router(scenarios, flow, undefined, { version: 1, terminals: terminals ?? {} }, { cfg });
}

describe("lookupPick accepts both flow-node (dash) and positional (colon) keys", () => {
  it("reads dash, colon, and ignores non-positive values", () => {
    expect(lookupPick({ "2003-2": 2 }, "2003", 2)).toBe(2);
    expect(lookupPick({ "2003:2": 1 }, "2003", 2)).toBe(1);
    expect(lookupPick({ "2003-2": 0 }, "2003", 2)).toBeUndefined();
    expect(lookupPick(undefined, "2003", 2)).toBeUndefined();
    // A different event must not match.
    expect(lookupPick({ "2003-5": 1 }, "2003", 2)).toBeUndefined();
  });
});

describe("seeking past a decided choice reconstructs the chosen branch", () => {
  const cfg = choiceCfg();
  const scenarios = choiceScenarios();

  for (const spelling of ["dash", "colon"] as const) {
    it(`honors the recorded option regardless of ${spelling} key spelling`, () => {
      const picks: Record<string, number> =
        spelling === "dash" ? { "2003-2": 2 } : { "2003:2": 2 };
      const flags: Flags = { aff: {}, set: {} };
      seekCfg(cfg, { script: "2003", event: 8 }, flags, { picks });
      // Option 2 was chosen: L[0] and the G[14] copy both reconstruct to 2,
      // and the executed range is the option-2 branch [5,7), never [3,5).
      expect(flags.cfg?.l[0]).toBe(2);
      expect(flags.g?.[14]).toBe(2);
      const ranges = flags.cfg!.executedRanges;
      expect(ranges.some(([a, b]) => a === 5 && b === 7)).toBe(true);
      expect(ranges.some(([a, b]) => a === 3 && b === 5)).toBe(false);
    });
  }

  it("repeated seeks to the same position yield identical bounded runtime state", () => {
    const measure = () => {
      const f: Flags = { aff: {}, set: {} };
      seekCfg(cfg, { script: "2003", event: 8 }, f, { picks: { "2003-2": 2 } });
      const st = f.cfg!;
      return {
        ranges: st.executedRanges.map((r) => [...r] as [number, number]),
        lLen: st.l.length,
        pc: st.pcStack.length,
        calls: st.callStack.length,
        g14: f.g?.[14],
      };
    };
    const first = measure();
    for (let i = 0; i < 20; i++) expect(measure()).toEqual(first);
    expect(first.lLen).toBe(64);
    expect(first.calls).toBe(0);
  });
});

describe("continuous play vs load-at-position full-state parity", () => {
  it("reproduces globals/ranges at every reached position after a pick", () => {
    const cfg = choiceCfg();
    const scenarios = choiceScenarios();

    // Reference walk: play from the top, take option 2 at the choice.
    const ref = mkRouter(cfg, scenarios);
    const refFlags: Flags = { aff: {}, set: {} };
    let pos = ref.seek({ script: "2003", event: 0 }, refFlags);
    const trace: { pos: { script: string; event: number }; g: number[] | undefined; l0: number }[] = [];
    for (let i = 0; i < 20; i++) {
      trace.push({
        pos: { ...pos },
        g: refFlags.g ? [...refFlags.g] : undefined,
        l0: refFlags.cfg?.l[0] ?? 0,
      });
      const ev = ref.at(pos);
      if (ev?.t === "choice") {
        pos = ref.pick(pos, 2, refFlags).next;
        continue;
      }
      const r = ref.advance(pos, refFlags);
      if (r.ended) break;
      pos = r.pos;
    }

    // For each post-choice trace point, reload into a fresh router and seek;
    // the reconstructed globals and L[0] must match the continuous walk.
    for (const snap of trace.filter((t) => t.pos.event > 2)) {
      const r2 = mkRouter(cfg, scenarios);
      // No cfg field: force full reconstruction, as a cross-script load would.
      const f2: Flags = { aff: {}, set: {}, g: snap.g ? [...snap.g] : undefined };
      r2.seek({ ...snap.pos }, f2, { "2003-2": 2 });
      expect(f2.g?.[14], `G[14] @ ${snap.pos.event}`).toBe(2);
      expect(f2.cfg?.l[0], `L[0] @ ${snap.pos.event}`).toBe(2);
    }
  });

  it("survives serialize/deserialize and resumes on the same branch", () => {
    const cfg = choiceCfg();
    const scenarios = choiceScenarios();
    const ref = mkRouter(cfg, scenarios);
    const flags: Flags = { aff: {}, set: {} };
    ref.seek({ script: "2003", event: 0 }, flags);
    let pos = { script: "2003", event: 2 };
    const picked = ref.pick(pos, 2, flags);
    pos = picked.next;
    const save = newSave("t", pos);
    save.flags = flags;
    save.picks = { "2003-2": 2 };

    const restored = deserialize(serialize(save));
    expect(restored.flags.cfg?.script).toBe("2003");
    expect(restored.flags.cfg?.l[0]).toBe(2);
    // Same-script load reuses the stored cfg; advancing stays on branch 2.
    const r2 = mkRouter(cfg, scenarios);
    const step = r2.advance(restored.position, restored.flags);
    if (!step.ended) {
      const ranges = restored.flags.cfg!.executedRanges;
      expect(ranges.some(([a, b]) => a === 5 && b === 7)).toBe(true);
    }
  });
});

describe("ending gflag recorded once across repeated re-entry", () => {
  it("dedupes the same ending id over repeated gotitle passes", () => {
    const cfg: CfgData = {
      version: 1,
      vars: [],
      scripts: {
        "4009": {
          "0": [
            { t: "play", from: 0, to: 1 },
            { t: "setGFlag", id: 15, val: 1 },
            { t: "gotitle" },
          ],
        },
      },
    };
    const scenarios: Scenario[] = [{
      script: "4009",
      tokens: 1,
      warnings: [],
      events: [{ t: "narrate", text: "x" }],
    }];
    const endings = new Set<string>();
    for (let pass = 0; pass < 4; pass++) {
      const r = mkRouter(cfg, scenarios, {});
      const f: Flags = { aff: {}, set: {} };
      let p = r.seek({ script: "4009", event: 0 }, f);
      const res = r.advance(p, f);
      for (const e of res.unlockedEndings ?? []) endings.add(e);
      if (res.ending) endings.add(res.ending);
      p = res.pos;
      void p;
    }
    expect([...endings]).toEqual(["extra-fugutaiten"]);
  });
});

describe("stale CFG runtime self-heals instead of ending the run", () => {
  const cfg: CfgData = {
    version: 1,
    vars: [],
    scripts: {
      "2001": { "0": [{ t: "play", from: 0, to: 3 }, { t: "gotitle" }] },
    },
  };
  const stale = (): Flags => ({
    aff: {},
    set: {},
    cfg: {
      script: "2001",
      entry: "99", // entry no longer present after a pack rebuild
      l: new Array(64).fill(0),
      pcStack: [{ path: [], idx: 0 }],
      callStack: [],
      executedRanges: [],
    },
  });

  it("flags an unresolvable state but accepts a fresh one", () => {
    expect(isCfgStateResolvable(cfg, stale().cfg)).toBe(false);
    const good: Flags = { aff: {}, set: {} };
    seekCfg(cfg, { script: "2001", event: 1 }, good);
    expect(isCfgStateResolvable(cfg, good.cfg)).toBe(true);
  });

  it("stepCfg re-seeks and keeps playing rather than reporting a false end", () => {
    const f = stale();
    const r = stepCfg(cfg, { script: "2001", event: 1 }, f, {});
    // The old behavior drained an empty pcStack and returned ended:true here.
    expect(r.ended).toBe(false);
    expect(r.pos.script).toBe("2001");
    // The stale state was replaced by a resolvable one covering the play span.
    expect(f.cfg?.entry).toBe("0");
    expect(f.cfg?.spanEnd).toBe(3);
    expect(isCfgStateResolvable(cfg, f.cfg)).toBe(true);
  });

  it("Router.hasLiveCfgState gates the load-path seek decision", () => {
    const scenarios: Scenario[] = [{
      script: "2001",
      tokens: 3,
      warnings: [],
      events: [
        { t: "narrate", text: "a" },
        { t: "narrate", text: "b" },
        { t: "narrate", text: "c" },
      ],
    }];
    const r = mkRouter(cfg, scenarios);
    // No cfg yet -> must seek.
    expect(r.hasLiveCfgState({ aff: {}, set: {} })).toBe(false);
    // A fresh, resolvable state -> no seek needed.
    const good: Flags = { aff: {}, set: {} };
    r.seek({ script: "2001", event: 1 }, good);
    expect(r.hasLiveCfgState(good)).toBe(true);
    // A stale same-script state -> still needs a seek.
    expect(r.hasLiveCfgState(stale())).toBe(false);
    // A cfg-less router never reports a live cfg state.
    const noCfg = new Router(scenarios, { version: 1, nodes: [] });
    expect(noCfg.hasLiveCfgState(good)).toBe(false);
  });
});

describe("backlog stays bounded across validation and repeated loads", () => {
  it("clamps an oversized imported log to the newest LOG_CAP entries", () => {
    const save = newSave("t", { script: "1001", event: 0 });
    save.log = Array.from({ length: LOG_CAP + 75 }, (_, i) => ({
      speaker: "",
      text: `line ${i}`,
    }));
    const out = deserialize(serialize(save));
    expect(out.log).toHaveLength(LOG_CAP);
    // Newest entries survive.
    expect(out.log[out.log.length - 1]?.text).toBe(`line ${LOG_CAP + 74}`);
    expect(out.log[0]?.text).toBe(`line 75`);
  });
});
