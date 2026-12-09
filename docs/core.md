# @xp/core

Dependency-free ES modules for the browser desktop's virtual disk, local preferences, and events. No DOM is required. The disk is a browser implementation; it does not expose the host filesystem, NTFS, Windows services, a registry, native processes, or Windows security boundaries.

## Initialization

```js
import { EventBus, Settings, VirtualFileSystem } from './packages/core/index.js';

const events = new EventBus();
const settings = new Settings({ events });
const fs = new VirtualFileSystem({ events });
await fs.ready();
fs.setUser(settings.get('currentUser', 'User'));

events.on('storageerror', ({ error }) => showStorageWarning(error.message));
fs.subscribe(event => refreshForFilesystemEvent(event));
```

Register early storage-error listeners **before** construction if startup errors must be displayed. Always also inspect `fs.storageInfo` after `ready()`: startup completion and error events may occur before later UI subscriptions are installed. File mutations made before `ready()` throw `ENOTREADY`, which prevents a persisted disk from replacing changes made during loading.

All VFS changes after initialization are synchronous. They stage collision, quota, and tree checks before committing. Persistence coalesces synchronous writes and saves revisions sequentially. `await fs.flush()` waits for the newest pending revision; an injected adapter's save rejection preserves the dirty state and is retryable. `await fs.flush({requireDurable:true})` additionally rejects if only memory storage is available.

## File operations

`stat(path)` returns a frozen entry or `null` if missing. `exists(path)` returns a boolean. `read(path)` requires a file and returns its string content. `list(path)` requires a directory and returns its immediate children, with directories first and names in natural order. Returned entries are immutable.

`write(path, content, mime = 'text/plain')` creates or replaces a file, preserving the existing canonical name and ID. A string may contain plain text, SVG, HTML, JSON, or a data URL. `size` is the UTF-8 byte count of the **stored string**, including a data URL's encoding overhead, rather than the decoded binary size.

`mkdir(path, {recursive:false})` creates a directory. Pass `recursive:true` to create parent directories or allow an existing directory. Root is always present.

`move(source, destination)` and `copy(source, destination)` take the **exact destination path**, rather than a containing directory. Existing destinations are rejected. Case-only moves rename a subtree correctly. Moves retain entry IDs; copies create independent IDs. A drive root cannot be moved, copied, or deleted. A directory cannot be copied or moved into its descendants. `rename(path, newName)` is also provided.

`remove(path)` moves the complete file/directory subtree into the Recycle Bin and returns its bin descriptor. `remove(path,{permanent:true})` permanently removes the subtree. `recycled()` returns descriptors with a bin `id`, `entryId`, `originalPath`, `originalParent`, `name`, `type`, `size`, `deletedAt`, and `itemCount`. `size` is the subtree's total stored content size. Use the bin **id** for `restore(id)` or `deleteRecycled(id)`. `emptyRecycleBin()` permanently removes all bin contents.

`restore(id)` preserves original entry IDs and nested files, recreates missing original parents, and uses any existing parent's canonical casing. It rejects an occupied original destination or a file that blocks a required parent directory. Restore is atomic, including any recreated parent directories.

`search(query,{path:'C:/',type,content:false,maxResults:1000})` searches names case-insensitively below a path. Enable `content` to include file text. Recycled entries are excluded.

`setUser(name)` validates one profile name, creates that profile's directories atomically, then updates `currentUser`, `home`, `documents`, and `desktop`. It returns `{name,home,documents,desktop}`. Profiles are ordinary virtual folders; they provide **no access-control isolation**. Keep the current selection in Settings using the `currentUser` key. The file snapshot includes every profile's files, while the selected user is a separate preference. A new profile gets the directories My Documents/My Pictures/My Music/My Videos, Desktop, Favorites, Recent, Application Data, Local Settings/Temp, and Start Menu/Programs/Startup.

`snapshot()` returns detached exportable JSON; `importSnapshot(data)` accepts that object or its JSON string. Import validates format/version, exact schemas, full parent trees, canonical paths, case-insensitive collisions, globally unique IDs, recycled subtrees, timestamps, file sizes, quotas, plain JSON, and unsafe keys/accessors **before** replacing state. Importing a valid snapshot also resumes persistence paused after a corrupted saved disk is detected. Import is a complete replacement, so the shell should request user confirmation before calling it.

`usage` contains bytes/entry/recycle counts and configured limits. Default limits are 64 MiB of stored strings, 32 MiB per file, 50,000 live-plus-recycled entries, and 10,000 recycle records. Limits are configurable in the constructor. Recycled contents still count against quotas until permanently removed. Directory-child indexes make listings proportional to child count; ordinary mutations apply a staged patch rather than cloning the complete disk. Snapshot serialization still visits the full disk.

