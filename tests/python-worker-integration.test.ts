import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AnalysisJob } from '../src/shared/analysis'
import { AnalysisCache } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { WorkerService } from '../src/main/services/workerService'

function generateTestVideo(outputPath: string, durationSec = 2): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        `testsrc=duration=${durationSec}:size=640x360:rate=24`,
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:duration=${durationSec}:sample_rate=48000`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        outputPath
      ],
      { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
    )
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

async function waitForJobTerminal(
  queue: AnalysisJobQueue,
  jobId: string,
  timeoutMs = 15_000
): Promise<AnalysisJob> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = queue.getJob(jobId)
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) {
      return job
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Timed out waiting for job ${jobId}`)
}

describe('Real Python 3.12 worker integration tests (M9)', () => {
  let tempDir: string
  let videoPath: string
  let activeServices: WorkerService[] = []

  const trackWorker = (service: WorkerService): WorkerService => {
    activeServices.push(service)
    return service
  }

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m9-py-'))
    videoPath = path.join(tempDir, 'probe_clip.mp4')
    await generateTestVideo(videoPath, 2)
  }, 30_000)

  afterEach(async () => {
    for (const service of activeServices) {
      await service.shutdown().catch(() => service.dispose())
    }
    activeServices = []
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('starts lazily, passes handshake, reports health/capabilities, and correlates concurrent requests', async () => {
    const worker = trackWorker(new WorkerService())
    expect(worker.getStatus().state).toBe('stopped')
    expect(worker.getStatus().pid).toBeNull()

    const [health, caps] = await Promise.all([
      worker.checkHealth(),
      worker.fetchCapabilities()
    ])

    expect(health.alive).toBe(true)
    expect(health.protocolVersion).toBe(1)
    expect(caps.protocolVersion).toBe(1)
    expect(caps.deviceInfo.defaultDevice).toBe('cpu')
    expect(caps.implementedAnalyzers).toEqual([
      'diagnostics_probe',
      'scene_detection',
      'transcription',
      'audio_analysis',
      'visual_analysis'
    ])
    expect(worker.getStatus().state).toBe('ready')
    expect(worker.getStatus().pid).toBeGreaterThan(0)

    // Unimplemented analyzer must fail explicitly with NOT_IMPLEMENTED
    await expect(
      worker.runAnalysisJob({
        requestId: 'req_unimpl',
        jobId: 'job_unimpl',
        analysisType: 'silence_detection',
        filePath: videoPath,
        mediaType: 'audio',
        durationUs: 2_000_000,
        settings: {}
      })
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })

    await worker.shutdown()
    expect(worker.getStatus().state).toBe('stopped')
    expect(worker.getStatus().pid).toBeNull()
  })

  it('runs real diagnostics_probe with progress, deduplicates active jobs, hits cache on repeat, and handles cancellation', async () => {
    const worker = trackWorker(new WorkerService())
    const cache = new AnalysisCache(path.join(tempDir, 'cache'))
    const queue = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-misc.json'),
      maxConcurrency: 1
    })

    const progressEvents: number[] = []
    const queueWithProgress = new AnalysisJobQueue({
      workerService: worker,
      cache,
      jobsFilePath: path.join(tempDir, 'jobs-probe.json'),
      maxConcurrency: 1,
      onJobUpdated: (job) => {
        if (job.status === 'processing') progressEvents.push(job.progress)
      }
    })

    const firstSubmit = await queueWithProgress.submitJob({
      projectId: 'proj_m9',
      assetId: 'asset_1',
      filePath: videoPath,
      analysisType: 'diagnostics_probe',
      settings: { computeChecksum: true, chunkSizeBytes: 64 * 1024 }
    })

    // Duplicate active job returns existing job instead of queuing another
    const dupSubmit = await queueWithProgress.submitJob({
      projectId: 'proj_m9',
      assetId: 'asset_1',
      filePath: videoPath,
      analysisType: 'diagnostics_probe',
      settings: { computeChecksum: true, chunkSizeBytes: 64 * 1024 }
    })
    expect(dupSubmit.deduplicated).toBe(true)
    expect(dupSubmit.job.jobId).toBe(firstSubmit.job.jobId)

    const completed = await waitForJobTerminal(queueWithProgress, firstSubmit.job.jobId)
    expect(completed.status).toBe('completed')
    expect(completed.fromCache).toBe(false)
    expect(completed.progress).toBe(100)
    expect(progressEvents.length).toBeGreaterThan(0)
    const result = completed.result as { sha256: string; bytesRead: number; fileSizeBytes: number }
    expect(result.bytesRead).toBe(result.fileSizeBytes)
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/)

    // Shut down worker and submit again -> cache hit MUST succeed without restarting worker!
    await worker.shutdown()
    expect(worker.getStatus().state).toBe('stopped')

    const cachedSubmit = await queueWithProgress.submitJob({
      projectId: 'proj_m9',
      assetId: 'asset_1',
      filePath: videoPath,
      analysisType: 'diagnostics_probe',
      settings: { computeChecksum: true, chunkSizeBytes: 64 * 1024 }
    })
    const cachedDone = await waitForJobTerminal(queueWithProgress, cachedSubmit.job.jobId)
    expect(cachedDone.status).toBe('completed')
    expect(cachedDone.fromCache).toBe(true)
    expect(worker.getStatus().state).toBe('stopped')

    // Missing media fails cleanly during FFprobe validation
    const missingSubmit = await queue.submitJob({
      projectId: 'proj_m9',
      assetId: 'asset_missing',
      filePath: path.join(tempDir, 'does_not_exist.mp4'),
      analysisType: 'diagnostics_probe'
    })
    const missingDone = await waitForJobTerminal(queue, missingSubmit.job.jobId)
    expect(missingDone.status).toBe('failed')

    // Queued job cancellation works immediately
    const cancelSubmit = await queue.submitJob({
      projectId: 'proj_m9',
      assetId: 'asset_cancel',
      filePath: videoPath,
      analysisType: 'diagnostics_probe',
      settings: { computeChecksum: false }
    })
    const cancelledImmediate = queue.cancelJob(cancelSubmit.job.jobId)
    expect(cancelledImmediate).toBe(true)
    const cancelledDone = await waitForJobTerminal(queue, cancelSubmit.job.jobId)
    expect(cancelledDone.status).toBe('cancelled')

    await queue.flushPersistence()
    await queueWithProgress.flushPersistence()
  }, 30_000)

  it('rejects protocol version mismatches safely', async () => {
    const mismatchWorker = trackWorker(
      new WorkerService({
        pythonArgs: [
          '-u',
          '-c',
          'import json, sys, time; print(json.dumps({"v":1,"type":"ready","protocolVersion":999,"pythonVersion":"3.12.0","pid":123,"operations":[],"deviceInfo":{"platform":"win32","arch":"AMD64","cpuCount":4,"cudaAvailable":False,"cudaDeviceCount":0,"defaultDevice":"cpu"}}), flush=True); time.sleep(2)'
        ]
      })
    )

    await expect(mismatchWorker.checkHealth()).rejects.toMatchObject({
      code: 'PROTOCOL_MISMATCH'
    })
    expect(mismatchWorker.getStatus().state).toBe('error')
  })

  it('tolerates malformed stdout lines and enforces request timeouts', async () => {
    const script = [
      'import json, sys, time',
      'print("NOT JSON GARBAGE", flush=True)',
      'print(json.dumps({"v":1,"type":"ready","protocolVersion":1,"pythonVersion":"3.12.0","pid":123,"operations":["handshake","health"],"deviceInfo":{"platform":"win32","arch":"AMD64","cpuCount":4,"cudaAvailable":False,"cudaDeviceCount":0,"defaultDevice":"cpu"}}), flush=True)',
      'for line in sys.stdin:',
      '    msg = json.loads(line)',
      '    if msg.get("op") == "handshake":',
      '        print(json.dumps({"v":1,"type":"result","id":msg["id"],"data":{"ok":True}}), flush=True)',
      '    elif msg.get("op") == "slow":',
      '        time.sleep(2)',
      '    elif msg.get("type") == "shutdown":',
      '        break'
    ].join('\n')

    const quirkyWorker = trackWorker(
      new WorkerService({
        pythonArgs: ['-u', '-c', script]
      })
    )

    await expect(
      quirkyWorker.sendRequest('slow', {}, { timeoutMs: 250 })
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('detects unexpected worker crash and recovers cleanly on subsequent request', async () => {
    const worker = trackWorker(new WorkerService())
    const initial = await worker.checkHealth()
    expect(initial.alive).toBe(true)
    const oldPid = worker.getStatus().pid
    expect(oldPid).toBeGreaterThan(0)

    // Kill the real Python process externally to simulate a crash
    process.kill(oldPid!, 'SIGKILL')
    await new Promise((r) => setTimeout(r, 300))
    expect(worker.getStatus().state).toBe('crashed')

    // Subsequent call must transparently restart worker after cooldown
    const recovered = await worker.checkHealth()
    expect(recovered.alive).toBe(true)
    expect(worker.getStatus().state).toBe('ready')
    expect(worker.getStatus().restartCount).toBeGreaterThanOrEqual(1)
  }, 15_000)
})
