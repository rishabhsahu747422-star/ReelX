import { z } from 'zod'
import { AiProviderIdSchema } from './ai'
import type { SceneBoundaryRef, VisualFrameSample } from './analysis'

/**
 * Shared versioned contracts for M19.2 Gym Scene & Action Understanding.
 *
 * Design invariants:
 * - Strictly separates deterministic `observedFacts` (OpenCV/FFprobe measurements)
 *   from probabilistic `modelInterpretation` (vision LLM classifications).
 * - Never assumes a video contains gym content (`non_gym` and `unknown` are first-class).
 * - Keeps `.reelx.json` strictly at `schemaVersion: 1` (stored in versioned sidecar).
 * - Low-confidence or unknown predictions are explicitly flagged `uncertain: true`.
 */

export const SCENE_UNDERSTANDING_SCHEMA_VERSION = 1 as const
export const SCENE_UNDERSTANDING_PROMPT_VERSION = '1.1.0' as const
export const UNCERTAINTY_CONFIDENCE_THRESHOLD = 0.6 as const
export const MAX_FRAMES_PER_WINDOW = 3 as const
export const MAX_UNDERSTANDING_WINDOWS = 40 as const

export const OBSERVATION_TYPES = ['shot', 'action', 'context', 'quality', 'moment'] as const
export type ObservationType = (typeof OBSERVATION_TYPES)[number]
export const ObservationTypeSchema = z.enum(OBSERVATION_TYPES)

export const SHOT_TYPES = [
  'wide',
  'medium',
  'closeup',
  'detail',
  'selfie_vlog',
  'unknown'
] as const
export type ShotType = (typeof SHOT_TYPES)[number]
export const ShotTypeSchema = z.enum(SHOT_TYPES)

export const GYM_CONTEXT_CATEGORIES = [
  'gym_environment',
  'exercise_equipment',
  'workout_activity',
  'physique_posing',
  'rest_period',
  'walking_preparation',
  'camera_facing_speech',
  'non_gym',
  'unknown'
] as const
export type GymContextCategory = (typeof GYM_CONTEXT_CATEGORIES)[number]
export const GymContextCategorySchema = z.enum(GYM_CONTEXT_CATEGORIES)

export const QUALITY_LEVELS = ['good', 'fair', 'poor', 'unknown'] as const
export type QualityLevel = (typeof QUALITY_LEVELS)[number]
export const QualityLevelSchema = z.enum(QUALITY_LEVELS)

