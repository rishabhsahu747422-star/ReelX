# ReelX premium Stitch UI integration

Base: GitHub main commit e5d0e128c79d53b29ac9b576aae58579069b00be.
The approved Stitch package provides the graphite / acid-lime palette, navigation,
mode configuration, processing and output studio layouts. This integration uses
native React components and the existing validated Electron preload instead of
embedding the generated HTML or remote CDN scripts.

## Working flow

Home → select an AI mode → automatically create local project → import video → preferences →
generate → validate and apply draft → output timeline preview → refine /
advanced editor / export.

- New projects use unique names and the configured project storage folder (Windows default: `E:\ReelX\Projects`). Settings → Project Storage changes the folder for future projects; existing source media and projects are not relocated.
- Auto Detect uses the existing automatic creative planning pipeline.
- Quick Edit uses speech transcription by default and content-first instructions,
  caption and silence-removal preferences. These are AI plan preferences, not
  independent guarantees of exact cuts or word-level captions.
- Creative Edit uses visual style thumbnails from the Stitch package and the
  existing two-stage creative directions and execution pipeline.
- Prompt Edit requires instructions and uses the shared validated pipeline.
- Progress reflects real workflow stages; cancellation propagates via the existing
  AbortSignal and IPC. The stage bar is not an elapsed-time estimate.
- Existing non-destructive draft validation, timeline undo, persistence,
  preview, export, and security boundaries are retained. Refinement is explicitly
  a new plan from source media and requires confirmation before replacing the
  primary video track. Other tracks are retained.
- The original advanced editor, diagnostics, provider settings and export
  configuration/progress/completion dialogs remain available with adapted colors.

## Scope boundaries

This is an integration of the main AI editing journey, not all 26 Stitch screens
as individually implemented standalone pages. Existing dialogs are reused; the
Welcome setup screen, standalone export success, full caption/music/effect popup
galleries, precise before/after visual comparison and incremental AI refinement
remain follow-up work. The analysis engine currently requires at least one video.
The advanced editor can import photos/audio, but the AI planner does not yet
offer a photo-only montage workflow or source-music synchronization guarantee.
Unsupported effects are reported rather than simulated. The layout uses system
font fallbacks when the design fonts are not installed.

## Verification on target Windows machine

1. Run npm ci; npm run typecheck; npm run build; npm test.
2. Start Ollama and the existing Python worker environment; ensure FFmpeg and
   FFprobe are on PATH. Confirm models in Settings.
3. Run npm run dev. Exercise all four modes using real local footage. Check
   generation, cancellation, error recovery, preview, refinement, undo and export.
4. Verify 1366×768 and 1920×1080 layouts, GPU encoder behavior and saved-project
   reopening. Test Quick with spoken footage, Creative with multiple visual clips,
   Prompt with concrete supported instructions, and Auto with mixed video scenes.
