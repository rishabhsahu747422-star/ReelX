import {
  compileEditPlanToDraft,
  computeProjectRevision,
  type CompileTimelineDraftRequest,
  type TimelineDraft,
  type ValidateDraftApplyRequest,
  type ValidateDraftApplyResponse
} from '@shared/timelineDraft'
import type { AnalysisJobQueue } from '../analysisJobQueue'
import { IpcAppError } from '../fileUtils'
import { logger } from '../logger'
import { analyzeMediaFile } from '../mediaAnalysis'
import { buildEditPlanContext } from './editPlanContextBuilder'
import type { AiEditPlanStore } from './editPlanStore'

export interface TimelineDraftServiceOptions {
  editPlanStore: AiEditPlanStore
  analysisJobQueue: AnalysisJobQueue
}

/**
 * Main-process authoritative service for compiling and revalidating M16 Timeline Drafts.
 * Never calls an AI provider, never touches source media, and never modifies `.reelx.json`.
 */
export class TimelineDraftService {
  private readonly editPlanStore: AiEditPlanStore
  private readonly analysisJobQueue: AnalysisJobQueue

  constructor(options: TimelineDraftServiceOptions) {
    this.editPlanStore = options.editPlanStore
    this.analysisJobQueue = options.analysisJobQueue
  }

  async compileDraft(request: CompileTimelineDraftRequest): Promise<TimelineDraft> {
    const plan = await this.editPlanStore.getById(request.planId)
    if (!plan) {
      throw new IpcAppError('FILE_NOT_FOUND', `Edit plan "${request.planId}" was not found.`)
    }

    const probed = await analyzeMediaFile(request.filePath).catch(() => null)
    if (!probed) {
      throw new IpcAppError(
        'FILE_NOT_FOUND',
        'Source media file is missing or unreadable on disk. Relink it before compiling a draft.'
      )
    }

    const ctx = await buildEditPlanContext({
      analysisJobQueue: this.analysisJobQueue,
      projectId: request.project.id,
      assetId: request.assetId,
      filePath: request.filePath,
      assetMeta: probed
    })

    const result = compileEditPlanToDraft({
      plan,
      project: request.project,
      assetId: request.assetId,
      knownSceneIds: ctx.knownSceneIds,
      currentAnalysisFingerprint: ctx.readiness.analysisFingerprint,
      authoritativeDurationUs: probed.durationUs,
      targetVideoTrackId: request.targetVideoTrackId,
      placementMode: request.placementMode
    })

    if (!result.ok) {
      logger.warn('ai-auto-edit', 'Timeline draft compilation rejected', {
        planId: request.planId,
        code: result.code,
        errorCount: result.errors.length,
        reason: result.errors[0]
      })
      throw new IpcAppError(
        result.code === 'STALE_PLAN' ? 'INVALID_PROJECT' : 'INVALID_PAYLOAD',
        result.errors.join(' ')
      )
    }

    logger.info('ai-auto-edit', 'Compiled deterministic timeline draft', {
      draftId: result.draft.draftId,
      planId: result.draft.planId,
      clips: result.draft.summary.proposedClipCount,
      removed: result.draft.summary.removedCount,
      audioReviews: result.draft.summary.audioReviewCount
    })
    return result.draft
  }

  /**
   * Authoritative pre-apply check: rejects stale project revisions, stale plans,
   * missing/changed source media, or invalid clip references BEFORE touching renderer timeline state.
   */
  async validateForApply(request: ValidateDraftApplyRequest): Promise<ValidateDraftApplyResponse> {
    const errors: string[] = []
    const warnings: string[] = []
    const { draft, project, filePath } = request

    if (draft.projectId !== project.id) {
      errors.push('Draft does not belong to the active project.')
      return { valid: false, errors, warnings }
    }

    const currentRevision = computeProjectRevision(project)
    if (draft.projectRevision !== currentRevision) {
      errors.push(
        'Project timeline or assets changed after this draft was compiled. Recompile the draft before applying.'
      )
    }

    const plan = await this.editPlanStore.getById(draft.planId)
    if (!plan) {
      errors.push(`Source edit plan "${draft.planId}" is no longer available.`)
      return { valid: false, errors, warnings }
    }

    const probed = await analyzeMediaFile(filePath).catch(() => null)
    if (!probed) {
      errors.push('Source media file is missing or unreadable on disk.')
      return { valid: false, errors, warnings }
    }

    const ctx = await buildEditPlanContext({
      analysisJobQueue: this.analysisJobQueue,
      projectId: project.id,
      assetId: draft.assetId,
      filePath,
      assetMeta: probed
    })

    if (draft.analysisFingerprint !== ctx.readiness.analysisFingerprint) {
      errors.push('Source media or Media Intelligence analysis changed since this draft was compiled.')
    }

    if (draft.sourceDurationUs !== probed.durationUs) {
      warnings.push(
        `Authoritative media duration (${probed.durationUs}us) differs slightly from draft snapshot (${draft.sourceDurationUs}us).`
      )
    }

    // Recompile deterministically and verify draft matches exact expected clip boundaries
    const recompiled = compileEditPlanToDraft({
      plan,
      project,
      assetId: draft.assetId,
      knownSceneIds: ctx.knownSceneIds,
      currentAnalysisFingerprint: ctx.readiness.analysisFingerprint,
      authoritativeDurationUs: probed.durationUs,
      targetVideoTrackId: draft.targetVideoTrackId,
      placementMode: draft.placementMode
    })

    if (!recompiled.ok) {
      errors.push(...recompiled.errors)
    } else if (
      recompiled.draft.draftId !== draft.draftId ||
      JSON.stringify(recompiled.draft.proposedNextTracks) !==
        JSON.stringify(draft.proposedNextTracks)
    ) {
      errors.push('Draft payload failed integrity verification against current project and plan.')
    }

    return { valid: errors.length === 0, errors, warnings }
  }
}
