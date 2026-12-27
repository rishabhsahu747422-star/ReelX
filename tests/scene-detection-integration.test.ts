import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  SceneDetectionConfigSchema,
  validateSceneBoundaries,
  type AnalysisJob,
  type SceneDetectionResult
} from '../src/shared/analysis'
import { GetAnalysisKeyframeRequestSchema } from '../src/shared/schemas'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { WorkerService } from '../src/main/services/workerService'

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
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
      else reject(new Error(`ffmpeg exited ${code}: ${stderr}`))
    })
  })
}

async function waitForJob(
  queue: AnalysisJobQueue,
  jobId: string,
  timeoutMs = 30_000
): Promise<AnalysisJob> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = queue.getJob(jobId)
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) {
      return job
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for scene detection job ${jobId}`)
}

describe('M10 Real-video scene detection & keyframe extraction (PySceneDetect + OpenCV)', () => {
  let tempDir: string
  let multiCutPath: string
  let noCutPath: string
  let fadePath: string
  let rapidCutPath: string
  let corruptPath: string
  let longCancelPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m10-scenes-'))
    multiCutPath = path.join(tempDir, 'multicut_23976.mp4')
    noCutPath = path.join(tempDir, 'nocut.mp4')
    fadePath = path.join(tempDir, 'fade_to_black.mp4')
    rapidCutPath = path.join(tempDir, 'rapid_cuts.mp4')
    corruptPath = path.join(tempDir, 'corrupt.mp4')
    longCancelPath = path.join(tempDir, 'long_cancel.mp4')

    // 1. Multi-cut video with 3 distinct textured scenes (0-2s testsrc, 2-4s smptebars, 4-6s rgbtestsrc) at 24000/1001
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=24000/1001',
      '-f', 'lavfi', '-i', 'smptebars=duration=2:size=640x360:rate=24000/1001',
      '-f', 'lavfi', '-i', 'rgbtestsrc=duration=2:size=640x360:rate=24000/1001',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', multiCutPath
    ])

    // 2. No-cut static textured video (3s)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'smptebars=duration=3:size=640x360:rate=24',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', noCutPath
    ])

    // 3. Fade-to-black video (testsrc fade out -> black -> smptebars fade in)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2.5:size=640x360:rate=24',
      '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=1.0:r=24',
      '-f', 'lavfi', '-i', 'smptebars=duration=2.5:size=640x360:rate=24',
      '-filter_complex', '[0:v]fade=t=out:st=1.8:d=0.6[v0];[2:v]fade=t=in:st=0:d=0.6[v2];[v0][1:v][v2]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fadePath
    ])

    // 4. Rapid cuts (0.3s alternating scenes -> 6 cuts across 1.8s)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=0.3:size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'smptebars=duration=0.3:size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'rgbtestsrc=duration=0.3:size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:d=0.3:r=24',
      '-f', 'lavfi', '-i', 'testsrc=duration=0.3:size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'smptebars=duration=0.3:size=320x180:rate=24',
      '-filter_complex', '[0:v][1:v][2:v][3:v][4:v][5:v]concat=n=6:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rapidCutPath
    ])

    // 5. Corrupt file
    await fs.writeFile(corruptPath, 'NOT A VALID VIDEO FILE', 'utf8')

    // 6. Longer video for cancellation check (15s)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=15:size=1280x720:rate=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', longCancelPath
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

  it('validates scene detection configs, boundary invariants, and keyframe IPC traversal guards', () => {
    expect(SceneDetectionConfigSchema.safeParse({}).success).toBe(true)
    expect(SceneDetectionConfigSchema.safeParse({ algorithm: 'bogus' }).success).toBe(false)
    expect(SceneDetectionConfigSchema.safeParse({ minSceneDurationMs: 10 }).success).toBe(false)

    expect(
      validateSceneBoundaries(
        [
          {
            sceneId: 'sc_1',
            index: 0,
            startUs: 0,
            endUs: 2_000_000,
            durationUs: 2_000_000,
            startFrame: 0,
            endFrame: 48,
            keyframeTimestampUs: 1_000_000,
            keyframeFileName: 'scene_0001.jpg',
            keyframeWidth: 320,
            keyframeHeight: 180
          },
          {
            sceneId: 'sc_2',
            index: 1,
            startUs: 1_900_000, // Overlap!
            endUs: 4_000_000,
            durationUs: 2_100_000,
            startFrame: 46,
            endFrame: 96,
            keyframeTimestampUs: 3_000_000,
            keyframeFileName: 'scene_0002.jpg',
            keyframeWidth: 320,
            keyframeHeight: 180
          }
        ],
        5_000_000
      ).valid
    ).toBe(false)

    // Keyframe IPC traversal guard
    const validKey = 'a'.repeat(64)
    expect(
      GetAnalysisKeyframeRequestSchema.safeParse({ cacheKey: validKey, fileName: 'scene_0001.jpg' }).success
    ).toBe(true)
    expect(
      GetAnalysisKeyframeRequestSchema.safeParse({ cacheKey: validKey, fileName: '../../secret.jpg' }).success
    ).toBe(false)
    expect(
      GetAnalysisKeyframeRequestSchema.safeParse({ cacheKey: '../bad', fileName: 'scene_0001.jpg' }).success
    ).toBe(false)
  })

  it('detects 3 scenes accurately on 24000/1001 multi-cut video, extracts non-black keyframes, hits cache, and regenerates missing keyframes', async () => {
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-multi'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-multi.json')
    })

    const progressStages = new Set<string>()
    const queueWithStages = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-multi-stages.json'),
      onJobUpdated: (job) => {
        if (job.stage) progressStages.add(job.stage)
      }
    })

    const submitted = await queueWithStages.submitJob({
      projectId: 'p_m10',
      assetId: 'v_multi',
      filePath: multiCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 500, extractKeyframes: true }
    })

    const done = await waitForJob(queueWithStages, submitted.job.jobId)
    expect(done.status).toBe('completed')
    expect(done.fromCache).toBe(false)
    expect(progressStages.has('detecting')).toBe(true)
    expect(progressStages.has('extracting-keyframes')).toBe(true)

    const result = done.result as SceneDetectionResult
    expect(result.scenes).toHaveLength(3)
    expect(result.fpsNumerator).toBe(24000)
    expect(result.fpsDenominator).toBe(1001)
    expect(validateSceneBoundaries(result.scenes, result.sourceDurationUs).valid).toBe(true)

    // Boundaries within ±0.25s of 2.0s and 4.0s
    expect(Math.abs(result.scenes[0]!.endUs - 2_000_000)).toBeLessThan(250_000)
    expect(Math.abs(result.scenes[1]!.endUs - 4_000_000)).toBeLessThan(250_000)

    // Every scene has a real non-black JPEG keyframe readable via AnalysisCache
    expect(result.keyframeDirKey).toMatch(/^[a-f0-9]{64}$/)
    for (const scene of result.scenes) {
      expect(scene.keyframeFileName).not.toBeNull()
      expect(scene.isBlackFallback).toBe(false)
      const dataUrl = await cache.readKeyframeDataUrl(result.keyframeDirKey!, scene.keyframeFileName!)
      expect(dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    }

    console.info(
      `[M10 PERF] multi-cut 6s 640x360 (${result.totalFramesProcessed} frames, 3 keyframes): ${result.elapsedMs}ms`
    )

    // Shut down worker -> repeat with same settings MUST hit cache without starting Python!
    await worker.shutdown()
    const cachedJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_multi',
      filePath: multiCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 500, extractKeyframes: true }
    })
    const cachedDone = await waitForJob(queue, cachedJob.job.jobId)
    expect(cachedDone.status).toBe('completed')
    expect(cachedDone.fromCache).toBe(true)
    expect(worker.getStatus().state).toBe('stopped')

    // Delete one keyframe -> cache verification MUST invalidate and regenerate automatically!
    const kfPath = path.join(cache.getKeyframeDir(result.keyframeDirKey!), 'scene_0001.jpg')
    await fs.unlink(kfPath)
    const regenJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_multi',
      filePath: multiCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 500, extractKeyframes: true }
    })
    const regenDone = await waitForJob(queue, regenJob.job.jobId)
    expect(regenDone.status).toBe('completed')
    expect(regenDone.fromCache).toBe(false)
    expect((await fs.stat(kfPath)).size).toBeGreaterThan(0)

    // Changing settings (algorithm: adaptive) misses cache and runs fresh analysis
    const adaptiveJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_multi',
      filePath: multiCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'adaptive', adaptiveThreshold: 3.0, minSceneDurationMs: 500, maxSceneDurationMs: 1500 }
    })
    const adaptiveDone = await waitForJob(queue, adaptiveJob.job.jobId)
    expect(adaptiveDone.status).toBe('completed')
    expect(adaptiveDone.fromCache).toBe(false)
    const adaptiveRes = adaptiveDone.result as SceneDetectionResult
    expect(adaptiveRes.algorithm).toBe('adaptive')
    // Respects maxSceneDurationMs splitting
    for (const s of adaptiveRes.scenes) {
      expect(s.durationUs).toBeLessThanOrEqual(1_600_000)
    }

    await queue.flushPersistence()
    await queueWithStages.flushPersistence()
  }, 45_000)

  it('handles no-cut video, fade-to-black ThresholdDetector, rapid-cut minSceneDuration, and corrupt media', async () => {
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-edge'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-edge.json')
    })

    // No-cut video -> 1 clean scene covering full clip
    const noCutJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_nocut',
      filePath: noCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', extractKeyframes: true }
    })
    const noCutDone = await waitForJob(queue, noCutJob.job.jobId)
    expect(noCutDone.status).toBe('completed')
    const noCutRes = noCutDone.result as SceneDetectionResult
    expect(noCutRes.scenes).toHaveLength(1)
    expect(noCutRes.scenes[0]?.startUs).toBe(0)
    expect(validateSceneBoundaries(noCutRes.scenes, noCutRes.sourceDurationUs).valid).toBe(true)

    // Fade-to-black with ThresholdDetector (preserves trailing scene via add_final_scene=True)
    const fadeJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_fade',
      filePath: fadePath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'threshold', fadeThreshold: 12, minSceneDurationMs: 400 }
    })
    const fadeDone = await waitForJob(queue, fadeJob.job.jobId)
    expect(fadeDone.status).toBe('completed')
    const fadeRes = fadeDone.result as SceneDetectionResult
    expect(fadeRes.scenes.length).toBeGreaterThanOrEqual(2)
    expect(validateSceneBoundaries(fadeRes.scenes, fadeRes.sourceDurationUs).valid).toBe(true)

    // Rapid 0.3s cuts constrained by minSceneDurationMs=700 -> fewer scenes than 6
    const rapidJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_rapid',
      filePath: rapidCutPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 20, minSceneDurationMs: 700, extractKeyframes: false }
    })
    const rapidDone = await waitForJob(queue, rapidJob.job.jobId)
    expect(rapidDone.status).toBe('completed')
    const rapidRes = rapidDone.result as SceneDetectionResult
    expect(rapidRes.scenes.length).toBeLessThan(6)
    expect(validateSceneBoundaries(rapidRes.scenes, rapidRes.sourceDurationUs).valid).toBe(true)

    // Corrupt media fails cleanly
    const corruptJob = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_bad',
      filePath: corruptPath,
      analysisType: 'scene_detection'
    })
    const corruptDone = await waitForJob(queue, corruptJob.job.jobId)
    expect(corruptDone.status).toBe('failed')

    await queue.flushPersistence()
  }, 45_000)

  it('cancels an active scene detection job cleanly without leaving staging directories', async () => {
    const worker = track(new WorkerService())
    const cacheDir = path.join(tempDir, 'cache-cancel')
    const cache = new AnalysisCache(cacheDir)
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-cancel.json')
    })

    const sub = await queue.submitJob({
      projectId: 'p_m10',
      assetId: 'v_long',
      filePath: longCancelPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', extractKeyframes: true, frameSkip: 0 }
    })

    // Wait briefly until processing begins, then cancel
    await new Promise((r) => setTimeout(r, 150))
    expect(queue.cancelJob(sub.job.jobId)).toBe(true)
    const finished = await waitForJob(queue, sub.job.jobId)
    expect(finished.status).toBe('cancelled')

    // Ensure no leftover .staging directories inside cache
    const kfRoot = path.join(cacheDir, 'keyframes')
    const entries = await fs.readdir(kfRoot).catch(() => [] as string[])
    expect(entries.some((name) => name.includes('.staging'))).toBe(false)

    await queue.flushPersistence()
  }, 30_000)
})
