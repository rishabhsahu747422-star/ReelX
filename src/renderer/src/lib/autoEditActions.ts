import type { Track } from '@shared/project'
import type { ClipEffectsMap } from '@shared/editingTools'
import type { TextOverlay } from '@shared/textOverlays'
import {
  computeProjectRevision,
  type TimelineDraft,
  type ValidateDraftApplyRequest,
  type ValidateDraftApplyResponse
} from '@shared/timelineDraft'
import type {
  CreativeDraftExecutionReport,
  CreativeTimelineDraft,
  ValidateCreativeDraftApplyRequest,
  ValidateCreativeDraftApplyResponse
} from '@shared/creativeTimelineDraft'
import { useProjectStore } from '../store/projectStore'
import { useTimelineStore } from '../store/timelineStore'
import { bridge } from './bridge'

export type ApplyDraftErrorCode =
  | 'NO_PROJECT'
  | 'WRONG_PROJECT'
  | 'ALREADY_APPLIED'
  | 'STALE_PROJECT'
  | 'VALIDATION_FAILED'
  | 'COMMIT_FAILED'

export type ApplyDraftResult =
  | {
      ok: true
      draftId: string
      appliedClipCount: number
      targetVideoTrackId: string
      firstAppliedClipId: string | null
      firstAppliedTimelineStartUs: number
      lastAppliedTimelineEndUs: number
      warnings: string[]
    }
  | {
      ok: false
      code: ApplyDraftErrorCode
      message: string
      errors: string[]
    }

const appliedDraftKeys = new Set<string>()

function draftKey(projectId: string, draftId: string): string {
  return `${projectId}:${draftId}`
}

export function hasDraftBeenApplied(projectId: string, draftId: string): boolean {
  return appliedDraftKeys.has(draftKey(projectId, draftId))
}

export function resetAppliedDraftsForTest(): void {
  appliedDraftKeys.clear()
}

export interface ApplyTimelineDraftOptions {
  /**
   * Optional override used strictly by unit/integration tests to supply the
   * pre-apply main-process validation step without mocking Electron globals.
   */
  validateFn?: (
    payload: ValidateDraftApplyRequest
  ) => Promise<{ ok: true; data: ValidateDraftApplyResponse } | { ok: false; error: { message: string } }>
  /**
   * Optional hook invoked right before `commitTracks` (used in tests to simulate
   * an unexpected mid-apply exception and verify atomic rollback).
   */
  beforeCommitHook?: () => void
  /**
   * Optional hook invoked right after `commitTracks` (used in tests to verify
   * post-commit failure rolls back tracks, undoStack, redoStack, and isDirty).
   */
  afterCommitHook?: () => void
}

/**
 * Atomically applies a validated M16 TimelineDraft to the active project via
 * the canonical `useProjectStore.commitTracks()` boundary (single undo step).
 *
 * Safety guarantees:
 * - Never runs without passing authoritative pre-apply revalidation.
 * - Guards against duplicate application of the same draftId.
 * - Captures a full rollback snapshot and restores it verbatim on any failure.
 * - Preserves unrelated tracks/clips and never touches source media or M15 plans.
 */
