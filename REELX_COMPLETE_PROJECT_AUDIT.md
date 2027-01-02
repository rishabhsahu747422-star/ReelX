# ReelX — Complete Technical Project Audit

**Audit date:** 2026-12-31  
**Audited commit:** `1d58cb0` (`Phase 2A fix: prune overlapping candidates, favour exercise variety, code-only warnings`) on `main` (1 commit ahead of `origin/main` at `e5d0e12`, unpushed)  
**Mode:** Read-only technical audit — zero source files modified  
**Codebase size:** ~43,993 lines TypeScript/React/CSS (`src/`), ~3,867 lines Python (`python/reelx_worker/`), ~17,163 lines tests (`tests/`, 42 test files)  
**Requirements baseline:** [ReelX_Complete_SRS.md](ReelX_Complete_SRS.md) (untracked in repo root; repository source code treated as ground truth)

---

## 1. Executive Summary

ReelX is a **genuine, working, local-first Electron + React + TypeScript + Python + FFmpeg desktop AI video editor** — not a mock or prototype shell. Core engineering foundations (process isolation, canonical `schemaVersion: 1` project storage, token-gated RFC 9110 streaming, PySceneDetect + FFmpeg analysis, Whisper transcription, M14 AI providers with OS-encrypted Groq keys, candidate-constrained Auto Edit & Creative Stage 2 planning, multi-track timeline editing, undo/redo, FFmpeg `h264_nvenc`/`libx264` export with two-pass `loudnorm`, and 42 automated test suites) are real and substantive.

However, **ReelX is NOT yet a complete, publish-ready, studio-grade gym AI video editor.** The most critical gaps blocking a truly professional end-to-end product are:

1. **Concrete correctness bugs & race conditions:** Intermittent Windows `EPERM` write races across 5 unserialized JSON stores (`FootageUnderstandingStore`, `SceneUnderstandingStore`, `CreativePlanStore`, `AiEditPlanStore`, `EditingToolsStore`), `EditingToolsStore.ensureLoaded()` premature `loaded = true`, `speed.ramp` midpoint-only export vs claimed piecewise animation, `audioShiftByClipId` skipping separate audio tracks and breaking on split video clips, `projectStore.computeIsDirty()` ignoring `textOverlays`, `TimelinePreviewMonitor` master volume effect overwriting clip gain/fade, `ClipInspectorPanel` ghost effects (`color.grade`, `transform.crop_fit`) and unreachable tools (`transition.fade`, `speed.ramp`), `candidatePlanning.ts` `null === null` scene collapse bug in `1d58cb0`, duplicate unused-asset warnings, and `editorialMoments.ts` speech padding escaping anomaly-trimmed bounds.
2. **Preview ≠ Export:** `transition.fade` and `speed.ramp` are **completely ignored** in preview; HTML5 `<video>` caps audio gain at `1.0` (boosts up to `4.0×` are inaudible in preview); `gamma`, `vignette`, and `sharpen` are ignored in preview; preview `fontSize` uses a hardcoded `× 0.45` scale factor instead of canvas ratio; export hardcodes `xfade=transition=fade` for every crossfade.
3. **Major missing user workflows:** No **text/overlay creation or editing UI**, no **Whisper-to-subtitle/caption generation** (and no Hinglish mode or Devanagari font fallback), no **music-bed placement / speech ducking / beat-aligned cutting**, no **autosave / crash recovery**, no **target output duration** control, no **long-video (>30 min) adaptive VLM window scaling** (hardcoded `maxWindows: 8, framesPerWindow: 2`), no **replace-vs-append confirmation** in CreativeWorkflowPanel, and `validateCreativeDirections()` passes on reworded prose rather than structural diversity.
4. **Incomplete AI editorial quality:** On real 5-clip gym footage, Auto Edit produces technically valid, verified, non-overlapping exports, but still struggles with multi-asset exercise variety, scene ordering, and prompt-rule leaks prior to `1d58cb0` (and `1d58cb0` itself has not yet passed live 5× gym validation or a clean `npm test` run because `tests/creative-planning-m19-4.test.ts` hit the `fu-svc.json` `EPERM` race). `textSuggestions` is hardcoded to `[]` in candidate-constrained planning, so `motivational_quote` produces zero quotes.
5. **Stale packaging & docs:** `release/ReelX-0.1.0-x64-portable.exe` and `release/win-unpacked/ReelX.exe` were built on **2026-12-28** (before Phase 0, Phase 1, Phase 2A, and `1d58cb0`). `README.md`, `package.json`, `SettingsView.tsx`, and `src/shared/constants.ts` contain severely outdated milestone descriptions.

### Overall Classification Snapshot (20 Core Feature Areas)

| Classification | Count | Summary |
|---|---:|---|
| **COMPLETE** | 5 | Media Import & Probing, Content Format Registry, M14 AI Provider Architecture & Credential Security, M15 Legacy Edit Plan Pipeline, Local Token-Gated Media Streaming Protocol |
| **PARTIAL** | 12 | Project Persistence, Video/Audio/Scene/Frame Analysis, Speech Transcription, AI Footage Understanding, Creative Planning & Direction Diversity, Candidate-Constrained Auto Edit & Stage 2, Multi-Track Timeline Editing, Effects/Keyframes/Transitions, Text/Subtitles, Preview & Playback, FFmpeg Rendering & Export, UI/UX & Error/Security Hardening |
| **BROKEN** | 2 | `ClipInspectorPanel` Effect Management (`color.grade`, `transform.crop_fit` ghost effects; `transition.fade`, `speed.ramp` unreachable) & Concurrent Sidecar Persistence (`EPERM` race / premature `loaded = true`) |
| **MISSING** | 3 | Autosave & Crash Recovery, Music Bed / Speech Ducking / Beat-Aligned Cuts, Manual Text & Caption Editor UI (listed separately from partial AI-only ASS burning) |
| **UNVERIFIED** | 2 | Long-Video (>30 min) VLM Analysis & End-to-End Pipeline, Clean-Machine Windows Packaging (`dist:win` from `HEAD`) & Interactive Electron UI QA for `1d58cb0` |

> *Honest note:* Categories overlap across granular sub-features in Sections 4–7 and 19 below; no single inflated percentage is claimed.

---

## 2. Existing Project Architecture

```text
c:\Rishabh\ReelX
├── src/
│   ├── shared/            # Pure TypeScript domain models, Zod schemas, compilers (no Electron/Node IO)
│   │   ├── project.ts, projectMigrations.ts, media.ts, schemas.ts, constants.ts, ipc.ts
│   │   ├── timeline.ts, timelinePlayback.ts, preview.ts, transcript.ts
│   │   ├── editingTools.ts, effectStack.ts, textOverlays.ts, export.ts
│   │   ├── analysis.ts, sceneUnderstanding.ts, footageUnderstanding.ts, editorialMoments.ts
│   │   ├── contentFormats.ts, creativeEditPlan.ts, candidatePlanning.ts, creativeTimelineDraft.ts
│   │   └── editPlan.ts, timelineDraft.ts  (M15 legacy — still actively mounted in UI)
│   ├── main/              # Electron main process, IPC handlers, disk/subprocess services
│   │   ├── index.ts, window.ts
│   │   ├── ipc/{index,validation,app,window,project,media,export,editingTools,analysis,ai}Handlers.ts
│   │   └── services/
│   │       ├── security.ts, fileUtils.ts, logger.ts, diagnostics.ts, pythonLocator.ts, concurrency.ts
│   │       ├── projectService.ts, recentProjectsStore.ts, mediaAnalysis.ts, mediaProtocol.ts
│   │       ├── thumbnailService.ts, mediaDataset.ts, editingToolsStore.ts, exportService.ts
│   │       ├── analysisCache.ts, analysisJobQueue.ts, workerService.ts, whisperModelService.ts
│   │       ├── footageUnderstandingService.ts, footageUnderstandingStore.ts
│   │       └── ai/{aiProviderService,ollamaProvider,groqProvider,credentialStore,settingsStore,
│   │               sceneUnderstandingService,sceneUnderstandingStore,creativePlanService,
│   │               creativePlanStore,creativeTimelineDraftService,editPlanService,editPlanStore,
│   │               editPlanContextBuilder,timelineDraftService}.ts
│   ├── preload/           # Sandbox-safe CommonJS contextBridge exposing typed window.reelx
│   └── renderer/src/      # React 19 + Tailwind v4 + Zustand UI
│       ├── views/{HomeView,EditorShellView,SettingsView}.tsx
│       ├── store/{projectStore,timelineStore,mediaStore}.ts
│       ├── lib/{bridge,projectActions,mediaActions,timelineActions,editingToolsActions,
│       │        autoEditActions,creativeWorkflow,frameThumbCache,streamCache}.ts
│       └── components/{preview,timeline,inspector,media,analysis,export,settings,modals,ui}/
├── python/reelx_worker/   # Dedicated stdin/stdout JSONL v1 subprocess (no HTTP server)
│   ├── main.py, protocol.py, handlers.py, capabilities.py
│   ├── scene_detection.py, visual_analysis.py, audio_intelligence.py, transcription.py
│   ├── requirements.txt   # Pinned Python 3.12 runtime deps
│   └── requirements-optional.txt (stale)
├── tests/                 # 42 Vitest test files (unit + real FFmpeg/Whisper/Ollama integration)
└── release/               # Stale 2026-12-28 Windows portable + unpacked build
```

