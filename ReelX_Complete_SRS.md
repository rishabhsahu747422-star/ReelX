# ReelX --- Software Requirements Specification (SRS)

**Document version:** 1.0\
**Status:** Product requirements baseline\
**Platform:** Windows desktop (Electron)\
**Product category:** AI-powered video editing software\
**Initial specialization:** Gym and fitness content\
**Primary objective:** Transform raw footage into professionally edited,
editable, exportable videos.

------------------------------------------------------------------------

## 1. Introduction

### 1.1 Purpose

This Software Requirements Specification defines the product vision,
scope, functional requirements, technical architecture, workflows,
quality requirements, constraints, and acceptance criteria for ReelX.

It is intended to give a developer or AI coding agent (including Claude)
a complete understanding of the product so they can inspect the existing
repository, identify gaps, and complete the application without
unnecessarily rebuilding working systems.

This document describes the intended product. The repository remains the
source of truth for what is already implemented. Before changing code,
the developer must inspect the actual implementation and compare it
against these requirements.

### 1.2 Product vision

ReelX is an AI-powered desktop video editor that turns raw footage into
professional content with minimal manual editing.

The intended workflow is:

**Raw footage → media understanding → creative decisions → executable
edit plan → real timeline → preview → final export.**

ReelX is not simply a clip cutter, highlight detector, caption
generator, or FFmpeg command wrapper. It must combine media
intelligence, editorial reasoning, a deterministic editing engine, an
editable timeline, reliable playback, and high-quality rendering.

### 1.3 Product objectives

-   Understand what happens in imported footage, not merely its
    filenames or metadata.
-   Identify useful, technically valid, editorially meaningful moments.
-   Select a suitable content format and build a coherent story.
-   Convert AI decisions into a real, editable timeline.
-   Provide both fully automatic and user-guided creative workflows.
-   Produce reliable exports with correct video and audio.
-   Prioritize local and free processing where practical.
-   Preserve user projects and edits safely.
-   Keep the architecture extensible beyond fitness content.

### 1.4 Definitions

  -----------------------------------------------------------------------
  Term                                Meaning
  ----------------------------------- -----------------------------------
  Asset                               An imported source media file

  Scene                               A detected visual segment of an
                                      asset

  Moment                              An editorially useful interval
                                      within a scene

  Candidate                           A validated source interval
                                      eligible for planning

  Creative direction                  A proposed content concept, format,
                                      and editorial treatment

  Edit plan                           Structured instructions describing
                                      the intended edit

  Timeline                            Ordered tracks and clips used to
                                      construct the video

  Timeline clip                       A source interval placed on a
                                      timeline track

  Provenance                          Traceable evidence connecting an
                                      edit decision to its source

  Sidecar                             Project-associated data stored
                                      separately from the main project
                                      file

  Auto Edit                           Workflow in which AI makes the
                                      creative decisions

  Creative Edit                       Workflow in which the user chooses
                                      or customizes an AI-proposed
                                      direction
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. Product Scope

### 2.1 Initial target audience

-   Gym and fitness content creators
-   Fitness influencers
-   YouTube creators
-   Instagram and short-form video creators
-   Personal trainers and fitness coaches
-   Users who want professional-looking edits without learning a complex
    editor

### 2.2 Initial supported content formats

The initial format registry should support:

1.  **gym_vlog** --- A story-led gym or training vlog.
2.  **physique_flex** --- Physique, posing, and progress-focused edits.
3.  **motivational_quote** --- Motivational content combining suitable
    footage and text.
4.  **workout_montage** --- A sequence of training actions with
    deliberate pacing.
5.  **transformation** --- Before/after or progress-oriented
    storytelling when the source material supports it.
6.  **fitness_educational** --- Explanatory content based on speech,
    demonstrations, or instructional footage.
7.  **custom** --- A flexible format driven by user instructions and
    validated capabilities.

A format must define its creative intent, suitable footage
characteristics, structure, pacing guidance, and supported editing
operations. A format must not be treated as a label only.

### 2.3 Future categories

The architecture should allow future support for travel, gaming,
education, vlogs, product videos, cinematic edits, and general YouTube
content.

Do not claim these categories are fully supported until their analysis
and editing workflows have been implemented and validated.

### 2.4 Out of scope for the initial release

Unless already implemented and verified, the following are not mandatory
initial-release requirements:

-   Cloud collaboration and multi-user editing
-   Cloud media storage
-   Social-network publishing and account integrations
-   Paid AI services as a mandatory dependency
-   Full professional color-grading parity with DaVinci Resolve
-   Full motion-graphics parity with After Effects
-   Mobile application
-   Real-time collaborative timeline editing

------------------------------------------------------------------------

## 3. Product Modes and User Workflows

### 3.1 Auto Edit

**Goal:** The user supplies footage and ReelX independently produces a
complete edit.

Expected workflow:

1.  User creates or opens a project.
2.  User imports one or more media assets.
3.  ReelX probes files and validates media.
4.  ReelX analyzes visual content, scenes, audio, and speech as
    applicable.
5.  ReelX builds a unified understanding of the footage.
6.  ReelX identifies editorial moments and valid source intervals.
7.  AI chooses a suitable content format.
8.  AI develops the hook, story structure, shot order, pacing, and
    editing treatment.
9.  The plan is validated.
10. The compiler converts the plan into canonical timeline data.
11. The editing engine applies the timeline and supported effects.
12. User previews the result.
13. User can make manual corrections.
14. ReelX renders and exports the final video.

The user must not have to choose a creative direction in Auto Edit.
Optional user instructions may influence the result but must not turn
the workflow into a manual editing process.

### 3.2 Creative Edit

