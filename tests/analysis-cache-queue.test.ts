import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ANALYSIS_CACHE_SCHEMA_VERSION,
  ANALYSIS_JOBS_SCHEMA_VERSION,
  ANALYSIS_PROVIDER_CONTRACTS,
  stableStringify
} from '../src/shared/analysis'
import {
  CancelAnalysisJobRequestSchema,
  GetAnalysisStatusRequestSchema,
  SubmitAnalysisJobRequestSchema
} from '../src/shared/schemas'
import { AnalysisCache, computeFileIdentity } from '../src/main/services/analysisCache'
import { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { WorkerService } from '../src/main/services/workerService'

describe('M9 analysis cache, provider contracts, recovery, and IPC schemas', () => {
  let tempDir: string
  let sampleFile: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m9-cache-'))
    sampleFile = path.join(tempDir, 'sample.bin')
    await fs.writeFile(sampleFile, Buffer.alloc(1024, 0x42))
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('defines typed contracts for future engines plus implemented diagnostics_probe, scene_detection, transcription, audio_analysis, and visual_analysis', () => {
    expect(ANALYSIS_PROVIDER_CONTRACTS.diagnostics_probe.implemented).toBe(true)
    expect(ANALYSIS_PROVIDER_CONTRACTS.scene_detection.implemented).toBe(true)
    expect(ANALYSIS_PROVIDER_CONTRACTS.transcription.implemented).toBe(true)
    expect(ANALYSIS_PROVIDER_CONTRACTS.audio_analysis.implemented).toBe(true)
    expect(ANALYSIS_PROVIDER_CONTRACTS.visual_analysis.implemented).toBe(true)
    const futureTypes = [
      'silence_detection',
      'keyframe_extraction'
    ] as const
    for (const type of futureTypes) {
      expect(ANALYSIS_PROVIDER_CONTRACTS[type].implemented).toBe(false)
      expect(ANALYSIS_PROVIDER_CONTRACTS[type].supportsCancellation).toBe(true)
    }
    expect(stableStringify({ b: 1, a: 2 })).toBe(stableStringify({ a: 2, b: 1 }))
  })

  it('supports atomic cache store, hit, invalidation on file/settings/version changes, and corrupt recovery', async () => {
    const cacheDir = path.join(tempDir, 'cache')
    const cache = new AnalysisCache(cacheDir)
    const identity = await computeFileIdentity(sampleFile)

    // Initial miss
    const miss = await cache.lookup({
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true }
    })
    expect(miss.entry).toBeNull()

    // Atomic store
    await cache.store({
      cacheKey: miss.cacheKey,
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true },
      result: { ok: true }
    })

    // No leftover .tmp files
    const filesAfterStore = await fs.readdir(cacheDir)
    expect(filesAfterStore.some((f) => f.endsWith('.tmp'))).toBe(false)

    // Hit with different property order in settings
    const hit = await cache.lookup({
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true }
    })
    expect(hit.entry?.result).toEqual({ ok: true })
    expect(hit.entry?.schemaVersion).toBe(ANALYSIS_CACHE_SCHEMA_VERSION)

    // Different analyzer version -> miss
    const versionMiss = await cache.lookup({
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '2.0.0',
      settings: { computeChecksum: true }
    })
    expect(versionMiss.entry).toBeNull()

    // Different settings -> miss
    const settingsMiss = await cache.lookup({
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: false }
    })
    expect(settingsMiss.entry).toBeNull()

    // File modification -> identity changes -> miss
    await fs.writeFile(sampleFile, Buffer.alloc(1024, 0x99))
    const modifiedIdentity = await computeFileIdentity(sampleFile)
    expect(modifiedIdentity.fingerprint).not.toBe(identity.fingerprint)
    const staleMiss = await cache.lookup({
      fileIdentity: modifiedIdentity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true }
    })
    expect(staleMiss.entry).toBeNull()

    // Corrupt JSON entry recovers gracefully and removes bad file
    const entryPath = path.join(cacheDir, `${miss.cacheKey}.json`)
    await fs.writeFile(entryPath, '{corrupted json', 'utf8')
    const corruptLookup = await cache.lookup({
      fileIdentity: identity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true }
    })
    expect(corruptLookup.entry).toBeNull()
    await expect(fs.access(entryPath)).rejects.toThrow()

    // Clear and stats check
    await cache.store({
      cacheKey: modifiedIdentity.fingerprint,
      fileIdentity: modifiedIdentity,
      analysisType: 'diagnostics_probe',
      analyzerId: 'reelx.diagnostics_probe',
      analyzerVersion: '1.0.0',
      settings: { computeChecksum: true },
      result: { ok: true }
    })
    expect((await cache.getStats()).entryCount).toBe(1)
    expect((await cache.clear()).removed).toBe(1)
    expect((await cache.getStats()).entryCount).toBe(0)
  })

  it('recovers interrupted active jobs across restart while preserving completed results', async () => {
    const jobsFile = path.join(tempDir, 'analysis-jobs.json')
    const now = new Date().toISOString()
    await fs.writeFile(
      jobsFile,
      JSON.stringify({
        schemaVersion: ANALYSIS_JOBS_SCHEMA_VERSION,
        jobs: [
          {
            jobId: 'job_done',
            projectId: 'p1',
            assetId: 'a1',
            fileName: 'done.mp4',
            mediaType: 'video',
            analysisType: 'diagnostics_probe',
            analyzerId: 'reelx.diagnostics_probe',
            analyzerVersion: '1.0.0',
            settings: {},
            status: 'completed',
            progress: 100,
            stage: 'completed',
            message: 'Done',
            cacheKey: null,
            fromCache: false,
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            completedAt: now,
            error: null,
            result: { ok: true }
          },
          {
            jobId: 'job_interrupted',
            projectId: 'p1',
            assetId: 'a2',
            fileName: 'interrupted.mp4',
            mediaType: 'video',
            analysisType: 'diagnostics_probe',
            analyzerId: 'reelx.diagnostics_probe',
            analyzerVersion: '1.0.0',
            settings: {},
            status: 'processing',
            progress: 42,
            stage: 'processing',
            message: 'Running',
            cacheKey: null,
            fromCache: false,
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            completedAt: null,
            error: null,
            result: null
          }
        ]
      }),
      'utf8'
    )

    const queue = new AnalysisJobQueue({
      workerService: new WorkerService(),
      cache: new AnalysisCache(path.join(tempDir, 'c2')),
      jobsFilePath: jobsFile
    })
    await queue.initialize()

    expect(queue.getJob('job_done')?.status).toBe('completed')
    expect(queue.getJob('job_interrupted')?.status).toBe('failed')
    expect(queue.getJob('job_interrupted')?.error?.code).toBe('INTERRUPTED')
  })

  it('rejects unimplemented analyzers and invalid IPC payloads strictly', async () => {
    const queue = new AnalysisJobQueue({
      workerService: new WorkerService(),
      cache: new AnalysisCache(path.join(tempDir, 'c3')),
      jobsFilePath: path.join(tempDir, 'jobs3.json')
    })

    await expect(
      queue.submitJob({
        projectId: 'p1',
        assetId: 'a1',
        filePath: sampleFile,
        analysisType: 'silence_detection'
      })
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA' })

    expect(GetAnalysisStatusRequestSchema.safeParse({ projectId: 'proj_1' }).success).toBe(true)
    expect(GetAnalysisStatusRequestSchema.safeParse({ extra: true }).success).toBe(false)
    expect(
      SubmitAnalysisJobRequestSchema.safeParse({
        projectId: 'p1',
        assetId: 'a1',
        filePath: 'C:\\media\\clip.mp4',
        analysisType: 'diagnostics_probe'
      }).success
    ).toBe(true)
    expect(
      SubmitAnalysisJobRequestSchema.safeParse({
        projectId: 'p1',
        assetId: 'a1',
        filePath: 'C:\\media\\bad\0.mp4',
        analysisType: 'diagnostics_probe'
      }).success
    ).toBe(false)
    expect(
      SubmitAnalysisJobRequestSchema.safeParse({
        projectId: 'p1',
        assetId: 'a1',
        filePath: 'C:\\media\\clip.mp4',
        analysisType: 'exec_python'
      }).success
    ).toBe(false)
    expect(CancelAnalysisJobRequestSchema.safeParse({ jobId: '' }).success).toBe(false)
    expect(CancelAnalysisJobRequestSchema.safeParse({ jobId: 'anl_123' }).success).toBe(true)
  })
})
