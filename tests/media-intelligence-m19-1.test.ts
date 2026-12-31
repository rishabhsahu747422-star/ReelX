import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  MediaIntelligenceDatasetSchema,
  VisualAnalysisResultSchema,
  validateVisualFrameSamples,
  type AnalysisJob,
  type VisualAnalysisResult
} from '../src/shared/analysis'
import { buildNewProjectDocument } from '../src/shared/project'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import {
  parseDetailedFfprobeOutput,
  probeDetailedMediaMetadata
} from '../src/main/services/mediaAnalysis'
import { buildAudioPreparationSegments } from '../src/main/services/mediaDataset'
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
  timeoutMs = 120_000
): Promise<AnalysisJob> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const job = queue.getJob(jobId)
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) {
      return job
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for job ${jobId}`)
}

describe('M19.1 Media Intelligence Foundation (Real Media Integration)', () => {
  let tempDir: string
  let multiScenePath: string
  let staticVideoPath: string
  let rotatedVideoPath: string
  let longVideoPath: string
  let corruptPath: string
  let workers: WorkerService[] = []
  let queues: AnalysisJobQueue[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  const trackQueue = (q: AnalysisJobQueue): AnalysisJobQueue => {
    queues.push(q)
    return q
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m19-1-'))
    multiScenePath = path.join(tempDir, 'multiscene.mp4')
    staticVideoPath = path.join(tempDir, 'static_redundant.mp4')
    rotatedVideoPath = path.join(tempDir, 'rotated_portrait.mp4')
    longVideoPath = path.join(tempDir, 'long_60s.mp4')
    corruptPath = path.join(tempDir, 'corrupt.mp4')

    // 1. Multi-scene video (9s): 3 distinct visual scenes + audio tone + 2s silence gap + tone
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=3:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'smptebars=duration=3:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'rgbtestsrc=duration=3:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=3.5',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]',
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      multiScenePath
    ])

    // 2. Static video (8s) to verify perceptual frame deduplication
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x224488:size=320x180:rate=30:duration=8',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      staticVideoPath
    ])

    // 3. Video with 90° rotation displaymatrix metadata (FFmpeg applies -display_rotation on input)
    const rotatedBasePath = path.join(tempDir, 'rotated_base.mp4')
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      rotatedBasePath
    ])
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-display_rotation', '90',
      '-i', rotatedBasePath,
      '-c', 'copy',
      rotatedVideoPath
    ])

    // 4. Long 60s 1280x720 video for bounded-memory & cancellation verification
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=60:size=1280x720:rate=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p',
      longVideoPath
    ])

    // 5. Corrupt MP4 fixture
    await fs.writeFile(corruptPath, Buffer.from('not-a-valid-mp4-container'))
  }, 60_000)

  afterEach(async () => {
    for (const w of workers) {
      await w.shutdown().catch(() => w.dispose())
    }
    workers = []
    for (const q of queues) {
      await q.flushPersistence().catch(() => undefined)
      q.dispose()
    }
    queues = []
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('extracts accurate detailed metadata including rotation, display aspect ratio, and streams', async () => {
    const multiMeta = await probeDetailedMediaMetadata(multiScenePath)
    expect(multiMeta.mediaType).toBe('video')
    expect(multiMeta.durationUs).toBeGreaterThan(8_800_000)
    expect(multiMeta.width).toBe(640)
    expect(multiMeta.height).toBe(360)
    expect(multiMeta.displayWidth).toBe(640)
    expect(multiMeta.displayHeight).toBe(360)
    expect(multiMeta.rotationDegrees).toBe(0)
    expect(multiMeta.displayAspectRatio).toBe('16:9')
    expect(multiMeta.fpsNumerator).toBe(30)
    expect(multiMeta.fpsDenominator).toBe(1)
    expect(multiMeta.videoStreams.length).toBe(1)
    expect(multiMeta.videoStreams[0]?.codecName).toBe('h264')
    expect(multiMeta.audioStreams.length).toBe(1)
    expect(multiMeta.audioStreams[0]?.sampleRate).toBe(48000)

    const rotMeta = await probeDetailedMediaMetadata(rotatedVideoPath)
    expect(rotMeta.rotationDegrees).not.toBe(0)
    expect(rotMeta.displayWidth).toBe(360)
    expect(rotMeta.displayHeight).toBe(640)
    expect(rotMeta.displayAspectRatio).toBe('9:16')

    // Pure parser test for legacy tags.rotate metadata
    const parsedTagRot = parseDetailedFfprobeOutput(
      {
        format: { format_name: 'mov,mp4', duration: '12.5', bit_rate: '500000' },
        streams: [
          {
            index: 0,
            codec_type: 'video',
            codec_name: 'h264',
            width: 1920,
            height: 1080,
            avg_frame_rate: '30000/1001',
            tags: { rotate: '270' }
          }
        ]
      },
      { filePath: 'phone.mp4', fileSizeBytes: 123456 }
    )
    expect(parsedTagRot.rotationDegrees).toBe(270)
    expect(parsedTagRot.displayWidth).toBe(1080)
    expect(parsedTagRot.displayHeight).toBe(1920)
    expect(parsedTagRot.displayAspectRatio).toBe('9:16')
    expect(parsedTagRot.fpsNumerator).toBe(30000)
    expect(parsedTagRot.fpsDenominator).toBe(1001)
  })

  it('builds deterministic silence-aligned audio preparation segments', () => {
    const segs = buildAudioPreparationSegments({
      durationUs: 45_000_000,
      audioStreamIndex: 0,
      segmentDurationMs: 15_000,
      silenceIntervals: [
        {
          intervalId: 'sil_0001',
          index: 0,
          startUs: 13_500_000,
          endUs: 14_500_000,
          durationUs: 1_000_000,
          thresholdDb: -35,
          audioStreamIndex: 0
        },
        {
          intervalId: 'sil_0002',
          index: 1,
          startUs: 30_800_000,
          endUs: 31_600_000,
          durationUs: 800_000,
          thresholdDb: -35,
          audioStreamIndex: 0
        }
      ]
    })

    expect(segs.length).toBe(3)
    expect(segs[0]?.startUs).toBe(0)
    expect(segs[0]?.endUs).toBe(14_000_000)
    expect(segs[0]?.alignedWithSilence).toBe(true)
    expect(segs[1]?.startUs).toBe(14_000_000)
    expect(segs[1]?.endUs).toBe(31_200_000)
    expect(segs[1]?.alignedWithSilence).toBe(true)
    expect(segs[2]?.startUs).toBe(31_200_000)
    expect(segs[2]?.endUs).toBe(45_000_000)
    const sum = segs.reduce((acc, s) => acc + s.durationUs, 0)
    expect(sum).toBe(45_000_000)
  })

  it('runs scene detection -> scene-aware visual_analysis -> audio_analysis -> unified dataset with caching and invalidation', async () => {
    const worker = track(new WorkerService())
    const cacheDir = path.join(tempDir, 'cache-e2e')
    const cache = new AnalysisCache(cacheDir)
    const queue = trackQueue(new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-e2e.json'),
      maxConcurrency: 1
    }))

    // 1. Run scene detection first
    const scSubmit = await queue.submitJob({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 25, extractKeyframes: true }
    })
    const scJob = await waitForJob(queue, scSubmit.job.jobId)
    expect(scJob.status).toBe('completed')

    // 2. Run audio analysis
    const auSubmit = await queue.submitJob({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -35, minSilenceDurationMs: 400 }
    })
    const auJob = await waitForJob(queue, auSubmit.job.jobId)
    expect(auJob.status).toBe('completed')

    // 3. Submit duplicate concurrent visual_analysis jobs — must deduplicate!
    const [va1, va2] = await Promise.all([
      queue.submitJob({
        projectId: 'proj_m19',
        assetId: 'asset_multi',
        filePath: multiScenePath,
        analysisType: 'visual_analysis',
        settings: { strategy: 'scene_aware', maxFrames: 12, analysisMaxWidth: 384 }
      }),
      queue.submitJob({
        projectId: 'proj_m19',
        assetId: 'asset_multi',
        filePath: multiScenePath,
        analysisType: 'visual_analysis',
        settings: { strategy: 'scene_aware', maxFrames: 12, analysisMaxWidth: 384 }
      })
    ])
    expect(va2.deduplicated).toBe(true)
    expect(va2.job.jobId).toBe(va1.job.jobId)

    const visJob = await waitForJob(queue, va1.job.jobId)
    expect(visJob.status).toBe('completed')
    expect(visJob.fromCache).toBe(false)

    const visRes = VisualAnalysisResultSchema.parse(visJob.result)
    expect(visRes.strategy).toBe('scene_aware')
    expect(visRes.sceneBoundariesUsed.length).toBeGreaterThanOrEqual(2)
    expect(visRes.frames.length).toBeGreaterThanOrEqual(2)
    expect(visRes.extractedCount).toBe(visRes.frames.length)
    expect(visRes.frameDirKey).toMatch(/^[a-f0-9]{64}$/)
    expect(validateVisualFrameSamples(visRes.frames, visRes.sourceDurationUs)).toEqual({ valid: true })
    expect(visRes.frames[0]?.sceneId).toBeTruthy()
    expect(visRes.frames[0]?.sharpnessVar).toBeGreaterThan(0)
    expect(visRes.frames[0]?.dhash).toMatch(/^[a-f0-9]{16}$/)

    // Verify real cached JPEG frame exists and is readable
    const firstFrameDataUrl = await cache.readKeyframeDataUrl(
      visRes.frameDirKey!,
      visRes.frames[0]!.fileName!
    )
    expect(firstFrameDataUrl).toMatch(/^data:image\/jpeg;base64,/)

    // 4. Repeat identical run -> MUST hit cache
    const vaCache = await queue.submitJob({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'scene_aware', maxFrames: 12, analysisMaxWidth: 384 }
    })
    const visCacheJob = await waitForJob(queue, vaCache.job.jobId)
    expect(visCacheJob.status).toBe('completed')
    expect(visCacheJob.fromCache).toBe(true)

    // 5. Assemble unified MediaIntelligenceDataset and verify strict schema + readiness
    const dataset = await queue.buildMediaIntelligenceDataset({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath,
      audioSegmentDurationMs: 4000
    })
    expect(() => MediaIntelligenceDatasetSchema.parse(dataset)).not.toThrow()
    expect(dataset.status.overallReady).toBe(true)
    expect(dataset.status.scenes).toBe('completed')
    expect(dataset.status.visual).toBe('completed')
    expect(dataset.status.audio).toBe('completed')
    expect(dataset.sampledFrames.length).toBe(visRes.frames.length)
    expect(dataset.audioPrep.hasAudio).toBe(true)
    expect(dataset.audioPrep.silenceIntervalCount).toBeGreaterThanOrEqual(1)
    expect(dataset.audioPrep.segments.length).toBeGreaterThanOrEqual(2)
    expect(dataset.metadata?.displayAspectRatio).toBe('16:9')

    // 6. Changing settings must miss cache and produce a new cache key
    const vaDiff = await queue.submitJob({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'interval', sampleIntervalMs: 1500, maxFrames: 6, analysisMaxWidth: 320 }
    })
    const visDiffJob = await waitForJob(queue, vaDiff.job.jobId)
    expect(visDiffJob.status).toBe('completed')
    expect(visDiffJob.fromCache).toBe(false)
    expect(visDiffJob.cacheKey).not.toBe(visJob.cacheKey)
    expect((visDiffJob.result as VisualAnalysisResult).strategy).toBe('interval')

    // 7. Deleting a cached frame JPEG must mark dataset visual status stale
    const firstFramePath = path.join(
      cache.getKeyframeDir(visRes.frameDirKey!),
      visRes.frames[0]!.fileName!
    )
    const diffRes = visDiffJob.result as VisualAnalysisResult
    const diffFirstPath = path.join(
      cache.getKeyframeDir(diffRes.frameDirKey!),
      diffRes.frames[0]!.fileName!
    )
    await fs.unlink(diffFirstPath)
    expect(await fs.stat(firstFramePath)).toBeTruthy()
    const staleDs = await queue.buildMediaIntelligenceDataset({
      projectId: 'proj_m19',
      assetId: 'asset_multi',
      filePath: multiScenePath
    })
    expect(staleDs.status.visual).toBe('stale')
    expect(staleDs.status.overallReady).toBe(false)

    // 8. Canonical project schema remains strictly schemaVersion 1 (backward compat check)
    let idSeq = 0
    const proj = buildNewProjectDocument({
      name: 'Compat Test',
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `id_${++idSeq}`
    })
    expect(proj.schemaVersion).toBe(1)
  }, 90_000)

  it('deduplicates redundant static frames honestly', async () => {
    const worker = track(new WorkerService())
    const queue = trackQueue(new AnalysisJobQueue({
      workerService: worker,
      cache: new AnalysisCache(path.join(tempDir, 'cache-static')),
      jobsFilePath: path.join(tempDir, 'jobs-static.json'),
      maxConcurrency: 1
    }))

    const submit = await queue.submitJob({
      projectId: 'proj_static',
      assetId: 'asset_static',
      filePath: staticVideoPath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'interval', sampleIntervalMs: 1000, maxFrames: 12, dedupeThreshold: 0.04 }
    })
    const done = await waitForJob(queue, submit.job.jobId)
    expect(done.status).toBe('completed')
    const res = VisualAnalysisResultSchema.parse(done.result)
    expect(res.candidateCount).toBeGreaterThanOrEqual(5)
    expect(res.dedupedCount).toBeGreaterThanOrEqual(4)
    expect(res.frames.length).toBe(1)
    expect(res.frames[0]?.isBlackFallback).toBe(true)
    expect(res.frames[0]?.isUsable).toBe(false)
  }, 60_000)

  it('supports bounded-memory sampling on a 60s 720p video and real job cancellation', async () => {
    const worker = track(new WorkerService())
    const queue = trackQueue(new AnalysisJobQueue({
      workerService: worker,
      cache: new AnalysisCache(path.join(tempDir, 'cache-long')),
      jobsFilePath: path.join(tempDir, 'jobs-long.json'),
      maxConcurrency: 1
    }))

    const rssBefore = process.memoryUsage().rss
    const t0 = Date.now()
    const submit = await queue.submitJob({
      projectId: 'proj_long',
      assetId: 'asset_long',
      filePath: longVideoPath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'interval', sampleIntervalMs: 5000, maxFrames: 10, analysisMaxWidth: 512 }
    })
    const done = await waitForJob(queue, submit.job.jobId)
    const elapsedMs = Date.now() - t0
    const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024)

    expect(done.status).toBe('completed')
    const res = VisualAnalysisResultSchema.parse(done.result)
    expect(res.frames.length).toBeGreaterThanOrEqual(4)
    expect(res.frames.length).toBeLessThanOrEqual(10)
    expect(rssDeltaMb).toBeLessThan(200)
    console.info(
      `[M19.1 PERF] 60s 720p visual_analysis: wall=${elapsedMs}ms worker=${res.elapsedMs}ms frames=${res.frames.length}/${res.candidateCount} deduped=${res.dedupedCount} backend=${res.decodeBackend} rssDelta=${rssDeltaMb.toFixed(1)}MB`
    )

    // Real cancellation check on a denser sampling pass
    const cancelSubmit = await queue.submitJob({
      projectId: 'proj_long',
      assetId: 'asset_long',
      filePath: longVideoPath,
      analysisType: 'visual_analysis',
      settings: { strategy: 'interval', sampleIntervalMs: 500, maxFrames: 80, dedupeThreshold: 0.0 }
    })
    await new Promise((r) => setTimeout(r, 150))
    expect(queue.cancelJob(cancelSubmit.job.jobId)).toBe(true)
    const cancelledJob = await waitForJob(queue, cancelSubmit.job.jobId)
    expect(cancelledJob.status).toBe('cancelled')
  }, 90_000)

  it('fails honestly on missing and corrupt media without returning fake results', async () => {
    const worker = track(new WorkerService())
    const queue = trackQueue(new AnalysisJobQueue({
      workerService: worker,
      cache: new AnalysisCache(path.join(tempDir, 'cache-fail')),
      jobsFilePath: path.join(tempDir, 'jobs-fail.json'),
      maxConcurrency: 1
    }))

    const missingSubmit = await queue.submitJob({
      projectId: 'proj_fail',
      assetId: 'asset_missing',
      filePath: path.join(tempDir, 'does_not_exist.mp4'),
      analysisType: 'visual_analysis'
    })
    const missingJob = await waitForJob(queue, missingSubmit.job.jobId)
    expect(missingJob.status).toBe('failed')
    expect(missingJob.result).toBeNull()

    const corruptSubmit = await queue.submitJob({
      projectId: 'proj_fail',
      assetId: 'asset_corrupt',
      filePath: corruptPath,
      analysisType: 'visual_analysis'
    })
    const corruptJob = await waitForJob(queue, corruptSubmit.job.jobId)
    expect(corruptJob.status).toBe('failed')
    expect(corruptJob.result).toBeNull()
  }, 45_000)
})
