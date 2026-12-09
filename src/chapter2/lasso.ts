import { Color, Group, Mesh, Vector3 } from 'three';
import { Cord } from '../thread/cord';
import { PathRecorder, STEP_DISTANCE, THREAD_LIFT, liveSag, quantize, reelDuration, simplifyPath, easeOutBack, type Drape } from '../thread/path';
import { threadClock } from '../thread/shaders';
import { createToonMaterial } from '../art/toon';
import { LASSO_CAPACITY, LASSO_COLOR, R2, RING_LIMIT } from './data';
import {
  crossesPath, findClosure, loopCircle, loopPoints, loopPolygon, pointInPolygon, polygonArea, project, tangentPlane, type TangentPlane,
} from './loop';
import { BALL_GEOMETRY } from './shapes';

/** The lasso: plant a stake, walk around something, and the moment your path
 * crosses itself the loop closes. The yarn on the ground is also a fence:
 * sheep will not step over it. Finished loops stay on the planet as rings;
 * each ring keeps its own tangent-plane identity, so its inside test and its
 * fence collision are the same geometry before and after a save reload. */

export interface LassoFrame { time: number; dt: number; playerPosition: Vector3; playerNormal: Vector3; grounded: boolean; spoolTip?: Vector3 }

export interface ClosedLoop {
  /** Flat xyz of the closed ring (first point repeated at the end). */
  points: number[];
  center: Vector3;
  radius: number;
  /** Is a world position inside the ring? */
  contains(position: Vector3): boolean;
}

interface Ring {
  cord: Cord;
  length: number;
  pulseAt: number;
  /** Canonical ring points (quantized + simplified), closed with first=last. */
  points: number[];
  fadeAt: number;
  /** Tangent plane at the ring's own centre, rebuilt from `points`. */
  plane: TangentPlane;
  /** Ring polygon as xy pairs in `plane` (same data used by the cord). */
  planar: Float32Array;
  /** Planar bounding box [minX, minY, maxX, maxY] for cheap rejection. */
  bounds: [number, number, number, number];
  center: Vector3;
  radius: number;
}

const color = (hex: string) => new Color(hex);

export class Lasso {
  readonly group = new Group();
  private readonly recorder = new PathRecorder(LASSO_CAPACITY);
  private planar = new Float32Array(this.recorder.points.length / 3 * 2);
  private plane: TangentPlane | null = null;
  private readonly live: Cord;
  private readonly stake: Mesh;
  private readonly rings: Ring[] = [];
  private state: 'idle' | 'laying' | 'reeling' = 'idle';
  private reelStart = 0;
  private reelDuration = 1;
  private reelLength = 0;
  private now = 0;
  private laid = 0;
  private stepIndex = 0;
  private popAt = -10;
  private readonly tip = new Vector3();
  private readonly lifted = new Vector3();
  private readonly scratch = new Vector3();
  private readonly flat: [number, number] = [0, 0];
  private readonly flat2: [number, number] = [0, 0];
  private readonly tipFlat: [number, number] = [0, 0];
  onStep: (index: number) => void = () => {};

  constructor(private readonly sampleRadius: (normal: Vector3) => number) {
    this.group.name = 'Lasso';
    this.live = this.makeCord(7);
    const stakeMaterial = createToonMaterial({ color: LASSO_COLOR, alwaysAlive: true, name: 'LassoStake' });
    this.stake = new Mesh(BALL_GEOMETRY, stakeMaterial);
    this.stake.scale.setScalar(0.09);
    this.stake.visible = false;
    this.group.add(this.stake);
  }

  private makeCord(seed: number): Cord {
    const cord = new Cord('lights', seed);
    cord.radius = 0.04;
    const tint = color(LASSO_COLOR);
    cord.material.uniforms.uColor.value = tint;
    (cord.material as unknown as { color: Color }).color = tint;
    this.group.add(cord.mesh);
    return cord;
  }

  get laying(): boolean { return this.state === 'laying'; }
  get busy(): boolean { return this.state !== 'idle'; }
  /** 0..1 yarn left on the spool. */
  get remaining(): number { return this.state === 'laying' ? this.recorder.remaining : 1; }
  get laidDistance(): number { return this.laid; }
  get ringCount(): number { return this.rings.length; }

  private readonly drape: Drape = (t, gap, p) => {
    const length = Math.hypot(p[0], p[1], p[2]) || 1;
    this.scratch.set(p[0] / length, p[1] / length, p[2] / length);
    const hang = Math.min(0.2, gap * 0.1) * 4 * t * (1 - t);
    const radius = Math.max(length - hang, this.sampleRadius(this.scratch) + THREAD_LIFT);
    p[0] = this.scratch.x * radius; p[1] = this.scratch.y * radius; p[2] = this.scratch.z * radius;
  };