export async function applyTimelineDraft(
  draft: TimelineDraft,
  filePath: string,
  options?: ApplyTimelineDraftOptions
): Promise<ApplyDraftResult> {
  const projectState = useProjectStore.getState()
  const project = projectState.activeProject

  if (!project) {
    return {
      ok: false,
      code: 'NO_PROJECT',
      message: 'No active project is open.',
      errors: ['No active project is open.']
    }
  }

  if (draft.projectId !== project.id) {
    return {
      ok: false,
      code: 'WRONG_PROJECT',
      message: 'This draft belongs to a different project.',
      errors: [`Draft project "${draft.projectId}" does not match active project "${project.id}".`]
    }
  }

  if (hasDraftBeenApplied(project.id, draft.draftId)) {
    return {
      ok: false,
      code: 'ALREADY_APPLIED',
      message: 'This draft has already been applied to the timeline in this session.',
      errors: ['Duplicate draft application prevented.']
    }
  }

  const currentRevision = computeProjectRevision(project)
  if (draft.projectRevision !== currentRevision) {
    return {
      ok: false,
      code: 'STALE_PROJECT',
      message:
        'The project timeline or assets changed after this draft was compiled. Recompile the draft before applying.',
      errors: ['Project revision mismatch.']
    }
  }

  const validateFn = options?.validateFn ?? ((payload) => bridge.ai.validateTimelineDraftApply(payload))
  let validationWarnings: string[] = []

  try {
    const validationRes = await validateFn({ draft, project, filePath })
    if (!validationRes.ok) {
      return {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: validationRes.error.message,
        errors: [validationRes.error.message]
      }
    }
    if (!validationRes.data.valid) {
      const errors = validationRes.data.errors.length
        ? validationRes.data.errors
        : ['Draft failed pre-apply validation.']
      return {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: errors.join(' '),
        errors
      }
    }
    validationWarnings = validationRes.data.warnings
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Pre-apply validation failed.'
    return {
      ok: false,
      code: 'VALIDATION_FAILED',
      message,
      errors: [message]
    }
  }

  // Re-check project identity & revision right after async IPC validation
  const latestState = useProjectStore.getState()
  const latestProject = latestState.activeProject
  if (!latestProject || latestProject.id !== project.id) {
    return {
      ok: false,
      code: 'WRONG_PROJECT',
      message: 'The active project changed during validation. Draft was not applied.',
      errors: ['Active project changed during async validation.']
    }
  }
  if (computeProjectRevision(latestProject) !== draft.projectRevision) {
    return {
      ok: false,
      code: 'STALE_PROJECT',
      message: 'The timeline changed during validation. Recompile the draft before applying.',
      errors: ['Project revision changed during async validation.']
    }
  }
  if (hasDraftBeenApplied(latestProject.id, draft.draftId)) {
    return {
      ok: false,
      code: 'ALREADY_APPLIED',
      message: 'This draft has already been applied.',
      errors: ['Duplicate draft application prevented.']
    }
  }

  // Capture complete rollback snapshot before touching canonical store state (including M18 effects)
  const rollbackProject = structuredClone(latestProject)
  const rollbackEffects = structuredClone(latestState.clipEffects) as ClipEffectsMap
  const rollbackUndo = structuredClone(latestState.undoStack) as Track[][]
  const rollbackRedo = structuredClone(latestState.redoStack) as Track[][]
  const rollbackEffectUndo = structuredClone(latestState.effectUndoStack) as ClipEffectsMap[]
  const rollbackEffectRedo = structuredClone(latestState.effectRedoStack) as ClipEffectsMap[]
  const rollbackIsDirty = latestState.isDirty
  const rollbackNotice = latestState.notice

  const restoreRollbackSnapshot = (): void => {
    useProjectStore.setState({
      activeProject: rollbackProject,
      clipEffects: rollbackEffects,
      activeEffectsGesture: null,
      undoStack: rollbackUndo,
      redoStack: rollbackRedo,
      effectUndoStack: rollbackEffectUndo,
      effectRedoStack: rollbackEffectRedo,
      isDirty: rollbackIsDirty,
      notice: rollbackNotice
    })
  }

  try {
    options?.beforeCommitHook?.()

    const commitRes = useProjectStore.getState().commitTracks(draft.proposedNextTracks)
    if (!commitRes.ok) {
      restoreRollbackSnapshot()
      return {
        ok: false,
        code: 'COMMIT_FAILED',
        message: commitRes.reason,
        errors: [commitRes.reason]
      }
    }

    options?.afterCommitHook?.()

    appliedDraftKeys.add(draftKey(latestProject.id, draft.draftId))

    const updatedProject = useProjectStore.getState().activeProject
    if (updatedProject) {
      const validTrackIds = updatedProject.tracks.map((t) => t.id)
      const validClipIds = updatedProject.tracks.flatMap((t) => t.clips.map((c) => c.id))
      useTimelineStore.getState().pruneMissingSelection(validTrackIds, validClipIds)
    }

    const firstClip = draft.proposedClips[0] ?? null
    const firstStartUs = firstClip
      ? Math.min(...draft.proposedClips.map((c) => c.timelineStartUs))
      : 0
    const lastEndUs = firstClip
      ? Math.max(...draft.proposedClips.map((c) => c.timelineEndUs))
      : 0

    useProjectStore
      .getState()
      .setNotice(
        `Applied AI draft "${draft.planTitle}" (${draft.summary.proposedClipCount} clips). Press Ctrl+Z to undo.`
      )

    return {
      ok: true,
      draftId: draft.draftId,
      appliedClipCount: draft.summary.proposedClipCount,
      targetVideoTrackId: draft.targetVideoTrackId,
      firstAppliedClipId: firstClip?.clipId ?? null,
      firstAppliedTimelineStartUs: firstStartUs,
      lastAppliedTimelineEndUs: lastEndUs,
      warnings: validationWarnings
    }
  } catch (err) {
    // Atomic rollback: restore exact pre-apply project, effects, history stacks, and dirty flag
    restoreRollbackSnapshot()
    const message = err instanceof Error ? err.message : 'Unexpected error while applying draft.'
    return {
      ok: false,
      code: 'COMMIT_FAILED',
      message: `Draft application failed and was rolled back: ${message}`,
      errors: [message]
    }
  }
}