**Goal:** AI proposes meaningful creative directions, and the user
selects or customizes one.

Expected workflow:

1.  Import and analyze footage.
2.  Generate multiple genuinely distinct creative directions when the
    footage supports them.
3.  Explain each direction, including its format, concept, story,
    pacing, and visual treatment.
4.  Ground each direction in available assets and moments.
5.  Let the user select a direction.
6.  Accept optional instructions or adjustments.
7.  Generate a detailed executable edit plan constrained to validated
    candidates.
8.  Validate the plan.
9.  Compile it into the editable timeline.
10. Preview, adjust, and export.

Creative directions must differ in meaningful editorial choices, not
merely title, description, or wording. If footage does not support
several distinct directions, the application should communicate that
limitation rather than fabricate alternatives.

### 3.3 Manual editing

The timeline must remain useful after AI generation. Users must be able
to adjust clips, tracks, timing, effects, text, and audio without
regenerating the entire edit.

------------------------------------------------------------------------

## 4. System Overview and Architecture

### 4.1 High-level architecture

``` text
┌────────────────────────────────────────────────────┐
│                 Electron Desktop App               │
│                                                    │
│  Renderer / React UI                               │
│  ├── Project workspace                             │
│  ├── Media browser                                 │
│  ├── AI workflow                                   │
│  ├── Preview monitor                               │
│  ├── Timeline                                      │
│  ├── Inspector / effects / text / audio             │
│  └── Export interface                              │
└──────────────────────┬─────────────────────────────┘
                       │ Secure IPC
┌──────────────────────▼─────────────────────────────┐
│                 Electron Main Process              │
│                                                    │
│  Project and persistence services                  │
│  Media probing and ingestion                       │
│  AI orchestration and provider services            │
│  Footage analysis services                         │
│  Creative planning and validation                  │
│  Timeline compiler and editing engine              │
│  Preview and export orchestration                  │
│  Resource scheduling and job management            │
└───────────────┬─────────────────────┬──────────────┘
                │                     │
       ┌────────▼────────┐   ┌────────▼──────────────┐
       │ Local AI        │   │ Media processing      │
       │ Ollama / Groq   │   │ FFmpeg / FFprobe      │
       │ VLM / LLM       │   │ NVENC / CPU fallback  │
       │ Speech tools    │   │ Audio and rendering   │
       └─────────────────┘   └───────────────────────┘
```

### 4.2 Architectural principles

-   Keep UI, domain logic, media processing, AI orchestration, and
    persistence separated.
-   AI providers must be replaceable through a provider-independent
    interface.
-   AI output must be treated as untrusted input and validated.
-   The timeline compiler must be deterministic.
-   Media and timeline operations must preserve source provenance.
-   Long-running jobs must report progress and meaningful errors.
-   GPU-heavy jobs must be scheduled to avoid unnecessary resource
    contention.
-   Main-process functionality must be exposed through a narrow,
    validated IPC surface.
-   Do not move privileged filesystem or process operations into the
    renderer.

### 4.3 Existing implementation must be preserved

The repository already contains substantial implementation. Developers
must inspect it before making changes.

Important compatibility constraints:

-   Preserve `.reelx.json` `schemaVersion: 1` compatibility unless a
    separately designed, tested migration is required.
-   Preserve canonical `TimelineClip` and `Track` schemas.
-   Preserve existing AI provider abstractions and credential security.
-   Preserve M14--M19 editing and validation safeguards.
-   Do not rewrite functioning subsystems merely to match personal
    preferences.
-   Do not weaken validation to make a model response pass.

------------------------------------------------------------------------

## 5. Technology and Runtime Requirements

### 5.1 Desktop application

-   Windows desktop application.
-   Electron shell.
-   React-based renderer.
-   TypeScript for application and shared domain code where established
    by the repository.
-   Secure IPC between renderer and main process.
-   Vite-based development/build workflow where already configured.

### 5.2 Media processing

-   FFmpeg for media decoding, encoding, filtering, audio processing,
    and export.
-   FFprobe for media metadata and stream inspection.
-   Support NVIDIA NVENC when available.
-   Provide a reliable CPU encoding fallback.
-   Preserve or explicitly configure output resolution, frame rate,
    aspect ratio, pixel format, and audio properties.

### 5.3 AI processing

-   Ollama for local models.
-   Groq as an optional remote provider.
-   Provider-independent AI service interface.
-   Structured JSON output and schema validation for plans.
-   Local-first behavior where feasible.
-   Do not make a paid provider mandatory for core editing.

### 5.4 Speech and audio analysis

Use the existing speech-recognition and audio-analysis integrations. The
system should support transcription, timestamps, audio activity, and
relevant audio characteristics without making unnecessary duplicate
passes over the same media.

### 5.5 Hardware-aware operation

The known development/test environment is:

-   Windows 11
-   AMD Ryzen 7 7445HS
-   16 GB RAM
-   NVIDIA RTX 3050 Laptop GPU with 4 GB VRAM
-   FFmpeg 9.x with NVENC support
-   Node.js 24.x
-   Python 3.12

The product must work on this class of hardware without assuming that
several large AI models can run concurrently.

------------------------------------------------------------------------

## 6. Functional Requirements

### 6.1 Project management

**FR-PROJ-001:** Users must be able to create, open, save, and close
projects.

**FR-PROJ-002:** Projects must persist media references, timeline data,
project settings, and supported editing state.

**FR-PROJ-003:** The project format must maintain schema compatibility
and include a version field.

**FR-PROJ-004:** Saving must be atomic or use an equivalent protection
against partially written project files.

**FR-PROJ-005:** The application must detect missing or unavailable
source media and provide a recovery/relink workflow.

