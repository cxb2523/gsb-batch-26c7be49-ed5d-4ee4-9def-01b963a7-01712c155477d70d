# Architecture

## Execution model

XP Desktop is a static ES module application. `dist/` contains the authored runtime source and deployable assets; there is no application framework, transpiler, bundle loader, native bridge, or server-side application process. The Node scripts provide local serving and validation only.

Application controls, windows, dialogs, and menus live in a shared browser document. App models and pure engines are separated into modules, but applications are not isolated OS processes. They share one JavaScript realm, browser heap, event loop, and security origin. Task Manager reports desktop windows and available browser measurements; it does not inspect host processes or invent per-app memory usage.

## Package boundaries

| Package | Owns | Main dependencies |
| --- | --- | --- |
| `core` | Case-insensitive virtual paths; filesystem state and transactions; snapshot validation; storage adapters; Settings; EventBus. | Browser storage APIs or injected adapters. |
| `sdk` | Safe-by-default DOM construction; themed UI primitives; menu management; shared action error reporting. | DOM. |
| `shell` | Runtime `os`; app registry and aliases; desktop/taskbar; WindowManager; file dialogs; Explorer; profile selection; page-lifetime services. | Core, SDK, renderer, app definition arrays. |
| `renderer` | Wallpaper presentation; device initialization; texture upload; geometry; resize/DPR handling; fallback/disposal. | WebGPU, WebGL2, or Canvas 2D. |
| `apps-editors` | Text/rich-text editing, calculator engine, character selection, contacts. | SDK and injected OS services. |
| `apps-games` | Cards, Minesweeper, game engines, game UI adapters and records. | SDK, settings; engines are DOM-free. |
| `apps-graphics` | Raster state, tools, transformations, history, image IO and viewer. | SDK, Canvas 2D, browser image decoders. |
| `apps-internet` | Browser navigation, mail, media queues/PCM, recording, virtual command interpreter. | SDK, virtual storage, iframe/media/Web Audio APIs. |
| `apps-pinball` | Fixed-step game mechanics, original table drawing, input/audio adapter. | SDK, Canvas 2D, optional Web Audio. |
| `apps-accessibility` | On-screen keyboard input, accessibility settings, magnifier, screen-saver engines/renderers and services. | SDK, DOM/Canvas, in-page raster source inspection. |
| `apps-system` | Settings dialogs, virtual management tools, backup, schedules, browser capabilities and Help. | Core, SDK, injected shell services. |

Engines that have no UI dependency can be imported independently. UI adapters depend on the shared SDK and the documented `os` and window-controller contracts; they are reusable browser components, not independently sandboxed plugins. A package's `package.json` is part of an npm workspace. It does not imply that the package is published or that every internal file is a supported external API.

## Startup

`dist/index.html` creates `#desktop`, `#wallpaper`, `#desktop-icons`, `#windows`, `#taskbar`, `#menus`, `#notifications`, and `#session-screen`. It loads shell styles and `/packages/shell/main.js` as an ES module.

The shell performs the following sequence:

1. Construct a shared event bus, Settings, and VirtualFileSystem.
2. Create the WindowManager and dialog service, expose `globalThis.xpOS`, and register exported app definitions.
3. Await `os.fs.ready()`. Inspect storage availability, select or recover the local profile, and establish required profile directories.
4. Apply appearance settings, render desktop/taskbar, and subscribe to filesystem, settings, and window changes.
5. Initialize wallpaper presentation. The renderer selects WebGPU, WebGL2, or Canvas 2D; the shell retains CSS as an outer fallback.
6. Install keyboard and pointer routing, import/drop handling, error notifications, accessibility support, and page-lifetime runtime services.
7. Optionally show the initial Explorer window and welcome notification. Set the ready dataset flag and emit `ready`.

A host that imports `os` before startup completes must wait for readiness before filesystem mutations or app launches:

```js
import { os } from './dist/packages/shell/main.js';

if (document.documentElement.dataset.ready !== 'true') {
  await new Promise(resolve => {
    const unsubscribe = os.events.on('ready', () => {
      unsubscribe();
      resolve();
    });
  });
}

os.launch('explorer', { path: os.fs.documents });
```

The import path above is relative to a host module outside `dist`; adjust it to the actual hosting layout. Loading the shell entry is a side effect: it starts the desktop and expects the entry document's surfaces to exist.

## Application contract

Every app definition has a stable ID and a mount function:

```js
{
  id: 'example',
  title: 'Example',
  icon: 'document',
  width: 480,
  height: 320,
  minWidth: 260,
  minHeight: 180,
  singleton: false,
  create({ os, win, root, args }) {
    // Mount semantic DOM in root.
    // Return a cleanup function, or register cleanup through win.addCleanup.
  }
}
```

The shell accepts a cleanup function or a promise resolving to one. Prefer synchronous mounting with explicit cancellation for later asynchronous work. An asynchronous load must check whether its window is still alive before changing DOM, allocating replacement resources, or reporting completion.

The window controller exposes `id`, `appId`, `el`, `content`, `args`, `title`, `setTitle`, `setDirty`, `close`, `minimize`, `maximize`, `focus`, `addCleanup`, and `onResize`. Set `win.beforeClose` to a function returning `false`, or a promise resolving to `false`, to cancel closing. Clear dirty state only after the app's intended save guarantees have succeeded.

Do not register the same cleanup twice. Dispose observers, subscriptions, timers, animation frames, object URLs, microphone tracks, and audio/GPU resources when the window closes. Preserve state across rerendering and restore meaningful keyboard focus.

### Adding a package

Create `dist/packages/apps-example/index.js` and, if needed, a package manifest and local CSS. This complete minimal app edits and saves a text document:

```js
import { h, button, statusBar } from '../sdk/index.js';

export const apps = [{
  id: 'example',
  title: 'Example Editor',
  icon: 'document',
  width: 480,
  height: 320,
  minWidth: 260,
  minHeight: 180,
  create({ os, win, root, args = {} }) {
    let path = args.path || null;
    let alive = true;
    let saved = path ? os.fs.read(path) : '';
    const editor = h('textarea', {
      class: 'xp-textarea',
      value: saved,
      'aria-label': 'Document text',
      style: { flex: '1', minHeight: '0', resize: 'none' },
      onInput: () => win.setDirty(editor.value !== saved),
    });
    const status = h('span', {}, path || 'Unsaved document');

    async function save() {
      const target = path || await os.dialog.saveFile({
        title: 'Save Example Document',
        suggestedName: 'Example.txt',
        extension: 'txt',
      });
      if (!target || !alive) return;
      const content = editor.value;
      os.fs.write(target, content, 'text/plain');
      await os.fs.flush();
      if (!alive) return;
      path = target;
      saved = content;
      win.setDirty(editor.value !== saved);
      win.setTitle(`${target.split('/').pop()} - Example Editor`);
      status.textContent = target;
    }

    win.beforeClose = async () => editor.value === saved ||
      await os.dialog.confirm('Discard the unsaved document?', 'Example Editor');
    root.append(h('div', { class: 'xp-toolbar' }, button('Save', save)),
      editor, statusBar(status));
    queueMicrotask(() => { if (alive) editor.focus(); });
    return () => { alive = false; };
  },
}];
```

Import this array in `shell/main.js` and include it in the registration loop:

```js
import { apps as exampleApps } from '../apps-example/index.js';

for (const app of exampleApps) os.apps.set(app.id, app);
```

Also add an entry to the appropriate Start-menu group if the app should appear there. Registration and Start-menu placement are separate operations. Update `openPath` only when introducing a genuine file association. App IDs must be unique; `Map.set` replaces an existing definition with the same ID.

## Storage model

`VirtualFileSystem` owns immutable file-entry records and an in-memory directory index. Public entries contain `id`, `path`, `name`, `type`, `content`, `mime`, `size`, `ctime`, and `mtime`. Paths are normalized to drive `C:/`, are case-insensitive for identity, and reject invalid Windows-style components and traversal above the drive root. Content is a string: text is stored directly, and imported binary media generally uses a data URL.

