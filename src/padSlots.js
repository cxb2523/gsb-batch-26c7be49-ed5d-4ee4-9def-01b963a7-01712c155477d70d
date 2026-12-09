/*
 * padSlots - up to four SDL game controllers as wasmcart's four pads, for the
 * windowed player (bin/play-window.js; test/pad-slots.test.js).
 *
 * A controller takes the first free slot when it appears (pad N is player
 * N + 1) and keeps it until it goes away; one going away leaves the others in
 * their slots. A controller that arrived while all four slots were taken
 * waits in SDL's device list and takes the first slot freed after that, so it
 * does not stay invisible until it is physically re-plugged.
 *
 * The slot mapping is reconciled against SDL's device list EVERY FRAME, not
 * only on deviceAdd / deviceRemove. @kmamal/sdl 0.11 reuses device objects by
 * list position (`Object.assign` in its reconcile), so a controller swapped
 * for another at the same index can leave the list without either event: the
 * old slot's id is gone and the new device must be opened here. A slot whose
 * controller closed (SDL closes it when the hardware goes) or whose id left
 * the list is emptied and its held buttons and sticks go with it: a cart must
 * not keep walking because the controller was yanked mid-press.
 *
 * `controller` is @kmamal/sdl's sdl.controller: `devices`, `openDevice(dev)`
 * and its deviceAdd / deviceRemove events. A pad's state is read from its
 * controller each frame (`buttons`, `axes`), so a button already held when the
 * controller is opened counts. The keyboard plays pad 0 too: its buttons are
 * OR'ed into pad 0, which is connected even with no controller. The USB
 * foot pedals (src/footSwitch.js) are OR'ed in the same way by the player.
 */
import { BUTTON } from './abi.js';

/** SDL's controller button names -> wasmcart BUTTON names. @kmamal/sdl 0.11
 * reports these (it has no misc1 or touchpad, so MISC1 and TOUCHPAD never
 * come from the windowed player). */
export const CONTROLLER_BUTTONS = {
  dpadUp: 'UP', dpadDown: 'DOWN', dpadLeft: 'LEFT', dpadRight: 'RIGHT',
  a: 'A', b: 'B', x: 'X', y: 'Y',
  leftShoulder: 'L', rightShoulder: 'R', leftStick: 'L3', rightStick: 'R3',
  start: 'START', back: 'SELECT', guide: 'GUIDE',
  paddle1: 'PADDLE1', paddle2: 'PADDLE2', paddle3: 'PADDLE3', paddle4: 'PADDLE4',
};

// SDL's trigger axes. Same width as the sticks (int16) as of ABI v4, but
// unsigned: a trigger travels one way, so its float is taken as magnitude.
const TRIGGER_AXES = new Set(['leftTrigger', 'rightTrigger']);
// @kmamal/sdl calls the stick axes leftStickX/Y and rightStickX/Y.
// The cartridge ABI uses leftX/Y and rightX/Y; keep that conversion explicit.
const AXES = {
  leftStickX: 'leftX', leftStickY: 'leftY',
  rightStickX: 'rightX', rightStickY: 'rightY',
  leftTrigger: 'leftTrigger', rightTrigger: 'rightTrigger',
};

export const MAX_PADS = 4;

// @kmamal/sdl 0.11 maps a controller axis that is bound to a joystick axis a
// second time, against that joystick axis's initial value (mapAxisValue in
// its controller.cpp). SDL has already made a trigger 0..32767, and a raw
// trigger axis starts at -32768, so a released trigger reads 0.5 and a full
// press 1 (an X360 pad on Linux: both triggers 0.50001 at rest). A released
// trigger is the lowest value it can read (SDL's trigger is never below 0),
// so a trigger's rest is the lowest value seen and its travel runs from there
// to 1; a driver that reports triggers correctly rests at 0 and is unchanged.
// What a trigger reads in its first TRIGGER_SETTLE_MS is not taken as its
// rest, and reads 0: some SDL drivers set the initial value from the first
// events, which moves the rest from 0 to 0.5.
//
// Rest is tracked per slot AND per axis: two controllers (or a pad swapped
// for another in the same slot) have their own rest points, and one pad's
// travel never re-scales another's.
const TRIGGER_SETTLE_MS = 500;