**Architectural strengths preserved:** Strict process isolation (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), canonical `.reelx.json` `schemaVersion: 1`, integer microseconds (`Us`), rational frame rates (`fpsNumerator`/`fpsDenominator`), Zod validation on every IPC handler, opaque 128-bit streaming tokens, `shell: false` on all 12 `spawn()` calls, pure deterministic timeline/export compilers, and separate sidecar stores (`editing-tools.json`, `creative-edit-plans.json`, `ai-edit-plans.json`, `scene-understanding.json`, `footage-understanding.json`).

---

## 3. Technology Stack & Verified Runtime Environment

| Layer | Technology / Version | Verified on Host (2026-12-31) |
|---|---|---|
| Desktop shell | Electron `^45.8.2`, `electron-vite ^6.0.0`, `electron-builder ^26.18.0` | Build passes (`out/main`, `out/preload`, `out/renderer`) |
| Frontend | React `^19.3.1`, Tailwind CSS `^4.3.5`, `lucide-react ^1.96.0`, Zustand `^5.1.1` | Build passes |
| Language & validation | TypeScript `^7.1.2` (`strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`), Zod `^4.6.7` | `npm run typecheck` EXIT 0 |
| Testing | Vitest `^5.1.2` (`fileParallelism: false`) | 42 test files (`229` tests at `1d58cb0`) |
| Media engine | FFmpeg / FFprobe `9.0.2-full_build-www.gyan.dev` (on `PATH`) | `h264_nvenc`, `libx264`, `libx264rgb`, `aac` verified |
| Python worker | Python `3.12.10` | `scenedetect 0.7.4`, `opencv-python-headless 5.1.0`, `numpy 2.5.5`, `faster-whisper 1.2.1`, `ctranslate2 4.9.1` |
| GPU / CUDA | RTX 3050 Laptop (4 GB VRAM), 16 GB RAM | `h264_nvenc`/`h264_cuvid` work; **`cublas64_12.dll` missing** so Whisper `auto` falls back to CPU `int8` |
| Local AI | Ollama (`http://127.0.0.1:11434`) | Installed: `gemma3:4b` (3.4 GB), `qwen3:4b` (2.5 GB), `qwen3-vl:4b-instruct` (3.3 GB), `ornith-1.5:9b` (6.6 GB) |
| Remote AI (optional) | `groq-sdk ^1.6.0` | OS-encrypted key storage via Electron `safeStorage` |

---

## 4. Completed and Verified Features (`COMPLETE`)

| Feature | Status | Key Files | Evidence & Details |
|---|---|---|---|
| **Media Import, Probing & Rotation** | **COMPLETE** | [src/main/services/mediaAnalysis.ts](src/main/services/mediaAnalysis.ts), [src/shared/media.ts](src/shared/media.ts) | FFprobe JSON inspection (ignores extension alone), excludes `attached_pic`, handles 0-byte/corrupt media, concurrency 3, 15s timeout, extracts Display Matrix / `tags.rotate` in `probeDetailedMediaMetadata`. Original files never modified. *(Minor note: rotation/DAR/SAR are not stored in canonical `MediaAssetSchema` v1.)* |
| **Token-Gated Local Streaming Protocol** | **COMPLETE** | [src/main/services/mediaProtocol.ts](src/main/services/mediaProtocol.ts), [src/main/index.ts](src/main/index.ts) | `reelx-media://asset/<32-hex-token>`, opaque allowlist, RFC 9110 `206`/`416` Byte-Range streaming via Node read streams (no full-file RAM buffering), `GET`/`HEAD` only, `Cache-Control: no-store`. Covered by `tests/media-protocol.test.ts`. |
| **M14 AI Provider Architecture & Secrets** | **COMPLETE** | [src/main/services/ai/aiProviderService.ts](src/main/services/ai/aiProviderService.ts), [ollamaProvider.ts](src/main/services/ai/ollamaProvider.ts), [groqProvider.ts](src/main/services/ai/groqProvider.ts), [credentialStore.ts](src/main/services/ai/credentialStore.ts) | Provider-independent abstraction, Qwen3 `think: false`, native Ollama JSON Schema (`format`), explicit recoverable-only fallback locking, `safeStorage` encrypted Groq key (refuses plaintext fallback), secret redaction, `AbortController` cancellation. *(Note: `groqProvider.ts:352` sends `json_object`, ignoring `request.jsonSchema`.)* |
| **Content Format Registry** | **COMPLETE** | [src/shared/contentFormats.ts](src/shared/contentFormats.ts) | 7 strict Zod-validated formats (`gym_vlog`, `physique_flex`, `motivational_quote`, `workout_montage`, `transformation`, `fitness_educational`, `custom`), extensible runtime registration, no gym-specific conditionals in compiler. |
| **M15 Legacy AI Edit Plan Pipeline** | **COMPLETE** | [editPlanService.ts](src/main/services/ai/editPlanService.ts), [timelineDraftService.ts](src/main/services/ai/timelineDraftService.ts), [EditPlanPanel.tsx](src/renderer/src/components/analysis/EditPlanPanel.tsx) | Still **fully wired and active** alongside M19.4+ inside `AnalysisDialog.tsx` (`Edit Plan` tab), persisted in `ai-edit-plans.json`. Covered by `edit-plan-m15.test.ts` and `timeline-draft-m16.test.ts`. *(Consider clarifying/consolidating UX with M19.4+ later without breaking legacy plans.)* |

---

## 5. Partially Implemented Features (`PARTIAL`)

