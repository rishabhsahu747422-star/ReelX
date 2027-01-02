import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob } from '../src/shared/analysis'
import {
  SceneUnderstandingResultSchema,
  buildUnderstandingWindows,
  evaluateObservedFacts
} from '../src/shared/sceneUnderstanding'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { GroqProvider } from '../src/main/services/ai/groqProvider'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { SceneUnderstandingService } from '../src/main/services/ai/sceneUnderstandingService'
import { SceneUnderstandingStore } from '../src/main/services/ai/sceneUnderstandingStore'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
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

function queryGpuVram(): string {
  const res = spawnSync(
    'nvidia-smi',
    ['--query-gpu=memory.used,memory.free,memory.total', '--format=csv,noheader'],
    { encoding: 'utf8', shell: false, windowsHide: true }
  )
  return res.status === 0 ? res.stdout.trim() : 'unavailable'
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString('utf8')
}

describe('M19.2 Gym Scene & Action Understanding', () => {
  let tempDir: string
  let testBarsVideoPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m19-2-'))
    testBarsVideoPath = path.join(tempDir, 'non_gym_bars.mp4')

    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=3:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'smptebars=duration=3:size=640x360:rate=30',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      testBarsVideoPath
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

  it('separates deterministic observedFacts from probabilistic model interpretations and enforces uncertainty', () => {
    const blurryDarkFacts = evaluateObservedFacts([
      {
        frameId: 'vf_0001',
        index: 0,
        timestampUs: 500_000,
        sceneId: 'sc_01',
        fileName: 'vf_0001.jpg',
        width: 512,
        height: 288,
        dhash: '0000000000000000',
        meanLuma: 14,
        stdLuma: 4,
        sharpnessVar: 5.2,
        motionScore: 0.42,
        overexposedRatio: 0,
        underexposedRatio: 0.9,
        isBlackFallback: true,
        isUsable: false
      }
    ])

    expect(blurryDarkFacts.blurredByMetric).toBe(true)
    expect(blurryDarkFacts.poorlyExposedByMetric).toBe(true)
    expect(blurryDarkFacts.highMotionByMetric).toBe(true)
    expect(blurryDarkFacts.hasBlackFrame).toBe(true)

    const windows = buildUnderstandingWindows({
      frames: [
        {
          frameId: 'vf_0001', index: 0, timestampUs: 500_000, sceneId: 'sc_01', fileName: 'vf_0001.jpg',
          width: 320, height: 180, dhash: '1111111111111111', meanLuma: 100, stdLuma: 30, sharpnessVar: 120,
          motionScore: null, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
        },
        {
          frameId: 'vf_0002', index: 1, timestampUs: 1_500_000, sceneId: 'sc_01', fileName: 'vf_0002.jpg',
          width: 320, height: 180, dhash: '2222222222222222', meanLuma: 102, stdLuma: 31, sharpnessVar: 125,
          motionScore: 0.12, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
        },
        {
          frameId: 'vf_0003', index: 2, timestampUs: 3_500_000, sceneId: 'sc_02', fileName: 'vf_0003.jpg',
          width: 320, height: 180, dhash: '3333333333333333', meanLuma: 110, stdLuma: 40, sharpnessVar: 140,
          motionScore: 0.25, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
        }
      ],
      sceneBoundaries: [
        { sceneId: 'sc_01', startUs: 0, endUs: 3_000_000 },
        { sceneId: 'sc_02', startUs: 3_000_000, endUs: 6_000_000 }
      ],
      sourceDurationUs: 6_000_000,
      maxWindows: 4,
      framesPerWindow: 2
    })

    expect(windows.length).toBe(2)
    expect(windows[0]?.sceneId).toBe('sc_01')
    expect(windows[0]?.frames.length).toBe(2)
    expect(windows[1]?.startUs).toBe(3_000_000)
    expect(windows[1]?.endUs).toBe(6_000_000)
  })

  it('covers the beginning, middle and end of a 48-minute single physical scene without labeling unsampled gaps', () => {
    const durationUs = 48 * 60 * 1_000_000
    const frames = Array.from({ length: 108 }, (_, i) => ({
      frameId: `vf_${i}`, index: i, timestampUs: 10_000_000 + Math.round((durationUs - 20_000_000) * i / 107),
      sceneId: 'sc_long', fileName: `vf_${i}.jpg`, width: 320, height: 180,
      dhash: '1111111111111111', meanLuma: 100, stdLuma: 30, sharpnessVar: 120,
      motionScore: null, overexposedRatio: 0, underexposedRatio: 0, isBlackFallback: false, isUsable: true
    }))
    const windows = buildUnderstandingWindows({
      frames, sceneBoundaries: [{sceneId: 'sc_long', startUs: 0, endUs: durationUs}],
      sourceDurationUs: durationUs, maxWindows: 36, framesPerWindow: 2
    })
    expect(windows).toHaveLength(36)
    expect(windows[0]!.startUs).toBeLessThan(30_000_000)
    expect(windows[18]!.startUs).toBeGreaterThan(durationUs * 0.4)
    expect(windows[35]!.endUs).toBeGreaterThan(durationUs - 30_000_000)
    expect(windows.every((window) => window.endUs - window.startUs <= 18_000_000)).toBe(true)
    expect(windows.every((window) => window.sceneId === 'sc_long' && window.frames.length <= 2)).toBe(true)
  })

  it('rejects non-vision models, Groq image payloads, and malformed vision JSON without fabricating results', async () => {
    let sentBody: Record<string, unknown> | null = null
    const mockFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const u = String(url)
      if (u.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'qwen3:4b', size: 2_500_000_000, capabilities: ['completion', 'thinking'] },
              { name: 'qwen3-vl:4b-instruct', size: 3_337_000_000, capabilities: ['completion', 'vision'] },
              { name: 'ornith-1.5:9b', size: 6_550_000_000, capabilities: ['completion', 'vision'] }
            ]
          }),
          { status: 200 }
        )
      }
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          model: 'qwen3-vl:4b-instruct',
          message: { content: 'NOT VALID JSON' },
          done_reason: 'stop'
        }),
        { status: 200 }
      )
    }

    const settingsStore = new AiSettingsStore(path.join(tempDir, 'ai-settings-mock.json'))
    const credentialStore = new AiCredentialStore(path.join(tempDir, 'ai-creds-mock.json'), fakeSafeStorage)
    const groqProvider = new GroqProvider({
      getApiKey: async () => 'gsk_test_key_123456',
      getDefaultModel: async () => 'llama-3.3-70b-versatile'
    })
    const ollamaProvider = new OllamaProvider({
      getEndpoint: async () => 'http://127.0.0.1:11434',
      getDefaultModel: async () => 'qwen3-vl:4b-instruct',
      fetchFn: mockFetch
    })
    const aiService = new AiProviderService({
      settingsStore,
      credentialStore,
      groqProvider,
      ollamaProvider
    })

    // Groq refuses images explicitly
    await expect(
      groqProvider.generateText({
        messages: [{ role: 'user', content: 'describe', images: ['/9j/4AAQSkZJRgABAQAAAQABAAD/'] }]
      })
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })

    // Ollama refuses sending images to non-vision qwen3:4b
    await expect(
      ollamaProvider.generateText({
        model: 'qwen3:4b',
        messages: [{ role: 'user', content: 'describe', images: ['/9j/4AAQSkZJRgABAQAAAQABAAD/'] }]
      })
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })

    // Verify wire payload carries images, num_ctx, keep_alive
    await ollamaProvider.generateText({
      model: 'qwen3-vl:4b-instruct',
      messages: [{ role: 'user', content: 'describe', images: ['/9j/4AAQSkZJRgABAQAAAQABAAD/'] }],
      numCtx: 4096,
      keepAlive: '30s',
      jsonMode: true
    })
    expect(sentBody).not.toBeNull()
    expect(sentBody!['keep_alive']).toBe('30s')
    expect((sentBody!['options'] as Record<string, unknown>)['num_ctx']).toBe(4096)
    const msgs = sentBody!['messages'] as Array<{ images?: string[] }>
    expect(msgs[0]?.images).toEqual(['/9j/4AAQSkZJRgABAQAAAQABAAD/'])

    // Vision capability inspection reports oversized warning honestly
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-mock'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-mock.json'),
      maxConcurrency: 1
    })
    const service = new SceneUnderstandingService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      analysisCache: cache,
      store: new SceneUnderstandingStore(path.join(tempDir, 'su-mock.json'))
    })

    const caps = await service.listVisionModels('ollama')
    expect(caps.find((c) => c.id === 'qwen3:4b')?.supportsVision).toBe(false)
    expect(caps.find((c) => c.id === 'qwen3-vl:4b-instruct')?.recommendedFor4GbVram).toBe(true)
    expect(caps.find((c) => c.id === 'ornith-1.5:9b')?.recommendedFor4GbVram).toBe(false)
    expect(caps.find((c) => c.id === 'ornith-1.5:9b')?.warning).toContain('exceeds 4 GB VRAM')

    // Run M19.1 preparation first, then assert malformed VLM JSON throws INVALID_RESPONSE (no fake output!)
    const visSub = await queue.submitJob({
      projectId: 'p_mock',
      assetId: 'a_mock',
      filePath: testBarsVideoPath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'interval', sampleIntervalMs: 2500, maxFrames: 2, analysisMaxWidth: 320 }
    })
    const visJob = await waitForJob(queue, visSub.job.jobId)
    expect(visJob.status).toBe('completed')

    await expect(
      service.runUnderstanding({
        projectId: 'p_mock',
        assetId: 'a_mock',
        filePath: testBarsVideoPath,
        maxWindows: 1,
        framesPerWindow: 1
      })
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })

    expect(
      (await service.getLatest({ projectId: 'p_mock', assetId: 'a_mock' })).result
    ).toBeNull()
  }, 60_000)

  it('runs LIVE Ollama qwen3-vl:4b-instruct end-to-end on real extracted frames and reports non-gym honestly', async () => {
    const alive = await fetch('http://127.0.0.1:11434/api/tags').then((r) => r.ok).catch(() => false)
    if (!alive) {
      console.warn('[SKIP] Ollama is not reachable locally.')
      return
    }

    const vramBefore = queryGpuVram()
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-live'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-live.json'),
      maxConcurrency: 1
    })

    const scSub = await queue.submitJob({
      projectId: 'p_live',
      assetId: 'a_bars',
      filePath: testBarsVideoPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 25, extractKeyframes: true }
    })
    expect((await waitForJob(queue, scSub.job.jobId)).status).toBe('completed')

    const visSub = await queue.submitJob({
      projectId: 'p_live',
      assetId: 'a_bars',
      filePath: testBarsVideoPath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'scene_aware', maxFrames: 4, analysisMaxWidth: 384 }
    })
    expect((await waitForJob(queue, visSub.job.jobId)).status).toBe('completed')

    const settingsStore = new AiSettingsStore(path.join(tempDir, 'ai-settings-live.json'))
    const credentialStore = new AiCredentialStore(path.join(tempDir, 'ai-creds-live.json'), fakeSafeStorage)
    const aiService = new AiProviderService({
      settingsStore,
      credentialStore,
      groqProvider: new GroqProvider({
        getApiKey: async () => null,
        getDefaultModel: async () => ''
      }),
      ollamaProvider: new OllamaProvider({
        getEndpoint: async () => 'http://127.0.0.1:11434',
        getDefaultModel: async () => 'qwen3-vl:4b-instruct',
        getDefaultTimeoutMs: async () => 120_000
      })
    })
    const store = new SceneUnderstandingStore(path.join(tempDir, 'su-live.json'))
    const service = new SceneUnderstandingService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      analysisCache: cache,
      store
    })

    const result = await service.runUnderstanding({
      projectId: 'p_live',
      assetId: 'a_bars',
      filePath: testBarsVideoPath,
      maxWindows: 2,
      framesPerWindow: 1
    })

    const vramAfter = queryGpuVram()
    expect(() => SceneUnderstandingResultSchema.parse(result)).not.toThrow()
    expect(result.model).toBe('qwen3-vl:4b-instruct')
    expect(result.observations.length).toBeGreaterThanOrEqual(1)
    expect(result.gymContentDetected).toBe(false)
    expect(result.observations[0]?.sourceFrameRefs.length).toBeGreaterThanOrEqual(1)
    expect(result.observations[0]?.observedFacts.frameCount).toBeGreaterThanOrEqual(1)
    expect(result.observations[0]?.modelInterpretation.isGymContent).toBe(false)

    // Verify persistence & staleness detection
    const loaded = await service.getLatest({
      projectId: 'p_live',
      assetId: 'a_bars',
      filePath: testBarsVideoPath
    })
    expect(loaded.stale).toBe(false)
    expect(loaded.result?.understandingId).toBe(result.understandingId)

    console.info(
      `[M19.2 LIVE VLM] model=${result.model} windows=${result.windowCount} frames=${result.frameCountAnalyzed} gymDetected=${result.gymContentDetected} elapsedMs=${result.elapsedMs} vramBefore=[${vramBefore}] vramAfter=[${vramAfter}] obs0="${result.observations[0]?.description}"`
    )
  }, 180_000)
})
