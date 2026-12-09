// The windowed player's controllers (src/padSlots.js): up to four, each in its
// own pad slot, held until unplugged. It used to open one controller and
// report pad 0 only, so a second, third or fourth controller never reached a
// cart; a later cut still moved players when a controller was refused or
// swapped, and left one's held buttons live after it was yanked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPadSlots } from '../src/padSlots.js';
import { BUTTON } from '../src/abi.js';

/** a stand-in for @kmamal/sdl's sdl.controller */
function fakeSdl(ids) {
  const sdl = new EventEmitter();
  sdl.setMaxListeners(0);
  sdl.devices = ids.map((id, i) => ({ id, path: `/dev/pad${id}`, name: `pad ${id}`, _index: i }));
  sdl.opened = [];
  sdl.openDevice = (dev) => {
    // @kmamal/sdl throws on a device it does not list (unplugged before open)
    if (!sdl.devices.includes(dev)) throw new Object({ message: 'invalid device', device: dev });
    const c = new EventEmitter();
    c.device = dev; c.closed = false; c.hasRumble = true;
    c.buttons = {}; c.axes = {};
    c.close = () => {
      if (c.closed) throw Object.assign(new Error('instance is closed'), { id: dev.id });
      c.closed = true;
      c.removeAllListeners(); // as ControllerInstance.close() does
    };
    c.press = (button) => { c.buttons[button] = true; c.emit('buttonDown', { button }); };
    c.release = (button) => { c.buttons[button] = false; c.emit('buttonUp', { button }); };
    c.stick = (axis, value) => { c.axes[axis] = value; c.emit('axisMotion', { axis, value }); };
    sdl.opened.push(c);
    return c;
  };
  const devOf = (id) => sdl.devices.find((d) => d.id === id);
  sdl.plug = (id) => {
    const dev = { id, path: `/dev/pad${id}`, name: `pad ${id}`, _index: sdl.devices.length };
    sdl.devices.push(dev);
    sdl.emit('deviceAdd', { type: 'deviceAdd', device: dev });
    return dev;
  };
  // as @kmamal/sdl 0.11 does: the gone device's controllers close, the list
  // drops it, and the event can name another device
  sdl.unplug = (id) => {
    for (const c of sdl.opened) if (c.device.id === id && !c.closed) c.close();
    const dev = devOf(id);
    if (dev) sdl.devices.splice(sdl.devices.indexOf(dev), 1);
    sdl.emit('deviceRemove', { type: 'deviceRemove', device: sdl.devices[sdl.devices.length - 1] });
  };
  // SDL's list reconcile can swap a device in place (same list index, new id)
  // without raising deviceAdd or deviceRemove
  sdl.swap = (id, newId) => {
    const dev = devOf(id);
    if (dev) Object.assign(dev, { id: newId, path: `/dev/pad${newId}`, name: `pad ${newId}` });
  };
  return sdl;
}
const ctl = (sdl, id) => sdl.opened.filter((c) => c.device.id === id && !c.closed)[0];
const view = (pads) => pads.map((p) => (p.connected ? p.buttons : '-')).join(' ');
const slotsOf = (sdl) => sdl.opened.filter((c) => !c.closed).map((c) => c.device.id);

test('four controllers: each its own pad, the keyboard on pad 0', () => {
  const sdl = fakeSdl([10, 11]);
  const slots = createPadSlots(sdl);
  sdl.plug(12); sdl.plug(13);
  ctl(sdl, 10).press('a'); ctl(sdl, 11).press('b'); ctl(sdl, 12).press('x'); ctl(sdl, 13).press('y');
  ctl(sdl, 12).stick('leftStickX', -1);
  const pads = slots.pads(BUTTON.START);
  assert.equal(view(pads), [BUTTON.A | BUTTON.START, BUTTON.B, BUTTON.X, BUTTON.Y].join(' '));
  assert.equal(pads[2].leftX, -32767);
  assert.equal(slots.controller(3), ctl(sdl, 13));
});

test('a controller reported twice is opened once', () => {
  const sdl = fakeSdl([10]);
  const slots = createPadSlots(sdl);
  sdl.emit('deviceAdd', { device: sdl.devices[0] }); // SDL also announces a controller present at start
  ctl(sdl, 10).press('a');
  assert.equal(sdl.opened.length, 1);
  assert.equal(view(slots.pads()), `${BUTTON.A} - - -`);
});