const int16 = (v, lo, hi) => {
  const n = Math.round(v);
  return n < lo ? lo : n > hi ? hi : n;
};

/**
 * Identity of an SDL controller device. `id` is SDL's instance id, unique per
 * physical connection; `path` is the device node. A slot keeps its own copy of
 * this key, because @kmamal/sdl 0.11 mutates device objects in place
 * (`Object.assign` in its reconcile), so a stored reference can turn into
 * another device's. A stand-in with neither id nor path is matched by object
 * identity instead (`key` null).
 */
const deviceKey = (dev) => {
  if (!dev) return null;
  if (dev.id != null) return `id:${dev.id}`;
  if (dev.path != null) return `path:${dev.path}`;
  return null;
};

/** A pad with no controller: disconnected, with every button and axis explicit 0
 * (so a cart never reads the previous occupant's input through a stale struct). */
const emptyPad = () => ({
  connected: false, buttons: 0,
  leftX: 0, leftY: 0, rightX: 0, rightY: 0, leftTrigger: 0, rightTrigger: 0,
});

/** Every analog axis explicitly zeroed on a pad (sticks, triggers). */
const zeroAxes = (pad) => {
  pad.leftX = pad.leftY = pad.rightX = pad.rightY = pad.leftTrigger = pad.rightTrigger = 0;
  return pad;
};

/**
 * @param {object} controller  sdl.controller (or a stand-in with the same shape)
 * @param {object} [on]  callbacks: added(slot, dev), removed(slot, dev), used(slot) (a button, or a stick past half)
 * @param {object} [opts]  now(): milliseconds (tests drive the trigger settle time with it)
 */