export const SourceFrameRefSchema = z
  .object({
    frameId: z.string().min(1).max(64),
    fileName: z.string().regex(/^[a-zA-Z0-9_-]+\.jpg$/),
    timestampUs: z.number().int().nonnegative(),
    frameDirKey: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .strict()
export type SourceFrameRef = z.infer<typeof SourceFrameRefSchema>

/**
 * Deterministic facts measured directly from decoded frames via OpenCV/NumPy (M19.1).
 * Vision models NEVER author or override these values.
 */
export const ObservedFactsSchema = z
  .object({
    frameCount: z.number().int().positive(),
    meanLumaAvg: z.number().min(0).max(255),
    stdLumaAvg: z.number().min(0),
    sharpnessVarMin: z.number().min(0),
    sharpnessVarAvg: z.number().min(0),
    motionScoreMax: z.number().min(0).max(1).nullable(),
    overexposedRatioMax: z.number().min(0).max(1),
    underexposedRatioMax: z.number().min(0).max(1),
    hasBlackFrame: z.boolean(),
    allUsable: z.boolean(),
    blurredByMetric: z.boolean(),
    poorlyExposedByMetric: z.boolean(),
    highMotionByMetric: z.boolean()
  })
  .strict()
export type ObservedFacts = z.infer<typeof ObservedFactsSchema>

/**
 * Probabilistic interpretation returned by a vision-language model.
 */
export const ModelInterpretationSchema = z
  .object({
    provider: AiProviderIdSchema,
    model: z.string().min(1).max(256),
    promptVersion: z.string().min(1).max(32),
    isGymContent: z.boolean().nullable(),
    blur: z.boolean().nullable(),
    poorExposure: z.boolean().nullable(),
    cameraShake: z.boolean().nullable(),
    occlusion: z.boolean().nullable(),
    framingQuality: QualityLevelSchema,
    duplicateOrRedundant: z.boolean().nullable(),
    qualityNotes: z.string().max(400).nullable()
  })
  .strict()
export type ModelInterpretation = z.infer<typeof ModelInterpretationSchema>

export const SceneUnderstandingObservationSchema = z
  .object({
    observationId: z.string().min(1).max(64),
    assetId: z.string().min(1).max(128),
    sceneId: z.string().min(1).max(64).nullable(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    observationType: ObservationTypeSchema,
    shotType: ShotTypeSchema,
    contextCategories: z.array(GymContextCategorySchema).min(1).max(6),
    description: z.string().trim().min(1).max(600),
    actionMoment: z.string().trim().max(300).nullable(),
    labels: z.array(z.string().trim().min(1).max(64)).max(15),
    confidence: z.number().min(0).max(1),
    uncertain: z.boolean(),
    uncertaintyReason: z.string().max(300).nullable(),
    sourceFrameRefs: z.array(SourceFrameRefSchema).min(1).max(MAX_FRAMES_PER_WINDOW),
    observedFacts: ObservedFactsSchema,
    modelInterpretation: ModelInterpretationSchema
  })
  .strict()
  .refine((obs) => obs.endUs > obs.startUs, {
    message: 'Observation endUs must be strictly greater than startUs.',
    path: ['endUs']
  })
export type SceneUnderstandingObservation = z.infer<typeof SceneUnderstandingObservationSchema>

/**
 * Strict JSON schema the vision model must output per temporal frame window.
 */
export const AiWindowUnderstandingOutputSchema = z
  .object({
    isGymContent: z.boolean().nullable(),
    observationType: ObservationTypeSchema,
    shotType: ShotTypeSchema,
    contextCategories: z.array(GymContextCategorySchema).min(1).max(6),
    description: z.string().trim().min(1).max(600),
    actionMoment: z.string().trim().max(300).nullable(),
    labels: z.array(z.string().trim().min(1).max(64)).max(15),
    confidence: z.number().min(0).max(1),
    uncertaintyReason: z.string().max(300).nullable(),
    blur: z.boolean().nullable(),
    poorExposure: z.boolean().nullable(),
    cameraShake: z.boolean().nullable(),
    occlusion: z.boolean().nullable(),
    framingQuality: QualityLevelSchema,
    duplicateOrRedundant: z.boolean().nullable(),
    qualityNotes: z.string().max(400).nullable()
  })
  .strict()
export type AiWindowUnderstandingOutput = z.infer<typeof AiWindowUnderstandingOutputSchema>

export const AI_WINDOW_UNDERSTANDING_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'isGymContent',
    'observationType',
    'shotType',
    'contextCategories',
    'description',
    'actionMoment',
    'labels',
    'confidence',
    'uncertaintyReason',
    'blur',
    'poorExposure',
    'cameraShake',
    'occlusion',
    'framingQuality',
    'duplicateOrRedundant',
    'qualityNotes'
  ],
  properties: {
    isGymContent: { type: ['boolean', 'null'] },
    observationType: { type: 'string', enum: [...OBSERVATION_TYPES] },
    shotType: { type: 'string', enum: [...SHOT_TYPES] },
    contextCategories: {
      type: 'array',
      items: { type: 'string', enum: [...GYM_CONTEXT_CATEGORIES] }
    },
    description: { type: 'string' },
    actionMoment: { type: ['string', 'null'] },
    labels: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number' },
    uncertaintyReason: { type: ['string', 'null'] },
    blur: { type: ['boolean', 'null'] },
    poorExposure: { type: ['boolean', 'null'] },
    cameraShake: { type: ['boolean', 'null'] },
    occlusion: { type: ['boolean', 'null'] },
    framingQuality: { type: 'string', enum: [...QUALITY_LEVELS] },
    duplicateOrRedundant: { type: ['boolean', 'null'] },
    qualityNotes: { type: ['string', 'null'] }
  }
}

export const SceneUnderstandingResultSchema = z
  .object({
    schemaVersion: z.literal(SCENE_UNDERSTANDING_SCHEMA_VERSION),
    understandingId: z.string().min(1).max(64),
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    datasetFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    visualCacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    frameDirKey: z.string().regex(/^[a-f0-9]{64}$/),
    provider: AiProviderIdSchema,
    model: z.string().min(1).max(256),
    promptVersion: z.string().min(1).max(32),
    generatedAt: z.string().datetime(),
    sourceDurationUs: z.number().int().nonnegative(),
    frameCountAnalyzed: z.number().int().nonnegative(),
    skippedDuplicateFrames: z.number().int().nonnegative(),
    windowCount: z.number().int().nonnegative(),
    gymContentDetected: z.boolean(),
    gymConfidence: z.number().min(0).max(1),
    uncertainCount: z.number().int().nonnegative(),
    warnings: z.array(z.string().max(400)).max(50),
    elapsedMs: z.number().nonnegative(),
    observations: z.array(SceneUnderstandingObservationSchema)
  })
  .strict()
export type SceneUnderstandingResult = z.infer<typeof SceneUnderstandingResultSchema>

export const VisionModelCapabilitySchema = z
  .object({
    id: z.string().min(1),
    provider: AiProviderIdSchema,
    supportsVision: z.boolean(),
    sizeBytes: z.number().int().nonnegative().nullable(),
    parameterSize: z.string().nullable(),
    quantizationLevel: z.string().nullable(),
    recommendedFor4GbVram: z.boolean(),
    warning: z.string().nullable()
  })
  .strict()
export type VisionModelCapability = z.infer<typeof VisionModelCapabilitySchema>

export const RunSceneUnderstandingRequestSchema = z
  .object({
    requestId: z.string().min(1).max(128).optional(),
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    filePath: z.string().min(1).max(4096).refine((v) => !v.includes('\0')),
    provider: AiProviderIdSchema.optional(),
    model: z.string().trim().max(256).optional(),
    maxWindows: z.number().int().min(1).max(MAX_UNDERSTANDING_WINDOWS).default(12),
    framesPerWindow: z.number().int().min(1).max(MAX_FRAMES_PER_WINDOW).default(2)
  })
  .strict()
export type RunSceneUnderstandingRequest = z.infer<typeof RunSceneUnderstandingRequestSchema>

/** One bounded sampling plan for both the frame extraction and VLM requests. */
export function getAdaptiveVisionSampling(durationUs?: number): { maxWindows: number; framesPerWindow: number; maxFrames: number } {
  const seconds = Math.max(0, (durationUs ?? 0) / 1_000_000)
  const maxWindows = seconds >= 1800 ? 36 : seconds >= 900 ? 28 : seconds >= 300 ? 20 : seconds >= 60 ? 14 : 8
  return { maxWindows, framesPerWindow: 2, maxFrames: Math.min(120, Math.max(24, maxWindows * 3)) }
}


export const GetSceneUnderstandingRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    filePath: z.string().min(1).max(4096).refine((v) => !v.includes('\0')).optional()
  })
  .strict()

