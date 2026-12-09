/*
 * footSwitch - USB foot pedals as extra face buttons on pad 0, for the
 * windowed player (bin/play-window.js; test/foot-switch.test.js).
 *
 * A pedal like Olympus's RS-series transcription foot switch is not a game
 * controller to SDL: it reports as a HID Consumer Control device (usage page
 * 0x0C), so sdl.controller never lists it. It is read raw through node-hid
 * (an optional dependency: without it, or without a pedal, nothing changes)
 * and its pedals are OR'ed into pad 0 next to the keyboard and the first
 * controller, so a pedal plays alongside whatever pad 0 already is, whether
 * or not a controller is attached.
 *
 * Pedals map by position to the face buttons in the same left-to-right order
 * they sit under the foot: left = west (X), middle = south (A), right = east (B).
 * BUTTON names are positional (SDL's a/b/x/y: A south, B east, X west, Y north).
 *
 * The device sends a report only when a pedal changes, so the last report is
 * the held state. The device list is re-read every POLL_MS and reconciled
 * against the open pedals -- not only when nothing is open -- so a pedal
 * plugged in while another is already open is picked up, and one unplugged
 * (whether the driver raises an error or the device just disappears from the
 * list) closes and releases its buttons. A stale held state must never reach
 * pad 0 after the pedal is gone.
 */
import { BUTTON } from './abi.js';

/** Known pedals: which report byte holds the pedal bits, and each bit's button. */
export const FOOT_SWITCHES = [
  {
    name: 'Olympus RS-series foot switch',
    vendorId: 0x07b4, productId: 0x0218,
    byte: 2,
    // bit -> BUTTON name, measured on an RS foot switch: 0x04 left, 0x02 middle, 0x01 right
    bits: { 0x04: 'X', 0x02: 'A', 0x01: 'B' },
  },
];

const POLL_MS = 2000;

const knownSwitch = (info) => FOOT_SWITCHES.find(
  (s) => s.vendorId === info.vendorId && s.productId === info.productId);

/** BUTTON mask for one report from `sw`. */
export function reportButtons(sw, report) {
  const v = report?.[sw.byte] ?? 0;
  let mask = 0;
  for (const [bit, name] of Object.entries(sw.bits)) if (v & Number(bit)) mask |= BUTTON[name];
  return mask;
}

/**
 * @param {object} [opts]
 * @param {object} [opts.hid]  node-hid's module (tests pass a stand-in); loaded if omitted
 * @param {(msg: string) => void} [opts.log]
 * @returns {Promise<{ buttons(): number, close(): void } | null>}  null when node-hid is unavailable
 */
export async function openFootSwitches({ hid, log = () => {}, pollMs = POLL_MS } = {}) {
  if (!hid) {
    try {
      const mod = await import('node-hid');
      hid = mod.default ?? mod;
    } catch {
      return null; // optional dependency
    }
  }
  // A stub or a partially-installed module may resolve yet carry nothing
  // usable; treat that as "no pedal" rather than polling against undefined.
  if (typeof hid.devices !== 'function' || typeof hid.HID !== 'function') return null;
  const open = new Map(); // path -> { sw, dev, mask, onData, onError }
  let closed = false;

  function drop(path, entry) {
    if (open.get(path) !== entry) return;
    open.delete(path);
    try { entry.dev.removeListener?.('data', entry.onData); } catch { /* stand-in */ }
    try { entry.dev.removeListener?.('error', entry.onError); } catch { /* stand-in */ }
    try { entry.dev.close(); } catch { /* gone with the hardware */ }
  }

  function scan() {
    if (closed) return;
    let list;
    try { list = hid.devices(); } catch { return; }
    if (!Array.isArray(list)) return;

    // Anything still open whose path left the list is unplugged: close it so
    // its last report cannot keep a button held on pad 0.
    for (const [path, entry] of open) {
      if (!list.some((info) => info.path === path)) drop(path, entry);
    }

    for (const info of list) {
      const sw = info && knownSwitch(info);
      if (!sw || !info.path || open.has(info.path)) continue;
      let dev;
      try { dev = new hid.HID(info.path); } catch { continue; } // busy or just unplugged
      // The stand-in's handle may be a plain EventEmitter or may lack `on`
      // entirely; a pedal we cannot listen to is no pedal.
      if (typeof dev?.on !== 'function') { try { dev?.close?.(); } catch { /* gone */ } continue; }
      const entry = { sw, dev, mask: 0, onData: null, onError: null };
      entry.onData = (r) => {
        if (closed || open.get(info.path) !== entry) return;
        entry.mask = reportButtons(sw, r);
      };
      entry.onError = () => drop(info.path, entry); // a read error is the driver's unplug
      open.set(info.path, entry);
      dev.on('data', entry.onData);
      dev.on('error', entry.onError);
      log(`wasmcart: ${sw.name} on pad 0 (left X, middle A, right B)`);
    }
  }

  scan();
  const timer = setInterval(scan, pollMs);
  timer.unref?.();

  return {
    /** BUTTON mask of every held pedal on every open foot switch */
    buttons() {
      if (closed) return 0;
      let m = 0;
      for (const e of open.values()) m |= e.mask;
      return m;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      for (const [path, entry] of [...open]) drop(path, entry);
      open.clear();
    },
  };
}
