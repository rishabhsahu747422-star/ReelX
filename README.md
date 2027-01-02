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

## First video in ReelX

1. On Home choose **Auto Detect**, **Quick Edit**, **Creative Edit**, or **Prompt Edit**. ReelX creates a unique project automatically, without a project-name or folder dialog. On Windows, the default is `E:\ReelX\Projects`; change it in **Settings → Project Storage**. Existing projects and source media are not relocated.
2. Import video, choose framing, target duration and analysis preferences. For Creative Edit, choose a creative direction; for Prompt Edit, describe the desired edit. Select an imported, licensed audio asset for optional background music.
3. Generate the edit. ReelX analyzes the footage, compiles a validated timeline and applies it. Requested analysis failure is reported instead of silently skipping it. When replacing an existing edit, confirm replacement.
4. Review the output, refine the instructions, open the advanced timeline or export. In the advanced editor, the **AI Studio** workspace also provides the full guided workflow, optional draft review and automatic MP4 export after choosing a destination.

Go to **Settings** for AI providers, Ollama models, project storage and local media toolchain diagnostics.

### Editing intelligence and reference library

The four Home workflows use eight original ReelX editorial recipes, including speech story, workout montage, physique/flex, gym vlog, motivational, transformation, fitness education and general/custom. The recipes guide the same candidate-constrained planner; they do not relax source, timing or story validation. With grading enabled, ReelX supplies a mild editable format-specific color finish if the model omits one, and restrains default AI grades unless the user specifies a look.

1. Open **Settings → Editing intelligence** and click **Create folders**. The Windows default is `E:\ReelX\AI-Knowledge`; use **Change folder** if that drive is unavailable.
2. Place finished example videos you own or are permitted to use in the matching category subfolders shown in Settings. Start with 3–5 good examples per relevant format (e.g. `speech_story` for talking-head, `physique_flex` for posing, `workout_montage` for workout reels).
3. Click **Analyze references**. Up to eight videos per category are sampled (first 120 seconds at a sparse scene-change rate); unchanged videos are cached. Missing/changed files are not used until refreshed. The index is stored locally in app data.
4. In an editing mode, import the **raw** source footage separately. The planner receives only aggregate matching-format cut pacing, never reference frames, speech, audio, file names or paths. The per-run **Reference pacing** toggle disables this guidance when indexed examples exist. Speech-first editing never shortens complete utterances just to match reference pace.

This is retrieval of measured style signals and original skill guidance, not LLM weight training, a video-to-video style clone, a third-party effects library or a full visual quality judge. Scene-change detection is approximate and can mistake sudden motion or lighting changes for cuts. No reference media is inserted into the output. No external effects code, music, or sound assets are bundled with these recipes.

### Automatic motion and finishing

- **Motion finishing:** Off, Subtle cinematic, or Dynamic accents. The creative workflow adds editable clip-local zoom animations to confidently framed shots with enough source resolution. Spoken moments receive only gentle motion. Full-body workout/posing shots preserve their framing and may receive a restrained, non-flashing lighting accent when color grading is enabled. Prompt Edit defaults to Off; explicit no-motion/framing instructions are respected.
- **Caption style:** Clean outline, Impact yellow, or Dark label. Captions reuse verified retained speech and are editable overlays in the preview and exported video.
- **Align music beats:** Select a permitted imported soundtrack to enable this option. The workflow measures audio onsets and rhythm; when reliable, it can shift the music start by up to one beat (maximum 0.75 seconds) to improve hard-cut alignment, provided there is enough source audio. It does not alter the video cuts, dialogue timing, or playback speed, and skips unreliable analysis. This is soundtrack phase alignment, not full beat-driven cutting.
- The output summary reports generated motion, captions and beat alignment. Mixed-FPS sources are normalized before animated zoom during export, preserving output timing. Animation is conservative and may skip uncertain or unsuitable scenes; preview and final FFmpeg rendering may differ slightly.

**Sound accents:** Import a separate, permitted sound effect of 0.08–2 seconds, choose it in the workflow's Sound accents selector, and ReelX adds sparse, low-gain clips to an editable AI sound accents track. It avoids detected dialogue and skips accents when crossfade timing or unverified speech makes alignment unsafe. The generated sound track is replaced when regenerating in replace mode. No sounds are invented, downloaded or reused from reference videos.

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
