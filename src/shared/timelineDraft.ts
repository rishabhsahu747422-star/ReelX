import { z } from 'zod'
import {
  EDIT_PLAN_OPERATIONS,
  validateEditPlanSemantics,
  type AiEditPlan,
  type EditPlanDecision,
  type EditPlanOperation
} from './editPlan'
import { ProjectSchema, TrackSchema, type Project, type TimelineClip, type Track } from './project'
import {
  findTrackReferentialIntegrityError,
  getClipTimelineEndUs
} from './timeline'

/**
 * Shared deterministic M16 Timeline Draft compiler & schemas.
 *
 * Guarantees:
 * - Pure & deterministic: same (project, plan, options) => identical draft ID, clip IDs, and tracks.
 * - Zero AI provider calls, zero shell commands, zero FFmpeg args, zero code execution.
 * - Never mutates the input project, tracks, assets, or source media.
 * - Never silently repairs invalid decisions or out-of-range timestamps.
 */

export const TIMELINE_DRAFT_SCHEMA_VERSION = 1 as const

export const DraftPlacementModeSchema = z.enum(['append', 'replace_asset_clips'])
export type DraftPlacementMode = z.infer<typeof DraftPlacementModeSchema>

export const DraftProposedClipSchema = z
  .object({
    clipId: z.string().min(1).max(128),
    decisionId: z.string().min(1).max(64),
    operation: z.enum(EDIT_PLAN_OPERATIONS),
    assetId: z.string().min(1).max(128),
    trackId: z.string().min(1).max(128),
    sourceStartUs: z.number().int().nonnegative(),
    sourceEndUs: z.number().int().positive(),
    timelineStartUs: z.number().int().nonnegative(),
    timelineEndUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    highlighted: z.boolean(),
    reordered: z.boolean(),
    explanation: z.string().min(1)
  })
  .strict()

export type DraftProposedClip = z.infer<typeof DraftProposedClipSchema>

export const DraftRemovedIntervalSchema = z
  .object({
    decisionId: z.string().min(1).max(64),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    explanation: z.string().min(1)
  })
  .strict()

export type DraftRemovedInterval = z.infer<typeof DraftRemovedIntervalSchema>

export const DraftReviewAnnotationSchema = z
  .object({
    annotationId: z.string().min(1).max(128),
    decisionId: z.string().min(1).max(64),
    kind: z.enum(['audio_review', 'highlight', 'warning']),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    message: z.string().min(1)
  })
  .strict()

export type DraftReviewAnnotation = z.infer<typeof DraftReviewAnnotationSchema>

export const DraftSummarySchema = z
  .object({
    totalDecisions: z.number().int().nonnegative(),
    proposedClipCount: z.number().int().nonnegative(),
    keptCount: z.number().int().nonnegative(),
    trimmedCount: z.number().int().nonnegative(),
    highlightedCount: z.number().int().nonnegative(),
    reorderedCount: z.number().int().nonnegative(),
    openingCount: z.number().int().nonnegative(),
    endingCount: z.number().int().nonnegative(),
    removedCount: z.number().int().nonnegative(),
    audioReviewCount: z.number().int().nonnegative(),
    estimatedOutputDurationUs: z.number().int().nonnegative(),
    preservedUnrelatedClipCount: z.number().int().nonnegative()
  })
  .strict()

export type DraftSummary = z.infer<typeof DraftSummarySchema>

export const TimelineDraftSchema = z
  .object({
    schemaVersion: z.literal(TIMELINE_DRAFT_SCHEMA_VERSION),
    draftId: z.string().min(1).max(128),
    planId: z.string().min(1).max(128),
    planTitle: z.string().min(1).max(160),
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    projectRevision: z.string().min(1).max(64),
    analysisFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    targetVideoTrackId: z.string().min(1).max(128),
    placementMode: DraftPlacementModeSchema,
    sourceDurationUs: z.number().int().positive(),
    proposedClips: z.array(DraftProposedClipSchema),
    proposedNextTracks: z.array(TrackSchema),
    removedIntervals: z.array(DraftRemovedIntervalSchema),
    reviewAnnotations: z.array(DraftReviewAnnotationSchema),
    warnings: z.array(z.string()),
    summary: DraftSummarySchema
  })
  .strict()

export type TimelineDraft = z.infer<typeof TimelineDraftSchema>

