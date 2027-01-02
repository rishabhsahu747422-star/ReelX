import { z } from 'zod'
import { getStudioInstructionMode, permitsSuggestedText, TRANSCRIPT_CAPTION_REQUEST } from './studioModes'
import { collectEditSpeech, createSpeechCaptions, createMusicGainKeyframes, selectSoundAccentCuts, CaptionStyleSchema } from './creativeFinishing'
import { buildMotionFinishing, MotionStyleSchema } from './motionFinishing'
import { alignMusicToCuts } from './musicBeatAlignment'
import type { AudioRhythmProfile } from './analysis'
import { sanitizeUserFacingWarnings } from './candidatePlanning'
import {
  DEFAULT_CONTENT_FORMAT_REGISTRY,
  type ContentFormatRegistry
} from './contentFormats'
import type { SilenceInterval, VisualActivityCurve } from './analysis'
import {
  adjustIntervalToAvoidAnomalies,
  buildEditorialMomentsForAsset,
  MAX_EDITORIAL_MOMENTS_PER_SCENE,
  validateMomentProvenance,
  validateSceneBoundaryIntegrity,
  type EditorialMomentCandidate
} from './editorialMoments'
import { findOverlappingUnifiedSegment, type AssetFootageUnderstanding } from './footageUnderstanding'
import {
  CREATIVE_EDIT_PLAN_SCHEMA_VERSION,
  MIN_EFFECTIVE_CROSSFADE_US,
  SAFE_MAX_PLAYBACK_RATE,
  SAFE_MIN_PLAYBACK_RATE,
  SHOT_ROLES,
  buildDeterministicPacingSummary,
  buildDeterministicRoleSummary,
  computeAssetCoverageReport,
  detectIncludedAssetExclusionContradiction,
  toConceptualStoryRole,
  validatePacingDurationConsistency,
  validateStoryRoleOrdering,
  type CreativeEditPlan,
  type ShotRole
} from './creativeEditPlan'
import {
  ClipEffectInstanceSchema,
  ClipEffectsMapSchema,
  getEditingToolDescriptor,
  type ClipEffectInstance,
  type ClipEffectsMap
} from './editingTools'
import { pruneClipEffectsMap } from './effectStack'
import { ProjectSchema, TrackSchema, type Project, type TimelineClip, type Track } from './project'
import { TextOverlaySchema, type TextOverlay } from './textOverlays'
import {
  findTrackReferentialIntegrityError,
  getClipTimelineDurationUs,
  getClipTimelineEndUs,
  getFrameDurationUs,
  snapToFrameUs
} from './timeline'
import { computeProjectRevision } from './timelineDraft'

/**
 * Shared deterministic M19.5 Multi-Asset Creative Timeline Compiler.
 *
 * Converts a validated M19.4 `CreativeEditPlan` into an executable, non-destructive
 * timeline draft containing:
 * - Multi-asset canonical `Track[]` (`proposedNextTracks`) aligned to rational FPS boundaries.
 * - Validated M18 `ClipEffectsMap` (`proposedNextClipEffects`) atomically attached per clip.
 * - Validated UTF-8 `TextOverlay[]` (`proposedTextOverlays`) converted from quote/caption suggestions.
 * - Explicit `executionReport` documenting every applied and skipped/unsupported request.
 *
 * Zero AI provider calls, zero shell commands, zero FFmpeg args, zero mutation of input `project`.
 */

export const CREATIVE_TIMELINE_DRAFT_SCHEMA_VERSION = 1 as const

export const CreativeFinishingOptionsSchema = z.object({
  autoCaptions: z.boolean(),
  musicAssetId: z.string().min(1).max(128).nullable(),
  soundAccentAssetId: z.string().min(1).max(128).nullable().optional(),
  motionStyle: MotionStyleSchema.optional(),
  captionStyle: CaptionStyleSchema.optional(),
  syncMusicBeats: z.boolean().optional()
}).strict()
export type CreativeFinishingOptions = z.infer<typeof CreativeFinishingOptionsSchema>

export const CreativeDraftPlacementModeSchema = z.enum(['append', 'replace_timeline'])
export type CreativeDraftPlacementMode = z.infer<typeof CreativeDraftPlacementModeSchema>

export const CreativeDraftProposedClipSchema = z
  .object({
    clipId: z.string().min(1).max(128),
    shotId: z.string().min(1).max(64),
    assetId: z.string().min(1).max(128),
    trackId: z.string().min(1).max(128),
    role: z.enum(SHOT_ROLES),
    sourceStartUs: z.number().int().nonnegative(),
    sourceEndUs: z.number().int().positive(),
    timelineStartUs: z.number().int().nonnegative(),
    timelineEndUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    playbackRate: z.number().finite().min(SAFE_MIN_PLAYBACK_RATE).max(SAFE_MAX_PLAYBACK_RATE),
    attachedEffectCount: z.number().int().nonnegative(),
    rationale: z.string().min(1),
    originalSceneStartUs: z.number().int().nonnegative().optional(),
    originalSceneEndUs: z.number().int().positive().optional(),
    originalSceneDurationUs: z.number().int().positive().optional(),
    trimmedFromScene: z.boolean().optional(),
    momentId: z.string().nullable().optional(),
    momentReason: z.string().nullable().optional(),
    momentEvidence: z.array(z.string()).optional(),
    provenanceStatus: z.enum(['verified', 'unavailable', 'invalid']).optional(),
    adjustedByValidation: z.boolean().optional(),
    adjustmentReason: z.string().nullable().optional()
  })
  .strict()
export type CreativeDraftProposedClip = z.infer<typeof CreativeDraftProposedClipSchema>

export const CreativeDraftSkippedEffectSchema = z
  .object({
    shotId: z.string().min(1).max(64),
    toolId: z.string().min(1).max(64),
    reason: z.string().min(1).max(400)
  })
  .strict()
export type CreativeDraftSkippedEffect = z.infer<typeof CreativeDraftSkippedEffectSchema>

export const CreativeDraftTransitionSummarySchema = z
  .object({
    clipIndex: z.number().int().nonnegative(),
    clipId: z.string().min(1).max(128),
    shotId: z.string().min(1).max(64),
    assetId: z.string().min(1).max(128),
    kind: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    kindLabel: z.enum(['crossfade', 'fade_to_black', 'dip_to_black']),
    fromClipId: z.string().min(1).max(128).nullable(),
    fromShotId: z.string().min(1).max(64).nullable(),
    fromAssetId: z.string().min(1).max(128).nullable(),
    requestedDurationUs: z.number().int().nonnegative(),
    effectiveDurationUs: z.number().int().nonnegative(),
    clamped: z.boolean(),
    explanation: z.string().min(1).max(500)
  })
  .strict()
export type CreativeDraftTransitionSummary = z.infer<typeof CreativeDraftTransitionSummarySchema>

export const CreativeDraftAssetCoverageEntrySchema = z
  .object({
    assetId: z.string().min(1).max(128),
    fileName: z.string().nullable(),
    included: z.boolean(),
    clipCount: z.number().int().nonnegative(),
    totalDurationUs: z.number().int().nonnegative(),
    usageKind: z.enum(['single_opening_shot', 'single_shot', 'multi_shot', 'excluded']),
    reason: z.string().min(1).max(500)
  })
  .strict()
export type CreativeDraftAssetCoverageEntry = z.infer<typeof CreativeDraftAssetCoverageEntrySchema>