**FR-PROJ-006:** The application must not silently discard user edits.

**FR-PROJ-007:** Autosave or recovery behavior should protect against
unexpected application termination.

**FR-PROJ-008:** Project reopening must restore the saved timeline and
supported effect state.

### 6.2 Media ingestion

**FR-MEDIA-001:** Users must be able to import supported video and audio
files.

**FR-MEDIA-002:** Multiple assets must be supported in a single project.

**FR-MEDIA-003:** The application must probe each asset and record
relevant metadata, including duration, dimensions, frame rate, codecs,
streams, audio sample rate, and channel layout where available.

**FR-MEDIA-004:** The application must detect invalid, unsupported,
unreadable, or incomplete media.

**FR-MEDIA-005:** Original source files must not be modified by analysis
or editing.

**FR-MEDIA-006:** Media paths and source references must be handled
safely.

**FR-MEDIA-007:** The UI must show ingestion and analysis status.

**FR-MEDIA-008:** Large media files must be handled without arbitrary
artificial size limits. Real system constraints and failures must be
reported honestly.

**FR-MEDIA-009:** Analysis must be resumable or reusable where cached
results remain valid.

### 6.3 Scene detection

**FR-SCENE-001:** ReelX must identify scene or shot boundaries using the
existing scene-detection pipeline.

**FR-SCENE-002:** Scene intervals must have valid start and end
timestamps.

**FR-SCENE-003:** Scene boundaries must be clamped to the source asset
duration.

**FR-SCENE-004:** Scene data must preserve asset identity and
provenance.

**FR-SCENE-005:** Scene detection must not be confused with semantic
understanding. A scene boundary alone does not establish what activity
is happening.

### 6.4 Visual understanding

**FR-VIS-001:** ReelX must analyze representative frames from source
footage.

**FR-VIS-002:** Visual analysis should identify relevant content such as
people, gym equipment, exercise activity, camera framing, movement, and
visual conditions where model capability permits.

**FR-VIS-003:** The VLM must not be treated as infallible. Model output
must carry confidence or evidence where supported.

**FR-VIS-004:** The system should avoid redundant frame analysis and use
cached results when valid.

**FR-VIS-005:** Visual summaries must be traceable to the source asset
and relevant timestamps.

**FR-VIS-006:** When a model is uncertain between similar activities,
the system should avoid presenting a guess as a verified fact.

### 6.5 Audio understanding

**FR-AUDIO-001:** ReelX must inspect available audio streams.

**FR-AUDIO-002:** Audio analysis should identify useful characteristics
such as speech presence, silence, energy, and rhythm where supported.

**FR-AUDIO-003:** Audio analysis must handle files with no audio stream.

**FR-AUDIO-004:** Audio timestamps must remain aligned with source media
time.

**FR-AUDIO-005:** Audio analysis must not unnecessarily overlap with
other GPU-heavy processing.

### 6.6 Speech transcription

**FR-ASR-001:** ReelX should transcribe speech when speech is present
and transcription is relevant to the chosen edit.

**FR-ASR-002:** Transcription segments must retain timestamps.

**FR-ASR-003:** The system must handle Hindi, English, and Hinglish to
the extent supported by the selected speech model.

**FR-ASR-004:** The system must distinguish unavailable transcription
from a valid empty transcript.

**FR-ASR-005:** Captions generated from speech must remain traceable to
transcript segments.

### 6.7 Unified footage understanding

**FR-UNDERSTAND-001:** The application must combine media metadata,
scene detection, visual analysis, audio analysis, and transcription into
a coherent footage representation.

**FR-UNDERSTAND-002:** The representation must distinguish observed
evidence from AI-generated interpretation.

**FR-UNDERSTAND-003:** The representation must expose usable assets,
scenes, moments, and timestamps to the planning system.

**FR-UNDERSTAND-004:** Missing analysis data must be represented
explicitly, not silently replaced with fabricated values.

**FR-UNDERSTAND-005:** Analysis results must be reusable when the source
file and relevant analysis configuration have not changed.

### 6.8 Editorial moment intelligence

**FR-MOMENT-001:** ReelX must identify editorially useful moments, not
simply arbitrary equal-length segments.

**FR-MOMENT-002:** Moments may represent actions, reactions, speech,
exercise repetitions, visual reveals, transitions, or other content
supported by evidence.

**FR-MOMENT-003:** Each moment must reference its source asset and valid
source interval.

**FR-MOMENT-004:** Moment quality should consider relevance, clarity,
completeness, visual quality, and suitability for the requested content
format.

**FR-MOMENT-005:** The system must avoid selecting unusable intervals
such as invalid timestamps, empty intervals, or intervals outside the
source duration.

**FR-MOMENT-006:** Precision trimming must preserve the meaningful
action and avoid cutting off important movement or speech.

**FR-MOMENT-007:** Editorial selection must respect scene-boundary
integrity safeguards. A clip must not accidentally include unrelated
footage because of invalid or imprecise timestamps.

**FR-MOMENT-008:** The planner must receive sufficient evidence to
understand why a moment is eligible.

### 6.9 Content format registry

**FR-FORMAT-001:** Formats must be defined through a registry rather
than scattered hardcoded conditionals.

**FR-FORMAT-002:** Each format must define its intended output, suitable
footage, story structure, pacing guidance, and supported editing
capabilities.

**FR-FORMAT-003:** The registry must support adding new formats without
rewriting the timeline engine.

**FR-FORMAT-004:** Format selection must be grounded in available
footage and user instructions.

**FR-FORMAT-005:** The application must not select a format whose
required inputs are unavailable without communicating the limitation.

### 6.10 AI creative planning

**FR-PLAN-001:** The planning system must generate structured edit
plans.

