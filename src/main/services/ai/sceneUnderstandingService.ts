import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { parseStructuredAiResponse, type AiProviderId } from '@shared/ai'
import {
  AI_WINDOW_UNDERSTANDING_JSON_SCHEMA,
  AiWindowUnderstandingOutputSchema,
  SCENE_UNDERSTANDING_PROMPT_VERSION,
  SCENE_UNDERSTANDING_SCHEMA_VERSION,
  SceneUnderstandingResultSchema,
  UNCERTAINTY_CONFIDENCE_THRESHOLD,
  buildUnderstandingWindows,
  evaluateObservedFacts,
  type GetSceneUnderstandingResponse,
  type GymContextCategory,
  type RunSceneUnderstandingRequest,
  type SceneUnderstandingObservation,
  type SceneUnderstandingResult,
  type VisionModelCapability
} from '@shared/sceneUnderstanding'
import { formatTimelineTimecode } from '@shared/timeline'
import type { AnalysisCache } from '../analysisCache'
import type { AnalysisJobQueue } from '../analysisJobQueue'
import { IpcAppError } from '../fileUtils'
import { logger } from '../logger'
import type { AiProviderService } from './aiProviderService'
import type { SceneUnderstandingStore } from './sceneUnderstandingStore'
import { AiProviderError } from './types'

const MAX_SAFE_VRAM_MODEL_BYTES = 4_500_000_000 // ~4.5 GB GGUF ceiling for RTX 3050 4 GB
const MAX_FRAME_FILE_BYTES = 2 * 1024 * 1024 // 2 MB cap per frame JPEG
const VISION_NUM_CTX = 4096
const PREFERRED_LOCAL_VISION_ORDER = ['qwen3-vl:4b-instruct', 'gemma3:4b'] as const
const GYM_POSITIVE_CATEGORIES = new Set<GymContextCategory>([
  'gym_environment',
  'exercise_equipment',
  'workout_activity',
  'physique_posing',
  'rest_period',
  'walking_preparation',
  'camera_facing_speech'
])

export interface SceneUnderstandingServiceOptions {
  aiProviderService: AiProviderService
  analysisJobQueue: AnalysisJobQueue
  analysisCache: AnalysisCache
  store: SceneUnderstandingStore
}

function buildSystemPrompt(): string {
  return [
    'You are ReelX Visual Analyzer. Inspect the attached chronologically ordered video frame(s) and return ONLY a single strict JSON object describing what is ACTUALLY visible.',
    'Do NOT fabricate actions, people, equipment, or gym context that are not visibly present.',
    'If the video does NOT show gym/fitness footage (for example, test bars, gaming, nature, office, street, blank screen), set isGymContent to false and include "non_gym" in contextCategories.',
    'If you are unsure what is happening, use "unknown" and set confidence below 0.55 with a concise uncertaintyReason.',
    'Use framingQuality: "good", "fair", "poor", or "unknown".',
    'Allowed shotType values: wide, medium, closeup, detail, selfie_vlog, unknown.',
    'Allowed observationType values: shot, action, context, quality, moment.',
    'Allowed contextCategories values: gym_environment, exercise_equipment, workout_activity, physique_posing, rest_period, walking_preparation, camera_facing_speech, non_gym, unknown.',
    'For stylized logos, Roman numerals, or partially visible/animated text, describe visible shapes and colors factually instead of guessing brand names or letters; if text reading is uncertain, mark confidence below 0.55 and explain uncertaintyReason.',
    'Keep description to 1 concise factual sentence and actionMoment to 1 short phrase (or null if static/no action).',
    'Never output markdown fences, commentary, shell commands, or code.'
  ].join('\n')
}

