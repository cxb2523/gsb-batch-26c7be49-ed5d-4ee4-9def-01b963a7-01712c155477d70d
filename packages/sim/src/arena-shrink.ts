// Deterministic arena-shrink schedule (owner decision 2026-09-07: default
// battle-royale mode needs the blast zone to close in as the field thins,
// so surviving fighters are forced together instead of idling in a huge
// arena). Pure function of (tick, aliveCount, N, arena, settings) — no
// wall-clock time, no client-local randomness — so it is fully replayable
// and its *result* is stored back into sim state each tick (see
// CURRENT_BLAST_* words in sim.ts) so save/load carries it exactly, rather
// than being a rendering-only effect recomputed from scratch by a client.
//
// REVISED 2026-09-09 (see wiki "Arena Collapse Cascade: Why Matches End
// With Nobody Left 2026-09-09" and "Arena Shrink Rework: Fighting Decides
// Matches 2026-09-09"). Two real defects were found by playing production:
//
// 1. The final shrink target was a hand-picked fraction (0.55) of each
//    arena's *initial* blast half-extents, with no relationship to where
//    that arena's platforms actually are. On battle-royale-20 and
//    the-undercroft this put the closed boundary inside solid, visibly
//    drawn standing ground. Fixed in two parts, both derived from the
//    arena's own geometry rather than hand-picked per stage:
//      a) computeGroundHalfExtents() reads the bounding box of every
//         platform in the arena. While most of the field is still alive
//         the boundary is clamped to never close tighter than that box
//         (plus STANDING_MARGIN) -- ground is never swept.
//      b) As the field thins, that floor is allowed to relax toward
//         computeMinFinalHalfExtents(), a floor sized only from
//         SPACE_PER_FIGHTER * FINAL_RING_FIGHTERS -- i.e. "how much room
//         does a final few need to stand", not a stage-specific number.
//         The interpolation between (a) and (b) is driven by *current
//         alive count*, so final ring size and roster size are the one
//         formula, and a full field is never squeezed into a small-ring
//         space meant for the endgame.
// 2. `aliveT = eliminated / (N - 1)` fed on its own output: eliminations
//    accelerated the shrink that produces eliminations, so 10 deaths out
//    of 20 alone already closed the boundary halfway regardless of the
//    clock. Fixed by damping: the alive-driven term is capped at
//    ALIVE_TERM_CAP and grows with sqrt(rawAliveT), so it can never alone
//    reach full closure -- only the tick-driven clock term can finish the
//    job. This keeps the *reason* the term exists (don't let two
//    survivors idle in a huge arena forever) without letting it feed a
//    runaway loop. Note this remains a *driver of tightness*, separate
//    from the population-based floor in (1b) which is a *limit on how
//    tight tightness is allowed to go* -- the floor can never itself
//    cause an elimination, it only permits the schedule to close further
//    once fewer fighters need the room.
//
// REVISED 2026-12-10 (endgame-resolution pass, see the inline comments and
// packages/sim/test/arena-shrink.test.ts's "2026-12-10" describe blocks):
// the safe floor is now one continuous smoothstep path from the full ground
// box (full roster) to a fixed two-fighter duel floor on the single
// convergence platform, converging in BOTH axes (the old version never
// contracted vertically and had a hard discontinuity at FINAL_RING_FIGHTERS,
// which let a passive fighter idle on a high perch and win). The edge-wise
// interpolation in computeCurrentBlastRect reaches that floor exactly at
// full closure; ALIVE_TERM_CAP is 0.98 so eliminations still cannot complete
// the closure on their own (the clock alone reaches progress 1.0); and
// sim.ts makes the lethal backstop decay with the endgame population so an
// idle fighter outside the converging ring is eliminated.
import type { Fixed } from './math/fixed.ts';
import * as fx from './math/fixed.ts';
import type { ArenaData } from './arena/types.ts';
import type { MatchSettings } from './match-settings.ts';

export interface BlastRect {
  minX: Fixed;
  maxX: Fixed;
  minY: Fixed;
  maxY: Fixed;
}