test('a button held before the controller opens counts', () => {
  const sdl = fakeSdl([]);
  const slots = createPadSlots(sdl);
  const real = sdl.openDevice;
  sdl.openDevice = (dev) => { const c = real(dev); c.buttons.a = true; return c; };
  sdl.plug(10);
  assert.equal(view(slots.pads()), `${BUTTON.A} - - -`);
});

// The original misalignment: with a free slot earlier, an arriving controller
// must take THAT slot and never disturb the players already in theirs.
test('a controller arriving later takes the first free slot, not slot 0', () => {
  const sdl = fakeSdl([]);
  const slots = createPadSlots(sdl);
  sdl.plug(10); sdl.plug(11);              // slots 0 and 1
  sdl.unplug(10);                          // slot 0 free, 11 stays in slot 1
  ctl(sdl, 11).press('a');
  sdl.plug(12);
  const pads = slots.pads(BUTTON.B);
  assert.equal(slots.device(0).id, 12, 'the newcomer fills the free slot');
  assert.equal(slots.device(1).id, 11, 'the seated player keeps its slot');
  // keyboard on 0 with the newcomer's pad, player 2 untouched by the keyboard
  assert.equal(view(pads), `${BUTTON.B} ${BUTTON.A} - -`);
});

test('one going away leaves the others in their slots; a new one takes the free slot', () => {
  const sdl = fakeSdl([10, 11, 12]);
  const slots = createPadSlots(sdl);
  ctl(sdl, 12).press('y');
  sdl.unplug(11);
  assert.equal(view(slots.pads()), `0 - ${BUTTON.Y} -`);
  sdl.plug(14); ctl(sdl, 14).press('b');
  assert.equal(view(slots.pads()), `0 ${BUTTON.B} ${BUTTON.Y} -`);
  sdl.plug(15); sdl.plug(16); // a fifth waits
  assert.equal(slots.device(3).id, 15);
  assert.equal(sdl.opened.filter((c) => c.device.id === 16).length, 0);
});

// A controller that arrived while every slot was taken used to be lost for the
// rest of the session: only deviceAdd opened anything, and nothing raised it
// again for a device already in SDL's list.
test('a refused fifth controller takes the slot the next unplug frees', () => {
  const sdl = fakeSdl([10, 11, 12, 13]);
  const slots = createPadSlots(sdl);
  sdl.plug(14);                 // fifth: waits in SDL's list
  assert.equal(sdl.opened.filter((c) => c.device.id === 14).length, 0);
  assert.equal(slots.pads()[3].connected, true, 'four players before the unplug');
  slots.pads();
  assert.equal(sdl.opened.filter((c) => c.device.id === 14).length, 0, 'still waiting');

  sdl.unplug(11);               // frees slot 1; the fifth is already listed
  const pads = slots.pads();
  assert.equal(slots.device(1)?.id, 14, 'the waiting controller enters the freed slot');
  assert.deepEqual(pads.slice(0, 4).map((p) => p.connected), [true, true, true, true]);
  assert.equal(sdl.opened.filter((c) => c.device.id === 14).length, 1, 'opened once');
});

test('with no controller pad 0 is the keyboard and pads 1-3 are empty', () => {
  const slots = createPadSlots(fakeSdl([]));
  assert.equal(view(slots.pads(BUTTON.A)), `${BUTTON.A} - - -`);
  assert.equal(slots.controller(0), null);
});

// Podcast: a pad unplugged mid-press must zero on the frame after, or the
// character keeps walking on buttons nobody is holding any more.
test('an unplug zeroes the slot\'s buttons and axes immediately', () => {
  const sdl = fakeSdl([10, 11]);
  const slots = createPadSlots(sdl);
  ctl(sdl, 10).press('a'); ctl(sdl, 10).stick('leftStickX', 0.8);
  ctl(sdl, 11).press('b');
  let pads = slots.pads();
  assert.equal(pads[0].buttons, BUTTON.A);
  assert.equal(pads[0].leftX, 26214);

  sdl.unplug(10);
  pads = slots.pads();
  assert.equal(pads[0].connected, true, 'pad 0 stays the keyboard pad');
  assert.equal(pads[0].buttons, 0, 'the held button must not survive the unplug');
  assert.equal(pads[0].leftX, 0, 'a held stick must not survive either');
  assert.equal(pads[1].buttons, BUTTON.B, 'the other player stays in slot 1, not pulled forward');
  assert.equal(slots.device(1).id, 11);
});

