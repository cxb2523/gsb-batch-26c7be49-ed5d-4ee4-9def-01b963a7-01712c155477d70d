// What this browser keeps for the game, in its private file storage (OPFS, navigator.storage.getDirectory()):
//   save/    the game's own writable folder: hp2.ini (the settings) and saves/<profile>/. Never on the server.
//   game/    the game folder, as far as it was preloaded, and game/.files.json: which of its files are complete, with the size and
//            time the server gave them (a file that changed on the server is fetched again)
// Used by the page (the Saves and Game data panels) and by the I/O worker (the game's file system).

export const SAVE_DIR = 'save', GAME_DIR = 'game', GAME_INDEX = '.files.json';

// A browser's private storage will not hold one file of 2000 MiB or more (Chrome and Brave: writes past it fail or are cut off), and
// ZZDATA.BIN is 2.9 GB. So a game file bigger than PART is kept in pieces of PART bytes, "ZZDATA.BIN.part0", ".part1", ...
// (PART is a multiple of the I/O worker's 1 MiB blocks: a block never crosses two pieces).
export const PART = 1 << 30;
export const partName = (name, k) => `${name}.part${k}`;

let rootP = null;
export const root = () => (rootP ||= navigator.storage.getDirectory());

// a handle's child, case-insensitively when the exact name is missing (the game's names were made on a disc, case-blind)
async function child(dir, name, kind) {
  try { return kind === 'dir' ? await dir.getDirectoryHandle(name) : await dir.getFileHandle(name); }
  catch (e) { if (e.name !== 'NotFoundError' && e.name !== 'TypeMismatchError') throw e; }
  const low = name.toLowerCase();
  for await (const [n, h] of dir.entries()) if (n.toLowerCase() === low && h.kind === (kind === 'dir' ? 'directory' : 'file')) return h;
  return null;
}

// the directory at parts (from base), made on the way when create
export async function dirAt(base, parts, create = false) {
  let d = base;
  for (const part of parts) {
    const next = await child(d, part, 'dir');
    if (next) { d = next; continue; }
    if (!create) return null;
    d = await d.getDirectoryHandle(part, { create: true });
  }
  return d;
}

// {kind: 'dir'|'file', handle, parent, name} for a path under base, or null
export async function lookup(base, parts) {
  if (!parts.length) return { kind: 'dir', handle: base, parent: null, name: '' };
  const parent = await dirAt(base, parts.slice(0, -1));
  if (!parent) return null;
  const name = parts[parts.length - 1];
  const f = await child(parent, name, 'file');
  if (f) return { kind: 'file', handle: f, parent, name: f.name };
  const d = await child(parent, name, 'dir');
  if (d) return { kind: 'dir', handle: d, parent, name: d.name };
  return null;
}

// Write a whole file so that readers never observe a half-written one: the bytes go to a unique temp file in the same directory and
// are committed with an atomic rename (FileSystemFileHandle.move, OPFS/Chromium). A direct createWritable() truncates the target when it
// starts and readers can then see an empty or partial file (and get lock errors); the rename switches the name from the old complete
// file to the new complete one in one step. Where move() is missing (older browsers) or the rename is refused, fall back to a direct
// writable: the caller's own serialization still orders those writes.
let writeSeq = 0;
export async function writeFile(base, parts, data) {
  const dir = await dirAt(base, parts.slice(0, -1), true);
  const name = parts[parts.length - 1];
  const tmpName = `.${name}.tmp-${Date.now().toString(36)}-${(writeSeq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = await dir.getFileHandle(tmpName, { create: true });
  try {
    const w = await tmp.createWritable();
    await w.write(data);
    await w.close();
    let committed = false;
    if (typeof tmp.move === 'function') {
      for (let attempt = 0; attempt < 2 && !committed; attempt++) {
        try { await tmp.move(dir, name); committed = true; }
        catch (e) {
          if (attempt === 0) await new Promise(r => setTimeout(r, 25));     // a transient lock from a reader: try once more
          else console.warn(`[store] atomic rename of ${name} failed (${e && e.name || e}): writing in place`);
        }
      }
    }
    if (!committed) {
      const target = (await child(dir, name, 'file')) || await dir.getFileHandle(name, { create: true });
      const w2 = await target.createWritable();
      await w2.write(data);
      await w2.close();
    }
  } finally {
    await dir.removeEntry(tmpName).catch(() => {});     // after a rename the temp name is already gone: NotFound is expected
  }
}

// OPFS can briefly refuse a name lookup or a getFile() while an atomic rename replaces the file (NotFound/NotReadable). A reader that
// meets one retries with a short backoff: the commit itself is atomic, so every successful read is a complete document. Returns
// { bytes: Uint8Array, mtime } or null when the path is absent; throws only after the retries are spent.
const READ_TRANSIENT = new Set(['NotFoundError', 'NotReadableError', 'InvalidStateError', 'AbortError']);
export async function readFile(base, parts) {
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const h = await lookup(base, parts);
      if (!h || h.kind !== 'file') return null;
      const f = await h.handle.getFile();
      return { bytes: new Uint8Array(await f.arrayBuffer()), mtime: f.lastModified };
    } catch (e) {
      last = e;
      if (!READ_TRANSIENT.has(e.name) || attempt === 5) throw e;
      await new Promise(r => setTimeout(r, 10 * (attempt + 1)));
    }
  }
  throw last;
}

// every file under dir: [path, File]
export async function walkFiles(dir, prefix = '') {
  const out = [];
  for await (const [name, h] of dir.entries()) {
    const p = prefix ? `${prefix}/${name}` : name;
    if (h.kind === 'directory') out.push(...await walkFiles(h, p));
    else out.push([p, await h.getFile()]);
  }
  return out;
}

export async function saveRoot() { return (await root()).getDirectoryHandle(SAVE_DIR, { create: true }); }

// A browser with no settings file yet starts at the widest picture its window allows (hp2.ini: aspect=2, 16:9). The game's own default is 4:3,
// which leaves every wide window with bars. The game never draws wider than the window (pc_aspect: the setting, no wider than the canvas), so
// a 4:3 window still shows 4:3. Only when there is no hp2.ini: once the game has written one, the player's own choice (Options > Graphics >
// Resolution > Aspect Ratio) stays. Returns whether it wrote it.
export async function seedSettings() {
  const dir = await saveRoot();
  if (await lookup(dir, ['hp2.ini'])) return false;
  await writeFile(dir, ['hp2.ini'], 'aspect=2\n');
  return true;
}
export async function gameRoot() { return (await root()).getDirectoryHandle(GAME_DIR, { create: true }); }

// the preloaded files: {version, files: {path: [size, time]}}
export async function readGameIndex() {
  try {
    const fh = await (await gameRoot()).getFileHandle(GAME_INDEX);
    return JSON.parse(await (await fh.getFile()).text());
  } catch { return { files: {} }; }
}
export async function writeGameIndex(index) {
  const fh = await (await gameRoot()).getFileHandle(GAME_INDEX, { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify(index));
  await w.close();
}