export const GetSceneUnderstandingResponseSchema = z
  .object({
    result: SceneUnderstandingResultSchema.nullable(),
    stale: z.boolean(),
    staleReason: z.string().nullable()
  })
  .strict()
export type GetSceneUnderstandingResponse = z.infer<typeof GetSceneUnderstandingResponseSchema>

export interface UnderstandingWindow {
  sceneId: string | null
  startUs: number
  endUs: number
  frames: VisualFrameSample[]
}

/**
 * Computes deterministic OpenCV/NumPy observed facts for a temporal window.
 * Never depends on LLM output.
 */
export function evaluateObservedFacts(frames: readonly VisualFrameSample[]): ObservedFacts {
  const count = Math.max(1, frames.length)
  const meanLumaAvg = frames.reduce((acc, f) => acc + f.meanLuma, 0) / count
  const stdLumaAvg = frames.reduce((acc, f) => acc + f.stdLuma, 0) / count
  const sharpnessVarMin = Math.min(...frames.map((f) => f.sharpnessVar))
  const sharpnessVarAvg = frames.reduce((acc, f) => acc + f.sharpnessVar, 0) / count
  const motionVals = frames
    .map((f) => f.motionScore)
    .filter((v): v is number => v !== null && Number.isFinite(v))
  const motionScoreMax = motionVals.length > 0 ? Math.max(...motionVals) : null
  const overexposedRatioMax = Math.max(...frames.map((f) => f.overexposedRatio))
  const underexposedRatioMax = Math.max(...frames.map((f) => f.underexposedRatio))
  const hasBlackFrame = frames.some((f) => f.isBlackFallback)
  const allUsable = frames.every((f) => f.isUsable)

  return {
    frameCount: frames.length,
    meanLumaAvg: Number(meanLumaAvg.toFixed(2)),
    stdLumaAvg: Number(stdLumaAvg.toFixed(2)),
    sharpnessVarMin: Number(sharpnessVarMin.toFixed(2)),
    sharpnessVarAvg: Number(sharpnessVarAvg.toFixed(2)),
    motionScoreMax: motionScoreMax !== null ? Number(motionScoreMax.toFixed(4)) : null,
    overexposedRatioMax: Number(overexposedRatioMax.toFixed(4)),
    underexposedRatioMax: Number(underexposedRatioMax.toFixed(4)),
    hasBlackFrame,
    allUsable,
    blurredByMetric: sharpnessVarMin < 15.0,
    poorlyExposedByMetric:
      hasBlackFrame ||
      meanLumaAvg < 30 ||
      meanLumaAvg > 230 ||
      overexposedRatioMax > 0.5 ||
      underexposedRatioMax > 0.75,
    highMotionByMetric: motionScoreMax !== null && motionScoreMax > 0.28
  }
}

