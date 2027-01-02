import { z } from 'zod'
import {
  AudioMetricsSchema,
  TranscriptWordSchema,
  DetailedMediaMetadataSchema,
  SceneBoundaryRefSchema,
  type AudioAnalysisResult,
  type AudioMetrics,
  type MediaIntelligenceDataset,
  type SceneBoundaryRef,
  type TranscriptSegment,
  type TranscriptionResult,
  type VisualFrameSample
} from './analysis'
import {
  GymContextCategorySchema,
  ModelInterpretationSchema,
  ObservedFactsSchema,
  ShotTypeSchema,
  SourceFrameRefSchema,
  evaluateObservedFacts,
  type GymContextCategory,
  type QualityLevel,
  type SceneUnderstandingObservation,
  type SceneUnderstandingResult,
  type ShotType
} from './sceneUnderstanding'

/**
 * Shared versioned contracts & pure deterministic aggregation/query API for
 * M19.3 Unified Gym Footage Understanding.
 *
 * Design guarantees:
 * - Zero LLM calls inside aggregation: combines verified M19.1 + M19.2 outputs deterministically.
 * - Preserves integer-microsecond source timestamps and `assetId` identity on every entry.
 * - Merges overlapping observations conservatively, flagging conflicts as `uncertain: true`.
 * - Never fabricates missing speech, visual, audio, or gym labels.
 * - Keeps `.reelx.json` strictly at `schemaVersion: 1` (persisted in versioned sidecar).
 */

export const FOOTAGE_UNDERSTANDING_SCHEMA_VERSION = 1 as const
export const FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION = '1.2.0' as const
const REPETITIVE_DHASH_MAX_HAMMING = 8
const OVERLAP_MERGE_RATIO = 0.5

export const AnalyzerStateSchema = z.enum([
  'not_started',
  'queued',
  'preparing',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'stale'
])
export type AnalyzerState = z.infer<typeof AnalyzerStateSchema>

export const UnifiedSpeechRefSchema = z
  .object({
    segmentId: z.string().min(1).max(64),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    text: z.string().min(1),
    language: z.string().nullable(),
    words: z.array(TranscriptWordSchema).optional()
  })
  .strict()
export type UnifiedSpeechRef = z.infer<typeof UnifiedSpeechRefSchema>

export const UnifiedAudioWindowProfileSchema = z
  .object({
    hasAudio: z.boolean(),
    silenceOverlapRatio: z.number().min(0).max(1),
    lowVolumeOverlapRatio: z.number().min(0).max(1),
    usefulAudio: z.boolean(),
    clippingDetected: z.boolean(),
    integratedLufs: z.number().nullable(),
    rmsLevelDb: z.number().nullable()
  })
  .strict()
export type UnifiedAudioWindowProfile = z.infer<typeof UnifiedAudioWindowProfileSchema>

export const QualityScoreBreakdownSchema = z
  .object({
    framingScore: z.number().min(0).max(1),
    sharpnessScore: z.number().min(0).max(1),
    exposureScore: z.number().min(0).max(1),
    confidenceScore: z.number().min(0).max(1),
    actionOrContextBonus: z.number().min(0).max(0.25),
    speechAudioBonus: z.number().min(0).max(0.15),
    repetitionPenalty: z.number().min(0).max(0.35),
    uncertaintyPenalty: z.number().min(0).max(0.25),
    compositeScore: z.number().min(0).max(1)
  })
  .strict()
export type QualityScoreBreakdown = z.infer<typeof QualityScoreBreakdownSchema>