/** Cap on how much of shrink `progress` the elimination-driven term can
 * contribute on its own, independent of the clock. Even if every fighter
 * but one were eliminated on tick 0, the alive-driven term alone can
 * only push the ring this fraction of the way toward the fully-closed
 * target -- full closure (progress 1.0) still requires the tick clock to
 * advance. This is what stops the cascade: the term can never feed
 * itself all the way to 1.0, and the clock remains the single thing that
 * can finish the closure, exactly as the match design requires.
 *
 * REVISED 2026-12-10 (endgame-resolution pass): raised from 0.6 to 0.98.
 * At 0.6 a field that fought its way down to its last two survivors still
 * got a ring only ~54% closed, because the damped alive term is
 * rawAliveT^2 * cap and rawAliveT for 18/19 eliminated is ~0.947. With
 * the safe-extents floor now converging onto the single endgame platform
 * in both axes, the ring needs to reach roughly 70-95% closure just to
 * pull its edges in past the tall stages' upper perches and side ledges
 * and shrink its span down onto the convergence platform footprint
 * (measured across the shipped arenas) -- a low cap could never get there
 * on eliminations, so a passive fighter idling on an upper platform stayed
 * inside a still-loose ring and could win without acting (reproduced on
 * the-quarry and the-foundry at production EASY difficulty). At 0.98 the
 * alive term reaches ~0.93 for a final duel -- enough to pull the ring in
 * past every perch/ledge and force the last fighters onto the shared
 * convergence platform -- while still leaving a real residual of closure,
 * and therefore full closure itself (progress 1.0), owned solely by the
 * clock: no number of eliminations can ever complete the closure on its
 * own, and a fresh match's ring still begins wide. The squared damping
 * means the first several eliminations barely move progress regardless of
 * the cap, so the opening-game "a full field is never squeezed" behaviour
 * is unchanged. */
const ALIVE_TERM_CAP: Fixed = fx.fromFloat(0.98);

/** World-unit margin kept between a platform's outer edge (or its
 * y-level, for the vertical check) and the boundary that protects it --
 * the boundary stops just outside standing ground, not flush against it,
 * so there is a moment to see and react rather than a razor's edge.
 * Roughly two hurtbox-widths (placeholder hurtboxWidth/2 = 8). */
const STANDING_MARGIN: Fixed = fx.fromInt(20);

/** MEASURED 2026-09-11 (see wiki "Low-Percent Knockouts and Stage Blast
 * Zones 2026-09-11"): a flat 20-unit STANDING_MARGIN meant the *actual*
 * in-sim boundary while the whole field is alive is only 20 units past
 * the platform bounding box on every stage, regardless of stage size --
 * far tighter than each arena file's own authored blastMinX/blastMaxX
 * (60-140 units past ground on these stages), because computeSafeExtents
 * clamps the live boundary to computeGroundHalfExtents(), not to the
 * arena's own wider blast rectangle, whenever the whole field is alive
 * (t=1). Combined with the human-survival fix placing low fighter
 * indices at the *outer* edge of each stage's spawn spread -- right next
 * to the platform edge on stages without a chasm to keep them away from
 * (Colosseum, Spire, Foundry, Atoll islands) -- this left as little as
 * ~40 units between a fresh spawn and the live boundary on The Foundry's
 * outer chambers, closer than on any other stage. A real early hit could
 * cross that in under a second even heavily dampened by
 * EARLY_MATCH_KB_DAMPENER. Fix: size the margin as a fraction of the
 * ground box's own half-extent (proportional to stage size, not a fixed
 * number), floored at the old 20 so small/narrow stages don't regress.
 *
 * REVISED-AND-REVERTED 2026-09-15 (match-pacing pass): tried 0.08 -> 0.03
 * to shave median battle-royale-20 length toward the ~100s target. Reverted:
 * packages/content/test/spawn-clearance.test.ts caught it immediately --
 * the-foundry's spawn slots dropped below the required 1.15x horizontal-arc
 * clearance factor, i.e. this margin *is* load-bearing for the
 * low-percent-knockout fix (wiki "Low-Percent Knockouts and Stage Blast
 * Zones 2026-09-11") and shrinking it reintroduces that exact bug on at
 * least one stage. Left at the original 0.08; match length was brought
 * down via SPACE_PER_FIGHTER/FINAL_RING_FIGHTERS below instead, which
 * only affect the late-match endgame ring, not spawn-time clearance. */