function buildWindowUserPrompt(params: {
  windowIndex: number
  totalWindows: number
  startUs: number
  endUs: number
  frameTimestampsUs: readonly number[]
  observedFactsSummary: string
  previousSummary: string | null
}): string {
  const tsList = params.frameTimestampsUs.map((t) => `${formatTimelineTimecode(t)} (${t}us)`).join(', ')
  const lines = [
    `Window ${params.windowIndex + 1}/${params.totalWindows}`,
    `Source range: ${formatTimelineTimecode(params.startUs)} -> ${formatTimelineTimecode(params.endUs)}`,
    `Attached frame timestamp(s) in chronological order: ${tsList}`,
    `Deterministic measured frame metrics (facts): ${params.observedFactsSummary}`
  ]
  if (params.previousSummary) {
    lines.push(`Previous window description (for continuity/duplicate check only): "${params.previousSummary.slice(0, 180)}"`)
  }
  lines.push('Analyze the attached frame(s) and return ONLY the requested JSON object.')
  return lines.join('\n')
}

function isJpegBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
}

/**
 * Provider-independent M19.2 Gym Scene & Action Understanding service.
 *
 * Architectural guarantees:
 * - Reuses M19.1 `MediaIntelligenceDataset` frames from `AnalysisCache` (zero 4K re-decoding).
 * - Inspects actual installed vision capabilities before selecting a model.
 * - Strictly separates deterministic `observedFacts` from probabilistic `modelInterpretation`.
 * - Never fabricates classifications on missing models, network errors, or invalid JSON.
 */
export class SceneUnderstandingService {
  private readonly aiProviderService: AiProviderService
  private readonly analysisJobQueue: AnalysisJobQueue
  private readonly analysisCache: AnalysisCache
  private readonly store: SceneUnderstandingStore
  private readonly activeRequestIds = new Map<string, string>()
  private readonly runningUnderstandingIds = new Set<string>()
  private readonly cancelledUnderstandingIds = new Set<string>()

  constructor(options: SceneUnderstandingServiceOptions) {
    this.aiProviderService = options.aiProviderService
    this.analysisJobQueue = options.analysisJobQueue
    this.analysisCache = options.analysisCache
    this.store = options.store
  }

  async listVisionModels(provider: AiProviderId = 'ollama'): Promise<VisionModelCapability[]> {
    const models = await this.aiProviderService.listModels({ provider })
    return models.map((m) => {
      const supportsVision = Array.isArray(m.capabilities) && m.capabilities.includes('vision')
      const sizeBytes = typeof m.sizeBytes === 'number' ? m.sizeBytes : null
      const recommendedFor4GbVram =
        supportsVision && (sizeBytes === null || sizeBytes <= MAX_SAFE_VRAM_MODEL_BYTES)
      let warning: string | null = null
      if (!supportsVision) {
        warning = 'Model does not advertise vision capability.'
      } else if (sizeBytes !== null && sizeBytes > MAX_SAFE_VRAM_MODEL_BYTES) {
        warning = `Large model (${(sizeBytes / 1_000_000_000).toFixed(1)} GB) exceeds 4 GB VRAM and may spill into system RAM.`
      }
      return {
        id: m.id,
        provider: m.provider,
        supportsVision,
        sizeBytes,
        parameterSize: m.parameterSize ?? null,
        quantizationLevel: m.quantizationLevel ?? null,
        recommendedFor4GbVram,
        warning
      }
    })
  }

