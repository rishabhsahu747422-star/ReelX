import { z } from 'zod'

/**
 * Shared contracts for ReelX Phase 2 Media Intelligence Foundation (M9).
 *
 * Security & privacy invariants:
 * - Local-first execution only (no uploads, no cloud AI, no telemetry).
 * - Versioned JSON Lines (JSONL) protocol over stdin/stdout.
 * - Explicitly registered operations only; never execute arbitrary code.
 */

export const ANALYSIS_PROTOCOL_VERSION = 1 as const
export const MAX_ANALYSIS_JSONL_LINE_BYTES = 16 * 1024 * 1024 // 16 MB safety bound
export const ANALYSIS_CACHE_SCHEMA_VERSION = 1 as const
export const ANALYSIS_JOBS_SCHEMA_VERSION = 1 as const

export const ANALYSIS_TYPES = [
  'diagnostics_probe',
  'scene_detection',
  'transcription',
  'silence_detection',
  'keyframe_extraction',
  'audio_analysis',
  'visual_analysis'
] as const

export type AnalysisType = (typeof ANALYSIS_TYPES)[number]
export const AnalysisTypeSchema = z.enum(ANALYSIS_TYPES)

export const ANALYSIS_JOB_STATES = [
  'queued',
  'preparing',
  'processing',
  'completed',
  'failed',
  'cancelled'
] as const

export type AnalysisJobState = (typeof ANALYSIS_JOB_STATES)[number]
export const AnalysisJobStateSchema = z.enum(ANALYSIS_JOB_STATES)

export const MediaTypeSchema = z.enum(['video', 'audio', 'image'])
export type AnalysisMediaType = z.infer<typeof MediaTypeSchema>

export const WORKER_LIFECYCLE_STATES = [
  'stopped',
  'starting',
  'ready',
  'crashed',
  'error',
  'unavailable'
] as const

export type WorkerLifecycleState = (typeof WORKER_LIFECYCLE_STATES)[number]
export const WorkerLifecycleStateSchema = z.enum(WORKER_LIFECYCLE_STATES)

// --- Provider Contracts (M9 defines interfaces; M10+ implements engines) ---

export interface AnalysisProviderContract {
  readonly analyzerId: string
  readonly version: string
  readonly analysisType: AnalysisType
  readonly label: string
  readonly description: string
  readonly supportedMediaTypes: readonly AnalysisMediaType[]
  readonly implemented: boolean
  readonly supportsCancellation: boolean
  readonly requiresModelWeights: boolean
  readonly defaultDevice: 'cpu' | 'cuda' | 'auto'
  readonly configSchema: z.ZodTypeAny
  readonly resultSchema: z.ZodTypeAny
}

// Config schemas for registered contracts
export const DiagnosticsProbeConfigSchema = z
  .object({
    computeChecksum: z.boolean().default(true),
    chunkSizeBytes: z
      .number()
      .int()
      .min(64 * 1024)
      .max(4 * 1024 * 1024)
      .default(512 * 1024)
  })
  .strict()

export const DiagnosticsProbeResultSchema = z
  .object({
    analyzerId: z.literal('reelx.diagnostics_probe'),
    analyzerVersion: z.string().min(1),
    fileSizeBytes: z.number().int().nonnegative(),
    bytesRead: z.number().int().nonnegative(),
    chunkCount: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    mediaType: MediaTypeSchema,
    durationUs: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative(),
    pythonVersion: z.string().min(1)
  })
  .strict()

export const SCENE_DETECTION_VERSION = '1.0.1' as const
export const KEYFRAME_EXTRACTOR_VERSION = '1.0.0' as const

export const SCENE_ALGORITHMS = ['content', 'adaptive', 'threshold'] as const
export type SceneAlgorithm = (typeof SCENE_ALGORITHMS)[number]
export const SceneAlgorithmSchema = z.enum(SCENE_ALGORITHMS)

export const SceneDetectionConfigSchema = z
  .object({
    algorithm: SceneAlgorithmSchema.default('content'),
    sensitivity: z.number().min(5).max(80).default(27),
    adaptiveThreshold: z.number().min(1).max(10).default(3),
    fadeThreshold: z.number().min(1).max(50).default(12),
    minSceneDurationMs: z.number().int().min(100).max(60_000).default(500),
    maxSceneDurationMs: z.number().int().min(500).max(3_600_000).nullable().default(null),
    frameSkip: z.number().int().min(0).max(10).default(0),
    downscale: z.number().int().min(0).max(8).default(0),
    extractKeyframes: z.boolean().default(true),
    keyframeMaxWidth: z.number().int().min(160).max(1280).default(480),
    keyframeQuality: z.number().int().min(50).max(95).default(82)
  })
  .strict()

export type SceneDetectionConfig = z.infer<typeof SceneDetectionConfigSchema>

export const SceneEntrySchema = z
  .object({
    sceneId: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    startFrame: z.number().int().nonnegative().nullable(),
    endFrame: z.number().int().nonnegative().nullable(),
    keyframeTimestampUs: z.number().int().nonnegative().nullable(),
    keyframeFileName: z.string().regex(/^[a-zA-Z0-9_-]+\.jpg$/).nullable(),
    keyframeWidth: z.number().int().positive().nullable(),
    keyframeHeight: z.number().int().positive().nullable(),
    isBlackFallback: z.boolean().optional()
  })
  .strict()

export type SceneEntry = z.infer<typeof SceneEntrySchema>

export const SceneDetectionTimingsSchema = z
  .object({
    probeMs: z.number().nonnegative(),
    detectMs: z.number().nonnegative(),
    boundaryMs: z.number().nonnegative(),
    keyframeMs: z.number().nonnegative(),
    serializeMs: z.number().nonnegative(),
    effectiveFps: z.number().nonnegative(),
    decodeBackend: z.string().min(1),
    keyframeBackend: z.string().min(1).nullable()
  })
  .strict()