**FR-PLAN-002:** Plans must include a content concept, format, story or
sequence structure, selected moments, shot ordering, durations, and
supported editing recommendations.

**FR-PLAN-003:** AI output must be validated using strict runtime
schemas.

**FR-PLAN-004:** Invalid plans must be rejected or repaired through
bounded, controlled retries.

**FR-PLAN-005:** The system must not silently accept malformed fields or
unknown operations.

**FR-PLAN-006:** Model-generated parameters must be validated against
the relevant effect/tool schema.

**FR-PLAN-007:** The plan must not be allowed to invent authoritative
asset IDs, source timestamps, or provenance.

**FR-PLAN-008:** Deterministic application code must materialize
authoritative timeline objects from validated source candidates.

**FR-PLAN-009:** Planning must record enough information to diagnose why
a plan was accepted or rejected.

### 6.11 Auto Edit planning

**FR-AUTO-001:** Auto Edit must select a suitable format based on
footage and user instructions.

**FR-AUTO-002:** Auto Edit must determine a coherent sequence and not
merely sort clips by timestamp.

**FR-AUTO-003:** Auto Edit must select an appropriate opening or hook
when the footage supports one.

**FR-AUTO-004:** Auto Edit must select shot durations appropriate to the
content and pacing.

**FR-AUTO-005:** Auto Edit must recommend only supported effects and
transitions.

**FR-AUTO-006:** Auto Edit must produce a complete plan that can be
compiled into the timeline.

**FR-AUTO-007:** Auto Edit must remain usable without requiring the user
to select a creative direction.

### 6.12 Creative Edit planning

**FR-CREATIVE-001:** Creative Edit must propose creative directions
grounded in analyzed footage.

**FR-CREATIVE-002:** Directions should be meaningfully different in
format, narrative, shot selection, pacing, or treatment.

**FR-CREATIVE-003:** Each direction must explain its creative intent and
the footage evidence on which it relies.

**FR-CREATIVE-004:** Users must be able to select a direction.

**FR-CREATIVE-005:** Users should be able to add instructions that
influence the selected direction.

**FR-CREATIVE-006:** Stage 2 must produce an executable plan for the
selected direction.

**FR-CREATIVE-007:** Stage 2 must be constrained to a validated
candidate catalog. It must not invent arbitrary source timestamps or
asset references.

**FR-CREATIVE-008:** Candidate identifiers must be validated against the
request-specific allowed set.

**FR-CREATIVE-009:** Deterministic code must materialize the final
source intervals and provenance.

**FR-CREATIVE-010:** If a direction cannot be executed with available
footage, the system must explain the limitation or offer a valid
alternative.

### 6.13 Timeline compilation

**FR-TL-001:** A valid edit plan must compile into canonical timeline
tracks and clips.

**FR-TL-002:** The compiler must be deterministic for the same validated
input and configuration.

**FR-TL-003:** Timeline clips must reference real source assets.

**FR-TL-004:** Source-in and source-out values must be valid and within
asset duration.

**FR-TL-005:** Timeline positions and durations must be valid and
non-negative.

**FR-TL-006:** The compiler must account for overlaps and transitions
correctly.

**FR-TL-007:** The compiler must preserve provenance linking timeline
clips to source assets, scenes, and moments.

**FR-TL-008:** Timeline application must protect against stale project
revisions.

**FR-TL-009:** Duplicate application of the same plan must not
unintentionally duplicate the edit.

**FR-TL-010:** Applying a plan must be atomic or safely recoverable.

**FR-TL-011:** A failed compilation or apply operation must not leave
the project in a partially corrupted state.

### 6.14 Timeline editing

The timeline must provide genuine editing functionality.

**FR-EDIT-001:** Users must be able to select timeline clips.

**FR-EDIT-002:** Users must be able to select multiple clips.

**FR-EDIT-003:** Users must be able to move clips through drag
operations.

**FR-EDIT-004:** Group dragging must preserve relative positions.

**FR-EDIT-005:** Users must be able to trim clip edges while respecting
source bounds.

**FR-EDIT-006:** Users must be able to split clips at the playhead or
selected position.

**FR-EDIT-007:** Users must be able to copy, cut, paste, and duplicate
clips.

**FR-EDIT-008:** Users must be able to reorder or swap adjacent clips.

**FR-EDIT-009:** Users must be able to insert, ripple, or overwrite
clips using clearly defined behavior.

**FR-EDIT-010:** Users must be able to ripple-delete and lift-delete
clips.

**FR-EDIT-011:** Users must be able to add and manage timeline markers.

**FR-EDIT-012:** Timeline zoom and navigation must be supported.

**FR-EDIT-013:** Snapping must be available and predictable.

**FR-EDIT-014:** Tracks must support appropriate lock, mute, solo, and
visibility controls.

**FR-EDIT-015:** Undo and redo must restore valid prior editing state.

**FR-EDIT-016:** Editing operations must preserve project integrity and
clip provenance where applicable.

**FR-EDIT-017:** Short clips must have usable interaction targets for
selection and trimming.

### 6.15 Effects and keyframes

**FR-EFFECT-001:** Effects must be represented through a defined
tool/effect registry.

**FR-EFFECT-002:** Each effect must define validated parameters and
supported ranges.

**FR-EFFECT-003:** The effect stack must preserve ordering where effect
order changes the result.

**FR-EFFECT-004:** Users must be able to add, edit, reorder, enable, and
remove supported effects.

**FR-EFFECT-005:** Keyframes must support the properties exposed by the
editing engine.

**FR-EFFECT-006:** Keyframe interpolation and easing must be
deterministic.

