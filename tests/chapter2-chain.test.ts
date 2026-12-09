import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Vector3 } from 'three';
import { Lasso, type ClosedLoop } from '../src/chapter2/lasso.ts';
import { Herd } from '../src/chapter2/herd.ts';
import { Director2, type Director2Ui } from '../src/chapter2/director.ts';
import { Ribbon } from '../src/chapter2/ribbon.ts';
import { Sound2 } from '../src/chapter2/sound.ts';
import { Chapter2Progress, CH2_SAVE_KEY, parseChapter2Save } from '../src/chapter2/progress.ts';
import { R2, RING_LIMIT, SHEEP, FOLD, dir } from '../src/chapter2/data.ts';
import { sphereTangent } from '../src/sphere.ts';
import { tangentPlane, type TangentPlane } from '../src/chapter2/loop.ts';
import type { World2 } from '../src/chapter2/world.ts';
import type { StorageLike } from '../src/journey.ts';
import type { GameSound } from '../src/audio/index.ts';

/**
 * End-to-end state-chain tests for chapter two's lasso → fence → flight →
 * save/restore loop. The real Lasso, Herd, Director2 and Chapter2Progress are
 * wired together against a lightweight World2 stub (only surface radius and
 * sheep/fold anchors are used).
 */

class MemStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
}

/** A World2 stub that answers the chapter2 chain's queries with the canonical
 * anchors (at constant radius R2) and no-op scenery methods. */
function fakeWorld(): World2 {
  const sheep = Object.fromEntries(SHEEP.map(def => {
    const normal = dir(def.lat, def.lon);
    return [def.id, {
      position: normal.clone().multiplyScalar(R2),
      normal,
      forward: sphereTangent(normal, new Vector3(0, 1, 0)),
    }];
  })) as World2['anchors']['sheep'];
  const foldNormal = dir(FOLD.lat, FOLD.lon);
  const fold = {
    position: foldNormal.clone().multiplyScalar(R2),
    normal: foldNormal,
    forward: sphereTangent(foldNormal, new Vector3(0, 1, 0)),
  };
  const balloonNormal = dir(14, -4);
  const balloon = {
    position: balloonNormal.clone().multiplyScalar(R2),
    normal: balloonNormal,
    forward: sphereTangent(balloonNormal, new Vector3(0, 1, 0)),
  };
  const base = {
    sampleRadius: () => R2,
    anchors: { sheep, fold, balloon },
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return (target as Record<string, unknown>)[prop as string];
      return () => {};
    },
  }) as unknown as World2;
}

const silentSound = new Proxy({}, {
  get: () => () => {},
}) as unknown as GameSound;
const silentSound2 = new Sound2(silentSound);
const silentUi: Director2Ui = {
  showNotice: () => {}, showCaption: () => {}, showChapterEnd: () => {},
  playFinale: () => {}, burst: () => {},
};

/** World point exactly at gnomonic plane coordinates (u, v) for `plane`
 * (with plane.scale === R2): projecting the result back yields (u, v). */
function surfacePoint(plane: TangentPlane, u: number, v: number): Vector3 {
  const d = plane.normal.clone()
    .addScaledVector(plane.e1, u / R2)
    .addScaledVector(plane.e2, v / R2)
    .normalize();
  return d.multiplyScalar(R2);
}

/** The proven closure shape, expressed in a local tangent plane: walk inward
 * along the +u spoke, then a full circle that crosses the spoke. */
function loopPathUV(plane: TangentPlane, radius: number): Vector3[] {
  const spokeStart = radius + 0.6;
  const path: Vector3[] = [];
  for (let i = 1; i <= 6; i++) path.push(surfacePoint(plane, spokeStart - i * 0.1, 0));
  for (let i = 1; i <= 90; i++) {
    const a = (i / 72) * Math.PI * 2;
    path.push(surfacePoint(plane, Math.cos(a) * radius, Math.sin(a) * radius));
  }
  return path;
}

