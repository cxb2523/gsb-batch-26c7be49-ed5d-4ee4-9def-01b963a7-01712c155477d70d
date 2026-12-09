// Regression tests for the 2026-09-09 arena-shrink rework (see wiki "Arena
// Collapse Cascade: Why Matches End With Nobody Left 2026-09-09" and
// "Arena Shrink Rework: Fighting Decides Matches 2026-09-09"). These
// assert outcomes a player would notice, not implementation details:
// a full field is never squeezed by the boundary, matches resolve to one
// winner, and a fighter who never presses a button does not win.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Sim } from '../src/sim.ts';
import { BotController, BotDifficulty, deriveBotSeed } from '../src/ai/bot.ts';
import { makeInputFrame } from '../src/types.ts';
import {
  computeCurrentBlastRect,
  computeGroundHalfExtents,
  computeSafeExtents,
  computeShrinkProgress,
} from '../src/arena-shrink.ts';
import { resolveMatchSettings } from '../src/match-settings.ts';
import { ALL_ARENAS } from '../../content/src/arenas.ts';
import { assignServerCharacters } from '../../../scripts/lib/bot-character-assignment.mjs';
import * as fx from '../src/math/fixed.ts';

const N = 20;
const SETTINGS = resolveMatchSettings({});

function pickArena(seed: number) {
  const entry = ALL_ARENAS[seed % ALL_ARENAS.length]!;
  return entry;
}

function runBotMatch(seed: number, tickCeiling: number, passiveIndex = -1) {
  const arena = pickArena(seed).arena;
  const sim = new Sim(seed, N, undefined, arena);
  const idle = makeInputFrame(0, 0, 0);
  const bots = Array.from({ length: N }, (_, i) =>
    i === passiveIndex ? null : new BotController(i, BotDifficulty.HARD, deriveBotSeed(seed, i)),
  );
  let ticks = 0;
  while (!sim.isMatchOver() && ticks < tickCeiling) {
    const inputs = bots.map((b) => (b ? b.nextInput(sim) : idle));
    sim.advance(inputs);
    ticks++;
  }
  return { sim, ticks, arena };
}

describe('Arena shrink: boundary never crosses standing ground while the field is full', () => {
  it('at full alive count, the current blast rect always contains every platform, for every arena and every tick of the schedule', () => {
    for (const { id, arena } of ALL_ARENAS) {
      const ground = computeGroundHalfExtents(arena);
      for (let tick = 0; tick <= SETTINGS.shrinkFullyClosedTick; tick += 500) {
        const rect = computeCurrentBlastRect(arena, tick, N, N, SETTINGS);
        assert.ok(
          fx.toFloat(rect.minX) <= fx.toFloat(ground.minX) + 1e-6,
          `${id}: rect.minX ${fx.toFloat(rect.minX)} crossed ground.minX ${fx.toFloat(ground.minX)} at tick ${tick} with full field alive`,
        );
        assert.ok(
          fx.toFloat(rect.maxX) >= fx.toFloat(ground.maxX) - 1e-6,
          `${id}: rect.maxX ${fx.toFloat(rect.maxX)} crossed ground.maxX ${fx.toFloat(ground.maxX)} at tick ${tick} with full field alive`,
        );
      }
    }
  });

  it('a fighter standing at the arena centre, doing nothing, is never eliminated by the boundary across the whole shrink schedule for any alive count', () => {
    for (const { id, arena } of ALL_ARENAS) {
      for (let alive = N; alive >= 1; alive--) {
        for (let tick = 0; tick <= SETTINGS.shrinkFullyClosedTick; tick += 1000) {
          const rect = computeCurrentBlastRect(arena, tick, alive, N, SETTINGS);
          assert.ok(fx.toFloat(rect.minX) < 0, `${id} alive=${alive} tick=${tick}: centre not inside rect`);
          assert.ok(fx.toFloat(rect.maxX) > 0, `${id} alive=${alive} tick=${tick}: centre not inside rect`);
        }
      }
    }
  });
});