const STANDING_MARGIN_FRACTION: Fixed = fx.fromFloat(0.08);

function proportionalMargin(halfExtent: Fixed): Fixed {
  const scaled = fx.mul(halfExtent, STANDING_MARGIN_FRACTION);
  return fxMaxNum(STANDING_MARGIN, scaled);
}

/** How much horizontal room one standing fighter needs, used only to
 * size the *final* ring floor from roster size — never hand-picked per
 * stage. Roughly a fighter's hurtbox width (16) plus enough gap either
 * side to swing (~2x hurtbox), rounded.
 *
 * REVISED 2026-09-15 (match-pacing pass): 40 -> 30. Smaller final-ring
 * floor per fighter converges the endgame a little faster, trimming the
 * long tail of matches that lasted into the 150-200s range. */
const SPACE_PER_FIGHTER: Fixed = fx.fromInt(30);

/** How many survivors define the start of the "endgame" band. The
 * population-driven safe-floor curve (computeSafeExtents) and the sim's
 * population-aware lethal-backstop decay (ringHardMargin) both begin
 * treating the match as an endgame once the alive count reaches this many.
 * A fighter-count constant, not a stage constant -- it applies identically
 * to every arena. Exported so the sim's ringHardMargin uses the same band
 * instead of a duplicated magic number. */
export const FINAL_RING_FIGHTERS = 4;

function lerp(a: Fixed, b: Fixed, t: Fixed): Fixed {
  return fx.add(a, fx.mul(fx.sub(b, a), t));
}

function fxMinNum(a: Fixed, b: Fixed): Fixed {
  return (a as number) < (b as number) ? a : b;
}
function fxMaxNum(a: Fixed, b: Fixed): Fixed {
  return (a as number) > (b as number) ? a : b;
}

/** progress in [0, ONE]: the maximum of a tick-driven "hazard storm" clock
 * and a damped, capped alive-count-driven closing ring. Monotonic in
 * tick; the alive-driven term is monotonic in eliminations too, but
 * bounded, so it cannot alone cascade to full closure. */
export function computeShrinkProgress(
  tick: number,
  aliveCount: number,
  fighterCount: number,
  settings: MatchSettings,
): Fixed {
  if (!settings.arenaShrink) return 0;
  const tickDenom = settings.shrinkFullyClosedTick > 0 ? settings.shrinkFullyClosedTick : 1;
  const tickT = fx.clamp(fx.div(fx.fromInt(Math.min(tick, tickDenom)), fx.fromInt(tickDenom)), 0, fx.ONE);
  const aliveDenom = fighterCount > 1 ? fighterCount - 1 : 1;
  const eliminated = fighterCount - aliveCount;
  const rawAliveT = fx.clamp(fx.div(fx.fromInt(Math.min(eliminated, aliveDenom)), fx.fromInt(aliveDenom)), 0, fx.ONE);
  // Squared, not sqrt: this must damp small elimination counts *down*
  // relative to the old linear term (early kills barely move it) while
  // still climbing to the cap for a badly-thinned field, not amplify
  // small inputs the way a sqrt curve would. Previously tried sqrt() here
  // and it regressed the EASY-difficulty novice-survival floor in
  // bot.test.ts by making the very first few eliminations push progress
  // (and therefore hazard frequency, via trySpawnHazard's own call to
  // this function) higher than the pre-rework linear term did.
  const dampedAliveT = fx.mul(fx.mul(rawAliveT, rawAliveT), ALIVE_TERM_CAP);
  return fxMaxNum(tickT, dampedAliveT);
}

/** Bounding box of every platform in the arena ('solid' and
 * 'pass-through' alike -- a player can stand on either), plus
 * STANDING_MARGIN. This is "the ground", read from the arena's own data,
 * not a per-stage constant. */
