import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob, MediaIntelligenceDataset } from '../src/shared/analysis'
import {
  ProjectFootageUnderstandingSchema,
  aggregateAssetFootageUnderstanding,
  buildProjectFootageUnderstanding,
  findMomentsByContext,
  findRepetitiveScenes,
  findSpeechSections,
  findUsefulAudioSections,
  getStrongestCandidateMoments,
  mergeOverlappingObservations,
  rankShotsByFramingQuality
} from '../src/shared/footageUnderstanding'
import { buildNewProjectDocument, type Project } from '../src/shared/project'
import type { SceneUnderstandingObservation, SceneUnderstandingResult } from '../src/shared/sceneUnderstanding'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { GroqProvider } from '../src/main/services/ai/groqProvider'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { SceneUnderstandingService } from '../src/main/services/ai/sceneUnderstandingService'
import { SceneUnderstandingStore } from '../src/main/services/ai/sceneUnderstandingStore'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import { FootageUnderstandingService } from '../src/main/services/footageUnderstandingService'
import { FootageUnderstandingStore } from '../src/main/services/footageUnderstandingStore'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { WorkerService } from '../src/main/services/workerService'

function runProc(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${cmd} exited ${code}: ${stderr}`))
    })
  })
}

async function waitForJob(
  queue: AnalysisJobQueue,
  jobId: string,
  timeoutMs = 90_000
): Promise<AnalysisJob> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = queue.getJob(jobId)
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) {
      return job
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for job ${jobId}`)
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString('utf8')
}

function makeObs(overrides: Partial<SceneUnderstandingObservation>): SceneUnderstandingObservation {
  return {
    observationId: 'obs_001',
    assetId: 'a1',
    sceneId: 'sc_01',
    startUs: 0,
    endUs: 3_000_000,
    observationType: 'action',
    shotType: 'medium',
    contextCategories: ['workout_activity'],
    description: 'Athlete performing barbell squats in gym.',
    actionMoment: 'Barbell squat rep',
    labels: ['squat', 'barbell'],
    confidence: 0.9,
    uncertain: false,
    uncertaintyReason: null,
    sourceFrameRefs: [
      {
        frameId: 'vf_0001',
        fileName: 'vf_0001.jpg',
        timestampUs: 1_500_000,
        frameDirKey: 'a'.repeat(64)
      }
    ],
    observedFacts: {
      frameCount: 1,
      meanLumaAvg: 120,
      stdLumaAvg: 45,
      sharpnessVarMin: 180,
      sharpnessVarAvg: 180,
      motionScoreMax: 0.12,
      overexposedRatioMax: 0,
      underexposedRatioMax: 0,
      hasBlackFrame: false,
      allUsable: true,
      blurredByMetric: false,
      poorlyExposedByMetric: false,
      highMotionByMetric: false
    },
    modelInterpretation: {
      provider: 'ollama',
      model: 'qwen3-vl:4b-instruct',
      promptVersion: '1.0.0',
      isGymContent: true,
      blur: false,
      poorExposure: false,
      cameraShake: false,
      occlusion: false,
      framingQuality: 'good',
      duplicateOrRedundant: false,
      qualityNotes: null
    },
    ...overrides
  }
}