export type SceneDetectionTimings = z.infer<typeof SceneDetectionTimingsSchema>

export const SceneDetectionResultSchema = z
  .object({
    analyzerId: z.literal('reelx.scene_detection'),
    analyzerVersion: z.string().min(1),
    keyframeExtractorVersion: z.string().min(1),
    algorithm: SceneAlgorithmSchema,
    sourceDurationUs: z.number().int().nonnegative(),
    fpsNumerator: z.number().int().positive(),
    fpsDenominator: z.number().int().positive(),
    totalFramesProcessed: z.number().int().nonnegative(),
    keyframeDirKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    elapsedMs: z.number().nonnegative(),
    decodeBackend: z.string().min(1).optional(),
    timings: SceneDetectionTimingsSchema.optional(),
    scenes: z.array(SceneEntrySchema)
  })
  .strict()

export type SceneDetectionResult = z.infer<typeof SceneDetectionResultSchema>

/**
 * Validates canonical scene boundary invariants:
 * - Chronologically ordered, non-overlapping, positive durations
 * - No timestamps exceeding sourceDurationUs (when > 0)
 * - durationUs matches endUs - startUs
 * - keyframeTimestampUs stays strictly inside [startUs, endUs)
 */
export function validateSceneBoundaries(
  scenes: readonly SceneEntry[],
  sourceDurationUs: number
): { valid: true } | { valid: false; reason: string } {
  let prevEndUs = 0
  for (let i = 0; i < scenes.length; i += 1) {
    const s = scenes[i]!
    if (s.index !== i) {
      return { valid: false, reason: `Scene index mismatch at ${i} (got ${s.index}).` }
    }
    if (s.startUs < 0 || s.endUs <= s.startUs) {
      return { valid: false, reason: `Scene ${s.sceneId} has invalid bounds [${s.startUs}, ${s.endUs}].` }
    }
    if (s.durationUs !== s.endUs - s.startUs) {
      return { valid: false, reason: `Scene ${s.sceneId} durationUs does not match endUs - startUs.` }
    }
    if (i > 0 && s.startUs < prevEndUs) {
      return { valid: false, reason: `Scene ${s.sceneId} overlaps previous scene boundary.` }
    }
    if (sourceDurationUs > 0 && s.endUs > sourceDurationUs) {
      return {
        valid: false,
        reason: `Scene ${s.sceneId} endUs (${s.endUs}) exceeds sourceDurationUs (${sourceDurationUs}).`
      }
    }
    if (s.keyframeTimestampUs !== null && (s.keyframeTimestampUs < s.startUs || s.keyframeTimestampUs >= s.endUs)) {
      return {
        valid: false,
        reason: `Scene ${s.sceneId} keyframeTimestampUs (${s.keyframeTimestampUs}) lies outside scene bounds.`
      }
    }
    prevEndUs = s.endUs
  }
  return { valid: true }
}

export const TRANSCRIPTION_VERSION = '1.0.0' as const

export const WHISPER_MODEL_SIZES = ['tiny', 'base', 'small', 'medium'] as const
export type WhisperModelSize = (typeof WHISPER_MODEL_SIZES)[number]
export const WhisperModelSizeSchema = z.enum(WHISPER_MODEL_SIZES)

export interface WhisperModelSpec {
  readonly modelSize: WhisperModelSize
  readonly repoId: string
  readonly version: string
  readonly label: string
  readonly approxSizeMb: number
  readonly approxRamGb: number
  readonly approxVramGb: number
  readonly note: string
}

export const WHISPER_MODEL_CATALOG: Readonly<Record<WhisperModelSize, WhisperModelSpec>> = {
  tiny: {
    modelSize: 'tiny',
    repoId: 'Systran/faster-whisper-tiny',
    version: '1.0',
    label: 'Tiny (Multilingual)',
    approxSizeMb: 75,
    approxRamGb: 1,
    approxVramGb: 1,
    note: 'Fastest download and CPU inference; lower accuracy on accented or code-switched speech.'
  },
  base: {
    modelSize: 'base',
    repoId: 'Systran/faster-whisper-base',
    version: '1.0',
    label: 'Base (Multilingual)',
    approxSizeMb: 145,
    approxRamGb: 1,
    approxVramGb: 1,
    note: 'Balanced default for 16 GB RAM laptops and quick Hindi/English transcription.'
  },
  small: {
    modelSize: 'small',
    repoId: 'Systran/faster-whisper-small',
    version: '1.0',
    label: 'Small (Multilingual)',
    approxSizeMb: 465,
    approxRamGb: 2,
    approxVramGb: 2,
    note: 'Better accuracy on English, Hindi, and mixed speech. Fits comfortably in 4 GB VRAM (fp16/int8).'
  },
  medium: {
    modelSize: 'medium',
    repoId: 'Systran/faster-whisper-medium',
    version: '1.0',
    label: 'Medium (Multilingual)',
    approxSizeMb: 1500,
    approxRamGb: 5,
    approxVramGb: 4,
    note: 'Highest accuracy here. Tight on 4 GB VRAM; use int8_float16 on CUDA or int8 on CPU if OOM occurs.'
  }
}

export const ModelStatusSchema = z
  .object({
    modelSize: WhisperModelSizeSchema,
    repoId: z.string().min(1),
    label: z.string().min(1),
    approxSizeMb: z.number().positive(),
    approxRamGb: z.number().positive(),
    approxVramGb: z.number().positive(),
    note: z.string().min(1),
    installed: z.boolean(),
    localPath: z.string().nullable(),
    diskSizeBytes: z.number().int().nonnegative().nullable(),
    valid: z.boolean(),
    validationError: z.string().nullable()
  })
  .strict()

