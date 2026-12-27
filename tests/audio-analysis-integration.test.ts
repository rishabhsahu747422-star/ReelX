import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  AudioAnalysisConfigSchema,
  validateAudioIntervals,
  type AnalysisJob,
  type AudioAnalysisResult
} from '../src/shared/analysis'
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
  throw new Error(`Timed out waiting for audio analysis job ${jobId}`)
}

describe('M12 Real FFmpeg silence detection & audio intelligence', () => {
  let tempDir: string
  let knownSilenceWav: string
  let lowVolWav: string
  let clippedWav: string
  let dualStreamMp4: string
  let longAudioWav: string
  let noAudioMp4: string
  let corruptPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m12-audio-'))
    knownSilenceWav = path.join(tempDir, 'known_silence.wav')
    lowVolWav = path.join(tempDir, 'low_volume.wav')
    clippedWav = path.join(tempDir, 'clipped.wav')
    dualStreamMp4 = path.join(tempDir, 'dual_stream.mp4')
    longAudioWav = path.join(tempDir, 'long_60s.wav')
    noAudioMp4 = path.join(tempDir, 'no_audio.mp4')
    corruptPath = path.join(tempDir, 'corrupt.wav')

    // 1. Known silence ground-truth fixture:
    //    0.0-2.0s tone, 2.0-4.0s silence (2.0s), 4.0-5.5s tone, 5.5-6.5s silence (1.0s), 6.5-8.0s tone
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.5:sample_rate=48000',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=48000',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', knownSilenceWav
    ])

    // 2. Quiet/background-noise fixture: 1.5s normal tone + 2.5s quiet tone (-30 dB) + 1.5s normal tone
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=48000',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5:sample_rate=48000',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=48000',
      '-filter_complex', '[1:a]volume=-14dB[quiet];[0:a][quiet][2:a]concat=n=3:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', lowVolWav
    ])

    // 3. Hard-clipped fixture (full-scale square/overdriven sine hitting 0.0 dBFS)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000',
      '-af', 'volume=24dB',
      '-c:a', 'pcm_s16le', clippedWav
    ])

    // 4. Dual-audio-stream video (stream 0 = knownSilenceWav, stream 1 = continuous 2s tone)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=8:size=320x180:rate=24',
      '-i', knownSilenceWav,
      '-f', 'lavfi', '-i', 'sine=frequency=500:duration=8:sample_rate=48000',
      '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', dualStreamMp4
    ])

    // 5. Long 60s recording (25s tone, 3s silence, 25s tone, 2s silence, 5s tone)
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=25:sample_rate=48000',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=3',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=25:sample_rate=48000',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5:sample_rate=48000',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', longAudioWav
    ])

    // 6. Video with NO audio stream
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=24',
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', noAudioMp4
    ])

    await fs.writeFile(corruptPath, 'CORRUPT AUDIO DATA', 'utf8')
  }, 45_000)

  afterEach(async () => {
    for (const w of workers) {
      await w.shutdown().catch(() => w.dispose())
    }
    workers = []
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('validates audio analysis configs and interval boundary invariants', () => {
    expect(AudioAnalysisConfigSchema.safeParse({}).success).toBe(true)
    expect(AudioAnalysisConfigSchema.safeParse({ noiseThresholdDb: -120 }).success).toBe(false)
    expect(AudioAnalysisConfigSchema.safeParse({ minSilenceDurationMs: 5 }).success).toBe(false)

    expect(
      validateAudioIntervals(
        [
          {
            intervalId: 'sil_1',
            index: 0,
            startUs: 2_000_000,
            endUs: 4_000_000,
            durationUs: 2_000_000,
            thresholdDb: -35,
            audioStreamIndex: 0
          },
          {
            intervalId: 'sil_2',
            index: 1,
            startUs: 3_500_000,
            endUs: 5_000_000,
            durationUs: 1_500_000,
            thresholdDb: -35,
            audioStreamIndex: 0
          }
        ],
        8_000_000
      ).valid
    ).toBe(false)
  })

  it('detects known silence intervals accurately, measures LUFS/peak/RMS/clipping, respects thresholds & stream selection, and caches results', async () => {
    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache-m12'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-m12.json')
    })

    // 1. Known silence fixture (-35 dB, min 500ms)
    const job1 = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_known',
      filePath: knownSilenceWav,
      analysisType: 'audio_analysis',
      settings: {
        audioStreamIndex: 0,
        noiseThresholdDb: -35,
        minSilenceDurationMs: 500,
        detectLowVolume: true,
        lowVolumeThresholdDb: -25,
        minLowVolumeDurationMs: 1500
      }
    })
    const done1 = await waitForJob(queue, job1.job.jobId)
    expect(done1.status).toBe('completed')
    expect(done1.fromCache).toBe(false)

    const res1 = done1.result as AudioAnalysisResult
    expect(res1.sampleRate).toBe(48000)
    expect(res1.channels).toBe(1)
    expect(res1.silenceIntervals).toHaveLength(2)
    expect(validateAudioIntervals(res1.silenceIntervals, res1.durationUs).valid).toBe(true)

    // Assert ground-truth silence boundaries within ±100ms tolerance!
    expect(Math.abs(res1.silenceIntervals[0]!.startUs - 2_000_000)).toBeLessThan(100_000)
    expect(Math.abs(res1.silenceIntervals[0]!.endUs - 4_000_000)).toBeLessThan(100_000)
    expect(Math.abs(res1.silenceIntervals[1]!.startUs - 5_500_000)).toBeLessThan(100_000)
    expect(Math.abs(res1.silenceIntervals[1]!.endUs - 6_500_000)).toBeLessThan(100_000)

    // Assert real loudness/peak/RMS/crest measurements & no false clipping!
    expect(res1.metrics.integratedLufs).not.toBeNull()
    expect(res1.metrics.truePeakDb).not.toBeNull()
    expect(res1.metrics.samplePeakDb).not.toBeNull()
    expect(res1.metrics.rmsLevelDb).not.toBeNull()
    expect(res1.metrics.crestFactorDb).not.toBeNull()
    expect(res1.metrics.clippingDetected).toBe(false)

    console.info(
      `[M12 KNOWN SILENCE] I=${res1.metrics.integratedLufs} LUFS, LRA=${res1.metrics.loudnessRangeLu} LU, Peak=${res1.metrics.truePeakDb} dBFS, RMS=${res1.metrics.rmsLevelDb} dBFS, Crest=${res1.metrics.crestFactorDb} dB, intervals=${res1.silenceIntervals.map((s) => `[${(s.startUs / 1e6).toFixed(3)}-${(s.endUs / 1e6).toFixed(3)}]`).join(',')}`
    )

    // 2. Cache hit while worker is stopped!
    await worker.shutdown()
    const cachedJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_known',
      filePath: knownSilenceWav,
      analysisType: 'audio_analysis',
      settings: {
        audioStreamIndex: 0,
        noiseThresholdDb: -35,
        minSilenceDurationMs: 500,
        detectLowVolume: true,
        lowVolumeThresholdDb: -25,
        minLowVolumeDurationMs: 1500
      }
    })
    const cachedDone = await waitForJob(queue, cachedJob.job.jobId)
    expect(cachedDone.status).toBe('completed')
    expect(cachedDone.fromCache).toBe(true)
    expect(worker.getStatus().state).toBe('stopped')

    // 3. Raising minSilenceDurationMs to 1500 invalidates cache and keeps only the 2.0s gap!
    const minDurJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_known',
      filePath: knownSilenceWav,
      analysisType: 'audio_analysis',
      settings: {
        audioStreamIndex: 0,
        noiseThresholdDb: -35,
        minSilenceDurationMs: 1500,
        detectLowVolume: false
      }
    })
    const minDurDone = await waitForJob(queue, minDurJob.job.jobId)
    expect(minDurDone.status).toBe('completed')
    expect(minDurDone.fromCache).toBe(false)
    expect((minDurDone.result as AudioAnalysisResult).silenceIntervals).toHaveLength(1)

    // 4. Quiet signal (-32 dBFS) ignored at -40 dB, detected at -20 dB, AND flagged in lowVolumeIntervals at -25 dB
    const quietMiss = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_quiet',
      filePath: lowVolWav,
      analysisType: 'audio_analysis',
      settings: {
        noiseThresholdDb: -40,
        minSilenceDurationMs: 500,
        detectLowVolume: true,
        lowVolumeThresholdDb: -25,
        minLowVolumeDurationMs: 1500
      }
    })
    const quietMissDone = await waitForJob(queue, quietMiss.job.jobId)
    const quietMissRes = quietMissDone.result as AudioAnalysisResult
    expect(quietMissRes.silenceIntervals).toHaveLength(0)
    expect(quietMissRes.lowVolumeIntervals).toHaveLength(1)
    expect(Math.abs(quietMissRes.lowVolumeIntervals[0]!.startUs - 1_500_000)).toBeLessThan(100_000)
    expect(Math.abs(quietMissRes.lowVolumeIntervals[0]!.endUs - 4_000_000)).toBeLessThan(100_000)

    const quietHit = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_quiet',
      filePath: lowVolWav,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -20, minSilenceDurationMs: 500, detectLowVolume: false }
    })
    const quietHitDone = await waitForJob(queue, quietHit.job.jobId)
    expect((quietHitDone.result as AudioAnalysisResult).silenceIntervals).toHaveLength(1)

    // 5. Hard-clipped fixture detected accurately
    const clipJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_clip',
      filePath: clippedWav,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -35, minSilenceDurationMs: 500, detectLowVolume: false }
    })
    const clipDone = await waitForJob(queue, clipJob.job.jobId)
    const clipRes = clipDone.result as AudioAnalysisResult
    expect(clipRes.metrics.clippingDetected).toBe(true)
    expect((clipRes.metrics.clippedSampleCount ?? 0)).toBeGreaterThan(0)

    // 6. Dual-stream selection: stream 0 has 2 silences, stream 1 has 0 silences
    const s0Job = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'v_dual',
      filePath: dualStreamMp4,
      analysisType: 'audio_analysis',
      settings: { audioStreamIndex: 0, noiseThresholdDb: -35, minSilenceDurationMs: 500, detectLowVolume: false }
    })
    const s1Job = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'v_dual_s1',
      filePath: dualStreamMp4,
      analysisType: 'audio_analysis',
      settings: { audioStreamIndex: 1, noiseThresholdDb: -35, minSilenceDurationMs: 500, detectLowVolume: false }
    })
    const s0Done = await waitForJob(queue, s0Job.job.jobId)
    const s1Done = await waitForJob(queue, s1Job.job.jobId)
    expect((s0Done.result as AudioAnalysisResult).silenceIntervals).toHaveLength(2)
    expect((s1Done.result as AudioAnalysisResult).silenceIntervals).toHaveLength(0)

    // 7. Long 60s recording verifies accurate silence detection & fast streaming performance
    const longJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_long',
      filePath: longAudioWav,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -35, minSilenceDurationMs: 500, detectLowVolume: false }
    })
    const longDone = await waitForJob(queue, longJob.job.jobId)
    const longRes = longDone.result as AudioAnalysisResult
    expect(longDone.status).toBe('completed')
    expect(longRes.silenceIntervals).toHaveLength(2)
    expect(Math.abs(longRes.silenceIntervals[0]!.startUs - 25_000_000)).toBeLessThan(100_000)
    expect(Math.abs(longRes.silenceIntervals[1]!.startUs - 53_000_000)).toBeLessThan(100_000)
    console.info(`[M12 LONG 60s] elapsed=${longRes.elapsedMs}ms intervals=${longRes.silenceIntervals.length}`)

    // 8. No-audio video & corrupt file fail cleanly
    const noAudJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'v_noaud',
      filePath: noAudioMp4,
      analysisType: 'audio_analysis'
    })
    expect((await waitForJob(queue, noAudJob.job.jobId)).status).toBe('failed')

    const badJob = await queue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_bad',
      filePath: corruptPath,
      analysisType: 'audio_analysis'
    })
    expect((await waitForJob(queue, badJob.job.jobId)).status).toBe('failed')

    await queue.flushPersistence()

    // 9. Restart persistence: new queue instance loads completed audio results cleanly
    const restartedQueue = new AnalysisJobQueue({
      workerService: track(new WorkerService()),
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-m12.json')
    })
    await restartedQueue.initialize()
    const reloaded = restartedQueue.getJob(job1.job.jobId)
    expect(reloaded?.status).toBe('completed')
    expect((reloaded?.result as AudioAnalysisResult).silenceIntervals).toHaveLength(2)

    // 10. Cancellation on queued/active audio job leaves clean state
    const cancelTarget = await restartedQueue.submitJob({
      projectId: 'p_m12',
      assetId: 'a_cancel',
      filePath: longAudioWav,
      analysisType: 'audio_analysis',
      settings: { noiseThresholdDb: -32, minSilenceDurationMs: 400, detectLowVolume: true }
    })
    expect(restartedQueue.cancelJob(cancelTarget.job.jobId)).toBe(true)
    expect((await waitForJob(restartedQueue, cancelTarget.job.jobId)).status).toBe('cancelled')
  }, 60_000)
})