export const UnifiedSceneSegmentSchema = z
  .object({
    segmentId: z.string().min(1).max(64),
    assetId: z.string().min(1).max(128),
    sceneId: z.string().min(1).max(64).nullable(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    // Visual/action understanding (nullable/unknown if M19.2 has not run — never hallucinated!)
    shotType: ShotTypeSchema,
    contextCategories: z.array(GymContextCategorySchema),
    description: z.string().max(600).nullable(),
    mergedDescriptions: z.array(z.string().max(600)).max(10),
    actionMoment: z.string().max(300).nullable(),
    labels: z.array(z.string().max(64)).max(30),
    isGymContent: z.boolean().nullable(),
    confidence: z.number().min(0).max(1).nullable(),
    uncertain: z.boolean(),
    uncertaintyReasons: z.array(z.string().max(300)).max(10),
    mergedObservationIds: z.array(z.string().min(1).max(64)),
    // Evidence links
    sourceFrameRefs: z.array(SourceFrameRefSchema),
    representativeDhash: z.string().regex(/^[a-f0-9]{16}$/).nullable(),
    observedFacts: ObservedFactsSchema.nullable(),
    modelInterpretation: ModelInterpretationSchema.nullable(),
    // Speech & audio aligned strictly on source timestamps
    speechSegments: z.array(UnifiedSpeechRefSchema),
    hasSpeech: z.boolean(),
    audioProfile: UnifiedAudioWindowProfileSchema,
    // Repetition & strength scoring
    repetitive: z.boolean(),
    repetitiveGroupId: z.string().max(64).nullable(),
    qualityScores: QualityScoreBreakdownSchema,
    summaryLine: z.string().max(500)
  })
  .strict()
  .refine((s) => s.endUs > s.startUs && s.durationUs === s.endUs - s.startUs, {
    message: 'Unified scene segment timestamps and durationUs must be consistent.'
  })
export type UnifiedSceneSegment = z.infer<typeof UnifiedSceneSegmentSchema>

export const AssetFootageUnderstandingSchema = z
  .object({
    schemaVersion: z.literal(FOOTAGE_UNDERSTANDING_SCHEMA_VERSION),
    aggregatorVersion: z.string().min(1),
    projectId: z.string().min(1),
    assetId: z.string().min(1),
    assetFileName: z.string().min(1),
    assetFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    datasetFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    sourceAvailable: z.boolean(),
    computedAt: z.string().datetime(),
    fromCache: z.boolean(),
    metadata: DetailedMediaMetadataSchema.nullable(),
    statuses: z
      .object({
        scenes: AnalyzerStateSchema,
        visual: AnalyzerStateSchema,
        sceneUnderstanding: AnalyzerStateSchema,
        speech: AnalyzerStateSchema,
        audio: AnalyzerStateSchema
      })
      .strict(),
    sourceDurationUs: z.number().int().nonnegative(),
    gymContentDetected: z.boolean().nullable(),
    gymConfidence: z.number().min(0).max(1).nullable(),
    speechCoverageRatio: z.number().min(0).max(1),
    audioMetrics: AudioMetricsSchema.nullable(),
    sceneBoundaries: z.array(SceneBoundaryRefSchema),
    segments: z.array(UnifiedSceneSegmentSchema),
    warnings: z.array(z.string().max(400)).max(50),
    assetSummary: z.string().max(1500)
  })
  .strict()
export type AssetFootageUnderstanding = z.infer<typeof AssetFootageUnderstandingSchema>

export const RepetitiveSceneGroupSchema = z
  .object({
    groupId: z.string().min(1).max(64),
    reason: z.string().min(1).max(200),
    members: z
      .array(
        z
          .object({
            assetId: z.string().min(1).max(128),
            segmentId: z.string().min(1).max(64),
            startUs: z.number().int().nonnegative(),
            endUs: z.number().int().positive()
          })
          .strict()
      )
      .min(2)
  })
  .strict()
export type RepetitiveSceneGroup = z.infer<typeof RepetitiveSceneGroupSchema>

export const ProjectFootageUnderstandingSchema = z
  .object({
    schemaVersion: z.literal(FOOTAGE_UNDERSTANDING_SCHEMA_VERSION),
    aggregatorVersion: z.string().min(1),
    projectId: z.string().min(1),
    projectFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    computedAt: z.string().datetime(),
    assetCount: z.number().int().nonnegative(),
    availableAssetCount: z.number().int().nonnegative(),
    missingAssetIds: z.array(z.string().min(1)),
    reusedAssetIds: z.array(z.string().min(1)),
    recomputedAssetIds: z.array(z.string().min(1)),
    totalDurationUs: z.number().int().nonnegative(),
    totalSegmentCount: z.number().int().nonnegative(),
    gymContentDetected: z.boolean().nullable(),
    contextBreakdown: z.record(z.string(), z.number().int().nonnegative()),
    shotBreakdown: z.record(z.string(), z.number().int().nonnegative()),
    uncertainSegmentCount: z.number().int().nonnegative(),
    repetitiveGroups: z.array(RepetitiveSceneGroupSchema),
    assets: z.array(AssetFootageUnderstandingSchema),
    warnings: z.array(z.string().max(400)).max(100),
    projectSummary: z.string().max(2500)
  })
  .strict()
export type ProjectFootageUnderstanding = z.infer<typeof ProjectFootageUnderstandingSchema>

// --- Pure Deterministic Aggregation Helpers ---

function hammingHex64(a: string, b: string): number {
  let dist = 0
  for (let i = 0; i < 16; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16)
    while (x) {
      x &= x - 1
      dist += 1
    }
  }
  return dist
}

