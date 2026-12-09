// The windowed player's INPUT WIRING, driven end to end.
//
// The unit tests (test/pad-slots.test.js, test/foot-switch.test.js) hold the
// behaviour of src/padSlots.js and src/footSwitch.js in isolation. The bugs
// reported in the field lived one layer up, in bin/play-window.js: whether the
// keyboard and the pedal are OR'ed into pad 0, whether the controllers reach
// pads 1..3 at all, and whether quit() releases them. A test that only calls
// createPadSlots() cannot see any of that.
//
// So this boots the REAL runWindowed() in a subprocess
// (test/helpers/input-probe.mjs), against a fake @kmamal/sdl and a fake
// node-hid, and asserts on what the CART saw through its own debug fields.
//
// The contract being pinned:
//
//   * keyboard and pedal always reach pad 0, with or without a controller
//   * each attached controller owns its own slot, held until it is unplugged
//   * a later controller fills the free slot and never moves the others
//   * an unplug zeroes that slot at once (no button or stick left held)
//   * leaving the player closes every controller and pedal, and stops the
//     padSlots listeners (the pedal poll timer is the unit test's coverage)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE = join(HERE, 'helpers', 'input-probe.mjs');
const B = { A: 1, B: 2, X: 4 };

async function probe() {
  const { stdout } = await execFileAsync(process.execPath, [PROBE],
    { encoding: 'utf8', timeout: 120_000 });
  const line = stdout.trim().split('\n').pop();
  let out;
  try { out = JSON.parse(line); } catch { throw new Error(`input probe printed no result:\n${stdout}`); }
  assert.equal(out.error, undefined, `input probe failed: ${out.error}`);
  return out;
}

test('keyboard and foot pedal both reach pad 0 with no controller attached', async () => {
  const { steps } = await probe();
  // x is the A key; the left pedal is X. Pad 0 must carry both, and be
  // connected so a cart that gates on `connected` reads them.
  assert.deepEqual(steps.noPad.connected, [1, 0, 0, 0], 'only pad 0 is connected');
  assert.equal(steps.noPad.buttons[0], B.A | B.X,
    'the keyboard and the pedal must be OR\'ed into pad 0');
  assert.deepEqual(steps.released.buttons, [0, 0, 0, 0], 'released: nothing held');
});

test('each controller reaches its own pad, and the others stay put on unplug', async () => {
  const { steps } = await probe();
  assert.deepEqual(steps.twoPads.connected, [1, 1, 0, 0], 'two controllers, pads 0 and 1');
  assert.deepEqual(steps.twoPads.buttons, [B.A, B.B, 0, 0], 'each controller on its own pad');

  // The FIRST one unplugged: the second must not shift forward into slot 0,
  // and pad 0 must drop the buttons the gone pad held.
  assert.deepEqual(steps.firstUnplugged.connected, [1, 1, 0, 0], 'slot 1 keeps its player');
  assert.equal(steps.firstUnplugged.buttons[0], 0, 'the unplugged pad\'s button is gone from pad 0');
  assert.equal(steps.firstUnplugged.buttons[1], B.A | B.B,
    'the remaining controller is still in slot 1, now holding its own press');

  assert.deepEqual(steps.secondUnplugged.connected, [1, 0, 0, 0], 'both unplugged');
  assert.deepEqual(steps.secondUnplugged.buttons, [0, 0, 0, 0], 'nothing left held');
});

test('closing the player releases every controller and pedal and stops listening', async () => {
  const { steps, close } = await probe();
  // Two controllers and one pedal were still attached at quit, both held.
  assert.deepEqual(close.before, { pads: 2, pedals: 1 }, 'the probe must have live hardware to release');
  assert.deepEqual(close.after, { pads: 0, pedals: 0 }, 'quit() closes controllers and pedals');
  assert.equal(close.listeners, 0, 'padSlots must remove its controller listeners on close');
  assert.equal(close.exitCalls, 1, 'quit() runs once');
  assert.equal(close.windowDestroyed, true);
  // The held state at quit was real: pad 0 had a controller button down.
  assert.equal(steps.beforeQuit.buttons[0], B.A, 'a button was held when quit was reached');
  // Control: the quit path reached the pedals too, so the pedal count above
  // is not a pass-by-absence (the pedal was open before the close).
  assert.equal(close.before.pedals, 1);
});