// @kmamal/sdl 0.11's list reconcile can PUT a different device at the same
// list index, with no deviceAdd and no deviceRemove. Going only by events
// would leave the old slot holding a closed controller and the newcomer
// invisible.
test('a device swapped in SDL\'s list in place is picked up, and the old slot zeroed', () => {
  const sdl = fakeSdl([10]);
  const slots = createPadSlots(sdl);
  ctl(sdl, 10).press('a');
  sdl.swap(10, 20);              // 10 replaced by 20 at the same index, no event
  const pads = slots.pads();
  assert.equal(slots.device(0).id, 20, 'the new device occupies the slot');
  assert.equal(pads[0].buttons, 0, 'and the old device\'s held button is gone');
});

// Use SDL's documented axis keys, not the cartridge ABI's different names.
test('SDL stick axes reach the cartridge and report the active input device', () => {
  const sdl = fakeSdl([10]), used = [];
  let t = 0;
  const slots = createPadSlots(sdl, { used: (slot) => used.push(slot) }, { now: () => t });
  t = 1000;
  ctl(sdl, 10).axes = { leftTrigger: 0, rightTrigger: 0 };
  slots.pads();   // the triggers seen released
  for (const [axis, value] of Object.entries({
    leftStickX: 0.75, leftStickY: -0.5, rightStickX: -1, rightStickY: 0.25,
    leftTrigger: 0.8, rightTrigger: 0.6,
  })) ctl(sdl, 10).stick(axis, value);
  const [p] = slots.pads();
  assert.deepEqual([p.leftX, p.leftY, p.rightX, p.rightY, p.leftTrigger, p.rightTrigger],
    [24575, -16383, -32767, 8192, 26214, 19660]);
  assert.equal(used.length, 4); // two sticks plus both triggers exceed .5
  assert(used.every((slot) => slot === 0));
  slots.close();
});

// The rest of the BUTTON set, as SDL names it. Guide was SELECT and the stick
// clicks were missing: on an X360 pad the Guide button lit Select and L3/R3
// did nothing (seen in the test cart, testcart/).
test('Guide, the stick clicks and the paddles reach the cart as their own buttons', () => {
  const sdl = fakeSdl([10]);
  const slots = createPadSlots(sdl);
  const want = { back: BUTTON.SELECT, start: BUTTON.START, guide: BUTTON.GUIDE, leftStick: BUTTON.L3,
    rightStick: BUTTON.R3, paddle1: BUTTON.PADDLE1, paddle2: BUTTON.PADDLE2, paddle3: BUTTON.PADDLE3,
    paddle4: BUTTON.PADDLE4 };
  for (const [name, bit] of Object.entries(want)) {
    ctl(sdl, 10).buttons = { [name]: true };
    assert.equal(slots.pads()[0].buttons, bit, name);
  }
  slots.close();
});

// @kmamal/sdl 0.11 hands an X360 pad's released triggers over as 0.50001 and
// a full press as 1 (it maps SDL's 0..32767 again against the raw axis's
// -32768 start). The left trigger showed half pressed at rest.
test('a trigger that rests at 0.5 reads 0 released and 32767 full', () => {
  const sdl = fakeSdl([10]);
  let t = 0;
  const slots = createPadSlots(sdl, {}, { now: () => t });
  const c = ctl(sdl, 10);
  c.axes = { leftTrigger: 0.5000076295109483, rightTrigger: 0.5000076295109483 };
  assert.equal(slots.pads()[0].leftTrigger, 0, 'before it settles: 0');
  t = 600;
  assert.deepEqual([slots.pads()[0].leftTrigger, slots.pads()[0].rightTrigger], [0, 0], 'released');
  c.axes.leftTrigger = 1;
  c.axes.rightTrigger = 0.75;
  const p = slots.pads()[0];
  assert.equal(p.leftTrigger, 32767, 'full');
  assert.ok(Math.abs(p.rightTrigger - 16383) <= 1, 'halfway');
  slots.close();
});

