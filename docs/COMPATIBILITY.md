# Compatibility and implemented scope

This document distinguishes implemented browser behavior from the Windows XP capabilities suggested by the interface. The application inventory is maintained in [README.md](README.md); a registration means that an app adapter exists, not that every feature of the historical application has been reproduced.

## Operating-system boundary

| Area | Implemented behavior | Boundary |
| --- | --- | --- |
| Desktop shell | XP-style desktop, Start menu, taskbar, application windows, menus, dialogs, shortcuts, local profile selection. | Runs inside one browser document; no native desktop/session manager. |
| Executables | Registered JavaScript apps and a virtual command interpreter. | No XP kernel, Win32 API implementation, PE/EXE/DLL loader, DOS VM, drivers, native installers, or binary compatibility. |
| Filesystem | Validated case-insensitive `C:/` hierarchy, documents, copy/move, recycle/restore, import/export and snapshots. | Browser-origin storage rather than NTFS/FAT; no host drive mounting, ACLs, native file locks, mapped drives, or SMB. |
| Accounts | Named local folders and profile selection. | No authentication, password protection, privilege separation, or user-isolated browser storage. |
| Registry | Virtual preferences and custom key/value data; a supported text export/import subset. | Does not modify the host registry or implement native Windows registry semantics. |
| Task Manager | Registered windows, task closing, uptime, event-loop measurements and reported browser heap information. | No host processes, kernel scheduling, per-process working sets, or privileged termination. |
| Services and scheduling | Virtual runtime status and scheduled app launches while the page runs. | No Windows Service Control Manager, system services, or guaranteed execution after the tab/browser closes. |
| Device/network tools | Browser-reported capabilities and online/offline information. | No driver installation, adapter configuration, packet tools, host firewall changes, network shares, or device administration. |
| Printing | Browser print workflows and available browser PDF output. | No printer-driver installation, native spooler management, or fax transmission. |
| Shutdown/standby | Virtual session screens, window closing, persistence flushes and reload. | Does not suspend, log out, restart, or power off the host computer. |

## Application behavior

| Application | Implemented | Important limits |
| --- | --- | --- |
| Explorer | Folder navigation, views, sorting, selection, file operations, shortcuts, properties, search and native import/export. | Virtual drive only; no native namespace extensions or network-share browsing. Recent Documents is based on recent modification, not a complete native shell access history. |
| Notepad | Plain-text editing, undo/redo, search/replace, line handling, file dialogs, export and print. | Browser text layout and available fonts; not a byte-for-byte recreation of historical edit-control behavior. |
| WordPad | Rich-text editing, formatting, lists, images, links, undo/redo, search/replace and HTML/text save/open. | Native RTF, DOC/DOCX, OLE and embedded application objects are not decoded. Imported HTML is sanitized. |
| Calculator | Standard/scientific operations and stateful calculator engine. | JavaScript numeric behavior; historical edge-case and display equivalence is not asserted. |
| Character Map / Address Book | Character selection/copy and editable local contact data with import/export support. | Font coverage depends on fonts; contacts are local records rather than WAB/Exchange integration. |
| Paint | Raster tools, free/rectangular selections, flood fill, shapes, text, clipboard operations, transforms, dimension-aware undo and PNG output. | Canvas 2D rasterization; no WebGPU paint kernels, historical WMF/PCX codecs, or original GDI rendering guarantee. |
| Picture and Fax Viewer | Image opening, sibling navigation, zoom, rotation, slideshow, saving and printing. | Decoder availability follows the browser; no native fax or multipage TIFF workflow. |
| Internet Explorer | Internal pages, address/history/favorites, external sandboxed frames, local HTML viewing and Internet shortcuts. | Not Trident/IE6. No ActiveX, IE document modes, native plug-ins, or bypass of iframe restrictions, mixed-content rules or browser security policy. |
| Outlook Express | Local folders, composing, drafts, replies/forwarding, contacts, attachment references and MIME `.eml` export. | No POP/IMAP/SMTP service. Send hands off through `mailto:`; attachment messages are exported for another mail client. Outbox is not evidence of delivery. |
| Windows Media Player | Browser audio/video playback, local library/queue, M3U lists, seek, repeat/shuffle, speed, equalizer and visualization. | Host codecs only; Windows Media DRM, native codec packs and legacy formats are not emulated. |
| Sound Recorder | User-authorized microphone capture, playback, waveform, trimming/effects and export; decoded PCM WAV when available. | Browser permissions, secure context, MediaRecorder and decoder support apply. Takes are bounded; original-format fallback may be required. |
| Command Prompt | Quoted paths, environment variables, history/completion, virtual file commands and output redirection. | No native programs, general batch execution, shell pipelines, process elevation, host commands or arbitrary JavaScript execution. |
| Accessibility | On-screen keyboard, high-contrast/text settings, magnifier and screen savers. | Magnifier inspects in-page image/canvas/wallpaper pixels and offers desktop zoom. Arbitrary HTML raster capture, other applications and host-display capture are not implemented. Keyboard shortcuts may be reserved by the host. |
| System property dialogs | Virtual preferences, launch availability, capability inspection, event log, backup and storage maintenance. | Some controls intentionally describe host-owned settings rather than pretending to modify them. Add/Remove Programs enables or disables bundled apps; it is not an installer. |

