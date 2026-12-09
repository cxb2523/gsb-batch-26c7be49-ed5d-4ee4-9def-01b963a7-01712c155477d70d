import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrowserStorageAdapter, EventBus, FsError, MemoryStorageAdapter, PersistenceError,
  Settings, VirtualFileSystem, basename, createSeedSnapshot, dirname, extname,
  isWithin, joinPath, normalizePath, validateSnapshot,
} from '../dist/packages/core/index.js';

async function disk(options = {}) {
  const fs = new VirtualFileSystem({ seed: false, adapter: new MemoryStorageAdapter(), ...options });
  await fs.ready();
  return fs;
}
function isCode(code) { return error => error instanceof FsError && error.code === code; }
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
class LocalStore {
  values = new Map();
  failure = null;
  getItem(key) { if (this.failure) throw this.failure; return this.values.get(key) ?? null; }
  setItem(key, value) { if (this.failure) throw this.failure; this.values.set(key, String(value)); }
  removeItem(key) { if (this.failure) throw this.failure; this.values.delete(key); }
}

test('path normalization preserves names, resolves relative paths and enforces drive boundaries', () => {
  assert.equal(normalizePath('c:\\Documents\\File.txt'), 'C:/Documents/File.txt');
  assert.equal(normalizePath('../B.txt', 'C:/One/Two'), 'C:/One/B.txt');
  assert.equal(normalizePath('C:'), 'C:/');
  assert.equal(normalizePath('/Windows//./System32/'), 'C:/Windows/System32');
  assert.equal(joinPath('C:/Folder', 'Child', '../Next.txt'), 'C:/Folder/Next.txt');
  assert.equal(dirname('C:/Read Me.txt'), 'C:/');
  assert.equal(dirname('C:/'), 'C:/');
  assert.equal(basename('C:/'), 'C:');
  assert.equal(extname('C:/Picture.PNG'), '.png');
  assert.equal(extname('C:/.hidden'), '');
  assert.equal(isWithin('C:/AB/file.txt', 'C:/A'), false);
  assert.equal(isWithin('c:/A/B', 'C:/a'), true);
  assert.equal(isWithin('C:/', 'C:/', { includeSelf: false }), false);
  for (const path of ['C:/../../escape', 'D:/File.txt', 'C:relative.txt', 'C:/Bad?.txt', 'C:/trailing.', 'C:/trailing ', 'C:/nul\0file']) {
    assert.throws(() => normalizePath(path), isCode('EINVAL'));
  }
});

test('initialization cannot silently replace writes made before the persisted disk is loaded', async () => {
  const gate = deferred();
  const adapter = new MemoryStorageAdapter();
  adapter.load = () => gate.promise;
  const fs = new VirtualFileSystem({ adapter, seed: false });
  assert.throws(() => fs.write('C:/early.txt', 'early'), isCode('ENOTREADY'));
  gate.resolve(null);
  await fs.ready();
  fs.write('C:/late.txt', 'late');
  await fs.flush();
  assert.equal(adapter.data.entries.find(entry => entry.name === 'late.txt').content, 'late');
});

test('case-insensitive lookup retains canonical names and stable file identity', async () => {
  const fs = await disk();
  fs.mkdir('C:/Documents');
  const first = fs.write('c:/DOCUMENTS/Notes.txt', 'hello', 'text/plain');
  assert.equal(first.path, 'C:/Documents/Notes.txt');
  const second = fs.write('C:/documents/NOTES.TXT', 'héllo', 'text/plain');
  assert.equal(second.id, first.id);
  assert.equal(second.path, first.path);
  assert.equal(second.ctime, first.ctime);
  assert.equal(second.size, 6);
  assert.equal(fs.read('C:/DOCUMENTS/notes.txt'), 'héllo');
  assert.equal(fs.list('c:/documents').length, 1);
  assert.throws(() => { second.content = 'mutated'; }, TypeError);
  assert.equal(fs.stat('C:/missing'), null);
  assert.throws(() => fs.read('C:/Documents'), isCode('EISDIR'));
  assert.throws(() => fs.list(first.path), isCode('ENOTDIR'));
});