  begin(position: Vector3, normal: Vector3): void {
    if (this.state !== 'idle') return;
    this.state = 'laying';
    this.plane = tangentPlane(normal);
    this.lifted.copy(position).addScaledVector(normal, THREAD_LIFT);
    this.recorder.begin(this.lifted.x, this.lifted.y, this.lifted.z);
    this.writePlanar(0);
    this.live.clear();
    this.live.commit(this.recorder.points, this.recorder.count);
    this.tip.copy(this.lifted);
    this.popAt = this.now;
    this.stake.position.copy(position).addScaledVector(normal, 0.05);
    this.stake.visible = true;
  }

  private writePlanar(from: number): void {
    const plane = this.plane!;
    const points = this.recorder.points;
    for (let i = from; i < this.recorder.count; i++) {
      project(plane, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], this.flat);
      this.planar[i * 2] = this.flat[0]; this.planar[i * 2 + 1] = this.flat[1];
    }
  }

  /** Reel the yarn back (R, or the spool ran out). */
  cancel(): void {
    if (this.state !== 'laying') return;
    this.state = 'reeling';
    this.reelStart = this.now;
    this.reelLength = Math.max(0.01, this.live.length);
    this.reelDuration = reelDuration(this.reelLength);
    this.stake.visible = false;
  }

  /** Would a sheep stepping from a to b cross any yarn lying on the ground?
   * This is the half-laid lasso (recorded path plus the live span to the
   * spool) AND every finished ring. A closed coil stays a fence for as long
   * as it is visible; a ring that is zipping away (`fadeAt` armed) no longer
   * blocks. All ring tests use the ring's own plane, which is rebuilt from
   * the saved points on restore, so fencing survives a reload unchanged. */
  blocks(a: Vector3, b: Vector3): boolean {
    if (this.state === 'laying' && this.plane) {
      project(this.plane, a.x, a.y, a.z, this.flat);
      project(this.plane, b.x, b.y, b.z, this.flat2);
      const count = this.recorder.count;
      if (crossesPath(this.planar, count, this.flat[0], this.flat[1], this.flat2[0], this.flat2[1])) return true;
      // the live span between the last laid point and the courier is yarn too
      const lx = this.planar[(count - 1) * 2], ly = this.planar[(count - 1) * 2 + 1];
      project(this.plane, this.tip.x, this.tip.y, this.tip.z, this.tipFlat);
      if (crossesPath([lx, ly, this.tipFlat[0], this.tipFlat[1]], 2, this.flat[0], this.flat[1], this.flat2[0], this.flat2[1])) return true;
    }
    for (const ring of this.rings) {
      if (ring.fadeAt >= 0) continue;
      if (this.ringBlocks(ring, a, b)) return true;
    }
    return false;
  }

  /** Does the step a→b cross one finished ring, tested in that ring's plane? */
  private ringBlocks(ring: Ring, a: Vector3, b: Vector3): boolean {
    const n = ring.plane.normal;
    const la = Math.hypot(a.x, a.y, a.z) || 1;
    const lb = Math.hypot(b.x, b.y, b.z) || 1;
    // Both endpoints must be on the ring's hemisphere; a step on the far side
    // of the planet can never touch this coil.
    if ((a.x * n.x + a.y * n.y + a.z * n.z) / la < 0.2) return false;
    if ((b.x * n.x + b.y * n.y + b.z * n.z) / lb < 0.2) return false;
    project(ring.plane, a.x, a.y, a.z, this.flat);
    project(ring.plane, b.x, b.y, b.z, this.flat2);
    const ax = this.flat[0], ay = this.flat[1], bx = this.flat2[0], by = this.flat2[1];
    // Bounding-box reject, expanded by the whole step (a hop can be ~1 unit).
    const margin = Math.hypot(bx - ax, by - ay) + 0.05;
    const [minX, minY, maxX, maxY] = ring.bounds;
    if (ax < minX - margin && bx < minX - margin) return false;
    if (ax > maxX + margin && bx > maxX + margin) return false;
    if (ay < minY - margin && by < minY - margin) return false;
    if (ay > maxY + margin && by > maxY + margin) return false;
    return crossesPath(ring.planar, ring.planar.length / 2, ax, ay, bx, by);
  }

  /** Is a world position inside the ring at `index` (the same polygon that
   * `blocks` fences with)? */
  ringContainsAt(index: number, position: Vector3): boolean {
    const ring = this.rings[index];
    return ring ? this.ringContains(ring, position) : false;
  }

  /** The first active ring whose closed polygon contains `position`, or null. */
  containsPosition(position: Vector3): Ring | null {
    for (const ring of this.rings) {
      if (ring.fadeAt >= 0) continue;
      if (this.ringContains(ring, position)) return ring;
    }
    return null;
  }

  private ringContains(ring: Ring, position: Vector3): boolean {
    const n = ring.plane.normal;
    const length = position.length() || 1;
    if ((position.x * n.x + position.y * n.y + position.z * n.z) / length < 0.2) return false;
    project(ring.plane, position.x, position.y, position.z, this.flat);
    return pointInPolygon(this.flat[0], this.flat[1], ring.planar);
  }

  /** Build the stable planar identity of a canonical closed ring. Every ring
   * (freshly closed or restored from a save) goes through this same function,
   * so containment and collision agree with the visible cord. */
  private ringIdentity(points: ArrayLike<number>): Pick<Ring, 'plane' | 'planar' | 'bounds' | 'center' | 'radius'> {
    const circle = loopCircle(points, R2);
    const plane = tangentPlane(circle.center);
    const count = points.length / 3;
    const planar = new Float32Array(count * 2);
    const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    const flat: [number, number] = [0, 0];
    for (let i = 0; i < count; i++) {
      project(plane, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], flat);
      planar[i * 2] = flat[0];
      planar[i * 2 + 1] = flat[1];
      if (flat[0] < bounds[0]) bounds[0] = flat[0];
      if (flat[1] < bounds[1]) bounds[1] = flat[1];
      if (flat[0] > bounds[2]) bounds[2] = flat[0];
      if (flat[1] > bounds[3]) bounds[3] = flat[1];
    }
    return { plane, planar, bounds, center: circle.center, radius: circle.radius };
  }

  /** Advance; returns a closed loop when the path crossed itself this frame,
   * or 'empty' when the spool ran out. */
  update(frame: LassoFrame): ClosedLoop | 'empty' | null {
    this.now = frame.time;
    threadClock.value = frame.time;
    this.updateRings();
    if (this.state === 'reeling') {
      const u = (this.now - this.reelStart) / this.reelDuration;
      const uniforms = this.live.material.uniforms;
      if (u >= 1) {
        // The temporary line is fully reeled in: drop its path and plane so no
        // stale yarn can fence (blocks already ignores the reeling state).
        this.live.clear();
        this.recorder.clear();
        this.planar.fill(0);
        this.plane = null;
        this.state = 'idle';
        return null;
      }
      uniforms.uClip.value = this.reelLength * (1 - u * u);
      uniforms.uReel.value = 1;
      return null;
    }
    if (this.state !== 'laying') return null;
    let closed: ClosedLoop | null = null;
    if (frame.grounded && !this.recorder.full) {
      this.lifted.copy(frame.playerPosition).addScaledVector(frame.playerNormal, THREAD_LIFT);
      const before = this.recorder.count, beforeLength = this.recorder.length;
      const added = this.recorder.record(this.lifted.x, this.lifted.y, this.lifted.z, this.drape);
      if (added) {
        this.laid += this.recorder.length - beforeLength;
        const index = Math.floor(this.laid / STEP_DISTANCE);
        if (index > this.stepIndex) { this.stepIndex = index; this.onStep(index); }
        this.writePlanar(before);
        // test each new segment in order (a fast step may add several)
        for (let c = before + 1; c <= this.recorder.count; c++) {
          const length = this.lengthTo(c);
          const closure = findClosure(this.planar, c, length);
          if (!closure) continue;
          const polygon = loopPolygon(this.planar, c, closure);
          if (polygonArea(polygon) < 0.35) continue;
          closed = this.close(c, closure);
          break;
        }
        if (!closed) this.live.commit(this.recorder.points, this.recorder.count);
      }
    }
    if (closed) return closed;
    if (this.recorder.full) { this.cancel(); return 'empty'; }
    // live span from the last laid point to the spool
    const spool = frame.spoolTip ?? frame.playerPosition;
    const popping = (this.now - this.popAt) / 0.3;
    if (popping < 1) this.tip.lerpVectors(this.stake.position, spool, easeOutBack(popping));
    else this.tip.copy(spool);
    const span = Math.hypot(this.tip.x - this.recorder.lastX(), this.tip.y - this.recorder.lastY(), this.tip.z - this.recorder.lastZ());
    const sag = popping < 1 ? 0 : liveSag(Math.min(span, 30), this.recorder.remaining, false);
    this.live.setTail(this.recorder.points, this.recorder.count, this.tip.x, this.tip.y, this.tip.z, sag, 0, this.now);
    const left = this.recorder.remaining;
    this.live.material.uniforms.uFlash.value = left < 0.2 ? (1 - left / 0.2) * 0.2 * (0.5 + 0.5 * Math.sin(this.now * 9)) : 0;
    return null;
  }

  private lengthTo(count: number): number {
    const p = this.recorder.points;
    let length = 0;
    for (let i = 1; i < count; i++) length += Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2], p[i * 3 + 2] - p[i * 3 - 1]);
    return length;
  }

  private close(count: number, closure: Parameters<typeof loopPoints>[2]): ClosedLoop {
    const raw = loopPoints(this.recorder.points, count, closure);
    // addRing canonicalizes the walked coil and derives its stable plane/polygon;
    // the returned loop, the fence and the saved points all share that identity.
    this.addRing(raw, true);
    const ring = this.rings[this.rings.length - 1];
    this.live.clear();
    this.recorder.clear();
    this.planar.fill(0);
    this.plane = null;
    this.state = 'idle';
    this.stake.visible = false;
    return {
      points: ring.points,
      center: ring.center,
      radius: ring.radius,
      contains: (position: Vector3) => this.ringContains(ring, position),
    };
  }

  /** Canonicalize a freshly walked coil: simplify to a compact polyline and
   * round to save resolution, then build its cord and planar identity. */
  addRing(points: ArrayLike<number>, pulse: boolean): number[] {
    const canonical = quantize(simplifyPath(points, points.length / 3, 0.01, 0.9));
    return this.insertRing(canonical, pulse);
  }

  /** Rebuild a ring from a saved coil. Saved points are already canonical
   * (the exact array `lastRing()` persisted), so we only re-quantize (an
   * idempotent rounding) and never re-simplify: the restored coil keeps the
   * exact position/orientation and the same inside/fence geometry. */
  restoreRing(points: ArrayLike<number>): number[] {
    const canonical = quantize(Array.from({ length: points.length }, (_, i) => points[i]));
    return this.insertRing(canonical, false);
  }

  private insertRing(canonical: number[], pulse: boolean): number[] {
    const cord = this.makeCord(11 + this.rings.length * 3.1);
    cord.settle(Float32Array.from(canonical), canonical.length / 3);
    const identity = this.ringIdentity(canonical);
    this.rings.push({
      cord, length: cord.length, pulseAt: pulse ? this.now : -100,
      points: canonical, fadeAt: -1, ...identity,
    });
    this.enforceRingLimit();
    return canonical;
  }

  /** Keep the session ring set bounded by the same RING_LIMIT as the save.
   * When a new coil pushes past the limit the oldest active ring starts its
   * zip-away (its GPU resources are released when the animation finishes);
   * if rings are added faster than frames pump, retire the oldest immediately
   * so the geometric resource count can never grow without bound. */
  private enforceRingLimit(): void {
    let guard = 0;
    while (this.rings.length > RING_LIMIT && guard++ < RING_LIMIT + 4) {
      const oldestActive = this.rings.find(ring => ring.fadeAt < 0);
      if (oldestActive && this.rings.length <= RING_LIMIT + 1) {
        oldestActive.fadeAt = this.now;
        break;
      }
      this.dropRingAt(0);
    }
  }

  /** Points of the newest ring (to save it). */
  lastRing(): number[] | null { return this.rings[this.rings.length - 1]?.points ?? null; }

  /** An empty loop: zip the newest ring away. */
  fadeLast(): void {
    const ring = this.rings[this.rings.length - 1];
    if (ring) ring.fadeAt = this.now + 0.5;
  }

  private updateRings(): void {
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const ring = this.rings[i];
      const uniforms = ring.cord.material.uniforms;
      if (ring.fadeAt >= 0 && this.now >= ring.fadeAt) {
        const u = (this.now - ring.fadeAt) / 0.7;
        if (u >= 1) { this.dropRingAt(i); continue; }
        uniforms.uClip.value = ring.length * (1 - u * u);
        uniforms.uReel.value = 1;
        continue;
      }
      const u = (this.now - ring.pulseAt) / 1.4;
      if (u >= 0 && u < 1) { uniforms.uPulse.value = u * ring.length; uniforms.uFlash.value = 0.5 * (1 - u); }
      else if (uniforms.uPulse.value !== -1) { uniforms.uPulse.value = -1; uniforms.uFlash.value = 0; }
    }
  }

  /** Remove a ring and release its GPU resources (tube geometry + material). */
  private dropRingAt(index: number): void {
    const ring = this.rings[index];
    if (!ring) return;
    ring.cord.mesh.removeFromParent();
    ring.cord.geometry.dispose();
    ring.cord.material.dispose();
    this.rings.splice(index, 1);
  }

  /** Drop the live lasso and every ring (restart / test teardown). */
  reset(): void {
    this.live.clear();
    this.recorder.clear();
    this.planar.fill(0);
    this.plane = null;
    this.state = 'idle';
    this.stake.visible = false;
    for (let i = this.rings.length - 1; i >= 0; i--) this.dropRingAt(i);
  }
}