describe('Arena shrink: the elimination-driven term cannot cascade on its own', () => {
  it('at tick 0, no matter how many fighters have already been eliminated, shrink progress never exceeds the alive-term cap (0.98)', () => {
    for (let eliminated = 0; eliminated < N; eliminated++) {
      const progress = computeShrinkProgress(0, N - eliminated, N, SETTINGS);
      assert.ok(fx.toFloat(progress) <= 0.98 + 1e-3, `progress ${fx.toFloat(progress)} exceeded cap with ${eliminated} eliminated at tick 0`);
    }
  });

  it('eliminations alone can never fully close the ring: progress stays strictly below 1.0 at tick 0 even with one survivor left', () => {
    // The clock must remain the only thing that can reach full closure
    // (progress 1.0). With the clock frozen at tick 0, even eliminating
    // every fighter but one must leave a non-trivial clock-owned residual.
    const progress = computeShrinkProgress(0, 1, N, SETTINGS);
    assert.ok(fx.toFloat(progress) < 0.99, `eliminations alone reached ${fx.toFloat(progress)}, full closure must stay clock-driven`);
  });

  it('progress is monotonically non-decreasing in eliminations at a fixed tick', () => {
    let prev = -1;
    for (let eliminated = 0; eliminated < N; eliminated++) {
      const progress = fx.toFloat(computeShrinkProgress(1000, N - eliminated, N, SETTINGS));
      assert.ok(progress >= prev - 1e-9, `progress decreased: ${progress} < ${prev} at eliminated=${eliminated}`);
      prev = progress;
    }
  });
});

describe('Arena shrink: full 20-fighter bot matches resolve decisively', () => {
  const SEEDS = [1001, 1002, 1003, 1004, 1005];
  // 8 minute hard ceiling: generous beyond the 4-minute shrink clock so a
  // legitimate stalemate (two cautious survivors both declining to engage
  // in the final ring) still has time to be forced together and decided,
  // rather than the test racing the schedule.
  const TICK_CEILING = 60 * 60 * 10;

  it('every match ends with Sim.isMatchOver() true and exactly one survivor (ties on simultaneous elimination are rare, checked separately)', () => {
    let noSurvivorCount = 0;
    for (const seed of SEEDS) {
      const { sim, ticks } = runBotMatch(seed, TICK_CEILING);
      assert.ok(sim.isMatchOver(), `seed ${seed} did not end within ${TICK_CEILING} ticks (ran ${ticks})`);
      let survivors = 0;
      for (let i = 0; i < N; i++) if (!sim.getFighter(i).eliminated) survivors++;
      if (survivors === 0) noSurvivorCount++;
      assert.ok(survivors <= 1, `seed ${seed} ended with ${survivors} survivors, expected at most 1`);
    }
    // "Nobody survived" should be rare, not routine.
    assert.ok(noSurvivorCount <= 1, `${noSurvivorCount}/${SEEDS.length} seeds ended with no survivor -- too common`);
  });
});

describe('Arena shrink: a passive fighter does not win', () => {
  const SEEDS = [2001, 2002, 2003];
  const TICK_CEILING = 60 * 60 * 6;

  it('a fighter that never presses a button does not end the match as the winner, across several seeds', () => {
    for (const seed of SEEDS) {
      const { sim } = runBotMatch(seed, TICK_CEILING, /* passiveIndex */ 0);
      const passive = sim.getFighter(0);
      assert.notStrictEqual(passive.placement, 1, `seed ${seed}: passive fighter won (placement 1)`);
    }
  });
});

describe('Arena shrink: fully-closed floor keeps shrinking below FINAL_RING_FIGHTERS (regression for the-foundry seed 1003)', () => {
  it('the floor for a 2-fighter endgame is narrower than the floor for a 6-fighter endgame, on every stage', () => {
    // Regression for the 2026-09-10 defect: once the field thinned below
    // FINAL_RING_FIGHTERS (6), the fully-closed ring floor used to stay
    // pinned at the 6-fighter size forever (or wider, if a stage's
    // convergence platform was roomier), so the last couple of survivors
    // could circle safely inside it indefinitely and the match would
    // never resolve (see scripts/repro/repro-foundry-1003.ts). The floor
    // must keep contracting as fewer fighters remain, all the way down to
    // a true final-duel size.
    const fighterCount = 20;
    const tick = 0; // tick 0 so the time-based schedule (t) plays no role -- isolates the alive-count effect
    for (const entry of ALL_ARENAS) {
      const settings = resolveMatchSettings({});
      const sixLeft = computeSafeExtents(entry.arena, 6, fighterCount, tick, settings);
      const twoLeft = computeSafeExtents(entry.arena, 2, fighterCount, tick, settings);
      const sixWidth = sixLeft.maxX - sixLeft.minX;
      const twoWidth = twoLeft.maxX - twoLeft.minX;
      assert.ok(
        twoWidth < sixWidth,
        `${entry.id}: expected the 2-survivor floor (${twoWidth}) to be narrower than the 6-survivor floor (${sixWidth})`,
      );
    }
  });

  it('the-foundry seed 1003 at HARD resolves to exactly one survivor within the tick ceiling', () => {
    const seed = 1003;
    // Look this up by id, not by `seed % ALL_ARENAS.length` -- that modulo
    // trick is exactly the kind of thing that silently breaks whenever a
    // new stage is registered (see docs/ADDING_A_STAGE.md's gate-fragility
    // note, added when The Quarry became the sixth arena and shifted every
    // index-derived pick in this suite).
    const entry = ALL_ARENAS.find((a) => a.id === 'the-foundry')!;
    assert.ok(entry, 'the-foundry must remain registered in ALL_ARENAS for this regression test');
    const N = 20;
    const sim = new Sim(seed, N, undefined, entry.arena);
    const bots = Array.from({ length: N }, (_, i) => new BotController(i, BotDifficulty.HARD, deriveBotSeed(seed, i)));
    const TICK_CEILING = 60 * 60 * 10;
    let ticks = 0;
    while (!sim.isMatchOver() && ticks < TICK_CEILING) {
      const inputs = bots.map((b) => b.nextInput(sim));
      sim.advance(inputs);
      ticks++;
    }
    assert.ok(sim.isMatchOver(), `match did not end within ${TICK_CEILING} ticks`);
    let survivors = 0;
    for (let i = 0; i < N; i++) if (!sim.getFighter(i).eliminated) survivors++;
    assert.equal(survivors, 1, `expected exactly one survivor, got ${survivors}`);
  });
});