describe('M19.3 Unified Gym Footage Understanding', () => {
  let tempDir: string
  let clipAPath: string
  let clipBClonePath: string
  let clipCPath: string
  let missingPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m19-3-'))
    clipAPath = path.join(tempDir, 'clip_a.mp4')
    clipBClonePath = path.join(tempDir, 'clip_b_clone.mp4')
    clipCPath = path.join(tempDir, 'clip_c_bars.mp4')
    missingPath = path.join(tempDir, 'missing_clip.mp4')

    // Clip A (4s): testsrc2 + audible 440Hz tone
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=4:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      clipAPath
    ])

    // Clip B (4s): exact visual copy of Clip A with silent audio -> tests cross-clip repetition grouping!
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=4:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      clipBClonePath
    ])

    // Clip C (4s): distinct SMPTE color bars + audio tone
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'smptebars=duration=4:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      clipCPath
    ])
  }, 60_000)

  afterEach(async () => {
    for (const w of workers) {
      await w.shutdown().catch(() => w.dispose())
    }
    workers = []
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('merges overlapping observations conservatively, flags conflicts uncertain, and answers all 8 queries deterministically', () => {
    const obsA = makeObs({
      observationId: 'obs_001',
      startUs: 0,
      endUs: 3_000_000,
      sceneId: 'sc_01',
      confidence: 0.9,
      contextCategories: ['workout_activity'],
      description: 'Athlete squats with barbell.'
    })
    const obsBConflict = makeObs({
      observationId: 'obs_002',
      startUs: 500_000,
      endUs: 2_800_000,
      sceneId: 'sc_01',
      confidence: 0.7,
      contextCategories: ['non_gym'],
      description: 'Unclear indoor room.',
      modelInterpretation: {
        ...obsA.modelInterpretation,
        isGymContent: false
      }
    })
    const obsPosing = makeObs({
      observationId: 'obs_003',
      startUs: 4_000_000,
      endUs: 7_000_000,
      sceneId: 'sc_02',
      shotType: 'closeup',
      contextCategories: ['physique_posing'],
      description: 'Front double biceps physique pose in mirror.',
      confidence: 0.94,
      sourceFrameRefs: [
        { frameId: 'vf_0002', fileName: 'vf_0002.jpg', timestampUs: 5_000_000, frameDirKey: 'b'.repeat(64) }
      ]
    })

    const clusters = mergeOverlappingObservations([obsA, obsBConflict, obsPosing])
    expect(clusters.length).toBe(2)
    expect(clusters[0]?.observations.length).toBe(2)
    expect(mergeOverlappingObservations([obsA, { ...obsA, observationId: 'obs_late',
      startUs: 90_000_000, endUs: 100_000_000 }])).toHaveLength(2)

    const fakeDs: MediaIntelligenceDataset = {
      schemaVersion: 1,
      projectId: 'p_query',
      assetId: 'a1',
      generatedAt: new Date().toISOString(),
      datasetFingerprint: 'c'.repeat(64),
      sourceAvailable: true,
      metadata: null,
      status: {
        scenes: 'completed',
        visual: 'completed',
        speech: 'completed',
        audio: 'completed',
        overallReady: true
      },
      sceneBoundaries: [
        { sceneId: 'sc_01', startUs: 0, endUs: 3_000_000 },
        { sceneId: 'sc_02', startUs: 4_000_000, endUs: 7_000_000 }
      ],
      sceneDetectionRef: { cacheKey: 'd'.repeat(64), analyzerVersion: '1.0.0', sceneCount: 2 },
      visualAnalysisRef: {
        cacheKey: 'e'.repeat(64),
        analyzerVersion: '1.0.0',
        frameDirKey: 'a'.repeat(64),
        candidateCount: 2,
        dedupedCount: 0,
        extractedCount: 2
      },
      sampledFrames: [
        {
          frameId: 'vf_0001', index: 0, timestampUs: 1_500_000, sceneId: 'sc_01', fileName: 'vf_0001.jpg',
          width: 320, height: 180, dhash: '1111111111111111', meanLuma: 120, stdLuma: 40, sharpnessVar: 180,
          motionScore: null, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
        },
        {
          frameId: 'vf_0002', index: 1, timestampUs: 5_000_000, sceneId: 'sc_02', fileName: 'vf_0002.jpg',
          width: 320, height: 180, dhash: 'ffffffffffffffff', meanLuma: 125, stdLuma: 45, sharpnessVar: 220,
          motionScore: 0.2, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
        }
      ],
      audioPrep: {
        hasAudio: true,
        primaryStreamIndex: 0,
        segmentDurationMs: 15_000,
        segments: [],
        audioAnalysisCacheKey: 'f'.repeat(64),
        audioAnalysisVersion: '1.0.0',
        transcriptionCacheKey: '0'.repeat(64),
        transcriptionVersion: '1.0.0',
        silenceIntervalCount: 0,
        transcriptSegmentCount: 1,
        metricsSummary: null
      }
    }

    const fakeSu: SceneUnderstandingResult = {
      schemaVersion: 1,
      understandingId: 'und_test',
      projectId: 'p_query',
      assetId: 'a1',
      datasetFingerprint: 'c'.repeat(64),
      visualCacheKey: 'e'.repeat(64),
      frameDirKey: 'a'.repeat(64),
      provider: 'ollama',
      model: 'qwen3-vl:4b-instruct',
      promptVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      sourceDurationUs: 8_000_000,
      frameCountAnalyzed: 2,
      skippedDuplicateFrames: 0,
      windowCount: 3,
      gymContentDetected: true,
      gymConfidence: 0.92,
      uncertainCount: 0,
      warnings: [],
      elapsedMs: 1000,
      observations: [obsA, obsBConflict, obsPosing]
    }

    const assetU = aggregateAssetFootageUnderstanding({
      projectId: 'p_query',
      assetId: 'a1',
      assetFileName: 'gym_demo.mp4',
      assetFingerprint: '1'.repeat(64),
      dataset: fakeDs,
      sceneUnderstanding: fakeSu,
      sceneUnderstandingStatus: 'completed',
      transcription: {
        analyzerId: 'reelx.transcription',
        analyzerVersion: '1.0.0',
        engineVersion: '1.0.0',
        modelSize: 'base',
        modelRepoId: 'repo',
        requestedLanguage: 'en',
        detectedLanguage: 'en',
        languageProbability: 0.99,
        audioStreamIndex: 0,
        requestedDevice: 'cpu',
        actualDevice: 'cpu',
        actualComputeType: 'int8',
        fallbackReason: null,
        sourceDurationUs: 8_000_000,
        chunkCount: 1,
        wordTimestamps: false,
        vadFilter: true,
        elapsedMs: 100,
        segments: [
          { segmentId: 'seg_1', index: 0, startUs: 4_200_000, endUs: 6_500_000, text: 'Check this physique update.', language: 'en' }
        ],
        warning: null
      },
      audioAnalysis: {
        analyzerId: 'reelx.audio_analysis',
        analyzerVersion: '1.0.0',
        ffmpegVersion: '9.0',
        audioStreamIndex: 0,
        durationUs: 8_000_000,
        sampleRate: 48000,
        channels: 2,
        codecName: 'aac',
        noiseThresholdDb: -35,
        minSilenceDurationMs: 500,
        lowVolumeThresholdDb: -25,
        minLowVolumeDurationMs: 2000,
        metrics: {
          integratedLufs: -16,
          loudnessRangeLu: 6,
          truePeakDb: -2,
          samplePeakDb: -2.1,
          rmsLevelDb: -18,
          crestFactorDb: 15.9,
          flatFactor: 0,
          sampleCount: 384000,
          clippingDetected: false,
          clippedSampleCount: 0
        },
        silenceIntervals: [],
        lowVolumeIntervals: [],
        totalSilenceDurationUs: 0,
        elapsedMs: 50,
        notes: []
      }
    })

    // Conflicting isGymContent MUST set uncertain: true and isGymContent: null
    expect(assetU.segments[0]?.uncertain).toBe(true)
    expect(assetU.segments[0]?.isGymContent).toBeNull()
    expect(assetU.segments[0]?.mergedDescriptions.length).toBe(2)

    const projU = buildProjectFootageUnderstanding({
      projectId: 'p_query',
      projectFingerprint: '2'.repeat(64),
      assets: [assetU],
      reusedAssetIds: [],
      recomputedAssetIds: ['a1']
    })

    expect(() => ProjectFootageUnderstandingSchema.parse(projU)).not.toThrow()
    expect(findMomentsByContext(projU, 'physique_posing').length).toBe(1)
    expect(findMomentsByContext(projU, 'workout_activity').length).toBe(1)
    expect(findSpeechSections(projU).length).toBe(1)
    expect(findUsefulAudioSections(projU).length).toBe(2)
    expect(findRepetitiveScenes(projU).length).toBe(0)
    expect(rankShotsByFramingQuality(projU)[0]?.shotType).toBe('closeup')
    expect(getStrongestCandidateMoments(projU, 1)[0]?.segmentId).toBe(assetU.segments[1]?.segmentId)
  })

  it('aggregates multiple real clips, detects cross-clip repetition, handles missing media, and performs cached partial re-analysis', async () => {
    const [metaA, metaB, metaC] = await Promise.all([
      analyzeMediaFile(clipAPath),
      analyzeMediaFile(clipBClonePath),
      analyzeMediaFile(clipCPath)
    ])

    let seq = 0
    const baseProj = buildNewProjectDocument({
      name: 'M19.3 Multi-Clip Test',
      settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `id_${++seq}`
    })
    const project: Project = {
      ...baseProj,
      assets: [
        { ...metaA, id: 'asset_a' },
        { ...metaB, id: 'asset_b_clone' },
        { ...metaC, id: 'asset_c' },
        {
          id: 'asset_missing',
          path: missingPath,
          mediaType: 'video',
          durationUs: 5_000_000,
          width: 1280,
          height: 720
        }
      ]
    }
    expect(project.schemaVersion).toBe(1)

    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-multi'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-multi.json'),
      maxConcurrency: 1
    })

    // Analyze real Clip A, Clip B clone, and Clip C with M19.1 visual + audio analysis
    for (const [id, p] of [
      ['asset_a', clipAPath],
      ['asset_b_clone', clipBClonePath],
      ['asset_c', clipCPath]
    ] as const) {
      const vSub = await queue.submitJob({
        projectId: project.id,
        assetId: id,
        filePath: p,
        analysisType: 'visual_analysis',
        settings: { strategy: 'interval', sampleIntervalMs: 3000, maxFrames: 2, analysisMaxWidth: 320 }
      })
      expect((await waitForJob(queue, vSub.job.jobId)).status).toBe('completed')

      const aSub = await queue.submitJob({
        projectId: project.id,
        assetId: id,
        filePath: p,
        analysisType: 'audio_analysis',
        settings: { noiseThresholdDb: -35, minSilenceDurationMs: 400 }
      })
      expect((await waitForJob(queue, aSub.job.jobId)).status).toBe('completed')
    }

    const aiService = new AiProviderService({
      settingsStore: new AiSettingsStore(path.join(tempDir, 'ai-settings.json')),
      credentialStore: new AiCredentialStore(path.join(tempDir, 'ai-creds.json'), fakeSafeStorage),
      groqProvider: new GroqProvider({ getApiKey: async () => null, getDefaultModel: async () => '' }),
      ollamaProvider: new OllamaProvider({ getEndpoint: async () => 'http://127.0.0.1:11434', getDefaultModel: async () => '' })
    })
    const suService = new SceneUnderstandingService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      analysisCache: cache,
      store: new SceneUnderstandingStore(path.join(tempDir, 'su-store.json'))
    })
    const fuService = new FootageUnderstandingService({
      analysisJobQueue: queue,
      sceneUnderstandingService: suService,
      store: new FootageUnderstandingStore(path.join(tempDir, 'fu-store.json'))
    })

    // Run 1: all 4 assets computed fresh
    const run1 = await fuService.buildProjectUnderstanding({ project })
    expect(() => ProjectFootageUnderstandingSchema.parse(run1)).not.toThrow()
    expect(run1.assetCount).toBe(4)
    expect(run1.availableAssetCount).toBe(3)
    expect(run1.missingAssetIds).toEqual(['asset_missing'])
    expect(run1.recomputedAssetIds.length).toBe(4)
    expect(run1.reusedAssetIds.length).toBe(0)
    // Clip A and Clip B share identical testsrc2 frames -> repetitive group detected!
    expect(run1.repetitiveGroups.length).toBeGreaterThanOrEqual(1)
    const groupMembers = run1.repetitiveGroups.flatMap((g) => g.members.map((m) => m.assetId))
    expect(groupMembers).toContain('asset_a')
    expect(groupMembers).toContain('asset_b_clone')
    // No vision model ran -> gymContentDetected MUST stay null (zero hallucination!)
    expect(run1.gymContentDetected).toBeNull()

    // Run 2: zero changes -> all 4 assets MUST reuse cache!
    const run2 = await fuService.buildProjectUnderstanding({ project })
    expect(run2.reusedAssetIds.sort()).toEqual(['asset_a', 'asset_b_clone', 'asset_c', 'asset_missing'])
    expect(run2.recomputedAssetIds).toEqual([])

    // Partial re-analysis: re-run audio_analysis with new threshold on Clip A ONLY
    const aReSub = await queue.submitJob({
      projectId: project.id,
      assetId: 'asset_a',
      filePath: clipAPath,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -20, minSilenceDurationMs: 300 }
    })
    expect((await waitForJob(queue, aReSub.job.jobId)).status).toBe('completed')

    const run3 = await fuService.buildProjectUnderstanding({ project })
    expect(run3.recomputedAssetIds).toEqual(['asset_a'])
    expect(run3.reusedAssetIds.sort()).toEqual(['asset_b_clone', 'asset_c', 'asset_missing'])
    expect(run3.projectSummary).toContain('4 asset(s) (3 available)')
  }, 90_000)
})
