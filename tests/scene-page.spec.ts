import { expect, test, type Page } from '@playwright/test';

/**
 * The keyed scene camera page: `scene.html` plays the public eased fixture,
 * whose `idle` and `shot` takes carry authored camera keyframes (push/zoom and
 * pan) and a backdrop plate that has to fill the stage at every phase.
 *
 * The page owns one long-lived composed take, so an animation switch, a pause,
 * a drag and a loop wrap all go through the same player and the same camera.
 * What it asserts, written before the first run:
 * - A1 every switched-and-paused take keeps the backdrop opaque edge to edge,
 *   and a page that reached that take/phase by switching draws the same pixels
 *   as a page that loaded it directly — no framing from the take before it.
 * - A2 the idle loop seam closes: the take stepped a whole duration draws the
 *   same geometry as at phase 0, and samples just either side of the seam stay
 *   covered with only the animation's own travel between them.
 * - A3 dragging while paused moves the backdrop and the figure together, reaches
 *   the stage's excursion limit, and leaves no exposed edge.
 * - A4 ten rapid switches then a pause leave one covered canvas whose pixels
 *   equal a fresh load of the final take.
 * - A5 a 200-frame drag-and-switch burst does not get slower: the second half
 *   costs no more than 1.5× the first, with no per-frame errors.
 *
 * The page's `window.__sceneDemo` drives the same runtime the UI uses. `TICK`
 * replaces the page's rAF clock so each assertion names the exact phase it
 * samples.
 */

type Point = { x: number; y: number };
type Coverage = { opaque: number; total: number; width: number; height: number };
type CameraMode = 'fixed' | 'pan' | 'parallax';
type DemoState = {
  animation: string | null; animationTime: number | null; trackTime: number | null; paused: boolean;
  mode: CameraMode; requestedMode: CameraMode; backendActive: string | null;
  refusal: { code: string; message: string } | null;
  target: Point; offsets: Record<string, Point>; coverage: Coverage | null;
};
type Geometry = { backdrop: number[] | null; figure: number[] | null; animation: string | null; animationTime: number | null };
type Burst = { frames: number; ratio: number; errors: string[]; canvasCount: number; opaqueLast: number;
  firstHalfAvg: number; lastHalfAvg: number; blockAverages: number[] };
type DemoApi = {
  ready: Promise<DemoState>;
  switchAnimation(name: string, options?: { paused?: boolean }): DemoState;
  setPaused(paused: boolean): void;
  seek(seconds: number): void;
  step(seconds: number): DemoState;
  setCameraMode(mode: string): void;
  drag(x: number, y: number): void;
  recenter(): void;
  state(withCoverage?: boolean): DemoState;
  geometry(): Geometry;
  measureBurst(frames?: number): Burst;
  dispose(): void;
};
type DemoWindow = typeof window & { __sceneDemo?: DemoApi; TICK: (ms: number) => void };
type PixelCounters = {
  opaque: number; total: number; leftEdge: number; rightEdge: number; topEdge: number; bottomEdge: number;
  width: number; height: number; sha256: string;
};
type Sample = { state: DemoState; geometry: Geometry; pixels: PixelCounters };

/** Load the page; unless `realClock` is set, the rAF clock is `window.TICK(ms)`. */
async function open(page: Page, { realClock = false } = {}): Promise<void> {
  if (!realClock) {
    await page.addInitScript(() => {
      let now = 0;
      const pending = new Map<number, FrameRequestCallback>();
      let id = 0;
      performance.now = () => now;
      window.requestAnimationFrame = callback => { pending.set(++id, callback); return id; };
      window.cancelAnimationFrame = (frame): void => { pending.delete(frame); };
      (window as unknown as DemoWindow).TICK = (ms: number) => {
        now += Math.max(0, ms);
        const callbacks = [...pending.values()];
        pending.clear();
        for (const callback of callbacks) callback(now);
      };
    });
  }
  await page.goto('/scene.html');
  await page.waitForFunction(() => Boolean((window as unknown as DemoWindow).__sceneDemo), undefined, { polling: 20 });
}

