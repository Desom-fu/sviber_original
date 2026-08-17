# sviber

[简体中文](README.zh-CN.md)

sviber is a browser and NW.js chart editor for [Sunniesnow](https://sunniesnow.github.io/game-unstable). It edits tap, hold, drag, flick, background-note, big-text, and background-pattern events, with beat-based timing, tip points, reusable snappees, history, waveform navigation, and Sunniesnow-compatible preview rendering.

## Run in a browser

Requirements: a current Node.js release with npm and a modern Chromium- or Firefox-based browser.

```powershell
cd sviber
npm ci
npm start
```

Open <http://127.0.0.1:4173/sviber/>. Do not open `index.html` directly: JavaScript modules, dependency loading, and the service worker require an HTTP origin.

The first web visit must be online so the service worker can cache sviber, its fonts, and CDN dependencies. After installation finishes, later visits can work offline. Clipboard import/export requires clipboard permission. Saving falls back to a browser download when the File System Access API is unavailable.

## Build the desktop app

```powershell
cd sviber
npm ci
npm run build
```

On Windows, launch `build/nw/sviber.exe`. The first build needs network access to obtain NW.js and pinned font assets. The completed application uses local npm dependencies and bundled fonts, so it runs offline. The package includes the repository and bundled-font license files. Distribute the complete `build/nw` directory; the development-only `sviber/node_modules` directory is not needed. Do not remove `build/nw/package.nw/sviber/node_modules`, and keep the executable and every neighboring runtime file together.

## Basic workflow

1. Choose **File > New...** and enter the chart metadata, beat-zero audio time (Offset), and initial BPM.
2. Use **File > Set music...** and **Set background...** to load media.
3. Navigate with the waveform, mouse wheel, and green/yellow timeline controls. Double-click a purple BPM label to edit it.
4. With no selected non-pattern event, select an event tool and click the stage to place notes. When events are selected, choosing an event tool converts their event type.
5. Create meshes or curves from **Snappee**, activate them, and use **Attach** to bind selected positioned events to their nearest valid points.
6. Edit shared or type-specific values in the Inspector. Use the timeline for beat/channel movement and the stage for spatial movement.
7. Notes use Sunniesnow's default visual sizes and automatically scale with the stage. Positioned events are kept inside `x = -100..100`, `y = -50..50` by default, including pasted notes and notes moved indirectly by editing a snappee. Enable **Transform > Allow out-of-bounds notes** to create, paste, drag, edit, transform, or attach notes beyond that boundary; the boundary remains visible as a reference.
8. Press Space to preview playback with Sunniesnow-style note sounds, hit effects, event visuals, tip points, and HUD.
9. Save editable work as JSON. Use **Save as level file...** to create an `.ssc` archive containing the chart and any currently loaded music/background.

The timeline supports rectangular selection, `Ctrl` to add or copy while dragging, `Alt` to remove, and `Shift` for time/channel range selection. The stage uses the same selection modifiers. Most creation and editing commands are intentionally locked during playback; Music commands remain available.

To connect multiple notes with one Sunniesnow tip point, select at least two consecutive notes in the same channel and choose **Chain** in the Inspector. Sviber marks the first note as the chain start, makes the remaining selected notes inherit that path, and stops the path before the next unselected note.

## Useful shortcuts

| Action | Shortcut |
| --- | --- |
| New / Open / Save / Save level | `Ctrl+Shift+N` / `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Y` |
| Cut / Copy / Paste / Paste with duplicated snappees | `Ctrl+X` / `Ctrl+C` / `Ctrl+V` / `Ctrl+Shift+V` |
| Select all / channel / none / by filter | `Ctrl+A` / `Ctrl+Shift+A` / `Ctrl+D` / `Ctrl+F` |
| Tap / Hold / Drag / Flick / Bg note / Bg pattern | `T` / `H` / `D` / `F` / `B` / `P` |
| Create channel above / below | `Insert` / `Shift+Insert` |
| Bezier curve / Pen | `Ctrl+B` / `Ctrl+P` |
| Attach / Detach | `S` / `Shift+S` |
| Free transform | `Ctrl+T`, then `Enter` to apply or `Esc` to cancel |
| Play or pause / Seek to start | `Space` / `Home` |
| Subdivision | `1`, `2`, `3`, `4`, `6`, or `8` |
| Move selected events | Arrow keys; hold `Shift` for 12.5 units |

Every menu mnemonic and command shortcut is also shown in the interface. `Esc` exits event, curve, snappee-handle, or transform modes as appropriate.

## Files and recovery

- sviber JSON extends the Sunniesnow Chart 1.0 document with a top-level `sviber` object. The top-level `events` array is regenerated for Sunniesnow compatibility; reopening an sviber file uses the data inside `sviber`.
- The out-of-bounds setting is stored as `sviber.editor.allowOutOfBounds`. Toggling it is undoable and marks the chart as changed so the setting is not lost before saving.
- `.ssc` files are ZIP archives. When opening one, sviber asks which JSON chart, audio file, and image file to use.
- The editor automatically records dirty charts in `localStorage` once per minute. If an autosave is newer than the last manual save, recovery is offered on the next launch.
- In the NW.js app, a directly opened JSON file is saved back to its known path. Relative music and image paths are resolved from that chart file.
- The interface follows the browser language: Chinese locales use `zh-CN`; all others use `en-US`. DOM controls also follow `prefers-color-scheme`.

## Development checks

```powershell
npm test
npm run verify:browser
npm run build
```

`verify:browser` uses `http://127.0.0.1:4173/sviber/` by default and starts a temporary local server when that URL is unavailable; set `SVIBER_BASE_URL` to override it. It checks Chinese and English UI, light and dark themes, the 960x620 minimum window, responsive Sunniesnow note sizing, bounded and out-of-bounds editing paths, real pointer interactions, nonblank canvases, and an offline reload.

The repository is covered by its root license. Third-party JavaScript packages and fonts retain their own licenses; the desktop build includes the downloaded font license files.
