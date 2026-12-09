// node --test tests/settings.test.mjs : the Graphics panel's schema-aware reading of hp2.ini (web/src/ini.js): defaults for a missing or
// damaged file, validation of known keys, and preservation of everything the panel does not own when it merges a change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIni, mergeIni, parseSetting, readSettings, seedAspectChanges } from '../web/src/ini.js';
import { GROUPS, ROWS, DEFAULTS } from '../web/src/graphics.js';

// the panel's rows are the same schema the browser uses; importing graphics.js is safe in Node (no DOM touch at module scope)
assert.equal(ROWS.length, Object.keys(DEFAULTS).length);

const GAME_STYLE = [
  '; NFS Hot Pursuit 2 settings, written by the game itself',
  '',
  '[video]',
  'scale=2            ; 1 to 8',
  'fullscreen=0',
  'window=960,720',
  'aspect=0           ; 0 = 4:3, 1 = 16:10, 2 = 16:9',
  'smooth=1',
  'frame_rate=60',
  'draw_distance=300',
  'max_detail=1',
  'reflections=2',
  'brightness=10',
  'contrast=110',
  'gamma=120',
  'show_fps=1',
  'profile=VIT',
  'language=ENGLISH',
  '',
  '[audio]',
  'volume=100',
  '',
  'key_accelerate=87,0',
  'unknown_future_key=keep me',
  '',
].join('\n');

test('readSettings of a missing/empty file gives every row its default', () => {
  const empty = readSettings('', ROWS);
  assert.deepEqual(empty.values, { ...DEFAULTS });
  assert.deepEqual(empty.invalid, []);
  const undef = readSettings(undefined, ROWS);
  assert.deepEqual(undef.values, { ...DEFAULTS });
});

test('readSettings never throws on binary-ish or random garbage and shows defaults', () => {
  for (const garbage of ['\u0000\u0001\u0002\xFF\xFEgarbage', 'this is not an ini file at all', '===???===']) {
    const { values } = readSettings(garbage, ROWS);
    assert.deepEqual(values, { ...DEFAULTS }, `garbage: ${JSON.stringify(garbage).slice(0, 40)}`);
  }
  const broken = readSettings('scale=@@@\naspect=??\n', ROWS);
  assert.deepEqual(broken.values.scale, DEFAULTS.scale);
  assert.deepEqual(broken.values.aspect, DEFAULTS.aspect);
  assert.ok(broken.invalid.includes('scale') && broken.invalid.includes('aspect'));
});

test('readSettings reads a game-written file and normalizes every known row', () => {
  const { values, invalid } = readSettings(GAME_STYLE, ROWS);
  assert.deepEqual(invalid, []);
  assert.equal(values.aspect, 0);          // the game's own 4:3 is a valid choice, not replaced by the 16:9 seed
  assert.equal(values.scale, 2);
  assert.equal(values.smooth, 1);
  assert.equal(values.frame_rate, 60);
  assert.equal(values.draw_distance, 300);
  assert.equal(values.max_detail, 1);
  assert.equal(values.reflections, 2);
  assert.equal(values.brightness, 10);
  assert.equal(values.contrast, 110);
  assert.equal(values.gamma, 120);
  assert.equal(values.show_fps, 1);
});

test('damaged known values fall back to the row default and are reported', () => {
  const damaged = [
    '[video]',
    'scale=banana',          // not a number
    'aspect=9',              // outside the list
    'frame_rate=',           // empty
    'brightness=999',        // outside the slider range
    'gamma=abc',
    'contrast=125',          // in range but off the 5 step grid -> snapped for display
    'draw_distance=250',     // not one of the list values
    'show_fps=7',
  ].join('\n');
  const { values, invalid } = readSettings(damaged, ROWS);
  assert.equal(values.scale, DEFAULTS.scale);
  assert.equal(values.aspect, DEFAULTS.aspect);
  assert.equal(values.frame_rate, DEFAULTS.frame_rate);
  assert.equal(values.brightness, DEFAULTS.brightness);
  assert.equal(values.gamma, DEFAULTS.gamma);
  assert.equal(values.draw_distance, DEFAULTS.draw_distance);
  assert.equal(values.show_fps, DEFAULTS.show_fps);
  assert.ok(invalid.includes('scale'));
  assert.ok(invalid.includes('aspect'));
  assert.ok(invalid.includes('frame_rate'));
  assert.ok(invalid.includes('brightness'));
  assert.ok(invalid.includes('gamma'));
  assert.ok(invalid.includes('draw_distance'));
  assert.ok(invalid.includes('show_fps'));
  // an in-range off-grid slider value is snapped to the step grid for the control
  assert.equal(values.contrast, 125);      // 125 is on the 5-grid from 50 (50 + 15*5)
});

