# ReelX — Local-First AI Desktop Video Editor

ReelX is a local-first Windows desktop AI video editor built with **Electron**, **React**, **TypeScript**, **Vite (`electron-vite`)**, **Tailwind CSS**, **Zustand**, **Zod**, **FFmpeg / FFprobe**, a **Python media-intelligence worker**, and **Ollama / Groq** AI providers.

> **RAW footage in → AI understanding → Creative editing decisions → Real editable timeline → Preview → Exported MP4.**

---

## Core Capabilities

- **Project Management & Crash Recovery**: Canonical `.reelx.json` (`schemaVersion: 1`) with integer-microsecond timing, rational FPS, atomic writes (per-file lock + Windows retry), sidecar persistence for effects and text overlays, missing-media relinking, and non-destructive 30-second autosave recovery (`userData/recovery/`).
- **Media Intelligence Pipeline (Python Worker + FFmpeg)**:
  - Media metadata extraction, scene-aware adaptive frame sampling (scales with video duration for long 45+ min recordings), activity/motion curves, silence detection, NumPy rhythm/BPM/beat grid analysis, and `faster-whisper` transcription (`auto`, `en`, `hi`, `hinglish` with duration-weighted dominant language detection).
- **Local Visual Understanding (Ollama Vision)**: Sequential single-GPU-model scene & action understanding (`qwen3-vl:4b-instruct`), aggregated deterministically into `ProjectFootageUnderstanding` with majority-rule gym/non-gym detection and repetitive-shot detection.
- **Auto Edit & Guided Creative Edit**:
  - Data-driven `ContentFormatRegistry` (`gym_vlog`, `physique_flex`, `motivational_quote`, `workout_montage`, `transformation`, `fitness_educational`, `custom`).
  - Candidate-constrained planning (`candidatePlanning.ts`): models pick ONLY from prevalidated candidate IDs with strict Zod & semantic validation, zero overlapping source intervals, minimum shot durations, motion-blur/walk-away risk down-scoring, >50% exercise-majority enforcement for workout/vlog formats, optional target output duration, and structurally distinct creative directions.
  - Compiles deterministically into an editable multi-track timeline draft with effects, transitions, and grounded text overlays. AI Studio applies the validated draft in one undoable step by default; optional automatic export starts after a user selects an MP4 destination. Existing files and replacement of existing edits require explicit confirmation.
- **Professional Timeline & Editing Tools**:
  - Multi-track drag/drop, multi-select, group move, copy/cut/paste/duplicate, insert/overwrite, ripple/lift delete, frame-accurate stepping, magnetic snapping, zoom/fit, solo/mute/lock/hide, undo/redo.
  - Registered editing tools: `audio.gain` (with Web Audio `GainNode` boost preview), `audio.fade`, `color.basic`, `color.grade`, `transform.opacity`, `transform.crop_fit`, `transition.fade` (crossfade / fade to black / dip to black), and `speed.ramp` — complete with **Keyframe** animation controls and **Preset** save/apply/delete.
- **Text & Captions Editor**:
  - Full UTF-8 support (English, Hindi Devanagari with `Nirmala UI` fallback, Hinglish).
  - Add/edit/toggle titles, quotes, callouts, and captions; **Generate Captions from Whisper Transcript**; **Import/Export SRT**; safe-area guides (`9:16` / `16:9`) in the preview monitor.
- **Hardware-Accelerated Export (FFmpeg)**:
  - Prefers `h264_nvenc` when available with automatic `libx264` CPU fallback; also supports NVENC-only builds.
  - Fast audio-only two-pass EBU R128 loudness normalization (`-14 LUFS` optional toggle).
  - Real progress reporting, cancellation with process-tree cleanup, FFprobe post-export verification (resolution, duration, audio stream), and **Open Output Folder**.

---

## First video in AI Studio

