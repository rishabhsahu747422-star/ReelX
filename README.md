# ReelX — Local-First AI Video Editor

ReelX is a local-first Windows desktop video editor built with **Electron**, **React**, **TypeScript**, **Vite (`electron-vite`)**, **Tailwind CSS**, **Zustand**, **Zod**, and **FFmpeg / FFprobe**.

Phase 1 (Milestones **M1–M8**) implements a working desktop shell, project management with atomic persistence, real media import/analysis/thumbnails, token-gated local video preview, a non-destructive multi-track timeline with undo/redo, synchronized timeline playback, and genuine FFmpeg MP4 export.

## AI editing studio

The original ReelX repository now includes the redesigned AI-first desktop studio. There is no separate Premium application or repository. Auto Detect, Quick Edit, Creative Edit and Prompt Edit share the same project model, validated editing engine, advanced timeline and export pipeline.

Choose a mode from Home to create a new project automatically and open its media workflow. Windows defaults to `E:\ReelX\Projects`; change the location in **Settings → Project Storage**. Each new project gets a unique name and a starting 1080p/30 fps profile. Existing projects are not moved. If the configured drive is unavailable, choose another writable location in Settings rather than silently saving elsewhere.

Use the existing ReelX checkout and its `main` branch for development. See [AI studio integration notes](docs/PREMIUM_STITCH_UI.md) for current workflow details, supported behavior and remaining limitations.

---

## Prerequisites

- **Windows 11 (64-bit)** (development target; core architecture avoids platform-specific hacks outside Windows path/process handling)
- **Node.js 22+** (tested on Node `v24.14.0` / npm `11.9.0`)
- **FFmpeg & FFprobe** installed and available on `PATH` (tested with `9.0.2-full_build-www.gyan.dev` providing `libx264` and `aac`)
  - ReelX invokes `ffmpeg` and `ffprobe` directly from `PATH`. Check **Settings → System Diagnostics** inside the app to confirm availability.

---

## Development Setup

```powershell
# Install dependencies
npm install

# Run in development mode with hot reload
npm run dev
```

> **Note for IDE / agent terminals:** If your shell inherits `ELECTRON_RUN_AS_NODE=1`, Electron treats `.` as a Node script instead of launching the GUI. Clear it first in PowerShell:
> ```powershell
> $env:ELECTRON_RUN_AS_NODE = $null
> npm run dev
> ```
> Normal Windows Terminal / Command Prompt sessions are unaffected.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Electron + Vite dev server |
| `npm run typecheck` | TypeScript check for both `tsconfig.node.json` and `tsconfig.web.json` |
| `npm test` | Run all Vitest unit and integration tests |
| `npm run build` | Build production `out/main`, `out/preload`, and `out/renderer` bundles |
| `npm run preview` | Preview the built production bundle via `electron-vite preview` |
| `npm run pack:win` | Build & output unpacked Windows app under `release/win-unpacked/ReelX.exe` |
| `npm run dist:win` | Build unpacked + portable Windows `.exe` under `release/` |

---

## Architecture Overview

ReelX enforces strict process isolation between the Electron main process, preload bridge, and React renderer:

```
src/
├── shared/        # Canonical project schema, IPC contracts, Zod validation, pure timeline/playback/export engines
├── main/          # Window lifecycle, security/CSP, protocol handler, project/media/thumbnail/export services
├── preload/       # Minimal CommonJS contextBridge exposing typed window.reelx API (sandbox-safe)
└── renderer/src/  # React 19 UI, Zustand stores, action orchestrators, preview monitors, timeline, export dialog
```

### Security Model
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`
- Restrictive Content Security Policy (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`)
- Sender-origin verification and strict Zod runtime schema validation on every IPC handler
- Custom `reelx-media://asset/<32-hex-token>` streaming protocol with:
  - Capability-based path allowlist (only assets imported via native picker or loaded from a validated project)
  - Opaque 128-bit hex tokens (no filesystem paths exposed in URLs)
  - Strict RFC 9110 HTTP Byte-Range (`206 Partial Content` / `416 Range Not Satisfiable`) streaming via Node read streams (never buffers full videos into RAM)
- All subprocess calls use `child_process.spawn` with argument arrays, `shell: false`, and `windowsHide: true`
- Native close guards prevent silently closing during an active project save, active FFmpeg export, or unsaved project edits

---

## Canonical Project Data Model (`.reelx.json`)

Projects are stored locally as versioned JSON (`schemaVersion: 1`) using:
- **Integer microseconds (`Us`)** for all durations, timeline positions, and source in/out ranges (no floating-point drift)
- **Rational frame rates** (`fpsNumerator` / `fpsDenominator`, e.g. `30000/1001`, `24/1`, `60/1`)
- **Atomic writes**: serialize & verify → write sibling temp file with exclusive `'wx'` flag → `fsync` → atomic `rename` → cleanup temp file on error
- **Overwrite protection**: refuses to overwrite existing non-ReelX files
- **Recent projects list**: stored in Electron `userData/recent-projects.json`; gracefully recovers from corrupt JSON
- **Missing-media handling**: detects missing source files on open/refresh and supports interactive **Relink Media…** (re-probes replacement via FFprobe, enforces matching media type, preserves original `asset.id` so timeline clips remain intact)

