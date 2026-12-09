# XP Desktop

**Live demo:** https://wieslawsoltes.github.io/WinXp/ — `node scripts/build-pages.mjs` writes the static site to `_site/` with relative URLs so it works under any base path; the `Deploy to GitHub Pages` workflow publishes it on every push to `main`.

A Windows XP desktop and application recreation written in native HTML, CSS, and JavaScript. It runs as a static website and stores its virtual files in the current browser profile.

The integrated registry contains **56 app definitions** across **11 reusable packages**, including Explorer, editors, raster graphics, games, media, accessibility tools, and system-style utilities. Some definitions are property dialogs or information tools rather than large standalone applications. The desktop wallpaper uses a real WebGPU renderer with WebGL2 and Canvas 2D fallbacks. Application controls use semantic HTML/CSS; Paint, image processing, game tables, and visualizations use their documented DOM or Canvas paths.

This project does **not** contain an XP kernel, native Windows runtime, original Internet Explorer engine, or executable compatibility layer. Visuals follow XP conventions, but pixel-perfect equivalence has not been established. See [COMPATIBILITY.md](docs/COMPATIBILITY.md) for the supported behavior and its boundaries.

## Run locally

Use a Node.js installation with native ES module and built-in test-runner support. The repository does not currently pin a Node version. There are no third-party runtime dependencies and no bundling step.

```sh
npm run dev
```

Open **http://localhost:4173/**. An alternate port can be supplied explicitly:

```sh
npm run dev -- --port 8080
```

The server serves `dist/`, sets development responses to `Cache-Control: no-store`, and binds to `0.0.0.0`. Use a firewall or a different bind address if this development server should not be reachable on the local network. Opening `dist/index.html` directly with a `file:` URL is not the supported launch path: the entry page and assets use origin-root URLs and ES module loading.

```sh
npm test
npm run build
```

`npm test` discovers Node `.test.js` and `.test.mjs` files under `tests/` and `dist/packages/`. `npm run build` performs syntax, relative-import, and entry-asset checks; it does not transpile, bundle, minify, or generate `dist/`. The authored application source is already in `dist/`. Neither command proves visual parity or browser-feature support; browser acceptance evidence belongs in the project's test report.

## Implemented workflows

- **Desktop and windows:** Start menu, taskbar, window activation, move/resize, minimize/maximize, context menus, virtual clipboard, desktop shortcuts, folder navigation, search, and file dialogs.
- **Files:** create, rename, copy, move, import/export, recycle/restore, virtual user folders, and complete virtual-disk/settings backups.
- **Documents:** Notepad plain text, WordPad sanitized HTML rich text, Calculator, Character Map, and an editable address book.
- **Images:** real Paint raster editing, selections and transformations, PNG saving, image viewing, rotation, slideshow, and browser printing.
- **Games:** playable Minesweeper, Klondike Solitaire, FreeCell, Spider Solitaire, Hearts with three AI opponents, and an original Space Cadet-inspired Pinball table.
- **Internet and media:** sandboxed external and local HTML viewing, favorites/history, local mail composition and export, local audio/video playback, playlists, equalizer, waveform recording and audio effects, and a virtual command interpreter.
- **System-style tools:** appearance settings, browser capability inspection, window/task inspection, application event logs, virtual registry values, local account folders, scheduled app launches, storage tools, and accessibility services.

The apparent desktop account is a local workspace profile. It is not an authentication or security boundary, and it does not create a host operating-system account.

## Registered application inventory

IDs below are the canonical keys used by `xpOS.apps` and `xpOS.launch()`. Aliases such as `mspaint`, `calc`, and `winmine` are accepted by the shell but do not count as additional apps. Transient message boxes, file pickers, and wizards also do not count as registered apps.