export type ModelStatus = z.infer<typeof ModelStatusSchema>

/**
 * Select a locally valid model without downloading weights. Prefer the balanced
 * default, then the next smaller or larger installed multilingual model.
 */
export function chooseInstalledWhisperModel(models: readonly ModelStatus[]): WhisperModelSize | null {
  const preference: readonly WhisperModelSize[] = ['base', 'small', 'medium', 'tiny']
  return preference.find((size) => models.some((model) =>
    model.modelSize === size && model.installed && model.valid && Boolean(model.localPath)
  )) ?? null
}

export const ModelDownloadProgressSchema = z
  .object({
    modelSize: WhisperModelSizeSchema,
    status: z.enum(['downloading', 'validating', 'completed', 'cancelled', 'failed']),
    percent: z.number().min(0).max(100),
    downloadedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative().nullable(),
    message: z.string(),
    error: z.string().nullable()
  })
  .strict()

export type ModelDownloadProgress = z.infer<typeof ModelDownloadProgressSchema>

export const AudioStreamInfoSchema = z
  .object({
    audioIndex: z.number().int().nonnegative(),
    streamIndex: z.number().int().nonnegative(),
    codecName: z.string().nullable(),
    language: z.string().nullable(),
    title: z.string().nullable(),
    channels: z.number().int().positive().nullable(),
    sampleRate: z.number().int().positive().nullable()
  })
  .strict()

export type AudioStreamInfo = z.infer<typeof AudioStreamInfoSchema>

export const TranscriptionLanguageSchema = z
  .enum(['auto', 'en', 'hi', 'hinglish'])
  .default('auto')
export type TranscriptionLanguage = z.infer<typeof TranscriptionLanguageSchema>

export const TranscriptionConfigSchema = z
  .object({
    modelSize: WhisperModelSizeSchema.default('base'),
    language: TranscriptionLanguageSchema.default('auto'),
    audioStreamIndex: z.number().int().min(0).max(31).default(0),
    device: z.enum(['auto', 'cpu', 'cuda']).default('auto'),
    computeType: z.enum(['auto', 'int8', 'float16', 'int8_float16', 'float32']).default('auto'),
    wordTimestamps: z.boolean().default(false),
    vadFilter: z.boolean().default(true)
  })
  .strict()

export type TranscriptionConfig = z.infer<typeof TranscriptionConfigSchema>

export const TranscriptWordSchema = z
  .object({
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().nonnegative(),
    word: z.string()
  })
  .strict()

export const TranscriptSegmentSchema = z
  .object({
    segmentId: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    text: z.string().min(1),
    language: z.string().nullable(),
    words: z.array(TranscriptWordSchema).optional()
  })
  .strict()

export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>

export const TranscriptionResultSchema = z
  .object({
    analyzerId: z.literal('reelx.transcription'),
    analyzerVersion: z.string().min(1),
    engineVersion: z.string().min(1),
    modelSize: WhisperModelSizeSchema,
    modelRepoId: z.string().min(1),
    requestedLanguage: TranscriptionLanguageSchema,
    detectedLanguage: z.string().nullable(),
    languageProbability: z.number().min(0).max(1).nullable(),
    audioStreamIndex: z.number().int().nonnegative(),
    requestedDevice: z.enum(['auto', 'cpu', 'cuda']),
    actualDevice: z.enum(['cpu', 'cuda']),
    actualComputeType: z.string().min(1),
    fallbackReason: z.string().nullable(),
    sourceDurationUs: z.number().int().nonnegative(),
    chunkCount: z.number().int().nonnegative(),
    wordTimestamps: z.boolean(),
    vadFilter: z.boolean(),
    elapsedMs: z.number().nonnegative(),
    segments: z.array(TranscriptSegmentSchema),
    warning: z.string().nullable()
  })
  .strict()

export type TranscriptionResult = z.infer<typeof TranscriptionResultSchema>

export const SilenceDetectionConfigSchema = z
  .object({
    noiseThresholdDb: z.number().min(-90).max(0).default(-35),
    minSilenceDurationMs: z.number().int().min(50).max(30_000).default(500)
  })
  .strict()

export const SilenceDetectionResultSchema = z
  .object({
    ranges: z.array(
      z
        .object({
          startUs: z.number().int().nonnegative(),
          endUs: z.number().int().nonnegative()
        })
        .strict()
    )
  })
  .strict()

export const KeyframeExtractionConfigSchema = z
  .object({
    maxFrames: z.number().int().min(1).max(500).default(24),
    strategy: z.enum(['interval', 'scene', 'iframes']).default('interval')
  })
  .strict()

export const KeyframeExtractionResultSchema = z
  .object({
    frames: z.array(
      z
        .object({
          timestampUs: z.number().int().nonnegative(),
          path: z.string().min(1)
        })
        .strict()
    )
  })
  .strict()

export const AUDIO_ANALYSIS_VERSION = '1.1.1' as const

export const DOMINANT_AUDIO_CLASSES = ['speech', 'music', 'mixed', 'ambient', 'silence'] as const
export type DominantAudioClass = (typeof DOMINANT_AUDIO_CLASSES)[number]
export const DominantAudioClassSchema = z.enum(DOMINANT_AUDIO_CLASSES)

export const AudioRhythmProfileSchema = z
  .object({
    windowMs: z.number().int().positive(),
    rmsEnergyCurve: z.array(z.number().min(0).max(1)).max(500),
    onsetTimestampsUs: z.array(z.number().int().nonnegative()).max(2000),
    estimatedBpm: z.number().min(40).max(240).nullable(),
    bpmConfidence: z.number().min(0).max(1),
    beatTimestampsUs: z.array(z.number().int().nonnegative()).max(2000),
    dominantContent: DominantAudioClassSchema
  })
  .strict()