const tick = (page: Page, ms: number) =>
  page.evaluate(delta => (window as unknown as DemoWindow).TICK(delta), ms);

const switchTo = (page: Page, name: 'idle' | 'shot', options?: { paused?: boolean }) =>
  page.evaluate(([take, paused]) => (window as unknown as DemoWindow).__sceneDemo!
    .switchAnimation(take, paused ? { paused: true } : undefined), [name, options?.paused === true] as const);

const setPaused = (page: Page, paused: boolean) =>
  page.evaluate(value => (window as unknown as DemoWindow).__sceneDemo!.setPaused(value), paused);

const seek = (page: Page, seconds: number) =>
  page.evaluate(value => (window as unknown as DemoWindow).__sceneDemo!.seek(value), seconds);

const step = (page: Page, seconds: number) =>
  page.evaluate(value => (window as unknown as DemoWindow).__sceneDemo!.step(value), seconds);

const drag = (page: Page, x: number, y: number) =>
  page.evaluate(([dx, dy]) => (window as unknown as DemoWindow).__sceneDemo!.drag(dx, dy), [x, y] as const);

const recenter = (page: Page) =>
  page.evaluate(() => (window as unknown as DemoWindow).__sceneDemo!.recenter());

/** Tick the page's rAF clock in 16 ms frames until `totalMs` of page time has passed. */
async function advanceFrames(page: Page, totalMs: number): Promise<void> {
  for (let elapsed = 0; elapsed < totalMs; elapsed += 16) await tick(page, 16);
}

/** One frame's state, authored geometry and integer pixel counters, read together. */
async function sample(page: Page, ms = 0): Promise<Sample> {
  const reading = await page.evaluate(async delta => {
    const demo = (window as unknown as DemoWindow).__sceneDemo!;
    if (delta > 0) (window as unknown as DemoWindow).TICK(delta);
    const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas');
    if (!canvas) throw new Error('No stage canvas');
    const ctx = canvas.getContext('2d')!;
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0, leftEdge = 0, rightEdge = 0, topEdge = 0, bottomEdge = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const alpha = data[(y * width + x) * 4 + 3];
        opaque += Number(alpha === 255);
        if (y === 0 && alpha !== 255) topEdge++;
        if (y === height - 1 && alpha !== 255) bottomEdge++;
        if (x === 0 && alpha !== 255) leftEdge++;
        if (x === width - 1 && alpha !== 255) rightEdge++;
      }
    }
    const hash = await crypto.subtle.digest('SHA-256', data);
    const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    const geometry = demo.geometry();
    return {
      state: demo.state(false),
      geometry,
      pixels: { opaque, total: width * height, leftEdge, rightEdge, topEdge, bottomEdge, width, height, sha256 },
    };
  }, ms);
  return reading;
}

function plateBox(geometry: Geometry) {
  const corners = geometry.backdrop;
  if (!corners) throw new Error('No posed backdrop region');
  const xs = corners.filter((_, i) => i % 2 === 0);
  const ys = corners.filter((_, i) => i % 2 === 1);
  return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
}

function figureBox(geometry: Geometry) {
  if (!geometry.figure) throw new Error('No posed figure');
  const [minX, minY, maxX, maxY] = geometry.figure;
  return { minX, minY, maxX, maxY };
}

/** The figure's corner relative to the plate's bottom-left: what the camera must frame. */
function figureInPlate(geometry: Geometry) {
  const plate = plateBox(geometry);
  const figure = figureBox(geometry);
  return [
    figure.minX - plate.left, figure.minY - plate.bottom,
    figure.maxX - plate.left, figure.maxY - plate.bottom,
  ].map(value => Math.fround(value));
}

function expectCovered(reading: Sample, label: string) {
  expect(reading.state.refusal, label).toBeNull();
  expect(reading.pixels.opaque, `${label}: opaque pixels`).toBe(reading.pixels.total);
  expect(
    [reading.pixels.leftEdge, reading.pixels.rightEdge, reading.pixels.topEdge, reading.pixels.bottomEdge],
    `${label}: uncovered edge pixels`,
  ).toEqual([0, 0, 0, 0]);
}