  private async resolveVisionModel(params: {
    provider?: AiProviderId
    requestedModel?: string
  }): Promise<{ provider: AiProviderId; model: string; warning: string | null }> {
    const provider: AiProviderId = params.provider ?? 'ollama'
    if (provider !== 'ollama') {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider,
        message:
          'Frame understanding defaults to local Ollama vision models. Cloud providers do not receive raw video frames directly.',
        recoverable: false
      })
    }

    const candidates = await this.listVisionModels(provider)
    const visionModels = candidates.filter((m) => m.supportsVision)
    if (visionModels.length === 0) {
      throw new AiProviderError({
        code: 'MODEL_NOT_FOUND',
        provider,
        message:
          'No vision-capable Ollama model is installed locally. Pull a compact vision model (e.g. qwen3-vl:4b-instruct or gemma3:4b) and retry.',
        recoverable: false
      })
    }

    const requested = params.requestedModel?.trim()
    if (requested) {
      const exact = candidates.find((m) => m.id.toLowerCase() === requested.toLowerCase())
      if (!exact) {
        throw new AiProviderError({
          code: 'MODEL_NOT_FOUND',
          provider,
          message: `Requested model "${requested}" is not installed locally.`,
          recoverable: false
        })
      }
      if (!exact.supportsVision) {
        throw new AiProviderError({
          code: 'INVALID_REQUEST',
          provider,
          message: `Model "${requested}" does not support vision inputs. Available vision models: ${visionModels.map((m) => m.id).join(', ')}.`,
          recoverable: false
        })
      }
      return { provider, model: exact.id, warning: exact.warning }
    }

    // Prefer compact recommended vision models first.
    for (const preferred of PREFERRED_LOCAL_VISION_ORDER) {
      const match = visionModels.find((m) => m.id.toLowerCase() === preferred)
      if (match) return { provider, model: match.id, warning: match.warning }
    }

    const safeFit = visionModels.find((m) => m.recommendedFor4GbVram) ?? visionModels[0]!
    return { provider, model: safeFit.id, warning: safeFit.warning }
  }

  private async loadValidatedFrameBase64(frameDirKey: string, fileName: string): Promise<string> {
    if (!/^[a-f0-9]{64}$/.test(frameDirKey) || !/^[a-zA-Z0-9_-]+\.jpg$/.test(fileName)) {
      throw new IpcAppError('INVALID_PAYLOAD', 'Invalid cached frame reference.')
    }
    const target = path.join(this.analysisCache.getKeyframeDir(frameDirKey), fileName)
    const stat = await fs.stat(target).catch(() => null)
    if (!stat || !stat.isFile() || stat.size === 0 || stat.size > MAX_FRAME_FILE_BYTES) {
      throw new IpcAppError('FILE_NOT_FOUND', `Cached analysis frame "${fileName}" is missing or invalid.`)
    }
    const buf = await fs.readFile(target)
    if (!isJpegBuffer(buf)) {
      throw new IpcAppError('UNSUPPORTED_MEDIA', `Cached frame "${fileName}" is not a valid JPEG.`)
    }
    return buf.toString('base64')
  }

  cancelUnderstanding(requestId: string): boolean {
    const running = this.runningUnderstandingIds.has(requestId)
    if (running) this.cancelledUnderstandingIds.add(requestId)
    const activeProviderReqId = this.activeRequestIds.get(requestId)
    if (activeProviderReqId) this.aiProviderService.cancelRequest(activeProviderReqId)
    return running || this.aiProviderService.cancelRequest(requestId)
  }

  async getLatest(params: {
    projectId: string
    assetId: string
    filePath?: string
  }): Promise<GetSceneUnderstandingResponse> {
    const stored = await this.store.getLatest(params.projectId, params.assetId)
    if (!stored) {
      return { result: null, stale: false, staleReason: null }
    }
    if (!params.filePath) {
      return { result: stored, stale: false, staleReason: null }
    }
    try {
      const ds = await this.analysisJobQueue.buildMediaIntelligenceDataset({
        projectId: params.projectId,
        assetId: params.assetId,
        filePath: params.filePath
      })
      const isStale =
        ds.status.visual !== 'completed' ||
        ds.visualAnalysisRef.cacheKey !== stored.visualCacheKey ||
        stored.promptVersion !== SCENE_UNDERSTANDING_PROMPT_VERSION
      return {
        result: stored,
        stale: isStale,
        staleReason: isStale
          ? 'Underlying M19.1 visual frames or analyzer version changed since this understanding was generated.'
          : null
      }
    } catch {
      return { result: stored, stale: true, staleReason: 'Could not verify the underlying media frames.' }
    }
  }

  async runUnderstanding(request: RunSceneUnderstandingRequest): Promise<SceneUnderstandingResult> {
    const runId = request.requestId ?? `su_${nanoid(10)}`
    if (this.runningUnderstandingIds.has(runId)) throw new IpcAppError('INVALID_PAYLOAD', 'Visual analysis request is already running.')
    this.runningUnderstandingIds.add(runId)
    try {
      return await this.runUnderstandingInternal(request, runId)
    } finally {
      this.activeRequestIds.delete(runId)
      this.runningUnderstandingIds.delete(runId)
      this.cancelledUnderstandingIds.delete(runId)
    }
  }

  private async runUnderstandingInternal(request: RunSceneUnderstandingRequest, runId: string): Promise<SceneUnderstandingResult> {
    const startedAt = Date.now()
    const checkCancelled = (): void => {
      if (this.cancelledUnderstandingIds.has(runId)) {
        throw new AiProviderError({ code: 'CANCELLED', provider: 'ollama', message: 'Visual understanding cancelled.', recoverable: false })
      }
    }

    // 1. Require completed M19.1 dataset (never re-decode 4K footage or fake frames).
    const dataset = await this.analysisJobQueue.buildMediaIntelligenceDataset({
      projectId: request.projectId,
      assetId: request.assetId,
      filePath: request.filePath
    })
    if (!dataset.sourceAvailable) {
      throw new IpcAppError('FILE_NOT_FOUND', 'Source media file is missing or inaccessible.')
    }
    if (dataset.metadata?.mediaType === 'audio') {
      throw new IpcAppError(
        'UNSUPPORTED_MEDIA',
        'Visual scene understanding supports video and image assets only.'
      )
    }
    if (
      dataset.status.visual !== 'completed' ||
      !dataset.visualAnalysisRef.cacheKey ||
      !dataset.visualAnalysisRef.frameDirKey ||
      dataset.sampledFrames.length === 0
    ) {
      throw new IpcAppError(
        'INVALID_PAYLOAD',
        'Run M19.1 "Prepare Frames" (visual_analysis) first before generating visual scene understanding.'
      )
    }

    // 2. Inspect actual installed vision capabilities before selecting model.
    const selected = await this.resolveVisionModel({
      provider: request.provider,
      requestedModel: request.model
    })

    const frameDirKey = dataset.visualAnalysisRef.frameDirKey
    const visualCacheKey = dataset.visualAnalysisRef.cacheKey
    const windows = buildUnderstandingWindows({
      frames: dataset.sampledFrames,
      sceneBoundaries: dataset.sceneBoundaries,
      sourceDurationUs: dataset.metadata?.durationUs ?? 0,
      maxWindows: request.maxWindows,
      framesPerWindow: request.framesPerWindow
    })
    if (windows.length === 0) {
      throw new IpcAppError(
        'INVALID_PAYLOAD',
        'No extracted analysis frames are available for scene understanding.'
      )
    }

    checkCancelled()
    // Generation retries should not repeatedly reload the VLM on unchanged footage.
    // Reuse only a result for the exact current model, analyzer version, frames and window boundaries.
    const cached = await this.store.getLatest(request.projectId, request.assetId)
    checkCancelled()
    if (cached && cached.visualCacheKey === visualCacheKey && cached.frameDirKey === frameDirKey &&
        cached.promptVersion === SCENE_UNDERSTANDING_PROMPT_VERSION &&
        cached.provider === selected.provider && cached.model === selected.model &&
        cached.observations.length === windows.length &&
        cached.observations.every((obs, i) => {
          const win = windows[i]!
          return obs.sceneId === win.sceneId && obs.startUs === win.startUs && obs.endUs === win.endUs &&
            obs.sourceFrameRefs.length === win.frames.length &&
            obs.sourceFrameRefs.every((ref, j) => ref.frameId === win.frames[j]?.frameId && ref.timestampUs === win.frames[j]?.timestampUs)
        })) {
      logger.info('scene-understanding', 'Reusing matching visual understanding', { assetId: request.assetId, windows: windows.length })
      return cached
    }

    const warnings: string[] = []
    if (selected.warning) warnings.push(selected.warning)
    if ((dataset.metadata?.durationUs ?? 0) > 60_000_000) {
      const observedUs = windows.reduce((sum, window) => sum + window.endUs - window.startUs, 0)
      warnings.push(`Sampled ${windows.length} visual windows spanning ${(observedUs / 1_000_000).toFixed(1)} seconds of ${((dataset.metadata?.durationUs ?? 0) / 1_000_000).toFixed(1)} seconds. Unsampled footage is not semantically verified.`)
    }
    if (dataset.visualAnalysisRef.dedupedCount > 0) {
      warnings.push(
        `Skipped ${dataset.visualAnalysisRef.dedupedCount} redundant duplicate frame(s) detected by M19.1.`
      )
    }

    const observations: SceneUnderstandingObservation[] = []
    let frameCountAnalyzed = 0
    let previousSummary: string | null = null
    const systemPrompt = buildSystemPrompt()

    try {
      for (let i = 0; i < windows.length; i += 1) {
        checkCancelled()
        const win = windows[i]!
        const isLast = i === windows.length - 1
        const facts = evaluateObservedFacts(win.frames)

        const base64Images: string[] = []
        const frameRefs: SceneUnderstandingObservation['sourceFrameRefs'] = []
        for (const f of win.frames) {
          if (!f.fileName) continue
          const b64 = await this.loadValidatedFrameBase64(frameDirKey, f.fileName)
          base64Images.push(b64)
          frameRefs.push({
            frameId: f.frameId,
            fileName: f.fileName,
            timestampUs: f.timestampUs,
            frameDirKey
          })
        }
        if (base64Images.length === 0) continue

        const factsSummary = `meanLuma=${facts.meanLumaAvg}/255, sharpnessVarMin=${facts.sharpnessVarMin}, motionMax=${facts.motionScoreMax ?? 'n/a'}, hasBlackFrame=${facts.hasBlackFrame}, blurredByMetric=${facts.blurredByMetric}, poorlyExposedByMetric=${facts.poorlyExposedByMetric}`
        const userPrompt = buildWindowUserPrompt({
          windowIndex: i,
          totalWindows: windows.length,
          startUs: win.startUs,
          endUs: win.endUs,
          frameTimestampsUs: frameRefs.map((r) => r.timestampUs),
          observedFactsSummary: factsSummary,
          previousSummary: i > 0 && win.startUs - windows[i - 1]!.endUs <= 15_000_000 ? previousSummary : null
        })

        checkCancelled()
        const providerReqId = `${runId}_w${i}`
        this.activeRequestIds.set(runId, providerReqId)

        const aiRes = await this.aiProviderService.generateText({
          requestId: providerReqId,
          provider: selected.provider,
          model: selected.model,
          systemPrompt,
          messages: [
            {
              role: 'user',
              content: userPrompt,
              images: base64Images
            }
          ],
          temperature: 0.1,
          maxTokens: 512,
          numCtx: VISION_NUM_CTX,
          keepAlive: isLast ? 0 : '30s',
          jsonMode: true,
          jsonSchema: { ...AI_WINDOW_UNDERSTANDING_JSON_SCHEMA },
          allowFallback: false
        })

        checkCancelled()
        const parsed = parseStructuredAiResponse(aiRes.text, AiWindowUnderstandingOutputSchema)
        if (!parsed.ok) {
          throw new AiProviderError({
            code: 'INVALID_RESPONSE',
            provider: aiRes.provider,
            message: `Vision model returned invalid structured output for window ${i + 1}: ${parsed.message}`,
            recoverable: false
          })
        }

        const out = parsed.data
        const isUncertain =
          out.confidence < UNCERTAINTY_CONFIDENCE_THRESHOLD ||
          out.shotType === 'unknown' ||
          out.contextCategories.includes('unknown')
        const uncertaintyReason =
          out.uncertaintyReason?.trim() ||
          (isUncertain
            ? out.confidence < UNCERTAINTY_CONFIDENCE_THRESHOLD
              ? `Low model confidence (${out.confidence.toFixed(2)}).`
              : 'Shot or context could not be determined confidently.'
            : null)

        observations.push({
          observationId: `obs_${String(i + 1).padStart(3, '0')}`,
          assetId: request.assetId,
          sceneId: win.sceneId,
          startUs: win.startUs,
          endUs: win.endUs,
          observationType: out.observationType,
          shotType: out.shotType,
          contextCategories: out.contextCategories,
          description: out.description,
          actionMoment: out.actionMoment,
          labels: out.labels,
          confidence: out.confidence,
          uncertain: isUncertain,
          uncertaintyReason,
          sourceFrameRefs: frameRefs,
          observedFacts: facts,
          modelInterpretation: {
            provider: aiRes.provider,
            model: aiRes.model,
            promptVersion: SCENE_UNDERSTANDING_PROMPT_VERSION,
            isGymContent: out.isGymContent,
            blur: out.blur,
            poorExposure: out.poorExposure,
            cameraShake: out.cameraShake,
            occlusion: out.occlusion,
            framingQuality: out.framingQuality,
            duplicateOrRedundant: out.duplicateOrRedundant,
            qualityNotes: out.qualityNotes
          }
        })

        frameCountAnalyzed += base64Images.length
        previousSummary = out.description
      }
    } finally {
      this.activeRequestIds.delete(runId)
    }

    if (observations.length === 0) {
      throw new IpcAppError('INTERNAL_ERROR', 'No visual observations were produced.')
    }

    const gymObs = observations.filter(
      (o) =>
        o.modelInterpretation.isGymContent === true &&
        o.contextCategories.some((c) => GYM_POSITIVE_CATEGORIES.has(c))
    )
    const gymContentDetected = gymObs.length > 0
    const gymConfidence = gymContentDetected
      ? Number(
          (gymObs.reduce((acc, o) => acc + o.confidence, 0) / gymObs.length).toFixed(3)
        )
      : Number(
          (
            observations
              .filter((o) => o.modelInterpretation.isGymContent === false)
              .reduce((acc, o) => acc + o.confidence, 0) /
            Math.max(
              1,
              observations.filter((o) => o.modelInterpretation.isGymContent === false).length
            )
          ).toFixed(3)
        )

    const result: SceneUnderstandingResult = SceneUnderstandingResultSchema.parse({
      schemaVersion: SCENE_UNDERSTANDING_SCHEMA_VERSION,
      understandingId: `und_${nanoid(12)}`,
      projectId: request.projectId,
      assetId: request.assetId,
      datasetFingerprint: dataset.datasetFingerprint,
      visualCacheKey,
      frameDirKey,
      provider: selected.provider,
      model: selected.model,
      promptVersion: SCENE_UNDERSTANDING_PROMPT_VERSION,
      generatedAt: new Date().toISOString(),
      sourceDurationUs: dataset.metadata?.durationUs ?? 0,
      frameCountAnalyzed,
      skippedDuplicateFrames: dataset.visualAnalysisRef.dedupedCount,
      windowCount: observations.length,
      gymContentDetected,
      gymConfidence,
      uncertainCount: observations.filter((o) => o.uncertain).length,
      warnings: warnings.slice(0, 50),
      elapsedMs: Date.now() - startedAt,
      observations
    })

    checkCancelled()
    const saved = await this.store.save(result)
    logger.info('scene-understanding', 'Completed M19.2 visual scene understanding', {
      understandingId: saved.understandingId,
      model: saved.model,
      windows: saved.windowCount,
      frames: saved.frameCountAnalyzed,
      gymDetected: saved.gymContentDetected,
      uncertain: saved.uncertainCount,
      elapsedMs: saved.elapsedMs
    })
    return saved
  }
}