## Persistence and recovery

`BrowserStorageAdapter` prefers IndexedDB and falls back to localStorage, then explicitly reported memory storage. It reads existing fallback data to migrate browser sessions correctly; the newest valid available snapshot wins. Storage backend selection and errors emit filesystem notifications. `fs.storageInfo` includes `backend`, `durable`, `fallback`, `status`, `errors`, `dirty`, revision numbers, `blocked`, and the latest error.

Memory fallback is usable but **not durable across reloads**. A successful default `flush()` means the selected adapter accepted the latest revision. It does not imply durable storage when `storageInfo.durable === false`. Export important files or a disk snapshot. Browser quotas, private mode, denied storage, cleared site data, or eviction can affect persistence. No network synchronization is involved.

Invalid persisted snapshots are preserved rather than overwritten by seed data. The browser disk remains available in memory with `storageInfo.blocked === true`; `flush()` rejects until a validated import explicitly recovers the disk. UI can offer a backup import or an explicitly confirmed reset by importing a fresh `createSeedSnapshot()`.

This implementation does not coordinate edits by multiple concurrently open tabs. A profile should have one active writer; independent tabs may overwrite one another's complete saved snapshot. Preferences observe native `storage` events when available. VFS backups are the recovery format.

Custom adapters implement asynchronous `load()` and `save(snapshot)`; optional members are `info`, `subscribe(handler)`, and `close()`. The provided `MemoryStorageAdapter` is injectable for tests and deliberately reports `durable:false`. The browser adapter accepts injectable `indexedDB` and `localStorage` capabilities for controlled environments.

## Notifications

`fs.subscribe(fn)` returns an unsubscribe function. Events have `type` values including `ready`, `write`, `mkdir`, `move`, `copy`, `remove`, `restore`, `recycle-delete`, `recycle-empty`, `import`, `user`, `persisted`, `storage`, and `storageerror`. File events carry relevant paths/entries and a revision. Shared `events` also emits `filesystem` and `storageerror`. Observer exceptions are reported on `events`' `error` channel and cannot roll back or interrupt committed changes.

`EventBus` provides `on`, `once`, `off`, `emit`, and `clear`; `on` accepts `{once,signal}`. Listeners are deterministic, removable, and safe when they throw. This bus is synchronous and is not a task scheduler.

## Settings

`new Settings({storage,key,events,maxBytes,listen})` stores plain JSON in localStorage with an explicit memory fallback. `get(key,fallback)`, `set(key,value)`, `has`, `delete`, `snapshot`, `importSnapshot`, `reset`, `subscribe`, and `close` are available. Subscribers receive `(key,value)`. Nested values are detached on read/write; unsafe keys, cyclic values, functions, accessors, sparse arrays, nonfinite numbers, and oversized data are rejected. `set(key,undefined)` deletes that preference. Settings are application preferences and do not modify the host system.

## Seed disk and integration

The seed includes a realistic folder tree beneath `C:/WINDOWS`, `C:/Program Files`, and `C:/Documents and Settings/User`. My Documents contains editable text and HTML, plus `My Pictures/Green Hills.svg`; all assets are original self-contained strings. Desktop shortcuts use MIME `application/x-xp-shortcut` and this JSON schema:

```json
{"title":"Notepad","appId":"notepad","args":{},"icon":"notepad"}
```

The shell should recognize `.lnk`, parse and validate the object, then call `os.launch(shortcut.appId, shortcut.args)`. Seed app IDs are `explorer`, `ie`, `notepad`, `paint`, and `calculator`. The `.url` format is a small standard InternetShortcut text document. No native executable placeholders are seeded.

Exported path helpers are `normalizePath`, `joinPath`, `dirname`, `basename`, `extname`, `isWithin`, and `normalizeUserName`. Path comparison is case-insensitive with canonical names retained; slash and backslash inputs are accepted. Only absolute drive C: is supported. Relative paths resolve against C:/ by default, or an explicit base. This is a practical browser path model, not an implementation of every historical Win32 path, device-name, short-name, stream, permission, or filesystem rule.

## Validation

Run `node --test core.test.mjs`. The tests exercise state invariants, nested moves/copies/recycle restoration, path and identifier consistency, quotas, hostile imports, defensive JSON, profile switching, save races, retry, corrupt-storage preservation, fallback behavior, and persisted reopening. Browser IndexedDB itself still requires verification in the integrated browser application; Node tests cover its adapter contract and localStorage/memory fallbacks.
