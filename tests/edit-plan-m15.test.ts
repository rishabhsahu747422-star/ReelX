import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_OLLAMA_ENDPOINT,
  type AiGenerationRequest,
  type AiGenerationResponse
} from '../src/shared/ai'
import type {
  AssetIntelligenceOverview,
  AudioAnalysisResult,
  SceneDetectionResult,
  TranscriptionResult
} from '../src/shared/analysis'
import {
  AiEditPlanSchema,
  AiModelEditPlanOutputSchema,
  EDIT_PLAN_SCHEMA_VERSION,
  GenerateEditPlanRequestSchema,
  validateEditPlanSemantics
} from '../src/shared/editPlan'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { AiProviderError, type AiProvider } from '../src/main/services/ai/types'
import {
  buildEditPlanContext,
  samplePreservingEnds
} from '../src/main/services/ai/editPlanContextBuilder'
import { AiEditPlanStore } from '../src/main/services/ai/editPlanStore'
import { AiEditPlanService } from '../src/main/services/ai/editPlanService'
import type { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'

function makeSampleSceneResult(count = 4, durationUs = 20_000_000): SceneDetectionResult {
  const step = Math.floor(durationUs / count)
  return {
    analyzerId: 'reelx.scene_detection',
    analyzerVersion: '1.0.0',
    keyframeExtractorVersion: '1.0.0',
    algorithm: 'content',
    sourceDurationUs: durationUs,
    fpsNumerator: 60000,
    fpsDenominator: 1001,
    totalFramesProcessed: Math.round((durationUs / 1_000_000) * 59.94),
    keyframeDirKey: null,
    elapsedMs: 1000,
    scenes: Array.from({ length: count }, (_, i) => ({
      sceneId: `sc_${String(i + 1).padStart(4, '0')}`,
      index: i,
      startUs: i * step,
      endUs: i === count - 1 ? durationUs : (i + 1) * step,
      durationUs: i === count - 1 ? durationUs - i * step : step,
      startFrame: i * 100,
      endFrame: (i + 1) * 100,
      keyframeTimestampUs: i * step + 100_000,
      keyframeFileName: null,
      keyframeWidth: null,
      keyframeHeight: null
    }))
  }
}

function makeSampleTranscript(durationUs = 20_000_000): TranscriptionResult {
  return {
    analyzerId: 'reelx.transcription',
    analyzerVersion: '1.0.0',
    engineVersion: '1.2.1',
    modelSize: 'medium',
    modelRepoId: 'Systran/faster-whisper-medium',
    requestedLanguage: 'auto',
    detectedLanguage: 'en',
    languageProbability: 0.96,
    audioStreamIndex: 0,
    requestedDevice: 'auto',
    actualDevice: 'cpu',
    actualComputeType: 'int8',
    fallbackReason: null,
    sourceDurationUs: durationUs,
    chunkCount: 1,
    wordTimestamps: false,
    vadFilter: true,
    elapsedMs: 1200,
    warning: null,
    segments: [
      { segmentId: 'seg_00001', index: 0, startUs: 1_000_000, endUs: 4_000_000, text: 'Open the register now', language: 'en' },
      { segmentId: 'seg_00002', index: 1, startUs: 11_000_000, endUs: 14_000_000, text: 'Move quickly toward the exit', language: 'en' }
    ]
  }
}

function makeSampleAudio(durationUs = 20_000_000): AudioAnalysisResult {
  return {
    analyzerId: 'reelx.audio_analysis',
    analyzerVersion: '1.0.0',
    ffmpegVersion: '9.0.2',
    audioStreamIndex: 0,
    durationUs,
    sampleRate: 48000,
    channels: 2,
    codecName: 'opus',
    noiseThresholdDb: -35,
    minSilenceDurationMs: 500,
    lowVolumeThresholdDb: -25,
    minLowVolumeDurationMs: 2000,
    metrics: {
      integratedLufs: -18.2,
      loudnessRangeLu: 6.4,
      truePeakDb: -1.5,
      samplePeakDb: -1.8,
      rmsLevelDb: -21.0,
      crestFactorDb: 19.2,
      flatFactor: 0,
      sampleCount: 960_000,
      clippingDetected: false,
      clippedSampleCount: 0
    },
    silenceIntervals: [
      {
        intervalId: 'sil_0001',
        index: 0,
        startUs: 5_000_000,
        endUs: 9_000_000,
        durationUs: 4_000_000,
        thresholdDb: -35,
        audioStreamIndex: 0
      }
    ],
    lowVolumeIntervals: [],
    totalSilenceDurationUs: 4_000_000,
    elapsedMs: 300,
    notes: []
  }
}

function makeMockOverview(overrides: {
  assetId?: string
  visualStatus?: 'completed' | 'not_started' | 'stale'
  speechStatus?: 'completed' | 'not_started' | 'stale'
  audioStatus?: 'completed' | 'not_started' | 'stale'
  sceneResult?: SceneDetectionResult | null
  txResult?: TranscriptionResult | null
  audioResult?: AudioAnalysisResult | null
  cacheKeySuffix?: string
}): AssetIntelligenceOverview {
  const now = new Date().toISOString()
  const key = (overrides.cacheKeySuffix ?? 'a').repeat(64).slice(0, 64)
  const makeJob = (analysisType: 'scene_detection' | 'transcription' | 'audio_analysis', result: unknown) => ({
    jobId: `j_${analysisType}`,
    projectId: 'p_m15',
    assetId: overrides.assetId ?? 'asset_1',
    fileName: 'clip.mp4',
    mediaType: 'video' as const,
    analysisType,
    analyzerId: `reelx.${analysisType}`,
    analyzerVersion: '1.0.0',
    settings: {},
    status: 'completed' as const,
    progress: 100,
    stage: 'completed',
    message: 'ok',
    cacheKey: key,
    fromCache: true,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: now,
    error: null,
    result
  })
  const vStat = overrides.visualStatus ?? 'completed'
  const sStat = overrides.speechStatus ?? 'completed'
  const aStat = overrides.audioStatus ?? 'completed'
  return {
    projectId: 'p_m15',
    assetId: overrides.assetId ?? 'asset_1',
    sourceAvailable: true,
    checkedAt: now,
    visual: {
      analysisType: 'scene_detection',
      status: vStat,
      statusReason: null,
      fromCache: vStat === 'completed',
      job: vStat === 'completed' ? makeJob('scene_detection', overrides.sceneResult ?? makeSampleSceneResult()) : null,
      analyzerVersion: '1.0.0',
      progress: vStat === 'completed' ? 100 : 0,
      updatedAt: now
    },
    speech: {
      analysisType: 'transcription',
      status: sStat,
      statusReason: null,
      fromCache: sStat === 'completed',
      job: sStat === 'completed' ? makeJob('transcription', overrides.txResult ?? makeSampleTranscript()) : null,
      analyzerVersion: '1.0.0',
      progress: sStat === 'completed' ? 100 : 0,
      updatedAt: now
    },
    audio: {
      analysisType: 'audio_analysis',
      status: aStat,
      statusReason: null,
      fromCache: aStat === 'completed',
      job: aStat === 'completed' ? makeJob('audio_analysis', overrides.audioResult ?? makeSampleAudio()) : null,
      analyzerVersion: '1.0.0',
      progress: aStat === 'completed' ? 100 : 0,
      updatedAt: now
    }
  }
}

function makeFakeQueue(getOverview: () => AssetIntelligenceOverview): AnalysisJobQueue {
  return {
    getAssetIntelligenceOverview: async () => getOverview()
  } as unknown as AnalysisJobQueue
}

function makeValidModelJson(assetId = 'asset_1'): string {
  return JSON.stringify({
    planTitle: 'Heist Opening Highlight',
    creativeDirection: 'Tight pacing focusing on dialogue beats and action.',
    editorialSummary: 'Opens with the heist demand, trims dead silence, ends on exit.',
    estimatedOutputDurationUs: 12_000_000,
    decisions: [
      {
        decisionId: 'd_01',
        operation: 'OPENING',
        assetId,
        startUs: 0,
        endUs: 5_000_000,
        sceneIds: ['sc_0001'],
        priority: 'high',
        confidence: 0.92,
        explanation: 'Strong opening hook with dialogue.',
        evidence: ['Transcript [1000000..4000000us]: Open the register now'],
        optional: false
      },
      {
        decisionId: 'd_02',
        operation: 'REMOVE',
        assetId,
        startUs: 5_000_000,
        endUs: 9_000_000,
        sceneIds: ['sc_0002'],
        priority: 'medium',
        confidence: 0.85,
        explanation: 'Remove 4-second dead silence.',
        evidence: ['Silence sil_0001: 4s pause'],
        optional: true
      },
      {
        decisionId: 'd_03',
        operation: 'ENDING',
        assetId,
        startUs: 11_000_000,
        endUs: 20_000_000,
        sceneIds: ['sc_0003', 'sc_0004'],
        priority: 'high',
        confidence: 0.88,
        explanation: 'Fast exit beat closes the highlight cleanly.',
        evidence: ['Transcript [11000000..14000000us]: Move quickly toward the exit'],
        optional: false
      }
    ],
    suggestedOrder: ['d_01', 'd_03'],
    warnings: [],
    uncertainDecisions: [{ decisionId: 'd_02', reason: 'Verify silence does not hold visual action.' }]
  })
}

describe('M15 Structured AI Edit Plan', () => {
  let tempDir: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m15-plan-'))
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('enforces strict Edit Plan Zod schemas and rejects unknown/command/path fields', () => {
    const validModel = JSON.parse(makeValidModelJson())
    expect(AiModelEditPlanOutputSchema.safeParse(validModel).success).toBe(true)

    // Unknown/executable command field MUST be rejected
    expect(
      AiModelEditPlanOutputSchema.safeParse({
        ...validModel,
        ffmpegArgs: ['-c', 'copy']
      }).success
    ).toBe(false)

    // Invalid operation rejected
    expect(
      AiModelEditPlanOutputSchema.safeParse({
        ...validModel,
        decisions: [{ ...validModel.decisions[0], operation: 'EXEC_SHELL' }]
      }).success
    ).toBe(false)

    // Unsafe decisionId rejected
    expect(
      AiModelEditPlanOutputSchema.safeParse({
        ...validModel,
        decisions: [{ ...validModel.decisions[0], decisionId: '../rm -rf' }]
      }).success
    ).toBe(false)

    // Float timestamp rejected (must be integer microseconds)
    expect(
      AiModelEditPlanOutputSchema.safeParse({
        ...validModel,
        decisions: [{ ...validModel.decisions[0], startUs: 123.45 }]
      }).success
    ).toBe(false)

    // Invalid confidence rejected
    expect(
      AiModelEditPlanOutputSchema.safeParse({
        ...validModel,
        decisions: [{ ...validModel.decisions[0], confidence: 1.5 }]
      }).success
    ).toBe(false)

    // IPC request null-byte path rejected
    expect(
      GenerateEditPlanRequestSchema.safeParse({
        projectId: 'p1',
        assetId: 'a1',
        filePath: 'C:\\bad\0.mp4',
        objective: 'gameplay_highlight'
      }).success
    ).toBe(false)
  })

  it('builds bounded Media Intelligence context preserving head & tail ends and flagging missing/stale data', async () => {
    // 1. Long-video sampling preserves first & last items
    const many = Array.from({ length: 120 }, (_, i) => i)
    const { sampled, truncated } = samplePreservingEnds(many, 20, 5, 5)
    expect(truncated).toBe(true)
    expect(sampled).toHaveLength(20)
    expect(sampled.slice(0, 5)).toEqual([0, 1, 2, 3, 4])
    expect(sampled.slice(-5)).toEqual([115, 116, 117, 118, 119])

    // 2. Context builder marks long scene list truncated while preserving opening & ending scene IDs
    const longScenes = makeSampleSceneResult(100, 900_000_000)
    const ctxLong = await buildEditPlanContext({
      analysisJobQueue: makeFakeQueue(() =>
        makeMockOverview({ sceneResult: longScenes, speechStatus: 'not_started', audioStatus: 'stale' })
      ),
      projectId: 'p_m15',
      assetId: 'asset_1',
      filePath: 'C:\\video.mp4',
      maxChars: 12_000
    })
    expect(ctxLong.analysisUsed.visual).toBe('truncated')
    expect(ctxLong.analysisUsed.speech).toBe('missing')
    expect(ctxLong.analysisUsed.audio).toBe('stale')
    expect(ctxLong.promptText).toContain('sc_0001')
    expect(ctxLong.promptText).toContain('sc_0100')
    expect(ctxLong.promptText).toContain('MISSING')
    expect(ctxLong.promptText).toContain('STALE')
    expect(ctxLong.readiness.visual).toBe('ready')
    expect(ctxLong.readiness.speech).toBe('missing')
    expect(ctxLong.readiness.audio).toBe('stale')
  })

  it('catches all semantic violations without silently repairing invalid model output', () => {
    const knownScenes = new Set(['sc_0001', 'sc_0002', 'sc_0003', 'sc_0004'])
    const base = JSON.parse(makeValidModelJson())

    expect(
      validateEditPlanSemantics(base, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(true)

    // Wrong assetId
    const wrongAsset = structuredClone(base)
    wrongAsset.decisions[0].assetId = 'other_asset'
    expect(
      validateEditPlanSemantics(wrongAsset, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Unknown sceneId
    const badScene = structuredClone(base)
    badScene.decisions[0].sceneIds = ['sc_9999']
    expect(
      validateEditPlanSemantics(badScene, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Out-of-bounds endUs
    const oob = structuredClone(base)
    oob.decisions[2].endUs = 25_000_000
    expect(
      validateEditPlanSemantics(oob, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Duplicate decisionId
    const dupId = structuredClone(base)
    dupId.decisions[1].decisionId = 'd_01'
    expect(
      validateEditPlanSemantics(dupId, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Unknown suggestedOrder reference
    const badOrder = structuredClone(base)
    badOrder.suggestedOrder.push('d_nonexistent')
    expect(
      validateEditPlanSemantics(badOrder, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Implausible output duration
    const badDur = structuredClone(base)
    badDur.estimatedOutputDurationUs = 50_000_000
    expect(
      validateEditPlanSemantics(badDur, { assetId: 'asset_1', sourceDurationUs: 20_000_000, knownSceneIds: knownScenes }).valid
    ).toBe(false)

    // Contradictory KEEP vs REMOVE on same range
    const clash = structuredClone(base)
    clash.decisions.push({
      decisionId: 'd_clash',
      operation: 'KEEP',
      assetId: 'asset_1',
      startUs: 5_000_000,
      endUs: 9_000_000,
      sceneIds: ['sc_0002'],
      priority: 'high',
      confidence: 0.9,
      explanation: 'Keep it!',
      evidence: [],
      optional: false
    })
    const clashRes = validateEditPlanSemantics(clash, {
      assetId: 'asset_1',
      sourceDurationUs: 20_000_000,
      knownSceneIds: knownScenes
    })
    expect(clashRes.valid).toBe(false)
    expect(clashRes.errors.some((e) => /Contradictory/i.test(e))).toBe(true)
  })

  it('retries malformed/semantic failures within bounded limits, handles exhaustion, non-recoverable errors, and cancellation', async () => {
    const makeEnv = async (outputs: Array<string | Error>, maxRetries = 2) => {
      const subDir = await fs.mkdtemp(path.join(tempDir, 'svc-'))
      const settingsStore = new AiSettingsStore(path.join(subDir, 'settings.json'))
      await settingsStore.save({
        primaryProvider: 'ollama',
        fallbackProvider: null,
        groqModel: '',
        ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
        ollamaModel: 'mock-model',
        requestTimeoutMs: 10_000
      })
      const credStore = new AiCredentialStore(path.join(subDir, 'creds.enc.json'), {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      })
      let callCount = 0
      const stubProvider: AiProvider = {
        id: 'ollama',
        checkHealth: async () => { throw new Error('unused') },
        listModels: async () => [],
        generateText: async (_req: AiGenerationRequest): Promise<AiGenerationResponse> => {
          const item = outputs[Math.min(callCount, outputs.length - 1)]!
          callCount += 1
          if (item instanceof Error) throw item
          return {
            provider: 'ollama',
            model: 'mock-model',
            text: item,
            finishReason: 'stop',
            usage: null,
            elapsedMs: 5,
            fallbackUsed: false,
            fallbackFrom: null,
            fallbackReason: null
          }
        }
      }
      const aiProviderService = new AiProviderService({
        settingsStore,
        credentialStore: credStore,
        groqProvider: stubProvider,
        ollamaProvider: stubProvider
      })
      const planStore = new AiEditPlanStore(path.join(subDir, 'plans.json'))
      let currentFp = 'a'
      const queue = makeFakeQueue(() => makeMockOverview({ cacheKeySuffix: currentFp }))
      const service = new AiEditPlanService({
        aiProviderService,
        analysisJobQueue: queue,
        editPlanStore: planStore,
        maxCorrectionRetries: maxRetries
      })
      return { service, planStore, getCallCount: () => callCount, setFp: (c: string) => { currentFp = c } }
    }

    // 1. Malformed JSON -> semantic bad scene -> markdown-fenced valid JSON succeeds on attempt 3!
    const badSceneJson = makeValidModelJson().replace('"sc_0001"', '"sc_9999"')
    const fencedValid = '```json\n' + makeValidModelJson() + '\n```'
    const envRetry = await makeEnv(['not valid json {{{', badSceneJson, fencedValid], 2)
    const plan = await envRetry.service.generatePlan({
      projectId: 'p_m15',
      assetId: 'asset_1',
      filePath: 'C:\\clip.mp4',
      objective: 'gameplay_highlight',
      customInstructions: 'Keep the opening sharp.'
    })
    expect(envRetry.getCallCount()).toBe(3)
    expect(plan.schemaVersion).toBe(EDIT_PLAN_SCHEMA_VERSION)
    expect(AiEditPlanSchema.safeParse(plan).success).toBe(true)

    // 2. Plan history & stale-plan detection after analysis changes
    const plan2 = await envRetry.service.generatePlan({
      projectId: 'p_m15',
      assetId: 'asset_1',
      filePath: 'C:\\clip.mp4',
      objective: 'fast_paced_highlight',
      customInstructions: ''
    })
    expect(plan2.planId).not.toBe(plan.planId)
    const freshList = await envRetry.service.listPlans({ projectId: 'p_m15', assetId: 'asset_1', filePath: 'C:\\clip.mp4' })
    expect(freshList).toHaveLength(2)
    expect(freshList.every((e) => !e.stale)).toBe(true)

    envRetry.setFp('b')
    const staleList = await envRetry.service.listPlans({ projectId: 'p_m15', assetId: 'asset_1', filePath: 'C:\\clip.mp4' })
    expect(staleList.every((e) => e.stale)).toBe(true)

    // 3. Retry exhaustion rejects clearly (never returns invalid plan)
    const envExhaust = await makeEnv(['still broken json'], 2)
    await expect(
      envExhaust.service.generatePlan({
        projectId: 'p_m15',
        assetId: 'asset_1',
        filePath: 'C:\\clip.mp4',
        objective: 'gameplay_highlight',
        customInstructions: ''
      })
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(envExhaust.getCallCount()).toBe(3)

    // 4. Non-recoverable provider error MUST NOT retry
    const envAuthFail = await makeEnv([
      new AiProviderError({ code: 'INVALID_CREDENTIALS', provider: 'groq', message: 'bad key' })
    ])
    await expect(
      envAuthFail.service.generatePlan({
        projectId: 'p_m15',
        assetId: 'asset_1',
        filePath: 'C:\\clip.mp4',
        objective: 'gameplay_highlight',
        customInstructions: ''
      })
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(envAuthFail.getCallCount()).toBe(1)

    // 5. Cancellation stops cleanly
    const envCancel = await makeEnv([
      new AiProviderError({ code: 'CANCELLED', provider: 'ollama', message: 'cancelled' })
    ])
    await expect(
      envCancel.service.generatePlan({
        projectId: 'p_m15',
        assetId: 'asset_1',
        filePath: 'C:\\clip.mp4',
        objective: 'gameplay_highlight',
        customInstructions: ''
      })
    ).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(envCancel.getCallCount()).toBe(1)
  })

  it('generates and validates a real structured AI Edit Plan via live local Ollama using real GTA 6 analysis data', async () => {
    const liveOllama = new OllamaProvider({
      getEndpoint: async () => DEFAULT_OLLAMA_ENDPOINT,
      getDefaultModel: async () => 'gemma3:4b'
    })
    const health = await liveOllama.checkHealth({ timeoutMs: 3_000 })
    if (!health.ok || !health.availableModels.some((m) => m.id === 'gemma3:4b')) {
      return
    }

    // Use real cached GTA 6 scene/transcript results if present on this dev machine; otherwise sample results.
    const realScenePath =
      'C:\\Users\\risha\\.gemini\\antigravity\\brain\\eb79642d-9ebb-4e19-83cf-77a636e1d151\\scratch\\gta6_scene_result.json'
    const realTxPath =
      'C:\\Users\\risha\\.gemini\\antigravity\\brain\\eb79642d-9ebb-4e19-83cf-77a636e1d151\\scratch\\m11_pkg_qa\\full_gta6_transcript.json'

    const sceneData: SceneDetectionResult = existsSync(realScenePath)
      ? (JSON.parse(await fs.readFile(realScenePath, 'utf8')) as SceneDetectionResult)
      : makeSampleSceneResult(4, 20_000_000)
    const txData: TranscriptionResult = existsSync(realTxPath)
      ? (JSON.parse(await fs.readFile(realTxPath, 'utf8')) as TranscriptionResult)
      : makeSampleTranscript(sceneData.sourceDurationUs)

    const subDir = await fs.mkdtemp(path.join(tempDir, 'live-ollama-plan-'))
    const settingsStore = new AiSettingsStore(path.join(subDir, 'settings.json'))
    await settingsStore.save({
      primaryProvider: 'ollama',
      fallbackProvider: null,
      groqModel: '',
      ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
      ollamaModel: 'gemma3:4b',
      requestTimeoutMs: 180_000
    })
    const credStore = new AiCredentialStore(path.join(subDir, 'creds.enc.json'), {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString('utf8')
    })
    const aiProviderService = new AiProviderService({
      settingsStore,
      credentialStore: credStore,
      groqProvider: liveOllama,
      ollamaProvider: liveOllama
    })
    const planStore = new AiEditPlanStore(path.join(subDir, 'plans.json'))
    const service = new AiEditPlanService({
      aiProviderService,
      analysisJobQueue: makeFakeQueue(() =>
        makeMockOverview({
          assetId: 'asset_gta6',
          sceneResult: sceneData,
          txResult: txData,
          audioStatus: 'not_started'
        })
      ),
      editPlanStore: planStore,
      maxCorrectionRetries: 2
    })

    const plan = await service.generatePlan({
      projectId: 'p_m15',
      assetId: 'asset_gta6',
      filePath: 'C:\\video.mp4',
      objective: 'gameplay_highlight',
      customInstructions: 'Create a tight highlight plan with 3 to 6 concrete decisions grounded strictly in the provided scene IDs and dialogue.'
    })

    expect(AiEditPlanSchema.safeParse(plan).success).toBe(true)
    expect(plan.provider).toBe('ollama')
    expect(plan.model).toBe('gemma3:4b')
    expect(plan.assetId).toBe('asset_gta6')
    expect(plan.decisions.length).toBeGreaterThanOrEqual(1)
    expect(
      validateEditPlanSemantics(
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
          assetId: 'asset_gta6',
          sourceDurationUs: sceneData.sourceDurationUs,
          knownSceneIds: new Set(sceneData.scenes.map((s) => s.sceneId))
        }
      ).valid
    ).toBe(true)

    console.info(
      `[M15 LIVE OLLAMA PLAN] title=${JSON.stringify(plan.planTitle)} decisions=${plan.decisions.length} estOut=${(plan.estimatedOutputDurationUs / 1e6).toFixed(1)}s source=${(plan.sourceDurationUs / 1e6).toFixed(1)}s ops=${plan.decisions.map((d) => d.operation).join(',')}`
    )
  }, 420_000)
})