test('a trigger that rests at 0 is unchanged, and one held at start corrects when released', () => {
  const sdl = fakeSdl([10]);
  let t = 0;
  const slots = createPadSlots(sdl, {}, { now: () => t });
  t = 600;
  const c = ctl(sdl, 10);
  c.axes = { leftTrigger: 0, rightTrigger: 0.8 };   // the right one held from the start
  let p = slots.pads()[0];
  assert.deepEqual([p.leftTrigger, p.rightTrigger], [0, 0]);
  c.axes = { leftTrigger: 0.5, rightTrigger: 0 };   // released
  p = slots.pads()[0];
  assert.equal(p.leftTrigger, 16384);
  assert.equal(p.rightTrigger, 0);
  c.axes.rightTrigger = 0.8;
  assert.equal(slots.pads()[0].rightTrigger, 26214);
  slots.close();
});

// Two pads have two rest points; each keeps its own (a scale learned on one
// must never be applied to the other), and a pad taking a freed slot gets a
// fresh settle of its own.
test('each controller\'s trigger rest is its own', () => {
  const sdl = fakeSdl([10, 11]);
  let t = 0;
  const slots = createPadSlots(sdl, {}, { now: () => t });
  t = 1000;
  ctl(sdl, 10).axes = { leftTrigger: 0.5 };
  ctl(sdl, 11).axes = { leftTrigger: 0.6 };
  let pads = slots.pads();
  assert.deepEqual([pads[0].leftTrigger, pads[1].leftTrigger], [0, 0], 'both released at their rest');

  ctl(sdl, 10).axes.leftTrigger = 1;
  ctl(sdl, 11).axes.leftTrigger = 1;
  pads = slots.pads();
  assert.equal(pads[0].leftTrigger, 32767, 'pad 1 full travel from its rest');
  assert.equal(pads[1].leftTrigger, 32767, 'pad 2 full travel from ITS rest');

  // A pad in the same slot as another (the first one went, a new one came)
  // starts its own settle, so its first unstable reading is not a rest.
  sdl.unplug(11);
  t = 1100;
  sdl.plug(12);
  ctl(sdl, 12).axes = { leftTrigger: 0.7 };
  pads = slots.pads();
  assert.equal(pads[1].leftTrigger, 0, 'fresh pad: settling, so released');
  t = 1700;
  pads = slots.pads();
  assert.equal(pads[1].leftTrigger, 0, 'rest of 0.7 reads released');
  ctl(sdl, 12).axes.leftTrigger = 1;
  assert.equal(slots.pads()[1].leftTrigger, 32767);
  slots.close();
});

test('close releases every controller and stops listening; a second close is a no-op', () => {
  const sdl = fakeSdl([10, 11]);
  const slots = createPadSlots(sdl);
  const closed = sdl.opened.filter((c) => c.device.id === 10 || c.device.id === 11);
  slots.close();
  assert.equal(sdl.listenerCount('deviceAdd'), 0, 'deviceAdd must not be left registered');
  assert.equal(sdl.listenerCount('deviceRemove'), 0, 'deviceRemove must not be left registered');
  assert.deepEqual(slotsOf(sdl), [], 'every controller is closed');
  assert.equal(closed.every((c) => c.closed), true);

  assert.doesNotThrow(() => slots.close(), 'closing twice must not throw');
  // nothing reopens behind a closed set: a plug after close changes nothing
  sdl.plug(12);
  assert.deepEqual(slotsOf(sdl), []);
  assert.equal(slots.pads()[0].buttons, 0);
});

// @kmamal/sdl's `devices`, `buttons` and `axes` getters poll pending SDL
// events, so a read can dispatch deviceAdd/deviceRemove SYNCHRONOUSLY, inside
// reconcile() or inside a pad build. Without guards the nested pass mutates the
// slot array while it is being walked, and a `buttons` read that triggers an
// unplug still returns the dead controller's state for that frame -- the stuck
// walk this module exists to prevent.
test('a device event dispatched during a read cannot leave a dead pad lit', () => {
  const sdl = new EventEmitter();
  let devices = [{ id: 1, path: '/dev/pad1', name: 'pad 1' }];
  let pendingUnplug = false;
  Object.defineProperty(sdl, 'devices', { get() { return devices; } });
  const opened = [];
  sdl.openDevice = (dev) => {
    const c = new EventEmitter();
    c.device = dev; c.closed = false; c.hasRumble = true;
    c._buttons = {}; c._axes = {};
    // Reading `buttons` polls SDL: queue an unplug to fire exactly here.
    Object.defineProperty(c, 'buttons', {
      get() {
        if (pendingUnplug) {
          pendingUnplug = false;
          devices = [];
          sdl.emit('deviceRemove', { type: 'deviceRemove', device: undefined });
        }
        return c._buttons;
      },
    });
    Object.defineProperty(c, 'axes', { get() { return c._axes; } });
    c.close = () => { if (c.closed) throw new Error('closed'); c.closed = true; c.removeAllListeners(); };
    opened.push(c);
    return c;
  };
  const slots = createPadSlots(sdl);

  opened[0]._buttons.a = true;      // the pad is held when it is yanked
  pendingUnplug = true;             // the very next read of `buttons` reports the unplug
  const pads = slots.pads();
  assert.equal(opened[0].closed, true, 'the unplug fired during the read');
  assert.equal(pads[0].buttons, 0, 'the dead pad\'s held button must not reach the cart');
  assert.equal(pads[1].connected, false);
  slots.close();
});

