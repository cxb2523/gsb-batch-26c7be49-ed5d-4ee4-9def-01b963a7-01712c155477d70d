// The start page's Graphics panel: the game's own Options > Graphics (upstream recomp/runtime/pcsettings.cpp), set here before Play.
//
// hp2.ini (in the browser's private save folder) is the ONE source of truth for the picture settings. Both this panel and the game's
// own menus read and write that same file through web/src/store.js (the I/O worker serves the game's reads and its saves), so:
//   * a change here is merged into the file by a serialized, coalescing write pipeline and is fully durable before Play starts
//     (main.js awaits GraphicsPanel.flush()); the game then reads the new values at startup;
//   * when the game ends, main.js calls onGameEnded(), which unlocks the panel and re-reads the file the game may have rewritten;
//     a one-second stamp watcher also adopts external changes (the game, another tab, a restore) while the page is open;
//   * every commit is an atomic temp-file + rename (store.writeFile), so a reader - the game starting, the watcher, another tab -
//     never sees a half-written file.
// A missing, empty or damaged file shows the rows' defaults; unknown keys, sections and comments are never touched by a read and are
// kept byte-for-byte by mergeIni when the next change is merged in.
//
// Only what the browser build acts on is here. Left out, on purpose: VSync (a browser always waits for the screen), Window and Resolution (the
// canvas is the window; Alt+Enter is fullscreen), Antialiasing and Anisotropic Filtering (the game's menu has them, the web renderer does not
// draw either yet).
import { saveRoot, writeFile, readFile } from './store.js';
import { parseIni, mergeIni, readSettings, seedAspectChanges } from './ini.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const range = (lo, hi, step) => Array.from({ length: (hi - lo) / step + 1 }, (_, i) => lo + i * step);

// key: the hp2.ini key; def: what the game starts with, except aspect (a new browser starts at 16:9: store.js seedSettings); opts: [value, label]
// for a list, or lo/hi/step/fmt for a slider; help: the game's own line under it, a little plainer
export const GROUPS = [
  { title: 'Picture', rows: [
    { key: 'aspect', label: 'Aspect ratio', def: 2, opts: [[0, '4:3'], [1, '16:10'], [2, '16:9']],
      help: 'The shape of the race picture, never wider than the window. The menus stay 4:3.' },
    { key: 'scale', label: 'Render scale', def: 2, opts: range(1, 8, 1).map(n => [n, `${n}x`]),
      help: 'The picture\'s detail, times the PS2\'s 512 × 448. 4x and more need a strong graphics card.' },
    { key: 'smooth', label: 'Scaling', def: 1, opts: [[1, 'Smooth'], [0, 'Sharp']],
      help: 'How the picture is scaled to the window.' },
  ] },
  { title: 'Quality', rows: [
    { key: 'frame_rate', label: 'Frame rate', def: 30, opts: [[30, '30 FPS'], [60, '60 FPS']],
      help: 'The race\'s frame rate. The PS2\'s was 30. The menus always run at 60.' },
    { key: 'draw_distance', label: 'Draw distance', def: 200, opts: [100, 150, 200, 300, 400].map(n => [n, `${n}%`]),
      help: 'How far away scenery still shows. 100% is the PS2\'s.' },
    { key: 'max_detail', label: 'Level of detail', def: 1, opts: [[1, 'Maximum'], [0, 'Original']],
      help: 'Maximum: scenery and cars always at their most detailed models. Original: as on the PS2.' },
    { key: 'reflections', label: 'Reflections', def: 0, opts: [[0, 'PS2'], [1, 'Advanced'], [2, 'High']],
      help: 'The reflections on the cars. Advanced: new every frame. High: new every frame, at twice the resolution.' },
  ] },
  { title: 'Image', reset: true, rows: [
    { key: 'brightness', label: 'Brightness', def: 0, lo: -50, hi: 50, step: 5, fmt: v => (v > 0 ? '+' : '') + v,
      help: 'Lighter or darker, all over.' },
    { key: 'contrast', label: 'Contrast', def: 100, lo: 50, hi: 150, step: 5, fmt: v => `${v}%`,
      help: 'The difference between light and dark.' },
    { key: 'gamma', label: 'Gamma', def: 100, lo: 50, hi: 200, step: 5, fmt: v => (v / 100).toFixed(2),
      help: 'Above 1.00 the dark parts get lighter.' },
  ] },
  { title: 'Extras', rows: [
    { key: 'show_fps', label: 'Show FPS', def: 0, opts: [[0, 'Off'], [1, 'On']],
      help: 'Frames per second in the corner of the picture.' },
  ] },
];
const ROWS = GROUPS.flatMap(g => g.rows);
export { ROWS };
export const DEFAULTS = Object.fromEntries(ROWS.map(r => [r.key, r.def]));