export const CompileTimelineDraftRequestSchema = z
  .object({
    planId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    project: ProjectSchema,
    assetId: z.string().trim().min(1).max(128),
    filePath: z.string().trim().min(1).max(4096).refine((v) => !v.includes('\0')),
    targetVideoTrackId: z.string().trim().min(1).max(128).optional(),
    placementMode: DraftPlacementModeSchema.default('append')
  })
  .strict()

export type CompileTimelineDraftRequest = z.infer<typeof CompileTimelineDraftRequestSchema>

export const ValidateDraftApplyRequestSchema = z
  .object({
    draft: TimelineDraftSchema,
    project: ProjectSchema,
    filePath: z.string().trim().min(1).max(4096).refine((v) => !v.includes('\0'))
  })
  .strict()

export type ValidateDraftApplyRequest = z.infer<typeof ValidateDraftApplyRequestSchema>

export const ValidateDraftApplyResponseSchema = z
  .object({
    valid: z.boolean(),
    errors: z.array(z.string()),
    warnings: z.array(z.string())
  })
  .strict()

export type ValidateDraftApplyResponse = z.infer<typeof ValidateDraftApplyResponseSchema>

/**
 * Pure deterministic 64-bit-ish hex hash (FNV-1a dual-lane) for browser/main parity
 * without relying on Node-only crypto in pure shared modules.
 */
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

/**
 * Computes a deterministic revision token over the project's canonical structure
 * so stale drafts are reliably rejected if the user edits tracks, clips, or assets
 * between compiling a draft and clicking Apply.
 */
export function computeProjectRevision(project: Project): string {
  const canonical = JSON.stringify({
    id: project.id,
    schemaVersion: project.schemaVersion,
    settings: project.settings,
    assets: project.assets.map((a) => ({
      id: a.id,
      mediaType: a.mediaType,
      durationUs: a.durationUs
    })),
    tracks: project.tracks.map((t) => ({
      id: t.id,
      type: t.type,
      order: t.order,
      clips: t.clips.map((c) => ({
        id: c.id,
        assetId: c.assetId,
        timelineStartUs: c.timelineStartUs,
        sourceStartUs: c.sourceStartUs,
        sourceEndUs: c.sourceEndUs,
        playbackRate: c.playbackRate
      }))
    }))
  })
  return `rev_${deterministicHashHex(canonical)}`
}

interface SourceRange {
  startUs: number
  endUs: number
}

/**
 * Subtracts excluded REMOVE intervals from a single source interval [startUs, endUs).
 */
function subtractIntervals(target: SourceRange, removals: readonly SourceRange[]): SourceRange[] {
  let parts: SourceRange[] = [target]
  for (const rem of removals) {
    const next: SourceRange[] = []
    for (const part of parts) {
      if (rem.endUs <= part.startUs || rem.startUs >= part.endUs) {
        next.push(part)
        continue
      }
      if (rem.startUs > part.startUs) {
        next.push({ startUs: part.startUs, endUs: rem.startUs })
      }
      if (rem.endUs < part.endUs) {
        next.push({ startUs: rem.endUs, endUs: part.endUs })
      }
    }
    parts = next
  }
  return parts.filter((p) => p.endUs > p.startUs)
}

export type CompileDraftResult =
  | { ok: true; draft: TimelineDraft }
  | { ok: false; code: 'INVALID_PLAN' | 'INVALID_PROJECT' | 'STALE_PLAN' | 'INVALID_TARGET'; errors: string[] }

const INCLUSION_OPS = new Set<EditPlanOperation>([
  'KEEP',
  'TRIM',
  'HIGHLIGHT',
  'OPENING',
  'ENDING',
  'REORDER'
])

/**
 * Deterministic M15 EditPlan -> M16 TimelineDraft compiler.
 * Pure function: produces byte-identical output for identical inputs and NEVER mutates `project`.
 */