// @kmamal/sdl's `devices` getter also polls pending SDL events, so reading the
// list dispatches deviceAdd/deviceRemove INSIDE reconcile(). The pass is
// idempotent: a controller is opened once however many nested passes see it,
// and the caller is notified once per real change.
test('a device event fired by the list read is applied exactly once', () => {
  const sdl = new EventEmitter();
  let pending = [];
  // Start with a controller already listed AND a queued add for it: the
  // startup read polls, dispatches that add, and the handler re-enters.
  const devices = [{ id: 1, path: '/dev/pad1', name: 'pad 1' }];
  pending.push({ type: 'deviceAdd', device: devices[0] });
  Object.defineProperty(sdl, 'devices', {
    get() {
      while (pending.length) { const e = pending.shift(); sdl.emit(e.type, e); }
      return devices;
    },
  });
  const opened = [], notes = [];
  sdl.openDevice = (dev) => {
    const c = new EventEmitter();
    c.device = dev; c.closed = false; c.hasRumble = true; c.buttons = {}; c.axes = {};
    c.close = () => { if (c.closed) throw new Error('closed'); c.closed = true; c.removeAllListeners(); };
    opened.push(c);
    return c;
  };
  const slots = createPadSlots(sdl, {
    added: (slot, dev) => notes.push(`+${dev.id}@${slot}`),
    removed: (slot) => notes.push(`-${slot}`),
  });
  assert.equal(opened.length, 1, 'opened once, not once per nested pass');
  assert.deepEqual(notes, ['+1@0'], 'the caller is notified once');
  assert.deepEqual(slots.pads().map((p) => p.connected), [true, false, false, false]);

  const dev = { id: 2, path: '/dev/pad2', name: 'pad 2' };
  devices.push(dev);
  pending.push({ type: 'deviceAdd', device: dev });
  const pads = slots.pads();
  assert.equal(opened.length, 2, 'one pass per device, not one per nested pass');
  assert.deepEqual(notes, ['+1@0', '+2@1'], 'no duplicate notification for the newcomer');
  assert.deepEqual(pads.map((p) => p.connected), [true, true, false, false]);

  pending.push({ type: 'deviceRemove', device: undefined });
  devices.splice(devices.indexOf(dev), 1);
  const after = slots.pads();
  assert.equal(opened[1].closed, true, 'the unplug during the read still lands');
  assert.deepEqual(notes, ['+1@0', '+2@1', '-1'], 'removed exactly once');
  assert.deepEqual(after.map((p) => p.connected), [true, false, false, false]);
  slots.close();
});

// Long sessions: a plug/unplug cycle must not leak an open controller (or
// the closure its listeners held) by the end of it.
test('plugging and unplugging repeatedly leaks no controller', () => {
  const sdl = fakeSdl([]);
  const slots = createPadSlots(sdl);
  for (let i = 0; i < 100; i++) {
    sdl.plug(100 + i);
    assert.equal(slots.pads()[0].connected, true);
    ctl(sdl, 100 + i).press('a');
    assert.equal(slots.pads()[0].buttons, BUTTON.A);
    sdl.unplug(100 + i);
    assert.equal(slots.pads()[0].buttons, 0);
  }
  assert.deepEqual(slotsOf(sdl), [], 'no controller left open');
  assert.equal(sdl.listenerCount('deviceAdd'), 1, 'one listener, not one per cycle');
  assert.equal(sdl.listenerCount('deviceRemove'), 1);
  slots.close();
});
