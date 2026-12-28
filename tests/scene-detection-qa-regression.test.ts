import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  ANALYSIS_PROVIDER_CONTRACTS,
  SceneDetectionResultSchema,
  type AnalysisJob,
  type SceneDetectionResult
} from '../src/shared/analysis'
import { AnalysisCache } from '../src/main/services/analysisCache'
import {
  AnalysisJobQueue,
  computeOperationTimeouts
} from '../src/main/services/analysisJobQueue'
import { WorkerProtocolError, WorkerService } from '../src/main/services/workerService'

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
  timeoutMs = 60_000
): Promise<AnalysisJob> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = queue.getJob(jobId)
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) {
      return job
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for job ${jobId}`)
}

describe('M13 QA Regression: scene detection timeout, recovery, single-pass keyframes, and metadata', () => {
  let tempDir: string
  let manyScenesPath: string
  let workers: WorkerService[] = []

  const track = (w: WorkerService): WorkerService => {
    workers.push(w)
    return w
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m13-qa-'))
    manyScenesPath = path.join(tempDir, 'many_scenes_16.mp4')

    // Generate 16 distinct 0.7s scenes (11.2s total) to exercise the single-pass keyframe select path (>=12 scenes).
    const inputs: string[] = []
    const concatRefs: string[] = []
    const sources = ['testsrc', 'smptebars', 'rgbtestsrc', 'yuvtestsrc']
    for (let i = 0; i < 16; i += 1) {
      const src = sources[i % sources.length]!
      inputs.push('-f', 'lavfi', '-i', `${src}=duration=0.7:size=640x360:rate=24`)
      concatRefs.push(`[${i}:v]`)
    }
    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      ...inputs,
      '-filter_complex',
      `${concatRefs.join('')}concat=n=16:v=1:a=0[v]`,
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      manyScenesPath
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

  it('scales operation-specific timeouts to media duration instead of a flat 10-minute cutoff', () => {
    const shortClip = computeOperationTimeouts('scene_detection', 60 * 1_000_000)
    expect(shortClip.timeoutMs).toBe(15 * 60 * 1000)
    expect(shortClip.idleTimeoutMs).toBe(3 * 60 * 1000)

    const long4k = computeOperationTimeouts('scene_detection', 923_254_000) // 15:23
    expect(long4k.timeoutMs).toBeGreaterThan(60 * 60 * 1000)
    expect(long4k.idleTimeoutMs).toBe(3 * 60 * 1000)

    const featureFilm = computeOperationTimeouts('scene_detection', 3 * 3600 * 1_000_000)
    expect(featureFilm.timeoutMs).toBe(4 * 60 * 60 * 1000)
  })

  it('keeps active contracts accurate (no stale "planned after M9" labels) and accepts legacy + timed SceneDetectionResult', () => {
    expect(ANALYSIS_PROVIDER_CONTRACTS.silence_detection.description).toContain('M12')
    expect(ANALYSIS_PROVIDER_CONTRACTS.keyframe_extraction.description).toContain('M10')
    expect(ANALYSIS_PROVIDER_CONTRACTS.visual_analysis.description).not.toContain('M9')

    const baseResult = {
      analyzerId: 'reelx.scene_detection' as const,
      analyzerVersion: '1.0.0',
      keyframeExtractorVersion: '1.0.0',
      algorithm: 'content' as const,
      sourceDurationUs: 2_000_000,
      fpsNumerator: 24,
      fpsDenominator: 1,
      totalFramesProcessed: 48,
      keyframeDirKey: null,
      elapsedMs: 120.5,
      scenes: []
    }
    expect(SceneDetectionResultSchema.safeParse(baseResult).success).toBe(true)
    expect(
      SceneDetectionResultSchema.safeParse({
        ...baseResult,
        decodeBackend: 'ffmpeg:av1_cuvid',
        timings: {
          probeMs: 50,
          detectMs: 800,
          boundaryMs: 1,
          keyframeMs: 400,
          serializeMs: 0.2,
          effectiveFps: 440,
          decodeBackend: 'ffmpeg:av1_cuvid',
          keyframeBackend: 'ffmpeg-select:av1_cuvid'
        }
      }).success
    ).toBe(true)
  })

  it('resets idleTimeoutMs on real progress heartbeats, times out on genuine stall, and recovers cleanly', async () => {
    const fakeWorkerPath = path.join(tempDir, 'fake_worker.py')
    await fs.writeFile(
      fakeWorkerPath,
      [
        'import json, os, sys, threading, time',
        'def emit(obj):',
        '    sys.stdout.write(json.dumps({"v": 1, **obj}) + "\\n")',
        '    sys.stdout.flush()',
        'emit({"type": "ready", "protocolVersion": 1, "pythonVersion": "3.12.0", "pid": os.getpid(), "operations": ["handshake","health","run_job"], "deviceInfo": {"platform":"win32","arch":"x64","cpuCount":4,"cudaAvailable":False,"cudaDeviceCount":0,"defaultDevice":"cpu"}})',
        'cancels = {}',
        'def run_heartbeat(req_id):',
        '    ev = cancels[req_id]',
        '    for i in range(6):',
        '        if ev.is_set():',
        '            emit({"type":"error","id":req_id,"code":"CANCELLED","message":"cancelled"})',
        '            return',
        '        time.sleep(0.12)',
        '        emit({"type":"progress","id":req_id,"stage":"detecting","percent":min(99,(i+1)*15),"message":"hb"})',
        '    emit({"type":"result","id":req_id,"data":{"ok":True}})',
        'def run_stall(req_id):',
        '    ev = cancels[req_id]',
        '    t0 = time.monotonic()',
        '    while time.monotonic() - t0 < 10.0:',
        '        if ev.is_set():',
        '            emit({"type":"error","id":req_id,"code":"CANCELLED","message":"cancelled"})',
        '            return',
        '        time.sleep(0.02)',
        '    emit({"type":"result","id":req_id,"data":{"ok":False}})',
        'for line in sys.stdin:',
        '    m = json.loads(line)',
        '    t = m.get("type")',
        '    if t == "shutdown": break',
        '    if t == "cancel":',
        '        ev = cancels.get(m.get("targetId"))',
        '        if ev: ev.set()',
        '        continue',
        '    op = m.get("op")',
        '    rid = m.get("id")',
        '    if op == "handshake": emit({"type":"result","id":rid,"data":{"ok":True}})',
        '    elif op == "health": emit({"type":"result","id":rid,"data":{"alive":True,"protocolVersion":1,"workerVersion":"1","pythonVersion":"3.12.0","uptimeSeconds":1,"activeJobs":0}})',
        '    elif op == "run_job":',
        '        ev = threading.Event()',
        '        cancels[rid] = ev',
        '        fn = run_heartbeat if m.get("args",{}).get("mode") == "heartbeat" else run_stall',
        '        threading.Thread(target=fn, args=(rid,), daemon=True).start()',
        ''
      ].join('\n'),
      'utf8'
    )

    const worker = track(
      new WorkerService({
        pythonArgs: ['-u', fakeWorkerPath]
      })
    )

    // 1. Heartbeats arrive every 120ms for ~720ms -> MUST survive idleTimeoutMs=300ms!
    const progressSeen: number[] = []
    const okRes = await worker.sendRequest<{ ok: boolean }>(
      'run_job',
      { mode: 'heartbeat' },
      {
        timeoutMs: 5_000,
        idleTimeoutMs: 300,
        onProgress: (evt) => progressSeen.push(evt.percent)
      }
    )
    expect(okRes).toEqual({ ok: true })
    expect(progressSeen.length).toBeGreaterThanOrEqual(5)

    // 2. Genuine stall sends zero progress -> MUST reject with TIMEOUT quickly (~300ms), NOT wait 10s!
    const t0 = Date.now()
    let err: unknown = null
    try {
      await worker.sendRequest(
        'run_job',
        { mode: 'stall' },
        { timeoutMs: 5_000, idleTimeoutMs: 300 }
      )
    } catch (e) {
      err = e
    }
    const elapsed = Date.now() - t0
    expect(err).toBeInstanceOf(WorkerProtocolError)
    expect((err as WorkerProtocolError).code).toBe('TIMEOUT')
    expect(elapsed).toBeLessThan(2_000)

    // 3. Worker MUST recover cleanly for the very next request without crashing!
    const recovered = await worker.checkHealth()
    expect(recovered.alive).toBe(true)
    const retryRes = await worker.sendRequest<{ ok: boolean }>(
      'run_job',
      { mode: 'heartbeat' },
      { timeoutMs: 5_000, idleTimeoutMs: 300 }
    )
    expect(retryRes).toEqual({ ok: true })
  }, 20_000)

  it('runs single-pass keyframe extraction (>=12 scenes), records structured timings, supports retry after failure, and reuses cache across queue restart', async () => {
    const worker = track(new WorkerService())
    const cacheDir = path.join(tempDir, 'cache-single-pass')
    const jobsPath = path.join(tempDir, 'jobs-single-pass.json')
    const cache = new AnalysisCache(cacheDir)

    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: jobsPath
    })

    // First submit a bad job (missing file) to simulate failure -> retry path.
    const badSub = await queue.submitJob({
      projectId: 'p_qa',
      assetId: 'v_missing',
      filePath: path.join(tempDir, 'does_not_exist.mp4'),
      analysisType: 'scene_detection'
    })
    const badDone = await waitForJob(queue, badSub.job.jobId)
    expect(badDone.status).toBe('failed')
    expect((await cache.getStats()).entryCount).toBe(0)

    // Now run real 16-scene video (triggers balanced single-pass select keyframe extraction!).
    const sub = await queue.submitJob({
      projectId: 'p_qa',
      assetId: 'v_many',
      filePath: manyScenesPath,
      analysisType: 'scene_detection',
      settings: {
        algorithm: 'content',
        sensitivity: 27,
        minSceneDurationMs: 400,
        frameSkip: 0,
        extractKeyframes: true
      }
    })
    const done = await waitForJob(queue, sub.job.jobId)
    expect(done.status).toBe('completed')
    expect(done.fromCache).toBe(false)

    const res = done.result as SceneDetectionResult
    expect(res.scenes.length).toBeGreaterThanOrEqual(12)
    expect(res.timings).toBeDefined()
    expect(res.timings?.decodeBackend).toMatch(/^(ffmpeg:|opencv)/)
    expect(res.timings?.keyframeBackend).toMatch(/^ffmpeg-select:/)
    expect(res.timings?.effectiveFps).toBeGreaterThan(0)
    expect(res.keyframeDirKey).toMatch(/^[a-f0-9]{64}$/)

    for (const s of res.scenes) {
      expect(s.keyframeFileName).not.toBeNull()
      const dataUrl = await cache.readKeyframeDataUrl(res.keyframeDirKey!, s.keyframeFileName!)
      expect(dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    }

    await queue.flushPersistence()
    await worker.shutdown()

    // Simulate full application restart: brand new WorkerService + Cache + Queue reading persisted disk files.
    const worker2 = track(new WorkerService())
    const cache2 = new AnalysisCache(cacheDir)
    const queue2 = new AnalysisJobQueue({
      workerService: worker2,
      cache: cache2,
      jobsFilePath: jobsPath
    })
    await queue2.initialize()

    const overview = await queue2.getAssetIntelligenceOverview('p_qa', 'v_many', manyScenesPath)
    expect(overview.visual.status).toBe('completed')
    expect(overview.visual.fromCache).toBe(true)

    const cachedSub = await queue2.submitJob({
      projectId: 'p_qa',
      assetId: 'v_many',
      filePath: manyScenesPath,
      analysisType: 'scene_detection',
      settings: {
        algorithm: 'content',
        sensitivity: 27,
        minSceneDurationMs: 400,
        frameSkip: 0,
        extractKeyframes: true
      }
    })
    const cachedDone = await waitForJob(queue2, cachedSub.job.jobId)
    expect(cachedDone.status).toBe('completed')
    expect(cachedDone.fromCache).toBe(true)
    // Cache hit after restart MUST NOT even spawn the Python worker!
    expect(worker2.getStatus().state).toBe('stopped')
    expect((await cache2.getStats()).entryCount).toBe(1)

    await queue2.flushPersistence()
  }, 60_000)

  it('cancels cleanly during single-pass keyframe extraction and leaves no staging directories', async () => {
    const worker = track(new WorkerService())
    const cacheDir = path.join(tempDir, 'cache-cancel-kf')
    const cache = new AnalysisCache(cacheDir)
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-cancel-kf.json')
    })

    let cancelled = false
    const sub = await queue.submitJob({
      projectId: 'p_qa',
      assetId: 'v_many_cancel',
      filePath: manyScenesPath,
      analysisType: 'scene_detection',
      settings: { algorithm: 'content', sensitivity: 27, minSceneDurationMs: 400, extractKeyframes: true }
    })

    // Trigger cancel as soon as we enter extracting-keyframes (or detecting if very fast).
    const pollStart = Date.now()
    while (Date.now() - pollStart < 15_000) {
      const cur = queue.getJob(sub.job.jobId)
      if (!cur || ['completed', 'failed', 'cancelled'].includes(cur.status)) break
      if (cur.stage === 'extracting-keyframes') {
        cancelled = queue.cancelJob(sub.job.jobId)
        break
      }
      await new Promise((r) => setTimeout(r, 10))
    }

    const done = await waitForJob(queue, sub.job.jobId)
    if (cancelled) {
      expect(done.status).toBe('cancelled')
      expect((await cache.getStats()).entryCount).toBe(0)
    } else {
      // On very fast hardware the 11s clip may finish before the cancel frame arrives; verify no corrupt leftovers either way.
      expect(['completed', 'cancelled']).toContain(done.status)
    }

    const kfRoot = path.join(cacheDir, 'keyframes')
    const entries = await fs.readdir(kfRoot).catch(() => [] as string[])
    expect(entries.some((n) => n.includes('.staging'))).toBe(false)

    await queue.flushPersistence()
  }, 45_000)
})