const SAVING_NOTE = 'Saving changes…';
const SAVED_NOTE = 'Saved — the settings apply the next time the game starts.';
const RUNNING_NOTE = 'Read-only while the game is running: change the picture in the game (Options › Graphics). This panel unlocks and refreshes as soon as the game ends.';

export class GraphicsPanel {
  constructor({ busy } = {}) {
    this.busy = typeof busy === 'function' ? busy : () => false;   // () => true while a game process runs (main.js)
    this.root = $('graphics');
    this.controls = new Map();            // key -> { r, input, out }
    this.values = { ...DEFAULTS };       // what the controls show: always a valid value per row
    this.locked = false;                  // main.js locks the panel from the Play click until the game ends
    this.pending = new Map();             // coalesced, not-yet-committed changes: key -> latest value
    this.loop = Promise.resolve();        // the single write pump; flush() waits on it
    this.pumping = false;
    this.lastStamp = null;                // hp2.ini's File.lastModified we last adopted/committed
    this.msg = $('graphics-msg');
    this.build();
    $('graphics-reset').addEventListener('click', () => this.set(DEFAULTS));
    // the file can change outside this panel (the game's menus on exit, another tab, a backup restore): adopt it when idle
    this.watch = setInterval(() => { this.poll().catch(() => {}); }, 1000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.poll(true).catch(() => {}); });
    this.refresh().catch(e => this.fail(e));
  }

  build() {
    const host = $('graphics-groups');
    for (const g of GROUPS) {
      const body = el('div', { className: 'gfx-body' });
      const head = el('div', { className: 'gfx-head' }, el('h3', { textContent: g.title }));
      if (g.reset) {
        const btn = el('button', { type: 'button', className: 'text-btn', textContent: 'Reset' });
        btn.addEventListener('click', () => this.set(Object.fromEntries(g.rows.map(r => [r.key, r.def]))));
        head.append(btn);
      }
      for (const r of g.rows) body.append(this.row(r));
      if (g.title === 'Picture') body.append($('blur-wrap'));        // the page's own option, next to the game's
      const group = el('section', { className: 'gfx-group' }, head, body);
      group.setAttribute('aria-label', g.title);
      host.append(group);
    }
  }

  row(r) {
    const id = `gfx-${r.key}`;
    let input, out = null;
    if (r.opts) {
      input = el('select', { id });
      for (const [v, text] of r.opts) input.append(el('option', { value: v, textContent: text }));
      input.addEventListener('change', () => this.set({ [r.key]: Number(input.value) }));
    } else {
      input = el('input', { id, type: 'range', min: r.lo, max: r.hi, step: r.step });
      out = el('output', { htmlFor: id });
      // while dragging, only the readout moves; the value is committed on `change` (release), like the selects
      input.addEventListener('input', () => { out.textContent = r.fmt(Number(input.value)); });
      input.addEventListener('change', () => this.set({ [r.key]: Number(input.value) }));
    }
    const label = el('label', { htmlFor: id, className: 'gfx-label', textContent: r.label });
    const help = el('p', { className: 'hint gfx-help', textContent: r.help });
    const control = el('div', { className: 'gfx-control' }, input, ...(out ? [out] : []));
    const row = el('div', { className: 'gfx-row' }, el('div', { className: 'gfx-text' }, label, help), control);
    this.controls.set(r.key, { r, input, out });
    return row;
  }

  isLocked() { return this.locked || !!this.busy(); }

  // main.js calls this when a game starts (true, from the Play click) and when it ends (false, then refresh)
  setBusy(on) {
    this.locked = !!on;
    this.show();
  }

  // the controls show `values`; every value is schema-valid after readSettings, but a value with no matching option is still shown
  // (as its own option) rather than silently dropped.
  show() {
    for (const { r, input, out } of this.controls.values()) {
      const v = this.values[r.key];
      if (r.opts && ![...input.options].some(o => Number(o.value) === v)) input.append(el('option', { value: v, textContent: String(v) }));
      input.value = String(v);
      if (out) out.textContent = r.fmt(v);
    }
    const locked = this.isLocked();
    // every control in the pane, including the page's Blur sides checkbox and all Reset buttons, is read-only while the game runs
    for (const c of this.root.querySelectorAll('button, input, select')) c.disabled = locked;
    this.root.classList.toggle('is-readonly', locked);
    if (locked) this.note(RUNNING_NOTE, false, 'info');
  }

  note(text, bad = false, kind = '') {
    this.msg.textContent = text;
    this.msg.classList.toggle('bad', !!bad);
    this.msg.classList.toggle('info', !bad && kind === 'info');
    this.msg.hidden = !text;
  }
  fail(e) {
    this.note(e && e.name === 'NoModificationAllowedError'
      ? 'The game is open in another tab or window: close it, then change the settings.' : `The settings could not be saved: ${e && e.message || e}`, true);
    return this.refresh().catch(() => {});
  }

  // what hp2.ini says now, over the defaults; a missing file is all defaults, a damaged value falls back to its row default
  async read() {
    const dir = await saveRoot();
    const got = await readFile(dir, ['hp2.ini']);
    if (!got) return { exists: false, text: '', stamp: null, values: { ...DEFAULTS }, invalid: [] };
    const text = new TextDecoder().decode(got.bytes);
    const { values, invalid } = readSettings(text, ROWS);
    return { exists: true, text, stamp: got.mtime, values, invalid };
  }

  // re-read the file and put the panel in sync with it (constructor, the game-end path, the watcher and external callers).
  // It does not touch the message line: callers own the note (the game-end path clears the read-only banner, a failed save keeps its error).
  async refresh() {
    const data = await this.read();
    this.lastStamp = data.stamp;
    this.values = data.values;
    this.show();
    return data;
  }

  // the game's exit/fatal path in main.js: the file may have been rewritten by the game's own menus
  async onGameEnded() {
    this.setBusy(false);
    await this.refresh();
    this.note('');                 // the read-only banner has served its purpose
  }

  // resolve once every change handed to set() has been merged into the file and atomically committed. Play awaits this so the game's
  // first read of hp2.ini can never race a panel write.
  flush() { return this.loop; }

  editing() {
    const ae = document.activeElement;
    return !!ae && [...this.controls.values()].some(({ input }) => input === ae);
  }

  // adopt a file changed by someone else (the game, another tab, a restore): stamp-based, and never while a local write is pending or
  // the user is dragging/choosing a control
  async poll(force = false) {
    if (this.pumping || this.pending.size || (document.visibilityState === 'hidden' && !force) || this.editing()) return;
    const data = await this.read();
    if (data.stamp === this.lastStamp) return;
    await this.refresh();
  }

  // accept a change from a control (or the reset buttons). The UI moves at once; the write pump coalesces a burst of quick edits into
  // as few read-merge-commit rounds as possible, each starting from the file's freshest text so an external change is never overwritten.
  set(changes) {
    if (this.isLocked()) {                 // read-only during the game, even for a synthetic event
      this.show();
      return this.flush();
    }
    for (const [k, v] of Object.entries(changes)) this.pending.set(k, v);
    Object.assign(this.values, changes);
    this.show();
    this.note(SAVING_NOTE);
    this.kick();
    return this.flush();
  }

  kick() {
    if (this.pumping) return;
    this.pumping = true;
    this.loop = (async () => {
      try {
        // run after the current task: a burst of synchronous control events (automation or fast clicks) lands in one pending map
        await Promise.resolve();
        for (;;) {
          const changes = Object.fromEntries(this.pending);
          this.pending.clear();
          if (!Object.keys(changes).length) { this.note(SAVED_NOTE); return; }
          await this.commitRound(changes);
        }
      } catch (e) {
        this.fail(e);
      } finally {
        this.pumping = false;
        // a change could arrive in the gap between the last round and the flag reset
        if (this.pending.size) this.kick();
      }
    })();
  }

  // one serialized read -> merge -> atomic write round. The merge keeps every line the panel does not own; the aspect seed is added only
  // when the file has no aspect key, so a game-written 4:3 choice is preserved.
  async commitRound(changes) {
    const dir = await saveRoot();
    const before = await readFile(dir, ['hp2.ini']);
    const text = before ? new TextDecoder().decode(before.bytes) : '';
    const merged = mergeIni(text, seedAspectChanges(text, changes, DEFAULTS.aspect));
    await writeFile(dir, ['hp2.ini'], merged);
    const after = await readFile(dir, ['hp2.ini']);
    if (after) this.lastStamp = after.mtime;
  }

  destroy() { clearInterval(this.watch); }
}

// exported for tests and tooling that wants the raw parse/merge pieces without a DOM
export { parseIni, mergeIni, readSettings };