**FR-EFFECT-007:** Effect state must persist and restore correctly.

**FR-EFFECT-008:** Unsupported effects must not be silently represented
as if they were rendered.

Existing implemented tools include audio gain, audio fade, basic color,
and transform opacity. The developer must inspect the registry and
implement or expose further tools consistently rather than hardcoding
model-generated effects.

### 6.16 Transitions

**FR-TRANS-001:** Transitions must be represented as actual renderable
operations.

**FR-TRANS-002:** Transition duration must be clamped to valid clip and
timeline limits.

**FR-TRANS-003:** A transition must not create unintended black frames
or invalid media references.

**FR-TRANS-004:** The preview and export renderers must interpret
transition data consistently.

**FR-TRANS-005:** If a requested transition is unsupported, the system
must reject it or use an explicitly defined fallback.

### 6.17 Text and subtitles

**FR-TEXT-001:** Users must be able to add text overlays.

**FR-TEXT-002:** Text overlays must support timing, position, style, and
supported animation properties.

**FR-TEXT-003:** Speech-derived subtitles must use transcript
timestamps.

**FR-TEXT-004:** Users must be able to edit subtitle text and timing.

**FR-TEXT-005:** Text and subtitles must be rendered in preview and
export consistently.

**FR-TEXT-006:** Typography must remain readable within the output frame
and safe areas.

**FR-TEXT-007:** Missing fonts or unsupported styles must be handled
gracefully.

### 6.18 Audio editing

**FR-AUD-EDIT-001:** The timeline must support audio clips and audio
tracks.

**FR-AUD-EDIT-002:** Users must be able to adjust audio gain.

**FR-AUD-EDIT-003:** Audio fades must be supported.

**FR-AUD-EDIT-004:** The system should support music beds where a valid
user-provided or otherwise legally usable source is available.

**FR-AUD-EDIT-005:** Audio ducking or speech/music balancing may be
provided where implemented and validated.

**FR-AUD-EDIT-006:** Export must preserve intended audio timing and
synchronization.

**FR-AUD-EDIT-007:** The application must handle silent video and
audio-only sources.

**FR-AUD-EDIT-008:** Loudness processing must not introduce clipping or
unexpected silence.

### 6.19 Preview and playback

**FR-PREVIEW-001:** Users must be able to play, pause, seek, and scrub
the timeline.

**FR-PREVIEW-002:** Playback must represent the timeline edit, not
merely play the selected source asset.

**FR-PREVIEW-003:** The playhead must respect the valid timeline range.

**FR-PREVIEW-004:** When playback reaches the end, the playhead must
stop or follow a clearly defined replay/reset behavior. It must not
continue indefinitely beyond the end of the edit.

**FR-PREVIEW-005:** Replay must restart from the appropriate timeline
position.

**FR-PREVIEW-006:** Clip selection must not unexpectedly replace the
full timeline playback behavior.

**FR-PREVIEW-007:** Preview must reflect supported effects, transitions,
text, and audio as closely as practical.

**FR-PREVIEW-008:** The application must handle preview decoding errors
without crashing.

**FR-PREVIEW-009:** Preview performance should adapt to available
hardware and media complexity.

### 6.20 Export and rendering

**FR-EXPORT-001:** Users must be able to export the edited timeline to a
playable media file.

**FR-EXPORT-002:** Export must render actual timeline clips and effects.
It must not produce a placeholder or mocked file.

**FR-EXPORT-003:** Export settings must include supported output
resolution, frame rate, aspect ratio, codec, and quality options.

**FR-EXPORT-004:** Source aspect ratio must be preserved unless the user
or selected format explicitly requests reframing.

**FR-EXPORT-005:** The export pipeline must handle mixed source
resolutions and frame rates.

**FR-EXPORT-006:** Export must preserve intended audio/video
synchronization.

**FR-EXPORT-007:** Export must report progress, current stage, and
errors.

**FR-EXPORT-008:** Export must support cancellation where safe.

**FR-EXPORT-009:** Failed exports must not be reported as successful.

**FR-EXPORT-010:** The system must verify the resulting file through
media probing and appropriate integrity checks.

**FR-EXPORT-011:** GPU encoding should be used when available and
appropriate, with CPU fallback.

**FR-EXPORT-012:** Export must not silently crop or distort footage.

**FR-EXPORT-013:** The application should detect suspicious output such
as zero-duration streams, missing audio, or unexpected black frames
where practical.

### 6.21 Job and resource management

**FR-JOB-001:** Long-running tasks must have identifiable job states
such as queued, running, completed, failed, and cancelled.

**FR-JOB-002:** Progress must reflect actual work where measurable;
fabricated percentage values are prohibited.

**FR-JOB-003:** The UI should provide meaningful progress information
and an ETA only when a reasonable estimate is available.

**FR-JOB-004:** GPU-heavy tasks should be scheduled to avoid unnecessary
concurrent model execution.

**FR-JOB-005:** The system must release temporary resources after
completion or failure.

**FR-JOB-006:** Cancellation must leave project state consistent.

**FR-JOB-007:** Failures must include actionable diagnostics without
exposing secrets.

------------------------------------------------------------------------

## 7. AI Provider and Model Requirements

### 7.1 Provider abstraction

The AI system must use a provider-independent interface so local and
remote providers can be switched without rewriting creative planning.

### 7.2 Ollama

-   Support configured local Ollama models.
-   Detect model availability and report missing models.
-   Handle connection failures and model loading errors.
-   Avoid assuming that every model supports identical structured-output
    capabilities.
-   Keep model configuration separate from editorial business logic.

### 7.3 Groq

-   Support Groq as an optional provider.
-   Store API credentials securely using the existing secure-storage
    approach.
