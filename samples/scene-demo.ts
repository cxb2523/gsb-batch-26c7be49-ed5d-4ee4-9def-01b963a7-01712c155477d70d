import { mountComposedTake, type CameraMode, type MountedTake } from '../src/composed-take.js';

/**
 * Demo and probe surface for the keyed scene camera.
 *
 * One long-lived `mountComposedTake` owns the stage for the page's whole
 * lifetime, so an animation switch goes through the same player the frame loop
 * draws: no reload, no second mount, and no camera state from the take that was
 * playing survives the switch — the next frame samples the newly selected
 * take's own keyed framing. The take owns the camera, the backdrop coverage
 * guard and the scene handoff; the page only drives the player and reads back
 * what the take presents.
 *
 * `window.__sceneDemo` exposes that same runtime for deterministic browser
 * probes: switch / pause / drag / recenter / read state / a fixed-cost burst.
 */

const FIXTURE_ROOT = 'tests/fixtures/scene-camera/eased';
const FIGURE_SLOTS = [
  'actor:background',
  'actor:torso',
  'actor:lantern',
  'actor:face',
  'actor:eye_r',
  'actor:eye_l',
] as const;

const TAKES = [
  { name: 'idle', loop: true, label: 'Idle — looping keyframe camera' },
  { name: 'shot', loop: false, label: 'Shot — one-shot push and pan' },
] as const;

export interface SceneDemoState {
  readonly ready: boolean;
  readonly animation: string | null;
  readonly animationTime: number | null;
  readonly trackTime: number | null;
  readonly paused: boolean;
  readonly mode: CameraMode;
  readonly requestedMode: CameraMode;
  readonly backendActive: string | null;
  readonly refusal: { code: string; message: string } | null;
  readonly target: { x: number; y: number } | null;
  readonly offsets: Readonly<Record<string, { x: number; y: number }>> | null;
  readonly coverage: { opaque: number; total: number; width: number; height: number } | null;
  readonly frameCostEmaMs: number;
}

export interface SceneBurstResult {
  readonly frames: number;
  readonly renderTimes: readonly number[];
  readonly blockAverages: readonly number[];
  readonly firstHalfAvg: number;
  readonly lastHalfAvg: number;
  readonly ratio: number;
  readonly errors: readonly string[];
  readonly canvasCount: number;
  readonly opaqueLast: number;
}

export interface SceneGeometry {
  /** The backdrop plate's posed corners, world space, Y up (BL, UL, UR, BR). */
  readonly backdrop: readonly number[] | null;
  /** The figure's posed bounding box in world space: min x, min y, max x, max y. */
  readonly figure: readonly number[] | null;
  readonly animation: string | null;
  readonly animationTime: number | null;
}

export interface SceneDemoApi {
  readonly ready: Promise<SceneDemoState>;
  switchAnimation(name: string, options?: { paused?: boolean }): SceneDemoState;
  setPaused(paused: boolean): void;
  seek(timeSeconds: number): void;
  /** Advance the take by exactly `seconds` and draw once, outside the rAF clock. */
  step(seconds: number): SceneDemoState;
  setCameraMode(mode: CameraMode): void;
  drag(normalizedX: number, normalizedY: number): void;
  recenter(): void;
  state(withCoverage?: boolean): SceneDemoState;
  /** The take's authored pose at its current phase: the framing the camera shows. */
  geometry(): SceneGeometry;
  frameTimings(): number[];
  measureBurst(frames?: number): SceneBurstResult;
  dispose(): void;
}