export function compileEditPlanToDraft(params: {
  plan: AiEditPlan
  project: Project
  assetId: string
  knownSceneIds: ReadonlySet<string>
  currentAnalysisFingerprint: string
  authoritativeDurationUs?: number
  targetVideoTrackId?: string
  placementMode?: DraftPlacementMode
}): CompileDraftResult {
  const { plan, project, assetId, knownSceneIds, currentAnalysisFingerprint } = params
  const placementMode: DraftPlacementMode = params.placementMode ?? 'append'
  const errors: string[] = []
  const warnings: string[] = [...plan.warnings]

  // 1. Ownership & freshness checks
  if (plan.projectId !== project.id) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: [`Plan belongs to project "${plan.projectId}", not active project "${project.id}".`]
    }
  }
  if (plan.assetId !== assetId) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: [`Plan targets asset "${plan.assetId}", not selected asset "${assetId}".`]
    }
  }
  if (plan.analysisFingerprint !== currentAnalysisFingerprint) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      errors: [
        'This edit plan is stale because the source media or underlying Media Intelligence analysis changed. Regenerate the plan before compiling a draft.'
      ]
    }
  }

  const asset = project.assets.find((a) => a.id === assetId)
  if (!asset) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      errors: [`Asset "${assetId}" was not found in the active project.`]
    }
  }
  if (asset.mediaType !== 'video') {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      errors: [`AI Auto Edit currently supports video assets only (got "${asset.mediaType}").`]
    }
  }

  const sourceDurationUs = Math.max(0, params.authoritativeDurationUs ?? asset.durationUs)
  if (sourceDurationUs <= 0) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      errors: ['Source video duration is unavailable or zero.']
    }
  }

  // 2. Select compatible target video track (never mutating unrelated tracks)
  const videoTracks = project.tracks.filter((t) => t.type === 'video')
  if (videoTracks.length === 0) {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      errors: ['The active project has no video track to receive proposed clips.']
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

  // 3. Re-run strict semantic validation against live authoritative duration & scenes
  const semantic = validateEditPlanSemantics(
    {
      planTitle: plan.planTitle,
      creativeDirection: plan.creativeDirection,
      editorialSummary: plan.editorialSummary,
      estimatedOutputDurationUs: plan.estimatedOutputDurationUs,
      decisions: plan.decisions,
      suggestedOrder: plan.suggestedOrder,
      warnings: plan.warnings,
      uncertainDecisions: plan.uncertainDecisions
    },
    {
      assetId,
      sourceDurationUs,
      knownSceneIds
    }
  )
  if (!semantic.valid) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      errors: semantic.errors
    }
  }
  warnings.push(...semantic.warnings)

  // 4. Separate REMOVE exclusions, AUDIO_REVIEW annotations, and inclusion decisions
  const removedIntervals: DraftRemovedInterval[] = []
  const removalRanges: SourceRange[] = []
  const reviewAnnotations: DraftReviewAnnotation[] = []
  const decisionById = new Map<string, EditPlanDecision>()

  for (const d of plan.decisions) {
    decisionById.set(d.decisionId, d)
    if (d.operation === 'REMOVE') {
      removedIntervals.push({
        decisionId: d.decisionId,
        startUs: d.startUs,
        endUs: d.endUs,
        durationUs: d.endUs - d.startUs,
        explanation: d.explanation
      })
      removalRanges.push({ startUs: d.startUs, endUs: d.endUs })
    } else if (d.operation === 'AUDIO_REVIEW') {
      reviewAnnotations.push({
        annotationId: `ann_${deterministicHashHex(`${plan.planId}|${d.decisionId}`)}`,
        decisionId: d.decisionId,
        kind: 'audio_review',
        startUs: d.startUs,
        endUs: d.endUs,
        message: d.explanation
      })
    }
  }

  // 5. Determine explicit deterministic ordering:
  //    - suggestedOrder IDs first (in exact plan order)
  //    - remaining inclusion decisions chronologically by (startUs, endUs, decisionId)
  const orderedDecisions: Array<{ decision: EditPlanDecision; isReordered: boolean }> = []
  const placedIds = new Set<string>()
  let lastSeenStart = -1

  for (const id of plan.suggestedOrder) {
    const d = decisionById.get(id)
    if (!d || !INCLUSION_OPS.has(d.operation)) continue
    const movedOutOfChronOrder = d.operation === 'REORDER' || (lastSeenStart !== -1 && d.startUs < lastSeenStart)
    orderedDecisions.push({ decision: d, isReordered: movedOutOfChronOrder })
    placedIds.add(id)
    lastSeenStart = Math.max(lastSeenStart, d.startUs)
  }

  const remaining = plan.decisions
    .filter((d) => INCLUSION_OPS.has(d.operation) && !placedIds.has(d.decisionId))
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs || a.decisionId.localeCompare(b.decisionId))

  for (const d of remaining) {
    orderedDecisions.push({ decision: d, isReordered: d.operation === 'REORDER' })
  }

  // Detect duplicate identical inclusion intervals
  const seenRanges = new Set<string>()

  // 6. Compute base tracks & starting timeline offset (non-destructive preservation!)
  const nextTracks: Track[] = structuredClone(project.tracks) as Track[]
  const nextTargetTrack = nextTracks.find((t) => t.id === targetTrack.id)!
  let preservedUnrelatedClipCount = 0

  for (const t of nextTracks) {
    if (t.id !== targetTrack.id) {
      preservedUnrelatedClipCount += t.clips.length
    }
  }

  let cursorUs = 0
  let existingSameAssetClipCountOnTarget = 0
  if (placementMode === 'replace_asset_clips') {
    const keptOtherAssetClips = nextTargetTrack.clips.filter((c) => c.assetId !== assetId)
    preservedUnrelatedClipCount += keptOtherAssetClips.length
    nextTargetTrack.clips = keptOtherAssetClips
    for (const c of keptOtherAssetClips) {
      const end = getClipTimelineEndUs(c)
      if (end > cursorUs) cursorUs = end
    }
  } else {
    existingSameAssetClipCountOnTarget = nextTargetTrack.clips.filter((c) => c.assetId === assetId).length
    preservedUnrelatedClipCount += nextTargetTrack.clips.length
    for (const c of nextTargetTrack.clips) {
      const end = getClipTimelineEndUs(c)
      if (end > cursorUs) cursorUs = end
    }
  }
  const placementStartUs = cursorUs

  // Track all existing clip IDs across surviving tracks so re-applying or re-compiling
  // the same plan onto a track (e.g., append mode or a second video track) never
  // creates duplicate canonical clip IDs.
  const usedClipIds = new Set<string>()
  for (const t of nextTracks) {
    for (const c of t.clips) {
      usedClipIds.add(c.id)
    }
  }

  // 7. Compile ordered inclusion decisions into non-overlapping canonical TimelineClips
  const proposedClips: DraftProposedClip[] = []
  let keptCount = 0
  let trimmedCount = 0
  let highlightedCount = 0
  let reorderedCount = 0
  let openingCount = 0
  let endingCount = 0
  let disambiguatedClipIdCount = 0

  for (const { decision, isReordered } of orderedDecisions) {
    const surviving = subtractIntervals(
      { startUs: decision.startUs, endUs: decision.endUs },
      removalRanges
    )
    if (surviving.length === 0) {
      warnings.push(
        `Decision "${decision.decisionId}" (${decision.operation}) was completely excluded by overlapping REMOVE intervals.`
      )
      continue
    }

    if (decision.operation === 'KEEP') keptCount += 1
    if (decision.operation === 'TRIM') trimmedCount += 1
    if (decision.operation === 'HIGHLIGHT') highlightedCount += 1
    if (decision.operation === 'OPENING') openingCount += 1
    if (decision.operation === 'ENDING') endingCount += 1
    if (isReordered) reorderedCount += 1

    if (decision.operation === 'HIGHLIGHT') {
      reviewAnnotations.push({
        annotationId: `ann_hl_${deterministicHashHex(`${plan.planId}|${decision.decisionId}`)}`,
        decisionId: decision.decisionId,
        kind: 'highlight',
        startUs: decision.startUs,
        endUs: decision.endUs,
        message: decision.explanation
      })
    }

    for (let segIdx = 0; segIdx < surviving.length; segIdx += 1) {
      const seg = surviving[segIdx]!
      const rangeKey = `${seg.startUs}:${seg.endUs}`
      if (seenRanges.has(rangeKey)) {
        warnings.push(
          `Skipped duplicate identical source interval [${seg.startUs}, ${seg.endUs}] from decision "${decision.decisionId}".`
        )
        continue
      }
      seenRanges.add(rangeKey)

      const durationUs = seg.endUs - seg.startUs
      if (durationUs <= 0) continue

      const baseClipId = `aic_${deterministicHashHex(`${plan.planId}|${decision.decisionId}|${segIdx}|${seg.startUs}|${seg.endUs}`)}`
      let clipId = baseClipId
      if (usedClipIds.has(clipId)) {
        let occurrence = 2
        while (usedClipIds.has(`${baseClipId}_${occurrence}`)) {
          occurrence += 1
        }
        clipId = `${baseClipId}_${occurrence}`
        disambiguatedClipIdCount += 1
      }
      usedClipIds.add(clipId)

      const timelineClip: TimelineClip = {
        id: clipId,
        assetId,
        timelineStartUs: cursorUs,
        sourceStartUs: seg.startUs,
        sourceEndUs: seg.endUs,
        playbackRate: 1
      }

      nextTargetTrack.clips.push(timelineClip)
      proposedClips.push({
        clipId,
        decisionId: decision.decisionId,
        operation: decision.operation,
        assetId,
        trackId: nextTargetTrack.id,
        sourceStartUs: seg.startUs,
        sourceEndUs: seg.endUs,
        timelineStartUs: cursorUs,
        timelineEndUs: cursorUs + durationUs,
        durationUs,
        highlighted: decision.operation === 'HIGHLIGHT',
        reordered: isReordered,
        explanation: decision.explanation
      })
      cursorUs += durationUs
    }
  }

  // Flag uncertain decisions from M15 plan as visible warnings
  for (const u of plan.uncertainDecisions) {
    reviewAnnotations.push({
      annotationId: `ann_warn_${deterministicHashHex(`${plan.planId}|u|${u.decisionId}`)}`,
      decisionId: u.decisionId,
      kind: 'warning',
      startUs: decisionById.get(u.decisionId)?.startUs ?? 0,
      endUs: decisionById.get(u.decisionId)?.endUs ?? sourceDurationUs,
      message: u.reason
    })
  }

  if (proposedClips.length === 0) {
    errors.push('The edit plan produced zero usable timeline clips after applying removals and validation.')
    return { ok: false, code: 'INVALID_PLAN', errors }
  }

  // Enforce strict internal contiguity across all generated clips in the draft
  for (let i = 1; i < proposedClips.length; i += 1) {
    const prev = proposedClips[i - 1]!
    const curr = proposedClips[i]!
    if (curr.timelineStartUs !== prev.timelineEndUs) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        errors: [
          `Internal compiler placement error: clip "${curr.clipId}" starts at ${curr.timelineStartUs}us instead of ${prev.timelineEndUs}us.`
        ]
      }
    }
  }

  if (placementMode === 'append' && placementStartUs > 0 && existingSameAssetClipCountOnTarget > 0) {
    warnings.push(
      `Append mode placed this sequence starting at ${(placementStartUs / 1_000_000).toFixed(3)}s after ${existingSameAssetClipCountOnTarget} existing clip(s) from the same source asset on "${targetTrack.name}". Use "Replace this asset's clips on track" to place the sequence at 00:00:00.`
    )
  }

  if (disambiguatedClipIdCount > 0) {
    warnings.push(
      `${disambiguatedClipIdCount} proposed clip(s) already existed on the timeline from this plan; assigned deterministic unique clip IDs to avoid collisions.`
    )
  }

  // Ensure clips on target track remain sorted chronologically
  nextTargetTrack.clips.sort((a, b) => a.timelineStartUs - b.timelineStartUs || a.id.localeCompare(b.id))

  // Final referential integrity check against project assets
  const integrityError = findTrackReferentialIntegrityError(nextTracks, project.assets)
  if (integrityError !== null) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      errors: [
        `Compiled draft failed canonical track/clip referential integrity validation: ${integrityError}`
      ]
    }
  }

  const projectRevision = computeProjectRevision(project)
  const draftId = `dft_${deterministicHashHex(`${plan.planId}|${projectRevision}|${targetTrack.id}|${placementMode}`)}`
  const estimatedOutputDurationUs = proposedClips.reduce((acc, c) => acc + c.durationUs, 0)

  const draft: TimelineDraft = {
    schemaVersion: TIMELINE_DRAFT_SCHEMA_VERSION,
    draftId,
    planId: plan.planId,
    planTitle: plan.planTitle,
    projectId: project.id,
    assetId,
    projectRevision,
    analysisFingerprint: currentAnalysisFingerprint,
    targetVideoTrackId: targetTrack.id,
    placementMode,
    sourceDurationUs,
    proposedClips,
    proposedNextTracks: nextTracks,
    removedIntervals,
    reviewAnnotations,
    warnings: Array.from(new Set(warnings)),
    summary: {
      totalDecisions: plan.decisions.length,
      proposedClipCount: proposedClips.length,
      keptCount,
      trimmedCount,
      highlightedCount,
      reorderedCount,
      openingCount,
      endingCount,
      removedCount: removedIntervals.length,
      audioReviewCount: reviewAnnotations.filter((a) => a.kind === 'audio_review').length,
      estimatedOutputDurationUs,
      preservedUnrelatedClipCount
    }
  }

  return { ok: true, draft }
}