-   Never expose secrets to renderer logs, UI state, or project files.
-   Handle rate limits, network failures, and provider errors.

### 7.4 Model selection

The system should select models according to task requirements and
hardware capability. A vision model, text model, and speech model may
have different roles.

The known local model environment has included:

-   `qwen3-vl:4b-instruct`
-   `qwen3:4b`
-   `gemma3:4b`
-   `ornith-1.5:9b`

These are environment details, not hardcoded product dependencies. The
application must allow model configuration to evolve.

### 7.5 Reliability

-   Validate all model output.
-   Bound retries.
-   Avoid infinite repair loops.
-   Log structured failure reasons.
-   Never treat a model's prose claim as proof that an edit was applied
    or exported.

------------------------------------------------------------------------

## 8. Data Model and Persistence

### 8.1 Project format

The existing `.reelx.json` format with `schemaVersion: 1` is a
compatibility requirement.

The project model should persist, as applicable:

-   Project identity and metadata
-   Asset references and media metadata
-   Tracks and timeline clips
-   Timeline settings
-   Editing operations and effect stacks
-   Text and subtitle data
-   Audio settings
-   Markers
-   Export settings
-   References to supported sidecar data

### 8.2 Canonical timeline schemas

`TimelineClip` and `Track` are canonical domain structures. Do not
introduce competing representations for the same timeline concepts
without a migration design.

### 8.3 Sidecar data

Effect/keyframe or other extended editing state may be stored in
sidecars where the current architecture requires it.

Sidecar persistence must: - Be linked to the correct project. - Be
validated. - Avoid corrupting the primary project. - Support undo/redo
semantics where relevant. - Recover safely from missing or stale
sidecars.

### 8.4 Provenance

Every AI-generated timeline clip must be traceable to the source asset
and, where available, scene, moment, and candidate evidence.

The application must preserve enough provenance to diagnose planning and
compilation errors.

------------------------------------------------------------------------

## 9. UI/UX Requirements

### 9.1 Design direction

ReelX should feel like a professional desktop editing studio, not a
generic dashboard.

The interface should prioritize: - Media and project context - Clear AI
workflow status - Large preview area - Usable timeline - Contextual
inspector - Clear export workflow

### 9.2 Main workspace

The editor workspace should provide:

1.  Media/project browser.
2.  Preview monitor.
3.  Timeline with tracks and clips.
4.  Inspector for selected clip or track.
5.  Effects and editing controls.
6.  AI workflow access.
7.  Export controls and progress.

### 9.3 Interaction principles

-   Avoid unnecessary modal dialogs.
-   Provide clear selection states.
-   Keep important editing controls discoverable.
-   Use consistent keyboard and pointer behavior.
-   Show errors near the affected workflow.
-   Do not display controls that appear functional but do nothing.
-   Do not display fake progress, fake previews, or fabricated analysis
    results.

### 9.4 AI workflow UI

Auto Edit and Creative Edit must be easy to distinguish.

Creative directions must display enough information for a user to
understand the differences and make a meaningful choice.

The UI must communicate when analysis is incomplete, a direction is
unavailable, or a plan fails validation.

------------------------------------------------------------------------

## 10. Security Requirements

### 10.1 Electron security

-   `contextIsolation` must remain enabled.
-   Renderer sandboxing must remain enabled where compatible with the
    existing architecture.
-   Use a strict Content Security Policy.
-   Do not expose raw Node.js APIs to the renderer.
-   Expose only explicitly permitted preload APIs.
-   Validate IPC sender origin and payloads.
-   Validate IPC inputs using schemas such as Zod.
-   Do not execute shell commands using unsafe interpolation.
-   Use `shell: false` for child processes where applicable.
-   Validate filesystem paths and process arguments.
-   Prevent arbitrary file access through renderer-controlled paths.

### 10.2 Credentials

-   Store provider credentials using secure OS-backed storage such as
    Electron safeStorage/DPAPI where supported.
-   Never store API secrets in plain project JSON.
-   Never include secrets in logs or error messages.
-   Ensure credentials can be removed or replaced safely.

### 10.3 AI output security

AI responses are untrusted data. They must not directly execute
filesystem operations, shell commands, arbitrary FFmpeg filters, or
unrestricted code.

Only validated, registered operations may reach the editing engine.

------------------------------------------------------------------------

## 11. Performance and Reliability Requirements

### 11.1 Hardware-aware performance

The application must remain usable on a Windows laptop with
approximately 16 GB RAM and 4 GB VRAM.

### 11.2 Resource scheduling

-   Avoid running multiple large local models concurrently unless the
    hardware can support it.
-   Avoid overlapping VLM inference, speech inference, and GPU-heavy
    rendering unnecessarily.
-   Reuse cached analysis results.
-   Clean up temporary files and model resources.
-   Provide clear feedback when a task is waiting for resources.

### 11.3 Media handling

-   Do not impose arbitrary file-size restrictions.
-   Handle long media through chunking, streaming, or staged processing
    where appropriate.
-   Avoid loading entire large media files into memory.
-   Use temporary/proxy media only when the workflow requires it and the
    relationship to original media is preserved.

### 11.4 Reliability

-   Errors must be surfaced rather than silently swallowed.
-   Project data must remain consistent after task failure.
-   Export success must be based on actual output verification.
-   The application must recover gracefully from missing models,
    unavailable GPU encoding, corrupted media, and provider failures.

------------------------------------------------------------------------

## 12. Testing Requirements

### 12.1 Unit tests

Test: - Timestamp and interval validation - Scene and moment
boundaries - Candidate catalog validation - Plan schema validation -
Effect parameter validation - Timeline compilation - Transition
clamping - Undo/redo operations - Project serialization and migration
behavior - Export configuration construction