### Games

Minesweeper implements safe first-click generation, presets/custom fields, flags, question marks, chording, timer and local records. Klondike supports draw one/three, waste recycling, legal sequences, foundations, scoring and undo. FreeCell accounts for available temporary space when moving sequences. Spider supports one/two/four suits, legal sequences, stock rows and completion. Hearts implements four-player rounds, passing/hold rounds, follow-suit and first-trick restrictions, hearts breaking, penalty scoring and shooting the moon.

Card faces and backs are original DOM/CSS artwork. FreeCell's numbered seeds reproduce this implementation's deals; they are **not Microsoft FreeCell deal numbers**. Game histories remain in memory while their windows are open; preference and record persistence is separate. There is no network multiplayer.

The Pinball app uses the familiar Space Cadet-style title but has an **original playfield, physics implementation, mission system and synthesized sound**. It uses a planar simulation with a 120 Hz fixed step and Canvas 2D depth cues. It is not the original Space Cadet executable, table art, rules, ramps, tilt system, rank campaign or complete feature set. The implemented game is one player, three balls, working flippers/plunger, scoring missions, pause and a high score.

## Files and formats

| Content | Supported representation |
| --- | --- |
| Text | UTF-8 text and recognized BOM-marked UTF-16 imports; common text/code/configuration extensions. Individual app save encodings follow the implementation. |
| Rich text | Sanitized HTML and plain text. Native RTF/DOC/DOCX are outside scope. |
| Images | Browser-decoded PNG, JPEG, GIF, BMP, WebP, SVG and, where supported, AVIF. Application image save paths produce PNG. Animated images are generally treated as still raster images by editing workflows. |
| Audio/video | Browser-decodable imported media; data-URL storage; M3U/M3U8 playlist text where the referenced virtual files exist. |
| Mail | Local JSON-backed records and MIME `.eml` export; no general `.eml` import/IMAP synchronization claim. |
| Shortcuts | This desktop's JSON `.lnk` representation and Internet `.url` text. Native Windows binary `.lnk` structures are not parsed. Shortcut arguments are restricted and cycles are bounded. |
| Registry | The supported text key/value subset produced/accepted by the virtual Registry Editor. Full binary hives and native policy semantics are not supported. |
| Backup | Validated `xp-desktop-backup` version 1 JSON containing filesystem and settings snapshots. |

Local HTML opened in Internet Explorer is intentionally constrained: scripts, external stylesheets, relative file resources, nested frames and forms are not enabled. Inline formatting and supported data-URI images can render without exposing the shell or VFS to document scripts. Use WordPad to edit supported HTML content; preserve a source copy when sanitization would remove content you need.

## Browser requirements and fallbacks

The desktop needs modern ES module, DOM, CSS and Canvas support. WebGPU requires the browser/platform's implementation and an eligible context. If unavailable, the wallpaper renderer attempts WebGL2 and then Canvas 2D; CSS is the shell's outer fallback. This does not make every app a GPU-rendered application.

HTTPS or localhost is appropriate for APIs that require a secure context. Microphone capture, fullscreen and clipboard have independent browser permission/gesture requirements. An available GPU backend does not imply that a media codec or capture API is available. External websites may block embedding or require features unavailable in a sandbox; the browser app offers an external-open path.

The application runs without its own server application or cloud account once its static resources are loaded. This is not a claim of an installable offline PWA: no service-worker precache or guaranteed cold-start offline behavior is implemented. External websites still need network access. Browser tab throttling affects timers, screen savers, animation and scheduled tasks.

Absolute `/packages/` and `/assets/` entry URLs assume hosting at an origin root. Deploying under a subdirectory requires adjusting asset/entry resolution or configuring the host accordingly. Serving `dist/` is sufficient; copying only `index.html` is not.

## Persistence and resource limits

Origin-local storage can fail because of browser policy, quota, eviction, private mode or corrupt saved data. The core reports failures and protects a saved disk that could not be loaded instead of silently overwriting it with seed data. Do not equate a successful in-memory write with a completed durable save; workflows requiring persistence use `flush()`.

The default VFS caps stored content at 64 MiB, a file at 32 MiB, entries at 50,000 and recycled roots at 10,000. Settings are capped at 1 MiB. Binary-to-data-URL expansion counts toward stored size. Paint separately bounds image allocation and its undo history; large images can reduce available history. Backups and per-file downloads are the supported portability/recovery mechanisms.

## Visual and validation status

The project reproduces XP-era layout, colors, window chrome and application conventions using browser rendering and a mixture of attributed visual assets and original artwork. It has **not been verified as pixel-perfect Windows XP**. Differences can arise from fonts, browser rasterization, device scale, platform controls, recreated icons, custom card/table art, layout adaptations and unsupported historical behavior.

Node engine tests exercise implemented algorithms and state invariants. The build command checks syntax and source references. Neither establishes full application parity, every browser interaction, every hardware backend, exact screenshots, or behavior on every device. Keep recorded test results and visual acceptance evidence separate from this capability description, and update the corresponding scope entry whenever a feature is added or a limitation is resolved.
