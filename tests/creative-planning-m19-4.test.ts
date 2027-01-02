import { AUDIO_ANALYSIS_VERSION } from '@shared/analysis'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob, AudioAnalysisResult } from '../src/shared/analysis'
import {
  BUILTIN_CONTENT_FORMATS,
  ContentFormatProfileSchema,
  createContentFormatRegistry
} from '../src/shared/contentFormats'
import {
  AiCreativeDirectionsOutputSchema,
  AiCreativePlanOutputSchema,
  CreativeEditPlanSchema,
  containsForbiddenCommandPattern,
  validateCreativeDirections,
  validateCreativeEditPlanSemantics
} from '../src/shared/creativeEditPlan'
import { buildNewProjectDocument, type Project } from '../src/shared/project'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { CreativePlanService } from '../src/main/services/ai/creativePlanService'
import { CreativePlanStore } from '../src/main/services/ai/creativePlanStore'
import { GroqProvider } from '../src/main/services/ai/groqProvider'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { SceneUnderstandingService } from '../src/main/services/ai/sceneUnderstandingService'
import { SceneUnderstandingStore } from '../src/main/services/ai/sceneUnderstandingStore'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import type { AiProvider } from '../src/main/services/ai/types'
import { AiProviderError } from '../src/main/services/ai/types'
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

/** Writes a clean synthetic 120 BPM click track WAV (8s, 44100Hz mono 16-bit PCM). */
async function writeClickTrackWav(filePath: string, bpm = 120, durationSec = 8): Promise<void> {
  const sr = 44100
  const totalSamples = sr * durationSec
  const pcm = Buffer.alloc(totalSamples * 2)
  const beatSamples = Math.round((60 / bpm) * sr)
  const clickLen = Math.round(sr * 0.025)
  for (let start = 0; start < totalSamples; start += beatSamples) {
    for (let i = 0; i < clickLen && start + i < totalSamples; i += 1) {
      const env = 1 - i / clickLen
      const val = Math.round(Math.sin((2 * Math.PI * 1000 * i) / sr) * env * 28000)
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, val)), (start + i) * 2)
    }
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sr, 24)
  header.writeUInt32LE(sr * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  await fs.writeFile(filePath, Buffer.concat([header, pcm]))
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString('utf8')
}