1. Launch ReelX and choose **Create AI video** (or open a saved project). The AI Studio is the default workspace.
2. Choose the output framing (vertical, landscape, square or portrait), then **Add footage**. Newly imported videos are selected automatically; deselect unwanted or missing clips.
3. Choose **Automatic**, a target length, and optional instructions. Visual understanding and speech transcription are enabled by default in AI Studio. Click **Generate video** to analyze clips, generate grounded editing decisions, compile and apply the resulting timeline.
4. For guided control, choose **Guided Creative**, click **Find creative directions**, choose a direction and optionally refine the instructions, then click **Generate selected edit**.
5. Play the real timeline in the output preview. Select **Edit timeline** for advanced manual adjustments or **Export video** for export settings. To export automatically, select **Auto-export MP4…** before generating; ReelX renders the entire resulting timeline at project settings with balanced H.264 quality and loudness normalization. A conflicting output path still requires overwrite confirmation. Automatic apply can be disabled for draft review.
6. For an existing edit, choose append or explicitly confirm replacement of the target video track and text overlays. Other tracks remain; undo is available.

Go to **Settings** for AI provider configuration, Ollama model diagnostics and the local media toolchain. AI Studio doesn't fabricate a plan if the model fails.

**Finishing an edit:** the speech transcription option now also creates editable, clip-bound captions from complete transcript segments in selected shots. Partial sentences without word timing are omitted. Import an audio file you own or are licensed to use and select it in **Background music** to add a real audio track with gain automation, speech-aware ducking and fades. Short audio is not automatically looped. Replace mode replaces the earlier generated AI music bed as well as the selected video track and existing overlays; manually created audio tracks are preserved. Solo is preview-only and never changes the saved/exported mix. Crossfade playback still uses the uncompressed live timeline; caption export timestamps and generated music automation use rendered timing. Live visual preview is not yet frame-identical to FFmpeg for all effects.

If generation fails, select **Copy error details** in AI Studio and share the resulting diagnostic text after reviewing it. This includes the failed stage, error, active workflow options and warnings; it does not include API keys or media content.

---

## Prerequisites

- **Windows 11 (64-bit)** (tested on 16 GB RAM, RTX 3050 4 GB VRAM)
- **Node.js 22+** (tested on Node `v24.14.0` / npm `11.9.0`)
- **Python 3.12+** with worker packages from `python/reelx_worker/requirements.txt`
- **FFmpeg & FFprobe** on `PATH` (tested with `9.0.2-full_build-www.gyan.dev` with `h264_nvenc`, `libx264`, `aac`, `libass`)
- **Ollama** (optional for local AI/VLM, tested with `qwen3:4b` and `qwen3-vl:4b-instruct` at `http://127.0.0.1:11434`) or a **Groq API key** (stored encrypted via Electron `safeStorage`)

---

## Development & Packaging Commands

```powershell
# Install dependencies
npm install
pip install -r python/reelx_worker/requirements.txt

# Development (clear ELECTRON_RUN_AS_NODE if inherited from an IDE terminal)
$env:ELECTRON_RUN_AS_NODE = $null
npm run dev

# Verification
npm run typecheck
npm test
npm run build

# Windows Packaging
npm run pack:win   # release/win-unpacked/ReelX.exe
npm run dist:win   # unpacked + release/ReelX-0.1.0-x64-portable.exe
```

---

## Security Architecture

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, pinned production `file://` entry URL
- Restrictive Content Security Policy (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`)
- Sender-origin verification and strict Zod validation on every IPC channel
- Capability-authorized `reelx-media://asset/<hex-token>` HTTP Byte-Range streaming protocol (also enforced on thumbnail and export IPC paths)
- All subprocess calls use `child_process.spawn` with argument arrays, `shell: false`, and `windowsHide: true`
- Arbitrary user/AI text is never interpolated into FFmpeg filter strings or shell commands (text overlays export via sanitized UTF-8 `.ass` temp files)

---

## Known Limitations

- **CUDA `faster-whisper`:** On Windows hosts without `cublas64_12.dll`, `faster-whisper` automatically falls back to CPU `int8` inference. See `python/reelx_worker/requirements-optional.txt` for GPU setup notes.
- **Music library:** ReelX does not bundle or download copyrighted music; users import their own licensed audio tracks.
- **Code signing:** Portable and unpacked Windows builds are currently unsigned.
- **Single-project / single-export queue:** One project and one active export job at a time.