test('recursive directory creation is atomic and list order is natural', async () => {
  const fs = await disk();
  fs.mkdir('C:/Alpha/Child/Leaf', { recursive: true });
  fs.write('C:/Alpha/File10.txt', '10');
  fs.write('C:/Alpha/File2.txt', '2');
  assert.deepEqual(fs.list('C:/Alpha').map(entry => entry.name), ['Child', 'File2.txt', 'File10.txt']);
  assert.throws(() => fs.mkdir('C:/Alpha'), isCode('EEXIST'));
  assert.equal(fs.mkdir('c:/alpha', { recursive: true }).path, 'C:/Alpha');
  const before = fs.snapshot();
  assert.throws(() => fs.mkdir('C:/Missing/Child'), isCode('ENOENT'));
  assert.throws(() => fs.mkdir('C:/Alpha/File2.txt/Sub', { recursive: true }), isCode('ENOTDIR'));
  assert.deepEqual(fs.snapshot(), before);
});

test('subtree moves and case-only renames retain identities and canonical descendant paths', async () => {
  const fs = await disk();
  fs.mkdir('C:/Source/Deep/Leaf', { recursive: true });
  fs.mkdir('C:/Target');
  const file = fs.write('C:/Source/Deep/Leaf/Value.txt', 'value');
  const bytes = fs.usage.bytes;
  fs.move('c:/source', 'c:/target/Moved');
  assert.equal(fs.exists('C:/Source'), false);
  assert.equal(fs.stat('C:/Target/Moved/Deep/Leaf/Value.txt').id, file.id);
  fs.move('C:/Target/Moved', 'C:/Target/MOVED');
  const movedFile = fs.stat('c:/target/moved/deep/leaf/value.txt');
  assert.equal(movedFile.path, 'C:/Target/MOVED/Deep/Leaf/Value.txt');
  assert.equal(movedFile.id, file.id);
  assert.equal(fs.usage.bytes, bytes);
  assert.equal(fs.list('C:/Target/Moved/Deep/Leaf')[0].id, file.id);
  assert.doesNotThrow(() => validateSnapshot(fs.snapshot()));
});

test('copy creates independent identities and aborts atomically on quota failure', async () => {
  const fs = await disk({ limits: { maxBytes: 8, maxFileBytes: 8 } });
  fs.mkdir('C:/Source/Child', { recursive: true });
  const original = fs.write('C:/Source/Child/a.txt', '1234');
  fs.copy('C:/Source', 'C:/Copy');
  const copy = fs.stat('C:/Copy/Child/a.txt');
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.content, original.content);
  assert.equal(fs.usage.bytes, 8);
  const before = fs.snapshot();
  assert.throws(() => fs.copy('C:/Source', 'C:/Rejected'), isCode('ENOSPC'));
  assert.deepEqual(fs.snapshot(), before);
  fs.write(copy.path, 'a');
  assert.equal(fs.read(original.path), '1234');
  assert.equal(fs.usage.bytes, 5);
});

test('root protection, occupied destinations and descendant moves preserve all state', async () => {
  const fs = await disk();
  fs.mkdir('C:/A/Child', { recursive: true });
  fs.mkdir('C:/B');
  fs.write('C:/A/value.txt', 'value');
  const before = fs.snapshot();
  for (const action of [() => fs.remove('C:/'), () => fs.move('C:/', 'C:/Moved'), () => fs.copy('C:/', 'C:/Copied')]) {
    assert.throws(action, isCode('EPERM'));
  }
  assert.throws(() => fs.move('C:/A', 'C:/A/Child/Nested'), isCode('EINVAL'));
  assert.throws(() => fs.copy('C:/A', 'C:/A/Child/Nested'), isCode('EINVAL'));
  assert.throws(() => fs.move('C:/A', 'C:/B'), isCode('EEXIST'));
  assert.throws(() => fs.copy('C:/A/value.txt', 'C:/A/value.txt'), isCode('EEXIST'));
  assert.deepEqual(fs.snapshot(), before);
});

