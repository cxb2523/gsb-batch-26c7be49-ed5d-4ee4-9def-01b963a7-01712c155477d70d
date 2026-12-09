import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from '../../three/binds';
import {
  buildPistolReloadPlans,
  buildReloadPlans,
  buildSmgReloadPlans,
  magStateAt,
  type HandPose,
  type ReloadPlan,
} from './reload-anim';
import {
  checkpointForTime,
  createTubeReload,
  resolveStagedResume,
  stepTubeReload,
  TUBE_TIMING,
  type TubeReloadState,
} from './reload-stage';

const pose = (x: number, y: number, z: number): HandPose => ({
  p: new Vector3(x, y, z),
  q: new Quaternion(),
});

const rig = {
  rest: pose(-0.04, -0.08, -0.2),
  grip: pose(-0.03, -0.12, -0.07),
  handle: pose(-0.05, -0.01, -0.07),
  well: new Vector3(0, -0.02, -0.066),
  magAxis: new Vector3(0, -1, 0),
  magPull: 0.07,
  magRake: 0.2,
  left: new Vector3(-1, 0, 0),
  pouch: new Vector3(-0.15, -0.4, 0.1),
  rackTravel: 0.055,
  showWell: [-0.05, 0.08, 0, 0.2, 0.1, -0.6],
  showLeft: [0.01, 0.02, 0, 0.1, 0.2, 0.3],
  down: new Vector3(0.5, -0.85, 0).normalize(),
};

const plans = buildReloadPlans(rig);
const pistolPlans = buildPistolReloadPlans(rig);
const smgPlans = buildSmgReloadPlans(rig);
const allBoxPlans: ReadonlyArray<{ name: string; plan: ReloadPlan }> = [
  { name: 'rifle-tactical', plan: plans.tactical },
  { name: 'rifle-empty', plan: plans.empty },
  { name: 'pistol-tactical', plan: pistolPlans.tactical },
  { name: 'pistol-empty', plan: pistolPlans.empty },
  { name: 'smg-tactical', plan: smgPlans.tactical },
  { name: 'smg-empty', plan: smgPlans.empty },
];

/**
 * Frame driver that mirrors `create.ts`'s box reload cue/flag contract: each cue fires at most
 * once per flag map, and a resumed segment starts with exactly the `prefired` set resolved by
 * `resolveStagedResume` (the interrupted segment's flags are discarded with its reload object).
 */
function driveBoxSegment(
  plan: ReloadPlan,
  startT: number,
  endT: number,
  dt: number,
  flags: Record<string, number>,
  events: string[],
): number {
  let t = startT;
  const cue = (phase: string, at: number): void => {
    if (t < at || flags[phase] !== undefined) return;
    flags[phase] = 1;
    events.push(phase);
  };
  while (t < endT - 1e-12) {
    t = Math.min(endT, t + dt);
    for (const camCue of plan.camCues) {
      const key = `cam_${camCue.id}`;
      if (t >= camCue.t && flags[key] === undefined) {
        flags[key] = 1;
        events.push(key);
      }
    }
    cue('magout', plan.cues.magout);
    if (t >= plan.fresh && flags['fresh'] === undefined) {
      flags['fresh'] = 1;
      events.push('fresh');
    }
    cue('magin', plan.cues.magin);
    if (t >= plan.cues.tap && flags['tap'] === undefined) {
      flags['tap'] = 1;
      events.push('tap');
    }
    if (plan.cues.bolt !== undefined) cue('bolt', plan.cues.bolt);
  }
  return t;
}

function countEvents(events: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const event of events) counts[event] = (counts[event] ?? 0) + 1;
  return counts;
}

/** Advance a tube state with the caller's ammo bookkeeping; returns the settled counts. */
function runTubeToEnd(
  state: TubeReloadState,
  initial: { ammo: number; reserve: number; magSize: number; dt?: number; maxFrames?: number },
  onFrame?: (frame: number, state: TubeReloadState) => void,
): { ammo: number; reserve: number; seated: number; pumps: number; done: boolean; frames: number } {
  let ammo = initial.ammo;
  let reserve = initial.reserve;
  const dt = initial.dt ?? 0.016;
  const maxFrames = initial.maxFrames ?? 5000;
  let seated = 0;
  let pumps = 0;
  let done = false;
  let frames = 0;
  for (; frames < maxFrames && !done; frames += 1) {
    onFrame?.(frames, state);
    const result = stepTubeReload(state, dt, ammo, initial.magSize, reserve);
    if (result.seatedShell) {
      ammo += 1;
      reserve -= 1;
      seated += 1;
    }
    if (result.pumpedChamber) pumps += 1;
    done = result.done;
  }
  return { ammo, reserve, seated, pumps, done, frames };
}