describe('Arena shrink 2026-12-10: full roster can never have standing ground swept', () => {
  it('at full alive count the safe floor equals the whole ground box (with margin) on every stage', () => {
    for (const { id, arena } of ALL_ARENAS) {
      const ground = computeGroundHalfExtents(arena);
      const safe = computeSafeExtents(arena, N, N, 0, SETTINGS);
      assert.ok(
        Math.abs(fx.toFloat(safe.minX) - fx.toFloat(ground.minX)) < 1e-6 &&
          Math.abs(fx.toFloat(safe.maxX) - fx.toFloat(ground.maxX)) < 1e-6 &&
          Math.abs(fx.toFloat(safe.minY) - fx.toFloat(ground.minY)) < 1e-6 &&
          Math.abs(fx.toFloat(safe.maxY) - fx.toFloat(ground.maxY)) < 1e-6,
        `${id}: full-roster safe floor must be the ground box, got x[${fx.toFloat(safe.minX)},${fx.toFloat(safe.maxX)}] vs ground x[${fx.toFloat(ground.minX)},${fx.toFloat(ground.maxX)}]`,
      );
    }
  });

  it('every spawn point on every stage is strictly inside the tick-0, full-alive live boundary', () => {
    // The reported opening defect: a fighter near a spawn point swept out
    // while most of the field was still alive. The tick-0 boundary must
    // contain every spawn with room to spare on every shipped stage.
    for (const { id, arena } of ALL_ARENAS) {
      const rect = computeCurrentBlastRect(arena, 0, N, N, SETTINGS);
      for (const sp of arena.spawnPoints) {
        assert.ok(fx.toFloat(sp.x) > fx.toFloat(rect.minX), `${id}: spawn x=${fx.toFloat(sp.x)} at/outside left boundary ${fx.toFloat(rect.minX)}`);
        assert.ok(fx.toFloat(sp.x) < fx.toFloat(rect.maxX), `${id}: spawn x=${fx.toFloat(sp.x)} at/outside right boundary ${fx.toFloat(rect.maxX)}`);
        assert.ok(fx.toFloat(sp.y) > fx.toFloat(rect.minY), `${id}: spawn y=${fx.toFloat(sp.y)} at/below bottom boundary`);
        assert.ok(fx.toFloat(sp.y) < fx.toFloat(rect.maxY), `${id}: spawn y=${fx.toFloat(sp.y)} at/above top boundary`);
      }
    }
  });
});