---

## Supported Media Formats & Codecs

Media validity is determined by FFprobe stream inspection, not file extension alone:

- **Video:** `.mp4`, `.mov`, `.mkv`, `.webm` (plus MIME mapping for `.m4v` / `.avi` if already referenced in a project)
- **Audio:** `.mp3`, `.wav`, `.aac`, `.m4a`
- **Images:** `.png`, `.jpg`, `.jpeg`, `.webp`

> **Playback note:** In-app HTML5 video playback depends on Chromium's built-in codec support (for example, H.264/AAC MP4 and VP9/Opus WebM work reliably; some proprietary codecs inside `.mkv`/`.avi`/`.mov` may import into the Media Bin via FFprobe but fail to decode inside Chromium preview).

---

## Timeline Behavior & Limitations

- Non-destructive multi-track timeline with video and audio tracks (default `Video 1` and `Audio 1`)
- Operations: drag-and-drop / `+` add, select, multi-select, move horizontally and across compatible tracks, left/right trim, split at playhead, delete, track add/rename/reorder/hide/mute/remove
- Zoom, Fit to Timeline, horizontal scroll, snapping (`Alt` bypass)
- Bounded undo/redo stack (up to 60 `Track[]` snapshots) with referential integrity checks
- **Overlap compositing policy:** top-most visible video track (lowest `order`) wins deterministically. Alpha/blend compositing is out of Phase 1 scope. All unmuted audio tracks mix together.
- **Preview frame stepping:** uses rational project/source FPS; exact frame-by-frame accuracy on variable-frame-rate (VFR) codecs is bounded by Chromium's native HTML5 video seeking.

---

## Export Settings & Limitations

- Output format: **MP4** (`H.264 / libx264`, `AAC`, `yuv420p`)
- Profiles: Project resolution/FPS (default), `1080p`, `720p`; `30 fps` / `60 fps`; Fast / Balanced / High quality presets; AAC bitrate selection using the project's audio sample rate
- Real progress parsed from FFmpeg `-progress pipe:1`, verified post-render with FFprobe before renaming `*.partial.mp4` to the final destination path
- Genuine cancellation terminates the FFmpeg process tree (`SIGTERM`, escalating to `taskkill /T /F` on Windows) and cleans up partial files
- Overwrite protection: prompts before overwriting existing files (native OS Save dialog + inline `Overwrite & Export` safeguard if a file appears later)
- Single active export at a time (no render queue in Phase 1)
- Software encoding (`libx264`) only — GPU/NVENC acceleration is not enabled in Phase 1

---

## Packaging & Code Signing

Build the Windows application using `electron-builder`:

```powershell
npm run pack:win   # Unpacked directory: release/win-unpacked/ReelX.exe
npm run dist:win   # Unpacked + portable .exe in release/
```

- `signAndEditExecutable: false` is configured because no code-signing certificate is bundled in this repository. Before public distribution, configure Windows Authenticode code signing via `CSC_LINK` / `CSC_KEY_PASSWORD` (or a hardware/cloud HSM) and enable signing.
- **FFmpeg is not bundled** inside the installer/portable build. Users must have `ffmpeg` and `ffprobe` available on `PATH`.

---

## FFmpeg Dependency & Licensing Considerations

ReelX executes external `ffmpeg` and `ffprobe` binaries via `child_process.spawn` rather than statically linking FFmpeg libraries.

- If you choose to **bundle** FFmpeg binaries in a future installer, verify the exact build license:
  - Builds compiled with `--enable-gpl` (including `libx264` and common `gyan.dev` `full_build` releases) are licensed under **GPL v2/v3**.
  - Redistribution of GPL FFmpeg binaries carries GPL source-offer and compatibility obligations; review licensing with legal counsel before distributing bundled builds.

---

## Testing

```powershell
npm run typecheck
npm test
```

The Vitest suite covers:
- Project schema validation, migrations, atomic persistence, corrupt file handling, and recent-projects recovery
- FFprobe metadata parsing, thumbnail caching, and missing-media relink
- Token-gated `reelx-media://` HTTP Byte-Range streaming & revocation
- Timeline editing operations, undo/redo, referential integrity, and playback evaluation
- FFmpeg filtergraph compilation, argument construction, progress parsing, and real FFmpeg MP4 export integration
- Security config & strict Zod IPC payload validation
- Real end-to-end pipeline integration (`create → import → edit → save → reopen → evaluate → export → FFprobe verify`) and a 200-clip performance benchmark

---

## Known Issues & Limitations

- Windows Defender SmartScreen will warn on unsigned builds until Authenticode code signing is added.
- Packaged app relies on system `PATH` for `ffmpeg` and `ffprobe` (not yet bundled).
- Real-time 4K editing performance depends heavily on codec/hardware; proxy generation is not included in Phase 1.
- Some non-Chromium codecs (e.g., certain `.mkv`/`.avi` encodings) may import via FFprobe and export via FFmpeg while failing to preview inside HTML5 `<video>`.
- `vitest.config.ts` emits a non-blocking Vite native config loader warning (CJS/ESM syntax) during `npm test`.
- Export currently uses software `libx264` encoding and does not include GPU hardware encoders.
- Alpha blending/picture-in-picture compositing and transitions are not implemented in Phase 1.