| Package | Count | Registered app IDs |
| --- | ---: | --- |
| `shell` | 1 | `explorer` |
| `apps-editors` | 5 | `notepad`, `wordpad`, `calculator`, `charmap`, `addressbook` |
| `apps-games` | 5 | `minesweeper`, `solitaire`, `freecell`, `spider`, `hearts` |
| `apps-graphics` | 2 | `paint`, `pictureviewer` |
| `apps-internet` | 5 | `ie`, `outlook`, `mediaplayer`, `soundrecorder`, `cmd` |
| `apps-pinball` | 1 | `pinball` |
| `apps-accessibility` | 4 | `osk`, `magnifier`, `accessibility`, `screensaver` |
| `apps-system` | 33 | `controlpanel`, `addremove`, `administrative`, `fonts`, `mouse`, `keyboardsettings`, `internetoptions`, `display`, `systemproperties`, `datetime`, `sounds`, `taskbarproperties`, `folderoptions`, `taskmanager`, `regedit`, `backup`, `diskcleanup`, `diskdefrag`, `run`, `search`, `networkconnections`, `users`, `systeminfo`, `hardware`, `eventviewer`, `services`, `scheduledtasks`, `recent`, `printers`, `diskproperties`, `recycleproperties`, `help`, `aboutxp` |
| **Total** | **56** | Unique registered definitions |

## Source organization

| Path | Responsibility |
| --- | --- |
| `dist/index.html` | Static entry document and shell surfaces. |
| `dist/packages/core/` | Virtual filesystem, validation, persistence adapters, settings, paths, event bus. |
| `dist/packages/sdk/` | DOM creation, buttons, menus, toolbars, tabs, fields, and error routing. |
| `dist/packages/shell/` | Startup, app registry, desktop, window manager, dialogs, Explorer, runtime services, themes, icons. |
| `dist/packages/renderer/` | Wallpaper geometry, WGSL/WebGL/Canvas implementations, fallback and resource lifecycle. |
| `dist/packages/apps-*/` | App adapters, reusable engines, local styles, package documentation, and engine tests. |
| `dist/assets/` | Wallpaper, icons, and bundled font assets. |
| `tests/` | Cross-cutting core tests. |
| `scripts/` | Static development server, validation command, and test discovery. |
| `docs/core.md` | Detailed virtual storage contract. |

See [TESTING.md](docs/TESTING.md) for measured verification and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for visual asset provenance.

Read [ARCHITECTURE.md](docs/ARCHITECTURE.md) before adding packages. Keep asset attribution and license information with the project's notices; the application title is not a claim that Microsoft provides or endorses this implementation.

## Data and persistence

The virtual drive uses paths such as `C:/Documents and Settings/User/My Documents`. File operations mutate a synchronous in-memory model and queue asynchronous persistence. IndexedDB is preferred, with a localStorage fallback where available. If persistent storage cannot be used, the UI reports the condition; export important work before leaving.

Settings, game records, and application preferences are stored separately from virtual file contents. Storage belongs to the site's browser origin. Clearing site data, using another browser/profile, or moving to another origin does not carry the virtual computer with you. Use **Backup or Restore Wizard** to export the complete virtual disk and settings as JSON. Individual file export is available through Explorer and the relevant applications.

Default VFS limits are 64 MiB of stored content, 32 MiB per stored file, 50,000 entries, and 10,000 recycled roots. Settings have a 1 MiB total limit. The native file importer additionally checks a 24 MiB source-file limit; encoded representations and remaining storage can impose a smaller effective allowance. These are application limits, not a statement about the host disk's capacity.

## Development console

After the desktop is ready, its runtime is available as `globalThis.xpOS`:

```js
const os = globalThis.xpOS;
console.table([...os.apps.values()].map(({ id, title }) => ({ id, title })));
os.launch('notepad');
os.launch('explorer', { path: os.fs.documents });
os.launch('paint', { path: `${os.fs.documents}/Drawing.png` });
console.log(os.rendererInfo);
```

`document.documentElement.dataset.ready === 'true'` marks completed startup; the event bus also emits `ready`. These APIs operate on the virtual desktop. They do not grant filesystem access outside the browser's authorized import/export mechanisms.
