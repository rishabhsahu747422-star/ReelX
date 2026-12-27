import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob, TranscriptionResult } from '../src/shared/analysis'
import { searchTranscriptSegments, validateTranscriptSegments } from '../src/shared/transcript'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { probeAudioStreams } from '../src/main/services/mediaAnalysis'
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
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for transcription job ${jobId}`)
}

describe('M11 Real faster-whisper integration, audio stream selection, cache, and model validation', () => {
  let tempDir: string
  let speechWavPath: string
  let speechMp4Path: string
  let silentWavPath: string
  let noAudioMp4Path: string
  let dualAudioMp4Path: string
  let corruptPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m11-asr-'))
    speechWavPath = path.join(tempDir, 'english_speech.wav')
    speechMp4Path = path.join(tempDir, 'english_speech.mp4')
    silentWavPath = path.join(tempDir, 'silent.wav')
    noAudioMp4Path = path.join(tempDir, 'no_audio.mp4')
    dualAudioMp4Path = path.join(tempDir, 'dual_audio.mp4')
    corruptPath = path.join(tempDir, 'corrupt.mp4')

    // Generate genuine spoken English fixture via Windows SAPI TTS (Microsoft David Desktop).
    const psScript = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$s.Rate = 0',
      `$s.SetOutputToWaveFile('${speechWavPath.replace(/'/g, "''")}')`,
      "$s.Speak('Hello welcome to our local video editor. This speech transcription test verifies accurate timestamps.')",
      '$s.Dispose()'
    ].join('; ')
    await runProc('powershell.exe', ['-NoProfile', '-Command', psScript])

    // Mux spoken English audio with a video track.
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=8:size=320x180:rate=24',
      '-i', speechWavPath,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      speechMp4Path
    ])

    // Generate 3s silent WAV.
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono',
      '-t', '3', silentWavPath
    ])

    // Generate video with NO audio stream.
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=24',
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      noAudioMp4Path
    ])

    // Generate video with TWO audio streams (eng + hin metadata markers).
    await runProc('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x180:rate=24',
      '-i', speechWavPath,
      '-i', silentWavPath,
      '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-metadata:s:a:0', 'language=eng',
      '-metadata:s:a:1', 'language=hin',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      dualAudioMp4Path
    ])

    await fs.writeFile(corruptPath, 'NOT VALID MEDIA', 'utf8')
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

  it('enumerates multiple audio streams explicitly and rejects missing-audio / corrupt / un-downloaded-model runs', async () => {
    const dualStreams = await probeAudioStreams(dualAudioMp4Path)
    expect(dualStreams).toHaveLength(2)
    expect(dualStreams[0]?.language).toBe('eng')
    expect(dualStreams[1]?.language).toBe('hin')

    const noAudioStreams = await probeAudioStreams(noAudioMp4Path)
    expect(noAudioStreams).toHaveLength(0)

    const worker = track(new WorkerService())
    const models = new WhisperModelService(path.join(tempDir, 'empty-models'), worker)
    const cache = new AnalysisCache(path.join(tempDir, 'cache-err'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      whisperModelService: models,
      jobsFilePath: path.join(tempDir, 'jobs-err.json')
    })

    // No audio stream -> clean failure
    const noAudJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_noaud',
      filePath: noAudioMp4Path,
      analysisType: 'transcription',
      settings: { modelSize: 'tiny' }
    })
    const noAudDone = await waitForJob(queue, noAudJob.job.jobId)
    expect(noAudDone.status).toBe('failed')
    expect(noAudDone.error?.code).toBe('UNSUPPORTED_MEDIA')

    // Missing model -> explicit actionable error (no auto-download!)
    const missingModelJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_speech',
      filePath: speechMp4Path,
      analysisType: 'transcription',
      settings: { modelSize: 'tiny' }
    })
    const missingModelDone = await waitForJob(queue, missingModelJob.job.jobId)
    expect(missingModelDone.status).toBe('failed')
    expect(missingModelDone.error?.message).toContain('not installed')

    // Corrupt media -> clean failure
    const corruptJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_bad',
      filePath: corruptPath,
      analysisType: 'transcription',
      settings: { modelSize: 'tiny' }
    })
    const corruptDone = await waitForJob(queue, corruptJob.job.jobId)
    expect(corruptDone.status).toBe('failed')

    await queue.flushPersistence()
  }, 30_000)

  it('downloads tiny model explicitly, runs real English & silent transcription, searches transcript, hits cache, and invalidates on settings change', async () => {
    const worker = track(new WorkerService())
    const modelsDir = path.join(tempDir, 'models-whisper')
    const models = new WhisperModelService(modelsDir, worker)
    const cache = new AnalysisCache(path.join(tempDir, 'cache-real'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      whisperModelService: models,
      jobsFilePath: path.join(tempDir, 'jobs-real.json')
    })

    // Explicitly download tiny model (~75 MB) with real progress tracking.
    const progressPct: number[] = []
    const downloaded = await models.downloadModel('tiny', (evt) => {
      progressPct.push(evt.percent)
    })
    expect(downloaded.valid).toBe(true)
    expect(downloaded.diskSizeBytes).toBeGreaterThan(50_000_000)
    expect(progressPct.length).toBeGreaterThan(1)

    // Real transcription on spoken English MP4 (CPU int8 for universal deterministic test).
    const txJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_speech',
      filePath: speechMp4Path,
      analysisType: 'transcription',
      settings: {
        modelSize: 'tiny',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'cpu',
        computeType: 'int8',
        wordTimestamps: true,
        vadFilter: true
      }
    })
    const txDone = await waitForJob(queue, txJob.job.jobId, 90_000)
    expect(txDone.status).toBe('completed')
    expect(txDone.fromCache).toBe(false)

    const result = txDone.result as TranscriptionResult
    expect(result.detectedLanguage).toBe('en')
    expect(result.actualDevice).toBe('cpu')
    expect(result.actualComputeType).toBe('int8')
    expect(result.segments.length).toBeGreaterThan(0)
    expect(validateTranscriptSegments(result.segments, result.sourceDurationUs).valid).toBe(true)

    const fullText = result.segments.map((s) => s.text).join(' ').toLowerCase()
    console.info(`[M11 REAL ASR] elapsed=${result.elapsedMs}ms lang=${result.detectedLanguage} text="${fullText}"`)
    expect(fullText).toContain('hello')
    expect(fullText).toContain('video')

    // Word timestamps requested -> should be present
    expect(result.segments.some((s) => (s.words?.length ?? 0) > 0)).toBe(true)

    // Search matches real transcribed words
    const search = searchTranscriptSegments(result.segments, 'video')
    expect(search.totalHits).toBeGreaterThan(0)

    // Shut down worker -> identical request MUST hit cache without starting Python!
    await worker.shutdown()
    const cachedJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_speech',
      filePath: speechMp4Path,
      analysisType: 'transcription',
      settings: {
        modelSize: 'tiny',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'cpu',
        computeType: 'int8',
        wordTimestamps: true,
        vadFilter: true
      }
    })
    const cachedDone = await waitForJob(queue, cachedJob.job.jobId)
    expect(cachedDone.status).toBe('completed')
    expect(cachedDone.fromCache).toBe(true)
    expect(worker.getStatus().state).toBe('stopped')

    // Changing language setting ('en' vs 'auto') invalidates cache cleanly
    const explicitEnJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'v_speech',
      filePath: speechMp4Path,
      analysisType: 'transcription',
      settings: {
        modelSize: 'tiny',
        language: 'en',
        audioStreamIndex: 0,
        device: 'cpu',
        computeType: 'int8',
        wordTimestamps: false,
        vadFilter: true
      }
    })
    const explicitEnDone = await waitForJob(queue, explicitEnJob.job.jobId, 90_000)
    expect(explicitEnDone.status).toBe('completed')
    expect(explicitEnDone.fromCache).toBe(false)

    // Silent audio -> succeeds with 0 segments and honest warning (no fabricated text)
    const silentJob = await queue.submitJob({
      projectId: 'p_m11',
      assetId: 'a_silent',
      filePath: silentWavPath,
      analysisType: 'transcription',
      settings: {
        modelSize: 'tiny',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'cpu',
        computeType: 'int8',
        vadFilter: true
      }
    })
    const silentDone = await waitForJob(queue, silentJob.job.jobId, 60_000)
    expect(silentDone.status).toBe('completed')
    const silentRes = silentDone.result as TranscriptionResult
    expect(silentRes.segments).toHaveLength(0)
    expect(silentRes.warning).not.toBeNull()

    await queue.flushPersistence()
  }, 180_000)
})
