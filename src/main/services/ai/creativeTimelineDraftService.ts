import type { AudioAnalysisResult, AudioRhythmProfile, SilenceInterval, VisualActivityCurve, VisualAnalysisResult } from '@shared/analysis'
import type { AssetFootageUnderstanding } from '@shared/footageUnderstanding'
import {
  compileCreativeEditPlanToDraft,
  type CompileCreativeTimelineDraftRequest,
  type CreativeTimelineDraft,
  type ValidateCreativeDraftApplyRequest,
  type ValidateCreativeDraftApplyResponse
} from '@shared/creativeTimelineDraft'
import { computeProjectRevision } from '@shared/timelineDraft'
import { IpcAppError } from '../fileUtils'
import { logger } from '../logger'
import { probeDetailedMediaMetadata } from '../mediaAnalysis'
import type { AnalysisJobQueue } from '../analysisJobQueue'
import type { FootageUnderstandingService } from '../footageUnderstandingService'
import type { CreativePlanStore } from './creativePlanStore'

export interface CreativeTimelineDraftServiceOptions {
  creativePlanStore: CreativePlanStore
  footageUnderstandingService: FootageUnderstandingService
  analysisJobQueue?: AnalysisJobQueue
}

/**
 * Main-process authoritative compiler & validator for M19.5 Multi-Asset Creative Timeline Drafts.
 * Never calls an AI provider, never touches source media, never modifies `.reelx.json` v1.
 */
export class CreativeTimelineDraftService {
  private readonly creativePlanStore: CreativePlanStore
  private readonly footageUnderstandingService: FootageUnderstandingService
  private readonly analysisJobQueue?: AnalysisJobQueue

  constructor(options: CreativeTimelineDraftServiceOptions) {
    this.creativePlanStore = options.creativePlanStore
    this.footageUnderstandingService = options.footageUnderstandingService
    this.analysisJobQueue = options.analysisJobQueue
  }

  private async gatherEditorialSignals(
    project: CompileCreativeTimelineDraftRequest['project'],
    understanding: NonNullable<Awaited<ReturnType<FootageUnderstandingService['getProjectUnderstanding']>>>,
    assetIds: readonly string[]
  ): Promise<{
    assetUnderstandingsByAssetId: Record<string, AssetFootageUnderstanding | undefined>
    activityCurvesByAssetId: Record<string, VisualActivityCurve | null>
    silenceIntervalsByAssetId: Record<string, SilenceInterval[]>
  }> {
    const assetUnderstandingsByAssetId: Record<string, AssetFootageUnderstanding | undefined> = {}
    const activityCurvesByAssetId: Record<string, VisualActivityCurve | null> = {}
    const silenceIntervalsByAssetId: Record<string, SilenceInterval[]> = {}
    const assetMap = new Map(project.assets.map((a) => [a.id, a]))

    for (const id of new Set(assetIds)) {
      assetUnderstandingsByAssetId[id] = understanding.assets.find((a) => a.assetId === id)
      const asset = assetMap.get(id)
      if (!asset || !this.analysisJobQueue) continue
      try {
        const overview = await this.analysisJobQueue.getAssetIntelligenceOverview(
          project.id,
          asset.id,
          asset.path
        )
        const vis = overview.visual.job?.result as VisualAnalysisResult | null
        if (overview.visual.status === 'completed' && vis?.activityCurve) {
          activityCurvesByAssetId[id] = vis.activityCurve
        }
        const aud = overview.audio.job?.result as AudioAnalysisResult | null
        if (overview.audio.status === 'completed' && aud?.silenceIntervals) {
          silenceIntervalsByAssetId[id] = aud.silenceIntervals
        }
      } catch {
        // Optional enrichment
      }
    }

    return { assetUnderstandingsByAssetId, activityCurvesByAssetId, silenceIntervalsByAssetId }
  }