function overlapDurationUs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart))
}

function computeIntervalUnionRatio(
  startUs: number,
  endUs: number,
  intervals: readonly { startUs: number; endUs: number }[]
): number {
  const dur = Math.max(1, endUs - startUs)
  const clipped = intervals
    .map((iv) => ({
      startUs: Math.max(startUs, iv.startUs),
      endUs: Math.min(endUs, iv.endUs)
    }))
    .filter((iv) => iv.endUs > iv.startUs)
    .sort((a, b) => a.startUs - b.startUs)
  if (clipped.length === 0) return 0

  let covered = 0
  let curS = clipped[0]!.startUs
  let curE = clipped[0]!.endUs
  for (let i = 1; i < clipped.length; i += 1) {
    const iv = clipped[i]!
    if (iv.startUs <= curE) {
      if (iv.endUs > curE) curE = iv.endUs
    } else {
      covered += curE - curS
      curS = iv.startUs
      curE = iv.endUs
    }
  }
  covered += curE - curS
  return Math.max(0, Math.min(1, Number((covered / dur).toFixed(4))))
}

function framingQualityToScore(level: QualityLevel | null | undefined): number {
  switch (level) {
    case 'good':
      return 1.0
    case 'fair':
      return 0.65
    case 'poor':
      return 0.25
    case 'unknown':
    default:
      return 0.5
  }
}

export interface MergedObservationCluster {
  sceneId: string | null
  startUs: number
  endUs: number
  observations: SceneUnderstandingObservation[]
}

/**
 * Deterministically merges overlapping M19.2 observations on the same asset
 * (same sceneId OR >=50% overlap of the shorter interval).
 */
export function mergeOverlappingObservations(
  observations: readonly SceneUnderstandingObservation[]
): MergedObservationCluster[] {
  const sorted = [...observations].sort(
    (a, b) => a.startUs - b.startUs || a.endUs - b.endUs || a.observationId.localeCompare(b.observationId)
  )
  const clusters: MergedObservationCluster[] = []

  for (const obs of sorted) {
    const match = clusters.find((c) => {
      const ov = overlapDurationUs(c.startUs, c.endUs, obs.startUs, obs.endUs)
      if (ov <= 0) return false
      if (obs.sceneId && c.sceneId) return obs.sceneId === c.sceneId
      const minDur = Math.max(1, Math.min(c.endUs - c.startUs, obs.endUs - obs.startUs))
      return ov / minDur >= OVERLAP_MERGE_RATIO
    })
    if (match) {
      match.observations.push(obs)
      match.startUs = Math.min(match.startUs, obs.startUs)
      match.endUs = Math.max(match.endUs, obs.endUs)
      if (!match.sceneId && obs.sceneId) match.sceneId = obs.sceneId
    } else {
      clusters.push({
        sceneId: obs.sceneId,
        startUs: obs.startUs,
        endUs: obs.endUs,
        observations: [obs]
      })
    }
  }

  return clusters.sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
}

function buildQualityScores(params: {
  framingQuality: QualityLevel | null
  observedFacts: SceneUnderstandingObservation['observedFacts'] | null
  confidence: number | null
  contextCategories: readonly GymContextCategory[]
  hasSpeech: boolean
  usefulAudio: boolean
  repetitive: boolean
  uncertain: boolean
}): QualityScoreBreakdown {
  const framingScore = framingQualityToScore(params.framingQuality)
  const sharpnessScore = params.observedFacts
    ? Math.max(0, Math.min(1, Number((params.observedFacts.sharpnessVarAvg / 200).toFixed(3))))
    : 0.5
  const exposureScore = params.observedFacts
    ? params.observedFacts.hasBlackFrame
      ? 0.05
      : params.observedFacts.poorlyExposedByMetric
        ? 0.35
        : Number(
            Math.max(
              0.2,
              1 - (params.observedFacts.overexposedRatioMax + params.observedFacts.underexposedRatioMax) * 0.7
            ).toFixed(3)
          )
    : 0.5
  const confidenceScore =
    params.confidence !== null ? Math.max(0, Math.min(1, Number(params.confidence.toFixed(3)))) : 0.4

  const hasHighValueContext = params.contextCategories.some(
    (c) => c === 'physique_posing' || c === 'workout_activity' || c === 'camera_facing_speech'
  )
  const actionOrContextBonus = hasHighValueContext ? 0.15 : params.contextCategories.includes('gym_environment') ? 0.05 : 0
  const speechAudioBonus = (params.hasSpeech ? 0.08 : 0) + (params.usefulAudio ? 0.07 : 0)
  const repetitionPenalty = params.repetitive ? 0.2 : 0
  const uncertaintyPenalty = params.uncertain ? 0.12 : 0

  const raw =
    framingScore * 0.3 +
    sharpnessScore * 0.25 +
    exposureScore * 0.2 +
    confidenceScore * 0.25 +
    actionOrContextBonus +
    speechAudioBonus -
    repetitionPenalty -
    uncertaintyPenalty

  return {
    framingScore: Number(framingScore.toFixed(3)),
    sharpnessScore: Number(sharpnessScore.toFixed(3)),
    exposureScore: Number(exposureScore.toFixed(3)),
    confidenceScore: Number(confidenceScore.toFixed(3)),
    actionOrContextBonus: Number(actionOrContextBonus.toFixed(3)),
    speechAudioBonus: Number(speechAudioBonus.toFixed(3)),
    repetitionPenalty: Number(repetitionPenalty.toFixed(3)),
    uncertaintyPenalty: Number(uncertaintyPenalty.toFixed(3)),
    compositeScore: Math.max(0, Math.min(1, Number(raw.toFixed(3))))
  }
}

