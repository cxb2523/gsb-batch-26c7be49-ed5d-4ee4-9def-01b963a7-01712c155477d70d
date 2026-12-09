import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, PerspectiveCamera, Vector3 } from '../../three/binds';
import { createWeapon } from './create';
import { GameEvents } from '../../core/events';

/**
 * End-to-end wiring tests for the reload interruption/recovery state machine against the real
 * `createWeapon` controller with a minimal mock `GameContext`. The pure transition contracts are
 * covered in `reload-stage.test.ts`; these tests guard the ammo settlement, cue-once flags,
 * checkpoint persistence across weapon switches/melee, and the tube pump obligation.
 */

interface ReloadRecord {
  phase: string;
  empty?: boolean | undefined;
}

type WeaponController = Awaited<ReturnType<typeof createWeapon>>;

interface Harness {
  ready: Promise<WeaponController>;
  weapon: WeaponController;
  records: ReloadRecord[];
  step: (
    dt?: number,
    edges?: string[],
    held?: { fire?: boolean; ads?: boolean; sprint?: boolean },
  ) => void;
  runFrames: (
    frames: number,
    dt?: number,
    held?: { fire?: boolean; ads?: boolean; sprint?: boolean },
  ) => void;
  semiShot: (settleFrames?: number) => void;
  dryMag: (maxFrames?: number) => void;
  waitFor: (pred: () => boolean, frames?: number, dt?: number) => boolean;
  finishReload: (frames?: number, dt?: number) => boolean;
  phaseCounts: () => Record<string, number>;
  input: { fire: boolean; ads: boolean; sprint: boolean };
}