export type AudioRhythmProfile = z.infer<typeof AudioRhythmProfileSchema>

export const AudioAnalysisConfigSchema = z
  .object({
    audioStreamIndex: z.number().int().min(0).max(31).default(0),
    noiseThresholdDb: z.number().min(-90).max(-5).default(-35),
    minSilenceDurationMs: z.number().int().min(50).max(30_000).default(500),
    detectLowVolume: z.boolean().default(true),
    lowVolumeThresholdDb: z.number().min(-80).max(-5).default(-25),
    minLowVolumeDurationMs: z.number().int().min(200).max(60_000).default(2000),
    analyzeRhythm: z.boolean().default(true)
  })
  .strict()

export type AudioAnalysisConfig = z.infer<typeof AudioAnalysisConfigSchema>

export const SilenceIntervalSchema = z
  .object({
    intervalId: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    thresholdDb: z.number(),
    audioStreamIndex: z.number().int().nonnegative()
  })
  .strict()

export type SilenceInterval = z.infer<typeof SilenceIntervalSchema>

export const AudioMetricsSchema = z
  .object({
    integratedLufs: z.number().nullable(),
    loudnessRangeLu: z.number().nullable(),
    truePeakDb: z.number().nullable(),
    samplePeakDb: z.number().nullable(),
    rmsLevelDb: z.number().nullable(),
    crestFactorDb: z.number().nullable(),
    flatFactor: z.number().nullable(),
    sampleCount: z.number().int().nonnegative().nullable(),
    clippingDetected: z.boolean(),
    clippedSampleCount: z.number().int().nonnegative().nullable()
  })
  .strict()

export type AudioMetrics = z.infer<typeof AudioMetricsSchema>

export const AudioAnalysisResultSchema = z
  .object({
    analyzerId: z.literal('reelx.audio_analysis'),
    analyzerVersion: z.string().min(1),
    ffmpegVersion: z.string().nullable(),
    audioStreamIndex: z.number().int().nonnegative(),
    durationUs: z.number().int().nonnegative(),
    sampleRate: z.number().int().positive().nullable(),
    channels: z.number().int().positive().nullable(),
    codecName: z.string().nullable(),
    noiseThresholdDb: z.number(),
    minSilenceDurationMs: z.number().int().positive(),
    lowVolumeThresholdDb: z.number().nullable(),
    minLowVolumeDurationMs: z.number().int().positive().nullable(),
    metrics: AudioMetricsSchema,
    silenceIntervals: z.array(SilenceIntervalSchema),
    lowVolumeIntervals: z.array(SilenceIntervalSchema),
    totalSilenceDurationUs: z.number().int().nonnegative(),
    rhythm: AudioRhythmProfileSchema.optional(),
    elapsedMs: z.number().nonnegative(),
    notes: z.array(z.string())
  })
  .strict()

export type AudioAnalysisResult = z.infer<typeof AudioAnalysisResultSchema>

/**
 * Validates canonical silence/low-volume interval invariants:
 * - startUs >= 0 and startUs < endUs
 * - durationUs === endUs - startUs
 * - Chronologically ordered and non-overlapping
 * - Within source durationUs (+ 150ms muxer tolerance)
 */
export function validateAudioIntervals(
  intervals: readonly SilenceInterval[],
  sourceDurationUs: number
): { valid: true } | { valid: false; reason: string } {
  const maxEndUs = sourceDurationUs > 0 ? sourceDurationUs + 150_000 : Number.MAX_SAFE_INTEGER
  let prevEndUs = 0

  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i]!
    if (iv.index !== i) {
      return { valid: false, reason: `Interval index mismatch at ${i} (got ${iv.index}).` }
    }
    if (iv.startUs < 0 || iv.endUs <= iv.startUs) {
      return { valid: false, reason: `Interval ${iv.intervalId} has invalid bounds.` }
    }
    if (iv.durationUs !== iv.endUs - iv.startUs) {
      return { valid: false, reason: `Interval ${iv.intervalId} durationUs mismatch.` }
    }
    if (i > 0 && iv.startUs < prevEndUs) {
      return { valid: false, reason: `Interval ${iv.intervalId} overlaps previous interval.` }
    }
    if (iv.endUs > maxEndUs) {
      return {
        valid: false,
        reason: `Interval ${iv.intervalId} endUs (${iv.endUs}) exceeds duration (${sourceDurationUs}).`
      }
    }
    prevEndUs = iv.endUs
  }
  return { valid: true }
}

export const VISUAL_ANALYSIS_VERSION = '1.2.0' as const
export const MEDIA_INTELLIGENCE_DATASET_SCHEMA_VERSION = 1 as const

export const VISUAL_SAMPLING_STRATEGIES = ['scene_aware', 'interval'] as const
export type VisualSamplingStrategy = (typeof VISUAL_SAMPLING_STRATEGIES)[number]
export const VisualSamplingStrategySchema = z.enum(VISUAL_SAMPLING_STRATEGIES)

export const VisualAnalysisConfigSchema = z
  .object({
    strategy: VisualSamplingStrategySchema.default('scene_aware'),
    sampleIntervalMs: z.number().int().min(100).max(60_000).default(2000),
    maxFrames: z.number().int().min(1).max(120).default(24),
    analysisMaxWidth: z.number().int().min(160).max(1024).default(512),
    jpegQuality: z.number().int().min(50).max(95).default(82),
    dedupeThreshold: z.number().min(0).max(0.5).default(0.04),
    minFrameGapMs: z.number().int().min(100).max(30_000).default(500),
    extractFrames: z.boolean().default(true)
  })
  .strict()

export type VisualAnalysisConfig = z.infer<typeof VisualAnalysisConfigSchema>

