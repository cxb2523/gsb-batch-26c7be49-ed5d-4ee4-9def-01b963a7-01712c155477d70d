#!/usr/bin/env node
'use strict';

/**
 * Spike Sprint — Round-Flow Cohesion Regression Suite (2026-12-10)
 *
 * Covers the playable-flow break fixes:
 *  - Hero trap cooldown: integer frame countdown, cooldownReady guaranteed on the
 *    exact zero frame, UI progress always derived from authoritative sim state.
 *  - Spiked barrel: warning and touch verdict share one geometry pipeline; contact
 *    ends the round only while the runner is stuck; no premature/delayed kills.
 *  - Timeout rounds are not deaths; settlement text distinguishes timeout vs barrel.
 *  - Replay determinism: same seed + same inputs reproduce per-frame snapshots and
 *    end reason, including multiplayer/timeout, surviving a storage-style round trip.
 *  - Long-run stability: bounded entity arrays and steady per-tick step cost.
 *
 * Zero external dependencies (Node.js built-ins only).
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const Sim = require(path.join(ROOT, 'src', 'sim', 'core.js'));
const Replay = require(path.join(ROOT, 'src', 'sim', 'replay.js'));
const ReplayStore = require(path.join(ROOT, 'src', 'storage', 'replays.js'));
const INDEX_PATH = path.join(ROOT, 'index.html');

const results = [];
const pending = [];
function runTest(id, name, fn) {
  pending.push((async () => {
    try {
      const detail = await fn();
      results.push({ id, name, status: 'PASS', detail: detail || '' });
      console.log(`[PASS] ${id}: ${name}${detail ? ' — ' + detail : ''}`);
    } catch (err) {
      results.push({ id, name, status: 'FAIL', detail: err && err.message ? err.message : String(err) });
      console.error(`[FAIL] ${id}: ${name} — ${err && err.stack ? err.stack : err}`);
    }
  })());
}

console.log('========================================================================');
console.log('Spike Sprint — Round-Flow Cohesion Regression Suite');
console.log(`Node: ${process.version} | SIM_VERSION: ${Sim.SIM_VERSION} | FORMAT_V: ${Replay.REPLAY_FORMAT_VERSION}`);
console.log('========================================================================');

// ── 1. Cooldown: integer frames, guaranteed ready event on the zero frame ──────
runTest('RF-CD-01', 'Cooldown counts down in whole frames and always emits cooldownReady exactly when it hits zero', () => {
  for (const tier of ['easy', 'normal', 'hard', 'insane']) {
    const sim = Sim.createSim({ modeKey: 'hero', heroDiff: tier, seed: 4242 });
    assert.strictEqual(sim.triggerHeroSpawn('pit'), true);
    const total = sim.state.heroCooldownTotal;
    assert.ok(Number.isInteger(total) && total > 0, `${tier}: total must be a positive integer frame count`);
    let readySeenAt = -1;
    for (let i = 0; i < total + 2 && sim.state.gameState === 'playing'; i++) {
      const res = sim.step();
      assert.ok(Number.isInteger(sim.state.heroCooldownRemaining), `${tier}: remaining must stay integral`);
      if (res.events.includes('cooldownReady')) {
        assert.strictEqual(readySeenAt, -1, `${tier}: cooldownReady must fire at most once per cycle`);
        readySeenAt = sim.state.simTicks;
        assert.strictEqual(sim.state.heroCooldownRemaining, 0, `${tier}: ready frame must report zero remaining`);
      }
    }
    assert.strictEqual(readySeenAt, total, `${tier}: ready expected on frame ${total}, got ${readySeenAt}`);
    assert.strictEqual(sim.state.heroCooldownRemaining, 0);
    // A new trap is accepted the instant the cooldown is zero.
    assert.strictEqual(sim.triggerHeroSpawn('bush'), true, `${tier}: spawn must be accepted immediately after ready`);
  }
  return 'All 4 tiers: exact-frame ready, zero residual, immediate re-arm';
});

runTest('RF-CD-02', 'Cooldown progress ratio always equals remaining/total (UI can never drift from sim)', () => {
  const sim = Sim.createSim({ modeKey: 'hero', heroDiff: 'hard', seed: 99 });
  sim.triggerHeroSpawn('enemy');
  const total = sim.state.heroCooldownTotal;
  let observed = 0;
  while (sim.state.heroCooldownRemaining > 0 && sim.state.gameState === 'playing') {
    sim.step();
    observed++;
    const pct = (1 - sim.state.heroCooldownRemaining / total) * 100;
    const expectedPct = (observed / total) * 100;
    assert(Math.abs(pct - expectedPct) < 1e-9, 'Displayed percentage diverges from frame ratio');
    assert(sim.state.heroCooldownRemaining >= 0 && sim.state.heroCooldownRemaining <= total);
  }
  return `Drain over ${observed}/${total} frames matches frame-exact percentage at every step`;
});

// ── 2. Barrel: one geometry pipeline for warn + touch, stuck-gated ─────────────
runTest('RF-BR-01', 'Barrel warning fires within the configured gap and touch kills exactly at runner contact while stuck', () => {
  const sim = Sim.createSim({ modeKey: 'villain', seed: 1 });
  const p = sim.state.player;
  sim.state.pipes.push({ x: p.x + p.w - 4, w: 34, h: 45 });

  let warnTick = -1, warnGap = Infinity, killTick = -1, edgeAtKill = NaN, edgeBeforeKill = NaN;
  while (sim.state.gameState === 'playing' && sim.state.simTicks < 600) {
    const res = sim.step();
    const edge = Sim.getBarrelSpikeEdge(sim.state.barrelCatchUp, p.x);
    if (res.events.includes('barrelWarn')) {
      warnTick = sim.state.simTicks;
      warnGap = p.x - edge;
    }
    if (res.stopCause === 'barrel') {
      killTick = sim.state.simTicks;
      edgeAtKill = edge;
      break;
    }
    edgeBeforeKill = edge;
  }
  assert(warnTick > 0, 'barrelWarn event must fire while stuck');
  assert(warnGap <= Sim.BARREL_WARN_GAP_PX + 1e-9, `warn gap ${warnGap} exceeds ${Sim.BARREL_WARN_GAP_PX}px`);
  assert(killTick > warnTick, 'kill must come at or after the warning');
  assert(edgeAtKill + 1e-9 >= p.x, 'kill frame: spike tip must be at or past runner left edge');
  assert(edgeBeforeKill < p.x, 'frame before kill: spike tip must still be short of the runner (no premature kill)');
  assert.strictEqual(sim.state.stopCause, 'barrel');
  return `warn@${warnTick} (gap ${warnGap.toFixed(1)}px), contact@${killTick} (edge ${edgeAtKill.toFixed(1)} vs x=${p.x})`;
});

runTest('RF-BR-02', 'Barrel can never end the round while the runner is not stuck, regardless of catch-up', () => {
  const sim = Sim.createSim({ modeKey: 'villain', seed: 2 });
  assert.strictEqual(sim.state.player.stuck, false);
  sim.state.barrelCatchUp = 0.95; // spike tip rendered well past the runner
  const res = sim.step();
  assert.strictEqual(res.stopCause, null);
  assert.strictEqual(sim.state.gameState, 'playing');
  // catch-up relaxes back down while free
  assert(sim.state.barrelCatchUp < 0.95);
  return 'Forced-high catch-up with no stuck state produces no kill and relaxes';
});

runTest('RF-BR-03', 'Warning re-arms after the runner jumps free and gets stuck again', () => {
  const sim = Sim.createSim({ modeKey: 'villain', seed: 3 });
  const p = sim.state.player;
  sim.state.pipes.push({ x: p.x + p.w - 4, w: 34, h: 45 });
  let warns = 0;
  let phase = 0;
  for (let i = 0; i < 600 && sim.state.gameState === 'playing'; i++) {
    const res = sim.step();
    if (res.events.includes('barrelWarn')) warns++;
    // Phase 1: once warned, jump free before contact.
    if (phase === 0 && warns === 1 && p.stuck) {
      sim.startJump();
      assert.strictEqual(p.stuck, false);
      phase = 1;
    }
    // Phase 2: after landing, place a fresh bush at the runner to re-stuck.
    if (phase === 1 && p.onGround && !p.stuck) {
      sim.state.pipes.push({ x: p.x + p.w - 4, w: 34, h: 45 });
      phase = 2;
    }
  }
  assert(warns >= 2, `expected warning to re-arm after re-stuck, got ${warns}`);
  return `Warning fired ${warns} times across stuck -> free -> stuck`;
});

// ── 3. Timeout is not a death; causes stay distinguishable ─────────────────────
runTest('RF-TO-01', 'Timeout rounds end with stopCause=timeout and player.dead=false; barrel kills stay deadly', () => {
  const timed = Sim.createSim({ modeKey: 'multiplayer', seed: 7 });
  let t = 0;
  while (timed.state.gameState === 'playing') {
    if (t % 120 === 0) timed.startJump();
    if (t % 120 === 10) timed.endJump();
    timed.step();
    t++;
  }
  assert.strictEqual(timed.state.stopCause, 'timeout');
  assert.strictEqual(timed.state.player.dead, false);
  assert.strictEqual(timed.state.simTicks, Sim.MP_MAX_TICKS);

  const crashed = Sim.createSim({ modeKey: 'villain', seed: 1 });
  crashed.state.pipes.push({ x: crashed.state.player.x + crashed.state.player.w - 4, w: 34, h: 45 });
  while (crashed.state.gameState === 'playing') crashed.step();
  assert.strictEqual(crashed.state.stopCause, 'barrel');
  assert.strictEqual(crashed.state.player.dead, true);

  const cfg = Sim.resolveModeConfig('multiplayer', 'hard');
  assert(cfg.causeLabels.timeout && cfg.causeLabels.barrel, 'Settlement text must define both causes');
  assert.notStrictEqual(cfg.causeLabels.timeout, cfg.causeLabels.barrel);
  return 'timeout => alive with distinct text; barrel => dead';
});

// ── 4. Replay determinism + storage round trip (incl. multiplayer/timeout) ─────
runTest('RF-RP-01', 'Same seed + same input sequence reproduces per-frame snapshots, score, cooldown and end reason', () => {
  const scenarios = [
    { modeKey: 'villain', seed: 31337, capTicks: 30000, ops: (s, t) => { if (t % 90 === 0) s.startJump(); if (t % 90 === 12) s.endJump(); } },
    { modeKey: 'hero', heroDiff: 'hard', seed: 31338, capTicks: 30000, ops: (s, t) => { if (t % 40 === 5 && s.sim.state.heroCooldownRemaining === 0) s.triggerHeroSpawn(['pit', 'bush', 'enemy'][((t / 40) | 0) % 3]); } },
    { modeKey: 'multiplayer', seed: 31339, capTicks: Sim.MP_MAX_TICKS + 10, ops: (s, t) => {
      if (t % 200 === 30 && s.sim.state.heroCooldownRemaining === 0) s.triggerHeroSpawn('bush');
      if (t % 90 === 0) s.startJump();
      if (t % 90 === 12) s.endJump();
    } },
  ];
  for (const sc of scenarios) {
    function oneRun() {
      const rec = Replay.createRecorder(sc, Sim);
      const frames = [];
      let t = 0;
      while (rec.sim.state.gameState === 'playing') {
        sc.ops(rec, t);
        rec.step();
        frames.push(rec.sim.getSnapshot());
        t++;
        if (t > sc.capTicks) throw new Error('run exceeded tick bound');
      }
      return { rec, frames, env: rec.finalize() };
    }
    const a = oneRun();
    const b = oneRun();
    assert.strictEqual(a.env.finalTick, b.env.finalTick, `${sc.modeKey}: finalTick drift`);
    assert.strictEqual(a.env.finalScore, b.env.finalScore, `${sc.modeKey}: score drift`);
    assert.strictEqual(a.env.stopCause, b.env.stopCause, `${sc.modeKey}: end reason drift`);
    if (JSON.stringify(a.frames) !== JSON.stringify(b.frames)) {
      const nn = Math.min(a.frames.length, b.frames.length);
      for (let i = 0; i < nn; i++) {
        if (JSON.stringify(a.frames[i]) !== JSON.stringify(b.frames[i])) {
          const diffs = [];
          for (const k of Object.keys(a.frames[i])) {
            if (JSON.stringify(a.frames[i][k]) !== JSON.stringify(b.frames[i][k])) {
              diffs.push(`${k}: A=${JSON.stringify(a.frames[i][k])} B=${JSON.stringify(b.frames[i][k])}`);
            }
          }
          throw new Error(`${sc.modeKey}: first frame drift at ${i}: ${diffs.join(' | ')}`);
        }
      }
      throw new Error(`${sc.modeKey}: frame count drift ${a.frames.length} vs ${b.frames.length}`);
    }

    // Independent replay verification against the recorded envelope.
    const ver = Replay.verifyReplay(a.env, Sim);
    assert.strictEqual(ver.ok, true, `${sc.modeKey}: ${ver.error}`);
    assert.strictEqual(ver.stopCause, a.env.stopCause);
    assert.strictEqual(ver.finalTick, a.env.finalTick);
    assert.deepStrictEqual(ver.snapshot, a.rec.sim.getSnapshot());
  }
  return 'Villain/Hero/Multiplayer: bit-identical reruns and verified replays';
});

runTest('RF-RP-02', 'Multiplayer timeout replay survives encode -> store -> load -> verify and restores the same round', () => {
  // No traps and no obstacles auto-spawn in multiplayer, so an untouched runner
  // survives to the round limit and ends on timeout.
  const rec = Replay.createRecorder({ modeKey: 'multiplayer', seed: 8888 }, Sim);
  while (rec.sim.state.gameState === 'playing') rec.step();
  const env = rec.finalize();
  assert.strictEqual(env.stopCause, 'timeout');

  // Storage round trip through the in-memory fallback (no IndexedDB in Node).
  const store = ReplayStore.createReplayStore({ indexedDB: null, navigator: null });
  return store.saveReplay('mp_timeout_1', env).then(saveRes => {
    assert.strictEqual(saveRes.ok, true);
    return store.loadReplay('mp_timeout_1', Replay, Sim);
  }).then(loaded => {
    assert.strictEqual(loaded.ok, true, loaded.error);
    const ver = Replay.verifyReplay(loaded.header, Sim);
    assert.strictEqual(ver.ok, true, ver.error);
    assert.strictEqual(ver.stopCause, 'timeout');
    assert.strictEqual(ver.finalTick, Sim.MP_MAX_TICKS);
    assert.deepStrictEqual(ver.snapshot, rec.sim.getSnapshot());
    return `Stored/loaded timeout replay verifies at tick ${ver.finalTick} with identical snapshot`;
  });
});

runTest('RF-RP-03', 'Tampered multiplayer replay (edited cause/score) is rejected via integrity hash', () => {
  const rec = Replay.createRecorder({ modeKey: 'multiplayer', seed: 55 }, Sim);
  while (rec.sim.state.gameState === 'playing') rec.step();
  const env = rec.finalize();
  assert.strictEqual(env.stopCause, 'timeout');
  const tamperedCause = Object.assign({}, env, { stopCause: 'barrel' });
  assert.strictEqual(Replay.decodeReplay(tamperedCause, Sim).ok, false);
  const tamperedScore = Object.assign({}, env, { finalScore: env.finalScore + 250 });
  assert.strictEqual(Replay.decodeReplay(tamperedScore, Sim).ok, false);
  // Unknown causes/modes remain invalid even with a recomputed hash.
  const bogus = Object.assign({}, env, { stopCause: 'laser' });
  bogus.integrityHash = Replay.computeIntegrityHash(bogus);
  assert.strictEqual(Replay.decodeReplay(bogus, Sim).ok, false);
  return 'Cause/score edits and unknown causes all rejected';
});

// ── 5. Long-run stability: bounded collections, no per-frame growth, steady cost ─
runTest('RF-PERF-01', 'Entity arrays stay bounded and per-tick step time stays stable across a full 120s round', () => {
  // No inputs: multiplayer never auto-spawns, so the runner survives all 7,200 ticks
  // and we can measure steady-state step cost over the whole round. Timing is taken
  // over fixed-size batches (not single ticks, where GC/JIT noise dominates at µs scale).
  const sim = Sim.createSim({ modeKey: 'multiplayer', seed: 2026 });
  const maxSeen = { enemies: 0, pits: 0, pipes: 0 };
  const BATCH = 300;
  const WARMUP_TICKS = 600;
  const windowAvgs = [];
  let t = 0;
  while (sim.state.gameState === 'playing') {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < BATCH && sim.state.gameState === 'playing'; i++) sim.step();
    const elapsedNs = Number(process.hrtime.bigint() - t0);
    t += BATCH;
    maxSeen.enemies = Math.max(maxSeen.enemies, sim.state.enemies.length);
    maxSeen.pits = Math.max(maxSeen.pits, sim.state.pits.length);
    maxSeen.pipes = Math.max(maxSeen.pipes, sim.state.pipes.length);
    if (t > WARMUP_TICKS) windowAvgs.push(elapsedNs / BATCH);
  }
  assert.strictEqual(sim.state.simTicks, Sim.MP_MAX_TICKS, 'perf run should reach the full round limit');
  assert(windowAvgs.length >= 20, `expected >=20 timing windows, got ${windowAvgs.length}`);
  // Off-screen entities are pruned every tick: counts must stay small and finite.
  assert(maxSeen.enemies < 20 && maxSeen.pits < 20 && maxSeen.pipes < 20,
    `entity counts grew unbounded: ${JSON.stringify(maxSeen)}`);
  const avg = windowAvgs.reduce((a, b) => a + b, 0) / windowAvgs.length;
  const sorted = [...windowAvgs].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const peak = sorted[sorted.length - 1];
  // On fast machines µs-scale windows are dominated by scheduler/GC jitter, so compare
  // the peak against the median (robust typical cost) with a generous ratio. The real
  // requirement — no growth trend across the round — is enforced separately below.
  assert(peak < median * 12, `unstable step cost median=${median.toFixed(0)}ns peak=${peak.toFixed(0)}ns`);
  const firstHalf = windowAvgs.slice(0, windowAvgs.length >> 1);
  const secondHalf = windowAvgs.slice(windowAvgs.length >> 1);
  const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  const later = mean(secondHalf);
  const earlier = mean(firstHalf);
  assert(later < earlier * 2, `step cost trending upward: early=${earlier.toFixed(0)}ns late=${later.toFixed(0)}ns`);
  // Absolute guard: a fixed-tick game step must remain far below one 60 Hz frame (16.7ms).
  assert(peak < 5_000_000, `step window too slow: ${(peak / 1e6).toFixed(2)}ms per tick`);
  return `${sim.state.simTicks} ticks; peak entities=${JSON.stringify(maxSeen)}; median=${(median / 1000).toFixed(2)}µs/tick, early=${(earlier / 1000).toFixed(2)}µs late=${(later / 1000).toFixed(2)}µs`;
});

// ── 6. Built single-file UI: cooldown button state mirrors sim; timeout not dead ─
const BUILT_SCRIPT = fs.readFileSync(INDEX_PATH, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];

function createBrowserEnv() {
  const elements = Object.create(null);
  class El {
    constructor(id) {
      this.id = id || '';
      this.tagName = 'DIV';
      this.value = '';
      this.disabled = false;
      this.children = [];
      this._text = '';
      this._props = {};
      this.style = { _v: {}, setProperty(k, v) { this._v[k] = v; }, getPropertyValue(k) { return this._v[k] || ''; }, display: '' };
      this._cls = new Set();
      this.classList = {
        add: (...c) => c.forEach(x => this._cls.add(x)),
        remove: (...c) => c.forEach(x => this._cls.delete(x)),
        contains: c => this._cls.has(c),
        toggle: (c, f) => { if (f === undefined) { this._cls.has(c) ? this._cls.delete(c) : this._cls.add(c); } else if (f) this._cls.add(c); else this._cls.delete(c); },
      };
      this._listeners = {};
    }
    get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text; }
    set textContent(v) { this.children = []; this._text = String(v); }
    appendChild(c) { this.children.push(c); return c; }
    setAttribute(k, v) { this._props[k] = String(v); }
    getAttribute(k) { return k in this._props ? this._props[k] : null; }
    addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); }
    dispatchEvent(e) { (this._listeners[e.type] || []).forEach(fn => fn(e)); return e; }
    click() { this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} }); }
    get offsetWidth() { return 100; }
    getContext() {
      const n = () => {};
      return { clearRect: n, fillRect: n, beginPath: n, moveTo: n, lineTo: n, arc: n, ellipse: n, fill: n, save: n, restore: n, scale: n, translate: n, rotate: n, fillText: n, measureText: () => ({ width: 10 }), createLinearGradient: () => ({ addColorStop: n }), setLineDash: n, quadraticCurveTo: n, bezierCurveTo: n, rect: n, clip: n, stroke: n, strokeRect: n, closePath: n, drawImage: n };
    }
  }
  const storage = new Map();
  const mockLS = { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) };
  class MockAC {
    constructor() { this.state = 'running'; this.currentTime = 0; this.sampleRate = 44100; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createOscillator() { return { type: '', frequency: { setValueAt() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAt() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createBuffer(c, l) { return { getChannelData: () => new Float32Array(l) }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    createBiquadFilter() { return { type: '', frequency: { setValueAt() {} }, connect() {} }; }
  }
  let nowMs = 1000;
  const doc = {
    activeElement: null, hidden: false, visibilityState: 'visible',
    getElementById: id => (elements[id] || (elements[id] = new El(id))),
    createElement: tag => new El(tag),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const win = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, AudioContext: MockAC, webkitAudioContext: MockAC, localStorage: mockLS, addEventListener() {} };
  const sandbox = {
    window: win, document: doc, localStorage: mockLS, Math,
    Float32Array, Uint8Array, Int16Array, Array, Object, Number, String, Boolean, JSON,
    Promise, Error, RegExp, Set, Map, isFinite, isNaN, parseInt, parseFloat,
    performance: { now: () => nowMs }, requestAnimationFrame: () => 1,
    console, setTimeout: () => 0, clearTimeout: () => {},
  };
  sandbox.globalThis = sandbox;
  const probe = `
;globalThis.__p = {
  get: () => ({
    gameState, cooldownRemaining: heroCooldownRemaining, cooldownTotal: heroCooldownTotal,
    btnCooling: spawnPitBtn.classList.contains('cooling'),
    btnAriaDisabled: spawnPitBtn.getAttribute('aria-disabled'),
    btnFill: spawnPitBtn.style.getPropertyValue('--cd-pct'),
    playerDead: player.dead,
    endTitle: document.getElementById('gameOverTitle').textContent,
    endFlavor: document.getElementById('endFlavor').textContent,
    endFlavorDisplay: document.getElementById('endFlavor').style.display,
    stopCause: activeSim ? activeSim.state.stopCause : null,
  }),
  fn: { startGame, stepActiveSim, triggerHeroSpawn, getActiveBestValue },
};`;
  vm.createContext(sandbox);
  vm.runInContext(BUILT_SCRIPT + probe, sandbox, { filename: 'index.html' });
  return { p: sandbox.__p, elements, tick: () => { nowMs += 1000 / 60; } };
}

runTest('RF-UI-01', 'Built UI cooldown buttons track sim frames: cooling -> exact ready flash frame -> re-arm', () => {
  const { p, tick } = createBrowserEnv();
  p.fn.startGame('hero', 4242);
  assert.strictEqual(p.get().btnCooling, false);
  assert.strictEqual(p.fn.triggerHeroSpawn('pit'), true);
  const total = p.get().cooldownTotal;
  assert.ok(total > 0);
  assert.strictEqual(p.get().btnCooling, true);
  assert.strictEqual(p.get().btnAriaDisabled, 'true');
  for (let i = 0; i < total - 1; i++) { tick(); p.fn.stepActiveSim(); }
  const beforeReady = p.get();
  assert.strictEqual(beforeReady.cooldownRemaining, 1);
  assert.strictEqual(beforeReady.btnCooling, true, 'button must stay cooling on the frame before zero');
  tick(); p.fn.stepActiveSim();
  const ready = p.get();
  assert.strictEqual(ready.cooldownRemaining, 0);
  assert.strictEqual(ready.btnCooling, false, 'cooling class must clear on the exact zero frame');
  assert.strictEqual(ready.btnAriaDisabled, 'false');
  assert.strictEqual(ready.btnFill, '100.0%');
  // Re-arm works immediately and the bar restarts from the sim value.
  assert.strictEqual(p.fn.triggerHeroSpawn('bush'), true);
  assert.strictEqual(p.get().btnCooling, true);
  return `Button mirrored ${total}-frame cooldown and re-armed on the ready frame`;
});

runTest('RF-UI-02', 'Built UI timeout settlement keeps the runner alive and shows the timeout flavor text', () => {
  const { p, tick } = createBrowserEnv();
  p.fn.startGame('multiplayer', 8888);
  // Drive straight to the round time limit without fatal traps.
  let guard = 0;
  while (p.get().gameState === 'playing' && guard < Sim.MP_MAX_TICKS + 5) {
    tick();
    p.fn.stepActiveSim();
    guard++;
  }
  const over = p.get();
  assert.strictEqual(over.gameState, 'over');
  assert.strictEqual(over.stopCause, 'timeout');
  assert.strictEqual(over.playerDead, false, 'timeout must not render the runner as dead');
  assert(over.endFlavorDisplay === 'block' && /survived/i.test(over.endFlavor), 'timeout flavor text must be visible');
  assert(/ROUND OVER/.test(over.endTitle));
  return `Timeout at tick ${guard}: runner alive, flavor="${over.endFlavor}"`;
});

(async function main() {
  // Await every registered test (sync or async) in definition order before summarizing.
  for (const job of pending) await job;
  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  console.log('========================================================================');
  console.log(`SUMMARY: ${passed}/${results.length} PASS, ${failed} FAIL`);
  console.log('========================================================================');
  if (failed > 0) process.exit(1);
})();