export function computeGroundHalfExtents(arena: ArenaData): BlastRect {
  const platforms = arena.platforms;
  const first = platforms[0];
  let minX = first ? first.minX : arena.blastMinX;
  let maxX = first ? first.maxX : arena.blastMaxX;
  let minY = first ? first.y : arena.blastMinY;
  let maxY = first ? first.y : arena.blastMaxY;
  for (const p of platforms) {
    if ((p.minX as number) < (minX as number)) minX = p.minX;
    if ((p.maxX as number) > (maxX as number)) maxX = p.maxX;
    if ((p.y as number) < (minY as number)) minY = p.y;
    if ((p.y as number) > (maxY as number)) maxY = p.y;
  }
  const halfW = fx.div(fx.sub(maxX, minX), fx.fromInt(2));
  const halfH = fx.div(fx.sub(maxY, minY), fx.fromInt(2));
  const marginX = proportionalMargin(halfW);
  const marginY = proportionalMargin(halfH);
  return {
    minX: fx.sub(minX, marginX),
    maxX: fx.add(maxX, marginX),
    minY: fx.sub(minY, marginY),
    maxY: fx.add(maxY, marginY),
  };
}

/** Finds the single platform (any kind) that a fully-closed endgame ring
 * should converge on: the one whose x-range actually contains the
 * arena's geometric centre, or -- if none does, e.g. a stage with a gap
 * or a wall straddling the centre line -- the platform whose centre is
 * closest to it. `computeGroundHalfExtents`'s bounding box treats every
 * platform as one contiguous span, which is wrong for stages with a
 * chasm (The Undercroft) or dividing walls (The Foundry): the final ring
 * must never be wider than the one platform survivors can actually stand
 * on together, or two survivors on opposite sides of an unwalkable gap
 * both read as "safe" without ever being forced to fight. */
function findConvergencePlatform(arena: ArenaData): { minX: Fixed; maxX: Fixed; y: Fixed } {
  const centerX = fx.div(fx.add(arena.blastMaxX, arena.blastMinX), fx.fromInt(2));
  const platforms = arena.platforms;
  if (platforms.length === 0) return { minX: arena.blastMinX, maxX: arena.blastMaxX, y: arena.blastMinY };
  const cx = centerX as number;
  for (const p of platforms) {
    if ((p.minX as number) <= cx && cx <= (p.maxX as number)) return { minX: p.minX, maxX: p.maxX, y: p.y };
  }
  let best = platforms[0]!;
  let bestDist = Infinity;
  for (const p of platforms) {
    const mid = ((p.minX as number) + (p.maxX as number)) / 2;
    const dist = Math.abs(mid - cx);
    if (dist < bestDist) {
      bestDist = dist;
      best = p;
    }
  }
  return { minX: best.minX, maxX: best.maxX, y: best.y };
}

/** Headroom the fully-closed ring keeps above the convergence platform's
 * own surface: enough for a standing fighter's hurtbox plus a small
 * reaction gap, so the closed ring lands *on* the final piece of ground
 * rather than clipping through it. Same role as STANDING_MARGIN for the
 * full-field floor, but sized vertically from a fighter rather than as a
 * fraction of the (much taller) whole-stage ground box -- the whole point
 * of the endgame ring is to stop covering perches far above the final
 * platform. */
const FINAL_RING_VERTICAL_MARGIN: Fixed = fx.fromInt(40);

/** The floor the boundary must never cross once the field is down to
 * FINAL_RING_FIGHTERS or fewer: enough width for that many fighters to
 * stand side by side, centred on the arena's own centre -- but never
 * wider than the single platform that centre sits on (see
 * findConvergencePlatform), so the ring can never span a chasm or a
 * dividing wall and give survivors on both sides false safety without
 * ever sharing standable ground.
 *
 * VERTICAL CONVERGENCE (2026-12-10 endgame-resolution pass): the top edge
 * used to stay pinned to the whole-stage ground box's ceiling for the
 * whole match. On tall stages that left every high perch permanently
 * inside even the fully-closed ring -- a passive fighter knocked onto an
 * upper platform could stand there doing nothing and win while the last
 * active survivor got eliminated below (reproduced on the-quarry at
 * production EASY difficulty). The closed ring now also contracts
 * vertically onto the convergence platform's own surface plus a small
 * standing margin, so "the last two share one piece of ground" applies
 * in both axes and there is no safe perch to idle on. The bottom edge is
 * deliberately left at the ground box: squeezing below the main floor
 * would sweep fighters standing on ordinary ground and gains nothing,
 * since every standable surface is at or above it. */