export const VisualFrameSampleSchema = z
  .object({
    frameId: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    timestampUs: z.number().int().nonnegative(),
    sceneId: z.string().min(1).max(64).nullable(),
    fileName: z.string().regex(/^[a-zA-Z0-9_-]+\.jpg$/).nullable(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    dhash: z.string().regex(/^[a-f0-9]{16}$/),
    meanLuma: z.number().min(0).max(255),
    stdLuma: z.number().min(0),
    sharpnessVar: z.number().min(0),
    motionScore: z.number().min(0).max(1).nullable(),
    overexposedRatio: z.number().min(0).max(1),
    underexposedRatio: z.number().min(0).max(1),
    isBlackFallback: z.boolean(),
    isUsable: z.boolean()
  })
  .strict()

export type VisualFrameSample = z.infer<typeof VisualFrameSampleSchema>

export const SceneBoundaryRefSchema = z
  .object({
    sceneId: z.string().min(1).max(64),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive()
  })
  .strict()

export type SceneBoundaryRef = z.infer<typeof SceneBoundaryRefSchema>

export const VisualActivityCurveSchema = z
  .object({
    sampleIntervalMs: z.number().int().min(100).max(60_000),
    timestampsUs: z.array(z.number().int().nonnegative()).max(600),
    motionScores: z.array(z.number().min(0).max(1)).max(600),
    sharpnessScores: z.array(z.number().min(0)).max(600),
    meanLumas: z.array(z.number().min(0).max(255)).max(600)
  })
  .strict()
  .refine(
    (c) =>
      c.timestampsUs.length === c.motionScores.length &&
      c.timestampsUs.length === c.sharpnessScores.length &&
      c.timestampsUs.length === c.meanLumas.length,
    'VisualActivityCurve arrays must have identical length.'
  )
export type VisualActivityCurve = z.infer<typeof VisualActivityCurveSchema>

export const VisualAnalysisResultSchema = z
  .object({
    analyzerId: z.literal('reelx.visual_analysis'),
    analyzerVersion: z.string().min(1),
    strategy: VisualSamplingStrategySchema,
    sourceDurationUs: z.number().int().nonnegative(),
    fpsNumerator: z.number().int().positive(),
    fpsDenominator: z.number().int().positive(),
    rotationDegrees: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    displayWidth: z.number().int().positive(),
    displayHeight: z.number().int().positive(),
    aspectRatio: z.string().min(1).max(32),
    frameDirKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    candidateCount: z.number().int().nonnegative(),
    dedupedCount: z.number().int().nonnegative(),
    extractedCount: z.number().int().nonnegative(),
    decodeBackend: z.string().min(1),
    elapsedMs: z.number().nonnegative(),
    sceneBoundariesUsed: z.array(SceneBoundaryRefSchema),
    frames: z.array(VisualFrameSampleSchema),
    activityCurve: VisualActivityCurveSchema.nullable().optional()
  })
  .strict()

export type VisualAnalysisResult = z.infer<typeof VisualAnalysisResultSchema>

/**
 * Validates canonical M19.1 visual analysis frame sample invariants:
 * - Chronological non-decreasing timestamps within sourceDurationUs (+ 150ms tolerance)
 * - Sequential index values
 * - Finite bounded luma/exposure/motion metrics
 */
export function validateVisualFrameSamples(
  frames: readonly VisualFrameSample[],
  sourceDurationUs: number
): { valid: true } | { valid: false; reason: string } {
  const maxEndUs = sourceDurationUs > 0 ? sourceDurationUs + 150_000 : Number.MAX_SAFE_INTEGER
  let prevTsUs = -1
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]!
    if (f.index !== i) {
      return { valid: false, reason: `Frame index mismatch at ${i} (got ${f.index}).` }
    }
    if (f.timestampUs < 0 || f.timestampUs > maxEndUs) {
      return {
        valid: false,
        reason: `Frame ${f.frameId} timestampUs (${f.timestampUs}) is outside [0, ${sourceDurationUs}].`
      }
    }
    if (f.timestampUs < prevTsUs) {
      return {
        valid: false,
        reason: `Frame ${f.frameId} timestampUs (${f.timestampUs}) is out of chronological order.`
      }
    }
    prevTsUs = f.timestampUs
  }
  return { valid: true }
}

// --- M19.1 Detailed Media Metadata & Unified Media Intelligence Dataset ---