describe('staged box/pistol reload checkpoints', () => {
  it('saves mag_out and mag_in checkpoints on empty reload and skips completed phases on resume', () => {
    const plan = plans.empty;
    expect(checkpointForTime(plan, plan.cues.magout - 0.05, true)).toBe('none');
    expect(checkpointForTime(plan, plan.cues.magout + 0.05, true)).toBe('mag_out');
    expect(checkpointForTime(plan, plan.cues.magin + 0.02, true)).toBe('mag_in');
    expect(checkpointForTime(plan, (plan.cues.bolt ?? plan.T) + 0.02, true)).toBe('none');

    const resumeMagOut = resolveStagedResume(plan, 'mag_out', true);
    expect(resumeMagOut.startTime).toBeGreaterThan(plan.cues.magout);
    expect(resumeMagOut.startTime).toBeLessThan(plan.cues.magin);
    expect(resumeMagOut.prefired['magout']).toBe(1);
    expect(resumeMagOut.prefired['magin']).toBeUndefined();

    const resumeMagIn = resolveStagedResume(plan, 'mag_in', true);
    expect(resumeMagIn.startTime).toBeGreaterThan(plan.cues.tap);
    expect(resumeMagIn.startTime).toBeLessThan(plan.cues.bolt!);
    expect(resumeMagIn.prefired['magout']).toBe(1);
    expect(resumeMagIn.prefired['magin']).toBe(1);
    expect(resumeMagIn.prefired['tap']).toBe(1);
  });

  it('completes tactical reload checkpoint immediately after magin', () => {
    const plan = plans.tactical;
    expect(checkpointForTime(plan, plan.cues.magout + 0.05, false)).toBe('mag_out');
    expect(checkpointForTime(plan, plan.cues.magin + 0.02, false)).toBe('none');
  });

  it('treats an empty plan without a bolt cue as complete at the magazine seat (AWM shared plan)', () => {
    // buildBoltActionReloadPlans returns the tactical plan for both modes: no bolt/rack.
    const boltActionEmpty = plans.tactical;
    expect(boltActionEmpty.cues.bolt).toBeUndefined();
    expect(checkpointForTime(boltActionEmpty, boltActionEmpty.cues.magin + 0.02, true)).toBe(
      'none',
    );
    expect(checkpointForTime(boltActionEmpty, boltActionEmpty.T - 0.01, true)).toBe('none');
  });

  it('never resumes into a magazine ownership state the player already saw (no drop replay)', () => {
    for (const { name, plan } of allBoxPlans) {
      for (const checkpoint of ['mag_out', 'mag_in'] as const) {
        const resume = resolveStagedResume(plan, checkpoint, true);
        const stateAtStart = magStateAt(plan, resume.startTime);
        expect(stateAtStart, `${name}/${checkpoint} must not resume in drop state`).not.toBe(
          'drop',
        );
        if (checkpoint === 'mag_out') {
          expect(stateAtStart, `${name}/mag_out must resume with the mag in hand`).toBe('hand');
        }
      }
      if (plan.cues.bolt !== undefined) {
        const resumeMagIn = resolveStagedResume(plan, 'mag_in', true);
        expect(resumeMagIn.startTime, `${name} mag_in start before bolt`).toBeLessThan(
          plan.cues.bolt,
        );
      }
    }
  });

  it('A1: empty reload interrupted after magin but before bolt resumes with the rack once, 20 identical rounds', () => {
    const plan = plans.empty;
    const signatures: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const events: string[] = [];
      const dt = [1 / 60, 0.016, 0.02][round % 3]!;
      const fraction = 0.08 + (round % 9) * 0.095; // 0.08 .. 0.84 across the magin->bolt window
      const interruptTarget = plan.cues.magin + (plan.cues.bolt! - plan.cues.magin) * fraction;
      const tInterrupt = driveBoxSegment(plan, 0, interruptTarget, dt, {}, events);
      const checkpoint = checkpointForTime(plan, tInterrupt, true, 'none');
      const resume = resolveStagedResume(plan, checkpoint, true);
      expect(checkpoint).toBe('mag_in');
      expect(resume.startTime).toBeGreaterThan(plan.cues.tap);
      expect(resume.startTime).toBeLessThan(plan.cues.bolt!);
      expect(resume.prefired['bolt']).toBeUndefined();

      // create.ts discards the first segment flags and rebuilds them from `prefired`.
      driveBoxSegment(plan, resume.startTime, plan.T, dt, { ...resume.prefired }, events);
      const counts = countEvents(events);
      expect(counts['magout'] ?? 0).toBe(1);
      expect(counts['magin'] ?? 0).toBe(1);
      expect(counts['bolt'] ?? 0).toBe(1);
      signatures.push(
        `${checkpoint}:${resume.startTime.toFixed(6)}:${counts['magout']}:${counts['magin']}:${counts['bolt']}`,
      );
    }
    // The cue settlement outcome is identical on every round even though interrupt timing varies;
    // the resume anchor is a deterministic function of the checkpoint/plan (same mag_in anchor).
    const outcomeSignature = signatures.map((s) => s.split(':').slice(2).join(':'));
    expect(new Set(outcomeSignature).size).toBe(1);
  });

  it('A1b: the same mag_in recovery contract holds for pistol and SMG empty plans', () => {
    for (const plan of [pistolPlans.empty, smgPlans.empty]) {
      for (let round = 0; round < 10; round += 1) {
        const events: string[] = [];
        const dt = 0.016 + (round % 4) * 0.004;
        const target =
          plan.cues.magin + (plan.cues.bolt! - plan.cues.magin) * (0.1 + (round % 8) * 0.1);
        const t = driveBoxSegment(plan, 0, target, dt, {}, events);
        const cp = checkpointForTime(plan, t, true, 'none');
        const resume = resolveStagedResume(plan, cp, true);
        expect(cp).toBe('mag_in');
        expect(resume.startTime).toBeLessThan(plan.cues.bolt!);
        driveBoxSegment(plan, resume.startTime, plan.T, dt, { ...resume.prefired }, events);
        const counts = countEvents(events);
        expect(counts['magout'] ?? 0).toBe(1);
        expect(counts['magin'] ?? 0).toBe(1);
        expect(counts['bolt'] ?? 0).toBe(1);
      }
    }
  });

  it('A6: mag_out interrupt carries exactly the completed magout cue and not seat/tap/bolt, 20 rounds', () => {
    const plan = plans.empty;
    for (let round = 0; round < 20; round += 1) {
      const events: string[] = [];
      const dt = [1 / 60, 0.02][round % 2]!;
      const fraction = 0.05 + (round % 10) * 0.09; // spread across the magout->magin window
      const target = plan.cues.magout + (plan.cues.magin - plan.cues.magout) * fraction;
      const tInterrupt = driveBoxSegment(plan, 0, target, dt, {}, events);
      const checkpoint = checkpointForTime(plan, tInterrupt, true, 'none');
      expect(checkpoint).toBe('mag_out');
      const resume = resolveStagedResume(plan, checkpoint, true);
      expect(resume.prefired['magout']).toBe(1);
      expect(resume.prefired['magin']).toBeUndefined();
      expect(resume.prefired['tap']).toBeUndefined();
      expect(resume.prefired['bolt']).toBeUndefined();
      // The resume anchor must stay inside the mag_out window and at/after the hand beat.
      expect(resume.startTime).toBeGreaterThanOrEqual(plan.cues.magout);
      expect(resume.startTime).toBeLessThan(plan.cues.magin);
      expect(magStateAt(plan, resume.startTime)).toBe('hand');

      driveBoxSegment(plan, resume.startTime, plan.T, dt, { ...resume.prefired }, events);
      const counts = countEvents(events);
      expect(counts['magout'] ?? 0).toBe(1); // completed before interrupt, suppressed on resume
      expect(counts['magin'] ?? 0).toBe(1); // unfinished seat settles once on resume
      expect(counts['bolt'] ?? 0).toBe(1);
    }
  });
});