The common operations are synchronous after readiness: `list`, `stat`, `exists`, `read`, `write`, `mkdir`, `move`, `copy`, `remove`, `recycled`, `restore`, `emptyRecycleBin`, `search`, `snapshot`, and `importSnapshot`. Mutation queues persistence; `flush()` provides the explicit asynchronous boundary when a workflow needs to know that saving completed. `subscribe()` returns an unsubscribe function. See `docs/core.md` for the full storage contract and error semantics.

Core validates complete snapshots before replacement. Backup files wrap filesystem and settings snapshots with `format: 'xp-desktop-backup'` and `version: 1`. A restore replaces the whole virtual desktop data set. It must validate both structure and critical application settings/profile assumptions before committing, and must respect open editors' close decisions.

Settings uses JSON values, validates forbidden keys and aggregate size, and stores a separate origin-local settings object. Keep large documents, images and recordings in the VFS. Wallpaper preferences may store `vfs:` references which the shell resolves at presentation time. User profiles partition folder locations; they do not enforce access-control lists, credentials, or process isolation.

## Rendering and performance

`createDesktopRenderer(host, options)` returns an object with `setWallpaper`, `setColor`, `resize`, `dispose`, `backend`, and `stats`. The renderer uploads the wallpaper as a texture, responds to resize/DPR changes, and falls back when a backend cannot initialize or is lost. Wallpaper mappings include stretch, center, tile, and cover.

WebGPU is a real wallpaper rendering path, not an alternate implementation of the browser's entire UI compositor. DOM text, controls, and windows remain browser-rendered. Paint and image transforms use Canvas 2D. Card games and Minesweeper use DOM/CSS. Pinball uses a fixed-step simulation and a Canvas 2D drawing adapter. The shell reports the actual wallpaper backend through `os.rendererInfo`.

Keep engine state separate from drawing, avoid frame loops for static content, and stop animation/audio work when an app is hidden or closed. Browser memory is shared: snapshot histories and image dimensions are bounded to keep a large document from exhausting the desktop's heap. There is no dedicated UI/render worker architecture in this implementation.

## Events and integration surfaces

Common events include `ready`, `app-launched`, `windows-changed`, `clipboard-changed`, `renderer-changed`, `volume-changed`, `user-changed`, and storage errors. Consumers should use subscription cleanup and tolerate an app or window disappearing during asynchronous work. SDK actions route rejected promises and thrown exceptions through `xp-error`; applications should still report contextual file/format errors where useful.

Where `document.modelContext` or `navigator.modelContext` provides `registerTool`, the shell attempts to register `xp_list_applications`, `xp_open_application`, and `xp_list_files`. This integration is optional; ordinary browsers can run the desktop without it. These tools expose only the documented virtual-desktop actions.

Scheduled tasks are page-lifetime services. They launch registered apps while the desktop is open; overdue tasks are evaluated when the page is running again. They are not background OS jobs or service-worker alarms. Screen savers similarly depend on page activity, browser throttling, and desktop visibility.

## Trust boundaries

Application packages are trusted code with full access to the virtual desktop. Native imports and parsed document contents are untrusted data. Validate imported basenames before joining them to destinations. Treat shortcut targets as typed data, limit recursive resolution, and restrict forwarded arguments so imported shortcuts cannot silently run command strings.

WordPad rebuilds sanitized rich text instead of trusting imported HTML. Local IE documents use a script-disabled, opaque-origin iframe and restrictive content policy. External sites use a sandbox without same-origin access to the desktop. Do not add `allow-same-origin` to a same-origin executable frame or inject imported document markup into the shell document.

The virtual command interpreter manipulates VFS state only. It does not call a system shell, launch EXE files, execute arbitrary JavaScript, or provide host process/device access. Microphone capture is requested through the browser permission flow. Magnifier uses in-page raster sources and desktop zoom; it does not capture the host display. A desktop profile name is not a security credential.