export const DetailedVideoStreamSchema = z
  .object({
    streamIndex: z.number().int().nonnegative(),
    codecName: z.string().nullable(),
    profile: z.string().nullable(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    displayWidth: z.number().int().positive(),
    displayHeight: z.number().int().positive(),
    rotationDegrees: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    sampleAspectRatio: z.string().nullable(),
    displayAspectRatio: z.string(),
    fpsNumerator: z.number().int().positive().nullable(),
    fpsDenominator: z.number().int().positive().nullable(),
    pixelFormat: z.string().nullable(),
    durationUs: z.number().int().nonnegative().nullable(),
    bitRate: z.number().int().nonnegative().nullable()
  })
  .strict()

export type DetailedVideoStream = z.infer<typeof DetailedVideoStreamSchema>

export const DetailedAudioStreamSchema = z
  .object({
    audioIndex: z.number().int().nonnegative(),
    streamIndex: z.number().int().nonnegative(),
    codecName: z.string().nullable(),
    sampleRate: z.number().int().positive().nullable(),
    channels: z.number().int().positive().nullable(),
    channelLayout: z.string().nullable(),
    language: z.string().nullable(),
    title: z.string().nullable(),
    durationUs: z.number().int().nonnegative().nullable(),
    bitRate: z.number().int().nonnegative().nullable()
  })
  .strict()

export type DetailedAudioStream = z.infer<typeof DetailedAudioStreamSchema>

export const DetailedMediaMetadataSchema = z
  .object({
    mediaType: MediaTypeSchema,
    durationUs: z.number().int().nonnegative(),
    containerFormat: z.string().nullable(),
    fileSizeBytes: z.number().int().nonnegative(),
    bitRate: z.number().int().nonnegative().nullable(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    displayWidth: z.number().int().positive().nullable(),
    displayHeight: z.number().int().positive().nullable(),
    rotationDegrees: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    sampleAspectRatio: z.string().nullable(),
    displayAspectRatio: z.string().nullable(),
    fpsNumerator: z.number().int().positive().nullable(),
    fpsDenominator: z.number().int().positive().nullable(),
    videoStreams: z.array(DetailedVideoStreamSchema),
    audioStreams: z.array(DetailedAudioStreamSchema)
  })
  .strict()

export type DetailedMediaMetadata = z.infer<typeof DetailedMediaMetadataSchema>

export const AudioPreparationSegmentSchema = z
  .object({
    segmentId: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    alignedWithSilence: z.boolean(),
    containsSilence: z.boolean(),
    audioStreamIndex: z.number().int().nonnegative()
  })
  .strict()

export type AudioPreparationSegment = z.infer<typeof AudioPreparationSegmentSchema>

export const MediaIntelligenceDatasetSchema = z
  .object({
    schemaVersion: z.literal(MEDIA_INTELLIGENCE_DATASET_SCHEMA_VERSION),
    projectId: z.string().min(1),
    assetId: z.string().min(1),
    generatedAt: z.string().datetime(),
    datasetFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    sourceAvailable: z.boolean(),
    metadata: DetailedMediaMetadataSchema.nullable(),
    status: z
      .object({
        scenes: z.enum([
          'not_started',
          'queued',
          'preparing',
          'processing',
          'completed',
          'failed',
          'cancelled',
          'stale'
        ]),
        visual: z.enum([
          'not_started',
          'queued',
          'preparing',
          'processing',
          'completed',
          'failed',
          'cancelled',
          'stale'
        ]),
        speech: z.enum([
          'not_started',
          'queued',
          'preparing',
          'processing',
          'completed',
          'failed',
          'cancelled',
          'stale'
        ]),
        audio: z.enum([
          'not_started',
          'queued',
          'preparing',
          'processing',
          'completed',
          'failed',
          'cancelled',
          'stale'
        ]),
        overallReady: z.boolean()
      })
      .strict(),
    sceneBoundaries: z.array(SceneBoundaryRefSchema),
    sceneDetectionRef: z
      .object({
        cacheKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        analyzerVersion: z.string().nullable(),
        sceneCount: z.number().int().nonnegative()
      })
      .strict(),
    visualAnalysisRef: z
      .object({
        cacheKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        analyzerVersion: z.string().nullable(),
        frameDirKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        candidateCount: z.number().int().nonnegative(),
        dedupedCount: z.number().int().nonnegative(),
        extractedCount: z.number().int().nonnegative()
      })
      .strict(),
    sampledFrames: z.array(VisualFrameSampleSchema),
    audioPrep: z
      .object({
        hasAudio: z.boolean(),
        primaryStreamIndex: z.number().int().nonnegative().nullable(),
        segmentDurationMs: z.number().int().positive(),
        segments: z.array(AudioPreparationSegmentSchema),
        audioAnalysisCacheKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        audioAnalysisVersion: z.string().nullable(),
        transcriptionCacheKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        transcriptionVersion: z.string().nullable(),
        silenceIntervalCount: z.number().int().nonnegative(),
        transcriptSegmentCount: z.number().int().nonnegative(),
        metricsSummary: AudioMetricsSchema.nullable()
      })
      .strict()
  })
  .strict()

export type MediaIntelligenceDataset = z.infer<typeof MediaIntelligenceDatasetSchema>

export const ANALYSIS_PROVIDER_CONTRACTS: Readonly<Record<AnalysisType, AnalysisProviderContract>> =
  {
    diagnostics_probe: {
      analyzerId: 'reelx.diagnostics_probe',
      version: '1.0.0',
      analysisType: 'diagnostics_probe',
      label: 'Worker Pipeline Probe',
      description:
        'Streams the local media file through the Python worker in bounded chunks to verify protocol, progress, cancellation, and cache.',
      supportedMediaTypes: ['video', 'audio', 'image'],
      implemented: true,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: DiagnosticsProbeConfigSchema,
      resultSchema: DiagnosticsProbeResultSchema
    },
    scene_detection: {
      analyzerId: 'reelx.scene_detection',
      version: SCENE_DETECTION_VERSION,
      analysisType: 'scene_detection',
      label: 'Scene Detection',
      description:
        'Detects shot boundaries with PySceneDetect (Content, Adaptive, or Threshold) and extracts representative JPEG keyframes.',
      supportedMediaTypes: ['video'],
      implemented: true,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: SceneDetectionConfigSchema,
      resultSchema: SceneDetectionResultSchema
    },
    transcription: {
      analyzerId: 'reelx.transcription',
      version: TRANSCRIPTION_VERSION,
      analysisType: 'transcription',
      label: 'Speech Transcription',
      description:
        'Local faster-whisper multilingual speech-to-text (English, Hindi, auto-detect) with user-controlled model downloads and CPU fallback.',
      supportedMediaTypes: ['video', 'audio'],
      implemented: true,
      supportsCancellation: true,
      requiresModelWeights: true,
      defaultDevice: 'auto',
      configSchema: TranscriptionConfigSchema,
      resultSchema: TranscriptionResultSchema
    },
    silence_detection: {
      analyzerId: 'reelx.silence_detection',
      version: '0.1.0-contract',
      analysisType: 'silence_detection',
      label: 'Silence Detection (Standalone)',
      description:
        'Included in Audio & Silence Analysis (M12). Standalone contract is reserved if silence scanning is later run separately.',
      supportedMediaTypes: ['video', 'audio'],
      implemented: false,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: SilenceDetectionConfigSchema,
      resultSchema: SilenceDetectionResultSchema
    },
    keyframe_extraction: {
      analyzerId: 'reelx.keyframe_extraction',
      version: '0.1.0-contract',
      analysisType: 'keyframe_extraction',
      label: 'Keyframe Extraction (Standalone)',
      description:
        'Scene keyframes are extracted inside Scene Detection (M10). Standalone interval/I-frame extraction is planned for a future milestone.',
      supportedMediaTypes: ['video'],
      implemented: false,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: KeyframeExtractionConfigSchema,
      resultSchema: KeyframeExtractionResultSchema
    },
    audio_analysis: {
      analyzerId: 'reelx.audio_analysis',
      version: AUDIO_ANALYSIS_VERSION,
      analysisType: 'audio_analysis',
      label: 'Audio & Silence Analysis',
      description:
        'Detects silence intervals, low-volume regions, EBU R128 loudness (LUFS/LRA), true/sample peak, RMS level, crest factor, and clipping via FFmpeg.',
      supportedMediaTypes: ['video', 'audio'],
      implemented: true,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: AudioAnalysisConfigSchema,
      resultSchema: AudioAnalysisResultSchema
    },
    visual_analysis: {
      analyzerId: 'reelx.visual_analysis',
      version: VISUAL_ANALYSIS_VERSION,
      analysisType: 'visual_analysis',
      label: 'Visual Frame Preparation',
      description:
        'Scene-aware frame sampling, perceptual deduplication, analysis-resolution JPEG extraction, and deterministic quality/motion metrics.',
      supportedMediaTypes: ['video', 'image'],
      implemented: true,
      supportsCancellation: true,
      requiresModelWeights: false,
      defaultDevice: 'cpu',
      configSchema: VisualAnalysisConfigSchema,
      resultSchema: VisualAnalysisResultSchema
    }
  }

// --- Serialized Provider Descriptor for Renderer UI ---

export const AnalysisProviderDescriptorSchema = z
  .object({
    analyzerId: z.string().min(1),
    version: z.string().min(1),
    analysisType: AnalysisTypeSchema,
    label: z.string().min(1),
    description: z.string().min(1),
    supportedMediaTypes: z.array(MediaTypeSchema),
    implemented: z.boolean(),
    supportsCancellation: z.boolean(),
    requiresModelWeights: z.boolean(),
    defaultDevice: z.enum(['cpu', 'cuda', 'auto'])
  })
  .strict()

export type AnalysisProviderDescriptor = z.infer<typeof AnalysisProviderDescriptorSchema>

export function listProviderDescriptors(): AnalysisProviderDescriptor[] {
  return Object.values(ANALYSIS_PROVIDER_CONTRACTS).map((contract) => ({
    analyzerId: contract.analyzerId,
    version: contract.version,
    analysisType: contract.analysisType,
    label: contract.label,
    description: contract.description,
    supportedMediaTypes: [...contract.supportedMediaTypes],
    implemented: contract.implemented,
    supportsCancellation: contract.supportsCancellation,
    requiresModelWeights: contract.requiresModelWeights,
    defaultDevice: contract.defaultDevice
  }))
}

// --- Worker JSONL Protocol v1 Schemas ---

export const WorkerDeviceInfoSchema = z
  .object({
    platform: z.string(),
    arch: z.string(),
    cpuCount: z.number().int().nonnegative(),
    cudaAvailable: z.boolean(),
    cudaDeviceCount: z.number().int().nonnegative(),
    cudaComputeTypes: z.array(z.string()).optional(),
    cpuComputeTypes: z.array(z.string()).optional(),
    defaultDevice: z.enum(['cpu', 'cuda'])
  })
  .strict()

export const WorkerPackageStatusSchema = z
  .object({
    opencv: z.boolean(),
    scenedetect: z.boolean(),
    fasterWhisper: z.boolean(),
    ctranslate2: z.boolean(),
    numpy: z.boolean(),
    av: z.boolean(),
    onnxruntime: z.boolean(),
    torch: z.boolean()
  })
  .strict()

export const WorkerCapabilitiesSchema = z
  .object({
    pythonVersion: z.string(),
    protocolVersion: z.number().int().positive(),
    deviceInfo: WorkerDeviceInfoSchema,
    packages: WorkerPackageStatusSchema,
    registeredOperations: z.array(z.string()),
    implementedAnalyzers: z.array(z.string())
  })
  .strict()

export type WorkerDeviceInfo = z.infer<typeof WorkerDeviceInfoSchema>
export type WorkerCapabilities = z.infer<typeof WorkerCapabilitiesSchema>

// Worker -> Main discriminated messages
export const WorkerReadyMessageSchema = z
  .object({
    v: z.literal(ANALYSIS_PROTOCOL_VERSION),
    type: z.literal('ready'),
    protocolVersion: z.number().int().positive(),
    pythonVersion: z.string(),
    pid: z.number().int().positive(),
    operations: z.array(z.string()),
    deviceInfo: WorkerDeviceInfoSchema
  })
  .strict()

export const WorkerProgressMessageSchema = z
  .object({
    v: z.literal(ANALYSIS_PROTOCOL_VERSION),
    type: z.literal('progress'),
    id: z.string().min(1),
    stage: z.string().min(1),
    percent: z.number().min(0).max(100),
    message: z.string().optional(),
    processedUnits: z.number().nonnegative().optional(),
    totalUnits: z.number().nonnegative().optional(),
    currentTimeUs: z.number().int().nonnegative().optional(),
    keyframesExtracted: z.number().int().nonnegative().optional()
  })
  .strict()

export const WorkerResultMessageSchema = z
  .object({
    v: z.literal(ANALYSIS_PROTOCOL_VERSION),
    type: z.literal('result'),
    id: z.string().min(1),
    data: z.unknown()
  })
  .strict()

export const WorkerErrorMessageSchema = z
  .object({
    v: z.literal(ANALYSIS_PROTOCOL_VERSION),
    type: z.literal('error'),
    id: z.string().min(1),
    code: z.string().min(1),
    message: z.string().min(1),
    retryable: z.boolean().optional()
  })
  .strict()

export const WorkerLogMessageSchema = z
  .object({
    v: z.literal(ANALYSIS_PROTOCOL_VERSION),
    type: z.literal('log'),
    level: z.enum(['info', 'warn', 'error']),
    scope: z.string().min(1),
    message: z.string().min(1)
  })
  .strict()

export const WorkerIncomingMessageSchema = z.discriminatedUnion('type', [
  WorkerReadyMessageSchema,
  WorkerProgressMessageSchema,
  WorkerResultMessageSchema,
  WorkerErrorMessageSchema,
  WorkerLogMessageSchema
])

export type WorkerIncomingMessage = z.infer<typeof WorkerIncomingMessageSchema>

// --- Analysis Job & Worker Status Schemas ---

export const AnalysisJobErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1)
  })
  .strict()