/**
 * Pure deterministic aggregator turning M19.1 + M19.2 + M11 + M12 outputs for a single asset
 * into a unified `AssetFootageUnderstanding` record. Never hallucinates missing data.
 */
export function aggregateAssetFootageUnderstanding(params: {
  projectId: string
  assetId: string
  assetFileName: string
  assetFingerprint: string
  dataset: MediaIntelligenceDataset
  sceneUnderstanding: SceneUnderstandingResult | null
  sceneUnderstandingStatus: AnalyzerState
  transcription: TranscriptionResult | null
  audioAnalysis: AudioAnalysisResult | null
}): AssetFootageUnderstanding {
  const { dataset, sceneUnderstanding, transcription, audioAnalysis } = params
  const sourceDurationUs = dataset.metadata?.durationUs ?? 0
  const hasAudio = dataset.audioPrep.hasAudio
  const warnings: string[] = []

  if (!dataset.sourceAvailable) {
    warnings.push('Source media file is missing or inaccessible on disk.')
  }
  if (dataset.status.visual !== 'completed' && dataset.metadata?.mediaType !== 'audio') {
    warnings.push(`Visual frame preparation status is "${dataset.status.visual}".`)
  }
  if (params.sceneUnderstandingStatus !== 'completed' && dataset.metadata?.mediaType !== 'audio') {
    warnings.push(`Scene understanding status is "${params.sceneUnderstandingStatus}".`)
  }
  if (hasAudio && dataset.status.speech !== 'completed') {
    warnings.push(`Speech transcription status is "${dataset.status.speech}".`)
  }
  if (hasAudio && dataset.status.audio !== 'completed') {
    warnings.push(`Audio analysis status is "${dataset.status.audio}".`)
  }

  const framesById = new Map<string, VisualFrameSample>(
    dataset.sampledFrames.map((f) => [f.frameId, f])
  )

  const clusters =
    sceneUnderstanding && params.sceneUnderstandingStatus === 'completed'
      ? mergeOverlappingObservations(sceneUnderstanding.observations)
      : []

  // Build base segment windows from merged M19.2 clusters, or fallback to M19.1 scene boundaries / whole clip.
  type RawWindow = {
    sceneId: string | null
    startUs: number
    endUs: number
    cluster: MergedObservationCluster | null
  }
  const rawWindows: RawWindow[] = []
  if (clusters.length > 0) {
    for (const c of clusters) {
      rawWindows.push({ sceneId: c.sceneId, startUs: c.startUs, endUs: c.endUs, cluster: c })
    }
  } else if (dataset.sceneBoundaries.length > 0) {
    for (const sc of dataset.sceneBoundaries) {
      rawWindows.push({ sceneId: sc.sceneId, startUs: sc.startUs, endUs: sc.endUs, cluster: null })
    }
  } else if (sourceDurationUs > 0) {
    rawWindows.push({ sceneId: null, startUs: 0, endUs: sourceDurationUs, cluster: null })
  }

  const txSegments: readonly TranscriptSegment[] = transcription?.segments ?? []
  const silences = audioAnalysis?.silenceIntervals ?? []
  const lowVols = audioAnalysis?.lowVolumeIntervals ?? []
  const audioMetrics: AudioMetrics | null = audioAnalysis?.metrics ?? null

  const segments: UnifiedSceneSegment[] = rawWindows.map((win, idx) => {
    const startUs = Math.max(0, Math.round(win.startUs))
    const endUs = Math.max(startUs + 1, Math.round(win.endUs))
    const durationUs = endUs - startUs

    // Align speech segments overlapping this window
    const overlappingSpeech: UnifiedSpeechRef[] = txSegments
      .filter((s) => overlapDurationUs(startUs, endUs, s.startUs, s.endUs) > 0)
      .map((s) => ({
        segmentId: s.segmentId,
        startUs: s.startUs,
        endUs: s.endUs,
        text: s.text,
        language: s.language,
        ...(s.words?.length ? { words: s.words } : {})
      }))

    const silenceRatio = hasAudio && audioAnalysis ? computeIntervalUnionRatio(startUs, endUs, silences) : 0
    const lowVolRatio = hasAudio && audioAnalysis ? computeIntervalUnionRatio(startUs, endUs, lowVols) : 0
    const clippingDetected = Boolean(audioMetrics?.clippingDetected)
    const usefulAudio =
      hasAudio &&
      audioAnalysis !== null &&
      silenceRatio < 0.7 &&
      lowVolRatio < 0.85 &&
      !clippingDetected

    const audioProfile: UnifiedAudioWindowProfile = {
      hasAudio,
      silenceOverlapRatio: silenceRatio,
      lowVolumeOverlapRatio: lowVolRatio,
      usefulAudio,
      clippingDetected,
      integratedLufs: audioMetrics?.integratedLufs ?? null,
      rmsLevelDb: audioMetrics?.rmsLevelDb ?? null
    }

    // Gather visual frames & observedFacts inside this window
    let matchedFrames: VisualFrameSample[] = []
    if (win.cluster) {
      const refIds = new Set(
        win.cluster.observations.flatMap((o) => o.sourceFrameRefs.map((r) => r.frameId))
      )
      matchedFrames = Array.from(refIds)
        .map((id) => framesById.get(id))
        .filter((f): f is VisualFrameSample => Boolean(f))
    } else {
      matchedFrames = dataset.sampledFrames.filter(
        (f) => f.sceneId === win.sceneId || (f.timestampUs >= startUs && f.timestampUs < endUs)
      )
    }

    const repDhash = matchedFrames[0]?.dhash ?? null
    const facts =
      win.cluster?.observations[0]?.observedFacts ??
      (matchedFrames.length > 0 ? evaluateObservedFacts(matchedFrames) : null)

    if (!win.cluster) {
      const uncertain = true
      const uncertaintyReasons = [
        params.sceneUnderstandingStatus === 'completed'
          ? 'No vision observation mapped to this window.'
          : 'Vision scene understanding has not completed for this asset.'
      ]
      const scores = buildQualityScores({
        framingQuality: 'unknown',
        observedFacts: facts,
        confidence: null,
        contextCategories: ['unknown'],
        hasSpeech: overlappingSpeech.length > 0,
        usefulAudio,
        repetitive: false,
        uncertain
      })
      return {
        segmentId: `useg_${String(idx + 1).padStart(4, '0')}`,
        assetId: params.assetId,
        sceneId: win.sceneId,
        startUs,
        endUs,
        durationUs,
        shotType: 'unknown' as ShotType,
        contextCategories: ['unknown'] as GymContextCategory[],
        description: null,
        mergedDescriptions: [],
        actionMoment: null,
        labels: [],
        isGymContent: null,
        confidence: null,
        uncertain,
        uncertaintyReasons,
        mergedObservationIds: [],
        sourceFrameRefs: matchedFrames
          .filter((f) => f.fileName !== null && dataset.visualAnalysisRef.frameDirKey !== null)
          .slice(0, 3)
          .map((f) => ({
            frameId: f.frameId,
            fileName: f.fileName!,
            timestampUs: f.timestampUs,
            frameDirKey: dataset.visualAnalysisRef.frameDirKey!
          })),
        representativeDhash: repDhash,
        observedFacts: facts,
        modelInterpretation: null,
        speechSegments: overlappingSpeech,
        hasSpeech: overlappingSpeech.length > 0,
        audioProfile,
        repetitive: false,
        repetitiveGroupId: null,
        qualityScores: scores,
        summaryLine: overlappingSpeech.length > 0
          ? `Speech (${overlappingSpeech.length} segment(s)); no visual description yet.`
          : 'No visual description yet.'
      }
    }

    // Merge multiple overlapping M19.2 observations conservatively
    const sortedObs = [...win.cluster.observations].sort((a, b) => b.confidence - a.confidence)
    const primary = sortedObs[0]!
    const mergedDescriptions = Array.from(new Set(sortedObs.map((o) => o.description))).slice(0, 10)
    const contextSet = new Set<GymContextCategory>()
    const labelSet = new Set<string>()
    const uncertaintyReasons: string[] = []
    const frameRefMap = new Map<string, SceneUnderstandingObservation['sourceFrameRefs'][number]>()
    const gymFlags = new Set<boolean>()

    for (const o of sortedObs) {
      for (const c of o.contextCategories) contextSet.add(c)
      for (const l of o.labels) labelSet.add(l)
      for (const r of o.sourceFrameRefs) frameRefMap.set(r.frameId, r)
      if (o.uncertaintyReason) uncertaintyReasons.push(o.uncertaintyReason)
      if (o.modelInterpretation.isGymContent !== null) {
        gymFlags.add(o.modelInterpretation.isGymContent)
      }
    }

    const conflictingGymFlag = gymFlags.size > 1
    if (conflictingGymFlag) {
      uncertaintyReasons.push('Overlapping observations disagreed on whether content is gym-related.')
    }
    const isGymContent: boolean | null = conflictingGymFlag
      ? null
      : gymFlags.size === 1
        ? Array.from(gymFlags)[0]!
        : null

    const avgConfidence = Number(
      (sortedObs.reduce((acc, o) => acc + o.confidence, 0) / sortedObs.length).toFixed(3)
    )
    const anyUncertain = sortedObs.some((o) => o.uncertain) || conflictingGymFlag
    const contexts = Array.from(contextSet).slice(0, 6)
    const scores = buildQualityScores({
      framingQuality: primary.modelInterpretation.framingQuality,
      observedFacts: facts,
      confidence: conflictingGymFlag ? Math.min(avgConfidence, 0.5) : avgConfidence,
      contextCategories: contexts,
      hasSpeech: overlappingSpeech.length > 0,
      usefulAudio,
      repetitive: false,
      uncertain: anyUncertain
    })

    return {
      segmentId: `useg_${String(idx + 1).padStart(4, '0')}`,
      assetId: params.assetId,
      sceneId: win.sceneId,
      startUs,
      endUs,
      durationUs,
      shotType: primary.shotType,
      contextCategories: contexts.length > 0 ? contexts : ['unknown'],
      description: primary.description,
      mergedDescriptions,
      actionMoment: primary.actionMoment,
      labels: Array.from(labelSet).slice(0, 30),
      isGymContent,
      confidence: avgConfidence,
      uncertain: anyUncertain,
      uncertaintyReasons: Array.from(new Set(uncertaintyReasons)).slice(0, 10),
      mergedObservationIds: sortedObs.map((o) => o.observationId),
      sourceFrameRefs: Array.from(frameRefMap.values()),
      representativeDhash: repDhash,
      observedFacts: facts,
      modelInterpretation: primary.modelInterpretation,
      speechSegments: overlappingSpeech,
      hasSpeech: overlappingSpeech.length > 0,
      audioProfile,
      repetitive: false,
      repetitiveGroupId: null,
      qualityScores: scores,
      summaryLine: `${primary.shotType} · ${primary.description}`.slice(0, 500)
    }
  })

  const speechCoverageRatio =
    sourceDurationUs > 0 && txSegments.length > 0
      ? computeIntervalUnionRatio(0, sourceDurationUs, txSegments)
      : 0

  const gymObsFlags = segments
    .map((s) => s.isGymContent)
    .filter((v): v is boolean => v !== null)
  const gymContentDetected: boolean | null =
    gymObsFlags.length === 0 ? null : gymObsFlags.some((v) => v === true)
  const gymConfidence: number | null =
    sceneUnderstanding && params.sceneUnderstandingStatus === 'completed'
      ? sceneUnderstanding.gymConfidence
      : null

  const assetSummary =
    segments.length === 0
      ? `${params.assetFileName}: no analyzable segments available.`
      : `${params.assetFileName}: ${segments.length} segment(s), ${(sourceDurationUs / 1_000_000).toFixed(1)}s, gym=${gymContentDetected === null ? 'unknown' : gymContentDetected ? 'yes' : 'no'}, speechCoverage=${Math.round(speechCoverageRatio * 100)}%.`

  return {
    schemaVersion: FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: params.projectId,
    assetId: params.assetId,
    assetFileName: params.assetFileName,
    assetFingerprint: params.assetFingerprint,
    datasetFingerprint: dataset.datasetFingerprint,
    sourceAvailable: dataset.sourceAvailable,
    computedAt: new Date().toISOString(),
    fromCache: false,
    metadata: dataset.metadata,
    statuses: {
      scenes: dataset.status.scenes,
      visual: dataset.status.visual,
      sceneUnderstanding: params.sceneUnderstandingStatus,
      speech: dataset.status.speech,
      audio: dataset.status.audio
    },
    sourceDurationUs,
    gymContentDetected,
    gymConfidence,
    speechCoverageRatio,
    audioMetrics,
    sceneBoundaries: dataset.sceneBoundaries as SceneBoundaryRef[],
    segments,
    warnings: Array.from(new Set(warnings)).slice(0, 50),
    assetSummary: assetSummary.slice(0, 1500)
  }
}