function beginLoop(lasso: Lasso, centerNormal: Vector3, radius = 1.3) {
  const plane = tangentPlane(centerNormal);
  const begin = surfacePoint(plane, radius + 0.6, 0);
  lasso.begin(begin, plane.normal);
  return { plane, begin, path: loopPathUV(plane, radius), radius };
}

function walkLasso(lasso: Lasso, path: Vector3[], t0 = 0, dt = 1 / 60): { time: number; closed: ClosedLoop | null; emptied: boolean } {
  let time = t0;
  let closed: ClosedLoop | null = null;
  let emptied = false;
  for (const p of path) {
    time += dt;
    const result = lasso.update({ time, dt, playerPosition: p, playerNormal: p.clone().normalize(), grounded: true });
    if (result === 'empty') { emptied = true; break; }
    if (result) { closed = result; break; }
  }
  return { time, closed, emptied };
}

/** Build a fresh Director2 over the given chain pieces. */
function makeDirector(storage: StorageLike, world: World2, herd: Herd, lasso: Lasso) {
  const progress = new Chapter2Progress(storage);
  const ribbon = new Ribbon(() => R2, []);
  const director = new Director2(world, herd, lasso, ribbon, [], silentSound, silentSound2, progress, silentUi);
  return { progress, ribbon, director };
}

function pump(seconds: number, step = 1 / 60, onFrame?: (time: number, dt: number) => void) {
  let time = 0;
  const frames = Math.round(seconds / step);
  for (let i = 0; i < frames; i++) { time += step; onFrame?.(time, step); }
  return time;
}

const onPlanet = (x: number, z: number) => new Vector3(x, R2, z).normalize().multiplyScalar(R2);

test('A1+A3+A4 full chain: closure captures atomically, saves, and reloads into the fold with identical ring fence', () => {
  const storage = new MemStorage();
  const world = fakeWorld();
  const herd = new Herd(world);
  const lasso = new Lasso(() => R2);
  const { progress, director } = makeDirector(storage, world, herd, lasso);

  const marshmallow = herd.get('marshmallow');
  const anchorNormal = marshmallow.normal.clone();
  const { plane, path, radius } = beginLoop(lasso, anchorNormal, 1.3);
  const { time, closed } = walkLasso(lasso, path);
  assert.ok(closed, 'the walked loop self-intersects and closes');
  assert.ok(closed!.contains(marshmallow.position), 'marshmallow sits inside the closed loop');

  // The freshly fallen coil is itself a fence before any capture animation.
  const crossingA = surfacePoint(plane, radius + 0.25, 0);
  const crossingB = surfacePoint(plane, radius - 0.25, 0);
  assert.ok(lasso.blocks(crossingA, crossingB), 'the just-closed ring blocks a crossing step');
  assert.ok(lasso.ringContainsAt(lasso.ringCount - 1, surfacePoint(plane, 0, 0)), 'the ring contains its centre');

  // Exactly what main.ts does in the closure frame.
  const caught = director.closed(closed!, time);
  assert.equal(caught.length, 1);
  assert.equal(caught[0].id, 'marshmallow');

  // Atomic ownership: the sheep is already flying (never wild) in this frame.
  assert.equal(marshmallow.state, 'flying');
  assert.equal(herd.wildCount, 11);
  assert.ok(progress.home.has('marshmallow'));

  // The save is durable and carries the exact canonical ring points.
  const saved = JSON.parse(storage.getItem(CH2_SAVE_KEY)!) as { home: string[]; rings: number[][] };
  assert.deepEqual(saved.home, ['marshmallow']);
  assert.equal(saved.rings.length, 1);
  assert.deepEqual(saved.rings[0], lasso.lastRing());

  // Let the balloon flight finish in the live session: the sheep lands in the
  // fold and the landing callback keeps counts consistent.
  const player = path[path.length - 1];
  pump(9, 1 / 60, (t, dt) => {
    director.update(dt);
    herd.update({ time: t, dt, player, sprinting: false, blocks: (a, b) => lasso.blocks(a, b) });
  });
  assert.equal(marshmallow.state, 'home', 'the flight completes and the sheep is in the fold');
  assert.equal(herd.homeCount, 1);
  assert.equal(progress.home.size, 1);
  const foldNormal = dir(FOLD.lat, FOLD.lon);
  assert.ok(marshmallow.position.distanceTo(foldNormal.clone().multiplyScalar(R2)) < FOLD.radius + 0.6,
    'the landed sheep is visible inside the fold');

  // ---- Simulate a page reload from the persisted save --------------------
  const reloadedStorage = new MemStorage();
  reloadedStorage.setItem(CH2_SAVE_KEY, storage.getItem(CH2_SAVE_KEY)!);
  const world2 = fakeWorld();
  const herd2 = new Herd(world2);
  const lasso2 = new Lasso(() => R2);
  const { progress: progress2, director: director2 } = makeDirector(reloadedStorage, world2, herd2, lasso2);
  director2.restore();

  // Ownership/count/visible position agree: no sheep lost or duplicated.
  assert.equal(progress2.home.size, 1);
  assert.equal(herd2.homeCount, 1);
  assert.equal(herd2.wildCount, 11);
  const restoredSheep = herd2.get('marshmallow');
  assert.equal(restoredSheep.state, 'home');
  assert.ok(restoredSheep.position.distanceTo(foldNormal.clone().multiplyScalar(R2)) < FOLD.radius + 0.6);

  // The restored coil is byte-identical to the saved one and keeps both
  // containment and fencing in its own rebuilt plane.
  assert.equal(lasso2.ringCount, 1);
  assert.deepEqual(lasso2.lastRing(), saved.rings[0], 'restore reproduces the exact saved coil');
  assert.ok(lasso2.blocks(crossingA, crossingB), 'the restored ring still fences crossings');
  assert.ok(lasso2.ringContainsAt(0, surfacePoint(plane, 0, 0)), 'the restored ring still contains the circled spot');
  assert.ok(!lasso2.blocks(surfacePoint(plane, 4, 4), surfacePoint(plane, 4.3, 4)), 'open ground away from the ring stays free');
});