| Feature | Status | Key Files | What Works | What Remains Incomplete |
|---|---|---|---|---|
| **Project Management & Persistence** | **PARTIAL** | [project.ts](src/shared/project.ts), [projectService.ts](src/main/services/projectService.ts), [recentProjectsStore.ts](src/main/services/recentProjectsStore.ts), [mediaHandlers.ts](src/main/ipc/mediaHandlers.ts) | Create/Open/Save/Save As, `schemaVersion: 1`, integer `Us`, rational FPS, overwrite refusal for non-ReelX files, recent projects list, Save As `assignNewProjectId: true` sidecar isolation, missing-media check & relink (missing assets only). | **No autosave/crash recovery**; no atomic-write mutex/Windows retry; `projectStore.computeIsDirty()` excludes `textOverlays`; cannot relink healthy assets or batch-relink missing assets; `lockedTrackIds`/`soloTrackIds`/`markers` not persisted. |
| **Video, Scene, Frame & Audio Analysis** | **PARTIAL** | [scene_detection.py](python/reelx_worker/scene_detection.py), [visual_analysis.py](python/reelx_worker/visual_analysis.py), [audio_intelligence.py](python/reelx_worker/audio_intelligence.py), [analysisCache.ts](src/main/services/analysisCache.ts), [analysisJobQueue.ts](src/main/services/analysisJobQueue.ts) | Real PySceneDetect (`h264_cuvid` / `libdav1d` / `sw`), single-pass `ffmpeg-select` (`>=12` scenes) and `-ss` fallback (`<12` scenes), 2 Hz 64×36 `activityCurve` (capped `<=600` samples), perceptual dHash dedupe, single-pass FFmpeg `silencedetect` + `ebur128` + `astats`, NumPy FFT autocorrelation BPM/beat grid (honest `null` on silence/ambient), duration-scaled timeouts, restart `INTERRUPTED` recovery, `EPIPE`-hardened `workerService.ts`. | `audio_intelligence.py:150,400` hardcodes `"ffmpeg"` instead of `args.get("ffmpegPath")`; `_analyze_rhythm_numpy` `finally` doesn't terminate `proc` on non-cancel exceptions; standalone `silence_detection` / `keyframe_extraction` return `NOT_IMPLEMENTED`; `requirements-optional.txt` is stale; long (>30 min) video VLM windowing is capped at 8/12 windows. |
| **Speech Transcription (Whisper)** | **PARTIAL** | [transcription.py](python/reelx_worker/transcription.py), [whisperModelService.ts](src/main/services/whisperModelService.ts), [TranscriptPanel.tsx](src/renderer/src/components/analysis/TranscriptPanel.tsx) | Chunked 10-min 16 kHz mono WAVs with 4s overlap, cleanup, multilingual `faster-whisper` (`tiny`/`base`/`small`/`medium`), `auto`/`en`/`hi` language modes, CUDA DLL pre-check + `_CUDA_POISONED` + CPU `int8` fallback, Transcript viewer/search/seek. | **No Hinglish / code-switching mode or `initial_prompt`**; `detected_language` sampled only on chunk 0 (`transcription.py:632-635`); **`cublas64_12.dll` not installed** on host (CPU fallback works); **no transcript→caption generation**. |
| **AI Footage Understanding & Editorial Moments** | **PARTIAL** | [sceneUnderstandingService.ts](src/main/services/ai/sceneUnderstandingService.ts), [footageUnderstanding.ts](src/shared/footageUnderstanding.ts), [editorialMoments.ts](src/shared/editorialMoments.ts) | Real `qwen3-vl:4b-instruct` observations with `observedFacts` vs `modelInterpretation`, dHash repetitive scene grouping, stale detection, composite quality scoring, scene-boundary & moment provenance validation (`M19.10`), anomaly trimming (`activityCurve` + silence). | `creativeWorkflow.ts:227-231` hardcodes `maxWindows: 8, framesPerWindow: 2` (`16` frames max even for a 48-min video!); inconsistent `maxWindows: 12` in `MediaIntelligenceOverviewPanel.tsx:266-274`; **`gymContentDetected` uses `.some(true)`** (one true segment marks whole project gym); **`buildSpeechMoments` clamps padding to `segment.startUs/endUs` instead of `cleanStartUs/cleanEndUs` and doesn't clamp adjacent speech groups against each other** (`editorialMoments.ts:294-296`). |
| **Creative Planning & Direction Diversity** | **PARTIAL** | [creativeEditPlan.ts](src/shared/creativeEditPlan.ts), [creativePlanService.ts](src/main/services/ai/creativePlanService.ts) | Stage 1 directions (`proposeCreativeDirections`), Stage 2 candidate-constrained execution, non-gym format contradiction check, story-role ordering, transition adjacency, duration-vs-prose checks, serial `gpuQueue`, real cancellation/retry. | **`validateCreativeDirections()` (`creativeEditPlan.ts:540-566`) passes on reworded prose**; live `qwen3:4b` often returns near-duplicate `gym_vlog` directions; **no target output duration** (`2 to 5` shots hardcoded in prompt); `MAX_CONTEXT_CHARS = 5_200` truncates brief; **rule 9 (`creativePlanService.ts:718,964`) still asks model to write `warnings` even though `1d58cb0` drops them**; **`buildAutoCandidateSelectionJsonSchema` omits optional capability fields** present in Zod. |
| **Candidate-Constrained Auto Edit & Stage 2** | **PARTIAL** | [candidatePlanning.ts](src/shared/candidatePlanning.ts), [creativePlanService.ts](src/main/services/ai/creativePlanService.ts), [creativeTimelineDraft.ts](src/shared/creativeTimelineDraft.ts) | Dynamic `candidateId` enum JSON Schema + strict `.strict()` Zod; rejects unknown/duplicate IDs, injected timestamps/assetIds, string effect params, overlapping ranges, `< minShotUs`, blur/walk-away `hook`/`ending`, and `<= 50%` exercise duration for `gym_vlog`/`workout_montage`. Temporal bucketing & asset round-robin for Auto Edit. Commit `1d58cb0` prunes overlaps, favours exercise variety, and generates code-only warnings. | **`1d58cb0` edge bug (`candidatePlanning.ts:448`):** `null === null` collapses all scene-less exercise moments to 1 slice; **duplicate unused-asset warnings** (`creativeEditPlan.ts:697-705` matches `assetId` while `codeWarnings` emits `fileName`); **`textSuggestions` hardcoded `[]`** (`candidatePlanning.ts:1013` — breaks `motivational_quote`); **Stage 2 doesn't filter `> maxEligibleUs`** during catalog build; `validateCreativeTimelineDraftApply` skips comparing `proposedTextOverlays`; `placementMode` defaults to `'append'` with no confirm modal in `CreativeWorkflowPanel`; `1d58cb0` live 5× gym run not yet executed. |
| **Multi-Track Timeline Editing** | **PARTIAL** | [TimelinePanel.tsx](src/renderer/src/components/timeline/TimelinePanel.tsx), [timelineActions.ts](src/renderer/src/lib/timelineActions.ts), [projectStore.ts](src/renderer/src/store/projectStore.ts), [timelineStore.ts](src/renderer/src/store/timelineStore.ts) | Add/rename/reorder/delete tracks, hide/mute/solo/lock, multi-select (`Ctrl`/`Shift`/`Ctrl+A`), batch drag, trim, split (with effect/keyframe inheritance), copy/cut/paste/duplicate/swap, insert/overwrite/lift/ripple delete, snapping, cursor-centered zoom, fit, markers, horizontal virtualization, real FFmpeg filmstrips, 60-step undo/redo across `tracks`+`clipEffects`+`textOverlays`, slider undo coalescing. | **`dragover` compatibility check broken** (`TimelinePanel.tsx:492-502` calls `getData()`, always `""` in Chromium); **short clips (`<28px`) hide trim handles** (keyboard/Inspector only); **`lockedTrackIds`, `soloTrackIds`, `markers` are session-only**; **solo mutates canonical `track.muted`** (saving while soloed permanently mutes other tracks); `appliedDraftKeys` duplicate-apply guard is memory-only. |
| **Effects, Keyframes & Transitions** | **PARTIAL** | [editingTools.ts](src/shared/editingTools.ts), [effectStack.ts](src/shared/effectStack.ts), [export.ts](src/shared/export.ts) | 8 registered tools (`audio.gain`, `audio.fade`, `color.basic`, `color.grade`, `transform.opacity`, `transform.crop_fit`, `transition.fade`, `speed.ramp`), 5 easing curves, real FFmpeg animated expressions for `audio.gain`, `color.basic`, `transform.opacity`, `transform.crop_fit`. | **`speed.ramp` is NOT piecewise-animated on export** (midpoint scalar only, doesn't update duration); **`export.ts:675` hardcodes `xfade=transition=fade`** (no distinct wipe/slide/dissolve); **keyframe & preset actions have zero UI** (`editingToolsActions.ts:132-160`). |
| **Text Overlays & Subtitles (Backend)** | **PARTIAL** | [textOverlays.ts](src/shared/textOverlays.ts), [exportService.ts](src/main/services/exportService.ts) | ASS generation with UTF-8 file staging, `sanitizeAssText` override escaping, preview opacity fade, export burning via `libass`. | **No user UI to add/edit/delete text or generate captions from Whisper**; **no Hindi/Devanagari/Hinglish font detection/fallback**; `escapeAssFilterPath` omits `[`, `]`, `;`, `,`; preview uses hardcoded `fontSize * 0.45`; `projectStore.computeIsDirty()` ignores `textOverlays`. |
| **Preview & Playback** | **PARTIAL** | [TimelinePreviewMonitor.tsx](src/renderer/src/components/preview/TimelinePreviewMonitor.tsx), [VideoPreviewMonitor.tsx](src/renderer/src/components/preview/VideoPreviewMonitor.tsx), [timelinePlayback.ts](src/shared/timelinePlayback.ts) | Real timeline-clock playback (decoupled from clip selection), multi-clip sequencing, gaps, loop toggle, stop at end, single-track top-most video wins, Source monitor seek/frame-step/speed. | **`transition.fade` & `speed.ramp` completely ignored** in preview; HTML5 caps audio gain at `1.0` (no Web Audio `GainNode`); **master `[volume, isMuted]` `useEffect` (`lines 490-499`) wipes out clip gain/fade**; `gamma`/`vignette`/`sharpen` ignored; non-loop stop resets playhead to `0` (cannot stay at end frame); Source monitor doesn't play audio or preview images. |
| **FFmpeg Rendering & Export** | **PARTIAL** | [exportService.ts](src/main/services/exportService.ts), [export.ts](src/shared/export.ts), [ExportDialog.tsx](src/renderer/src/components/export/ExportDialog.tsx) | Real FFmpeg pipeline, `concat → xfade` `settb=AVTB,fps=...,format=yuv420p` timebase fix, `anullsrc` baseline, `amix` + optional two-pass `loudnorm` + `alimiter`, NVENC support, progress/ETA/cancel/temp cleanup, overwrite confirmation, atomic `.partial.mp4` rename. | **Hardcodes `transition=fade`**; **`audioShiftByClipId` shifts only `video-embedded` audio and breaks on split video clips**; **NVENC-only export fails when `libx264` is missing and `preferNvenc` is false** (and no runtime fallback if NVENC fails when `preferNvenc` is true); `loudnorm` failure silently skips with no user warning; post-export verification skips black frames, silence/clipping, missing audio, resolution, and FPS; `ExportDialog` lacks container/codec/range/audio-only/burn-in toggle/"Open Folder". |
| **UI/UX & Security Hardening** | **PARTIAL** | [security.ts](src/main/services/security.ts), [mediaHandlers.ts](src/main/ipc/mediaHandlers.ts), [SettingsView.tsx](src/renderer/src/views/SettingsView.tsx), [CreativeWorkflowPanel.tsx](src/renderer/src/components/analysis/CreativeWorkflowPanel.tsx) | Strong Electron baseline (`contextIsolation`, `sandbox`, CSP, `shell: false`, Zod IPC, `safeStorage`). No dead buttons across UI. Real cancel/retry/progress in AI workflows. | **Security gaps:** `get-thumbnail` / `get-frame-thumbnail` and `startExport` skip `mediaStreamRegistry.isAuthorizedPath()`; `isTrustedRendererUrl` allows any `file://` URL in prod. **UI bugs/staleness:** `CreativeWorkflowPanel` `"Clear"` button immediately re-selects all assets, lacks apply confirmation & `requestFocusRange()`; stale milestone copy in `SettingsView.tsx:297-308`, `constants.ts:6-8`, `HomeView.tsx:365-374`, `VideoPreviewMonitor.tsx:410,421`, `TranscriptPanel.tsx:744`, and `README.md`. |

---

## 6. Missing Features (`MISSING`)

1. **Autosave & Crash Recovery:** Zero project autosave, periodic recovery snapshot, or crash-recovery prompt exists in `src/main/` or `src/renderer/`. Only the native unsaved-changes close guard protects user edits.
2. **Music Bed, Auto-Ducking & Beat-Aligned Cutting:** Users can drag generic audio onto an audio track manually, but there is no music-track import role, AI music-bed placement, speech-triggered ducking, or cut-to-beat alignment (`beatTimestampsUs` is computed by Python and never consumed by the planner or timeline compiler).
3. **Manual Text Overlay & Caption Editor UI:** No UI to add, edit, move, style, toggle, or delete text overlays, nor to convert Whisper transcript segments into editable captions (Hindi/English/Hinglish), nor SRT/ASS import/export.
4. **Keyframe & Preset Editor UI:** `addOrUpdateClipKeyframe`, `removeClipKeyframe`, `applyPresetToClipEffect`, and preset CRUD exist in `editingToolsActions.ts` and IPC, with zero UI controls.
5. **Target Output Duration Control:** Neither Auto Edit nor Creative Edit lets users specify target length (e.g., 15s / 30s / 60s); prompts hardcode `2 to 5` shots.
6. **Hinglish / Code-Switched Transcription & Devanagari Font Fallback:** `TranscriptionLanguageSchema` only supports `auto`, `en`, `hi` (no Hinglish prompt/config); `textOverlays.ts` defines no Devanagari font fallback.
7. **Multi-Layer Video Compositing / Blend Modes:** Single winning visual layer only in both preview and export.
8. **Distinct Transition Types (wipe, slide, dissolve, zoom):** Export hardcodes `xfade=transition=fade`.
9. **Export Enhancements:** No range/in-out export, audio-only export, codec/container picker, manual CRF/bitrate override, overlay burn-in toggle, or post-export "Reveal in Explorer".
10. **Bundled FFmpeg/Python Runtime or First-Run Setup Wizard:** App expects user-installed `ffmpeg`/`ffprobe` on `PATH` and Python 3.12 with `requirements.txt` packages installed globally.

---

## 7. Broken Features and Bugs (`BROKEN` & Concrete Defects)

| # | Severity | Location | Exact Bug |
|---|---|---|---|
| B1 | **HIGH** | [ClipInspectorPanel.tsx:249-270](src/renderer/src/components/timeline/ClipInspectorPanel.tsx) | **Ghost effects & unreachable tools:** `color.grade` and `transform.crop_fit` have add buttons that mutate `clipEffects` and dirty the project, but the card filter strictly allows only `color.basic`, `transform.opacity`, `audio.gain`, `audio.fade` — users cannot edit/remove them. `transition.fade` and `speed.ramp` have neither add buttons nor cards. |
| B2 | **HIGH** | [editingToolsStore.ts:63](src/main/services/editingToolsStore.ts) | **Premature `loaded = true`:** `ensureLoaded()` sets `this.loaded = true` *before* `await fs.readFile(...)`, so concurrent callers read empty `this.data`. |
| B3 | **HIGH** | [fileUtils.ts:147](src/main/services/fileUtils.ts), [footageUnderstandingStore.ts:72](src/main/services/footageUnderstandingStore.ts), [projectActions.ts:164-174,224-234](src/renderer/src/lib/projectActions.ts) | **Concurrent `atomicWriteJson` Windows `EPERM` race:** `fs.rename` has no retry/backoff and no mutex. `FootageUnderstandingStore`, `SceneUnderstandingStore`, `CreativePlanStore`, `AiEditPlanStore`, and `EditingToolsStore` lack write queues. **Reproduced live in `npm test` at `1d58cb0` (`tests/creative-planning-m19-4.test.ts` failed with `IpcAppError: Permission denied` on `fu-svc.json`).** |
| B4 | **HIGH** | [TimelinePreviewMonitor.tsx](src/renderer/src/components/preview/TimelinePreviewMonitor.tsx), [editingTools.ts:461](src/shared/editingTools.ts) | **`transition.fade` & `speed.ramp` not previewed** (contradicting tool descriptor claim); preview duration differs from exported crossfade duration (`21.58s` vs `21.18s` on Phase 1 gym edit). |
| B5 | **HIGH** | [editingTools.ts:536](src/shared/editingTools.ts), [export.ts:624-627,709-712](src/shared/export.ts) | **`speed.ramp` export misrepresentation:** Descriptor claims piecewise `setpts + atempo` export, but compiler samples a single midpoint scalar and never updates `seg.durationUs` / `totalDurationUs`. |
| B6 | **HIGH** | [export.ts:698-715,747](src/shared/export.ts) | **Audio shift bug with `xfade`:** `audioShiftByClipId` shifts only `video-embedded` audio (leaving separate audio tracks desynced across crossfades) and overwrites entries when one video clip is split across multiple visual segments. |
| B7 | **MEDIUM** | [TimelinePreviewMonitor.tsx:490-499](src/renderer/src/components/preview/TimelinePreviewMonitor.tsx) | Master `[volume, isMuted]` `useEffect` directly sets `element.volume = isMuted ? 0 : volume`, wiping out per-clip `audio.gain` and `audio.fade` until the next `syncAtTime`. |
| B8 | **MEDIUM** | [projectStore.ts:119-127](src/renderer/src/store/projectStore.ts) | `computeIsDirty()` ignores `textOverlays` — changing/removing overlays alone never marks the project dirty. |
| B9 | **MEDIUM** | [candidatePlanning.ts:448](src/shared/candidatePlanning.ts) | **`1d58cb0` `null === null` bug:** When checking `k.moment.sceneId === row.moment.sceneId`, assets without scene detection collapse all exercise moments to a single candidate slice. |
| B10 | **MEDIUM** | [creativeEditPlan.ts:697-705](src/shared/creativeEditPlan.ts), [candidatePlanning.ts:989-1000](src/shared/candidatePlanning.ts) | **Duplicate unused-asset warnings:** `1d58cb0` `codeWarnings` uses `fileName`, while `validateCreativeEditPlanSemantics` checks `.includes(entry.assetId)` — emitting two warnings per excluded asset. |
| B11 | **MEDIUM** | [editorialMoments.ts:294-296](src/shared/editorialMoments.ts) | **Speech padding escapes anomaly trim & overlaps neighbors:** `buildSpeechMoments` clamps padding to `segment.startUs/endUs` rather than `cleanStartUs/cleanEndUs` and doesn't clamp adjacent utterance groups separated by `< 300ms`. |
| B12 | **MEDIUM** | [exportService.ts:395-402,788](src/main/services/exportService.ts) | **NVENC-only export bug:** If `libx264` is missing and `preferNvenc` is false, throws `TOOL_UNAVAILABLE` even when `h264_nvenc` is present. |
| B13 | **MEDIUM** | [mediaHandlers.ts:140-152](src/main/ipc/mediaHandlers.ts), [exportService.ts:413-425](src/main/services/exportService.ts) | Missing `mediaStreamRegistry.isAuthorizedPath(...)` checks on thumbnail extraction and export input paths. |
| B14 | **MEDIUM** | [TimelinePanel.tsx:492-502](src/renderer/src/components/timeline/TimelinePanel.tsx) | `handleTrackDragOver` calls `dataTransfer.getData()`, which always returns `""` during `dragover` in Chromium — compatibility check fails until drop. |
| B15 | **MEDIUM** | [timelineActions.ts:103-138](src/renderer/src/lib/timelineActions.ts) | Solo mutates canonical `track.muted` and dirties the project; saving while soloed permanently mutes other tracks on reopen. |
| B16 | **LOW** | [audio_intelligence.py:150,207-209,400](python/reelx_worker/audio_intelligence.py) | Hardcodes `"ffmpeg"` instead of `args.get("ffmpegPath")`; `_analyze_rhythm_numpy` `finally` closes `stdout` without terminating `proc` on non-cancel errors. |
| B17 | **LOW** | [CreativeWorkflowPanel.tsx:167-175](src/renderer/src/components/analysis/CreativeWorkflowPanel.tsx) | Clicking `"Clear"` on selected assets triggers `useEffect` that immediately re-selects all video assets. |
| B18 | **LOW** | [candidatePlanning.ts:701-705](src/shared/candidatePlanning.ts), [creativePlanService.ts:718,964](src/main/services/ai/creativePlanService.ts) | `buildAutoCandidateSelectionJsonSchema` omits optional capability fields defined in Zod; Rule 9 still tells model to write `warnings` that `1d58cb0` discards. |
| B19 | **LOW** | [SettingsView.tsx:297-308](src/renderer/src/views/SettingsView.tsx), [constants.ts:6-8](src/shared/constants.ts), [README.md](README.md), [package.json:5](package.json) | Stale "not implemented yet (M15+)" / Phase 1 descriptions contradicting implemented codebase. |

---

## 8. AI Intelligence Assessment

- **What is genuinely strong:** Zero hardcoded mock plans; real local `qwen3-vl:4b-instruct` visual analysis separating `observedFacts` from `modelInterpretation`; real `qwen3:4b` structured JSON (`think: false` + native JSON Schema grammar); candidate-constrained selection eliminating invented `assetId`/`sceneId`/`momentId`/timestamps; strict scene-boundary and provenance validation; non-gym contradiction guard (`gymContentDetected: false` forbids fitness formats).
- **What is still weak on a 4B local model:**
  - **Stage 1 creative diversity:** On real gym footage, `qwen3:4b` repeatedly returned two near-identical `gym_vlog` directions centered on `gym_intro`.
  - **Multi-asset editorial judgment:** Before `1d58cb0`, Auto Edit clustered 3–4 shots from `gym_intro` / `gym_shoulder_press`, leaving `gym_lateral_raises`, `gym_cable_work`, and `gym_ab_crunches` unused.
  - **Chronological / narrative flow:** Auto Edit occasionally placed `22.83–24.97s` (gym floor) before `11.97–17.97s` (plain wall) and echoed internal rules into `warnings` (`1d58cb0` replaces model warnings with code-only warnings).
  - **Rule-of-one roll-up (`gymContentDetected`):** A single segment marked `isGymContent: true` marks the entire asset and project gym.
  - **Long-footage blind spot:** `maxWindows: 8, framesPerWindow: 2` analyzes at most 16 frames of a 48-minute video — missing most of the content.
  - **No `textSuggestions` in candidate-constrained mode:** Hardcoded `[]` disables AI quotes/titles for `motivational_quote`.

---

## 9. Media Analysis Assessment

- **Verified working (real media):** PySceneDetect with `h264_cuvid` (`871.79 fps` on 16-scene QA fixture with `ffmpeg-select:h264_cuvid`), 2 Hz 64×36 `activityCurve`, dHash dedupe, single-pass FFmpeg `silencedetect` (`[2.000-4.000],[5.500-6.500]` exact on ground-truth fixture), `ebur128` + `astats`, NumPy FFT BPM (`119.99 BPM`, `conf=0.931` on 120 BPM click track; honest `null` on silence and ambient drone), chunked `faster-whisper` with CPU `int8` fallback.
- **Defects & gaps:**
  - `audio_intelligence.py` ignores `args.get("ffmpegPath")` and lacks `proc.terminate()` on non-cancel exceptions.
  - `transcription.py` lacks Hinglish mode / `initial_prompt` and only captures language from chunk 0.
  - `cublas64_12.dll` is absent on this Windows host (explicit `cuda` mode fails with clear message; `auto` falls back to CPU).
  - Standalone `silence_detection` / `keyframe_extraction` return `NOT_IMPLEMENTED` (intentional bundling inside `audio_analysis` / `scene_detection`).
  - `gym-userdata` cached `su.json` predates `visual_analysis` v1.1.0 (`activityCurve`), causing stale `contextCategories: ['unknown']` in cached `fu.json` until fresh re-analysis is run.

---

## 10. Creative Planning Assessment

- **Strengths:** Candidate-constrained Stage 2 and Auto Edit, deterministic materialization (`sh_0001..`), dynamic per-request JSON Schema `enum`, Phase 2A hard rules (zero overlap, exact `minShotUs`, blur/walk-away hook/ending ban, >50% exercise majority), deterministic `pacingSummary`/`roleSummary`/`assetCoverage`, bounded retries, stale-plan & revision checks.
- **Gaps:**
  - `validateCreativeDirections()` passes on reworded prose (`creativeEditPlan.ts:540-566`).
  - No `targetDurationUs` parameter; prompts hardcode `2 to 5` shots.
  - `MAX_CONTEXT_CHARS = 5_200` truncates large multi-clip briefs.
  - `rhythmByAsset` / `beatTimestampsUs` never reach candidate planning or compilation.
  - `textSuggestions` hardcoded `[]`.
  - Stage 2 doesn't exclude `> maxEligibleUs` candidates from its catalog (unlike Auto Edit).
  - `1d58cb0` `null === null` bug on scene-less assets and duplicate unused-asset warnings.
  - Parallel M15 (`EditPlanPanel`) and M19.4+ (`CreativeWorkflowPanel`) create UX duplication.

---

## 11. Editing Engine Assessment

- Canonical `TimelineClip` and `Track` (`schemaVersion: 1`) are rock-solid and consistently reused across manual edits, M15, M16, M17, M18, M19.5, preview, and export.
- Pure, immutable, deterministic effect-stack engine (`effectStack.ts`) with split inheritance and slider undo coalescing works well and is thoroughly unit-tested.
- Gaps: `speed.ramp` midpoint-only export; missing `color.grade`/`transform.crop_fit`/`transition.fade`/`speed.ramp` cards in `ClipInspectorPanel`; zero UI for keyframes or presets; `projectStore.computeIsDirty()` excludes `textOverlays`; solo mutates canonical `track.muted`; `lockedTrackIds`/`soloTrackIds`/`markers` don't persist across project reopen.

---

## 12. Timeline and Preview Assessment

- Timeline editing (`TimelinePanel.tsx`) is genuinely capable (multi-track, multi-select, batch drag, trim, split, copy/cut/paste/duplicate/swap, insert/overwrite/lift/ripple delete, snapping, cursor-centered zoom, virtualization, FFmpeg filmstrips, 60-step undo/redo).
- **Preview parity is the weakest link in the editor UX:**
  - `transition.fade`: **ignored** (export applies `xfade`).
  - `speed.ramp`: **ignored** (export applies constant midpoint scalar).
  - `audio.gain > 1.0`: **capped at `1.0`** in HTML5 preview (export boosts up to `4.0×`).
  - Master volume/mute `useEffect` temporarily overwrites clip gain/fade.
  - `color.basic` `gamma`, `color.grade` `vignette` & `sharpen`: **ignored** in preview.
  - `textOverlays` `fontSize`: hardcoded `× 0.45` scale instead of canvas-to-container ratio.
  - Non-loop playback resets playhead to `0` instead of stopping at end frame.
  - `dragover` MIME check always sees empty string in Chromium.
  - Short clips (`< 28px`) hide trim handles (keyboard/Inspector still work).

---

## 13. Rendering and Export Assessment

- Real, fast, reliable FFmpeg export (`h264_nvenc` verified at ~3–6s for 8–25s 1080p30 edits; `0` black events and clean two-pass `loudnorm` `-18.0 to -18.3 dB` mean / `-0.6 to -0.9 dB` max on real gym exports; A/V delta `0.25–17 ms`).
- Remaining defects:
  1. `export.ts:675` hardcodes `transition=fade` for all crossfades.
  2. `speed.ramp` samples one midpoint scalar and ignores duration change.
  3. `audioShiftByClipId` ignores separate `audio-track` clips and overwrites on split video clips.
  4. `exportService.ts:395-402` blocks NVENC-only export when `libx264` is absent and `preferNvenc` is false (and lacks runtime fallback if NVENC fails when `preferNvenc` is true).
  5. `loudnorm` measurement pass timeout/failure silently disables normalization without warning.
  6. Post-export verification checks only non-zero bytes + FFprobe `video` + `durationUs > 0` (no black-frame, silence, clipping, missing-audio, resolution, or FPS check).
  7. `escapeAssFilterPath` omits `[`, `]`, `;`, `,`; no Devanagari/Hindi font fallback.
  8. `ExportDialog.tsx` lacks range export, audio-only, codec/container picker, manual CRF, overlay toggle, and "Open Output Folder".

---

## 14. UI/UX Functional Assessment

- **Honest wiring:** Zero fake/dead buttons across Home, Editor, Media Bin, Analysis, Creative Workflow, Settings, and Export. Real `AbortController` cancel, honest stage progress, and error banners throughout.
- **Serious UX gaps:**
  - `ClipInspectorPanel` hides newly added `color.grade` and `transform.crop_fit` cards (**ghost effects**) and hides `transition.fade` / `speed.ramp` completely.
  - Zero UI for manual text overlays, captions, keyframes, presets, or music beds.
  - `CreativeWorkflowPanel` defaults to `'append'` with **no collision warning or replace confirmation** (unlike `EditPlanPanel`), does not focus newly applied clips (`requestFocusRange()`), and `"Clear"` re-selects all assets immediately.
  - Missing-media `Relink` appears only when `isMissing === true` (no manual relink of healthy assets, no batch relink banner).
  - Stale milestone text across `SettingsView.tsx`, `HomeView.tsx`, `VideoPreviewMonitor.tsx`, `TranscriptPanel.tsx`, and `constants.ts`.
  - No `Settings` / `Export` / `Editor` notice explaining that preview gain is capped at `1.0×` or that transitions are export-only.

---

## 15. Testing and Verification Results (Actually Run)

| Command / Check | Result | Exact Details |
|---|---|---|
| `npm run typecheck` (at `1d58cb0`, 2026-12-31) | **PASS (EXIT 0)** | `tsc --noEmit` clean for both `tsconfig.node.json` and `tsconfig.web.json` *(note: `tsconfig.node.json:31-39` excludes 7 test files)* |
| `npm run build` (at `1d58cb0`, 2026-12-31) | **PASS (EXIT 0)** | `out/main/index.js` `693.13 kB`, `out/preload/index.js` `15.05 kB`, `out/renderer/index.html` `0.52 kB`, CSS `101.68 kB`, JS `1,580.46 kB` |
| `npm test` (full 42-file suite at `1d58cb0`, prior run `task-3730`) | **FAIL (EXIT 1)** | `41 passed \| 1 failed (42)` files, `228 passed \| 1 failed (229)` tests (`409.00s`). **Failed:** `tests/creative-planning-m19-4.test.ts` (`IpcAppError: Permission denied` on `atomicWriteJson` → `fu-svc.json` under `Promise.all`) |
| `npx vitest run tests/creative-planning-m19-4.test.ts -t "validates tool params"` (2026-12-31) | **PASS (EXIT 0)** | `1 passed \| 3 skipped (4)` in `4.49s` — confirms the `fu-svc.json` `EPERM` failure is an **intermittent Windows concurrent-write race** |
| `tests/m19-12-candidate-planning.test.ts` (at `1d58cb0`) | **PASS** | `11/11` passed (`70ms`) |
| Prior Phase 2A (`e5d0e12`) full suite | **PASS** | `42/42` files, `227/227` tests (`440.31s`) |
| Prior Phase 2A (`e5d0e12`) live 3× gym Auto Edit | **2/3 PASS, 1/3 honestly rejected** | Run 1 & Run 3 passed (`cpl_907283448711`, `gym_vlog`, 5 shots, 0 overlaps, `>=1.53s`, `51.5%` exercise); Run 2 honestly rejected by Rule 1 (`0.30s` overlap on `gym_intro`). Export `reelx-gym-phase2a-auto.mp4`: `22.21 MB`, `1920×1080`, `30 fps`, `h264_nvenc`, `25.37s`, `0` black events, `-18.3 dB` mean / `-0.6 dB` max |
| Live 5× gym Auto Edit & fresh analysis at `1d58cb0` | **UNVERIFIED** | Not run (stopped per instruction after `npm test` EXIT 1) |
| Long-video (>30 min) VLM & full pipeline test | **UNVERIFIED** | Never executed on `gym.mp4` (48 min) |
| Clean-machine Windows packaging & interactive UI QA | **UNVERIFIED** | `release/ReelX-0.1.0-x64-portable.exe` is stale (`2026-12-28`, pre-Phase 0/1/2A/`1d58cb0`) |

---

## 16. Performance and Stability Issues

- **Hardware profile:** Windows 11, 16 GB RAM, RTX 3050 (4 GB VRAM).
- **What performs well:** Serial `gpuQueue` and `maxConcurrency: 1` prevent VRAM OOM; `h264_cuvid` runs scene detection at ~600–870 fps; `h264_nvenc` encodes 1080p30 at ~4× real time; streaming media protocol avoids RAM spikes; Whisper cleans up chunk WAVs immediately.
- **Stability issues:**
  1. **Unserialized JSON stores** (`FootageUnderstandingStore`, `SceneUnderstandingStore`, `CreativePlanStore`, `AiEditPlanStore`, `EditingToolsStore`) + no Windows `EPERM`/`EBUSY` rename retry in `atomicWriteJson` (proven live failure in `npm test`).
  2. **`EditingToolsStore.ensureLoaded()`** async race (premature `loaded = true`).
  3. **`audio_intelligence.py`** potential orphan FFmpeg child in `_analyze_rhythm_numpy` on non-cancel exceptions.
  4. **Slow local 4B planning retries:** Each live `qwen3:4b` candidate step takes ~43–77s on RTX 3050; 3 failed attempts take ~2.5–3 min.
  5. **No `loudnorm` fast audio-only pass:** `measureMixedAudioLoudness` decodes full video (`[vout]`) to `-f null -` with a 60s timeout, which can time out on long exports and silently disable normalization.
  6. **Long-video VLM scaling:** Fixed 8/12 window cap hides content instead of staged/chunked processing.

---

## 17. Security and Architectural Risks

- **Strong baseline:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, strict CSP, `will-attach-webview` blocked, permissions denied, single-instance lock, `will-navigate` locked, Zod validation on all 8 IPC modules, **zero** `shell: true` / `exec` / `execSync` / `execFile` in `src/`, `safeStorage` encryption with no plaintext fallback, ASS injection sanitization (`sanitizeAssText`).
- **Identified gaps to close:**
  1. **MEDIUM — Unchecked paths in thumbnails & export:** `mediaHandlers.ts:140-152` (`media:v1:get-thumbnail`, `media:v1:get-frame-thumbnail`) and `exportService.ts:413-425` (`startExport`) do not verify `mediaStreamRegistry.isAuthorizedPath(...)`.
  2. **LOW-MEDIUM — Permissive prod origin check:** `security.ts:81-97` `isTrustedRendererUrl` accepts any `file://` URL in production instead of pinning to the bundled `renderer/index.html`.
  3. **LOW — ASS filter path escaping:** `textOverlays.ts:162-167` `escapeAssFilterPath` does not escape `[`, `]`, `;`, `,` (if present in `os.tmpdir()`).
  4. **LOW — `tsconfig.node.json` excludes 7 test files** from typechecking (`tsconfig.node.json:31-39`).
  5. **LOW — Packaging dependency gap:** `electron-builder.yml` bundles `python/reelx_worker/*.py` and `*.txt`, but not Python or FFmpeg — clean machines without them require clear actionable error messages.

---

## 18. End-to-End Workflow Assessment

### Automatic Editing (Auto Edit)

| Stage | Current Status | Reality |
|---|---|---|
| Raw footage import | **COMPLETE** | Works cleanly via native picker + FFprobe + token streaming |
| Media analysis (scenes/frames/audio/speech) | **PARTIAL** | Real & fast for short clips; long-video VLM capped at 8–12 windows; stale `ffmpeg` path & orphan proc risk in `audio_intelligence.py`; no Hinglish |
| AI footage understanding | **PARTIAL** | Real VLM + dHash dedupe + quality scores; `.some(true)` gym flag; stale `gym-userdata` cache must be refreshed |
| Content format selection | **PARTIAL** | Step 1 validates against registry & non-gym rule; works well live (`gym_vlog` in ~8–13s) |
| Creative planning & shot selection | **PARTIAL** | Candidate-constrained, enforces all 5 Phase 2A rules; `1d58cb0` `null === null` bug, duplicate warnings, `textSuggestions: []`, no target duration, no music/beats |
| Timeline generation & apply | **PARTIAL** | Deterministic, verified provenance, atomic apply/rollback, stale protection; default `'append'` lacks confirmation UX in `CreativeWorkflowPanel`; `proposedTextOverlays` not verified in apply check |
| Preview | **PARTIAL** | Real timeline playback; **missing `transition.fade`, `speed.ramp`, gain `>1.0`, gamma/vignette/sharpen, accurate text scaling** |
| Rendering & export | **PARTIAL** | Real `h264_nvenc` MP4, `0` black frames, clean loudness; hardcoded `transition=fade`, midpoint-only `speed.ramp`, `audioShiftByClipId` bug, NVENC-only bug, minimal post-export probe |

### Guided Creative Editing (Creative Edit)

| Stage | Current Status | Reality |
|---|---|---|
| Stage 1 (2–3 directions) | **PARTIAL** | Runs live, but `validateCreativeDirections()` passes on reworded prose and `qwen3:4b` frequently proposes near-duplicate `gym_vlog` directions |
| User direction selection + instructions | **COMPLETE** | Real UI selection and instruction input in `CreativeWorkflowPanel.tsx` |
| Stage 2 (candidate-constrained execution) | **PARTIAL** | Uses candidate catalog cleanly; same caveats as Auto Edit plus doesn't filter `> maxEligibleUs` during catalog build |
| Manual post-AI editing | **PARTIAL** | Strong M17 timeline; **broken `ClipInspectorPanel` for `color.grade`, `transform.crop_fit`, `transition.fade`, `speed.ramp`; no text/caption/keyframe/preset/music UI** |
| Export | **PARTIAL** | Same as Auto Edit |

**Bottom line — Can ReelX currently produce a genuinely professional edited gym video from raw footage?**  
**Not consistently yet.** It *can* produce a clean, technically valid, playable, verified 1080p30 MP4 with real AI-selected clips, color/fade/crossfade effects, and normalized audio (demonstrated by `reelx-gym-phase1-auto.mp4`, `reelx-gym-m19-12-montage.mp4`, and `reelx-gym-phase2a-auto.mp4`). However, to be **genuinely professional and publish-ready**, it still needs: reliable concurrent persistence, fixed Inspector/preview parity, real text/caption/Hinglish editing, real music-bed + ducking + beat alignment, long-video analysis scaling, stronger multi-asset/narrative/target-duration planning, autosave/crash recovery, and a freshly packaged & clean-machine-verified Windows build.

---

## 19. Consolidated Remaining Development Requirements (Technically Ordered)

Single ordered execution list — no artificial phases or milestones:

1. **Serialize atomic store persistence & fix `ensureLoaded()` race**
   - *Fix:* Add per-file write mutex / promise chain and bounded Windows `EPERM`/`EACCES`/`EBUSY` rename retry/backoff in `atomicWriteJson` (`src/main/services/fileUtils.ts`). Fix premature `this.loaded = true` in `src/main/services/editingToolsStore.ts:63` (use an `initPromise`). Serialize `FootageUnderstandingStore`, `SceneUnderstandingStore`, `CreativePlanStore`, `AiEditPlanStore`, and `EditingToolsStore`.
   - *Files:* `src/main/services/fileUtils.ts`, `src/main/services/editingToolsStore.ts`, `src/main/services/footageUnderstandingStore.ts`, `src/main/services/ai/{sceneUnderstandingStore,creativePlanStore,editPlanStore}.ts`, `src/renderer/src/lib/projectActions.ts`.
   - *Dependencies:* None (foundational stability).
   - *Expected behavior & acceptance:* Zero `EPERM`/lost-update failures under concurrent `Promise.all` writes; `tests/creative-planning-m19-4.test.ts` passes reliably 10/10 times plus dedicated concurrency tests.

2. **Fix candidate-planning, editorial-moment & `1d58cb0` defects**
   - *Fix:* Fix `k.moment.sceneId !== null && k.moment.sceneId === row.moment.sceneId` (`candidatePlanning.ts:448`); emit `assetId` or check `fileName` consistently to eliminate duplicate unused-asset warnings (`creativeEditPlan.ts:697-705`, `candidatePlanning.ts:989-1000`); clamp speech padding in `editorialMoments.ts:294-296` to `cleanStartUs`/`cleanEndUs` and clamp adjacent speech groups to prevent overlap; filter `> maxEligibleUs` in Stage 2 catalog build; align `buildAutoCandidateSelectionJsonSchema` with Zod or remove unused optional fields; update stale Rule 9 prompt text in `creativePlanService.ts:718,964`; compare `proposedTextOverlays` in `creativeTimelineDraftService.ts:249-256`; pass `ffmpegPath` into `audio_intelligence.py` and terminate `proc` in `_analyze_rhythm_numpy` `finally`; stop sampling Whisper language only on chunk 0.
   - *Files:* `src/shared/{candidatePlanning,creativeEditPlan,editorialMoments}.ts`, `src/main/services/ai/{creativePlanService,creativeTimelineDraftService}.ts`, `python/reelx_worker/{audio_intelligence,transcription}.py`.
   - *Dependencies:* #1.
   - *Expected behavior & acceptance:* Unit tests cover every fix; clean fresh re-analysis of all 5 gym clips reports populated `contextCategories` and `isGymContent`; 5/5 live Auto Edit runs obey all 5 quality rules with zero duplicate warnings and zero overlap errors.

3. **Close security & static-check gaps**
   - *Fix:* Require `mediaStreamRegistry.isAuthorizedPath(...)` in `media:v1:get-thumbnail`, `media:v1:get-frame-thumbnail`, and `exportService.startExport`; pin `isTrustedRendererUrl` in production to the exact bundled `index.html` URL; escape `[`, `]`, `;`, `,` in `escapeAssFilterPath`; resolve excluded test files in `tsconfig.node.json` where practical.
   - *Files:* `src/main/ipc/mediaHandlers.ts`, `src/main/services/{exportService,security}.ts`, `src/shared/textOverlays.ts`, `tsconfig.node.json`.
   - *Dependencies:* None.
   - *Expected behavior & acceptance:* Unauthorized path tests rejected by IPC/export; production origin check rejects unrelated `file://` URLs; `typecheck` passes with stricter coverage.

4. **Fix Inspector, dirty-state, solo, drag-over & `CreativeWorkflowPanel` bugs**
   - *Fix:* Render full editable cards for `color.grade`, `transform.crop_fit`, `transition.fade`, and `speed.ramp` in `ClipInspectorPanel.tsx` (plus add buttons for `transition.fade` and `speed.ramp` and UI controls for keyframes & presets); include `textOverlays` in `projectStore.computeIsDirty()`; decouple solo from canonical `track.muted` (or store solo/lock/markers cleanly without corrupting saved mute state); track dragged asset type in module state for `TimelinePanel` `dragover`; fix `CreativeWorkflowPanel` `"Clear"` button `useEffect`, call `requestFocusRange()` after apply, and require explicit replace-vs-append confirmation when timeline is non-empty.
   - *Files:* `src/renderer/src/components/timeline/{ClipInspectorPanel,TimelinePanel}.tsx`, `src/renderer/src/components/analysis/CreativeWorkflowPanel.tsx`, `src/renderer/src/store/{projectStore,timelineStore}.ts`, `src/renderer/src/lib/{timelineActions,editingToolsActions,autoEditActions}.ts`.
   - *Dependencies:* #1.
   - *Expected behavior & acceptance:* Every registered tool can be added, edited, bypassed, reordered, and removed with undo/redo; modifying `textOverlays` marks project dirty; saving while soloed never permanently mutes other tracks; non-empty timeline prompts replace vs append.

5. **Achieve preview ↔ export parity and fix export bugs**
   - *Fix:* Preview `transition.fade` (crossfade / fade-to-black / dip-to-black with matching overlap duration), `speed.ramp`, `color.basic` `gamma`, `color.grade` `vignette`/`sharpen`, and canvas-ratio-scaled `textOverlays` in `TimelinePreviewMonitor.tsx`; implement Web Audio `GainNode` for gain `> 1.0`; stop master `[volume, isMuted]` `useEffect` from wiping clip gain/fade; either render distinct `xfade` transition types (`fade`, `wipeleft`, `slideleft`, `circleopen`, etc.) or restrict exposed kinds honestly; implement genuine piecewise `speed.ramp` export (adjusting output duration) or remove the unsupported claim; fix `audioShiftByClipId` for separate audio tracks and split video clips; allow NVENC-only export when `libx264` is missing and add runtime fallback when both exist; skip `[vout]` decode during `loudnorm` measurement pass and warn if skipped; expand post-export verification (resolution, FPS, duration tolerance, audio stream presence, black-frame/silence summary); add "Open Output Folder" to `ExportDialog`.
   - *Files:* `src/renderer/src/components/preview/TimelinePreviewMonitor.tsx`, `src/shared/{export,effectStack,editingTools,timelinePlayback}.ts`, `src/main/services/exportService.ts`, `src/renderer/src/components/export/ExportDialog.tsx`.
   - *Dependencies:* #4.
   - *Expected behavior & acceptance:* Automated FFmpeg fixture tests verify distinct transitions, piecewise `speed.ramp` duration, split-clip & separate-audio sync, NVENC-only export, and post-export verification; visual preview matches export timing and framing (remaining CSS approximations explicitly documented in UI).

6. **Scale long-video understanding & upgrade creative planning**
   - *Fix:* Scale VLM windows adaptively with asset duration and scene count (staged, cached, sequential within 4 GB VRAM); replace 5,200-char brief truncation with ranked, whole-video candidate selection; add user-configurable target output duration (`targetDurationUs`, driving shot count instead of hardcoded `2 to 5`); strengthen `validateCreativeDirections()` to evaluate actual asset/structure/format/audio diversity rather than prose wording (honestly returning 1 direction with explanation when footage doesn't support more); enable grounded `textSuggestions` for `motivational_quote` / titles in candidate-constrained mode; refine `gymContentDetected` roll-up so one stray observation doesn't override clear non-gym majority; support optional manual relink & batch relink.
   - *Files:* `src/renderer/src/lib/creativeWorkflow.ts`, `src/renderer/src/components/analysis/{CreativeWorkflowPanel,MediaIntelligenceOverviewPanel}.tsx`, `src/main/services/ai/{creativePlanService,sceneUnderstandingService}.ts`, `src/shared/{candidatePlanning,creativeEditPlan,footageUnderstanding}.ts`.
   - *Dependencies:* #2.
   - *Expected behavior & acceptance:* End-to-end test on a `> 30 min` real video (`gym.mp4`, 48 min) completes within bounded RAM/VRAM with reported wall time and peak memory; target duration drives edit length within tolerance; directions differ structurally; `motivational_quote` emits grounded quotes.

7. **Implement full Text & Subtitle editing UI + Hinglish & Devanagari support**
   - *Fix:* Build UI to add, edit, move, style, toggle, and delete text overlays on the timeline and Inspector; add "Generate captions" from Whisper transcript segments (English, Hindi, Hinglish via code-switch `initial_prompt` / language config); editable caption text and timing; SRT/ASS import/export; safe-area guides (16:9 / 9:16); explicit Devanagari font fallback detection (e.g., `Nirmala UI` / `Noto Sans Devanagari`); full undo/redo and persistence.
   - *Files:* `src/shared/{textOverlays,transcript,analysis}.ts`, `python/reelx_worker/transcription.py`, `src/renderer/src/components/analysis/TranscriptPanel.tsx`, `src/renderer/src/components/timeline/TimelinePanel.tsx`, new text/caption inspector component, `src/renderer/src/store/projectStore.ts`.
   - *Dependencies:* #4, #5.
   - *Expected behavior & acceptance:* Users create/edit/delete text and Whisper-derived Hinglish/Hindi/English captions, undo/redo, save/reopen, and verify preview matches burned-in ASS export with zero missing glyphs.

8. **Implement Music Bed, Speech Ducking & Beat-Aligned Editing**
   - *Fix:* Add user music-track import/role (own or licensed audio; never bundle/download copyrighted music); allow Auto Edit and Creative Edit to place a music bed; apply speech-triggered audio ducking (envelope/sidechain-style gain reduction under speech segments); fade-in/out; loudness balancing without clipping; optional cut snapping to `beatTimestampsUs`.
   - *Files:* `src/shared/{contentFormats,candidatePlanning,creativeTimelineDraft,export,effectStack}.ts`, `src/main/services/ai/creativePlanService.ts`, `src/renderer/src/components/media/MediaBinPanel.tsx`, `src/renderer/src/components/analysis/CreativeWorkflowPanel.tsx`.
   - *Dependencies:* #5, #6.
   - *Expected behavior & acceptance:* Fixture + real-footage test demonstrates music bed playing under footage, ducking measurably during speech (dB reduction verified), recovering between phrases, zero clipping, and optional beat-aligned cuts.

9. **Implement Autosave, Crash Recovery, Documentation Cleanup & Clean-Machine Windows Release**
   - *Fix:* Periodic autosave to a separate recovery file in `userData/recovery/` (never silently overwriting user's saved `.reelx.json`), crash-recovery prompt on next launch, cleanup on clean close/save; update stale copy in `SettingsView.tsx:297-308`, `HomeView.tsx:365-374`, `VideoPreviewMonitor.tsx:410,421`, `TranscriptPanel.tsx:744`, `src/shared/constants.ts`, `package.json`, `README.md`, and `python/reelx_worker/requirements-optional.txt`; add Windows app icon; run `npm run dist:win`; execute full clean-Windows-user QA (missing dependency diagnostics, import → analyze → Auto Edit → Creative Edit → manual text/caption/music edits → preview → export → reopen → FFprobe).
   - *Files:* New `src/main/services/autosaveService.ts`, `src/main/index.ts`, `src/renderer/src/App.tsx`, `src/renderer/src/views/{SettingsView,HomeView}.tsx`, `src/shared/constants.ts`, `electron-builder.yml`, `package.json`, `README.md`, `python/reelx_worker/requirements-optional.txt`.
   - *Dependencies:* #1–#8.
   - *Expected behavior & acceptance:* Simulated force-kill restores unsaved edits without touching saved `.reelx.json`; `release/ReelX-0.1.0-x64-portable.exe` is freshly built from `HEAD` and passes clean-account launch, end-to-end edit/export, and FFprobe verification.

---

## 20. Final Product Readiness Assessment

| Dimension | Current Readiness | Assessment |
|---|---|---|
| Core desktop shell, security & canonical storage | **Production-grade (minor gaps)** | Solid Electron security, atomic schema v1 projects, RFC 9110 streaming, OS-encrypted keys. Fix `atomicWriteJson` serialization/retries, `ensureLoaded()` race, `isAuthorizedPath` gaps, and add autosave. |
| Media & speech intelligence | **Working foundation** | Real PySceneDetect, `silencedetect`, `ebur128`, NumPy BPM, Whisper CPU fallback. Needs long-video scaling, Hinglish support, `ffmpegPath` fix, and fresh gym cache. |
| AI Auto Edit & Creative Edit | **Early-working, needs polish** | Candidate-constrained integrity is genuinely strong; `1d58cb0` needs live verification and fixes (`null === null`, duplicate warnings, direction diversity, target duration, `textSuggestions`, music/beats). |
| Manual editor & preview parity | **Incomplete / mismatched** | M17 timeline is strong, but Inspector hides 4 of 8 tools, preview ignores transitions/speed ramps/gain `>1.0`, and manual text/caption/music UIs do not exist yet. |
| Export pipeline | **Strong core, known bugs** | Fast `h264_nvenc` + clean `loudnorm`; fix hardcoded `transition=fade`, `speed.ramp`, `audioShiftByClipId`, NVENC-only path, and post-export checks. |
| Packaging & release readiness | **Not release-ready** | Existing `.exe` is stale (`2026-12-28`); docs and UI copy are outdated; clean-machine QA not yet done. |

**Verdict:** ReelX has a **strong, genuinely engineered core** and does **not** need a rewrite. Completing the 9 technically ordered work items above in place — reusing the canonical schema, existing M17 timeline, M18 tool registry, M19 intelligence pipeline, and FFmpeg exporter — is the shortest technically sound path to a complete, publish-ready Windows AI video editor for gym and fitness creators.