/**
 * Detects repetitive/redundant scenes deterministically across all project assets using
 * M19.1 64-bit dHash similarity (Hamming distance <= 8) and updates penalties in place on a clone.
 */
export function buildProjectFootageUnderstanding(params: {
  projectId: string
  projectFingerprint: string
  assets: readonly AssetFootageUnderstanding[]
  reusedAssetIds: readonly string[]
  recomputedAssetIds: readonly string[]
}): ProjectFootageUnderstanding {
  const clonedAssets = structuredClone(params.assets) as AssetFootageUnderstanding[]
  const allSegments: Array<{ assetIdx: number; segIdx: number; seg: UnifiedSceneSegment }> = []

  clonedAssets.forEach((asset, assetIdx) => {
    asset.segments.forEach((seg, segIdx) => {
      allSegments.push({ assetIdx, segIdx, seg })
    })
  })

  // Union-find style grouping over dHash visual duplicates across scenes & clips
  const parent = allSegments.map((_, i) => i)
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!
      x = parent[x]!
    }
    return x
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  for (let i = 0; i < allSegments.length; i += 1) {
    const d1 = allSegments[i]!.seg.representativeDhash
    if (!d1) continue
    for (let j = i + 1; j < allSegments.length; j += 1) {
      const d2 = allSegments[j]!.seg.representativeDhash
      if (!d2) continue
      if (hammingHex64(d1, d2) <= REPETITIVE_DHASH_MAX_HAMMING) {
        union(i, j)
      }
    }
  }

  const groupsByRoot = new Map<number, typeof allSegments>()
  for (let i = 0; i < allSegments.length; i += 1) {
    const root = find(i)
    const list = groupsByRoot.get(root)
    if (list) list.push(allSegments[i]!)
    else groupsByRoot.set(root, [allSegments[i]!])
  }

  const repetitiveGroups: RepetitiveSceneGroup[] = []
  let groupSeq = 0
  for (const members of groupsByRoot.values()) {
    if (members.length < 2) continue
    groupSeq += 1
    const groupId = `rep_${String(groupSeq).padStart(3, '0')}`
    for (const m of members) {
      const target = clonedAssets[m.assetIdx]!.segments[m.segIdx]!
      target.repetitive = true
      target.repetitiveGroupId = groupId
      target.qualityScores = buildQualityScores({
        framingQuality: target.modelInterpretation?.framingQuality ?? 'unknown',
        observedFacts: target.observedFacts,
        confidence: target.confidence,
        contextCategories: target.contextCategories,
        hasSpeech: target.hasSpeech,
        usefulAudio: target.audioProfile.usefulAudio,
        repetitive: true,
        uncertain: target.uncertain
      })
    }
    repetitiveGroups.push({
      groupId,
      reason: 'Visually similar representative frame (64-bit dHash distance <= 8).',
      members: members.map((m) => ({
        assetId: m.seg.assetId,
        segmentId: m.seg.segmentId,
        startUs: m.seg.startUs,
        endUs: m.seg.endUs
      }))
    })
  }

  const contextBreakdown: Record<string, number> = {}
  const shotBreakdown: Record<string, number> = {}
  let totalDurationUs = 0
  let totalSegmentCount = 0
  let uncertainSegmentCount = 0
  const missingAssetIds: string[] = []
  const warnings: string[] = []

  for (const asset of clonedAssets) {
    totalDurationUs += asset.sourceDurationUs
    totalSegmentCount += asset.segments.length
    if (!asset.sourceAvailable) missingAssetIds.push(asset.assetId)
    for (const w of asset.warnings) warnings.push(`[${asset.assetFileName}] ${w}`)
    for (const seg of asset.segments) {
      if (seg.uncertain) uncertainSegmentCount += 1
      shotBreakdown[seg.shotType] = (shotBreakdown[seg.shotType] ?? 0) + 1
      for (const c of seg.contextCategories) {
        contextBreakdown[c] = (contextBreakdown[c] ?? 0) + 1
      }
    }
  }

  const gymFlags = clonedAssets
    .map((a) => a.gymContentDetected)
    .filter((v): v is boolean => v !== null)
  const gymTrueCount = gymFlags.filter((v) => v).length
  const gymFalseCount = gymFlags.length - gymTrueCount
  // Majority rule prevents a single stray false-positive clip from flipping a non-gym project.
  const gymContentDetected: boolean | null =
    gymFlags.length === 0 ? null : gymTrueCount > 0 && gymTrueCount >= gymFalseCount

  const projectSummary = [
    `${clonedAssets.length} asset(s) (${clonedAssets.length - missingAssetIds.length} available)`,
    `${totalSegmentCount} unified segment(s)`,
    `${(totalDurationUs / 1_000_000).toFixed(1)}s total`,
    `gym=${gymContentDetected === null ? 'unknown' : gymContentDetected ? 'detected' : 'not detected'}`,
    `${repetitiveGroups.length} repetitive group(s)`,
    `${uncertainSegmentCount} uncertain`
  ].join(' · ')

  return ProjectFootageUnderstandingSchema.parse({
    schemaVersion: FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: params.projectId,
    projectFingerprint: params.projectFingerprint,
    computedAt: new Date().toISOString(),
    assetCount: clonedAssets.length,
    availableAssetCount: clonedAssets.length - missingAssetIds.length,
    missingAssetIds,
    reusedAssetIds: [...params.reusedAssetIds],
    recomputedAssetIds: [...params.recomputedAssetIds],
    totalDurationUs,
    totalSegmentCount,
    gymContentDetected,
    contextBreakdown,
    shotBreakdown,
    uncertainSegmentCount,
    repetitiveGroups,
    assets: clonedAssets,
    warnings: warnings.slice(0, 100),
    projectSummary
  })
}

