import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  type AnalysisJob,
  type AudioAnalysisResult,
  type SceneDetectionResult,
  type TranscriptionResult
} from '../src/shared/analysis'
import { addClipToTrack } from '../src/shared/timeline'
import { searchTranscriptSegments } from '../src/shared/transcript'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ProjectService } from '../src/main/services/projectService'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { WhisperModelService } from '../src/main/services/whisperModelService'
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

async function sha256File(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

async function waitForJob(
  queue: AnalysisJobQueue,
  jobId: string,
  timeoutMs = 120_000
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

describe('M13 Full Phase 2 End-to-End Integration & Validation', () => {
  let tempDir: string
  let videoPath: string
  let speechWavPath: string
  let originalMediaSha: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m13-e2e-'))
    speechWavPath = path.join(tempDir, 'speech.wav')
    videoPath = path.join(tempDir, 'phase2_master.mp4')

    // Generate genuine spoken English audio via Windows SAPI.
    const psScript = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$s.Rate = 0',
      `$s.SetOutputToWaveFile('${speechWavPath.replace(/'/g, "''")}')`,
      "$s.Speak('Testing ReelX Phase Two media intelligence integration.')",
      '$s.Dispose()'
    ].join('; ')
    await runProc('powershell.exe', ['-NoProfile', '-Command', psScript])

    // Multi-scene video (0-2.5s testsrc, 2.5-5s smptebars, 5-7.5s rgbtestsrc) + speech + 1.5s silence tail!
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2.5:size=640x360:rate=24000/1001',
      '-f', 'lavfi', '-i', 'smptebars=duration=2.5:size=640x360:rate=24000/1001',
      '-f', 'lavfi', '-i', 'rgbtestsrc=duration=2.5:size=640x360:rate=24000/1001',
      '-i', speechWavPath,
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=3',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a]concat=n=2:v=0:a=1,atrim=0:7.5[a]',
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      videoPath
    ])

    originalMediaSha = await sha256File(videoPath)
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

  it('executes full M9-M12 pipeline with unified overview, analyzer independence, stale detection, restart recovery, and zero source/timeline mutation', async () => {
    const projectService = new ProjectService(
      new RecentProjectsStore(path.join(tempDir, 'recent.json'))
    )
    const created = await projectService.createProject({
      name: 'Phase 2 E2E',
      directory: tempDir,
      settings: { width: 640, height: 360, fpsNumerator: 24000, fpsDenominator: 1001, audioSampleRate: 48000 }
    })
    const asset = await analyzeMediaFile(videoPath)

    // Add a real timeline clip and save project to verify M1-M8 timeline stays untouched.
    const added = addClipToTrack({
      tracks: created.project.tracks,
      asset,
      trackId: created.project.tracks[0]!.id,
      timelineStartUs: 0,
      generateId: () => 'clip_m13_keep'
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return
    const saved = await projectService.saveProject({
      filePath: created.filePath,
      project: { ...created.project, assets: [asset], tracks: added.tracks }
    })
    const savedProjectJsonBefore = await fs.readFile(saved.filePath, 'utf8')

    // Shared M9 infrastructure
    const cacheDir = path.join(tempDir, 'analysis-cache')
    const jobsFile = path.join(tempDir, 'analysis-jobs.json')
    const modelsDir = path.join(tempDir, 'models')
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(cacheDir)
    const models = new WhisperModelService(modelsDir, worker)
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      whisperModelService: models,
      jobsFilePath: jobsFile
    })

    // Measure worker cold startup time
    const startupStart = performance.now()
    await worker.checkHealth()
    const workerStartupMs = performance.now() - startupStart

    // Initial overview: all 3 independent analyzers are not_started
    const ov0 = await queue.getAssetIntelligenceOverview(saved.project.id, asset.id, asset.path)
    expect(ov0.sourceAvailable).toBe(true)
    expect(ov0.visual.status).toBe('not_started')
    expect(ov0.speech.status).toBe('not_started')
    expect(ov0.audio.status).toBe('not_started')

    // Run M10 Scene Detection
    const sceneJob = await queue.submitJob({
      projectId: saved.project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 500, extractKeyframes: true }
    })
    const sceneDone = await waitForJob(queue, sceneJob.job.jobId)
    expect(sceneDone.status).toBe('completed')
    const sceneRes = sceneDone.result as SceneDetectionResult
    expect(sceneRes.scenes).toHaveLength(3)

    // Run M11 Transcription (explicit tiny download + CPU int8)
    await models.downloadModel('tiny', () => undefined)
    const txJob = await queue.submitJob({
      projectId: saved.project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'transcription',
      settings: { modelSize: 'tiny', language: 'auto', audioStreamIndex: 0, device: 'cpu', computeType: 'int8', vadFilter: true }
    })
    const txDone = await waitForJob(queue, txJob.job.jobId, 120_000)
    expect(txDone.status).toBe('completed')
    const txRes = txDone.result as TranscriptionResult
    expect(txRes.detectedLanguage).toBe('en')
    expect(searchTranscriptSegments(txRes.segments, 'integration').totalHits).toBeGreaterThan(0)

    // Run M12 Audio & Silence Analysis
    const audJob = await queue.submitJob({
      projectId: saved.project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'audio_analysis',
      settings: { audioStreamIndex: 0, noiseThresholdDb: -35, minSilenceDurationMs: 500, detectLowVolume: true }
    })
    const audDone = await waitForJob(queue, audJob.job.jobId)
    expect(audDone.status).toBe('completed')
    const audRes = audDone.result as AudioAnalysisResult
    expect(audRes.silenceIntervals.length).toBeGreaterThanOrEqual(1)

    await queue.flushPersistence()
    await worker.shutdown()

    // Restart simulation: brand-new AnalysisJobQueue + stopped WorkerService!
    const restartedWorker = track(new WorkerService())
    const restartedQueue = new AnalysisJobQueue({
      workerService: restartedWorker,
      cache,
      whisperModelService: new WhisperModelService(modelsDir, restartedWorker),
      jobsFilePath: jobsFile
    })
    await restartedQueue.initialize()

    // Unified overview after restart: all 3 completed & cached!
    const ov1 = await restartedQueue.getAssetIntelligenceOverview(saved.project.id, asset.id, asset.path)
    expect(ov1.visual.status).toBe('completed')
    expect(ov1.speech.status).toBe('completed')
    expect(ov1.audio.status).toBe('completed')
    expect(ov1.visual.fromCache).toBe(true)
    expect(ov1.speech.fromCache).toBe(true)
    expect(ov1.audio.fromCache).toBe(true)

    // Measure cache hit latency (zero Python spawn!)
    const cacheHitStart = performance.now()
    const cachedScene = await restartedQueue.submitJob({
      projectId: saved.project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 500, extractKeyframes: true }
    })
    const cachedSceneDone = await waitForJob(restartedQueue, cachedScene.job.jobId)
    const cacheHitMs = performance.now() - cacheHitStart
    expect(cachedSceneDone.fromCache).toBe(true)
    expect(restartedWorker.getStatus().state).toBe('stopped')

    // Analyzer independence: deleting ONE keyframe makes ONLY visual stale while speech & audio stay completed!
    const kfToDelete = path.join(cache.getKeyframeDir(sceneRes.keyframeDirKey!), 'scene_0001.jpg')
    await fs.unlink(kfToDelete)
    const ov2 = await restartedQueue.getAssetIntelligenceOverview(saved.project.id, asset.id, asset.path)
    expect(ov2.visual.status).toBe('stale')
    expect(ov2.speech.status).toBe('completed')
    expect(ov2.audio.status).toBe('completed')

    // Confirm canonical project JSON and original media bytes are 100% untouched!
    expect(await sha256File(videoPath)).toBe(originalMediaSha)
    expect(await fs.readFile(saved.filePath, 'utf8')).toBe(savedProjectJsonBefore)

    // Source modification check: touching a copy/replacing file marks ALL analyzers stale!
    const nowPlus = new Date(Date.now() + 5000)
    await fs.utimes(videoPath, nowPlus, nowPlus)
    const ov3 = await restartedQueue.getAssetIntelligenceOverview(saved.project.id, asset.id, asset.path)
    expect(ov3.visual.status).toBe('stale')
    expect(ov3.speech.status).toBe('stale')
    expect(ov3.audio.status).toBe('stale')

    console.info(
      `[M13 PERF] workerStartup=${workerStartupMs.toFixed(0)}ms | scene=${sceneRes.elapsedMs}ms | asr=${txRes.elapsedMs}ms | audio=${audRes.elapsedMs}ms | cacheHit=${cacheHitMs.toFixed(0)}ms`
    )
    await restartedQueue.flushPersistence()
  }, 180_000)
})
