/*
 * Child process for test/input.test.js.
 *
 * Boots the REAL runWindowed() against a fake @kmamal/sdl, plugs and unplugs
 * controllers and holds foot-pedal reports, and prints what the CART saw (as
 * its own test-cart debug fields) on stdout. The unit tests exercise
 * src/padSlots.js and src/footSwitch.js directly; this pins the WIRING in
 * bin/play-window.js -- that the two are combined into pad 0 and closed on
 * quit, which is where the reported misalignment actually lived.
 *
 * A subprocess for the same reasons as test/helpers/mouse-probe.mjs:
 * runWindowed owns a self-scheduling loop with no stop handle and its quit
 * path calls process.exit.
 *
 * Usage: node input-probe.mjs
 */
import { register } from 'node:module';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

register(pathToFileURL(join(HERE, 'sdl-stub-loader.mjs')));

class FakeWindow extends EventEmitter {
  constructor(w, h) { super(); this.setMaxListeners(0); this._w = w; this._h = h; }
  get width() { return this._w; }
  get height() { return this._h; }
  get pixelWidth() { return this._w; }
  get pixelHeight() { return this._h; }
  setSize(w, h) { this._w = w; this._h = h; }
  setFullscreen() {}
  destroy() { this.destroyed = true; }
  async render() {}
}

const window = new FakeWindow(320, 240);

// --- fake sdl.controller, shaped after @kmamal/sdl 0.11 --------------------
const sdl = new EventEmitter();
sdl.setMaxListeners(0);
sdl.devices = [];
sdl.opened = [];
sdl.openDevice = (dev) => {
  if (!sdl.devices.includes(dev)) throw new Error('invalid device');
  const c = new EventEmitter();
  c.device = dev; c.closed = false; c.hasRumble = true;
  c.buttons = {}; c.axes = {};
  c.close = () => { if (c.closed) throw new Error('instance is closed'); c.closed = true; c.removeAllListeners(); };
  c.press = (b) => { c.buttons[b] = true; };
  c.release = (b) => { c.buttons[b] = false; };
  sdl.opened.push(c);
  globalThis.__WASMCART_OPEN_PADS__ = sdl.opened;   // so the probe can close them at quit
  return c;
};
sdl.plug = (id) => {
  const dev = { id, path: `/dev/pad${id}`, name: `pad ${id}`, _index: sdl.devices.length };
  sdl.devices.push(dev);
  sdl.emit('deviceAdd', { type: 'deviceAdd', device: dev });
};
sdl.unplug = (id) => {
  for (const c of sdl.opened) if (c.device.id === id && !c.closed) c.close();
  const i = sdl.devices.findIndex((d) => d.id === id);
  if (i >= 0) sdl.devices.splice(i, 1);
  sdl.emit('deviceRemove', { type: 'deviceRemove', device: sdl.devices[sdl.devices.length - 1] });
};

// --- fake node-hid ---------------------------------------------------------
const pedals = [];
class HID extends EventEmitter {
  constructor(path) { super(); this.path = path; this.closed = false; pedals.push(this); }
  close() { this.closed = true; }
}
const hidDevices = [{ vendorId: 0x07b4, productId: 0x0218, path: 'pedal-1' }];
globalThis.__WASMCART_TEST_HID__ = { devices: () => hidDevices, HID };

globalThis.__WASMCART_TEST_SDL__ = {
  video: { createWindow: () => window, get windows() { return [window]; } },
  audio: { devices: [], openDevice: () => { throw new Error('no audio device in test'); } },
  controller: sdl,
  mouse: { BUTTON: { LEFT: 1, MIDDLE: 2, RIGHT: 3 } },
};

// The real node-hid is a native optional dependency; it is not installed here,
// so the loader hook routes its import to globalThis.__WASMCART_TEST_HID__
// (set above). No preloading needed.

const { CartHost } = await import(pathToFileURL(join(ROOT, 'index.js')).href);
const { runWindowed } = await import(pathToFileURL(join(ROOT, 'bin', 'play-window.js')).href);

let host = null;
class Spy extends CartHost { constructor(...a) { super(...a); host = this; } }

let bootError = null;
let quitRan = null;
runWindowed(join(ROOT, 'testcart', 'testcart.wasc'),
  { width: null, height: null, zoom: 1, seed: null, resizable: true, stretch: false },
  { CartHost: Spy, toInt16: () => null,
    saveIdentity: join(ROOT, 'test', 'fixtures', '.input-probe-cart') })
  .catch((e) => { bootError = e; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 500; i++) {
  if (bootError) break;
  if (host && window.listenerCount('keyDown') > 0) break;
  await sleep(10);
}
if (bootError) { console.log(JSON.stringify({ error: bootError.message })); process.exit(0); }
await sleep(200);

const read = async () => {
  await sleep(150);
  const v = (n) => { const r = host.readDebugValue(n); return r.values ?? r.value; };
  return {
    connected: v('pad.connected'),
    buttons: v('pad.buttons'),
    lx: v('pad.lx'),
  };
};

const out = { steps: {} };
try {
  // No controller at all: keyboard + pedal both play pad 0.
  window.emit('keyDown', { key: 'x' });       // x = A
  pedals[0]?.emit('data', Buffer.from([0, 0, 0x04, 0, 0, 0, 0, 0])); // left pedal = X
  await sleep(30);
  out.steps.noPad = await read();
  window.emit('keyUp', { key: 'x' });
  pedals[0]?.emit('data', Buffer.from([0, 0, 0x00, 0, 0, 0, 0, 0]));
  await sleep(30);
  out.steps.released = await read();

  // Plug two controllers: each in its own slot.
  sdl.plug(10); sdl.plug(11);
  await sleep(60);
  sdl.opened.find((c) => c.device.id === 10).buttons.a = true;
  sdl.opened.find((c) => c.device.id === 11).buttons.b = true;
  out.steps.twoPads = await read();

  // Unplug the FIRST one: the second stays in slot 1, nothing shifts forward.
  sdl.unplug(10);
  sdl.opened.find((c) => c.device.id === 11).buttons.a = true;
  out.steps.firstUnplugged = await read();

  // Unplug mid-press: slot 1 must zero.
  sdl.unplug(11);
  out.steps.secondUnplugged = await read();

  // Two controllers again, held buttons live, then leave them attached and
  // quit: quit() itself must release them (the unit tests cover padSlots.close
  // in isolation; this pins that play-window.js CALLS it).
  sdl.plug(12); sdl.plug(13);
  await sleep(60);
  sdl.opened.find((c) => c.device.id === 12).buttons.a = true;
  out.steps.beforeQuit = await read();
} catch (e) {
  out.error = e.message;
}

// Now the close path: quit() closes both input sources. Reaching it through
// the window's close event is the real path; its process.exit would end this
// process before the result line, so it is held for one line.
const before = sdl.opened.filter((c) => !c.closed).length;
// If the fake node-hid was not taken up, the pedal half of the assertion
// would pass vacuously, so say which it is.
const pedalHandles = pedals.filter((p) => !p.closed).length;
const realExit = process.exit.bind(process);
let exitCalls = 0;
process.exit = () => { exitCalls++; };
window.emit('close');
await sleep(5);
const closedAfter = { pads: sdl.opened.filter((c) => !c.closed).length, pedals: pedals.filter((p) => !p.closed).length };
out.close = {
  before: { pads: before, pedals: pedalHandles }, after: closedAfter,
  listeners: sdl.listenerCount('deviceAdd') + sdl.listenerCount('deviceRemove'),
  exitCalls,
  windowDestroyed: window.destroyed === true,
};

console.log(JSON.stringify(out));
realExit(0);
