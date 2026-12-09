// hp2.ini, the game's settings file (upstream recomp/runtime/pcconfig.cpp): "key=value ; comment" lines; [sections] have no "=" and are
// skipped, a ";" starts a comment. The start page's Graphics panel reads it and merges its changes into it, so everything it does not know
// (the controls, the language, a comment) stays exactly as the game wrote it, and the game rewrites the file in its own format whenever its
// menus save. Pure (no DOM, no OPFS): it runs under node (tests/ini.test.mjs).

// the file's keys and their values as text: { scale: '2', aspect: '2', window: '960,720', ... }
export function parseIni(text) {
  const out = {};
  for (const raw of String(text || '').split('\n')) {
    const line = raw.split(';')[0];
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (key) out[key] = line.slice(eq + 1).trim();
  }
  return out;
}

// the file with `changes` ({ key: value }) in it: a key that is there keeps its place, its spacing and its comment, one that is not is added
// at the end. Nothing else is touched. An empty text gets the game's own [video] heading.
const LINE = /^(\s*)([A-Za-z0-9_]+)(\s*=\s*)([^;\r\n]*?)(\s*)(;[^\r\n]*)?(\r?)$/;
export function mergeIni(text, changes) {
  const keys = Object.keys(changes);
  const seen = new Set();
  const lines = String(text || '').split('\n').map(line => {
    const m = LINE.exec(line);
    if (!m || !keys.includes(m[2])) return line;
    seen.add(m[2]);
    return `${m[1]}${m[2]}${m[3]}${changes[m[2]]}${m[5]}${m[6] || ''}${m[7]}`;
  });
  const added = keys.filter(k => !seen.has(k)).map(k => `${k}=${changes[k]}`);
  if (!added.length) return lines.join('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) lines.push('[video]');
  return [...lines, ...added, ''].join('\n');
}

// ---- reading the panel's known keys over the file's own text --------------------------------------------------------
// A row is one of GROUPS' rows: { key, def, opts: [[value, label], ...] } for a list, or { key, def, lo, hi, step } for a slider.
// The file stays the source of truth for everything the panel does not know (other keys, sections, comments): this only turns the known
// keys into usable control values. A key that is absent, empty, not a number or outside the setting's domain is "damaged": the row shows
// its default instead of a broken control, and the raw text is left exactly as it was (a read never writes).
export function parseSetting(row, raw) {
  if (raw === undefined) return { value: row.def, valid: true, present: false };
  const s = String(raw).trim();
  if (s === '') return { value: row.def, valid: false, present: true };
  const n = Number(s);
  if (!Number.isFinite(n)) return { value: row.def, valid: false, present: true };
  if (row.opts) {
    return row.opts.some(([v]) => Number(v) === n)
      ? { value: n, valid: true, present: true }
      : { value: row.def, valid: false, present: true };
  }
  if (n < row.lo || n > row.hi) return { value: row.def, valid: false, present: true };
  // the range controls step from lo, so an off-grid value is shown on the nearest step (float noise trimmed)
  const snapped = Number((row.lo + Math.round((n - row.lo) / row.step) * row.step).toFixed(6));
  return { value: snapped, valid: true, present: true };
}

// { values: {key: number}, invalid: [keys whose stored value is unusable], ini: the parsed raw text }
export function readSettings(text, rows) {
  const ini = parseIni(text);
  const values = {};
  const invalid = [];
  for (const r of rows) {
    const got = parseSetting(r, ini[r.key]);
    values[r.key] = got.value;
    if (!got.valid) invalid.push(r.key);
  }
  return { values, invalid, ini };
}

// The page starts a browser with the widest picture (aspect=2, 16:9, see store.js seedSettings). The panel's own first write must carry
// that seed too when the file has no aspect key at all yet (a missing or empty file); an explicit aspect the game wrote (even 0 = 4:3,
// or a damaged value the user is about to replace) is left to the normal merge. A change to aspect in `changes` always wins.
export function seedAspectChanges(text, changes, defaultAspect) {
  if (Object.prototype.hasOwnProperty.call(changes, 'aspect')) return changes;
  return parseIni(text).aspect === undefined ? { aspect: defaultAspect, ...changes } : changes;
}