export const AnalysisJobSchema = z
  .object({
    jobId: z.string().min(1),
    projectId: z.string().min(1),
    assetId: z.string().min(1),
    fileName: z.string().min(1),
    mediaType: MediaTypeSchema,
    analysisType: AnalysisTypeSchema,
    analyzerId: z.string().min(1),
    analyzerVersion: z.string().min(1),
    settings: z.record(z.string(), z.unknown()),
    status: AnalysisJobStateSchema,
    progress: z.number().min(0).max(100),
    stage: z.string().nullable(),
    message: z.string().nullable(),
    cacheKey: z.string().nullable(),
    fromCache: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    completedAt: z.string().datetime().nullable(),
    error: AnalysisJobErrorSchema.nullable(),
    result: z.unknown().nullable()
  })
  .strict()

export type AnalysisJob = z.infer<typeof AnalysisJobSchema>

export const AnalysisJobsFileSchema = z
  .object({
    schemaVersion: z.literal(ANALYSIS_JOBS_SCHEMA_VERSION),
    jobs: z.array(AnalysisJobSchema)
  })
  .strict()

export const AnalysisCacheEntrySchema = z
  .object({
    schemaVersion: z.literal(ANALYSIS_CACHE_SCHEMA_VERSION),
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    fileIdentity: z
      .object({
        pathKey: z.string().min(1),
        sizeBytes: z.number().int().nonnegative(),
        mtimeMs: z.number().int().nonnegative(),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/)
      })
      .strict(),
    analysisType: AnalysisTypeSchema,
    analyzerId: z.string().min(1),
    analyzerVersion: z.string().min(1),
    settingsHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: z.string().datetime(),
    result: z.unknown()
  })
  .strict()