test('Recycle Bin retains a complete nested tree, identities and quota until permanent deletion', async () => {
  const fs = await disk();
  fs.mkdir('C:/A/Deep', { recursive: true });
  const first = fs.write('C:/A/Deep/One.txt', 'one');
  fs.write('C:/A/Two.txt', 'two');
  const usage = fs.usage;
  const deleted = fs.remove('C:/A');
  assert.equal(deleted.originalPath, 'C:/A');
  assert.equal(deleted.itemCount, 4);
  assert.equal(deleted.size, 6);
  assert.equal(fs.exists('C:/A/Deep/One.txt'), false);
  assert.equal(fs.usage.bytes, usage.bytes);
  assert.equal(fs.usage.entries, usage.entries);
  assert.equal(fs.recycled().length, 1);
  fs.restore(deleted.id);
  assert.equal(fs.stat('C:/A/Deep/One.txt').id, first.id);
  assert.equal(fs.recycled().length, 0);
  assert.equal(fs.read('C:/A/Deep/One.txt'), 'one');
  fs.remove('C:/A');
  fs.emptyRecycleBin();
  assert.equal(fs.usage.bytes, 0);
  assert.equal(fs.usage.entries, 1);
  assert.doesNotThrow(() => validateSnapshot(fs.snapshot()));
});

test('restoring a file recreates absent parent folders and rejects collisions without changes', async () => {
  const fs = await disk();
  fs.mkdir('C:/Parent/Child', { recursive: true });
  fs.write('C:/Parent/Child/Original.txt', 'keep');
  const deleted = fs.remove('C:/Parent/Child/Original.txt');
  fs.remove('C:/Parent', { permanent: true });
  fs.mkdir('C:/PARENT');
  const restored = fs.restore(deleted.id);
  assert.equal(restored.path, 'C:/PARENT/Child/Original.txt');
  assert.equal(fs.read(restored.path), 'keep');
  assert.equal(fs.list('C:/PARENT/Child')[0].path, restored.path);
  const again = fs.remove(restored.path);
  fs.write(restored.path, 'new');
  const before = fs.snapshot();
  assert.throws(() => fs.restore(again.id), isCode('EEXIST'));
  assert.deepEqual(fs.snapshot(), before);
  fs.deleteRecycled(again.id);
  assert.equal(fs.usage.bytes, 3);
  assert.doesNotThrow(() => validateSnapshot(fs.snapshot()));
});

test('snapshot imports reject inconsistent, hostile and oversized state before mutating anything', async () => {
  const fs = await disk();
  fs.mkdir('C:/Folder');
  fs.write('C:/Folder/Value.txt', 'hello');
  const before = fs.snapshot();
  const mutations = [
    data => { data.entries.push({ ...data.entries[2] }); },
    data => { data.entries[2].id = data.entries[0].id; },
    data => { data.entries[2].path = 'C:/Folder/../Value.txt'; },
    data => { data.entries[2].path = 'C:/folder/Value.txt'; },
    data => { data.entries[2].size = 1; },
    data => { data.entries.splice(1, 1); },
    data => { data.entries[1].type = 'file'; data.entries[1].mime = 'text/plain'; },
    data => { data.entries[2].mtime = -1; },
    data => { Object.defineProperty(data, '__proto__', { enumerable: true, value: { polluted: true } }); },
    data => { data.recycle.push({ id: 'r', originalPath: 'C:/', deletedAt: 1, entries: [data.entries[0]] }); },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(before);
    mutate(invalid);
    assert.throws(() => fs.importSnapshot(invalid), isCode('EINVALIDSNAPSHOT'));
    assert.deepEqual(fs.snapshot(), before);
  }
  let getterCalled = false;
  const accessor = structuredClone(before);
  Object.defineProperty(accessor, 'entries', { enumerable: true, get() { getterCalled = true; return []; } });
  assert.throws(() => fs.importSnapshot(accessor), isCode('EINVALIDSNAPSHOT'));
  assert.equal(getterCalled, false);
  assert.equal(Object.prototype.polluted, undefined);
  assert.throws(() => fs.importSnapshot('{"__proto__":{"polluted":true}}'), isCode('EINVALIDSNAPSHOT'));
  assert.deepEqual(fs.snapshot(), before);
  const small = await disk({ limits: { maxBytes: 4 } });
  const smallBefore = small.snapshot();
  assert.throws(() => small.importSnapshot(before), isCode('ENOSPC'));
  assert.deepEqual(small.snapshot(), smallBefore);
});