export const CreativeDraftConsistencyChecksSchema = z
  .object({
    valid: z.boolean(),
    errors: z.array(z.string()),
    warnings: z.array(z.string())
  })
  .strict()
export type CreativeDraftConsistencyChecks = z.infer<typeof CreativeDraftConsistencyChecksSchema>

export const CreativeDraftExecutionReportSchema = z
  .object({
    appliedClipCount: z.number().int().nonnegative(),
    assetCount: z.number().int().nonnegative(),
    attachedEffectCount: z.number().int().nonnegative(),
    skippedEffectCount: z.number().int().nonnegative(),
    textOverlayCount: z.number().int().nonnegative(),
    generatedCaptionCount: z.number().int().nonnegative().optional(),
    musicClipCount: z.number().int().nonnegative().optional(),
    soundAccentClipCount: z.number().int().nonnegative().optional(),
    motionClipCount: z.number().int().nonnegative().optional(),
    musicBeatAlignedCuts: z.number().int().nonnegative().optional(),
    musicBeatCandidateCuts: z.number().int().nonnegative().optional(),
    musicBeatOffsetUs: z.number().int().nonnegative().optional(),
    preservedUnrelatedClipCount: z.number().int().nonnegative(),
    totalOutputDurationUs: z.number().int().nonnegative(),
    rawSequenceDurationUs: z.number().int().nonnegative().optional(),
    totalTransitionOverlapUs: z.number().int().nonnegative().optional(),
    planEstimatedDurationUs: z.number().int().nonnegative().optional(),
    durationDeltaUs: z.number().int().optional(),
    pacingSummary: z.string().optional(),
    roleSummary: z.string().optional(),
    transitions: z.array(CreativeDraftTransitionSummarySchema).optional(),
    assetCoverage: z.array(CreativeDraftAssetCoverageEntrySchema).optional(),
    includedAssetIds: z.array(z.string()).optional(),
    excludedAssetIds: z.array(z.string()).optional(),
    consistencyChecks: CreativeDraftConsistencyChecksSchema.optional(),
    skippedEffects: z.array(CreativeDraftSkippedEffectSchema),
    unsupportedCapabilityWarnings: z.array(z.string()),
    warnings: z.array(z.string())
  })
  .strict()
export type CreativeDraftExecutionReport = z.infer<typeof CreativeDraftExecutionReportSchema>

export const CreativeTimelineDraftSchema = z
  .object({
    schemaVersion: z.literal(CREATIVE_TIMELINE_DRAFT_SCHEMA_VERSION),
    draftId: z.string().min(1).max(128),
    planId: z.string().min(1).max(128),
    planTitle: z.string().min(1).max(160),
    selectedFormatId: z.string().min(1).max(64),
    projectId: z.string().min(1).max(128),
    projectRevision: z.string().min(1).max(64),
    projectFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    targetVideoTrackId: z.string().min(1).max(128),
    placementMode: CreativeDraftPlacementModeSchema,
    finishingOptions: CreativeFinishingOptionsSchema.optional(),
    proposedClips: z.array(CreativeDraftProposedClipSchema),
    proposedNextTracks: z.array(TrackSchema),
    proposedNextClipEffects: ClipEffectsMapSchema,
    proposedTextOverlays: z.array(TextOverlaySchema),
    executionReport: CreativeDraftExecutionReportSchema
  })
  .strict()
export type CreativeTimelineDraft = z.infer<typeof CreativeTimelineDraftSchema>

export const CompileCreativeTimelineDraftRequestSchema = z
  .object({
    planId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    project: ProjectSchema,
    existingClipEffects: ClipEffectsMapSchema.optional(),
    targetVideoTrackId: z.string().trim().min(1).max(128).optional(),
    placementMode: CreativeDraftPlacementModeSchema.default('append'),
    finishingOptions: CreativeFinishingOptionsSchema.optional()
  })
  .strict()
export type CompileCreativeTimelineDraftRequest = z.infer<
  typeof CompileCreativeTimelineDraftRequestSchema
>

export const ValidateCreativeDraftApplyRequestSchema = z
  .object({
    draft: CreativeTimelineDraftSchema,
    project: ProjectSchema,
    existingClipEffects: ClipEffectsMapSchema.optional()
  })
  .strict()
export type ValidateCreativeDraftApplyRequest = z.infer<
  typeof ValidateCreativeDraftApplyRequestSchema
>

export const ValidateCreativeDraftApplyResponseSchema = z
  .object({
    valid: z.boolean(),
    errors: z.array(z.string()),
    warnings: z.array(z.string())
  })
  .strict()
export type ValidateCreativeDraftApplyResponse = z.infer<
  typeof ValidateCreativeDraftApplyResponseSchema
>

function deterministicHashHex(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0')
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0')
  return `${p1}${p2}`
}

export type CompileCreativeDraftResult =
  | { ok: true; draft: CreativeTimelineDraft }
  | {
      ok: false
      code: 'INVALID_PLAN' | 'INVALID_PROJECT' | 'STALE_PLAN' | 'INVALID_TARGET'
      errors: string[]
    }

const ROLE_TEXT_Y_POSITION: Record<string, number> = {
  title: 0.45,
  quote: 0.52,
  callout: 0.22,
  caption: 0.82
}

export function shouldPreserveFullFraming(params: {
  sourceWidth: number | null | undefined
  sourceHeight: number | null | undefined
  targetWidth: number
  targetHeight: number
  shotType?: string | null
  requestedMode: number
  requestedZoom: number
}): { preserve: boolean; reason: string | null } {
  const sw = params.sourceWidth ?? 0
  const sh = params.sourceHeight ?? 0
  if (sw > 0 && sh > 0 && params.targetWidth > 0 && params.targetHeight > 0) {
    const sourcePortrait = sh > sw
    const targetPortrait = params.targetHeight > params.targetWidth
    const sourceLandscape = sw > sh
    const targetLandscape = params.targetWidth > params.targetHeight
    if ((sourcePortrait && targetLandscape) || (sourceLandscape && targetPortrait)) {
      if (params.requestedMode !== 0 || params.requestedZoom > 1.01) {
        return {
          preserve: true,
          reason: `Preserved full framing (mode:fit, zoom:1) because source (${sw}×${sh}) and timeline (${params.targetWidth}×${params.targetHeight}) orientations differ.`
        }
      }
    }
  }

  if (
    (params.shotType === 'closeup' || params.shotType === 'selfie_vlog') &&
    params.requestedZoom > 1.15
  ) {
    return {
      preserve: true,
      reason: `Clamped zoom from ${params.requestedZoom.toFixed(2)}× to 1.0× (fit) on ${params.shotType} shot to avoid cropping subject/face without face tracking.`
    }
  }

  return { preserve: false, reason: null }
}

/**
 * Compiles a validated M19.4 CreativeEditPlan into a deterministic multi-asset TimelineDraft
 * with frame-aligned clips, attached M18 effect stacks, and validated UTF-8 text overlays.
 */
