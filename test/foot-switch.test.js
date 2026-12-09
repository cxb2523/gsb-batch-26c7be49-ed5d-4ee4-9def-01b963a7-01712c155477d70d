import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BUTTON } from '../src/abi.js';
import { FOOT_SWITCHES, reportButtons, openFootSwitches } from '../src/footSwitch.js';

const RS = FOOT_SWITCHES[0];
const report = (b) => Buffer.from([0, 0, b, 0, 0, 0, 0, 0]);
const pedal = (path) => ({ vendorId: 0x07b4, productId: 0x0218, path });

function fakeHid(devices) {
  const opened = [];
  class HID extends EventEmitter {
    constructor(path) { super(); this.path = path; this.closed = false; opened.push(this); }
    close() { this.closed = true; }
  }
  return { hid: { devices: () => devices, HID }, opened };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Olympus RS pedals map left/middle/right to west/south/east', () => {
  assert.equal(reportButtons(RS, report(0x04)), BUTTON.X);
  assert.equal(reportButtons(RS, report(0x02)), BUTTON.A);
  assert.equal(reportButtons(RS, report(0x01)), BUTTON.B);
  assert.equal(reportButtons(RS, report(0x07)), BUTTON.X | BUTTON.A | BUTTON.B);
  assert.equal(reportButtons(RS, report(0x00)), 0);
});

test('held pedals reach buttons(); an unplug releases them', async () => {
  const devs = [pedal('p1')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid });
  assert.equal(opened.length, 1);
  assert.equal(fs.buttons(), 0);
  opened[0].emit('data', report(0x06));
  assert.equal(fs.buttons(), BUTTON.X | BUTTON.A);
  opened[0].emit('error', new Error('unplugged'));
  assert.equal(fs.buttons(), 0);
  assert.equal(opened[0].closed, true);
  fs.close();
});

test('unknown HID devices are ignored; a pedal plugged in later is picked up', async () => {
  const devs = [{ vendorId: 0x1234, productId: 0x5678, path: 'kbd' }];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  assert.equal(opened.length, 0);
  devs.push(pedal('p2'));
  await wait(40);
  assert.equal(opened.length, 1);
  opened[0].emit('data', report(0x01));
  assert.equal(fs.buttons(), BUTTON.B);
  fs.close();
  assert.equal(opened[0].closed, true);
});

// The scan used to run only while NOTHING was open, so a second pedal (or a
// second unit on the other foot) stayed invisible until the first was closed.
test('a second pedal is picked up while one is already open', async () => {
  const devs = [pedal('p1')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  assert.equal(opened.length, 1);
  opened[0].emit('data', report(0x04));
  assert.equal(fs.buttons(), BUTTON.X);

  devs.push(pedal('p2'));
  await wait(40);
  assert.equal(opened.length, 2, 'the second pedal must be opened too');
  opened[1].emit('data', report(0x02));
  assert.equal(fs.buttons(), BUTTON.X | BUTTON.A, 'both pedals OR into pad 0');
  fs.close();
  assert.deepEqual(opened.map((d) => d.closed), [true, true]);
});

// Not every driver raises an `error` on unplug: on Windows the path simply
// disappears from devices(). Its last report must not keep the button held.
test('a pedal gone from the device list releases its buttons', async () => {
  const devs = [pedal('p1')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  opened[0].emit('data', report(0x07));
  assert.equal(fs.buttons(), BUTTON.X | BUTTON.A | BUTTON.B);

  devs.length = 0;               // gone from the list, with NO error event
  await wait(40);
  assert.equal(fs.buttons(), 0, 'a pedal that left the list must release');
  assert.equal(opened[0].closed, true, 'and its handle must be closed');
  fs.close();
});

// Polling must not keep re-opening what is already open, or a long session
// with a pedal attached grows a handle (and a listener closure) a tick.
test('polling a steady pedal does not reopen it', async () => {
  const devs = [pedal('p1'), pedal('p2')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  opened[0].emit('data', report(0x04));
  opened[1].emit('data', report(0x01));
  assert.equal(fs.buttons(), BUTTON.X | BUTTON.B);
  await wait(60);
  assert.equal(opened.length, 2, 'no duplicate handles over many scans');
  assert.equal(fs.buttons(), BUTTON.X | BUTTON.B, 'state survives the scans');
  fs.close();
});

test('close releases the device and stops polling; a second close is a no-op', async () => {
  const devs = [pedal('p1')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  fs.close();
  assert.equal(opened[0].closed, true, 'the pedal is closed on close');
  assert.equal(fs.buttons(), 0);
  assert.doesNotThrow(() => fs.close(), 'closing twice must not throw');

  // No timer may remain: a pedal added AFTER close must never be opened.
  devs.push(pedal('p2'));
  await wait(40);
  assert.equal(opened.length, 1, 'closed: the poll timer must be gone');
  assert.equal(fs.buttons(), 0);
});

test('reports from a stale handle after close cannot reach buttons()', async () => {
  const devs = [pedal('p1')];
  const { hid, opened } = fakeHid(devs);
  const fs = await openFootSwitches({ hid, pollMs: 10 });
  fs.close();
  opened[0].emit('data', report(0x07)); // whatever the dead handle still delivers
  assert.equal(fs.buttons(), 0);
});