function makeHarness(): Harness {
  const records: ReloadRecord[] = [];
  const busHandlers = new Map<string, ((payload?: unknown) => void)[]>();
  const events = {
    on(event: string, handler: (payload?: unknown) => void): () => void {
      const list = busHandlers.get(event) ?? [];
      list.push(handler);
      busHandlers.set(event, list);
      return () => {
        const current = busHandlers.get(event);
        const index = current?.indexOf(handler) ?? -1;
        if (index >= 0) current!.splice(index, 1);
      };
    },
    emit(event: string, payload?: unknown): void {
      if (event === GameEvents.WeaponReload) {
        const record = payload as ReloadRecord;
        records.push({ phase: record.phase, empty: record.empty });
      }
      for (const handler of busHandlers.get(event) ?? []) handler(payload);
    },
  };

  const pressed = new Set<string>();
  const input = {
    fire: false,
    ads: false,
    sprint: false,
    move: { x: 0, y: 0 },
    look: { dx: 0, dy: 0 },
    pressed: (action: string): boolean => pressed.has(action),
  };
  const camera = new PerspectiveCamera(70, 16 / 9, 0.01, 100);
  camera.position.set(0, 1.6, 0);
  const player = {
    alive: true,
    sprinting: false,
    crouching: false,
    onGround: true,
    speed: 0,
    vel: new Vector3(),
    pos: new Vector3(0, 0, 0),
    eye: new Vector3(0, 1.6, 0),
    addRecoil(): void {},
    addShake(): void {},
    addCameraImpulse(): void {},
  };
  const mats = { get: (): MeshStandardMaterial => new MeshStandardMaterial() };
  const combat = { playerShot: () => ({ point: null }), playerMelee: () => null };
  const rng = Object.assign(() => 0.5, {
    fork: () => rng,
    range: (a: number, b: number): number => (a + b) / 2,
    int: (a: number): number => a,
    pick: <T>(items: readonly T[]): T => items[0]!,
    sign: (): number => 1,
  });

  const ctx = {
    mats,
    camera,
    viewCamera: camera,
    scene: {},
    rng,
    events,
    input,
    player,
    combat,
    fx: undefined,
    render: undefined,
    physics: {},
    params: {},
  } as unknown as Parameters<typeof createWeapon>[0];

  let weapon!: Harness['weapon'];
  const ready = createWeapon(ctx).then((created) => {
    weapon = created;
    return created;
  });

  const step: Harness['step'] = (dt = 0.02, edges = [], held) => {
    pressed.clear();
    for (const edge of edges) pressed.add(edge);
    if (held?.fire !== undefined) input.fire = held.fire;
    if (held?.ads !== undefined) input.ads = held.ads;
    if (held?.sprint !== undefined) input.sprint = held.sprint;
    weapon.update(dt);
    pressed.clear();
  };

  const runFrames: Harness['runFrames'] = (frames, dt = 0.02, held) => {
    for (let frame = 0; frame < frames; frame += 1) step(dt, [], held);
  };

  const semiShot = (settleFrames = 45): void => {
    // Semi-auto queues on the held-fire rising edge; the shot fires on this frame.
    step(0.02, [], { fire: true });
    step(0.02, [], { fire: false });
    runFrames(settleFrames, 0.02, { fire: false });
  };

  const dryMag = (maxFrames = 400): void => {
    for (let frame = 0; frame < maxFrames; frame += 1) {
      step(0.02, [], { fire: true });
      if (weapon.ammo === 0) {
        input.fire = false;
        return;
      }
    }
    input.fire = false;
    throw new Error(`dryMag did not empty the magazine (ammo=${weapon.ammo})`);
  };

  const waitFor: Harness['waitFor'] = (pred, frames = 800, dt = 0.02) => {
    for (let frame = 0; frame < frames; frame += 1) {
      if (pred()) return true;
      step(dt);
    }
    return pred();
  };

  // Step first so a freshly started reload's 'reloading' state is observed (the public state is
  // only refreshed at the end of updateWeapon, so a stale 'idle' must not short-circuit wait).
  const finishReload: Harness['finishReload'] = (frames = 900, dt = 0.02) => {
    for (let frame = 0; frame < frames; frame += 1) {
      step(dt);
      if (weapon.state === 'idle') return true;
    }
    return weapon.state === 'idle';
  };

  const phaseCounts: Harness['phaseCounts'] = () => {
    const counts: Record<string, number> = {};
    for (const record of records) {
      counts[record.phase] = (counts[record.phase] ?? 0) + 1;
      const key = `${record.phase}:${String(record.empty)}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };

  return {
    ready,
    get weapon() {
      return weapon;
    },
    records,
    step,
    runFrames,
    semiShot,
    dryMag,
    waitFor,
    finishReload,
    phaseCounts,
    input,
  };
}

describe('createWeapon reload interruption wiring', () => {
  it('TR4 empty reload interrupted after the mag seats but before the bolt resumes with one rack and one settlement', async () => {
    const h = makeHarness();
    const w = await h.ready;
    expect(w.id).toBe('tr4');
    h.dryMag();
    expect(w.ammo).toBe(0);
    expect(w.reserve).toBe(150); // firing drains the magazine; reserve moves only at settlement

    expect(w.reloadNow()).toBe(true);
    expect(h.waitFor(() => h.records.some((r) => r.phase === 'magin'), 400)).toBe(true);
    const atInterrupt = h.phaseCounts();
    expect(atInterrupt['magin']).toBe(1);
    expect(atInterrupt['bolt:true'] ?? 0).toBe(0);

    // Switching away starts a holster animation but cancelActiveReload persists the checkpoint now.
    expect(w.selectWeapon(2)).toBe(true);
    // Instant switch back restores the TR-4 instance checkpoint and bolt lock.
    expect(w.selectWeapon(1, true)).toBe(true);
    expect(w.id).toBe('tr4');
    expect(w.reloadNow()).toBe(true);
    expect(h.finishReload()).toBe(true);

    const counts = h.phaseCounts();
    expect(counts['magout']).toBe(1);
    expect(counts['magin']).toBe(1);
    expect(counts['bolt:true']).toBe(1);
    expect(w.ammo).toBe(30);
    expect(w.reserve).toBe(120);
    expect(w.ammo + w.reserve).toBe(150);
  }, 30_000);

  it('TR4 mag-out interruption by melee resumes without replaying mag/bolt cues', async () => {
    const h = makeHarness();
    const w = await h.ready;
    h.dryMag();
    expect(w.ammo).toBe(0);
    expect(w.reloadNow()).toBe(true);
    expect(h.waitFor(() => h.records.some((r) => r.phase === 'magout'), 300)).toBe(true);

    h.step(0.02, ['melee']);
    h.runFrames(40, 0.02); // let the melee animation and cooldown window pass
    expect(w.reloadNow()).toBe(true);
    expect(h.finishReload()).toBe(true);

    const counts = h.phaseCounts();
    expect(counts['magout']).toBe(1);
    expect(counts['magin']).toBe(1);
    expect(counts['bolt:true']).toBe(1);
    expect(w.ammo).toBe(30);
    expect(w.reserve).toBe(120);
    expect(w.ammo + w.reserve).toBe(150);
  }, 30_000);

  it('M87 soft fire interrupt during a shell settles exactly that shell and exits', async () => {
    const h = makeHarness();
    const w = await h.ready;
    expect(w.selectWeapon(3, true)).toBe(true); // M87 is slot 3
    expect(w.id).toBe('m87');
    h.semiShot(60);
    expect(w.ammo).toBe(5);
    expect(w.reserve).toBe(36);
    const totalBefore = w.ammo + w.reserve;

    expect(w.reloadNow()).toBe(true);
    h.runFrames(14, 0.02, { fire: false }); // finish the enter cant, land inside the first shell
    let exited = false;
    for (let frame = 0; frame < 400; frame += 1) {
      h.step(0.02, [], { fire: true });
      if (w.state !== 'reloading') {
        exited = true;
        break;
      }
    }
    h.input.fire = false;
    expect(exited).toBe(true);

    const counts = h.phaseCounts();
    expect(w.ammo).toBe(6);
    expect(w.reserve).toBe(35);
    expect(w.ammo + w.reserve).toBe(totalBefore);
    expect(counts['magin']).toBe(1);
    expect(counts['bolt:true'] ?? 0).toBe(0); // non-empty start owes no empty pump

    // The interrupting held trigger edge was consumed by the reload gate; no stray shot fires.
    h.runFrames(30, 0.02, { fire: false });
    expect(w.ammo).toBe(6);
  }, 30_000);

  it('M87 dry reload hard-interrupted after the first shell: the owed pump resumes exactly once', async () => {
    const h = makeHarness();
    const w = await h.ready;
    expect(w.selectWeapon(3, true)).toBe(true);
    // Five full semi shots with settle; the sixth (last) uses a short settle so the dry auto
    // reload starts inside the wait below.
    for (let shot = 0; shot < 5; shot += 1) h.semiShot(45);
    h.step(0.02, [], { fire: true });
    h.step(0.02, [], { fire: false });
    h.runFrames(4, 0.02, { fire: false });
    expect(w.ammo).toBe(0);
    expect(w.reserve).toBe(36);

    expect(h.waitFor(() => h.records.filter((r) => r.phase === 'magin').length > 0, 500)).toBe(
      true,
    );
    expect(w.ammo).toBe(1); // first shell already settled before the hard interrupt

    // Instant switch to the P12 and back drops the tube state while the bolt-lock obligation
    // persists on the M87 instance.
    expect(w.selectWeapon(4, true)).toBe(true);
    expect(w.id).toBe('p12');
    expect(w.selectWeapon(3, true)).toBe(true);
    expect(w.id).toBe('m87');

    expect(w.reloadNow()).toBe(true);
    expect(h.finishReload(1200)).toBe(true);

    const counts = h.phaseCounts();
    const emptyPumps = h.records.filter((r) => r.phase === 'bolt' && r.empty === true).length;
    expect(emptyPumps).toBe(1); // the empty-start chamber pump happens once across the recovery
    expect(counts['magin']).toBe(6); // one before interrupt + five on resume
    expect(w.ammo).toBe(6);
    expect(w.reserve).toBe(30);
    expect(w.ammo + w.reserve).toBe(36);
  }, 60_000);

  it('M87 firing an owed seated shell cycles the action, so the later reload adds no duplicate pump', async () => {
    const h = makeHarness();
    const w = await h.ready;
    expect(w.selectWeapon(3, true)).toBe(true);
    for (let shot = 0; shot < 5; shot += 1) h.semiShot(45);
    h.step(0.02, [], { fire: true });
    h.step(0.02, [], { fire: false });
    h.runFrames(4, 0.02, { fire: false });
    expect(w.ammo).toBe(0);

    // Let the dry auto-reload seat three shells, then hard-switch away/back (pump still owed).
    expect(h.waitFor(() => h.records.filter((r) => r.phase === 'magin').length >= 3, 600)).toBe(
      true,
    );
    expect(w.ammo).toBe(3);
    expect(w.selectWeapon(4, true)).toBe(true);
    expect(w.selectWeapon(3, true)).toBe(true);

    // Firing one seated round runs the normal post-shot pump and discharges the owed obligation.
    h.semiShot(60);
    expect(w.ammo).toBe(2);

    expect(w.reloadNow()).toBe(true);
    expect(h.finishReload(1200)).toBe(true);

    const emptyPumps = h.records.filter((r) => r.phase === 'bolt' && r.empty === true).length;
    const livePumps = h.records.filter((r) => r.phase === 'bolt' && r.empty === false).length;
    const shellSeats = h.records.filter((r) => r.phase === 'magin').length;
    expect(emptyPumps).toBe(0); // the shot's own cycle replaced the reload pump
    expect(livePumps).toBe(6); // five dry-setup shots + the recovery shot
    expect(shellSeats).toBe(7); // three before the interrupt + four on the finishing reload
    expect(w.ammo).toBe(6);
    expect(w.reserve).toBe(29);
    expect(w.ammo + w.reserve).toBe(35); // 36 initial total minus the one recovery-phase shot
  }, 60_000);
});