describe('tube-fed shotgun shell-by-shell reload', () => {
  it('loads one shell per cycle and pumps once when started empty', () => {
    const st = createTubeReload(true);
    const out = runTubeToEnd(st, { ammo: 0, reserve: 10, magSize: 3 });
    expect(out.done).toBe(true);
    expect(out.ammo).toBe(3);
    expect(out.reserve).toBe(7);
    expect(out.seated).toBe(3);
    expect(out.pumps).toBe(1);
  });

  it('interrupts cleanly right after the current shell seats when fire/ADS is pressed', () => {
    const st = createTubeReload(false);
    let ammo = 1;
    let reserve = 10;
    let done = false;

    // Enter + partway into first shell, then interrupt
    stepTubeReload(st, TUBE_TIMING.enterSec + 0.01, ammo, 6, reserve);
    st.interrupt = true;

    for (let step = 0; step < 200 && !done; step += 1) {
      const res = stepTubeReload(st, 0.02, ammo, 6, reserve);
      if (res.seatedShell) {
        ammo += 1;
        reserve -= 1;
      }
      done = res.done;
    }

    expect(done).toBe(true);
    expect(ammo).toBe(2);
    expect(reserve).toBe(9);
  });

  it('A2: interrupting a shell of a non-empty tube seats that shell once and exits, 20 rounds', () => {
    for (let round = 0; round < 20; round += 1) {
      const ammo0 = 1 + (round % 5); // 1..5 rounds already in the tube
      const reserve0 = 12;
      const magSize = 6;
      const dt = [0.016, 0.02, 0.033][round % 3]!;
      const st = createTubeReload(false);
      let ammo = ammo0;
      let reserve = reserve0;
      let seated = 0;
      let pumps = 0;

      // Advance through the enter cant into the first shell.
      let guard = 0;
      while (st.phase === 'enter' && guard < 200) {
        const res = stepTubeReload(st, dt, ammo, magSize, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
          seated += 1;
        }
        guard += 1;
      }
      expect(st.phase).toBe('shell');

      // Request the interrupt at a varied point of the first shell's press: before the seat
      // threshold for some rounds, just after it for others, always before the shell completes.
      const requestAt = 0.03 + (round % 11) * 0.031; // 0.03 .. 0.34 s
      guard = 0;
      while (st.phase === 'shell' && st.phaseT < requestAt && guard < 200) {
        const res = stepTubeReload(st, dt, ammo, magSize, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
          seated += 1;
        }
        if (res.pumpedChamber) pumps += 1;
        guard += 1;
      }
      st.interrupt = true;

      let done = false;
      for (let frame = 0; frame < 5000 && !done; frame += 1) {
        const res = stepTubeReload(st, dt, ammo, magSize, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
          seated += 1;
        }
        if (res.pumpedChamber) pumps += 1;
        done = res.done;
      }

      expect(done, `round ${round} did not terminate`).toBe(true);
      expect(seated, `round ${round} exactly one shell settled`).toBe(1);
      expect(ammo).toBe(ammo0 + 1);
      expect(reserve).toBe(reserve0 - 1);
      expect(ammo + reserve, `round ${round} total conservation`).toBe(ammo0 + reserve0);
      expect(pumps, `round ${round} non-empty start must not pump`).toBe(0);
      expect(ammo).toBeLessThanOrEqual(magSize);
      expect(reserve).toBeGreaterThanOrEqual(0);
    }
  });

  it('A2b: interrupting after several shells keeps every settled shell accounted once', () => {
    for (const preShells of [1, 2, 3]) {
      const st = createTubeReload(false);
      let ammo = 2;
      let reserve = 20;
      let seated = 0;
      let pumps = 0;
      const run = (frames: number): void => {
        for (let f = 0; f < frames; f += 1) {
          const res = stepTubeReload(st, 0.016, ammo, 6, reserve);
          if (res.seatedShell) {
            ammo += 1;
            reserve -= 1;
            seated += 1;
          }
          if (res.pumpedChamber) pumps += 1;
          if (res.done) return;
        }
      };
      // Load `preShells` shells naturally (enough frames for enter + each full shell cycle).
      run(Math.ceil((TUBE_TIMING.enterSec + preShells * TUBE_TIMING.shellSec + 0.1) / 0.016));
      expect(seated).toBe(preShells);
      // Interrupt during the next shell and finish.
      st.interrupt = true;
      run(400);
      expect(st.phase).toBe('exit');
      const finalRes = stepTubeReload(st, TUBE_TIMING.exitSec + 0.01, ammo, 6, reserve);
      expect(finalRes.done).toBe(true);
      expect(seated).toBe(preShells + 1);
      expect(ammo).toBe(2 + preShells + 1);
      expect(reserve).toBe(20 - preShells - 1);
      expect(ammo + reserve).toBe(22);
      expect(pumps).toBe(0);
    }
  });

  it('A3: empty-with-ample-reserve fills the tube and pumps once (x10)', () => {
    for (let round = 0; round < 10; round += 1) {
      const st = createTubeReload(true);
      const out = runTubeToEnd(st, {
        ammo: 0,
        reserve: 36,
        magSize: 6,
        dt: 0.016 + (round % 3) * 0.004,
      });
      expect(out.done).toBe(true);
      expect(out.seated).toBe(6);
      expect(out.ammo).toBe(6);
      expect(out.reserve).toBe(30);
      expect(out.pumps).toBe(1);
      expect(out.ammo + out.reserve).toBe(36);
    }
  });

  it('A3: insufficient reserve stops exactly at exhaustion and still performs the empty pump (x10)', () => {
    for (let round = 0; round < 10; round += 1) {
      const reserve0 = 1 + (round % 3); // 1..3 shells available
      const st = createTubeReload(true);
      const out = runTubeToEnd(st, { ammo: 0, reserve: reserve0, magSize: 6 });
      expect(out.done).toBe(true);
      expect(out.seated).toBe(reserve0);
      expect(out.ammo).toBe(reserve0);
      expect(out.reserve).toBe(0);
      expect(out.pumps).toBe(1); // the first loaded shell is chambered by the owed pump
      expect(out.ammo + out.reserve).toBe(reserve0);
    }
  });

  it('A3: a full tube does not enter the shell-loading loop (x10)', () => {
    for (let round = 0; round < 10; round += 1) {
      const st = createTubeReload(false);
      const out = runTubeToEnd(st, {
        ammo: 6,
        reserve: 36,
        magSize: 6,
        dt: 0.016 + (round % 2) * 0.01,
      });
      expect(out.done).toBe(true);
      expect(out.seated).toBe(0);
      expect(out.ammo).toBe(6);
      expect(out.reserve).toBe(36);
      expect(out.pumps).toBe(0);
    }
  });

  it('A3: a full tube with an owed empty-start pump finishes that pump exactly once', () => {
    // Mirrors create.ts resuming a dry spell that was hard-interrupted after filling the tube.
    const st = createTubeReload(true);
    const out = runTubeToEnd(st, { ammo: 6, reserve: 30, magSize: 6 });
    expect(out.done).toBe(true);
    expect(out.seated).toBe(0);
    expect(out.pumps).toBe(1);
    expect(out.ammo).toBe(6);
    expect(out.reserve).toBe(30);
  });

  it('A4: 50 hard-interrupt/recover cycles conserve ammo and settle the dry pump exactly once', () => {
    for (let cycle = 0; cycle < 50; cycle += 1) {
      const magSize = 6;
      let ammo = 0;
      let reserve = 36;
      let pumps = 0;
      const totalBefore = ammo + reserve;

      // First dry attempt, hard-cancelled (weapon switch / melee) after a varying short window.
      let st: TubeReloadState = createTubeReload(true);
      const cancelAfterFrames = 3 + (cycle % 30);
      let finishedFirst = false;
      for (let frame = 0; frame < cancelAfterFrames; frame += 1) {
        const res = stepTubeReload(st, 0.02, ammo, magSize, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
        }
        if (res.pumpedChamber) pumps += 1;
        if (res.done) {
          finishedFirst = true;
          break;
        }
      }

      if (!finishedFirst) {
        // Hard cancel drops the state. Recovery re-creates it with the persistent pump obligation
        // (`ammo <= 0 || boltLocked` in create.ts); the obligation is still outstanding here
        // because the short cancel window can never reach the pump phase of a dry reload.
        const pumpOwed = pumps === 0;
        st = createTubeReload(ammo <= 0 || pumpOwed);
        for (let frame = 0; frame < 5000; frame += 1) {
          const res = stepTubeReload(st, 0.02, ammo, magSize, reserve);
          if (res.seatedShell) {
            ammo += 1;
            reserve -= 1;
          }
          if (res.pumpedChamber) pumps += 1;
          if (res.done) break;
        }
      }

      expect(ammo, `cycle ${cycle} mag`).toBeGreaterThanOrEqual(0);
      expect(reserve, `cycle ${cycle} reserve`).toBeGreaterThanOrEqual(0);
      expect(ammo).toBeLessThanOrEqual(magSize);
      expect(ammo + reserve, `cycle ${cycle} conservation`).toBe(totalBefore);
      expect(ammo).toBe(6);
      expect(reserve).toBe(30);
      expect(pumps, `cycle ${cycle} pump must happen exactly once`).toBe(1);
    }
  });

  it('A4b: 3000 randomized tube spells never break conservation or event uniqueness', () => {
    let seed = 0x1234abcd;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    for (let spell = 0; spell < 3000; spell += 1) {
      const magSize = 3 + Math.floor(rand() * 5); // 3..7
      const ammo0 = Math.floor(rand() * (magSize + 1));
      const reserve0 = Math.floor(rand() * 12);
      const wasEmptyStart = ammo0 === 0 && rand() < 0.7;
      const st = createTubeReload(wasEmptyStart);
      let ammo = ammo0;
      let reserve = reserve0;
      let seats = 0;
      let pumps = 0;
      let done = false;
      for (let frame = 0; frame < 2000 && !done; frame += 1) {
        const dt = 0.001 + rand() * 0.05;
        // Random interrupt requests at any point (the state latches them).
        if (rand() < 0.02) st.interrupt = true;
        const res = stepTubeReload(st, dt, ammo, magSize, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
          seats += 1;
        }
        if (res.pumpedChamber) pumps += 1;
        done = res.done;
      }
      expect(done, `spell ${spell} terminated`).toBe(true);
      expect(ammo).toBe(ammo0 + seats);
      expect(reserve).toBe(reserve0 - seats);
      expect(ammo + reserve).toBe(ammo0 + reserve0);
      expect(ammo).toBeGreaterThanOrEqual(0);
      expect(reserve).toBeGreaterThanOrEqual(0);
      expect(ammo).toBeLessThanOrEqual(magSize);
      expect(pumps).toBeLessThanOrEqual(1);
      // A dry start that put at least one shell into the tube always owes/gets one pump.
      if (wasEmptyStart && seats > 0) expect(pumps).toBe(1);
    }
  });

  it('A5: per-frame cost stays flat across 10000 advance frames (no cycle-growth)', () => {
    const st = createTubeReload(true);
    let ammo = 0;
    let reserve = 1000;
    let pumps = 0;
    const chunks = 5;
    const framesPerChunk = 2000;
    const chunkMs: number[] = [];
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const start = performance.now();
      for (let frame = 0; frame < framesPerChunk; frame += 1) {
        const res = stepTubeReload(st, 0.016, ammo, 6, reserve);
        if (res.seatedShell) {
          ammo += 1;
          reserve -= 1;
        }
        if (res.pumpedChamber) pumps += 1;
        if (res.done) {
          // Steady-state churn: immediately begin another full dry spell.
          const next = createTubeReload(ammo <= 0);
          Object.assign(st, next);
        }
      }
      chunkMs.push(performance.now() - start);
    }
    const first = chunkMs[0]!;
    const last = chunkMs[chunks - 1]!;
    // Absolute budget: 10k O(1) state advances must stay well under a frame budget.
    expect(chunkMs.reduce((a, b) => a + b, 0)).toBeLessThan(100);
    // No linear growth across repeated cycles: last chunk within 1.5x of the first, with a
    // small absolute floor so timer noise on sub-millisecond chunks cannot flake.
    expect(last).toBeLessThanOrEqual(first * 1.5 + 0.5);
    expect(pumps).toBeGreaterThan(0);
  });
});