test('a detached snapshot survives import, persistence and reopening in any entry order', async () => {
  const adapter = new MemoryStorageAdapter();
  const fs = await disk({ adapter });
  fs.mkdir('C:/A/B', { recursive: true });
  fs.write('C:/A/B/c.txt', 'preserved');
  const recycled = fs.remove('C:/A/B');
  const exported = fs.snapshot();
  exported.entries.reverse();
  exported.recycle[0].entries.reverse();
  fs.importSnapshot(JSON.stringify(exported));
  exported.entries[0].name = 'external mutation';
  await fs.flush();
  const reopened = await disk({ adapter });
  assert.equal(reopened.recycled().length, 1);
  reopened.restore(recycled.id);
  assert.equal(reopened.read('C:/A/B/c.txt'), 'preserved');
  assert.equal(reopened.list('C:/A')[0].path, 'C:/A/B');
  assert.doesNotThrow(() => validateSnapshot(reopened.snapshot()));
});

test('flush serializes concurrent writes and waits for the newest revision', async () => {
  const firstSave = deferred();
  const saved = [];
  const adapter = new MemoryStorageAdapter();
  adapter.save = async value => {
    saved.push(structuredClone(value));
    if (saved.length === 1) await firstSave.promise;
    adapter.data = structuredClone(value);
  };
  const fs = await disk({ adapter });
  fs.write('C:/value.txt', 'first');
  fs.write('C:/value.txt', 'second');
  const flushing = fs.flush();
  assert.equal(saved.length, 1);
  firstSave.resolve();
  await flushing;
  assert.equal(adapter.data.entries.find(entry => entry.name === 'value.txt').content, 'second');
  assert.equal(adapter.data.revision, fs.revision);
  assert.equal(fs.storageInfo.dirty, false);
  assert.equal(saved.length, 2);
});

test('save failure keeps the disk dirty, reports an error, and can be retried without data loss', async () => {
  const adapter = new MemoryStorageAdapter();
  const originalSave = adapter.save.bind(adapter);
  let fail = true;
  adapter.save = async value => { if (fail) throw new Error('simulated quota failure'); return originalSave(value); };
  const events = [];
  const fs = await disk({ adapter });
  fs.subscribe(event => events.push(event));
  fs.subscribe(() => { throw new Error('failing UI listener'); });
  fs.write('C:/important.txt', 'keep me');
  await assert.rejects(fs.flush(), PersistenceError);
  assert.equal(fs.read('C:/important.txt'), 'keep me');
  assert.equal(fs.storageInfo.dirty, true);
  assert.ok(events.some(event => event.type === 'storageerror'));
  fail = false;
  await fs.flush();
  assert.equal(fs.storageInfo.dirty, false);
  assert.equal(fs.storageInfo.error, null);
  assert.equal(adapter.data.entries.find(entry => entry.name === 'important.txt').content, 'keep me');
});

test('invalid saved data is preserved and requires a validated recovery import before saving', async () => {
  const invalid = { format: 'invalid', important: 'preserve this for recovery' };
  const adapter = new MemoryStorageAdapter(invalid);
  const fs = await disk({ adapter });
  assert.equal(fs.storageInfo.blocked, true);
  fs.write('C:/session.txt', 'still usable');
  await assert.rejects(fs.flush(), PersistenceError);
  assert.deepEqual(adapter.data, invalid);
  fs.importSnapshot(fs.snapshot());
  await fs.flush();
  assert.equal(fs.storageInfo.blocked, false);
  assert.equal(adapter.data.format, 'xp-virtual-disk');
});