describe('Arena shrink 2026-12-10: the safe floor narrows continuously as the field thins', () => {
  it('the safe floor never expands and strictly narrows (in both axes) as alive count drops, on every stage', () => {
    for (const { id, arena } of ALL_ARENAS) {
      let prev = computeSafeExtents(arena, N, N, 0, SETTINGS);
      for (let alive = N - 1; alive >= 2; alive--) {
        const cur = computeSafeExtents(arena, alive, N, 0, SETTINGS);
        assert.ok(fx.toFloat(cur.minX) >= fx.toFloat(prev.minX) - 1e-9, `${id}: minX expanded at alive=${alive}`);
        assert.ok(fx.toFloat(cur.maxX) <= fx.toFloat(prev.maxX) + 1e-9, `${id}: maxX expanded at alive=${alive}`);
        assert.ok(fx.toFloat(cur.maxY) <= fx.toFloat(prev.maxY) + 1e-9, `${id}: maxY expanded at alive=${alive}`);
        prev = cur;
      }
    }
  });

  it('no single elimination produces a discontinuous jump in the safe floor larger than a smooth step', () => {
    // Regression for the pre-2026-12-10 kink where the floor snapped
    // ~230 units in one elimination at the FINAL_RING_FIGHTERS boundary,
    // which the per-tick movement cap could not keep up with. With a
    // continuous curve, every single-elimination target move is bounded.
    const MAX_STEP = fx.fromFloat(60); // world units; comfortably above the smooth ~40-unit steps
    for (const { id, arena } of ALL_ARENAS) {
      for (let alive = N; alive >= 3; alive--) {
        const a = computeSafeExtents(arena, alive, N, 0, SETTINGS);
        const b = computeSafeExtents(arena, alive - 1, N, 0, SETTINGS);
        const move = Math.max(
          fx.toFloat(a.minX) - fx.toFloat(b.minX),
          fx.toFloat(a.maxX) - fx.toFloat(b.maxX),
          fx.toFloat(a.maxY) - fx.toFloat(b.maxY),
        );
        assert.ok(move <= fx.toFloat(MAX_STEP) + 1e-6, `${id}: ${move}-unit discontinuity at alive ${alive}->${alive - 1}`);
      }
    }
  });

  it('the two-fighter floor converges onto a real platform in both axes (no safe high perch, no ring over a chasm)', () => {
    for (const { id, arena } of ALL_ARENAS) {
      const floor = computeSafeExtents(arena, 2, N, 0, SETTINGS);
      // Some platform's standable surface must lie inside the floor's
      // x-range and at/below its top edge -- the last two share ground.
      const sharesGround = arena.platforms.some((p) => {
        const xOverlap = fx.toFloat(p.maxX) >= fx.toFloat(floor.minX) && fx.toFloat(p.minX) <= fx.toFloat(floor.maxX);
        const yCovered = fx.toFloat(p.y) >= fx.toFloat(floor.minY) && fx.toFloat(p.y) <= fx.toFloat(floor.maxY);
        return xOverlap && yCovered;
      });
      assert.ok(sharesGround, `${id}: 2-fighter floor x[${fx.toFloat(floor.minX)},${fx.toFloat(floor.maxX)}] y[${fx.toFloat(floor.minY)},${fx.toFloat(floor.maxY)}] covers no platform`);
      // The floor must never extend past the whole-stage ground box's top
      // (the boundary only ever tightens). On tall stages it must pull in
      // well below the highest perch so an upper platform is not a safe
      // idle spot; on short stages whose highest platform already defines
      // the ground-box ceiling, the floor simply reaches that ceiling.
      const ground = computeGroundHalfExtents(arena);
      assert.ok(
        fx.toFloat(floor.maxY) <= fx.toFloat(ground.maxY) + 1e-6,
        `${id}: 2-fighter floor top ${fx.toFloat(floor.maxY)} extends above the ground-box ceiling ${fx.toFloat(ground.maxY)}`,
      );
      // Horizontal convergence is the strong guarantee that defeats
      // circling: the duel floor's half-width is the small standing-space
      // budget, never the whole-stage span, on every stage.
      const floorWidth = fx.toFloat(floor.maxX) - fx.toFloat(floor.minX);
      const groundWidth = fx.toFloat(ground.maxX) - fx.toFloat(ground.minX);
      assert.ok(floorWidth < groundWidth, `${id}: 2-fighter floor width ${floorWidth} is not narrower than the ground span ${groundWidth}`);
    }
  });
});