export function createPadSlots(controller, on = {}, { now = () => performance.now() } = {}) {
  const slots = new Array(MAX_PADS).fill(null); // { key, id, name, dev, devRef, ctrl, opened, rest }
  let closed = false;

  const slotOfKey = (key) => (key == null ? -1 : slots.findIndex((s) => s && s.key === key));
  // For a stand-in device with no id/path/index, object identity is the key.
  const slotOfRef = (dev) => slots.findIndex((s) => s && s.key == null && s.devRef === dev);

  /** Release one slot, first dropping its listeners so a dead instance cannot keep the closure alive. */
  function detach(slot, notify) {
    const s = slots[slot];
    if (!s) return;
    slots[slot] = null;
    try { s.ctrl.removeAllListeners?.(); } catch { /* stand-in without listeners */ }
    try { s.ctrl.close(); } catch { /* already closed by SDL, or gone with the hardware */ }
    if (notify) on.removed?.(slot, s.dev);
  }

  function open(dev) {
    if (closed || !dev) return -1;
    const key = deviceKey(dev);
    // Already open (SDL can report a present controller twice, and a list
    // reconcile re-lists every device): opening it again would move it.
    if (key != null ? slotOfKey(key) >= 0 : slotOfRef(dev) >= 0) return -1;
    const slot = slots.indexOf(null);
    if (slot < 0) return -1; // four players already: the pad waits in SDL's list
    let ctrl;
    try { ctrl = controller.openDevice(dev); } catch { return -1; } // unplugged between the list read and here
    const entry = {
      key, id: dev.id, name: dev.name || '',
      dev: { ...dev }, devRef: dev,
      ctrl, opened: now(), rest: {},
    };
    slots[slot] = entry;
    // `used` names a DEVICE activity, so only report it while this controller
    // still owns the slot; a stale instance must not light the new pad in it.
    if (typeof ctrl.on === 'function') {
      ctrl.on('buttonDown', (e) => {
        if (slots[slot] === entry && CONTROLLER_BUTTONS[e.button]) on.used?.(slot);
      });
      ctrl.on('axisMotion', (e) => {
        if (slots[slot] === entry && Object.hasOwn(AXES, e.axis) && Math.abs(e.value ?? 0) > 0.5) on.used?.(slot);
      });
    }
    on.added?.(slot, dev);
    return slot;
  }

  /**
   * Bring slots in line with what SDL says is plugged in: empty the slots
   * whose controller closed / left the list, then fill free slots from the
   * devices present (an earlier refused controller included).
   */
  function reconcile() {
    if (closed) return;
    // A snapshot, not the live array: @kmamal/sdl mutates its device objects
    // in place, and reading the list can itself poll and mutate it.
    const list = controller.devices;
    const present = Array.isArray(list) ? list.slice() : null;
    const keys = present ? new Set(present.map(deviceKey).filter((k) => k != null)) : null;
    slots.forEach((s, slot) => {
      if (!s) return;
      const gone = s.ctrl?.closed
        || (keys ? (s.key != null ? !keys.has(s.key) : !present.includes(s.devRef))
                 : false); // no list to consult: trust the controller's own closed flag
      if (gone) detach(slot, true);
    });
    if (present) for (const dev of present) open(dev);
  }

  const onDevice = () => reconcile();
  // already listed (Linux fills the list at import), plus anything that
  // arrives later (macOS fills it a second or two later; reconnects on both).
  // `on` is optional so a bare stand-in (`{ devices: [] }`, as some harnesses
  // pass) still yields working pads from the per-frame reconcile alone.
  reconcile();
  controller.on?.('deviceAdd', onDevice);
  controller.on?.('deviceRemove', onDevice);

  return {
    /** the four pads for runFrame; keyboardButtons (a BUTTON mask) plays pad 0 */
    pads(keyboardButtons = 0) {
      reconcile();
      const kb = keyboardButtons >>> 0;
      // Read each slot into a local FIRST, then drop it if the read changed
      // the slot: `buttons` and `axes` are @kmamal/sdl getters that poll SDL,
      // so a read can dispatch an unplug and empty this slot mid-build. Going
      // by the local entry instead of `slots[i]` would then report a
      // disconnected pad's held buttons for one more frame -- the stuck-walk
      // this module exists to prevent.
      return slots.map((s, i) => {
        if (!s) {
          // Pad 0 is the keyboard's pad, with the keyboard always connected.
          return i === 0 ? { ...emptyPad(), connected: true, buttons: kb } : emptyPad();
        }
        const held = s.ctrl.buttons || {}, ax = s.ctrl.axes || {};
        // Re-check AFTER both reads: either getter polls SDL and can dispatch
        // an unplug, emptying or replacing this slot mid-build. Reporting the
        // local entry then would light a dead pad for one more frame.
        if (slots[i] !== s) {
          return i === 0 ? { ...emptyPad(), connected: true, buttons: kb } : emptyPad();
        }
        let buttons = i === 0 ? kb : 0;
        for (const [b, n] of Object.entries(CONTROLLER_BUTTONS)) if (held[b]) buttons |= BUTTON[n];
        const pad = { connected: true, name: s.name, buttons: buttons >>> 0 };
        zeroAxes(pad);
        // Every analog axis is int16 as of ABI v4, so sticks and triggers share
        // one scale factor. Triggers are UNSIGNED (0..32767, one direction)
        // and travel from their rest (TRIGGER_SETTLE_MS above).
        const settled = now() - s.opened >= TRIGGER_SETTLE_MS;
        for (const [sdlAxis, a] of Object.entries(AXES)) {
          let v = ax[sdlAxis] ?? 0;
          v = Number.isFinite(v) ? v : 0;
          if (TRIGGER_AXES.has(a)) {
            if (!settled) {
              // Not a reading yet: report the released state and, crucially,
              // do not learn a rest point from a driver's first events.
              pad[a] = 0;
            } else {
              const rest = s.rest[sdlAxis] = Math.min(s.rest[sdlAxis] ?? v, v);
              const travel = 1 - rest;
              pad[a] = int16(travel > 0 ? ((v - rest) / travel) * 32767 : 0, 0, 32767);
            }
          } else {
            pad[a] = int16(v * 32767, -32767, 32767);
          }
        }
        return pad;
      });
    },
    /** the open controller in a slot (rumble), or null */
    controller(slot) {
      if (closed) return null;
      const s = slots[slot];
      return s && !s.ctrl.closed ? s.ctrl : null;
    },
    /** the device in a slot, or null */
    device(slot) { return slots[slot]?.dev ?? null; },
    /** Release every controller and stop listening; safe to call any number of times. */
    close() {
      if (closed) return;
      closed = true;
      controller.off?.('deviceAdd', onDevice);
      controller.off?.('deviceRemove', onDevice);
      for (let i = 0; i < MAX_PADS; i++) detach(i, false);
      slots.fill(null);
    },
  };
}