declare global {
  interface Window {
    __sceneDemo?: SceneDemoApi;
  }
}

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function formatSeconds(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(2)} s`;
}

function formatPoint(point: { x: number; y: number } | null): string {
  if (!point) return '—';
  const px = (value: number) => (Math.round(value * 10) / 10).toFixed(1);
  return `${px(point.x)}, ${px(point.y)} px`;
}

export async function mountSceneDemo(): Promise<SceneDemoApi> {
  const stage = element<HTMLDivElement>('stage');
  const animationSelect = element<HTMLSelectElement>('animation-select');
  const playPauseButton = element<HTMLButtonElement>('play-pause');
  const cameraSelect = element<HTMLSelectElement>('camera-mode');
  const recenterButton = element<HTMLButtonElement>('recenter');
  const status = element<HTMLParagraphElement>('status');
  const readoutAnimation = element<HTMLOutputElement>('readout-animation');
  const readoutTime = element<HTMLOutputElement>('readout-time');
  const readoutPlay = element<HTMLOutputElement>('readout-play');
  const readoutMode = element<HTMLOutputElement>('readout-mode');
  const readoutTarget = element<HTMLOutputElement>('readout-target');
  const readoutShifts = element<HTMLOutputElement>('readout-shifts');
  const readoutFrame = element<HTMLOutputElement>('readout-frame');
  const readoutCoverage = element<HTMLOutputElement>('readout-coverage');

  for (const take of TAKES) {
    const option = document.createElement('option');
    option.value = take.name;
    option.textContent = take.label;
    animationSelect.append(option);
  }

  const params = new URLSearchParams(location.search);
  const backendParam = params.get('backend');
  const backend = backendParam === 'canvas2d' || backendParam === 'webgl' ? backendParam : undefined;
  const initialMode: CameraMode = cameraSelect.value === 'fixed' || cameraSelect.value === 'parallax'
    ? cameraSelect.value
    : 'pan';

  const take: MountedTake = await mountComposedTake(stage, {
    modelUrl: `${FIXTURE_ROOT}/skeleton.model.json`,
    sceneReportUrl: `${FIXTURE_ROOT}/report.json`,
    animation: 'idle',
    loop: true,
    camera: initialMode,
    // The page owns the single frame clock so interaction, readouts and the
    // cost ring share one deterministic path.
    autoStart: false,
    ...(backend ? { backend } : {}),
    pointerTurn: false,
    planes: {
      backdrop: { role: 'backdrop', slots: ['backdrop'], baked: { bone: 'backdrop' } },
      figure: { role: 'figure', slots: [...FIGURE_SLOTS] },
      foreground: { role: 'overlay', slots: ['foreground'], gain: 0.55, baked: { bone: 'foreground' } },
    },
  });

  let paused = false;
  let requestedMode: CameraMode = initialMode;
  let disposed = false;
  let bursting = false;
  let frameCostEmaMs = 0;
  const frameRing: number[] = [];
  const FRAME_RING_CAPACITY = 300;

  let probeCtx: CanvasRenderingContext2D | null | undefined;
  function readCoverage(): SceneDemoState['coverage'] {
    try {
      if (probeCtx === undefined) probeCtx = take.canvas.getContext('2d');
      const ctx = probeCtx;
      if (!ctx) return null;
      const { width, height } = take.canvas;
      if (width === 0 || height === 0) return null;
      const data = ctx.getImageData(0, 0, width, height).data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] === 255) opaque += 1;
      return { opaque, total: width * height, width, height };
    } catch {
      return null;
    }
  }

  function currentState(withCoverage = true): SceneDemoState {
    const entry = take.player.entry(0);
    return {
      ready: true,
      animation: entry?.animation ?? null,
      animationTime: entry?.animationTime ?? null,
      trackTime: entry?.trackTime ?? null,
      paused,
      mode: take.mode,
      requestedMode,
      backendActive: (take.player.renderer as { backendActive?: string }).backendActive ?? null,
      refusal: take.refusal ? { code: take.refusal.code, message: take.refusal.message } : null,
      target: { ...take.cameraTarget },
      offsets: { ...take.offsets },
      coverage: withCoverage ? readCoverage() : null,
      frameCostEmaMs,
    };
  }

  function showStatus(message: string, refused = false): void {
    status.textContent = message;
    status.toggleAttribute('data-refused', refused);
  }

  function syncPlayButton(): void {
    playPauseButton.textContent = paused ? 'Play' : 'Pause';
    playPauseButton.setAttribute('aria-pressed', String(paused));
    readoutPlay.textContent = paused ? 'paused' : 'playing';
  }

  function setPaused(next: boolean): void {
    if (disposed) return;
    paused = next;
    if (paused) take.player.pause();
    else take.player.resume();
    syncPlayButton();
  }

  function seek(timeSeconds: number): void {
    if (disposed || !Number.isFinite(timeSeconds) || timeSeconds < 0) return;
    take.player.seek(timeSeconds);
  }

  function step(seconds: number): SceneDemoState {
    if (disposed) throw new Error('The scene demo is disposed');
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error('step needs finite nonnegative seconds');
    take.advance(seconds, seconds);
    take.render();
    return currentState();
  }

  function geometry(): SceneGeometry {
    const frame = take.player.posedFrame();
    const backdrop = frame.order.find(slot => slot.slot === 'backdrop');
    const corners = backdrop?.kind === 'region' ? backdrop.corners : null;
    const figurePoints = frame.order
      .filter(slot => FIGURE_SLOTS.includes(slot.slot as (typeof FIGURE_SLOTS)[number]))
      .flatMap(slot => slot.kind === 'region' ? slot.corners : slot.vertices);
    const xs = figurePoints.filter((_, i) => i % 2 === 0);
    const ys = figurePoints.filter((_, i) => i % 2 === 1);
    const figure = figurePoints.length
      ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      : null;
    const entry = take.player.entry(0);
    return {
      backdrop: corners,
      figure,
      animation: entry?.animation ?? null,
      animationTime: entry?.animationTime ?? null,
    };
  }

  function switchAnimation(name: string, options: { paused?: boolean } = {}): SceneDemoState {
    const definition = TAKES.find(candidate => candidate.name === name);
    if (!definition) throw new Error(`Unknown scene animation ${JSON.stringify(name)}`);
    if (disposed) throw new Error('The scene demo is disposed');
    // One live player: play() restarts the take at its first frame and releases
    // a pause, so the new take's own keyed framing is the next rendered frame.
    take.player.play(definition.name, { loop: definition.loop });
    animationSelect.value = definition.name;
    const hold = options.paused === true;
    setPaused(hold);
    showStatus(`${definition.label} — ${definition.loop ? 'loops at the seam' : 'plays once and holds the end'}.`
      + (hold ? ' Paused.' : ''));
    // A switch is a state change: show its readouts now, not on the next
    // readout throttle tick.
    refreshReadouts(performance.now());
    return currentState();
  }

  function setCameraMode(mode: CameraMode): void {
    if (disposed) return;
    requestedMode = mode;
    cameraSelect.value = mode;
    try {
      take.setCamera(mode);
      if (take.refusal) showStatus(`${take.refusal.message} Active camera: ${take.mode}.`, true);
      else if (mode === 'fixed') showStatus('Fixed keyed framing.');
      else if (mode === 'pan') showStatus('Pan: drag the stage to move the whole scene.');
      else showStatus('Parallax: drag the stage to move the planes by depth.');
      refreshReadouts(performance.now());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`${message} Active camera: ${take.mode}.`, true);
      cameraSelect.value = take.mode;
      requestedMode = take.mode;
    }
  }

  function drag(normalizedX: number, normalizedY: number): void {
    if (disposed) return;
    const nx = Math.max(-1, Math.min(1, normalizedX));
    const ny = Math.max(-1, Math.min(1, normalizedY));
    const box = take.canvas.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) return;
    take.canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerType: 'mouse',
      pointerId: 1,
      clientX: box.left + ((nx + 1) / 2) * box.width,
      clientY: box.top + ((1 - ny) / 2) * box.height,
    }));
  }

  function recenter(): void {
    if (disposed) return;
    // A cancelled primary pointer drives the runtime's leave path, easing the
    // camera target back to neutral.
    stage.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true, cancelable: true, isPrimary: true, pointerType: 'mouse', pointerId: 1,
    }));
    drag(0, 0);
  }

  playPauseButton.addEventListener('click', () => setPaused(!paused));
  animationSelect.addEventListener('change', () => {
    try {
      switchAnimation(animationSelect.value);
    } catch (error) {
      showStatus(error instanceof Error ? error.message : String(error), true);
    }
  });
  cameraSelect.addEventListener('change', () => setCameraMode(cameraSelect.value as CameraMode));
  recenterButton.addEventListener('click', recenter);

  // The page owns the frame clock so the same loop drives real interaction and
  // reports honest per-frame cost. The runtime's own loop is off (autoStart).
  let rafId = 0;
  let lastNow = performance.now();
  let lastReadoutAt = 0;
  let lastCoverageAt = 0;

  function recordCost(cost: number): void {
    frameCostEmaMs = frameCostEmaMs === 0 ? cost : frameCostEmaMs * 0.9 + cost * 0.1;
    frameRing.push(cost);
    if (frameRing.length > FRAME_RING_CAPACITY) frameRing.shift();
  }

  function updateReadouts(now: number): void {
    if (now - lastReadoutAt < 100) return;
    lastReadoutAt = now;
    refreshReadouts(now);
  }

  /** Write every readout now, ignoring the 100 ms readout throttle. */
  function refreshReadouts(now: number): void {
    const state = currentState(false);
    readoutAnimation.textContent = state.animation ?? '—';
    readoutTime.textContent = `${formatSeconds(state.animationTime)} (track ${formatSeconds(state.trackTime)})`;
    readoutMode.textContent = state.mode === state.requestedMode ? state.mode : `${state.mode} (requested ${state.requestedMode})`;
    readoutTarget.textContent = formatPoint(state.target);
    const offsets = state.offsets;
    readoutShifts.textContent = offsets
      ? Object.entries(offsets).map(([plane, shift]) => `${plane} ${formatPoint(shift)}`).join(' · ')
      : '—';
    readoutFrame.textContent = `${frameCostEmaMs.toFixed(2)} ms/frame`;
    if (state.refusal) showStatus(`${state.refusal.code}: ${state.refusal.message} Active camera: ${state.mode}.`, true);
    if (now - lastCoverageAt > 500) {
      lastCoverageAt = now;
      const coverage = readCoverage();
      readoutCoverage.textContent = coverage
        ? `${coverage.opaque}/${coverage.total} opaque (${((coverage.opaque / coverage.total) * 100).toFixed(1)}%)`
        : 'readback unavailable';
    }
  }

  function tick(now: number): void {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);
    const elapsed = Math.min(0.05, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    if (bursting) return;
    const started = performance.now();
    try {
      take.advance(elapsed, elapsed);
      take.render();
      const cost = performance.now() - started;
      recordCost(cost);
    } catch (error) {
      // The take falls back to Fixed for coverage refusals and records them on
      // `refusal`; anything else is surfaced but must not kill the page loop.
      showStatus(error instanceof Error ? error.message : String(error), true);
    }
    updateReadouts(now);
  }
  rafId = requestAnimationFrame(tick);

  function measureBurst(frameCount = 200): SceneBurstResult {
    if (disposed) throw new Error('The scene demo is disposed');
    bursting = true;
    const renderTimes: number[] = [];
    const errors: string[] = [];
    try {
      for (let i = 0; i < frameCount; i += 1) {
        if (i % 20 === 0) {
          const shot = (i / 20) % 2 === 1;
          try {
            take.player.play(shot ? 'shot' : 'idle', { loop: !shot });
          } catch (error) {
            errors.push(`switch ${i}: ${String(error)}`);
          }
        }
        drag(Math.sin(i * 0.35) * 0.9, Math.cos(i * 0.23) * 0.9);
        try {
          take.advance(1 / 60, 1 / 60);
          const started = performance.now();
          take.render();
          renderTimes.push(performance.now() - started);
        } catch (error) {
          errors.push(`frame ${i}: ${String(error)}`);
        }
      }
    } finally {
      bursting = false;
      lastNow = performance.now();
      // Leave the page on the looping idle take at its start for a clean state.
      switchAnimation('idle', { paused: false });
    }
    const average = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
    const blockAverages: number[] = [];
    for (let i = 0; i < renderTimes.length; i += 20) blockAverages.push(average(renderTimes.slice(i, i + 20)));
    const half = Math.floor(renderTimes.length / 2);
    const firstHalfAvg = average(renderTimes.slice(0, half));
    const lastHalfAvg = average(renderTimes.slice(half));
    const coverage = readCoverage();
    return {
      frames: renderTimes.length,
      renderTimes,
      blockAverages,
      firstHalfAvg,
      lastHalfAvg,
      ratio: lastHalfAvg / Math.max(firstHalfAvg, 1e-9),
      errors,
      canvasCount: stage.querySelectorAll('canvas').length,
      opaqueLast: coverage?.opaque ?? 0,
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('pagehide', onPageHide);
    take.dispose();
    delete window.__sceneDemo;
  }

  function onPageHide(event: PageTransitionEvent): void {
    if (!event.persisted) dispose();
  }
  window.addEventListener('pagehide', onPageHide);

  syncPlayButton();
  setCameraMode(initialMode);
  showStatus('Drag the stage to pan. Switch animations live; the idle camera loops at its seam.');
  updateReadouts(performance.now() + 1000);

  const api: SceneDemoApi = {
    ready: Promise.resolve(currentState()),
    switchAnimation,
    setPaused,
    seek,
    step,
    setCameraMode,
    drag,
    recenter,
    state: currentState,
    geometry,
    frameTimings: () => [...frameRing],
    measureBurst,
    dispose,
  };
  window.__sceneDemo = api;
  return api;
}