/** The take the page starts on, paused at 0, is the control every switch is compared with. */
async function directLoad(page: Page, take: 'idle' | 'shot', seconds: number): Promise<Sample> {
  await open(page);
  await tick(page, 0);
  if (take === 'shot') await switchTo(page, 'shot', { paused: true });
  else await setPaused(page, true);
  await seek(page, seconds);
  await tick(page, 0);
  return sample(page, 0);
}

test('A1 switching takes and pausing keeps the frame whole and framed by the take', async ({ page, browser }) => {
  await open(page);
  await tick(page, 16);
  expectCovered(await sample(page, 0), 'A1 initial idle');

  const direct = await browser.newPage();
  const states = [{ take: 'shot', seconds: 0.3 }, { take: 'idle', seconds: 1.2 }, { take: 'shot', seconds: 0.6 }, { take: 'idle', seconds: 3.4 }] as const;
  for (const { take, seconds } of states) {
    await switchTo(page, take, { paused: true });
    await seek(page, seconds);
    await tick(page, 0);
    const live = await sample(page, 0);
    expectCovered(live, `A1 ${take} at ${seconds}s reached by switching`);
    const control = await directLoad(direct, take, seconds);
    // Same take, same phase: a switch carries no framing from the take before.
    expect(live.pixels.sha256, `A1 ${take} at ${seconds}s pixels equal its direct load`).toBe(control.pixels.sha256);
    expect(live.state.offsets, `A1 ${take} at ${seconds}s plane shifts equal its direct load`).toEqual(control.state.offsets);
    expect(figureInPlate(live.geometry), `A1 ${take} at ${seconds}s figure stays framed by the plate`).toEqual(figureInPlate(control.geometry));
  }
  await direct.close();

  // Pause freezes the take's clock; resume advances it again.
  const paused = await sample(page, 400);
  expect(paused.state.animationTime, 'A1 paused idle holds its phase').toBeCloseTo(3.4, 6);
  expectCovered(paused, 'A1 paused idle after 400 ms');
  await switchTo(page, 'shot', { paused: true });
  const pausedShot = await sample(page, 0);
  expectCovered(pausedShot, 'A1 paused shot');
  await setPaused(page, false);
  await advanceFrames(page, 400);
  const resumed = await sample(page, 0);
  expect(resumed.state.animationTime!, 'A1 resumed shot advances').toBeGreaterThan(0.2);
  expectCovered(resumed, 'A1 resumed shot');
});

test('A2 the idle loop seam closes and stays covered', async ({ page }) => {
  await open(page);
  await tick(page, 0);
  await setPaused(page, true);
  const start = await sample(page, 0);
  await setPaused(page, false);
  await step(page, 4);
  const wrapped = await sample(page, 0);
  expect(wrapped.state.animationTime, 'A2 a whole duration lands back at 0').toBeCloseTo(0, 8);
  expect(wrapped.geometry.backdrop, 'A2 plate at the seam equals phase 0').toEqual(start.geometry.backdrop);
  expect(wrapped.geometry.figure, 'A2 figure at the seam equals phase 0').toEqual(start.geometry.figure);
  expectCovered(wrapped, 'A2 take at the wrapped seam');

  // Either side of the seam, the drawn frame stays whole and the figure moves
  // by the same small authored step as an ordinary in-loop frame — no reset.
  await seek(page, 3.98);
  const before = await sample(page, 0);
  await step(page, 0.04);
  const at = await sample(page, 0);
  expect(at.state.animationTime!, 'A2 crosses the seam').toBeLessThan(before.state.animationTime!);
  await step(page, 0.04);
  const after = await sample(page, 0);
  expectCovered(before, 'A2 before the seam');
  expectCovered(at, 'A2 at the seam');
  expectCovered(after, 'A2 after the seam');
  const figureStep = (a: Sample, b: Sample) => Math.abs(figureBox(a.geometry).minX - figureBox(b.geometry).minX)
    + Math.abs(figureBox(a.geometry).minY - figureBox(b.geometry).minY);
  const local = Math.max(figureStep(before, at), figureStep(at, after));
  expect(figureStep(before, after), 'A2 the seam spans no more than two local steps').toBeLessThanOrEqual(local * 2 + 1);
});