function computeMinFinalHalfExtents(arena: ArenaData, ground: BlastRect, ringFighters: number): BlastRect {
  const centerX = fx.div(fx.add(arena.blastMaxX, arena.blastMinX), fx.fromInt(2));
  const desiredHalfW = fx.div(fx.mul(fx.fromInt(ringFighters), SPACE_PER_FIGHTER), fx.fromInt(2));
  const platform = findConvergencePlatform(arena);
  // Half-width of the convergence platform itself (no STANDING_MARGIN --
  // that margin is for keeping the boundary clear of ground while the
  // whole field is alive; here the ring is deliberately meant to close
  // down onto exactly what a platform offers, not slightly beyond it).
  const platformHalfW = fx.div(fx.sub(platform.maxX, platform.minX), fx.fromInt(2));
  const minHalfW = fxMinNum(desiredHalfW, platformHalfW);
  // Never extend past the whole-stage ground box in either axis: on stages
  // whose convergence platform sits above the main floor (the-undercroft's
  // bridge, the-atoll's centre island) platform.y + margin could otherwise
  // land above ground.maxY, which would make the interpolated ceiling
  // *rise* as the field thins instead of only ever tightening.
  const finalMaxY = fxMinNum(fx.add(platform.y, FINAL_RING_VERTICAL_MARGIN), ground.maxY);
  return {
    minX: fx.sub(centerX, minHalfW),
    maxX: fx.add(centerX, minHalfW),
    minY: ground.minY,
    maxY: finalMaxY,
  };
}

/** The extents the blast rectangle is never allowed to shrink inside of
 * right now, for this alive count: the full ground box while the whole
 * field is alive, relaxing *continuously* toward the two-fighter duel
 * floor (computeMinFinalHalfExtents, sized for exactly two) as the field
 * thins. One interpolation over one interval -- fighterCount down to 2 --
 * in both axes, so:
 *
 *   - at alive == fighterCount the floor is exactly the ground box and no
 *     standable platform (nor any full-field spawn) can ever be swept;
 *   - every elimination narrows it a little and it never expands again;
 *   - at alive == 2 it is the duel-sized rectangle on the single
 *     convergence platform, so the last two cannot keep circling on
 *     separate ground or on a high perch outside the ring.
 *
 * CONTINUITY REWORK 2026-12-10: the previous formula interpolated only
 * over [fighterCount, FINAL_RING_FIGHTERS] against a floor sized for the
 * *current* alive count. That produced a hard discontinuity at the
 * FINAL_RING_FIGHTERS boundary (the-quarry: safe width 578 at five alive
 * snapping to 120 at four, ~230 units in a single elimination), which the
 * sim's per-tick MAX_SHRINK_STEP movement cap then needed many seconds to
 * chase -- long enough that a passive fighter parked on an upper platform
 * could still be inside the lagging, stored ring when the last active
 * fighter died and win without acting (reproduced on the-quarry at
 * production EASY difficulty). Sizing the endpoint for the final two once
 * and interpolating across the whole thinning interval removes the jump:
 * the interpolation uses a smoothstep curve with a bounded slope at both
 * ends, so the largest single-elimination target move is one small, even
 * step the movement cap tracks within a fraction of a second, while the
 * curve still holds the floor essentially at the ground box through the
 * first several eliminations (novice-survival protection is unchanged
 * early). */
