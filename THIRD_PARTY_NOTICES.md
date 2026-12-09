# Third-party assets and references

The application logic is newly authored JavaScript. Bundled visual assets and referenced interface designs have separate provenance. This project does not claim to be an official Microsoft product or to grant rights to Microsoft's names, icons, wallpaper, or interface artwork.

| Material | Included use | Source and notices |
| --- | --- | --- |
| Original Windows XP shell icons | Native 16/32/48-pixel PNG frames extracted from ICO resources | [windows-ui-assets](https://github.com/bartekl1/windows-ui-assets); see [archive notice](dist/third-party/archive-readme.md). The archive states Microsoft retains ownership of extracted graphics. Its repository license does not relicense Windows assets. |
| Bliss wallpaper | Original 800×600 crop converted losslessly from BMP to PNG; optional larger JPEG version | [Windows XP BMP archive](https://github.com/bartekl1/windows-ui-assets/tree/main/Wallpapers/Windows%20XP/Desktop), [larger image archive](https://archive.org/details/bliss-600dpi). The larger scan's exact provenance is not independently established. |
| Application icon redraws | Internet Explorer, Notepad, Paint, Calculator, Media Player and network icons | [WinXpIcons](https://github.com/holylance98/WinXpIcons); repository [license notice](dist/third-party/icons-license.md) is preserved. That notice does not establish licensing of Microsoft icon designs. |
| Start button sprite and Windows flag | Start button surface and flag | [RetroBar](https://github.com/dremin/RetroBar), [Apache 2.0 notice](dist/third-party/retrobar-license.txt). Third-party artwork remains distinct from the project's code license. |
| Wine Tahoma replacement fonts | `dist/assets/fonts/tahoma.ttf` and `tahomabd.ttf` | Downloaded from [ReactOS](https://github.com/reactos/reactos/tree/master/media/fonts). Embedded metadata credits Larry Snyder (2004), based on Bitstream Vera Sans (2003), under LGPL 2.1 or later. [Full notice](dist/third-party/wine-lgpl-2.1.txt), [metadata](dist/third-party/wine-font-metadata.json), [regular source reference](dist/third-party/wine-tahoma-source.sfd), [bold source reference](dist/third-party/wine-tahoma-bold-source.sfd). Source references are from Wine upstream and are not verified as the exact input of the ReactOS binaries. These are replacement fonts, not Microsoft's font binaries. |
| Window styling reference | XP frame gradients, dimensions and control treatment | [XP.css](https://github.com/botoxparty/XP.css), [MIT notice](dist/third-party/xp-css-license.txt). |
| Appearance research | Typography, taskbar and control dimensions | Microsoft's 2001 Windows XP Visual Guidelines, [archived mirror](https://www.retrospace.net/download/WebApplications/WindowsXPDesignGuidelines/whatsnew.htm). |

The Pinball table, card faces and backs, synthesized demo sound, canvas effects, and application engines are newly authored recreations. Pinball does not redistribute the original Space Cadet game or reproduce its exact table and missions.

Detailed source URLs, conversions and reference notes are retained in [ASSET_NOTES.md](dist/third-party/ASSET_NOTES.md) and the [download manifest](dist/third-party/download-manifest.json). Public availability of archived Windows assets is not a Microsoft redistribution license. Do not describe the complete asset collection as MIT-licensed or open-source Windows.