test('browser adapter falls back to localStorage and accurately reports unavailable durability', async () => {
  const localStorage = new LocalStore();
  const adapter = new BrowserStorageAdapter({ indexedDB: null, localStorage });
  const fs = await disk({ adapter });
  fs.write('C:/saved.txt', 'durable');
  await fs.flush({ requireDurable: true });
  assert.equal(fs.storageInfo.backend, 'localStorage');
  assert.equal(fs.storageInfo.durable, true);
  assert.equal(fs.storageInfo.fallback, true);
  const reopened = await disk({ adapter: new BrowserStorageAdapter({ indexedDB: null, localStorage }) });
  assert.equal(reopened.read('C:/saved.txt'), 'durable');
  localStorage.failure = new Error('Quota exceeded');
  fs.write('C:/session.txt', 'volatile');
  await fs.flush();
  assert.equal(fs.storageInfo.backend, 'memory');
  assert.equal(fs.storageInfo.durable, false);
  await assert.rejects(fs.flush({ requireDurable: true }), PersistenceError);
  assert.equal(fs.read('C:/session.txt'), 'volatile');
  localStorage.failure = null;
  fs.write('C:/session.txt', 'recovered');
  await fs.flush({ requireDurable: true });
  assert.equal(JSON.parse(localStorage.getItem(adapter.storageKey)).entries.find(entry => entry.name === 'session.txt').content, 'recovered');
});

test('browser adapter does not overwrite an invalid localStorage disk with a seed', async () => {
  const localStorage = new LocalStore();
  localStorage.setItem('xp-recreation.files.v1', '{"preserve":"corrupted disk"}');
  const fs = await disk({ adapter: new BrowserStorageAdapter({ indexedDB: null, localStorage }) });
  assert.equal(fs.storageInfo.blocked, true);
  assert.equal(localStorage.getItem('xp-recreation.files.v1'), '{"preserve":"corrupted disk"}');
  await assert.rejects(fs.flush(), PersistenceError);
});

test('a synchronous IndexedDB opening failure can be retried after fallback', async () => {
  let openCalls = 0;
  const indexedDB = { open() { openCalls++; throw new Error('Temporarily unavailable'); } };
  const localStorage = new LocalStore();
  const adapter = new BrowserStorageAdapter({ indexedDB, localStorage });
  await adapter.load();
  assert.equal(openCalls, 1);
  await adapter.save(createSeedSnapshot({ now: 1 }));
  assert.equal(openCalls, 2);
  assert.equal(adapter.info.backend, 'localStorage');
});

test('seed data is valid, contains real editable files, and shortcuts have an explicit app schema', async () => {
  const seed = createSeedSnapshot({ now: 1234 });
  assert.doesNotThrow(() => validateSnapshot(seed));
  const fs = await disk({ adapter: new MemoryStorageAdapter(seed) });
  assert.equal(fs.exists('c:/windows/SYSTEM32/drivers/etc/hosts'), true);
  assert.match(fs.read(`${fs.documents}/Read Me.txt`), /independent HTML and JavaScript recreation/);
  assert.match(fs.read(`${fs.documents}/Read Me.txt`), /snapshot/);
  assert.equal(fs.stat(`${fs.documents}/My Pictures/Green Hills.svg`).mime, 'image/svg+xml');
  const shortcut = JSON.parse(fs.read(`${fs.desktop}/Notepad.lnk`));
  assert.deepEqual(shortcut, { title: 'Notepad', appId: 'notepad', args: {}, icon: 'notepad' });
});