export function compileCreativeEditPlanToDraft(params: {
  plan: CreativeEditPlan
  project: Project
  existingClipEffects?: ClipEffectsMap
  currentProjectFingerprint: string
  authoritativeDurationsByAssetId?: Readonly<Record<string, number>>
  shotTypesByShotId?: Readonly<Record<string, string | null>>
  assetUnderstandingsByAssetId?: Readonly<Record<string, AssetFootageUnderstanding | undefined>>
  activityCurvesByAssetId?: Readonly<Record<string, VisualActivityCurve | null | undefined>>
  silenceIntervalsByAssetId?: Readonly<Record<string, readonly SilenceInterval[] | undefined>>
  musicRhythm?: AudioRhythmProfile
  formatRegistry?: ContentFormatRegistry
  targetVideoTrackId?: string
  placementMode?: CreativeDraftPlacementMode
  finishingOptions?: CreativeFinishingOptions
}): CompileCreativeDraftResult {
  const { plan, project, currentProjectFingerprint } = params
  const placementMode: CreativeDraftPlacementMode = params.placementMode ?? 'append'
  const errors: string[] = []
  const warnings: string[] = sanitizeUserFacingWarnings(plan.warnings)
  const unsupportedWarnings: string[] = sanitizeUserFacingWarnings(plan.unsupportedCapabilityWarnings)
  const skippedEffects: CreativeDraftSkippedEffect[] = []

  if (plan.schemaVersion !== CREATIVE_EDIT_PLAN_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: [`Unsupported creative plan schema version: ${plan.schemaVersion}.`]
    }
  }

  if (plan.projectId !== project.id) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: [`Plan belongs to project "${plan.projectId}", not active project "${project.id}".`]
    }
  }

  if (plan.projectFingerprint !== currentProjectFingerprint) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      errors: [
        'This creative edit plan is stale because project footage or analysis changed. Regenerate the plan before compiling.'
      ]
    }
  }

  const videoTracks = project.tracks.filter((t) => t.type === 'video')
  if (videoTracks.length === 0) {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      errors: ['The active project has no video track to receive generated clips.']
    }
  }
  const targetTrack = params.targetVideoTrackId
    ? videoTracks.find((t) => t.id === params.targetVideoTrackId)
    : videoTracks[0]
  if (!targetTrack) {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      errors: [`Target video track "${params.targetVideoTrackId}" does not exist or is not a video track.`]
    }
  }

  const assetMap = new Map(project.assets.map((a) => [a.id, a]))
  const seenShotIds = new Set<string>()
  const frameUs = getFrameDurationUs(project.settings)

  const formatProfileForValidation =
    (params.formatRegistry ?? DEFAULT_CONTENT_FORMAT_REGISTRY).get(plan.selectedFormatId) ??
    DEFAULT_CONTENT_FORMAT_REGISTRY.get('custom')!
  const knownMomentsAll: EditorialMomentCandidate[] = []
  if (params.assetUnderstandingsByAssetId) {
    for (const aUnd of Object.values(params.assetUnderstandingsByAssetId)) {
      if (!aUnd || !aUnd.sourceAvailable) continue
      knownMomentsAll.push(
        ...buildEditorialMomentsForAsset({
          understanding: aUnd,
          activityCurve: params.activityCurvesByAssetId?.[aUnd.assetId] ?? null,
          silenceIntervals: params.silenceIntervalsByAssetId?.[aUnd.assetId],
          formatProfile: formatProfileForValidation,
          maxMomentsPerScene: MAX_EDITORIAL_MOMENTS_PER_SCENE
        })
      )
    }
  }

  // Validate all shots BEFORE generating any track mutations (M19.10 strict scene-boundary & provenance checks)
  for (const shot of plan.shotSelections) {
    if (seenShotIds.has(shot.shotId)) {
      errors.push(`Duplicate shotId "${shot.shotId}" in creative edit plan.`)
      continue
    }
    seenShotIds.add(shot.shotId)

    const asset = assetMap.get(shot.assetId)
    if (!asset) {
      errors.push(`Shot "${shot.shotId}" references missing project asset "${shot.assetId}".`)
      continue
    }
    if (asset.mediaType !== 'video' && asset.mediaType !== 'image') {
      errors.push(
        `Shot "${shot.shotId}" references "${asset.mediaType}" asset "${shot.assetId}", which cannot be placed on a video track.`
      )
      continue
    }
    const authDurationUs = Math.max(
      0,
      params.authoritativeDurationsByAssetId?.[shot.assetId] ?? asset.durationUs
    )
    if (asset.mediaType === 'video') {
      if (authDurationUs <= 0) {
        errors.push(`Source duration is unavailable for video asset "${shot.assetId}".`)
        continue
      }
      if (shot.sourceEndUs > authDurationUs) {
        errors.push(
          `Shot "${shot.shotId}" sourceEndUs (${shot.sourceEndUs}) exceeds asset "${shot.assetId}" duration (${authDurationUs}).`
        )
      }
    }
    if (shot.sourceEndUs <= shot.sourceStartUs) {
      errors.push(`Shot "${shot.shotId}" has invalid source interval [${shot.sourceStartUs}, ${shot.sourceEndUs}].`)
    }

    const assetUnd = params.assetUnderstandingsByAssetId?.[shot.assetId]
    if (assetUnd) {
      const sceneBoundary = shot.sceneId !== null
        ? (assetUnd.sceneBoundaries.find((s) => s.sceneId === shot.sceneId) ?? null)
        : null
      if (shot.sceneId !== null) {
        const boundaryCheck = validateSceneBoundaryIntegrity({
          shotId: shot.shotId,
          assetId: shot.assetId,
          sceneId: shot.sceneId,
          sourceStartUs: shot.sourceStartUs,
          sourceEndUs: shot.sourceEndUs,
          sceneBoundary,
          assetDurationUs: authDurationUs
        })
        errors.push(...boundaryCheck.errors)
      }
      const provCheck = validateMomentProvenance({
        shotId: shot.shotId,
        assetId: shot.assetId,
        sceneId: shot.sceneId,
        sourceStartUs: shot.sourceStartUs,
        sourceEndUs: shot.sourceEndUs,
        momentId: shot.momentId,
        originalSceneStartUs: shot.originalSceneStartUs,
        originalSceneEndUs: shot.originalSceneEndUs,
        sceneBoundary,
        knownMoments: knownMomentsAll
      })
      errors.push(...provCheck.errors)
      warnings.push(...provCheck.warnings)
    }
  }

  if (errors.length > 0) {
    return { ok: false, code: 'INVALID_PLAN', errors }
  }

  // Clone canonical tracks without mutating input project
  const nextTracks: Track[] = structuredClone(project.tracks.filter((track) =>
    !(params.finishingOptions && placementMode === 'replace_timeline' &&
      track.type === 'audio' && ((track.id.startsWith('cmusic_') && track.name === 'AI music bed') || (track.id.startsWith('csfx_') && track.name === 'AI sound accents')))
  )) as Track[]
  const nextTargetTrack = nextTracks.find((t) => t.id === targetTrack.id)!
  let preservedUnrelatedClipCount = 0

  for (const t of nextTracks) {
    if (t.id !== targetTrack.id) {
      preservedUnrelatedClipCount += t.clips.length
    }
  }

  let cursorUs = 0
  if (placementMode === 'replace_timeline') {
    nextTargetTrack.clips = []
  } else {
    preservedUnrelatedClipCount += nextTargetTrack.clips.length
    for (const c of nextTargetTrack.clips) {
      const end = getClipTimelineEndUs(c)
      if (end > cursorUs) cursorUs = end
    }
    // Snap starting offset to rational frame grid
    cursorUs = snapToFrameUs(cursorUs, project.settings)
  }

  const sequenceStartUs = cursorUs
  const usedClipIds = new Set<string>()
  for (const t of nextTracks) {
    for (const c of t.clips) usedClipIds.add(c.id)
  }

  // Preserve existing clip effects for surviving clips; clone cleanly
  const nextEffects: ClipEffectsMap = params.existingClipEffects
    ? (structuredClone(params.existingClipEffects) as ClipEffectsMap)
    : {}

  const proposedClips: CreativeDraftProposedClip[] = []
  const usedAssetIds = new Set<string>()
  let attachedEffectCount = 0
  let motionClipCount = 0
  let lastMotionUs = -Infinity

  for (let i = 0; i < plan.shotSelections.length; i += 1) {
    const shot = plan.shotSelections[i]!
    const asset = assetMap.get(shot.assetId)!
    const rate = Math.max(SAFE_MIN_PLAYBACK_RATE, Math.min(SAFE_MAX_PLAYBACK_RATE, shot.playbackRate))
    const formatProfile = (params.formatRegistry ?? DEFAULT_CONTENT_FORMAT_REGISTRY).get(plan.selectedFormatId)
      ?? DEFAULT_CONTENT_FORMAT_REGISTRY.get('custom')!
    const assetUnd = params.assetUnderstandingsByAssetId?.[shot.assetId]
    const sceneBoundary =
      assetUnd && shot.sceneId !== null
        ? (assetUnd.sceneBoundaries.find((s) => s.sceneId === shot.sceneId) ?? null)
        : null
    // Strict sceneId lookup when sceneId is specified — NEVER borrow an adjacent scene's segment.
    const matchedSeg = assetUnd
      ? findOverlappingUnifiedSegment(assetUnd.segments, shot.sceneId, shot.sourceStartUs, shot.sourceEndUs)
      : undefined

    let effectiveStartUs = shot.sourceStartUs
    let effectiveEndUs = shot.sourceEndUs
    let adjustedByValidation = false
    let adjustmentReason: string | null = null
    let momentId: string | null = shot.momentId ?? null
    let momentReason: string | null = shot.trimReason ?? null
    let momentEvidence: string[] = [...(shot.momentEvidence ?? [])]

    const originalSceneStartUs =
      sceneBoundary?.startUs ?? shot.originalSceneStartUs ?? matchedSeg?.startUs ?? shot.sourceStartUs
    const originalSceneEndUs =
      sceneBoundary?.endUs ?? shot.originalSceneEndUs ?? matchedSeg?.endUs ?? shot.sourceEndUs

    // Authoritative M19.9/M19.10 anomaly-boundary protection strictly inside the same scene (never silent!).
    if (assetUnd && (params.activityCurvesByAssetId?.[shot.assetId] || params.silenceIntervalsByAssetId?.[shot.assetId])) {
      const moments = knownMomentsAll.filter((m) => m.assetId === shot.assetId)
      const sceneMoments = matchedSeg
        ? moments.filter((m) => m.assetId === shot.assetId && m.sceneId === matchedSeg.sceneId && m.endUs > matchedSeg.startUs && m.startUs < matchedSeg.endUs)
        : []
      const excludedRegions = sceneMoments.flatMap((m) => m.excludedRegions)
      const adj = adjustIntervalToAvoidAnomalies({
        startUs: effectiveStartUs,
        endUs: effectiveEndUs,
        sceneBoundary,
        excludedRegions,
        minKeepUs: Math.min(formatProfile.preferredPacing.minShotUs, frameUs * 12)
      })
      if (adj.adjusted) {
        effectiveStartUs = adj.startUs
        effectiveEndUs = adj.endUs
        adjustedByValidation = true
        adjustmentReason = adj.reason
        warnings.push(
          `Shot "${shot.shotId}" adjusted deterministically to avoid scene anomaly: ${adj.reason}.`
        )
      }
      if (!momentId && sceneMoments[0]) {
        const bestMatch =
          sceneMoments.find(
            (m) => Math.abs(m.startUs - effectiveStartUs) < 1_000_000 && Math.abs(m.endUs - effectiveEndUs) < 1_000_000
          ) ?? sceneMoments[0]
        momentId = bestMatch.momentId
        if (!momentReason) momentReason = bestMatch.reason
        if (momentEvidence.length === 0) momentEvidence = [...bestMatch.evidenceSignals]
      }
    }
    const clipProvCheck = assetUnd
      ? validateMomentProvenance({
          shotId: shot.shotId,
          assetId: shot.assetId,
          sceneId: shot.sceneId,
          sourceStartUs: effectiveStartUs,
          sourceEndUs: effectiveEndUs,
          momentId,
          originalSceneStartUs: sceneBoundary?.startUs,
          originalSceneEndUs: sceneBoundary?.endUs,
          sceneBoundary,
          knownMoments: knownMomentsAll
        })
      : { status: 'unavailable' as const }

    const rawSourceDur = Math.max(frameUs, effectiveEndUs - effectiveStartUs)
    const maxSourceDur =
      asset.mediaType === 'video'
        ? Math.max(rawSourceDur, params.authoritativeDurationsByAssetId?.[shot.assetId] ?? asset.durationUs)
        : Number.MAX_SAFE_INTEGER

    // Align source end cleanly to rational frame duration without overflowing source media OR scene boundary (M19.10).
    const rawTimelineDurUs = Math.max(frameUs, Math.round(rawSourceDur / rate))
    const snappedTimelineDurUs = Math.max(frameUs, snapToFrameUs(rawTimelineDurUs, project.settings))
    let alignedSourceEndUs = effectiveStartUs + Math.round(snappedTimelineDurUs * rate)
    if (asset.mediaType === 'video') {
      alignedSourceEndUs = Math.min(alignedSourceEndUs, maxSourceDur)
    }
    if (sceneBoundary) {
      alignedSourceEndUs = Math.min(alignedSourceEndUs, sceneBoundary.endUs)
      effectiveStartUs = Math.max(effectiveStartUs, sceneBoundary.startUs)
    }
    if (alignedSourceEndUs <= effectiveStartUs) {
      alignedSourceEndUs = sceneBoundary ? Math.min(effectiveEndUs, sceneBoundary.endUs) : effectiveEndUs
    }

    const baseClipId = `crc_${deterministicHashHex(`${plan.planId}|${i}|${shot.shotId}|${shot.assetId}|${effectiveStartUs}|${alignedSourceEndUs}`)}`
    let clipId = baseClipId
    if (usedClipIds.has(clipId)) {
      let n = 2
      while (usedClipIds.has(`${baseClipId}_${n}`)) n += 1
      clipId = `${baseClipId}_${n}`
    }
    usedClipIds.add(clipId)

    const timelineClip: TimelineClip = {
      id: clipId,
      assetId: shot.assetId,
      timelineStartUs: cursorUs,
      sourceStartUs: effectiveStartUs,
      sourceEndUs: alignedSourceEndUs,
      playbackRate: Number(rate.toFixed(3))
    }

    const clipDurUs = getClipTimelineDurationUs(timelineClip)

    // Validate & attach M18 editing tool effects atomically
    let clipStack: ClipEffectInstance[] = []
    for (let fxIdx = 0; fxIdx < shot.recommendedEffects.length; fxIdx += 1) {
      const rec = shot.recommendedEffects[fxIdx]!
      const descriptor = getEditingToolDescriptor(rec.toolId)
      if (!descriptor) {
        const reason = `Tool "${rec.toolId}" is not registered in the M18 Editing Tool Registry.`
        skippedEffects.push({ shotId: shot.shotId, toolId: rec.toolId, reason })
        unsupportedWarnings.push(`Skipped effect "${rec.toolId}" on shot "${shot.shotId}": ${reason}`)
        continue
      }
      if (!descriptor.supportedMediaTypes.includes(asset.mediaType)) {
        const reason = `Tool "${rec.toolId}" does not support "${asset.mediaType}" media.`
        skippedEffects.push({ shotId: shot.shotId, toolId: rec.toolId, reason })
        warnings.push(`Skipped effect "${rec.toolId}" on shot "${shot.shotId}": ${reason}`)
        continue
      }
      const parsedParams = descriptor.paramsSchema.safeParse({
        ...descriptor.defaultParams,
        ...rec.params
      })
      if (!parsedParams.success) {
        const reason = parsedParams.error.issues[0]?.message ?? 'Parameter validation failed.'
        skippedEffects.push({ shotId: shot.shotId, toolId: rec.toolId, reason })
        warnings.push(`Skipped invalid params for "${rec.toolId}" on shot "${shot.shotId}": ${reason}`)
        continue
      }

      let finalParams: Record<string, number> = { ...parsedParams.data }
      if (descriptor.toolId === 'transform.crop_fit') {
        const guard = shouldPreserveFullFraming({
          sourceWidth: asset.width,
          sourceHeight: asset.height,
          targetWidth: project.settings.width,
          targetHeight: project.settings.height,
          shotType: params.shotTypesByShotId?.[shot.shotId] ?? null,
          requestedMode: Math.round(finalParams['mode'] ?? 0),
          requestedZoom: finalParams['zoom'] ?? 1
        })
        if (guard.preserve) {
          finalParams = { mode: 0, zoom: 1, panX: 0, panY: 0 }
          if (guard.reason) {
            warnings.push(`Shot "${shot.shotId}": ${guard.reason}`)
          }
        }
      }

      const fxId = `cfx_${deterministicHashHex(`${clipId}|${fxIdx}|${rec.toolId}`)}`
      const instanceCandidate = {
        id: fxId,
        toolId: descriptor.toolId,
        enabled: true,
        params: finalParams
      }
      const validatedInstance = ClipEffectInstanceSchema.safeParse(instanceCandidate)
      if (!validatedInstance.success) {
        const reason = validatedInstance.error.issues[0]?.message ?? 'Effect schema rejected.'
        skippedEffects.push({ shotId: shot.shotId, toolId: rec.toolId, reason })
        continue
      }
      clipStack.push(validatedInstance.data)
      attachedEffectCount += 1
    }

    const motionStyle = params.finishingOptions?.motionStyle
    // Avoid decorating every cut: small number of intentional accents, using
    // clip-local timeline keyframes after frame alignment.
    if (motionStyle && motionStyle !== 'off' && motionClipCount < 8 &&
        cursorUs - lastMotionUs >= (motionStyle === 'dynamic' ? 2_800_000 : 4_000_000)) {
      const motion = buildMotionFinishing({
        style: motionStyle, instructions: plan.customInstructions, formatId: plan.selectedFormatId,
        role: toConceptualStoryRole(shot.role), durationUs: clipDurUs,
        sourceWidth: asset.width, sourceHeight: asset.height,
        outputWidth: project.settings.width, outputHeight: project.settings.height,
        segment: matchedSeg && Math.min(matchedSeg.endUs, alignedSourceEndUs) - Math.max(matchedSeg.startUs, effectiveStartUs) >=
          0.75 * (alignedSourceEndUs - effectiveStartUs) ? matchedSeg : undefined,
        existingEffects: clipStack, effectId: `cfx_${deterministicHashHex(clipId + '|motion')}`, ordinal: motionClipCount
      })
      if (motion.preset) {
        attachedEffectCount += motion.effects.length - clipStack.length
        clipStack = motion.effects
        lastMotionUs = cursorUs
        motionClipCount += 1
      }
    }

    if (clipStack.length > 0) {
      nextEffects[clipId] = clipStack
    }

    nextTargetTrack.clips.push(timelineClip)
    usedAssetIds.add(shot.assetId)
    const origSceneDurUs = Math.max(1, originalSceneEndUs - originalSceneStartUs)
    const trimmedFromScene =
      timelineClip.sourceStartUs > originalSceneStartUs + 250_000 ||
      timelineClip.sourceEndUs < originalSceneEndUs - 250_000
    proposedClips.push({
      clipId,
      shotId: shot.shotId,
      assetId: shot.assetId,
      trackId: nextTargetTrack.id,
      role: shot.role as ShotRole,
      sourceStartUs: timelineClip.sourceStartUs,
      sourceEndUs: timelineClip.sourceEndUs,
      timelineStartUs: cursorUs,
      timelineEndUs: cursorUs + clipDurUs,
      durationUs: clipDurUs,
      playbackRate: timelineClip.playbackRate,
      attachedEffectCount: clipStack.length,
      rationale: shot.rationale,
      originalSceneStartUs,
      originalSceneEndUs,
      originalSceneDurationUs: origSceneDurUs,
      trimmedFromScene,
      momentId,
      momentReason,
      momentEvidence,
      provenanceStatus: clipProvCheck.status,
      adjustedByValidation,
      adjustmentReason
    })
    cursorUs += clipDurUs
  }

  if (proposedClips.length === 0) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: ['Creative edit plan produced zero usable timeline clips.']
    }
  }

  // Sort track clips deterministically
  nextTargetTrack.clips.sort((a, b) => a.timelineStartUs - b.timelineStartUs || a.id.localeCompare(b.id))

  // Strict canonical referential integrity check
  const integrityError = findTrackReferentialIntegrityError(nextTracks, project.assets)
  if (integrityError !== null) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      errors: [`Compiled creative draft failed canonical integrity validation: ${integrityError}`]
    }
  }

  // Prune effects strictly to surviving clip IDs
  const validClipIds = new Set(nextTracks.flatMap((t) => t.clips.map((c) => c.id)))
  const prunedEffects = pruneClipEffectsMap(nextEffects, validClipIds)

  // Compute real rendered duration accounting for clamped xfade overlaps (mirrors export.ts).
  const rawSequenceDurationUs = cursorUs - sequenceStartUs
  const compiledTransitions: CreativeDraftTransitionSummary[] = []
  let totalTransitionOverlapUs = 0
  for (let i = 0; i < proposedClips.length; i += 1) {
    const clip = proposedClips[i]!
    const stack = prunedEffects[clip.clipId] ?? []
    const xf = stack.find((fx) => fx.enabled && fx.toolId === 'transition.fade')
    if (!xf) continue
    const rawKind = Math.round(xf.params['kind'] ?? 0)
    const kind: 0 | 1 | 2 = rawKind === 1 ? 1 : rawKind === 2 ? 2 : 0
    const kindLabel = kind === 1 ? 'fade_to_black' : kind === 2 ? 'dip_to_black' : 'crossfade'
    const requestedDurationUs = Math.max(0, Math.round(xf.params['durationUs'] ?? 0))

    if (kind === 0) {
      if (i === 0) {
        compiledTransitions.push({
          clipIndex: i,
          clipId: clip.clipId,
          shotId: clip.shotId,
          assetId: clip.assetId,
          kind,
          kindLabel,
          fromClipId: null,
          fromShotId: null,
          fromAssetId: null,
          requestedDurationUs,
          effectiveDurationUs: 0,
          clamped: true,
          explanation: `Crossfade on opening clip #1 ${clip.shotId} (${clip.assetId}) has no preceding clip and will be ignored on export.`
        })
      } else {
        const prev = proposedClips[i - 1]!
        const maxAllowed = Math.min(Math.floor(prev.durationUs / 2), Math.floor(clip.durationUs / 2))
        const clampedVal = Math.min(requestedDurationUs, maxAllowed)
        const effectiveDurationUs = clampedVal >= MIN_EFFECTIVE_CROSSFADE_US ? clampedVal : 0
        totalTransitionOverlapUs += effectiveDurationUs
        compiledTransitions.push({
          clipIndex: i,
          clipId: clip.clipId,
          shotId: clip.shotId,
          assetId: clip.assetId,
          kind,
          kindLabel,
          fromClipId: prev.clipId,
          fromShotId: prev.shotId,
          fromAssetId: prev.assetId,
          requestedDurationUs,
          effectiveDurationUs,
          clamped: effectiveDurationUs !== requestedDurationUs,
          explanation: `Crossfade (${(effectiveDurationUs / 1_000_000).toFixed(2)}s) connecting #${i} ${prev.shotId} (${prev.assetId}) → #${i + 1} ${clip.shotId} (${clip.assetId}).`
        })
      }
    } else {
      const label = kind === 1 ? 'Fade to black' : 'Dip to black'
      compiledTransitions.push({
        clipIndex: i,
        clipId: clip.clipId,
        shotId: clip.shotId,
        assetId: clip.assetId,
        kind,
        kindLabel,
        fromClipId: null,
        fromShotId: null,
        fromAssetId: null,
        requestedDurationUs,
        effectiveDurationUs: requestedDurationUs,
        clamped: false,
        explanation: `${label} (${(requestedDurationUs / 1_000_000).toFixed(2)}s) on #${i + 1} ${clip.shotId} (${clip.assetId}).`
      })
    }
  }

  const totalOutputDurationUs = Math.max(1, rawSequenceDurationUs - totalTransitionOverlapUs)
  const planEstimatedDurationUs = plan.estimatedOutputDurationUs
  const durationDeltaUs = totalOutputDurationUs - planEstimatedDurationUs

  // Deterministic pacing & role summaries derived strictly from final compiled clips
  const pacingSummary = buildDeterministicPacingSummary(
    proposedClips.map((c) => ({
      shotId: c.shotId,
      role: c.role,
      sourceStartUs: c.sourceStartUs,
      sourceEndUs: c.sourceEndUs,
      playbackRate: c.playbackRate,
      recommendedEffects: (prunedEffects[c.clipId] ?? [])
        .filter((fx) => fx.enabled)
        .map((fx) => ({ toolId: fx.toolId, params: fx.params, rationale: '' }))
    })),
    totalTransitionOverlapUs
  )
  const roleSummary = buildDeterministicRoleSummary(
    proposedClips.map((c) => ({ shotId: c.shotId, role: c.role }))
  )

  // Disjoint included / excluded asset coverage matching the FINAL compiled timeline
  const availableVisualAssets = project.assets
    .filter((a) => a.mediaType === 'video' || a.mediaType === 'image')
    .map((a) => ({
      assetId: a.id,
      assetFileName: a.path.split(/[\\/]/).pop() ?? a.id
    }))
  const assetCoverage = computeAssetCoverageReport(
    availableVisualAssets,
    proposedClips.map((c) => ({ assetId: c.assetId, durationUs: c.durationUs })),
    plan.warnings
  )
  const includedAssetIds = assetCoverage.filter((e) => e.included).map((e) => e.assetId)
  const excludedAssetIds = assetCoverage.filter((e) => !e.included).map((e) => e.assetId)
  const includedSet = new Set(includedAssetIds)

  // Ensure final warnings NEVER claim an included whole asset was excluded.
  const consistencyErrors: string[] = []
  const consistencyWarnings: string[] = []
  const sanitizedWarnings: string[] = []
  for (const w of warnings) {
    const contradiction = detectIncludedAssetExclusionContradiction(w, includedSet)
    if (contradiction) {
      consistencyWarnings.push(
        `Filtered contradictory draft warning for included asset: "${w}".`
      )
      continue
    }
    sanitizedWarnings.push(w)
  }

  // Deterministic consistency checks on the compiled timeline
  const frameToleranceUs = Math.max(frameUs * 2, 100_000)
  if (Math.abs(durationDeltaUs) > frameToleranceUs) {
    consistencyWarnings.push(
      `Compiled duration (${(totalOutputDurationUs / 1_000_000).toFixed(2)}s) differs from plan estimate (${(planEstimatedDurationUs / 1_000_000).toFixed(2)}s) by ${(durationDeltaUs / 1_000_000).toFixed(2)}s due to frame alignment or clamped transitions.`
    )
  }

  const roleCheck = validateStoryRoleOrdering(
    proposedClips.map((c) => ({ shotId: c.shotId, role: c.role })),
    plan.selectedFormatId
  )
  consistencyErrors.push(...roleCheck.errors)
  consistencyWarnings.push(...roleCheck.warnings)

  const durationCheck = validatePacingDurationConsistency({
    pacingStrategy: plan.pacingStrategy,
    openingHook: plan.openingHook,
    shotSelections: plan.shotSelections
  })
  consistencyErrors.push(...durationCheck.errors)
  consistencyWarnings.push(...durationCheck.warnings)

  for (const tr of compiledTransitions) {
    if (tr.kind === 0 && tr.fromClipId === null) {
      consistencyErrors.push(tr.explanation)
    } else if (tr.kind === 0 && tr.clamped) {
      consistencyWarnings.push(
        `Transition on "${tr.shotId}" clamped from ${(tr.requestedDurationUs / 1_000_000).toFixed(2)}s to ${(tr.effectiveDurationUs / 1_000_000).toFixed(2)}s.`
      )
    }
  }

  // Also flag if a conceptual role changed meaning across the compiled sequence
  if (proposedClips.length >= 2 && toConceptualStoryRole(proposedClips[0]!.role) === 'ending') {
    consistencyErrors.push('Opening compiled clip cannot carry role "ending".')
  }

  // Convert text suggestions to validated UTF-8 TextOverlay entries anchored to the sequence span
  const speech = params.finishingOptions
    ? collectEditSpeech(proposedClips, params.assetUnderstandingsByAssetId ?? {}, nextTargetTrack.muted)
    : []
  const allCaptions = params.finishingOptions?.autoCaptions
    ? createSpeechCaptions(speech, project.settings.width, project.settings.height, params.finishingOptions?.captionStyle)
    : []
  const captions = allCaptions.slice(0, Math.max(0, 200 - plan.textSuggestions.length))
  if (allCaptions.length > captions.length) sanitizedWarnings.push('Caption limit reached (200 overlays per project); some later speech captions were not added.')
  if (params.finishingOptions?.autoCaptions && captions.length === 0) {
    sanitizedWarnings.push('No complete transcribed speech segments in the selected shots; no automatic speech captions were added.')
  }
  const proposedTextOverlays: TextOverlay[] = [...captions]
  let musicClipCount = 0
  let musicBeatAlignment: ReturnType<typeof alignMusicToCuts> = null
  if (params.finishingOptions?.musicAssetId) {
    const music = project.assets.find((a) => a.id === params.finishingOptions?.musicAssetId)
    if (!music || music.mediaType !== 'audio') {
      return { ok: false, code: 'INVALID_PROJECT', errors: ['Choose an imported audio asset for the music bed.'] }
    }
    const availableMusicUs = Math.min(music.durationUs, params.authoritativeDurationsByAssetId?.[music.id] ?? music.durationUs)
    const wantBeatAlignment = params.finishingOptions.syncMusicBeats === true
    if (wantBeatAlignment) {
      // Hard cuts must be visible and use the same clock in preview/export.
      const layeredVideo = nextTracks.some(t => t.id !== nextTargetTrack.id && t.type === 'video' && !t.hidden &&
        t.clips.some(c => c.timelineStartUs < sequenceStartUs + rawSequenceDurationUs && getClipTimelineEndUs(c) > sequenceStartUs))
      const ramp = proposedClips.some(c => prunedEffects[c.clipId]?.some(f => f.enabled && f.toolId === 'speed.ramp'))
      const cuts = proposedClips.slice(1).filter((c, i) => !compiledTransitions.some(tr =>
        tr.effectiveDurationUs > 0 && (tr.clipId === c.clipId || tr.clipId === proposedClips[i]?.clipId)))
        .map(c => c.timelineStartUs - sequenceStartUs)
      if (!layeredVideo && !ramp && totalTransitionOverlapUs === 0) musicBeatAlignment = alignMusicToCuts({
        cutsUs: cuts, rhythm: params.musicRhythm, musicDurationUs: availableMusicUs, editDurationUs: rawSequenceDurationUs, frameUs
      })
      if (!musicBeatAlignment) sanitizedWarnings.push('Music beat alignment skipped: no reliable beat/cut evidence or the edit uses overlapping timing. Music is still added without changing the footage.')
      else if (musicBeatAlignment.alignedCuts === 0) sanitizedWarnings.push('No nearby music beats aligned with the available hard cuts; music is added without shifting the edit.')
    }
    const musicSourceOffsetUs = musicBeatAlignment?.sourceOffsetUs ?? 0
    const durationUs = Math.min(rawSequenceDurationUs, availableMusicUs - musicSourceOffsetUs)
    if (durationUs <= 0) {
      return { ok: false, code: 'INVALID_PROJECT', errors: ['The selected music file has no usable audio duration.'] }
    }
    const suffix = deterministicHashHex(`${plan.planId}|${sequenceStartUs}|${music.id}`)
    let trackId = `cmusic_${suffix}`
    while (nextTracks.some((track) => track.id === trackId || track.clips.some((clip) => clip.id === `${trackId}_clip`))) trackId += '_'
    const musicClipId = `${trackId}_clip`
    nextTracks.push({
      id: trackId,
      type: 'audio',
      name: 'AI music bed',
      order: Math.max(-1, ...nextTracks.map((track) => track.order)) + 1,
      hidden: false,
      muted: false,
      clips: [{ id: musicClipId, assetId: music.id, timelineStartUs: sequenceStartUs,
        sourceStartUs: musicSourceOffsetUs, sourceEndUs: musicSourceOffsetUs + durationUs, playbackRate: 1 }]
    })
    // FFmpeg crossfades shorten the visual edit. Align the bed's automation to
    // rendered speech, including its final fade. Preview uses the uncompressed timeline.
    let shiftUs = 0
    const shiftByClip = new Map<string, number>()
    for (const clip of proposedClips) {
      shiftUs += compiledTransitions.find((tr) => tr.clipId === clip.clipId && tr.kind === 0)?.effectiveDurationUs ?? 0
      shiftByClip.set(clip.clipId, shiftUs)
    }
    const renderedSpeech = speech.map((s) => ({
      startUs: s.startUs - (shiftByClip.get(s.clipId) ?? 0),
      endUs: s.endUs - (shiftByClip.get(s.clipId) ?? 0)
    }))
    const audibleDurationUs = Math.min(durationUs, totalOutputDurationUs)
    const gainKeyframes = createMusicGainKeyframes(renderedSpeech, sequenceStartUs, audibleDurationUs)
    if (durationUs > audibleDurationUs) gainKeyframes.push({timeUs: durationUs, value: 0, interpolation: 'linear'})
    prunedEffects[musicClipId] = [ClipEffectInstanceSchema.parse({
      id: `cfx_${suffix}_music_gain`, toolId: 'audio.gain', enabled: true,
      params: { gainLinear: 0.32 }, keyframes: { gainLinear: gainKeyframes }
    })]
    attachedEffectCount += 1
    musicClipCount = 1
    if (durationUs < totalOutputDurationUs) sanitizedWarnings.push('Music is shorter than the edit; it fades out naturally and original audio continues. No automatic looping.')
    if (totalTransitionOverlapUs > 0) sanitizedWarnings.push('Music ducking follows rendered crossfade timing; live playback uses the uncompressed timeline.')
  }
  let soundAccentClipCount = 0
  if (params.finishingOptions?.soundAccentAssetId) {
    const accent = project.assets.find(a => a.id === params.finishingOptions?.soundAccentAssetId)
    const durationUs = accent ? Math.min(accent.durationUs, params.authoritativeDurationsByAssetId?.[accent.id] ?? accent.durationUs) : 0
    if (!accent || accent.mediaType !== 'audio' || durationUs < 80_000 || durationUs > 2_000_000 || accent.id === params.finishingOptions.musicAssetId) {
      return { ok: false, code: 'INVALID_PROJECT', errors: ['Choose a separate imported sound effect between 0.08 and 2 seconds.'] }
    }
    // The current timeline and rendered crossfades use different clocks.
    // Do not mis-sync accents or place them on unanalyzed speech-first edits.
    // Only add automatically when safe in BOTH preview and export.
    const speechFirst = formatProfileForValidation.audioStrategy === 'speech_first' || getStudioInstructionMode(plan.customInstructions) === 'quick'
    const placements = totalTransitionOverlapUs > 0 || (speechFirst && speech.length === 0)
      ? [] : selectSoundAccentCuts(proposedClips, speech, durationUs)
    if (placements.length === 0) sanitizedWarnings.push('No safe hard-cut sound accent positions were available; the selected sound was not added.')
    else {
      const suffix = deterministicHashHex(`${plan.planId}|${sequenceStartUs}|${accent.id}|sfx`)
      let trackId = `csfx_${suffix}`
      while (nextTracks.some(track => track.id === trackId || track.clips.some(clip => placements.some((_, i) => clip.id === `${trackId}_${i}`)))) trackId += '_'
      const clips = placements.map((at, i) => {
        const id = `${trackId}_${i}`
        prunedEffects[id] = [
          ClipEffectInstanceSchema.parse({ id: `cfx_${id}_gain`, toolId: 'audio.gain', enabled: true, params: { gainLinear: 0.22 } }),
          ClipEffectInstanceSchema.parse({ id: `cfx_${id}_fade`, toolId: 'audio.fade', enabled: true, params: { fadeInUs: Math.min(15_000, Math.floor(durationUs / 3)), fadeOutUs: Math.min(70_000, Math.floor(durationUs / 3)) } })
        ]
        attachedEffectCount += 2
        return { id, assetId: accent.id, timelineStartUs: at, sourceStartUs: 0, sourceEndUs: durationUs, playbackRate: 1 }
      })
      nextTracks.push({ id: trackId, type: 'audio', name: 'AI sound accents', order: Math.max(-1, ...nextTracks.map(track => track.order)) + 1, hidden: false, muted: false, clips })
      soundAccentClipCount = clips.length
    }
  }
  for (let i = 0; i < plan.textSuggestions.length; i += 1) {
    const sug = plan.textSuggestions[i]!
    if (getStudioInstructionMode(plan.customInstructions) &&
        (!permitsSuggestedText(plan.customInstructions, plan.selectedFormatId) || sug.kind === 'caption')) continue
    if (params.finishingOptions?.autoCaptions && sug.kind === 'caption') continue
    const relStart = Math.max(0, Math.min(totalOutputDurationUs - 1, sug.startUs))
    const relEnd = Math.min(totalOutputDurationUs, Math.max(relStart + 100_000, sug.endUs))
    const overlayId = `ctx_${deterministicHashHex(`${plan.planId}|${i}|${sug.textId}`)}`
    const parsed = TextOverlaySchema.safeParse({
      id: overlayId,
      clipId: null,
      startUs: sequenceStartUs + relStart,
      endUs: sequenceStartUs + Math.min(totalOutputDurationUs, relEnd),
      kind: sug.kind,
      text: sug.text,
      fontFamily: 'Arial',
      fontSize: sug.kind === 'title' ? 60 : sug.kind === 'quote' ? 52 : 42,
      colorHex: '#FFFFFF',
      backgroundHex: '#000000',
      backgroundOpacity: sug.kind === 'quote' ? 0.4 : 0.55,
      positionX: 0.5,
      positionY: ROLE_TEXT_Y_POSITION[sug.kind] ?? 0.82,
      alignment: 'center',
      fadeInUs: 200_000,
      fadeOutUs: 200_000,
      enabled: true
    })
    if (parsed.success) {
      proposedTextOverlays.push(parsed.data)
    } else {
      sanitizedWarnings.push(`Skipped text overlay "${sug.textId}": ${parsed.error.issues[0]?.message ?? 'invalid overlay'}.`)
    }
  }

  // Quick Edit requests real captions; the candidate planner does not generate textSuggestions.
  // Map complete transcript segments to the FINAL snapped source intervals and rendered timing.
  // Never invent or truncate speech, and do not caption the same utterance twice.
  if (!params.finishingOptions && plan.customInstructions.split('\n').includes(TRANSCRIPT_CAPTION_REQUEST)) {
    let overlapUs = 0
    let lastCaptionEndUs = 0
    const maxCaptions = Math.max(0, 200 - proposedTextOverlays.length)
    let count = 0
    for (const [index, clip] of proposedClips.entries()) {
      overlapUs += compiledTransitions.find(t => t.clipIndex === index && t.kind === 0)?.effectiveDurationUs ?? 0
      const asset = params.assetUnderstandingsByAssetId?.[clip.assetId]
      const segments = new Map(asset?.segments.flatMap(seg => seg.speechSegments).map(seg => [seg.segmentId, seg]) ?? [])
      const ordered = [...segments.values()].sort((a,b) => a.startUs - b.startUs || a.endUs - b.endUs)
      for (const seg of ordered) {
        if (count >= maxCaptions) break
        if (seg.startUs < clip.sourceStartUs || seg.endUs > clip.sourceEndUs || seg.endUs <= seg.startUs) continue
        const text = seg.text.trim()
        if (!text || text.length > 500) continue
        const renderStart = clip.timelineStartUs - overlapUs
        const startUs = renderStart + Math.round((seg.startUs - clip.sourceStartUs) / clip.playbackRate)
        const endUs = Math.min(sequenceStartUs + totalOutputDurationUs, renderStart + Math.round((seg.endUs - clip.sourceStartUs) / clip.playbackRate))
        // Avoid simultaneous captions from overlapping transition audio.
        if (startUs < lastCaptionEndUs || endUs - startUs < 200_000) continue
        const caption = TextOverlaySchema.safeParse({
          id: `cap_${deterministicHashHex(`${plan.planId}|${clip.clipId}|${seg.segmentId}`)}`,
          clipId: null, startUs, endUs, kind: 'caption', text, fontFamily: 'Arial',
          fontSize: 42, colorHex: '#FFFFFF', backgroundHex: '#000000', backgroundOpacity: 0.55,
          positionX: 0.5, positionY: 0.82, alignment: 'center', fadeInUs: 0, fadeOutUs: 0, enabled: true
        })
        if (caption.success) {
          proposedTextOverlays.push(caption.data)
          lastCaptionEndUs = endUs
          count += 1
        }
      }
    }
    if (count === 0) sanitizedWarnings.push('Captions requested, but no complete transcribed utterances were retained in the edit. No captions were invented.')
    else if (count >= maxCaptions) sanitizedWarnings.push('Caption limit reached; review the remaining dialogue before export.')
  }

  const projectRevision = computeProjectRevision(project)
  const draftId = `ctd_${deterministicHashHex(`${plan.planId}|${projectRevision}|${targetTrack.id}|${placementMode}${params.finishingOptions ? '|' + JSON.stringify(params.finishingOptions) : ''}`)}`

  const draft: CreativeTimelineDraft = {
    schemaVersion: CREATIVE_TIMELINE_DRAFT_SCHEMA_VERSION,
    draftId,
    planId: plan.planId,
    planTitle: plan.planTitle,
    selectedFormatId: plan.selectedFormatId,
    projectId: project.id,
    projectRevision,
    projectFingerprint: currentProjectFingerprint,
    targetVideoTrackId: targetTrack.id,
    placementMode,
    ...(params.finishingOptions ? { finishingOptions: params.finishingOptions } : {}),
    proposedClips,
    proposedNextTracks: nextTracks,
    proposedNextClipEffects: prunedEffects,
    proposedTextOverlays,
    executionReport: {
      appliedClipCount: proposedClips.length,
      assetCount: usedAssetIds.size,
      attachedEffectCount,
      skippedEffectCount: skippedEffects.length,
      textOverlayCount: proposedTextOverlays.length,
      ...(params.finishingOptions ? { generatedCaptionCount: captions.length, musicClipCount, soundAccentClipCount, motionClipCount } : {}),
      ...(musicBeatAlignment ? { musicBeatAlignedCuts: musicBeatAlignment.alignedCuts,
        musicBeatCandidateCuts: musicBeatAlignment.candidateCuts, musicBeatOffsetUs: musicBeatAlignment.sourceOffsetUs } : {}),
      preservedUnrelatedClipCount,
      totalOutputDurationUs,
      rawSequenceDurationUs,
      totalTransitionOverlapUs,
      planEstimatedDurationUs,
      durationDeltaUs,
      pacingSummary,
      roleSummary,
      transitions: compiledTransitions,
      assetCoverage,
      includedAssetIds,
      excludedAssetIds,
      consistencyChecks: {
        valid: consistencyErrors.length === 0,
        errors: Array.from(new Set(consistencyErrors)),
        warnings: Array.from(new Set(consistencyWarnings))
      },
      skippedEffects,
      unsupportedCapabilityWarnings: Array.from(new Set(unsupportedWarnings)),
      warnings: Array.from(new Set([...sanitizedWarnings, ...consistencyWarnings]))
    }
  }

  return { ok: true, draft }
}