  private async musicRhythm(project: CompileCreativeTimelineDraftRequest['project'], options?: CompileCreativeTimelineDraftRequest['finishingOptions']): Promise<AudioRhythmProfile | undefined> {
    if (!options?.syncMusicBeats || !options.musicAssetId || !this.analysisJobQueue) return undefined
    const asset = project.assets.find(a => a.id === options.musicAssetId && a.mediaType === 'audio')
    if (!asset) return undefined
    try {
      const overview = await this.analysisJobQueue.getAssetIntelligenceOverview(project.id, asset.id, asset.path)
      const result = overview.audio.job?.result as AudioAnalysisResult | null
      if (overview.audio.status === 'completed') return result?.rhythm
    } catch { /* optional finishing analysis, never guess beats */ }
    return undefined
  }

  private async probeAssetDurations(
    project: CompileCreativeTimelineDraftRequest['project'],
    assetIds: readonly string[]
  ): Promise<Record<string, number>> {
    const durations: Record<string, number> = {}
    const assetMap = new Map(project.assets.map((a) => [a.id, a]))
    for (const id of new Set(assetIds)) {
      const asset = assetMap.get(id)
      if (!asset || asset.mediaType === 'image') continue
      const probed = await probeDetailedMediaMetadata(asset.path).catch(() => null)
      if (!probed) {
        throw new IpcAppError(
          'FILE_NOT_FOUND',
          `Source media file for asset "${id}" is missing or unreadable on disk.`
        )
      }
      durations[id] = probed.durationUs
    }
    return durations
  }

  private buildShotTypeMap(
    understanding: Awaited<ReturnType<FootageUnderstandingService['getProjectUnderstanding']>>,
    plan: { shotSelections: ReadonlyArray<{ shotId: string; assetId: string; sourceStartUs: number; sourceEndUs: number }> }
  ): Record<string, string | null> {
    const map: Record<string, string | null> = {}
    if (!understanding) return map
    for (const shot of plan.shotSelections) {
      const assetUnd = understanding.assets.find((a) => a.assetId === shot.assetId)
      if (!assetUnd) continue
      const match = assetUnd.segments.find(
        (seg) => seg.endUs > shot.sourceStartUs && seg.startUs < shot.sourceEndUs
      )
      map[shot.shotId] = match?.shotType ?? null
    }
    return map
  }

  async compileDraft(request: CompileCreativeTimelineDraftRequest): Promise<CreativeTimelineDraft> {
    const plan = await this.creativePlanStore.getById(request.planId)
    if (!plan) {
      throw new IpcAppError('FILE_NOT_FOUND', `Creative edit plan "${request.planId}" was not found.`)
    }

    const understanding = await this.footageUnderstandingService.getProjectUnderstanding(
      request.project.id
    )
    if (!understanding) {
      throw new IpcAppError(
        'INVALID_PROJECT',
        'Project footage understanding is missing. Build footage understanding before compiling a creative draft.'
      )
    }

    const durations = await this.probeAssetDurations(
      request.project,
      [...plan.shotSelections.map((s) => s.assetId), ...(request.finishingOptions?.musicAssetId ? [request.finishingOptions.musicAssetId] : []), ...(request.finishingOptions?.soundAccentAssetId ? [request.finishingOptions.soundAccentAssetId] : [])]
    )

    const signals = await this.gatherEditorialSignals(
      request.project,
      understanding,
      plan.shotSelections.map((s) => s.assetId)
    )

    const result = compileCreativeEditPlanToDraft({
      plan,
      project: request.project,
      existingClipEffects: request.existingClipEffects,
      currentProjectFingerprint: understanding.projectFingerprint,
      authoritativeDurationsByAssetId: durations,
      shotTypesByShotId: this.buildShotTypeMap(understanding, plan),
      assetUnderstandingsByAssetId: signals.assetUnderstandingsByAssetId,
      activityCurvesByAssetId: signals.activityCurvesByAssetId,
      silenceIntervalsByAssetId: signals.silenceIntervalsByAssetId,
      targetVideoTrackId: request.targetVideoTrackId,
      placementMode: request.placementMode,
      musicRhythm: await this.musicRhythm(request.project, request.finishingOptions),
      finishingOptions: request.finishingOptions
    })

    if (!result.ok) {
      logger.warn('creative-timeline-draft', 'Creative draft compilation rejected', {
        planId: request.planId,
        code: result.code,
        reason: result.errors[0]
      })
      throw new IpcAppError(
        result.code === 'STALE_PLAN' ? 'INVALID_PROJECT' : 'INVALID_PAYLOAD',
        result.errors.join(' ')
      )
    }

    logger.info('creative-timeline-draft', 'Compiled multi-asset creative timeline draft', {
      draftId: result.draft.draftId,
      planId: result.draft.planId,
      clips: result.draft.executionReport.appliedClipCount,
      assets: result.draft.executionReport.assetCount,
      effects: result.draft.executionReport.attachedEffectCount,
      overlays: result.draft.executionReport.textOverlayCount
    })
    return result.draft
  }