test('virtual user profiles use safe canonical directories and switch atomically', async () => {
  const fs = await disk();
  const alice = fs.setUser(' Alice ');
  assert.equal(alice.name, 'Alice');
  assert.equal(fs.home, 'C:/Documents and Settings/Alice');
  assert.equal(fs.documents, `${fs.home}/My Documents`);
  assert.equal(fs.exists(`${fs.documents}/My Pictures`), true);
  fs.write(`${fs.documents}/Private.txt`, 'Alice document');
  fs.setUser('Bob');
  assert.equal(fs.exists(`${fs.documents}/Private.txt`), false);
  fs.setUser('ALICE');
  assert.equal(fs.currentUser, 'Alice');
  assert.equal(fs.read(`${fs.documents}/Private.txt`), 'Alice document');
  const before = fs.snapshot();
  for (const bad of ['../Escape', 'C:/Elsewhere', '.', 'Bad?', 'Ending.', '']) {
    assert.throws(() => fs.setUser(bad), isCode('EINVAL'));
  }
  assert.deepEqual(fs.snapshot(), before);
  assert.equal(fs.currentUser, 'Alice');
  fs.write('C:/Documents and Settings/Blocked', 'file');
  const blockedBefore = fs.snapshot();
  assert.throws(() => fs.setUser('Blocked'), isCode('ENOTDIR'));
  assert.deepEqual(fs.snapshot(), blockedBefore);
  assert.equal(fs.currentUser, 'Alice');
  assert.doesNotThrow(() => validateSnapshot(fs.snapshot()));
});

test('settings keep defensive plain JSON values and reject invalid imports atomically', () => {
  const storage = new LocalStore();
  const settings = new Settings({ storage, listen: false });
  const notifications = [];
  settings.subscribe((key, value) => notifications.push([key, value]));
  const value = { theme: 'blue', wallpaper: { mode: 'fill' } };
  settings.set('appearance', value);
  value.wallpaper.mode = 'mutated';
  assert.equal(settings.get('appearance').wallpaper.mode, 'fill');
  const returned = settings.get('appearance');
  returned.theme = 'mutated';
  assert.equal(settings.get('appearance').theme, 'blue');
  assert.equal(notifications.length, 1);
  const before = settings.snapshot();
  for (const bad of [{ value: Infinity }, { value: new Date() }, { value: () => {} }, JSON.parse('{"__proto__":{"polluted":true}}'), { '': 1 }]) {
    assert.throws(() => settings.importSnapshot(bad));
    assert.deepEqual(settings.snapshot(), before);
  }
  assert.throws(() => settings.set('__proto__', {}));
  assert.equal(Object.prototype.polluted, undefined);
  const reopened = new Settings({ storage, listen: false });
  assert.deepEqual(reopened.snapshot(), before);
  assert.equal(settings.delete('appearance'), true);
  assert.equal(settings.get('appearance', 'fallback'), 'fallback');
  assert.equal(notifications.at(-1)[1], undefined);
});

test('settings expose storage failures while preserving in-memory preferences', () => {
  const storage = new LocalStore();
  storage.failure = new Error('Access denied');
  const events = new EventBus();
  const errors = [];
  events.on('storageerror', value => errors.push(value));
  const settings = new Settings({ storage, events, listen: false });
  settings.set('volume', 0.4);
  assert.equal(settings.get('volume'), 0.4);
  assert.equal(settings.storageInfo.durable, false);
  assert.ok(errors.length >= 2);
  storage.failure = null;
  settings.set('volume', 0.5);
  assert.equal(settings.storageInfo.durable, true);
  assert.equal(new Settings({ storage, listen: false }).get('volume'), 0.5);
});

test('event dispatch has deterministic cleanup, abort, once and listener failure semantics', () => {
  const events = new EventBus();
  const received = [];
  const abort = new AbortController();
  events.once('item', value => { received.push(`once:${value}`); events.emit('item', 'nested'); });
  const unsubscribe = events.on('item', value => received.push(value), { signal: abort.signal });
  events.on('item', () => { throw new Error('bad listener'); });
  events.on('error', detail => received.push(detail.errors[0].message));
  events.emit('item', 'first');
  abort.abort();
  unsubscribe();
  events.emit('item', 'last');
  assert.deepEqual(received, ['once:first', 'nested', 'bad listener', 'first', 'bad listener', 'bad listener']);
  events.clear();
  assert.deepEqual(events.emit('item', 'ignored'), []);
});