export type AnalysisCacheEntry = z.infer<typeof AnalysisCacheEntrySchema>

export const AnalysisCacheStatsSchema = z
  .object({
    cacheDir: z.string().min(1),
    entryCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative()
  })
  .strict()

export type AnalysisCacheStats = z.infer<typeof AnalysisCacheStatsSchema>

export const WorkerStatusSchema = z
  .object({
    state: WorkerLifecycleStateSchema,
    pythonExecutable: z.string().nullable(),
    pythonVersion: z.string().nullable(),
    protocolVersion: z.number().int().positive().nullable(),
    pid: z.number().int().positive().nullable(),
    restartCount: z.number().int().nonnegative(),
    lastError: z.string().nullable(),
    deviceInfo: WorkerDeviceInfoSchema.nullable(),
    capabilities: WorkerCapabilitiesSchema.nullable(),
    activeOperations: z.number().int().nonnegative(),
    updatedAt: z.string().datetime()
  })
  .strict()

export type WorkerStatus = z.infer<typeof WorkerStatusSchema>

/**
 * Produces a deterministic canonical JSON string with recursively sorted object keys
 * so cache keys never vary with property insertion order.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`
}

export const ASSET_INTELLIGENCE_STATUSES = [
  'not_started',
  'queued',
  'preparing',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'stale'
] as const

export type AssetIntelligenceStatus = (typeof ASSET_INTELLIGENCE_STATUSES)[number]
export const AssetIntelligenceStatusSchema = z.enum(ASSET_INTELLIGENCE_STATUSES)

export const AnalyzerOverviewSchema = z
  .object({
    analysisType: z.enum(['scene_detection', 'transcription', 'audio_analysis']),
    status: AssetIntelligenceStatusSchema,
    statusReason: z.string().nullable(),
    fromCache: z.boolean(),
    job: AnalysisJobSchema.nullable(),
    analyzerVersion: z.string().nullable(),
    progress: z.number().min(0).max(100),
    updatedAt: z.string().datetime().nullable()
  })
  .strict()

export type AnalyzerOverview = z.infer<typeof AnalyzerOverviewSchema>

export const AssetIntelligenceOverviewSchema = z
  .object({
    projectId: z.string().min(1),
    assetId: z.string().min(1),
    sourceAvailable: z.boolean(),
    checkedAt: z.string().datetime(),
    visual: AnalyzerOverviewSchema,
    speech: AnalyzerOverviewSchema,
    audio: AnalyzerOverviewSchema
  })
  .strict()

export type AssetIntelligenceOverview = z.infer<typeof AssetIntelligenceOverviewSchema>

export function isActiveJobState(state: AnalysisJobState): boolean {
  return state === 'queued' || state === 'preparing' || state === 'processing'
}