### 12.2 Integration tests

Test: - Media ingestion and probing - AI provider communication - Visual
and audio analysis - Unified footage representation - Auto Edit
planning - Creative Edit Stage 1 and Stage 2 - Candidate-constrained
planning - Timeline application - Preview pipeline - Export pipeline -
Project save and reopen

### 12.3 End-to-end tests

A complete end-to-end test must:

1.  Create/open a project.
2.  Import real media.
3.  Analyze footage.
4.  Run Auto Edit or Creative Edit.
5.  Apply the plan.
6.  Verify timeline clips and provenance.
7.  Preview the edit.
8.  Export the video.
9.  Probe the output.
10. Verify video/audio duration, streams, and basic integrity.
11. Reopen the project and verify persisted state.

### 12.4 Real footage validation dataset

The existing gym validation footage includes:

-   Master file: `gym.mp4`
-   Duration: approximately 2,897.23 seconds (48 minutes, 17 seconds)
-   Resolution: 1920×1080
-   Frame rate: 60 fps
-   Video codec: AV1
-   Audio: 48 kHz stereo Opus
-   File size: approximately 602.8 MB

Extracted validation clips:

  Asset                    Approx. duration Content
  ---------------------- ------------------ ----------------------------------------
  `gym_intro`                          25 s Hoodie vlog introduction
  `gym_shoulder_press`                 28 s Seated dumbbell press
  `gym_lateral_raises`                 28 s Mirror lateral raises / physique check
  `gym_cable_work`                     28 s Kneeling cable exercise
  `gym_ab_crunches`                    25 s Floor abdominal crunches

Total extracted footage is approximately 134 seconds.

This dataset is useful for regression testing, but it must not be the
only validation dataset. Add diverse real footage before claiming broad
fitness coverage.

------------------------------------------------------------------------

## 13. Existing Implementation and Development History

The repository has already progressed through several implementation
phases. These are context for developers, not instructions to recreate
each milestone.

### 13.1 Foundation and timeline

-   M14: AI provider foundation.
-   M15: Structured AI edit plans.
-   M16: Deterministic timeline draft compiler, atomic apply, stale
    revision protection, and duplicate-apply protection.
-   M17: Timeline editing functionality including selection,
    multi-selection, group drag, trim, split, copy/cut/paste, duplicate,
    adjacent swap, insert/ripple/overwrite, ripple/lift delete, markers,
    snapping, zoom, loop, track locks, mute, solo, and visibility.
-   M18: Editing tool registry, effect stack, keyframes/easing, sidecar
    persistence, and atomic undo/redo.
-   M18.2: Professional editor UI/UX redesign.
-   M18.3: Workspace, filmstrips, and storyboard work.

### 13.2 Footage intelligence and creative planning

-   M19.1: Visual analysis and local VLM integration.
-   M19.2: Audio rhythm analysis.
-   M19.3: Unified footage understanding.
-   M19.4: Content format registry and creative planning.
-   M19.5: Multi-asset compiler and editing/export tools.
-   M19.6: Creative workflow UI and orchestration.
-   M19.7: GTA technical validation.
-   M19.8: Real gym footage validation.
-   M19.9: Editorial moment intelligence and precision trimming.
-   M19.10: Strict scene-boundary integrity.
-   M19.11: Planner reliability and provenance.
-   M19.12: Candidate-constrained Creative Stage 2 planning.

### 13.3 M19.12 implementation details

The M19.12 implementation introduced or updated:

-   `src/shared/candidatePlanning.ts`
-   `src/main/services/ai/creativePlanService.ts`
-   `tests/m19-12-candidate-planning.test.ts`
-   `tests/creative-planning-m19-4.test.ts`

Key safeguards:

-   Request-specific dynamic JSON schema with allowed candidate IDs.
-   Strict Zod validation.
-   Rejection of unknown candidate IDs.
-   Rejection of model-injected timestamps and asset IDs.
-   Rejection of malformed effect parameters and duplicate candidate
    IDs.
-   Deterministic materialization of authoritative timeline objects.
-   Preservation of asset, scene, moment, timestamp, and provenance
    information.

Do not weaken these protections.

### 13.4 M19.12 validation results

Recorded results include:

-   Auto Edit regression generated three shots over approximately 18.23
    seconds with verified provenance.
-   Creative Stage 2 was tested using a supplied `gym_montage_flow`
    direction.
-   The resulting montage used five shots from four assets.
-   The export was approximately 8.4 seconds, 1920×1080, 30 fps, H.264
    NVENC, with AAC audio.
-   The exported file was approximately 10.64 MB.
-   The test reported no black frames in the inspected output.
-   Typecheck and build passed.
-   Regression suite reported 20 test files, 131 passed, and 1 skipped.

Known limitations at that stage:

-   Stage 1 generated two near-identical `gym_vlog` directions centered
    on the intro footage.
-   The successful montage test used an explicitly supplied direction
    rather than a direction generated by Stage 1.
-   The short hook selection needs editorial-quality evaluation.
-   Music-bed behavior was not demonstrated in that validation.
-   Windows packaging and interactive Electron playback QA were not
    completed.

These results must not be overstated. They are evidence of specific
tested behavior, not proof that every product requirement is complete.

------------------------------------------------------------------------

## 14. Known Product Gaps to Verify

The developer must inspect the repository and determine the current
state of each item. Do not assume a feature is complete merely because a
milestone report mentions it.

1.  Whether Stage 1 generates genuinely diverse, footage-grounded
    creative directions.
2.  Whether Auto Edit consistently produces coherent, high-quality edits
    across different real gym footage.