  async validateForApply(
    request: ValidateCreativeDraftApplyRequest
  ): Promise<ValidateCreativeDraftApplyResponse> {
    const errors: string[] = []
    const warnings: string[] = []
    const { draft, project, existingClipEffects } = request

    if (draft.projectId !== project.id) {
      return {
        valid: false,
        errors: ['Creative draft does not belong to the active project.'],
        warnings
      }
    }

    const currentRevision = computeProjectRevision(project)
    if (draft.projectRevision !== currentRevision) {
      errors.push(
        'Project timeline or assets changed after this creative draft was compiled. Recompile before applying.'
      )
    }

    const plan = await this.creativePlanStore.getById(draft.planId)
    if (!plan) {
      errors.push(`Source creative plan "${draft.planId}" is no longer available.`)
      return { valid: false, errors, warnings }
    }

    const understanding = await this.footageUnderstandingService.getProjectUnderstanding(project.id)
    if (!understanding) {
      errors.push('Project footage understanding is missing.')
      return { valid: false, errors, warnings }
    }

    if (draft.projectFingerprint !== understanding.projectFingerprint) {
      errors.push('Project footage or analysis changed since this creative draft was compiled.')
    }

    let durations: Record<string, number>
    try {
      durations = await this.probeAssetDurations(
        project,
        [...plan.shotSelections.map((s) => s.assetId), ...(draft.finishingOptions?.musicAssetId ? [draft.finishingOptions.musicAssetId] : []), ...(draft.finishingOptions?.soundAccentAssetId ? [draft.finishingOptions.soundAccentAssetId] : [])]
      )
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Unable to probe source media assets.')
      return { valid: false, errors, warnings }
    }

    const signals = await this.gatherEditorialSignals(
      project,
      understanding,
      plan.shotSelections.map((s) => s.assetId)
    )

    const recompiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      existingClipEffects,
      currentProjectFingerprint: understanding.projectFingerprint,
      authoritativeDurationsByAssetId: durations,
      shotTypesByShotId: this.buildShotTypeMap(understanding, plan),
      assetUnderstandingsByAssetId: signals.assetUnderstandingsByAssetId,
      activityCurvesByAssetId: signals.activityCurvesByAssetId,
      silenceIntervalsByAssetId: signals.silenceIntervalsByAssetId,
      targetVideoTrackId: draft.targetVideoTrackId,
      placementMode: draft.placementMode,
      musicRhythm: await this.musicRhythm(project, draft.finishingOptions),
      finishingOptions: draft.finishingOptions
    })

    if (!recompiled.ok) {
      errors.push(...recompiled.errors)
    } else if (
      recompiled.draft.draftId !== draft.draftId ||
      JSON.stringify(recompiled.draft.proposedNextTracks) !==
        JSON.stringify(draft.proposedNextTracks) ||
      JSON.stringify(recompiled.draft.proposedNextClipEffects) !==
        JSON.stringify(draft.proposedNextClipEffects) ||
      JSON.stringify(recompiled.draft.proposedTextOverlays) !==
        JSON.stringify(draft.proposedTextOverlays)
    ) {
      errors.push('Creative draft failed integrity verification against current project and plan.')
    }

    return { valid: errors.length === 0, errors, warnings }
  }
}