test('A3 dragging while paused moves backdrop and figure together and leaves no edge', async ({ page }) => {
  await open(page);
  await tick(page, 16);
  await switchTo(page, 'idle', { paused: true });
  await tick(page, 0);
  const centre = await sample(page, 0);
  expectCovered(centre, 'A3 centre');
  const canvas = await page.evaluate(() => {
    const element = document.querySelector<HTMLCanvasElement>('#stage canvas')!;
    const box = element.getBoundingClientRect();
    return { cssWidth: box.width, cssHeight: box.height };
  });
  const excursion = { x: Math.min(64, canvas.cssWidth * 0.1), y: Math.min(40, canvas.cssHeight * 0.1) };

  const corners: { label: string; x: number; y: number; targetX: number; targetY: number }[] = [
    { label: 'right', x: 1, y: 0, targetX: excursion.x, targetY: 0 },
    { label: 'left', x: -1, y: 0, targetX: -excursion.x, targetY: 0 },
    { label: 'top', x: 0, y: 1, targetX: 0, targetY: excursion.y },
    { label: 'bottom', x: 0, y: -1, targetX: 0, targetY: -excursion.y },
  ];
  for (const { label, x, y, targetX, targetY } of corners) {
    await drag(page, x, y);
    // The camera eases toward the pointer target (120 ms time constant); 4 s
    // of frames settles it on the cap, as the sample's own pointer tests do.
    await advanceFrames(page, 4000);
    const reading = await sample(page, 0);
    expectCovered(reading, `A3 ${label}`);
    expect(reading.state.target.x, `A3 ${label} target x reaches the cap`).toBeCloseTo(targetX, 3);
    expect(reading.state.target.y, `A3 ${label} target y reaches the cap`).toBeCloseTo(targetY, 3);
    // Pan uses equal gains: the figure and the foreground move with the plate.
    expect(reading.state.offsets.figure, `A3 ${label} figure shift`).toEqual(reading.state.offsets.backdrop);
    expect(reading.state.offsets.foreground, `A3 ${label} foreground shift`).toEqual(reading.state.offsets.backdrop);
    // The camera is Y-up and the screen Y-down, and a positive gain moves art
    // opposite the camera, so the plate shift is the negated X target.
    expect(reading.state.offsets.backdrop.x, `A3 ${label} plate follows the drag on X`).toBeCloseTo(-targetX, 3);
    expect(reading.state.offsets.backdrop.y, `A3 ${label} plate follows the drag on Y`).toBeCloseTo(targetY, 3);
    // The figure keeps its place in the plate through the drag.
    expect(figureInPlate(reading.geometry), `A3 ${label} figure keeps its plate-relative place`).toEqual(figureInPlate(centre.geometry));
  }
  await recenter(page);
  await advanceFrames(page, 4000);
  const recentred = await sample(page, 0);
  expectCovered(recentred, 'A3 recentred');
  expect(recentred.state.target).toEqual({ x: 0, y: 0 });
});

test('A4 ten rapid switches then a pause equal a fresh load of the final take', async ({ page, browser }) => {
  await open(page);
  await tick(page, 16);
  for (let i = 0; i < 10; i++) {
    await switchTo(page, i % 2 === 0 ? 'shot' : 'idle');
    await tick(page, 60);
  }
  await switchTo(page, 'idle', { paused: true });
  await tick(page, 0);
  const rapid = await sample(page, 0);
  expect(rapid.state.animation).toBe('idle');
  expect(rapid.state.animationTime).toBeCloseTo(0, 8);
  expectCovered(rapid, 'A4 after ten switches');
  expect(await page.locator('#stage canvas').count(), 'A4 one canvas after ten switches').toBe(1);

  const fresh = await browser.newPage();
  await open(fresh);
  await tick(fresh, 0);
  const baseline = await sample(fresh, 0);
  await fresh.close();
  expect(baseline.state.animation).toBe('idle');
  expect(rapid.pixels.sha256, 'A4 rapid switches draw exactly the fresh load').toBe(baseline.pixels.sha256);
  expect(rapid.state.offsets, 'A4 rapid switches keep the fresh camera offsets').toEqual(baseline.state.offsets);
  expect(rapid.state.target, 'A4 rapid switches keep the fresh camera target').toEqual(baseline.state.target);
});