3.  Whether creative plans use strong hooks and avoid unreasonably short
    or incomplete shots.
4.  Whether music selection, music beds, and speech/music balancing are
    implemented end to end.
5.  Whether preview playback represents the complete timeline correctly.
6.  Whether playback stops or resets correctly at timeline end.
7.  Whether transitions and effects look the same in preview and export.
8.  Whether subtitle and typography rendering is reliable.
9.  Whether long source videos can be analyzed without avoidable
    timeouts or memory exhaustion.
10. Whether progress and ETA represent real work.
11. Whether failed jobs clean up temporary resources and preserve
    project state.
12. Whether all UI controls perform their advertised actions.
13. Whether export output is verified and error states are accurate.
14. Whether projects reopen with all supported editing state intact.
15. Whether Windows packaging and clean-machine startup work.
16. Whether the complete workflow has been tested in the packaged
    Electron application.

------------------------------------------------------------------------

## 15. Acceptance Criteria

ReelX should not be considered product-complete until the following
acceptance criteria are met.

### 15.1 Core workflow

-   A user can create a project and import real footage.
-   The application can probe and analyze the footage.
-   The application builds a usable unified understanding of the
    footage.
-   Auto Edit can generate a valid edit without requiring a
    creative-direction selection.
-   Creative Edit can propose meaningful directions and execute a
    selected direction.
-   AI-generated plans are validated before application.
-   The timeline contains real source references and valid intervals.
-   The user can preview and modify the timeline.
-   The user can export a real playable video.
-   The project can be saved and reopened.

### 15.2 Editorial quality

-   The output has a deliberate beginning, middle, and ending where the
    format requires it.
-   Selected shots are relevant to the chosen format.
-   Important actions and speech are not unintentionally cut off.
-   Shot ordering is intentional rather than arbitrary.
-   Pacing is appropriate for the selected content.
-   Effects and transitions support the content rather than being
    applied randomly.
-   Text is readable and correctly timed.
-   Audio is synchronized and balanced.
-   The output does not contain avoidable black frames, accidental gaps,
    or malformed segments.

### 15.3 Technical quality

-   No invalid source intervals reach the renderer.
-   No unsupported model-generated operation is executed.
-   Timeline apply is safe against stale revisions and duplicate
    application.
-   Preview and export use consistent timeline semantics.
-   Export output is probed and verified.
-   Project persistence is reliable.
-   Errors are surfaced accurately.
-   The application remains usable on the target hardware class.

### 15.4 Release quality

-   Automated tests pass.
-   Critical end-to-end workflows pass with real media.
-   Windows application packaging succeeds.
-   Packaged application launches and completes a real editing/export
    workflow.
-   No visible controls are knowingly inert.
-   No fake or mocked feature is presented as implemented.

------------------------------------------------------------------------

## 16. Developer Execution Instructions

The developer or AI coding agent must follow this process.

### 16.1 Repository-first approach

1.  Inspect the full repository structure.
2.  Read project instructions, package scripts, architecture notes, and
    existing documentation.
3.  Identify the actual application entry points and subsystem
    boundaries.
4.  Inspect the current implementation of every relevant module.
5.  Run the existing typecheck, build, and test commands.
6.  Compare the implementation against this SRS.
7.  Identify real gaps, bugs, incomplete integrations, and architectural
    risks.
8.  Prioritize work by user-visible impact and dependencies.

Do not assume the repository matches this document exactly. If
implementation and SRS conflict, identify the conflict and preserve
working data and behavior while resolving it deliberately.

### 16.2 Implementation principles

-   Complete the product, not merely a sequence of milestone reports.
-   Prefer end-to-end functionality over isolated demo features.
-   Reuse working services and canonical data models.
-   Avoid unnecessary architecture rewrites.
-   Do not introduce mock data into production workflows.
-   Do not claim that a feature works without testing it.
-   Do not weaken schema validation, provenance, scene-boundary, or
    timeline-integrity safeguards.
-   Keep code understandable and maintainable.
-   Keep changes focused and testable.
-   Handle failure states and cleanup.
-   Update tests and documentation when behavior changes.

### 16.3 Verification and reporting

For each substantial implementation area, report:

-   What was inspected.
-   What was already implemented.
-   What was missing or broken.
-   Which files were changed.
-   Why the change was necessary.
-   Tests executed and their actual results.
-   Real-media workflows tested.
-   Remaining limitations.

Do not report a build, test, export, or packaging step as successful
unless the command actually completed successfully.

### 16.4 Final completion report

The final report must include:

1.  Product capabilities actually completed.
2.  Important architecture and implementation decisions.
3.  Files and modules changed.
4.  Automated test results.
5.  Real-footage validation results.
6.  Export verification results.
7.  Windows packaging and launch results.
8.  Known limitations.
9.  Any acceptance criteria not yet met.

A plan or audit alone is not completion. The goal is a working
application.

------------------------------------------------------------------------

## 17. Final Product Definition

ReelX is complete when a user can bring raw gym footage into a Windows
desktop application, let AI understand the footage, either allow Auto
Edit to make the creative decisions or choose a direction through
Creative Edit, receive a real editable timeline, preview and adjust the
result, and export a professionally composed video.

The product must combine:

-   Reliable media ingestion
-   Meaningful visual and audio understanding
-   Editorial moment intelligence
-   Grounded creative planning
-   Candidate-constrained and schema-validated AI output
-   Deterministic timeline compilation
-   Real editing tools
-   Consistent preview and rendering
-   Reliable project persistence
-   Verified export
-   Secure and maintainable desktop architecture

**The final measure of success is the quality and reliability of the
finished video-editing workflow---not the number of milestones completed
or features listed in the interface.**