export type ApplyCreativeDraftResult =
  | {
      ok: true
      draftId: string
      executionReport: CreativeDraftExecutionReport
      warnings: string[]
    }
  | {
      ok: false
      code: ApplyDraftErrorCode
      message: string
      errors: string[]
    }

export interface ApplyCreativeTimelineDraftOptions {
  validateFn?: (
    payload: ValidateCreativeDraftApplyRequest
  ) => Promise<
    { ok: true; data: ValidateCreativeDraftApplyResponse } | { ok: false; error: { message: string } }
  >
  beforeCommitHook?: () => void
  afterCommitHook?: () => void
}

/**
 * Atomically applies a validated M19.5 multi-asset CreativeTimelineDraft (clips + M18 effects
 * + UTF-8 text overlays) through `commitTracksAndEffects()` as ONE logical undo step.
 */
export async function applyCreativeTimelineDraft(
  draft: CreativeTimelineDraft,
  options?: ApplyCreativeTimelineDraftOptions
): Promise<ApplyCreativeDraftResult> {
  const projectState = useProjectStore.getState()
  const project = projectState.activeProject

  if (!project) {
    return {
      ok: false,
      code: 'NO_PROJECT',
      message: 'No active project is open.',
      errors: ['No active project is open.']
    }
  }
  if (draft.projectId !== project.id) {
    return {
      ok: false,
      code: 'WRONG_PROJECT',
      message: 'This creative draft belongs to a different project.',
      errors: [`Draft project "${draft.projectId}" does not match active project "${project.id}".`]
    }
  }
  if (hasDraftBeenApplied(project.id, draft.draftId)) {
    return {
      ok: false,
      code: 'ALREADY_APPLIED',
      message: 'This creative draft has already been applied in this session.',
      errors: ['Duplicate creative draft application prevented.']
    }
  }
  if (draft.projectRevision !== computeProjectRevision(project)) {
    return {
      ok: false,
      code: 'STALE_PROJECT',
      message: 'The project changed after this creative draft was compiled. Recompile before applying.',
      errors: ['Project revision mismatch.']
    }
  }

  const validateFn =
    options?.validateFn ?? ((payload) => bridge.ai.validateCreativeTimelineDraftApply(payload))
  let validationWarnings: string[] = []

  try {
    const res = await validateFn({
      draft,
      project,
      existingClipEffects: projectState.clipEffects
    })
    if (!res.ok) {
      return {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: res.error.message,
        errors: [res.error.message]
      }
    }
    if (!res.data.valid) {
      const errs = res.data.errors.length ? res.data.errors : ['Creative draft validation failed.']
      return {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: errs.join(' '),
        errors: errs
      }
    }
    validationWarnings = res.data.warnings
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Pre-apply validation failed.'
    return {
      ok: false,
      code: 'VALIDATION_FAILED',
      message,
      errors: [message]
    }
  }

  const latestState = useProjectStore.getState()
  const latestProject = latestState.activeProject
  if (!latestProject || latestProject.id !== project.id) {
    return {
      ok: false,
      code: 'WRONG_PROJECT',
      message: 'Active project changed during validation.',
      errors: ['Active project changed during async validation.']
    }
  }
  if (computeProjectRevision(latestProject) !== draft.projectRevision) {
    return {
      ok: false,
      code: 'STALE_PROJECT',
      message: 'Timeline changed during validation. Recompile before applying.',
      errors: ['Project revision changed during async validation.']
    }
  }
  if (hasDraftBeenApplied(latestProject.id, draft.draftId)) {
    return {
      ok: false,
      code: 'ALREADY_APPLIED',
      message: 'This creative draft has already been applied.',
      errors: ['Duplicate creative draft application prevented.']
    }
  }

  const rollbackProject = structuredClone(latestProject)
  const rollbackEffects = structuredClone(latestState.clipEffects) as ClipEffectsMap
  const rollbackOverlays = structuredClone(latestState.textOverlays) as TextOverlay[]
  const rollbackUndo = structuredClone(latestState.undoStack) as Track[][]
  const rollbackRedo = structuredClone(latestState.redoStack) as Track[][]
  const rollbackEffectUndo = structuredClone(latestState.effectUndoStack) as ClipEffectsMap[]
  const rollbackEffectRedo = structuredClone(latestState.effectRedoStack) as ClipEffectsMap[]
  const rollbackOverlayUndo = structuredClone(latestState.textOverlayUndoStack) as TextOverlay[][]
  const rollbackOverlayRedo = structuredClone(latestState.textOverlayRedoStack) as TextOverlay[][]
  const rollbackIsDirty = latestState.isDirty
  const rollbackNotice = latestState.notice

  const restoreRollbackSnapshot = (): void => {
    useProjectStore.setState({
      activeProject: rollbackProject,
      clipEffects: rollbackEffects,
      textOverlays: rollbackOverlays,
      activeEffectsGesture: null,
      undoStack: rollbackUndo,
      redoStack: rollbackRedo,
      effectUndoStack: rollbackEffectUndo,
      effectRedoStack: rollbackEffectRedo,
      textOverlayUndoStack: rollbackOverlayUndo,
      textOverlayRedoStack: rollbackOverlayRedo,
      isDirty: rollbackIsDirty,
      notice: rollbackNotice
    })
  }

  try {
    options?.beforeCommitHook?.()

    const nextOverlays =
      draft.placementMode === 'replace_timeline'
        ? draft.proposedTextOverlays
        : [...rollbackOverlays, ...draft.proposedTextOverlays]

    const commitRes = useProjectStore
      .getState()
      .commitTracksAndEffects(
        draft.proposedNextTracks,
        draft.proposedNextClipEffects,
        nextOverlays
      )
    if (!commitRes.ok) {
      restoreRollbackSnapshot()
      return {
        ok: false,
        code: 'COMMIT_FAILED',
        message: commitRes.reason,
        errors: [commitRes.reason]
      }
    }

    options?.afterCommitHook?.()

    appliedDraftKeys.add(draftKey(latestProject.id, draft.draftId))

    const updatedProject = useProjectStore.getState().activeProject
    if (updatedProject) {
      useTimelineStore
        .getState()
        .pruneMissingSelection(
          updatedProject.tracks.map((t) => t.id),
          updatedProject.tracks.flatMap((t) => t.clips.map((c) => c.id))
        )
    }

    useProjectStore
      .getState()
      .setNotice(
        `Applied creative edit "${draft.planTitle}" (${draft.executionReport.appliedClipCount} clips, ${draft.executionReport.attachedEffectCount} effects). Press Ctrl+Z to undo.`
      )

    return {
      ok: true,
      draftId: draft.draftId,
      executionReport: draft.executionReport,
      warnings: validationWarnings
    }
  } catch (err) {
    restoreRollbackSnapshot()
    const message = err instanceof Error ? err.message : 'Unexpected error applying creative draft.'
    return {
      ok: false,
      code: 'COMMIT_FAILED',
      message: `Creative draft application failed and was rolled back: ${message}`,
      errors: [message]
    }
  }
}