export function computeSafeExtents(
  arena: ArenaData,
  aliveCount: number,
  fighterCount: number,
  tick = 0,
  settings: MatchSettings | null = null,
): BlastRect {
  const ground = computeGroundHalfExtents(arena);
  // Fixed endpoint: the floor a final duel needs. Sizing it once (rather
  // than re-sizing for the current alive count) is what makes the
  // interpolation a single continuous path with no kink at the old
  // FINAL_RING_FIGHTERS boundary.
  const minFinal = computeMinFinalHalfExtents(arena, ground, 2);
  // One thinning interval: full roster (t=1, full ground box) down to the
  // last two (t=0, duel floor). Small lobbies use the same shape over
  // their shorter interval, so a 3-player match still ends on ground
  // smaller than its roster -- never "the whole lobby is permanently
  // safe".
  const denom = fighterCount > 2 ? fighterCount - 2 : 1;
  const clampedAlive = Math.max(0, Math.min(aliveCount - 2, denom));
  // Smoothstep (3f^2 - 2f^3), not the older f^1/4 curve. Both hold the
  // floor at essentially the full ground box for the first several
  // eliminations (a passive/novice near an original spawn stays protected
  // in the opening minutes; see bot.test.ts's EASY novice-survival test),
  // but smoothstep has a *bounded slope at both ends*: its first
  // derivative is zero at f=0 and f=1, so no single elimination can move
  // the floor by more than one even, smooth step (~40 world units on the
  // widest stage, which the sim's MAX_SHRINK_STEP movement cap absorbs in
  // a fraction of a second). The f^1/4 curve had an infinite derivative at
  // f=0, so its final 3->2 elimination still snapped the floor by over 200
  // units -- the exact discontinuity this rework exists to remove.
  const frac = fx.div(fx.fromInt(clampedAlive), fx.fromInt(denom));
  const threeF2 = fx.mul(fx.fromInt(3), fx.mul(frac, frac));
  const twoF3 = fx.mul(fx.fromInt(2), fx.mul(frac, fx.mul(frac, frac)));
  let t = fx.sub(threeF2, twoF3);

  // Absolute stalemate override: the population curve above guarantees the
  // whole field its ground while the roster is full, so a match where
  // nobody is ever eliminated (no combat at all) would otherwise keep that
  // protection forever and never resolve. Once the ordinary clock schedule
  // has reached full closure the remaining protection is allowed to relax
  // on the clock alone over STALEMATE_OVERRIDE_RELAX_TICKS, so every match
  // provably ends even in the total-stalemate case. Starting exactly at
  // shrinkFullyClosedTick -- not earlier -- means ordinary play (and the
  // full-roster "ground is never swept" invariant, which the existing
  // tests sweep through the whole schedule) is untouched: the override can
  // only begin relaxing the instant the clock term itself hits full
  // closure. Tracking shrinkFullyClosedTick directly also keeps fast test
  // configs (a deliberately tiny shrinkFullyClosedTick) fast, instead of
  // pinning the override to an unrelated absolute wall-clock floor.
  const STALEMATE_OVERRIDE_RELAX_TICKS = 60 * 60 * 2; // 2 minutes to fully relax
  if (settings) {
    const staleTick = settings.shrinkFullyClosedTick;
    const timeT = fx.clamp(
      fx.sub(fx.ONE, fx.div(fx.fromInt(Math.max(0, tick - staleTick)), fx.fromInt(STALEMATE_OVERRIDE_RELAX_TICKS))),
      0,
      fx.ONE,
    );
    t = fx.min(t, timeT);
  }
  return {
    minX: lerp(minFinal.minX, ground.minX, t),
    maxX: lerp(minFinal.maxX, ground.maxX, t),
    minY: lerp(minFinal.minY, ground.minY, t),
    maxY: lerp(minFinal.maxY, ground.maxY, t),
  };
}

export function computeCurrentBlastRect(
  arena: ArenaData,
  tick: number,
  aliveCount: number,
  fighterCount: number,
  settings: MatchSettings,
): BlastRect {
  const progress = computeShrinkProgress(tick, aliveCount, fighterCount, settings);

  const safe = computeSafeExtents(arena, aliveCount, fighterCount, tick, settings);
  // Interpolate each edge directly from the arena's authored blast edge
  // (progress 0, the wide starting rectangle) toward the population-aware
  // safe floor for the current alive count (progress 1). Edge-wise lerps
  // (rather than shrinking half-extents about one fixed centre) reach the
  // safe floor *exactly* at full closure even though the authored blast
  // rectangle and the ground-derived floor have different centres and
  // aspect ratios, and they keep the ring monotonically inside its prior
  // self as progress rises. The safe floor is the tightest the ring is ever
  // allowed to get for who is still alive, so interpolating onto it needs no
  // extra clamp: progress is always in [0,1] and the floor is inside the
  // authored blast rectangle on every axis.
  return {
    minX: lerp(arena.blastMinX, safe.minX, progress),
    maxX: lerp(arena.blastMaxX, safe.maxX, progress),
    minY: lerp(arena.blastMinY, safe.minY, progress),
    maxY: lerp(arena.blastMaxY, safe.maxY, progress),
  };
}