test('A3 multi-catch: a three-sheep flock loop commits all ids and restores count 3', () => {
  const storage = new MemStorage();
  const world = fakeWorld();
  const herd = new Herd(world);
  const lasso = new Lasso(() => R2);
  const { director } = makeDirector(storage, world, herd, lasso);

  const center = herd.get('puff').home.clone();
  const { path } = beginLoop(lasso, center, 1.05);
  const { time, closed } = walkLasso(lasso, path);
  assert.ok(closed);
  const caught = director.closed(closed!, time);
  const ids = caught.map(s => s.id).sort();
  assert.deepEqual(ids, ['fluff', 'puff', 'tuft']);
  for (const id of ids) assert.equal(herd.get(id).state, 'flying');
  assert.equal(herd.wildCount, 9);

  const reloaded = new MemStorage();
  reloaded.setItem(CH2_SAVE_KEY, storage.getItem(CH2_SAVE_KEY)!);
  const herd2 = new Herd(fakeWorld());
  const lasso2 = new Lasso(() => R2);
  const { director: director2, progress: progress2 } = makeDirector(reloaded, fakeWorld(), herd2, lasso2);
  director2.restore();
  assert.equal(progress2.home.size, 3);
  assert.equal(herd2.homeCount, 3);
  assert.equal(herd2.wildCount, 9);
  assert.equal(lasso2.ringCount, 1);
  for (const id of ids) assert.equal(herd2.get(id).state, 'home');
});