test('parseSetting snaps an off-grid slider and clamps nothing in range', () => {
  const brightness = ROWS.find(r => r.key === 'brightness');
  assert.equal(parseSetting(brightness, '7').value, 5);     // nearest step from -50
  assert.equal(parseSetting(brightness, '-7').value, -5);
  assert.equal(parseSetting(brightness, '+10').value, 10);
  assert.equal(parseSetting(brightness, '-50').value, -50);
  assert.equal(parseSetting(brightness, '50').value, 50);
});

test('unknown keys and other sections are parsed aside but never become panel values', () => {
  const { ini, values } = readSettings(GAME_STYLE, ROWS);
  assert.equal(ini.profile, 'VIT');
  assert.equal(ini.language, 'ENGLISH');
  assert.equal(ini.volume, '100');
  assert.equal(ini.key_accelerate, '87,0');
  assert.equal(ini.unknown_future_key, 'keep me');
  assert.equal(values.volume, undefined);
  assert.equal(values.profile, undefined);
});

test('a panel merge into a damaged file changes only the touched key and keeps every other line verbatim', () => {
  const damaged = [
    '; a corrupted-looking but line-based config',
    '',
    '[video]',
    'scale=garbage ; the scale line stays until the user touches scale',
    'aspect=9',
    'mystery_key=保留我的内容',
    '',
    '[audio]',
    'volume=80',
    'other_section_key=still here',
    '',
  ].join('\n');
  const out = mergeIni(damaged, { frame_rate: 60 });
  const before = damaged.split('\n'), after = out.split('\n');
  // the merge appends the new key at the end (frame_rate was absent); every original line is byte-identical and in place
  for (const line of before) assert.ok(after.includes(line), `missing original line: ${JSON.stringify(line)}`);
  assert.match(out, /^frame_rate=60$/m);
  assert.equal(parseIni(out).mystery_key, '保留我的内容');
  assert.equal(parseIni(out).volume, '80');
  assert.equal(parseIni(out).other_section_key, 'still here');
  assert.equal(parseIni(out).scale, 'garbage');      // the damaged value is not "repaired" by an unrelated write
  // and the panel would still show defaults for the damaged known keys on the next read
  const { values } = readSettings(out, ROWS);
  assert.equal(values.scale, DEFAULTS.scale);
  assert.equal(values.aspect, DEFAULTS.aspect);
  assert.equal(values.frame_rate, 60);
});

test('rapid batch merge: all six changed keys land in the file together and match the UI values', () => {
  // the coalescing pump feeds one round with the whole burst; mergeIni applies every key in one document
  const burst = { aspect: 0, scale: 8, smooth: 0, frame_rate: 60, draw_distance: 400, brightness: -25, contrast: 140, gamma: 150,
    max_detail: 0, reflections: 1, show_fps: 1 };
  const out = mergeIni('', seedAspectChanges('', burst, DEFAULTS.aspect));
  const ini = parseIni(out);
  for (const [k, v] of Object.entries(burst)) assert.equal(Number(ini[k]), v, `${k}=${ini[k]} wanted ${v}`);
  // the user explicitly chose aspect, so no duplicate/seed override
  assert.equal((out.match(/^aspect=/gm) || []).length, 1);
});

test('seedAspectChanges adds 16:9 only when aspect is absent and never overrides a choice', () => {
  assert.deepEqual(seedAspectChanges('', { scale: 4 }, 2), { aspect: 2, scale: 4 });
  assert.deepEqual(seedAspectChanges('aspect=0\n', { scale: 4 }, 2), { scale: 4 });
  assert.deepEqual(seedAspectChanges('aspect=garbage\n', { scale: 4 }, 2), { scale: 4 });
  assert.deepEqual(seedAspectChanges('', { aspect: 0, scale: 4 }, 2), { aspect: 0, scale: 4 });
  // a game-style file with every key keeps everything and only the requested change
  const changes = seedAspectChanges(GAME_STYLE, { gamma: 200 }, DEFAULTS.aspect);
  assert.deepEqual(changes, { gamma: 200 });
});

test('mergeIni preserves CRLF and comments through a batch update', () => {
  const crlf = 'scale=2 ; keep this comment\r\naspect=0 ; and this one\r\n';
  const out = mergeIni(crlf, { scale: 8, frame_rate: 60 });
  assert.match(out, /^scale=8 ; keep this comment\r$/m);
  assert.match(out, /^aspect=0 ; and this one\r$/m);
  assert.match(out, /^frame_rate=60\r?$/m);
  assert.equal(parseIni(out).scale, '8');
});

test('GROUPS cover every panel control with a valid default and a sane domain', () => {
  for (const g of GROUPS) for (const r of g.rows) {
    assert.ok(r.key && r.label);
    if (r.opts) {
      assert.ok(r.opts.some(([v]) => v === r.def), `${r.key} default ${r.def} not in options`);
      for (const [v] of r.opts) assert.equal(Number.isFinite(Number(v)), true);
    } else {
      assert.ok(r.def >= r.lo && r.def <= r.hi, `${r.key} default outside range`);
      assert.equal((r.def - r.lo) % r.step, 0, `${r.key} default off step`);
      assert.equal(typeof r.fmt, 'function');
    }
  }
});