test('A5 switching and dragging for 200 frames does not get slower', async ({ page }) => {
  // A real clock: the burst's own cost measurement reads performance.now().
  await open(page, { realClock: true });
  await expect(page.locator('#stage canvas')).toHaveCount(1);
  const burst = await page.evaluate(() => {
    const demo = (window as unknown as DemoWindow).__sceneDemo!;
    demo.setCameraMode('pan');
    return demo.measureBurst(200);
  });
  expect(burst.frames, 'every burst frame ran').toBe(200);
  expect(burst.errors, 'no per-frame errors').toEqual([]);
  expect(burst.canvasCount, 'one canvas for the whole burst').toBe(1);
  expect(burst.opaqueLast, 'the burst ends on a covered frame').toBeGreaterThan(0);
  expect(burst.ratio, 'second half costs no more than 1.5× the first').toBeLessThanOrEqual(1.5);
  // No sustained rising trend: the second half's median block is no worse than
  // 1.5× the first half's median. (A single block can spike on GC or a raster
  // reallocation; the acceptance bar is the sustained cost, not one block.)
  const blocks = [...burst.blockAverages];
  const half = Math.ceil(blocks.length / 2);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  const firstMedian = median(blocks.slice(0, half));
  const lastMedian = median(blocks.slice(half));
  expect(lastMedian, 'second-half median block cost').toBeLessThanOrEqual(Math.max(0.05, firstMedian) * 1.5);
  console.log('[scene page] burst ' + JSON.stringify({
    firstHalfAvg: burst.firstHalfAvg, lastHalfAvg: burst.lastHalfAvg, ratio: burst.ratio,
    blockAverages: burst.blockAverages, canvasCount: burst.canvasCount, opaqueLast: burst.opaqueLast,
  }));
});

test('the UI controls drive the same take: switch, pause, drag and recenter', async ({ page }) => {
  await open(page);
  await tick(page, 16);
  await page.locator('#animation-select').selectOption('shot');
  await page.waitForFunction(() => (window as unknown as DemoWindow).__sceneDemo!.state(false).animation === 'shot');
  await expect(page.locator('#readout-animation')).toHaveText('shot');
  await page.locator('#play-pause').click();
  await expect(page.locator('#play-pause')).toHaveText('Play');
  await expect(page.locator('#readout-play')).toHaveText('paused');
  await tick(page, 0);
  const paused = await sample(page, 0);
  expectCovered(paused, 'UI paused shot');

  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('no stage box');
  // One CSS pixel inside the right edge: the pointer still reaches the cap
  // within a fraction of a pixel, and stays inside the stage's boundary.
  await page.mouse.move(box.x + box.width - 1, box.y + box.height * 0.5);
  await advanceFrames(page, 4000);
  const dragged = await sample(page, 0);
  expect(dragged.state.target.x, 'pointer at the stage edge reaches the X cap').toBeGreaterThan(Math.min(64, box.width * 0.1) - 0.5);
  expectCovered(dragged, 'UI drag on the paused shot');

  await page.locator('#recenter').click();
  await advanceFrames(page, 4000);
  const recentred = await sample(page, 0);
  expect(recentred.state.target, 'recenter returns the camera to neutral').toEqual({ x: 0, y: 0 });
  expectCovered(recentred, 'UI recentred');

  await page.locator('#camera-mode').selectOption('parallax');
  await expect(page.locator('#readout-mode')).toHaveText('parallax');
  await page.locator('#camera-mode').selectOption('fixed');
  await expect(page.locator('#readout-mode')).toHaveText('fixed');
  const fixed = await sample(page, 0);
  expect(fixed.state.target, 'fixed camera ignores the pointer').toEqual({ x: 0, y: 0 });
  expectCovered(fixed, 'UI fixed');
});