test('A2 reeling releases the fence immediately and the finished reel leaves nothing behind', () => {
  const lasso = new Lasso(() => R2);
  const plane = tangentPlane(new Vector3(0, 1, 0));
  const start = onPlanet(-2, -2);
  lasso.begin(start, plane.normal);
  const path: Vector3[] = [];
  for (let i = 1; i <= 40; i++) path.push(onPlanet(-2 + i * 0.1, -2));
  let time = 0;
  for (const p of path) { time += 1 / 60; lasso.update({ time, dt: 1 / 60, playerPosition: p, playerNormal: p.clone().normalize(), grounded: true }); }
  const acrossA = onPlanet(-1, -2.3);
  const acrossB = onPlanet(-1, -1.7);
  assert.ok(lasso.blocks(acrossA, acrossB), 'the laid line fences while laying');

  lasso.cancel();
  assert.equal(lasso.laying, false);
  assert.ok(lasso.busy, 'the reel animation is running');
  assert.ok(!lasso.blocks(acrossA, acrossB), 'blocking stops the instant reeling starts');

  for (let i = 0; i < 150; i++) {
    time += 1 / 60;
    lasso.update({ time, dt: 1 / 60, playerPosition: onPlanet(0, -2), playerNormal: onPlanet(0, -2).normalize(), grounded: true });
  }
  assert.ok(!lasso.busy, 'the reel finishes');
  assert.ok(!lasso.blocks(acrossA, acrossB), 'no residual temporary line fences after the reel');
});

test('A2 a spent spool reels in and releases the old path', () => {
  const lasso = new Lasso(() => R2);
  const up = new Vector3(0, 1, 0);
  const east = new Vector3(1, 0, 0);
  const at = (a: number) => up.clone().multiplyScalar(Math.cos(a)).addScaledVector(east, Math.sin(a)).normalize().multiplyScalar(R2);
  lasso.begin(at(0), at(0).normalize());
  let time = 0;
  let emptied = false;
  for (let i = 1; i <= 400 && !emptied; i++) {
    time += 1 / 60;
    emptied = lasso.update({ time, dt: 1 / 60, playerPosition: at(i * 0.01), playerNormal: at(i * 0.01).normalize(), grounded: true }) === 'empty';
  }
  assert.ok(emptied, 'the spool runs out');
  const across: [Vector3, Vector3] = [
    at(1.5).addScaledVector(new Vector3(0, 0, 1), 0.3).normalize().multiplyScalar(R2),
    at(1.5).addScaledVector(new Vector3(0, 0, -1), 0.3).normalize().multiplyScalar(R2),
  ];
  // Blocking is already off during the reel; pump past its animation.
  assert.ok(!lasso.blocks(across[0], across[1]));
  for (let i = 0; i < 150; i++) {
    time += 1 / 60;
    lasso.update({ time, dt: 1 / 60, playerPosition: at(3.2), playerNormal: at(3.2).normalize(), grounded: true });
  }
  assert.ok(!lasso.blocks(across[0], across[1]), 'the spent line is gone and never fences again');
});

test('an empty closure zips its ring away and stops fencing', () => {
  const lasso = new Lasso(() => R2);
  const { plane, path, radius } = beginLoop(lasso, new Vector3(0, 1, 0), 1.2);
  const { closed } = walkLasso(lasso, path);
  assert.ok(closed);
  assert.equal(lasso.ringCount, 1);
  lasso.fadeLast();
  const acrossA = surfacePoint(plane, radius + 0.25, 0);
  const acrossB = surfacePoint(plane, radius - 0.25, 0);
  assert.ok(!lasso.blocks(acrossA, acrossB), 'a fading ring no longer fences');
  pump(2, 1 / 60, (t) => lasso.update({ time: t + 100, dt: 1 / 60, playerPosition: onPlanet(5, 5), playerNormal: onPlanet(5, 5).normalize(), grounded: true }));
  assert.equal(lasso.ringCount, 0, 'the zipped ring is removed and its resources released');
});

function gridRing(r: number, pointsPerRing = 32): number[] {
  const cx = -6 + (r % 10) * 1.2;
  const cz = -6 + Math.floor(r / 10) * 1.2;
  const out: number[] = [];
  for (let i = 0; i <= pointsPerRing; i++) {
    const a = (i / pointsPerRing) * Math.PI * 2;
    const p = onPlanet(cx + Math.cos(a) * 0.4, cz + Math.sin(a) * 0.4);
    out.push(p.x, p.y, p.z);
  }
  return out;
}