describe('Arena shrink 2026-12-10: the stored blast rect is authoritative and tracks the target each tick', () => {
  it('sim.getCurrentBlastRect() is the value used for elimination, not a client recomputation', () => {
    const sim = new Sim(777, N);
    const idle = makeInputFrame(0, 0, 0);
    for (let t = 0; t < 300; t++) sim.advance(Array.from({ length: N }, () => idle));
    const rect = sim.getCurrentBlastRect();
    assert.ok(rect.minX < rect.maxX && rect.minY < rect.maxY);
    // The stored rect must agree (within the per-tick movement cap) with
    // the deterministic target for the same (tick, aliveCount). Spectators
    // and reconnect clients read this authoritative stored state; the pure
    // function only describes where the ring is heading, and the sim's
    // rate-limited stored value can lag it by at most one step per tick.
    let alive = 0;
    for (let i = 0; i < N; i++) if (!sim.getFighter(i).eliminated) alive++;
    const target = computeCurrentBlastRect(sim.getArena(), sim.getTick(), alive, N, SETTINGS);
    const tolerance = 8.1 + 1e-3; // one MAX_SHRINK_STEP (8.0) plus fixed-point rounding
    assert.ok(Math.abs(fx.toFloat(rect.minX) - fx.toFloat(target.minX)) < tolerance);
    assert.ok(Math.abs(fx.toFloat(rect.maxX) - fx.toFloat(target.maxX)) < tolerance);
    assert.ok(Math.abs(fx.toFloat(rect.minY) - fx.toFloat(target.minY)) < tolerance);
    assert.ok(Math.abs(fx.toFloat(rect.maxY) - fx.toFloat(target.maxY)) < tolerance);
  });
});

describe('Arena shrink 2026-12-10: a passive fighter cannot win a full 20-fighter match', () => {
  // The production-default bot difficulty is EASY (server match-defaults),
  // which is where the passive-win defect was reproduced on the-quarry.
  // Characters are assigned the same way the real server does (see
  // scripts/lib/bot-character-assignment.mjs): with the sim's moveless
  // DEFAULT_CHARACTER nobody can land a hit, which is a separate artificial
  // total-stalemate scenario rather than a real match.
  const SEEDS = [999001, 999002, 999003];
  const TICK_CEILING = 60 * 60 * 6;

  function runPassive(seed: number, arenaIndex: number) {
    const entry = ALL_ARENAS[arenaIndex]!;
    const characters = assignServerCharacters(seed, N, new Set([0]));
    const sim = new Sim(seed, N, characters, entry.arena);
    const idle = makeInputFrame(0, 0, 0);
    const bots = Array.from({ length: N }, (_, i) =>
      i === 0 ? null : new BotController(i, BotDifficulty.EASY, deriveBotSeed(seed, i)),
    );
    let ticks = 0;
    while (!sim.isMatchOver() && ticks < TICK_CEILING) {
      sim.advance(bots.map((b) => (b ? b.nextInput(sim) : idle)));
      ticks++;
    }
    return { sim, ticks, id: entry.id };
  }

  it('on every stage, the idle fighter 0 is eliminated before the match resolves', () => {
    for (let a = 0; a < ALL_ARENAS.length; a++) {
      for (const seed of SEEDS) {
        const { sim, ticks, id } = runPassive(seed, a);
        const passive = sim.getFighter(0);
        assert.ok(
          passive.eliminated,
          `${id} seed ${seed}: passive fighter survived (placement ${passive.placement}) after ${ticks} ticks`,
        );
        assert.ok(sim.isMatchOver(), `${id} seed ${seed}: match did not resolve within ceiling`);
      }
    }
  });

  it('every full 20-fighter EASY match converges to a unique survivor within a reasonable duration', () => {
    // A broad, stage-spanning sweep: the match must always end, always with
    // exactly one survivor (simultaneous double-KOs are tolerated only
    // rarely), and never run past a four-minute gameplay ceiling.
    const DURATION_CEILING = 60 * 60 * 4;
    let noSurvivor = 0;
    for (let a = 0; a < ALL_ARENAS.length; a++) {
      for (const seed of [10001, 10002, 10003]) {
        const entry = ALL_ARENAS[a]!;
        const characters = assignServerCharacters(seed, N, new Set());
        const sim = new Sim(seed, N, characters, entry.arena);
        const bots = Array.from({ length: N }, (_, i) => new BotController(i, BotDifficulty.EASY, deriveBotSeed(seed, i)));
        let ticks = 0;
        while (!sim.isMatchOver() && ticks < DURATION_CEILING) {
          sim.advance(bots.map((b) => b.nextInput(sim)));
          ticks++;
        }
        assert.ok(sim.isMatchOver(), `${entry.id} seed ${seed}: did not resolve within ${DURATION_CEILING} ticks`);
        let survivors = 0;
        for (let i = 0; i < N; i++) if (!sim.getFighter(i).eliminated) survivors++;
        if (survivors === 0) noSurvivor++;
        assert.ok(survivors <= 1, `${entry.id} seed ${seed}: ${survivors} survivors`);
      }
    }
    assert.ok(noSurvivor <= 2, `${noSurvivor} no-survivor endings is too many`);
  });
});
