import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob, TranscriptionResult } from '../src/shared/analysis'
import { validateTranscriptSegments } from '../src/shared/transcript'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { WhisperModelService } from '../src/main/services/whisperModelService'
import { WorkerService } from '../src/main/services/workerService'

const REAL_GTA6_VIDEO =
  'C:\\Rishabh\\yt video downloader\\GTA 6 - Robbing Stores - No Commentary Gameplay [4K].mp4'
const REAL_USER_MODELS_DIR = path.join(
  process.env['APPDATA'] ?? path.join(os.homedir(), 'AppData', 'Roaming'),
  'reelx',
  'models',
  'whisper'
)

function runCmd(bin: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (c: string) => { stdout += c })
    child.stderr?.on('data', (c: string) => { stderr += c })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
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

describe('M11 Root-cause regression: missing cublas64_12.dll CUDA fallback & retry deadlock prevention', () => {
  let tempDir: string
  let speechSamplePath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m11-cuda-reg-'))
    speechSamplePath = path.join(tempDir, 'gta6_speech_30s.mp4')
  })

  afterEach(async () => {
    for (const w of workers) {
      await w.shutdown().catch(() => w.dispose())
    }
    workers = []
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('detects missing cublas64_12.dll before CTranslate2 CUDA init, falls back cleanly in auto mode, fails fast in explicit cuda mode, and preserves RuntimeError messages', async () => {
    const script = [
      'import ctypes, json, sys, types',
      `sys.path.insert(0, ${JSON.stringify(path.resolve('python'))})`,
      'from reelx_worker import transcription, capabilities',
      'from reelx_worker.main import WorkerRuntime',
      '',
      '# Simulate a Windows host where GPU driver exists (cuda_count=1) but cublas64_12.dll is missing',
      'fake_ct2 = types.ModuleType("ctranslate2")',
      'fake_ct2.get_cuda_device_count = lambda: 1',
      'fake_ct2.get_supported_compute_types = lambda dev: {"int8_float16", "float16", "int8"} if dev == "cuda" else {"int8", "float32"}',
      'sys.modules["ctranslate2"] = fake_ct2',
      'orig_cdll = ctypes.CDLL',
      'def missing_cublas(name, *a, **kw):',
      '    if "cublas" in str(name).lower():',
      '        raise OSError("cublas64_12.dll missing")',
      '    return orig_cdll(name, *a, **kw)',
      'ctypes.CDLL = missing_cublas',
      'transcription._CUDA_POISONED = False',
      '',
      'ok, err = transcription.probe_cuda_runtime()',
      'assert ok is False and "cublas" in (err or "").lower(), (ok, err)',
      'assert transcription._is_cuda_runtime_error("Library cublas64_12.dll is not found or cannot be loaded") is True',
      '',
      'dev, comp, reason = transcription._resolve_device_and_compute("auto", "auto")',
      'assert dev == "cpu" and comp == "int8" and reason and "cublas" in reason.lower(), (dev, comp, reason)',
      '',
      'cuda_err = None',
      'try:',
      '    transcription._resolve_device_and_compute("cuda", "auto")',
      'except RuntimeError as e:',
      '    cuda_err = str(e)',
      'assert cuda_err and "cublas" in cuda_err.lower(), cuda_err',
      '',
      'info = capabilities.get_device_info(probe_cuda=True)',
      'assert info["cudaAvailable"] is False, info',
      '',
      'print(json.dumps({"ok": True, "fallbackReason": reason, "cudaErr": cuda_err}))'
    ].join('\n')

    const res = await runCmd('py', ['-3.12', '-u', '-c', script])
    expect(res.code, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout.trim()) as { ok: boolean; fallbackReason: string; cudaErr: string }
    expect(parsed.ok).toBe(true)
    expect(parsed.fallbackReason.toLowerCase()).toContain('cublas')
    expect(parsed.cudaErr.toLowerCase()).toContain('cublas')
  })

  it('transcribes real GTA 6 speech audio twice consecutively with auto device (zero crash/deadlock), reports explicit cuda error, and caches results', async () => {
    const hasVideo = existsSync(REAL_GTA6_VIDEO)
    const hasMedium = existsSync(path.join(REAL_USER_MODELS_DIR, 'medium', 'model.bin'))
    if (!hasVideo || !hasMedium) {
      return
    }

    // Stream-copy the first 30s of the exact GTA 6 4K AV1 Opus source (no re-encode, source untouched).
    const cut = await runCmd('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      REAL_GTA6_VIDEO,
      '-t',
      '30',
      '-c',
      'copy',
      speechSamplePath
    ])
    expect(cut.code, cut.stderr).toBe(0)

    const worker = track(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache'))
    const models = new WhisperModelService(REAL_USER_MODELS_DIR, worker)
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      whisperModelService: models,
      jobsFilePath: path.join(tempDir, 'jobs.json')
    })

    const stagesSeen = new Set<string>()
    const queueTracked = new AnalysisJobQueue({
      workerService: worker,
      cache,
      whisperModelService: models,
      jobsFilePath: path.join(tempDir, 'jobs-tracked.json'),
      onJobUpdated: (job) => {
        if (job.stage) stagesSeen.add(job.stage)
      }
    })

    // 1. Real transcription run #1 (exact user settings: medium, auto lang, auto device, vadFilter=true)
    const sub1 = await queueTracked.submitJob({
      projectId: 'p_m11_reg',
      assetId: 'v_gta6_30s',
      filePath: speechSamplePath,
      analysisType: 'transcription',
      settings: {
        modelSize: 'medium',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'auto',
        computeType: 'auto',
        wordTimestamps: false,
        vadFilter: true
      }
    })
    const done1 = await waitForJob(queueTracked, sub1.job.jobId, 120_000)
    expect(done1.status, done1.error?.message ?? done1.message ?? '').toBe('completed')
    expect(done1.fromCache).toBe(false)
    expect(stagesSeen.has('transcribing')).toBe(true)

    const res1 = done1.result as TranscriptionResult
    expect(res1.modelSize).toBe('medium')
    expect(res1.detectedLanguage).toBe('en')
    expect(res1.actualDevice).toBe('cpu')
    expect(res1.actualComputeType).toBe('int8')
    expect(res1.fallbackReason).toBeTruthy()
    expect(res1.segments.length).toBeGreaterThanOrEqual(2)
    expect(validateTranscriptSegments(res1.segments, res1.sourceDurationUs).valid).toBe(true)
    const joined = res1.segments.map((s) => s.text).join(' ').toLowerCase()
    expect(joined).toContain('register')

    // 2. Explicit CUDA run in the SAME worker MUST fail fast with actionable cublas error (no deadlock!)
    const subCuda = await queue.submitJob({
      projectId: 'p_m11_reg',
      assetId: 'v_gta6_30s',
      filePath: speechSamplePath,
      analysisType: 'transcription',
      settings: {
        modelSize: 'medium',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'cuda',
        computeType: 'auto',
        wordTimestamps: false,
        vadFilter: true
      }
    })
    const doneCuda = await waitForJob(queue, subCuda.job.jobId, 30_000)
    expect(doneCuda.status).toBe('failed')
    expect((doneCuda.error?.message ?? '').toLowerCase()).toContain('cublas')
    expect(doneCuda.error?.message).not.toBe("Worker failed while running 'run_job': RuntimeError")

    // 3. Second auto-device transcription in the SAME worker MUST succeed cleanly (zero retry deadlock!)
    const sub2 = await queue.submitJob({
      projectId: 'p_m11_reg',
      assetId: 'v_gta6_30s',
      filePath: speechSamplePath,
      analysisType: 'transcription',
      settings: {
        modelSize: 'medium',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'auto',
        computeType: 'auto',
        wordTimestamps: false,
        vadFilter: false
      }
    })
    const done2 = await waitForJob(queue, sub2.job.jobId, 120_000)
    expect(done2.status, done2.error?.message ?? done2.message ?? '').toBe('completed')
    const res2 = done2.result as TranscriptionResult
    expect(res2.segments.length).toBeGreaterThanOrEqual(2)

    // 4. Repeat run #1 hits cache cleanly
    const subCache = await queue.submitJob({
      projectId: 'p_m11_reg',
      assetId: 'v_gta6_30s',
      filePath: speechSamplePath,
      analysisType: 'transcription',
      settings: {
        modelSize: 'medium',
        language: 'auto',
        audioStreamIndex: 0,
        device: 'auto',
        computeType: 'auto',
        wordTimestamps: false,
        vadFilter: true
      }
    })
    const doneCache = await waitForJob(queue, subCache.job.jobId, 15_000)
    expect(doneCache.status).toBe('completed')
    expect(doneCache.fromCache).toBe(true)

    await queue.flushPersistence()
    await queueTracked.flushPersistence()
  }, 240_000)
})