describe('M19.4 Content Format Registry, Audio Rhythm & Creative Planning', () => {
  let tempDir: string
  let click120Path: string
  let silenceWavPath: string
  let ambientWavPath: string
  let clip1Path: string
  let clip2Path: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m19-4-'))
    click120Path = path.join(tempDir, 'click_120bpm.wav')
    silenceWavPath = path.join(tempDir, 'silence.wav')
    ambientWavPath = path.join(tempDir, 'ambient_drone.wav')
    clip1Path = path.join(tempDir, 'clip1_120bpm.mp4')
    clip2Path = path.join(tempDir, 'clip2_bars.mp4')

    await writeClickTrackWav(click120Path, 120, 8)
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=5',
      silenceWavPath
    ])
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=6',
      ambientWavPath
    ])
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=5:size=640x360:rate=30',
      '-i', click120Path,
      '-shortest',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      clip1Path
    ])
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'smptebars=duration=5:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      clip2Path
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

  it('validates all built-in fitness formats and supports adding a non-fitness format without planner edits', () => {
    const registry = createContentFormatRegistry()
    const ids = registry.list().map((f) => f.id)
    expect(ids).toEqual([
      'gym_vlog',
      'physique_flex',
      'motivational_quote',
      'workout_montage',
      'transformation',
      'fitness_educational',
      'speech_story',
      'custom'
    ])
    expect(BUILTIN_CONTENT_FORMATS.every((f) => ContentFormatProfileSchema.safeParse(f).success)).toBe(true)

    // Register a brand-new non-fitness category dynamically
    const added = registry.register({
      id: 'cooking_short',
      category: 'culinary',
      label: 'Cooking Short',
      description: 'Fast overhead recipe montage with clear ingredient callouts.',
      suitableFootage: ['overhead prep shots', 'sizzling close-ups'],
      preferredPacing: {
        minShotUs: 700_000,
        maxShotUs: 3_000_000,
        targetShotUs: 1_500_000,
        rhythmLabel: 'fast'
      },
      hookStrategy: 'Start with the finished plated dish.',
      storytellingStrategy: 'Show prep, cooking action, and final reveal.',
      aspectRatioPreference: '9:16',
      audioStrategy: 'music_first',
      beatSyncPreference: 'moderate',
      typography: { requirement: 'optional', styleHint: 'Ingredient labels' },
      preferredToolIds: ['color.basic', 'audio.gain'],
      guidance: 'Keep hands and ingredients sharp and well-lit.'
    })
    expect(added.id).toBe('cooking_short')
    expect(registry.listByCategory('culinary').length).toBe(1)
    expect(registry.toPromptSummary().some((f) => f.id === 'cooking_short')).toBe(true)
    expect(() => registry.register(added)).toThrow()
  })

  it('analyzes real 120 BPM click track within ±2 BPM and returns honest null BPM for silence and flat ambient drone', async () => {
    const worker = track(new WorkerService())
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache: new AnalysisCache(path.join(tempDir, 'cache-rhythm')),
      jobsFilePath: path.join(tempDir, 'jobs-rhythm.json'),
      maxConcurrency: 1
    })

    const clickSub = await queue.submitJob({
      projectId: 'p_rhythm',
      assetId: 'a_click',
      filePath: click120Path,
      analysisType: 'audio_analysis',
      settings: { analyzeRhythm: true }
    })
    const clickJob = await waitForJob(queue, clickSub.job.jobId)
    expect(clickJob.status).toBe('completed')
    const clickRes = clickJob.result as AudioAnalysisResult
    expect(clickRes.analyzerVersion).toBe(AUDIO_ANALYSIS_VERSION)
    expect(clickRes.rhythm).toBeDefined()
    expect(clickRes.rhythm!.estimatedBpm).not.toBeNull()
    expect(Math.abs(clickRes.rhythm!.estimatedBpm! - 120)).toBeLessThanOrEqual(2)
    expect(clickRes.rhythm!.bpmConfidence).toBeGreaterThanOrEqual(0.45)
    expect(clickRes.rhythm!.beatTimestampsUs.length).toBeGreaterThanOrEqual(8)
    expect(clickRes.rhythm!.dominantContent).toBe('music')

    const silSub = await queue.submitJob({
      projectId: 'p_rhythm',
      assetId: 'a_sil',
      filePath: silenceWavPath,
      analysisType: 'audio_analysis',
      settings: { analyzeRhythm: true }
    })
    const silRes = (await waitForJob(queue, silSub.job.jobId)).result as AudioAnalysisResult
    expect(silRes.rhythm!.estimatedBpm).toBeNull()
    expect(silRes.rhythm!.beatTimestampsUs).toEqual([])
    expect(silRes.rhythm!.dominantContent).toBe('silence')

    const ambSub = await queue.submitJob({
      projectId: 'p_rhythm',
      assetId: 'a_amb',
      filePath: ambientWavPath,
      analysisType: 'audio_analysis',
      settings: { analyzeRhythm: true }
    })
    const ambRes = (await waitForJob(queue, ambSub.job.jobId)).result as AudioAnalysisResult
    expect(ambRes.rhythm!.estimatedBpm).toBeNull()
    expect(ambRes.rhythm!.beatTimestampsUs).toEqual([])
    expect(ambRes.rhythm!.dominantContent).toBe('ambient')

    console.info(
      `[M19.4 RHYTHM] click120: bpm=${clickRes.rhythm!.estimatedBpm} conf=${clickRes.rhythm!.bpmConfidence} beats=${clickRes.rhythm!.beatTimestampsUs.length} class=${clickRes.rhythm!.dominantContent} | silence: class=${silRes.rhythm!.dominantContent} | ambient: class=${ambRes.rhythm!.dominantContent}`
    )
  }, 60_000)

  it('validates tool params, blocks prompt injections & shell commands, supports non-fitness formats, serializes GPU calls, and tracks staleness', async () => {
    expect(containsForbiddenCommandPattern('ffmpeg -i a.mp4 -vf eq=1 b.mp4')).toBe(true)
    expect(containsForbiddenCommandPattern('powershell -c dir')).toBe(true)
    expect(containsForbiddenCommandPattern('C:\\Users\\secret\\file.mp4')).toBe(true)
    expect(containsForbiddenCommandPattern('Hold the sharp hero pose for two seconds.')).toBe(false)

    const [meta1, meta2] = await Promise.all([analyzeMediaFile(clip1Path), analyzeMediaFile(clip2Path)])
    let seq = 0
    const baseProj = buildNewProjectDocument({
      name: 'M19.4 Service Test',
      settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `id_${++seq}`
    })
    const project: Project = {
      ...baseProj,
      assets: [
        { ...meta1, id: 'asset_1' },
        { ...meta2, id: 'asset_2' }
      ]
    }

    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-svc'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-svc.json'),
      maxConcurrency: 1
    })

    for (const [id, p] of [['asset_1', clip1Path], ['asset_2', clip2Path]] as const) {
      expect((await waitForJob(queue, (await queue.submitJob({ projectId: project.id, assetId: id, filePath: p, analysisType: 'visual_analysis', settings: { strategy: 'interval', maxFrames: 2, analysisMaxWidth: 320 } })).job.jobId)).status).toBe('completed')
      expect((await waitForJob(queue, (await queue.submitJob({ projectId: project.id, assetId: id, filePath: p, analysisType: 'audio_analysis', settings: { analyzeRhythm: true } })).job.jobId)).status).toBe('completed')
    }

    // Track concurrency & capture prompt to prove serial GPU execution + fallback
    let inFlight = 0
    let maxInFlight = 0
    const validPlanJson = JSON.stringify({
      selectedFormatId: 'workout_montage',
      planTitle: 'High-Tempo Multi-Clip Cut',
      creativeConcept: 'Energetic beat-synced montage.',
      intendedAudience: 'Fitness viewers',
      emotionalTone: 'Energetic',
      openingHook: 'Open on rhythmic testsrc2 beat.',
      pacingStrategy: 'Fast cuts on beats.',
      audioStrategy: 'music_first',
      rationale: 'Asset 1 has 120 BPM music rhythm.',
      confidence: 0.85,
      shotSelections: [
        {
          shotId: 'sh_1',
          assetId: 'asset_1',
          sceneId: null,
          sourceStartUs: 0,
          sourceEndUs: 2_500_000,
          role: 'hook',
          playbackRate: 1,
          rationale: 'Strong rhythmic start.',
          evidenceRefs: ['asset_1'],
          recommendedEffects: [
            { toolId: 'color.basic', params: { brightness: 0.05, contrast: 1.15, saturation: 1.1, gamma: 1.0 }, rationale: 'Crisp look' }
          ],
          requestedCapabilities: ['whip transition'],
          confidence: 0.9
        },
        {
          shotId: 'sh_2',
          assetId: 'asset_2',
          sceneId: null,
          sourceStartUs: 500_000,
          sourceEndUs: 3_000_000,
          role: 'outro',
          playbackRate: 1,
          rationale: 'Contrast visual bar close.',
          evidenceRefs: ['asset_2'],
          recommendedEffects: [
            { toolId: 'audio.fade', params: { fadeInUs: 200_000, fadeOutUs: 300_000 }, rationale: 'Smooth outro' }
          ],
          requestedCapabilities: [],
          confidence: 0.82
        }
      ],
      textSuggestions: [
        { textId: 'tx_1', startUs: 0, endUs: 2_000_000, kind: 'quote', text: 'Stay consistent.', rationale: 'Hook line' }
      ],
      requestedUnsupportedCapabilities: ['face tracking auto reframe'],
      warnings: []
    })

    const directionsJson = JSON.stringify({
      directions: [
        {
          directionId: 'dir_1',
          formatId: 'workout_montage',
          title: 'Fast Beat Montage',
          concept: 'Rapid cuts aligned to 120 BPM.',
          intendedAudience: 'Short-form viewers',
          emotionalTone: 'High energy',
          openingHook: 'Instant rhythm hit',
          pacingStrategy: 'Fast cuts',
          audioStrategy: 'music_first',
          typographyPlan: null,
          rationale: 'Matches detected 120 BPM.',
          evidenceAssetIds: ['asset_1'],
          estimatedDurationUs: 5_000_000,
          confidence: 0.88
        },
        {
          directionId: 'dir_2',
          formatId: 'motivational_quote',
          title: 'Moody Quote Piece',
          concept: 'Slower holds with text quote.',
          intendedAudience: 'Motivation audience',
          emotionalTone: 'Focused',
          openingHook: 'Calm atmospheric hold',
          pacingStrategy: 'Slow deliberate holds',
          audioStrategy: 'music_first',
          typographyPlan: 'Centered bold quote',
          rationale: 'Contrasting visual tone.',
          evidenceAssetIds: ['asset_1', 'asset_2'],
          estimatedDurationUs: 8_000_000,
          confidence: 0.78
        }
      ],
      warnings: []
    })

    const fakeGroq: AiProvider = {
      id: 'groq',
      checkHealth: async () => ({ provider: 'groq', ok: true, configured: true, endpoint: null, version: null, latencyMs: 1, availableModels: [], selectedModelAvailable: true, error: null, checkedAt: new Date().toISOString() }),
      listModels: async () => [],
      generateText: async () => {
        throw new AiProviderError({ code: 'SERVER_ERROR', provider: 'groq', message: 'simulated 503', recoverable: true })
      }
    }
    const fakeOllama: AiProvider = {
      id: 'ollama',
      checkHealth: async () => ({ provider: 'ollama', ok: true, configured: true, endpoint: null, version: null, latencyMs: 1, availableModels: [], selectedModelAvailable: true, error: null, checkedAt: new Date().toISOString() }),
      listModels: async () => [],
      generateText: async (req) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 40))
        inFlight -= 1
        const isDir = (req.systemPrompt ?? '').includes('PROPOSE 2 OR 3') || (req.systemPrompt ?? '').toUpperCase().includes('MEANINGFULLY DIFFERENT')
        const isAutoFormat = (req.systemPrompt ?? '').includes('Step 1: Format Selection')
        const isAutoCandidate = (req.systemPrompt ?? '').includes('Candidate-Constrained Auto Edit')
        const isCandidateStage2 = (req.systemPrompt ?? '').includes('Candidate-Constrained Stage 2')
        const autoFormatJson = JSON.stringify({
          selectedFormatId: 'workout_montage',
          rationale: 'Asset 1 has 120 BPM music rhythm.'
        })
        const autoCandidateJson = JSON.stringify({
          planTitle: 'High-Tempo Multi-Clip Cut',
          creativeConcept: 'Energetic beat-synced montage.',
          intendedAudience: 'Fitness viewers',
          emotionalTone: 'Energetic',
          openingHook: 'Open on rhythmic testsrc2 beat.',
          pacingStrategy: 'Fast cuts on beats.',
          audioStrategy: 'music_first',
          rationale: 'Asset 1 has 120 BPM music rhythm.',
          confidence: 0.85,
          selections: [
            {
              candidateId: 'C1',
              role: 'hook',
              playbackRate: 1,
              rationale: 'Strong rhythmic start.',
              recommendedEffects: [
                { toolId: 'color.basic', params: { brightness: 0.05, contrast: 1.15, saturation: 1.1, gamma: 1.0 }, rationale: 'Crisp look' }
              ],
              requestedCapabilities: ['whip transition']
            },
            {
              candidateId: 'C2',
              role: 'ending',
              playbackRate: 1,
              rationale: 'Contrast visual bar close.',
              recommendedEffects: [
                { toolId: 'audio.fade', params: { fadeInUs: 200_000, fadeOutUs: 300_000 }, rationale: 'Smooth outro' }
              ],
              requestedCapabilities: []
            }
          ],
          requestedUnsupportedCapabilities: ['face tracking auto reframe'],
          warnings: []
        })
        const stage2Json = JSON.stringify({
          planTitle: 'High-Energy Beat Montage',
          creativeConcept: 'Rapid cuts on beats.',
          intendedAudience: 'Fitness viewers',
          emotionalTone: 'Energetic',
          openingHook: 'Open on rhythmic beat.',
          pacingStrategy: 'Fast cuts on beats.',
          audioStrategy: 'music_first',
          rationale: 'Follows selected direction with validated candidates.',
          confidence: 0.88,
          selections: [
            {
              candidateId: 'C1',
              role: 'hook',
              playbackRate: 1,
              rationale: 'Strong rhythmic opener.',
              recommendedEffects: [
                { toolId: 'color.basic', params: { brightness: 0.05, contrast: 1.15, saturation: 1.1, gamma: 1.0 }, rationale: 'Crisp look' }
              ]
            },
            {
              candidateId: 'C2',
              role: 'ending',
              playbackRate: 1,
              rationale: 'Clean contrast close.',
              recommendedEffects: [
                { toolId: 'audio.fade', params: { fadeInUs: 200_000, fadeOutUs: 300_000 }, rationale: 'Smooth ending' }
              ]
            }
          ],
          warnings: []
        })
        return {
          provider: 'ollama',
          model: 'qwen3:4b',
          text: isDir
            ? directionsJson
            : isAutoFormat
              ? autoFormatJson
              : isAutoCandidate
                ? autoCandidateJson
                : isCandidateStage2
                  ? stage2Json
                  : validPlanJson,
          finishReason: 'stop',
          usage: null,
          elapsedMs: 40,
          fallbackUsed: false,
          fallbackFrom: null,
          fallbackReason: null
        }
      }
    }

    const settingsStore = new AiSettingsStore(path.join(tempDir, 'ai-settings-svc.json'))
    await settingsStore.save({
      primaryProvider: 'groq',
      fallbackProvider: 'ollama',
      groqModel: 'llama-3.3-70b-versatile',
      ollamaEndpoint: 'http://127.0.0.1:11434',
      ollamaModel: 'qwen3:4b',
      requestTimeoutMs: 60_000
    })

    const aiService = new AiProviderService({
      settingsStore,
      credentialStore: new AiCredentialStore(path.join(tempDir, 'ai-creds-svc.json'), fakeSafeStorage),
      groqProvider: fakeGroq,
      ollamaProvider: fakeOllama
    })
    const suService = new SceneUnderstandingService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      analysisCache: cache,
      store: new SceneUnderstandingStore(path.join(tempDir, 'su-svc.json'))
    })
    const fuService = new FootageUnderstandingService({
      analysisJobQueue: queue,
      sceneUnderstandingService: suService,
      store: new FootageUnderstandingStore(path.join(tempDir, 'fu-svc.json'))
    })
    const planStore = new CreativePlanStore(path.join(tempDir, 'creative-plans-svc.json'))
    const creativeSvc = new CreativePlanService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      footageUnderstandingService: fuService,
      store: planStore
    })

    // Fire 2 concurrent requests: MUST serialize (maxInFlight === 1) + fallback groq -> ollama!
    const [autoPlan, dirRes] = await Promise.all([
      creativeSvc.generateAutoPlan({ project }),
      creativeSvc.proposeCreativeDirections({ project, customInstructions: 'Try contrasting moods.' })
    ])
    expect(maxInFlight).toBe(1)
    expect(autoPlan.fallbackUsed).toBe(true)
    expect(autoPlan.fallbackFrom).toBe('groq')
    expect(autoPlan.provider).toBe('ollama')
    expect(() => CreativeEditPlanSchema.parse(autoPlan)).not.toThrow()
    expect(autoPlan.assetIds.sort()).toEqual(['asset_1', 'asset_2'])
    expect(autoPlan.unsupportedCapabilityWarnings.length).toBeGreaterThanOrEqual(2)
    expect(dirRes.directions.length).toBe(2)

    // Execute Creative Stage 2 with chosen direction + instructions
    const execPlan = await creativeSvc.generateExecutionPlanFromDirection({
      project,
      selectedDirection: dirRes.directions[0]!,
      customInstructions: 'Make the hook super punchy.'
    })
    expect(execPlan.mode).toBe('creative')
    expect(execPlan.selectedDirectionId).toBe('dir_1')

    // Verify invalid tool ID, bad param range, unknown assetId & bad directions are rejected
    const badParsed = AiCreativePlanOutputSchema.parse(JSON.parse(validPlanJson))
    badParsed.shotSelections[0]!.assetId = 'nonexistent_asset'
    badParsed.shotSelections[0]!.recommendedEffects = [
      { toolId: 'fake.magic_lut', params: {}, rationale: 'bad' },
      { toolId: 'audio.gain', params: { gainLinear: 99 }, rationale: 'out of range' }
    ]
    const projUnd = await fuService.buildProjectUnderstanding({ project })
    const badCheck = validateCreativeEditPlanSemantics(badParsed, { project, understanding: projUnd })
    expect(badCheck.valid).toBe(false)
    expect(badCheck.errors.some((e) => e.includes('nonexistent_asset'))).toBe(true)
    expect(badCheck.errors.some((e) => e.includes('fake.magic_lut'))).toBe(true)
    expect(badCheck.errors.some((e) => e.includes('invalid params'))).toBe(true)

    const dupDir = AiCreativeDirectionsOutputSchema.parse(JSON.parse(directionsJson))
    dupDir.directions[1] = { ...dupDir.directions[0]!, directionId: 'dir_2' }
    expect(validateCreativeDirections(dupDir, { understanding: projUnd }).valid).toBe(false)

    // Verify persistence & stale detection
    const listed = await creativeSvc.listPlans({ project })
    expect(listed.length).toBe(2)
    expect(listed[0]?.stale).toBe(false)
  }, 60_000)

  it('runs LIVE Ollama qwen3:4b Auto Edit creative planning on real analyzed multi-clip footage', async () => {
    const alive = await fetch('http://127.0.0.1:11434/api/tags').then((r) => r.ok).catch(() => false)
    if (!alive) {
      console.warn('[SKIP] Ollama is not reachable locally.')
      return
    }

    const [meta1, meta2] = await Promise.all([analyzeMediaFile(clip1Path), analyzeMediaFile(clip2Path)])
    let seq = 0
    const baseProj = buildNewProjectDocument({
      name: 'M19.4 Live Ollama Project',
      settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `id_${++seq}`
    })
    const project: Project = {
      ...baseProj,
      assets: [
        { ...meta1, id: 'asset_beat' },
        { ...meta2, id: 'asset_bars' }
      ]
    }

    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-live'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-live.json'),
      maxConcurrency: 1
    })

    for (const [id, p] of [['asset_beat', clip1Path], ['asset_bars', clip2Path]] as const) {
      expect((await waitForJob(queue, (await queue.submitJob({ projectId: project.id, assetId: id, filePath: p, analysisType: 'visual_analysis', settings: { strategy: 'interval', maxFrames: 2, analysisMaxWidth: 320 } })).job.jobId)).status).toBe('completed')
      expect((await waitForJob(queue, (await queue.submitJob({ projectId: project.id, assetId: id, filePath: p, analysisType: 'audio_analysis', settings: { analyzeRhythm: true } })).job.jobId)).status).toBe('completed')
    }

    const settingsStore = new AiSettingsStore(path.join(tempDir, 'ai-settings-live.json'))
    await settingsStore.save({
      primaryProvider: 'ollama',
      fallbackProvider: null,
      groqModel: '',
      ollamaEndpoint: 'http://127.0.0.1:11434',
      ollamaModel: 'qwen3:4b',
      requestTimeoutMs: 180_000
    })
    const aiService = new AiProviderService({
      settingsStore,
      credentialStore: new AiCredentialStore(path.join(tempDir, 'ai-creds-live.json'), fakeSafeStorage),
      groqProvider: new GroqProvider({ getApiKey: async () => null, getDefaultModel: async () => '' }),
      ollamaProvider: new OllamaProvider({
        getEndpoint: async () => 'http://127.0.0.1:11434',
        getDefaultModel: async () => 'qwen3:4b',
        getDefaultTimeoutMs: async () => 120_000
      })
    })
    const suService = new SceneUnderstandingService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      analysisCache: cache,
      store: new SceneUnderstandingStore(path.join(tempDir, 'su-live.json'))
    })
    const fuService = new FootageUnderstandingService({
      analysisJobQueue: queue,
      sceneUnderstandingService: suService,
      store: new FootageUnderstandingStore(path.join(tempDir, 'fu-live.json'))
    })
    const creativeSvc = new CreativePlanService({
      aiProviderService: aiService,
      analysisJobQueue: queue,
      footageUnderstandingService: fuService,
      store: new CreativePlanStore(path.join(tempDir, 'creative-live.json'))
    })

    const plan = await creativeSvc.generateAutoPlan({
      project,
      provider: 'ollama',
      model: 'qwen3:4b'
    })

    expect(() => CreativeEditPlanSchema.parse(plan)).not.toThrow()
    expect(plan.provider).toBe('ollama')
    expect(plan.model).toBe('qwen3:4b')
    expect(plan.shotSelections.length).toBeGreaterThanOrEqual(1)
    expect(plan.mode).toBe('auto')
    expect(project.schemaVersion).toBe(1)

    console.info(
      `[M19.4 LIVE CREATIVE PLAN] model=${plan.model} format=${plan.selectedFormatId} title="${plan.planTitle}" shots=${plan.shotSelections.length} durUs=${plan.estimatedOutputDurationUs} unsupportedWarnings=${plan.unsupportedCapabilityWarnings.length}\n${JSON.stringify(plan.shotSelections.map((s) => ({ assetId: s.assetId, startUs: s.sourceStartUs, endUs: s.sourceEndUs, role: s.role, rate: s.playbackRate, fx: s.recommendedEffects.map((f) => f.toolId) })), null, 2)}`
    )
  }, 240_000)
})