// --- Stable Query API for Future Creative Intelligence (M19.4+) ---

/** Select the temporal observation actually overlapping a candidate, honoring scene provenance. */
export function findOverlappingUnifiedSegment(
  segments: readonly UnifiedSceneSegment[], sceneId: string | null, startUs: number, endUs: number
): UnifiedSceneSegment | undefined {
  return segments.filter((segment) => (sceneId === null || segment.sceneId === sceneId) &&
      segment.endUs > startUs && segment.startUs < endUs)
    .sort((a, b) => overlapDurationUs(b.startUs, b.endUs, startUs, endUs) -
      overlapDurationUs(a.startUs, a.endUs, startUs, endUs))[0]
}

export function listAllUnifiedSegments(
  understanding: ProjectFootageUnderstanding
): UnifiedSceneSegment[] {
  return understanding.assets.flatMap((a) => a.segments)
}

export function findMomentsByContext(
  understanding: ProjectFootageUnderstanding,
  category: GymContextCategory
): UnifiedSceneSegment[] {
  return listAllUnifiedSegments(understanding).filter((s) =>
    s.contextCategories.includes(category)
  )
}

export function rankShotsByFramingQuality(
  understanding: ProjectFootageUnderstanding
): UnifiedSceneSegment[] {
  return [...listAllUnifiedSegments(understanding)].sort(
    (a, b) =>
      b.qualityScores.framingScore - a.qualityScores.framingScore ||
      b.qualityScores.compositeScore - a.qualityScores.compositeScore
  )
}

export function findSpeechSections(
  understanding: ProjectFootageUnderstanding
): UnifiedSceneSegment[] {
  return listAllUnifiedSegments(understanding).filter((s) => s.hasSpeech)
}

export function findUsefulAudioSections(
  understanding: ProjectFootageUnderstanding
): UnifiedSceneSegment[] {
  return listAllUnifiedSegments(understanding).filter((s) => s.audioProfile.usefulAudio)
}

export function findRepetitiveScenes(
  understanding: ProjectFootageUnderstanding
): RepetitiveSceneGroup[] {
  return understanding.repetitiveGroups
}

export function getStrongestCandidateMoments(
  understanding: ProjectFootageUnderstanding,
  limit = 10
): UnifiedSceneSegment[] {
  return [...listAllUnifiedSegments(understanding)]
    .filter((s) => !s.observedFacts?.hasBlackFrame)
    .sort(
      (a, b) =>
        b.qualityScores.compositeScore - a.qualityScores.compositeScore ||
        a.startUs - b.startUs
    )
    .slice(0, Math.max(1, limit))
}