/**
 * Groups M19.1 deduplicated sampled frames into chronological temporal windows
 * anchored on scene boundaries (when available) or consecutive frame spans.
 */
export function buildUnderstandingWindows(params: {
  frames: readonly VisualFrameSample[]
  sceneBoundaries: readonly SceneBoundaryRef[]
  sourceDurationUs: number
  maxWindows: number
  framesPerWindow: number
}): UnderstandingWindow[] {
  const usable = params.frames
    .filter((f) => f.fileName !== null)
    .sort((a, b) => a.timestampUs - b.timestampUs)
  if (usable.length === 0) return []

  const perWindow = Math.max(1, Math.min(MAX_FRAMES_PER_WINDOW, params.framesPerWindow))
  const maxWin = Math.max(1, Math.min(MAX_UNDERSTANDING_WINDOWS, params.maxWindows))
  const sceneMap = new Map(params.sceneBoundaries.map((s) => [s.sceneId, s]))

  const groups: UnderstandingWindow[] = []
  // A scene detector can return one scene for an entire long vlog. Treat widely
  // separated samples as distinct local observations instead of labeling the
  // whole source based on two distant images. Keep actual source scene IDs.
  function appendLocalWindows(list: VisualFrameSample[], scene: SceneBoundaryRef | null): void {
    const chunks: VisualFrameSample[][] = []
    for (const frame of list) {
      const previous = chunks[chunks.length - 1]
      if (previous && previous.length < perWindow && frame.timestampUs - previous[0]!.timestampUs <= 8_000_000) previous.push(frame)
      else chunks.push([frame])
    }
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!
      const first = chunk[0]!.timestampUs
      const last = chunk[chunk.length - 1]!.timestampUs
      const prev = chunks[i - 1]
      const next = chunks[i + 1]
      const startUs = Math.max(scene?.startUs ?? 0, first - 5_000_000, prev ? Math.ceil((prev[prev.length - 1]!.timestampUs + first) / 2) : 0)
      const assetEndUs = scene?.endUs ?? (params.sourceDurationUs > 0 ? params.sourceDurationUs : last + 5_000_000)
      const endUs = Math.min(assetEndUs, last + 5_000_000, next ? Math.ceil((last + next[0]!.timestampUs) / 2) : assetEndUs)
      if (endUs > startUs) groups.push({ sceneId: scene?.sceneId ?? null, startUs, endUs, frames: chunk })
    }
  }

  const hasSceneIds = usable.some((f) => f.sceneId !== null)

  if (hasSceneIds) {
    const byScene = new Map<string, VisualFrameSample[]>()
    for (const frame of usable) {
      const key = frame.sceneId ?? `__ts_${frame.index}`
      const list = byScene.get(key)
      if (list) list.push(frame)
      else byScene.set(key, [frame])
    }
    for (const [key, list] of byScene.entries()) {
      const sc = sceneMap.get(key)
      if (sc && sc.endUs - sc.startUs <= 20_000_000) {
        const picked = list.length <= perWindow ? list : Array.from({ length: perWindow }, (_, i) =>
          list[Math.round((i * (list.length - 1)) / Math.max(1, perWindow - 1))]!)
        groups.push({ sceneId: sc.sceneId, startUs: sc.startUs, endUs: sc.endUs, frames: picked })
      } else {
        appendLocalWindows(list, sc ?? null)
      }
    }
  } else {
    appendLocalWindows(usable, null)
  }

  groups.sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
  if (groups.length <= maxWin) return groups

  // Deterministically subsample preserving opening and ending windows.
  const sampled: UnderstandingWindow[] = []
  for (let i = 0; i < maxWin; i += 1) {
    const idx =
      maxWin === 1 ? 0 : Math.round((i * (groups.length - 1)) / Math.max(1, maxWin - 1))
    sampled.push(groups[idx]!)
  }
  return sampled
}