test('A5 repeated ring cycles cap the session set and dispose retired geometry', () => {
  const lasso = new Lasso(() => R2);
  const originalDispose = BufferGeometry.prototype.dispose;
  let geometryDisposals = 0;
  BufferGeometry.prototype.dispose = function (this: BufferGeometry) {
    geometryDisposals++;
    return originalDispose.call(this);
  };
  try {
    let time = 0;
    const tick = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        time += 1 / 60;
        lasso.update({ time, dt: 1 / 60, playerPosition: onPlanet(0, 0), playerNormal: onPlanet(0, 0).normalize(), grounded: true });
      }
    };
    const cycles = RING_LIMIT + 80;
    for (let r = 0; r < cycles; r++) {
      lasso.addRing(gridRing(r), false);
      tick(90); // let cap-eviction zips finish and release
      assert.ok(lasso.ringCount <= RING_LIMIT, `ring count never exceeds ${RING_LIMIT} (was ${lasso.ringCount} at cycle ${r})`);
    }
    assert.equal(lasso.ringCount, RING_LIMIT);
    // Every ring beyond the final 40 was dropped through dropRingAt, which
    // disposes the cord geometry (and material).
    assert.ok(geometryDisposals >= cycles - RING_LIMIT, `expected retirements, got ${geometryDisposals} disposals`);
  } finally {
    BufferGeometry.prototype.dispose = originalDispose;
    lasso.reset();
  }
});

test('A6 restoring 40 saved rings is linear-fast and fence queries stay cheap', () => {
  const rings = Array.from({ length: RING_LIMIT }, (_, r) => gridRing(r, 48));
  const lasso = new Lasso(() => R2);
  const started = performance.now();
  for (const ring of rings) lasso.restoreRing(ring);
  const restoreMs = performance.now() - started;
  assert.equal(lasso.ringCount, RING_LIMIT);
  assert.ok(restoreMs < 1500, `restoring ${RING_LIMIT} rings took ${restoreMs.toFixed(1)}ms`);

  const a = onPlanet(1, 1), b = onPlanet(1.05, 1.02);
  const before = performance.now();
  for (let i = 0; i < 20000; i++) lasso.blocks(a, b);
  const microseconds = ((performance.now() - before) / 20000) * 1000;
  assert.ok(microseconds < 50, `one blocks() call over ${RING_LIMIT} rings costs ${microseconds.toFixed(2)}us`);

  // Restore a second identical save into a fresh lasso: same result, same order
  // of cost (no per-ring global growth or O(n^2) setup).
  const lasso2 = new Lasso(() => R2);
  const started2 = performance.now();
  for (const ring of rings) lasso2.restoreRing(ring);
  const restoreMs2 = performance.now() - started2;
  assert.ok(restoreMs2 < 1500, `second restore took ${restoreMs2.toFixed(1)}ms`);
  assert.ok(restoreMs2 < restoreMs * 4 + 500, 'restore cost stays in the same ballpark');
  lasso.reset();
  lasso2.reset();
});

test('save parser keeps at most RING_LIMIT rings and validates the chain schema', () => {
  const manyRings = Array.from({ length: RING_LIMIT + 20 }, (_, i) => [i, i + 1, i + 2]);
  const raw = JSON.stringify({ version: 1, home: ['marshmallow', 'marshmallow'], rings: manyRings, flags: [42, 'seen:x'], ribbon: null, pose: null });
  const parsed = parseChapter2Save(raw);
  assert.ok(parsed);
  assert.deepEqual(parsed!.home, ['marshmallow'], 'duplicate home ids collapse');
  assert.equal(parsed!.rings.length, RING_LIMIT, 'the parsed ring set is capped');
  assert.deepEqual(parsed!.flags, ['seen:x'], 'non-string flags are dropped');

  const storage = new MemStorage();
  storage.setItem(CH2_SAVE_KEY, raw);
  const progress = new Chapter2Progress(storage);
  assert.equal(progress.home.size, 1);
  assert.equal(progress.rings.length, RING_LIMIT);
  assert.equal(progress.has('seen:x'), true);
});
