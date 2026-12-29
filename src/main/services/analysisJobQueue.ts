import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  ANALYSIS_JOBS_SCHEMA_VERSION,
  ANALYSIS_PROVIDER_CONTRACTS,
  AnalysisJobsFileSchema,
  MEDIA_INTELLIGENCE_DATASET_SCHEMA_VERSION,
  MediaIntelligenceDatasetSchema,
  isActiveJobState,
  validateAudioIntervals,
  validateSceneBoundaries,
  validateVisualFrameSamples,
  type AnalysisJob,
  type AnalysisType,
  type AnalyzerOverview,
  type AssetIntelligenceOverview,
  type AudioAnalysisResult,
  type MediaIntelligenceDataset,
  type SceneBoundaryRef,
  type SceneDetectionResult,
  type TranscriptionResult,
  type VisualAnalysisResult,
  type WhisperModelSize
} from '@shared/analysis'
import { validateTranscriptSegments } from '@shared/transcript'
import { getMediaFileName } from '@shared/media'
import { AnalysisCache, computeFileIdentity } from './analysisCache'
import { IpcAppError, atomicWriteJson, normalizeAbsolutePath } from './fileUtils'
import { logger } from './logger'
import { analyzeMediaFile, probeAudioStreams, probeDetailedMediaMetadata } from './mediaAnalysis'
import { buildAudioPreparationSegments, computeDatasetFingerprint } from './mediaDataset'
import type { WhisperModelService } from './whisperModelService'
import { WorkerProtocolError, type WorkerService } from './workerService'

const MAX_PERSISTED_JOBS = 100
const SCENE_DETECTION_IDLE_TIMEOUT_MS = 3 * 60 * 1000 // 3 min stall watchdog (resets on real progress)

export function computeOperationTimeouts(
  analysisType: AnalysisType,
  durationUs: number
): { timeoutMs?: number; idleTimeoutMs?: number } {
  const durationSec = Math.max(0, durationUs / 1_000_000)
  if (analysisType === 'scene_detection') {
    // Hard ceiling scales with real media duration (min 15 min, max 4 hr), while idleTimeoutMs catches hangs fast.
    const scaledMs = Math.ceil(durationSec * 4) * 1000
    return {
      timeoutMs: Math.max(15 * 60 * 1000, Math.min(4 * 60 * 60 * 1000, scaledMs)),
      idleTimeoutMs: SCENE_DETECTION_IDLE_TIMEOUT_MS
    }
  }
  if (analysisType === 'transcription') {
    const scaledMs = Math.ceil(durationSec * 6) * 1000
    return {
      timeoutMs: Math.max(30 * 60 * 1000, Math.min(6 * 60 * 60 * 1000, scaledMs)),
      idleTimeoutMs: 5 * 60 * 1000
    }
  }
  if (analysisType === 'audio_analysis') {
    const scaledMs = Math.ceil(durationSec * 2) * 1000
    return {
      timeoutMs: Math.max(10 * 60 * 1000, Math.min(2 * 60 * 60 * 1000, scaledMs)),
      idleTimeoutMs: 2 * 60 * 1000
    }
  }
  if (analysisType === 'visual_analysis') {
    const scaledMs = Math.ceil(durationSec * 2) * 1000
    return {
      timeoutMs: Math.max(10 * 60 * 1000, Math.min(2 * 60 * 60 * 1000, scaledMs)),
      idleTimeoutMs: 2 * 60 * 1000
    }
  }
  return {}
}

interface QueuedJobInternal {
  job: AnalysisJob
  filePath: string
  requestId: string
  cancelledBeforeStart: boolean
}

export interface AnalysisJobQueueOptions {
  workerService: WorkerService
  cache: AnalysisCache
  jobsFilePath: string
  whisperModelService?: WhisperModelService
  maxConcurrency?: number
  ffmpegPath?: string
  ffprobePath?: string
  onJobUpdated?: (job: AnalysisJob) => void
}

/**
 * Bounded, persistent analysis job queue coordinating FFprobe validation,
 * cache lookup/storage, duplicate prevention, worker execution, cancellation,
 * and safe recovery of interrupted jobs across restarts.
 */
export class AnalysisJobQueue {
  private readonly workerService: WorkerService
  private readonly cache: AnalysisCache
  private readonly jobsFilePath: string
  private readonly whisperModelService?: WhisperModelService
  private readonly maxConcurrency: number
  private readonly ffmpegPath: string
  private readonly ffprobePath: string
  private readonly onJobUpdated?: (job: AnalysisJob) => void

  private jobs = new Map<string, AnalysisJob>()
  private queue: QueuedJobInternal[] = []
  private active = new Map<string, QueuedJobInternal>()
  private loaded = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private persistChain: Promise<void> = Promise.resolve()

  constructor(options: AnalysisJobQueueOptions) {
    this.workerService = options.workerService
    this.cache = options.cache
    this.jobsFilePath = normalizeAbsolutePath(options.jobsFilePath)
    this.whisperModelService = options.whisperModelService
    this.maxConcurrency = Math.max(1, Math.min(4, options.maxConcurrency ?? 1))
    this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg'
    this.ffprobePath = options.ffprobePath ?? 'ffprobe'
    this.onJobUpdated = options.onJobUpdated
  }

  async initialize(): Promise<void> {
    if (this.loaded) return
    this.loaded = true

    try {
      const content = await fs.readFile(this.jobsFilePath, 'utf8')
      const raw: unknown = JSON.parse(content)
      const parsed = AnalysisJobsFileSchema.safeParse(raw)
      if (!parsed.success) {
        logger.warn('analysis-queue', 'Persisted jobs store invalid; starting empty')
        return
      }

      let recoveredCount = 0
      const nowIso = new Date().toISOString()
      for (const job of parsed.data.jobs.slice(-MAX_PERSISTED_JOBS)) {
        if (isActiveJobState(job.status)) {
          recoveredCount += 1
          this.jobs.set(job.jobId, {
            ...job,
            status: 'failed',
            stage: 'interrupted',
            message: 'Interrupted by previous application shutdown.',
            error: {
              code: 'INTERRUPTED',
              message: 'Analysis job was interrupted when ReelX closed.'
            },
            updatedAt: nowIso,
            completedAt: nowIso
          })
        } else {
          this.jobs.set(job.jobId, job)
        }
      }

      if (recoveredCount > 0) {
        logger.warn('analysis-queue', 'Marked interrupted analysis jobs as failed', {
          count: recoveredCount
        })
        await this.persistNow()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.warn('analysis-queue', 'Failed to read persisted jobs store')
      }
    }
  }

  listJobs(projectId?: string): AnalysisJob[] {
    const items = Array.from(this.jobs.values())
    const filtered = projectId ? items.filter((j) => j.projectId === projectId) : items
    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  getJob(jobId: string): AnalysisJob | null {
    return this.jobs.get(jobId) ?? null
  }

  /**
   * Builds the unified M13 asset-level Media Intelligence overview for Visual, Speech, and Audio.
   * Derives accurate statuses (including 'stale' when source file changed or cache artifacts vanished)
   * without running any analyzer or modifying any persisted data.
   */
  async getAssetIntelligenceOverview(
    projectId: string,
    assetId: string,
    filePath: string
  ): Promise<AssetIntelligenceOverview> {
    await this.initialize()

    let sourceAvailable = false
    let currentIdentity: Awaited<ReturnType<typeof computeFileIdentity>> | null = null
    try {
      currentIdentity = await computeFileIdentity(filePath)
      sourceAvailable = true
    } catch {
      sourceAvailable = false
    }

    const evaluateAnalyzer = async (
      analysisType: 'scene_detection' | 'transcription' | 'audio_analysis'
    ): Promise<AnalyzerOverview> => {
      const matching = Array.from(this.jobs.values())
        .filter(
          (j) =>
            j.projectId === projectId &&
            j.assetId === assetId &&
            j.analysisType === analysisType
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

      const active = matching.find((j) => isActiveJobState(j.status))
      const job = active ?? matching[0] ?? null

      if (!job) {
        return {
          analysisType,
          status: 'not_started',
          statusReason: null,
          fromCache: false,
          job: null,
          analyzerVersion: ANALYSIS_PROVIDER_CONTRACTS[analysisType].version,
          progress: 0,
          updatedAt: null
        }
      }

      // Active jobs report live queue/processing state directly.
      if (isActiveJobState(job.status)) {
        return {
          analysisType,
          status: job.status,
          statusReason: job.message,
          fromCache: false,
          job,
          analyzerVersion: job.analyzerVersion,
          progress: job.progress,
          updatedAt: job.updatedAt
        }
      }

      // Non-completed jobs never display stale in-progress bars.
      if (job.status !== 'completed') {
        return {
          analysisType,
          status: job.status,
          statusReason: job.error?.message ?? job.message,
          fromCache: false,
          job: { ...job, progress: job.status === 'cancelled' ? job.progress : 0 },
          analyzerVersion: job.analyzerVersion,
          progress: 0,
          updatedAt: job.updatedAt
        }
      }

      // Validate completed result schema defensively.
      const contract = ANALYSIS_PROVIDER_CONTRACTS[analysisType]
      const parsedResult = contract.resultSchema.safeParse(job.result)
      if (!parsedResult.success) {
        return {
          analysisType,
          status: 'failed',
          statusReason: 'Stored analysis result failed schema validation.',
          fromCache: false,
          job,
          analyzerVersion: job.analyzerVersion,
          progress: 0,
          updatedAt: job.updatedAt
        }
      }

      if (!sourceAvailable || !currentIdentity) {
        return {
          analysisType,
          status: 'stale',
          statusReason: 'Source media file is missing or inaccessible on disk.',
          fromCache: job.fromCache,
          job,
          analyzerVersion: job.analyzerVersion,
          progress: 100,
          updatedAt: job.updatedAt
        }
      }

      // Check analyzer version drift and underlying cache entry identity.
      if (job.analyzerVersion !== contract.version) {
        return {
          analysisType,
          status: 'stale',
          statusReason: `Analyzer upgraded from v${job.analyzerVersion} to v${contract.version}.`,
          fromCache: job.fromCache,
          job,
          analyzerVersion: job.analyzerVersion,
          progress: 100,
          updatedAt: job.updatedAt
        }
      }

      if (job.cacheKey) {
        const entry = await this.cache.inspectEntry(job.cacheKey)
        if (!entry) {
          return {
            analysisType,
            status: 'stale',
            statusReason: 'Cached result was cleared or corrupted; re-run to refresh.',
            fromCache: job.fromCache,
            job,
            analyzerVersion: job.analyzerVersion,
            progress: 100,
            updatedAt: job.updatedAt
          }
        }
        if (
          entry.fileIdentity.sizeBytes !== currentIdentity.sizeBytes ||
          entry.fileIdentity.mtimeMs !== currentIdentity.mtimeMs ||
          entry.fileIdentity.fingerprint !== currentIdentity.fingerprint
        ) {
          return {
            analysisType,
            status: 'stale',
            statusReason: 'Source media changed since last analysis.',
            fromCache: job.fromCache,
            job,
            analyzerVersion: job.analyzerVersion,
            progress: 100,
            updatedAt: job.updatedAt
          }
        }
      }

      // Extra artifact check for scene detection keyframes.
      if (analysisType === 'scene_detection') {
        const sceneRes = parsedResult.data as SceneDetectionResult
        if (sceneRes.keyframeDirKey) {
          const okKf = await this.cache.verifyKeyframes(
            sceneRes.keyframeDirKey,
            sceneRes.scenes.map((s) => s.keyframeFileName)
          )
          if (!okKf) {
            return {
              analysisType,
              status: 'stale',
              statusReason: 'One or more cached keyframe images are missing or corrupt.',
              fromCache: job.fromCache,
              job,
              analyzerVersion: job.analyzerVersion,
              progress: 100,
              updatedAt: job.updatedAt
            }
          }
        }
      }

      return {
        analysisType,
        status: 'completed',
        statusReason: job.fromCache ? 'Loaded from local cache.' : 'Analysis up to date.',
        fromCache: true,
        job,
        analyzerVersion: job.analyzerVersion,
        progress: 100,
        updatedAt: job.updatedAt
      }
    }

    const [visual, speech, audio] = await Promise.all([
      evaluateAnalyzer('scene_detection'),
      evaluateAnalyzer('transcription'),
      evaluateAnalyzer('audio_analysis')
    ])

    return {
      projectId,
      assetId,
      sourceAvailable,
      checkedAt: new Date().toISOString(),
      visual,
      speech,
      audio
    }
  }

  /**
   * Evaluates status & freshness of a single analyzer job against disk identity and cache artifacts.
   */
  private async evaluateSingleAnalyzer(
    projectId: string,
    assetId: string,
    analysisType: 'scene_detection' | 'visual_analysis' | 'transcription' | 'audio_analysis',
    sourceAvailable: boolean,
    currentIdentity: Awaited<ReturnType<typeof computeFileIdentity>> | null
  ): Promise<{
    status:
      | 'not_started'
      | 'queued'
      | 'preparing'
      | 'processing'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'stale'
    job: AnalysisJob | null
    analyzerVersion: string | null
  }> {
    const matching = Array.from(this.jobs.values())
      .filter(
        (j) =>
          j.projectId === projectId &&
          j.assetId === assetId &&
          j.analysisType === analysisType
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    const active = matching.find((j) => isActiveJobState(j.status))
    const job = active ?? matching[0] ?? null
    const contract = ANALYSIS_PROVIDER_CONTRACTS[analysisType]

    if (!job) {
      return { status: 'not_started', job: null, analyzerVersion: contract.version }
    }
    if (isActiveJobState(job.status)) {
      return { status: job.status, job, analyzerVersion: job.analyzerVersion }
    }
    if (job.status !== 'completed') {
      return { status: job.status, job, analyzerVersion: job.analyzerVersion }
    }
    const parsedResult = contract.resultSchema.safeParse(job.result)
    if (!parsedResult.success) {
      return { status: 'failed', job, analyzerVersion: job.analyzerVersion }
    }
    if (!sourceAvailable || !currentIdentity) {
      return { status: 'stale', job, analyzerVersion: job.analyzerVersion }
    }
    if (job.analyzerVersion !== contract.version) {
      return { status: 'stale', job, analyzerVersion: job.analyzerVersion }
    }
    if (job.cacheKey) {
      const entry = await this.cache.inspectEntry(job.cacheKey)
      if (
        !entry ||
        entry.fileIdentity.sizeBytes !== currentIdentity.sizeBytes ||
        entry.fileIdentity.mtimeMs !== currentIdentity.mtimeMs ||
        entry.fileIdentity.fingerprint !== currentIdentity.fingerprint
      ) {
        return { status: 'stale', job, analyzerVersion: job.analyzerVersion }
      }
    }
    if (analysisType === 'scene_detection') {
      const sceneRes = parsedResult.data as SceneDetectionResult
      if (
        sceneRes.keyframeDirKey &&
        !(await this.cache.verifyKeyframes(
          sceneRes.keyframeDirKey,
          sceneRes.scenes.map((s) => s.keyframeFileName)
        ))
      ) {
        return { status: 'stale', job, analyzerVersion: job.analyzerVersion }
      }
    } else if (analysisType === 'visual_analysis') {
      const visRes = parsedResult.data as VisualAnalysisResult
      if (
        visRes.frameDirKey &&
        !(await this.cache.verifyKeyframes(
          visRes.frameDirKey,
          visRes.frames.map((f) => f.fileName)
        ))
      ) {
        return { status: 'stale', job, analyzerVersion: job.analyzerVersion }
      }
    }
    return { status: 'completed', job, analyzerVersion: job.analyzerVersion }
  }

  /**
   * Assembles the versioned M19.1 MediaIntelligenceDataset combining rich FFprobe metadata
   * (rotation, display resolution, DAR/SAR, all streams), cached scene boundaries,
   * deduplicated visual frame samples, and timestamped audio analysis segments.
   * Never modifies `.reelx.json` or duplicates existing analyzer storage.
   */
  async buildMediaIntelligenceDataset(params: {
    projectId: string
    assetId: string
    filePath: string
    audioSegmentDurationMs?: number
  }): Promise<MediaIntelligenceDataset> {
    await this.initialize()

    const normalizedPath = normalizeAbsolutePath(params.filePath)
    const audioSegmentDurationMs = Math.max(
      1000,
      Math.min(120_000, Math.round(params.audioSegmentDurationMs ?? 15_000))
    )

    let sourceAvailable = false
    let currentIdentity: Awaited<ReturnType<typeof computeFileIdentity>> | null = null
    try {
      currentIdentity = await computeFileIdentity(normalizedPath)
      sourceAvailable = true
    } catch {
      sourceAvailable = false
    }

    const metadata = sourceAvailable
      ? await probeDetailedMediaMetadata(normalizedPath, { ffprobePath: this.ffprobePath }).catch(
          () => null
        )
      : null

    const [scenesEval, visualEval, speechEval, audioEval] = await Promise.all([
      this.evaluateSingleAnalyzer(
        params.projectId,
        params.assetId,
        'scene_detection',
        sourceAvailable,
        currentIdentity
      ),
      this.evaluateSingleAnalyzer(
        params.projectId,
        params.assetId,
        'visual_analysis',
        sourceAvailable,
        currentIdentity
      ),
      this.evaluateSingleAnalyzer(
        params.projectId,
        params.assetId,
        'transcription',
        sourceAvailable,
        currentIdentity
      ),
      this.evaluateSingleAnalyzer(
        params.projectId,
        params.assetId,
        'audio_analysis',
        sourceAvailable,
        currentIdentity
      )
    ])

    const sceneRes =
      scenesEval.status === 'completed'
        ? ((scenesEval.job?.result as SceneDetectionResult | null) ?? null)
        : null
    const visualRes =
      visualEval.status === 'completed'
        ? ((visualEval.job?.result as VisualAnalysisResult | null) ?? null)
        : null
    const speechRes =
      speechEval.status === 'completed'
        ? ((speechEval.job?.result as TranscriptionResult | null) ?? null)
        : null
    const audioRes =
      audioEval.status === 'completed'
        ? ((audioEval.job?.result as AudioAnalysisResult | null) ?? null)
        : null

    const sceneBoundaries: SceneBoundaryRef[] = sceneRes
      ? sceneRes.scenes.map((s) => ({
          sceneId: s.sceneId,
          startUs: s.startUs,
          endUs: s.endUs
        }))
      : []

    const hasAudio = Boolean(metadata && metadata.audioStreams.length > 0)
    const primaryStreamIndex = hasAudio ? (metadata!.audioStreams[0]?.audioIndex ?? 0) : null
    const durationUs = metadata?.durationUs ?? 0
    const audioSegments =
      hasAudio && primaryStreamIndex !== null && durationUs > 0
        ? buildAudioPreparationSegments({
            durationUs,
            audioStreamIndex: primaryStreamIndex,
            segmentDurationMs: audioSegmentDurationMs,
            silenceIntervals: audioRes?.silenceIntervals
          })
        : []

    const visualReady =
      metadata?.mediaType === 'audio' ? true : visualEval.status === 'completed'
    const audioReady = !hasAudio || audioEval.status === 'completed'
    const overallReady = sourceAvailable && visualReady && audioReady

    const datasetFingerprint = computeDatasetFingerprint({
      projectId: params.projectId,
      assetId: params.assetId,
      sourceAvailable,
      durationUs,
      scenesKey: scenesEval.status === 'completed' ? (scenesEval.job?.cacheKey ?? null) : null,
      scenesVersion: scenesEval.analyzerVersion,
      visualKey: visualEval.status === 'completed' ? (visualEval.job?.cacheKey ?? null) : null,
      visualVersion: visualEval.analyzerVersion,
      speechKey: speechEval.status === 'completed' ? (speechEval.job?.cacheKey ?? null) : null,
      speechVersion: speechEval.analyzerVersion,
      audioKey: audioEval.status === 'completed' ? (audioEval.job?.cacheKey ?? null) : null,
      audioVersion: audioEval.analyzerVersion,
      audioSegmentDurationMs
    })

    return MediaIntelligenceDatasetSchema.parse({
      schemaVersion: MEDIA_INTELLIGENCE_DATASET_SCHEMA_VERSION,
      projectId: params.projectId,
      assetId: params.assetId,
      generatedAt: new Date().toISOString(),
      datasetFingerprint,
      sourceAvailable,
      metadata,
      status: {
        scenes: scenesEval.status,
        visual: visualEval.status,
        speech: speechEval.status,
        audio: audioEval.status,
        overallReady
      },
      sceneBoundaries,
      sceneDetectionRef: {
        cacheKey: sceneRes ? (scenesEval.job?.cacheKey ?? null) : null,
        analyzerVersion: sceneRes ? scenesEval.analyzerVersion : null,
        sceneCount: sceneRes?.scenes.length ?? 0
      },
      visualAnalysisRef: {
        cacheKey: visualRes ? (visualEval.job?.cacheKey ?? null) : null,
        analyzerVersion: visualRes ? visualEval.analyzerVersion : null,
        frameDirKey: visualRes?.frameDirKey ?? null,
        candidateCount: visualRes?.candidateCount ?? 0,
        dedupedCount: visualRes?.dedupedCount ?? 0,
        extractedCount: visualRes?.extractedCount ?? 0
      },
      sampledFrames: visualRes?.frames ?? [],
      audioPrep: {
        hasAudio,
        primaryStreamIndex,
        segmentDurationMs: audioSegmentDurationMs,
        segments: audioSegments,
        audioAnalysisCacheKey: audioRes ? (audioEval.job?.cacheKey ?? null) : null,
        audioAnalysisVersion: audioRes ? audioEval.analyzerVersion : null,
        transcriptionCacheKey: speechRes ? (speechEval.job?.cacheKey ?? null) : null,
        transcriptionVersion: speechRes ? speechEval.analyzerVersion : null,
        silenceIntervalCount: audioRes?.silenceIntervals.length ?? 0,
        transcriptSegmentCount: speechRes?.segments.length ?? 0,
        metricsSummary: audioRes?.metrics ?? null
      }
    })
  }

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistChain = this.persistChain.then(() => this.persistNow())
    }, 150)
  }

  private async persistNow(): Promise<void> {
    try {
      const sorted = Array.from(this.jobs.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_PERSISTED_JOBS)

      await fs.mkdir(path.dirname(this.jobsFilePath), { recursive: true })
      await atomicWriteJson(this.jobsFilePath, {
        schemaVersion: ANALYSIS_JOBS_SCHEMA_VERSION,
        jobs: sorted
      })
    } catch (error) {
      logger.warn('analysis-queue', 'Failed to persist jobs metadata', {
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private updateJob(job: AnalysisJob, patch: Partial<AnalysisJob>): AnalysisJob {
    const next: AnalysisJob = {
      ...job,
      ...patch,
      updatedAt: new Date().toISOString()
    }
    this.jobs.set(next.jobId, next)
    this.onJobUpdated?.(next)
    this.schedulePersist()
    return next
  }

  async submitJob(params: {
    projectId: string
    assetId: string
    filePath: string
    analysisType: AnalysisType
    settings?: Record<string, unknown>
  }): Promise<{ job: AnalysisJob; deduplicated: boolean }> {
    await this.initialize()

    const contract = ANALYSIS_PROVIDER_CONTRACTS[params.analysisType]
    if (!contract) {
      throw new IpcAppError('INVALID_PAYLOAD', `Unknown analysis type: ${params.analysisType}`)
    }
    if (!contract.implemented) {
      throw new IpcAppError(
        'UNSUPPORTED_MEDIA',
        `"${contract.label}" contract is defined for Phase 2, but is not implemented in M9.`
      )
    }

    const parsedConfig = contract.configSchema.safeParse(params.settings ?? {})
    if (!parsedConfig.success) {
      throw new IpcAppError('INVALID_PAYLOAD', 'Analysis settings failed validation.')
    }
    const settings = parsedConfig.data as Record<string, unknown>

    // Prevent duplicate active jobs for the same asset + analysis type.
    for (const existing of this.jobs.values()) {
      if (
        existing.projectId === params.projectId &&
        existing.assetId === params.assetId &&
        existing.analysisType === params.analysisType &&
        isActiveJobState(existing.status)
      ) {
        return { job: existing, deduplicated: true }
      }
    }

    const normalizedPath = normalizeAbsolutePath(params.filePath)
    const nowIso = new Date().toISOString()
    const job: AnalysisJob = {
      jobId: `anl_${nanoid(12)}`,
      projectId: params.projectId,
      assetId: params.assetId,
      fileName: getMediaFileName(normalizedPath),
      mediaType: 'video', // Replaced during FFprobe validation in preparing stage.
      analysisType: params.analysisType,
      analyzerId: contract.analyzerId,
      analyzerVersion: contract.version,
      settings,
      status: 'queued',
      progress: 0,
      stage: 'queued',
      message: 'Waiting in analysis queue.',
      cacheKey: null,
      fromCache: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      completedAt: null,
      error: null,
      result: null
    }

    this.jobs.set(job.jobId, job)
    this.onJobUpdated?.(job)
    this.schedulePersist()

    const internal: QueuedJobInternal = {
      job,
      filePath: normalizedPath,
      requestId: `req_${nanoid(12)}`,
      cancelledBeforeStart: false
    }

    this.queue.push(internal)
    this.pumpQueue()

    return { job, deduplicated: false }
  }

  cancelJob(jobId: string): boolean {
    const existing = this.jobs.get(jobId)
    if (!existing || !isActiveJobState(existing.status)) {
      return false
    }

    // Check queued (not started yet).
    const queueIndex = this.queue.findIndex((item) => item.job.jobId === jobId)
    if (queueIndex !== -1) {
      const [removed] = this.queue.splice(queueIndex, 1)
      if (removed) {
        removed.cancelledBeforeStart = true
        const nowIso = new Date().toISOString()
        this.updateJob(removed.job, {
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled before processing started.',
          completedAt: nowIso
        })
      }
      return true
    }

    // Check active running job.
    const activeItem = this.active.get(jobId)
    if (activeItem) {
      activeItem.cancelledBeforeStart = true
      this.workerService.sendCancelFrame(activeItem.requestId)
      this.updateJob(activeItem.job, {
        message: 'Cancellation requested…'
      })
      return true
    }

    return false
  }

  private pumpQueue(): void {
    while (this.active.size < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()
      if (!next) return
      if (next.cancelledBeforeStart) continue

      this.active.set(next.job.jobId, next)
      void this.executeItem(next).finally(() => {
        this.active.delete(next.job.jobId)
        this.pumpQueue()
      })
    }
  }

  private async executeItem(item: QueuedJobInternal): Promise<void> {
    const contract = ANALYSIS_PROVIDER_CONTRACTS[item.job.analysisType]
    const startedAt = new Date().toISOString()
    let current = this.updateJob(item.job, {
      status: 'preparing',
      stage: 'validating',
      message: 'Validating media file with FFprobe…',
      startedAt,
      progress: 0
    })

    try {
      const jobStartMs = Date.now()
      // 1. Validate source media file exists, is readable, and passes FFprobe.
      const probeStartMs = Date.now()
      const probed = await analyzeMediaFile(item.filePath, {
        ffprobePath: this.ffprobePath
      })
      const probeMs = Date.now() - probeStartMs

      if (!contract.supportedMediaTypes.includes(probed.mediaType)) {
        throw new IpcAppError(
          'UNSUPPORTED_MEDIA',
          `"${contract.label}" does not support ${probed.mediaType} assets.`
        )
      }

      const isTranscription = item.job.analysisType === 'transcription'
      const isAudioAnalysis = item.job.analysisType === 'audio_analysis'
      let selectedAudioMeta: { sampleRate: number | null; channels: number | null; codecName: string | null } | null = null
      if (isTranscription || isAudioAnalysis) {
        const audioStreams = await probeAudioStreams(probed.path, {
          ffprobePath: this.ffprobePath
        })
        if (audioStreams.length === 0) {
          throw new IpcAppError(
            'UNSUPPORTED_MEDIA',
            'This media file does not contain any audio stream to analyze.'
          )
        }
        const requestedStream = Number(item.job.settings['audioStreamIndex'] ?? 0)
        if (!Number.isInteger(requestedStream) || requestedStream < 0 || requestedStream >= audioStreams.length) {
          throw new IpcAppError(
            'INVALID_PAYLOAD',
            `Selected audio stream #${requestedStream} does not exist (found ${audioStreams.length} stream(s)).`
          )
        }
        const matched = audioStreams[requestedStream]
        if (matched) {
          selectedAudioMeta = {
            sampleRate: matched.sampleRate,
            channels: matched.channels,
            codecName: matched.codecName
          }
        }
      }

      if (item.cancelledBeforeStart) {
        this.updateJob(current, {
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled before analysis started.',
          mediaType: probed.mediaType,
          completedAt: new Date().toISOString()
        })
        return
      }

      current = this.updateJob(current, {
        mediaType: probed.mediaType,
        stage: 'checking-cache',
        message: 'Checking local analysis cache…'
      })

      // 2. Fast fingerprint & cache lookup (does NOT start Python worker on cache hit!).
      const isSceneDetection = current.analysisType === 'scene_detection'
      const isVisualAnalysis = current.analysisType === 'visual_analysis'
      const cacheLookupStartMs = Date.now()
      const fileIdentity = await computeFileIdentity(probed.path)
      // Include cached scene boundaries identity in effective settings for scene-aware visual_analysis
      // so re-running scene detection automatically invalidates stale scene-aware frame sampling.
      let cachedSceneBoundaries: SceneBoundaryRef[] = []
      let effectiveSettingsForCache: Record<string, unknown> = { ...item.job.settings }
      if (isVisualAnalysis && item.job.settings['strategy'] !== 'interval') {
        const scenesEval = await this.evaluateSingleAnalyzer(
          current.projectId,
          current.assetId,
          'scene_detection',
          true,
          fileIdentity
        )
        if (scenesEval.status === 'completed') {
          const sRes = scenesEval.job?.result as SceneDetectionResult | null
          if (sRes && sRes.scenes.length > 0) {
            cachedSceneBoundaries = sRes.scenes.map((s) => ({
              sceneId: s.sceneId,
              startUs: s.startUs,
              endUs: s.endUs
            }))
            effectiveSettingsForCache = {
              ...item.job.settings,
              __sceneCacheKey: scenesEval.job?.cacheKey ?? null
            }
          }
        }
      }

      const cacheLookup = await this.cache.lookup({
        fileIdentity,
        analysisType: item.job.analysisType,
        analyzerId: contract.analyzerId,
        analyzerVersion: contract.version,
        settings: effectiveSettingsForCache
      })
      const cacheLookupMs = Date.now() - cacheLookupStartMs

      if (cacheLookup.entry) {
        const validatedCached = contract.resultSchema.safeParse(cacheLookup.entry.result)
        let cacheUsable = validatedCached.success
        if (cacheUsable && isSceneDetection) {
          const sceneRes = validatedCached.data as SceneDetectionResult
          const bounds = validateSceneBoundaries(sceneRes.scenes, sceneRes.sourceDurationUs)
          if (!bounds.valid) {
            cacheUsable = false
          } else if (sceneRes.keyframeDirKey) {
            cacheUsable = await this.cache.verifyKeyframes(
              sceneRes.keyframeDirKey,
              sceneRes.scenes.map((s) => s.keyframeFileName)
            )
          }
        } else if (cacheUsable && isVisualAnalysis) {
          const visRes = validatedCached.data as VisualAnalysisResult
          const validFrames = validateVisualFrameSamples(visRes.frames, visRes.sourceDurationUs)
          if (!validFrames.valid) {
            cacheUsable = false
          } else if (visRes.frameDirKey) {
            cacheUsable = await this.cache.verifyKeyframes(
              visRes.frameDirKey,
              visRes.frames.map((f) => f.fileName)
            )
          }
        } else if (cacheUsable && isTranscription) {
          const txRes = validatedCached.data as TranscriptionResult
          cacheUsable = validateTranscriptSegments(txRes.segments, txRes.sourceDurationUs).valid
        } else if (cacheUsable && isAudioAnalysis) {
          const audRes = validatedCached.data as AudioAnalysisResult
          cacheUsable =
            validateAudioIntervals(audRes.silenceIntervals, audRes.durationUs).valid &&
            validateAudioIntervals(audRes.lowVolumeIntervals, audRes.durationUs).valid
        }
        if (cacheUsable && validatedCached.success) {
          this.updateJob(current, {
            status: 'completed',
            stage: 'cached',
            progress: 100,
            message: 'Loaded valid result from local cache.',
            cacheKey: cacheLookup.cacheKey,
            fromCache: true,
            result: validatedCached.data,
            completedAt: new Date().toISOString()
          })
          logger.info('analysis-queue', 'Analysis cache hit', {
            jobId: current.jobId,
            analysisType: current.analysisType
          })
          return
        }
        logger.warn('analysis-queue', 'Invalidating stale or incomplete analysis cache entry', {
          jobId: current.jobId,
          analysisType: current.analysisType
        })
        await this.cache.invalidate(cacheLookup.cacheKey)
      }

      current = this.updateJob(current, {
        status: 'processing',
        stage: 'starting-worker',
        message: 'Starting local Python analysis worker…',
        cacheKey: cacheLookup.cacheKey
      })

      if (item.cancelledBeforeStart) {
        this.updateJob(current, {
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled before worker execution.',
          completedAt: new Date().toISOString()
        })
        return
      }

      // 3. Execute analysis on Python worker with real progress forwarding.
      let modelPath: string | undefined
      if (isTranscription) {
        if (!this.whisperModelService) {
          throw new IpcAppError(
            'TOOL_UNAVAILABLE',
            'Whisper model service is not configured.'
          )
        }
        const modelSize = String(current.settings['modelSize'] ?? 'base') as WhisperModelSize
        modelPath = await this.whisperModelService.requireValidModelPath(modelSize)
      }

      const keyframeOutputDir =
        isSceneDetection || isVisualAnalysis
          ? this.cache.getKeyframeDir(cacheLookup.cacheKey)
          : undefined
      const timeouts = computeOperationTimeouts(current.analysisType, probed.durationUs)
      const workerStartMs = Date.now()
      const rawResult = await this.workerService.runAnalysisJob({
        requestId: item.requestId,
        jobId: current.jobId,
        analysisType: current.analysisType,
        filePath: probed.path,
        mediaType: probed.mediaType,
        durationUs: probed.durationUs,
        fpsNumerator: probed.fpsNumerator,
        fpsDenominator: probed.fpsDenominator,
        keyframeOutputDir,
        keyframeDirKey: isSceneDetection || isVisualAnalysis ? cacheLookup.cacheKey : undefined,
        sceneBoundaries: isVisualAnalysis ? cachedSceneBoundaries : undefined,
        modelPath,
        ffmpegPath: this.ffmpegPath,
        ffprobePath: this.ffprobePath,
        audioSampleRate: selectedAudioMeta?.sampleRate,
        audioChannels: selectedAudioMeta?.channels,
        audioCodecName: selectedAudioMeta?.codecName,
        settings: current.settings,
        timeoutMs: timeouts.timeoutMs,
        idleTimeoutMs: timeouts.idleTimeoutMs,
        onProgress: (evt) => {
          current = this.updateJob(current, {
            status: 'processing',
            stage: evt.stage,
            progress: evt.percent,
            message: evt.message ?? current.message
          })
        }
      })
      const workerMs = Date.now() - workerStartMs

      if (item.cancelledBeforeStart) {
        this.updateJob(current, {
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled by user.',
          completedAt: new Date().toISOString()
        })
        return
      }

      const validatedResult = contract.resultSchema.safeParse(rawResult)
      if (!validatedResult.success) {
        throw new WorkerProtocolError(
          'INVALID_RESULT',
          'Worker returned a result that failed contract schema validation.'
        )
      }

      if (isSceneDetection) {
        const sceneRes = validatedResult.data as SceneDetectionResult
        const bounds = validateSceneBoundaries(sceneRes.scenes, sceneRes.sourceDurationUs)
        if (!bounds.valid) {
          throw new WorkerProtocolError('INVALID_RESULT', bounds.reason)
        }
      } else if (isVisualAnalysis) {
        const visRes = validatedResult.data as VisualAnalysisResult
        const validFrames = validateVisualFrameSamples(visRes.frames, visRes.sourceDurationUs)
        if (!validFrames.valid) {
          throw new WorkerProtocolError('INVALID_RESULT', validFrames.reason)
        }
      } else if (isTranscription) {
        const txRes = validatedResult.data as TranscriptionResult
        const validTx = validateTranscriptSegments(txRes.segments, txRes.sourceDurationUs)
        if (!validTx.valid) {
          throw new WorkerProtocolError('INVALID_RESULT', validTx.reason)
        }
      } else if (isAudioAnalysis) {
        const audRes = validatedResult.data as AudioAnalysisResult
        const validSil = validateAudioIntervals(audRes.silenceIntervals, audRes.durationUs)
        if (!validSil.valid) {
          throw new WorkerProtocolError('INVALID_RESULT', validSil.reason)
        }
        const validLow = validateAudioIntervals(audRes.lowVolumeIntervals, audRes.durationUs)
        if (!validLow.valid) {
          throw new WorkerProtocolError('INVALID_RESULT', validLow.reason)
        }
      }

      // 4. Persist validated result atomically in local cache.
      const cacheWriteStartMs = Date.now()
      await this.cache.store({
        cacheKey: cacheLookup.cacheKey,
        fileIdentity,
        analysisType: current.analysisType,
        analyzerId: contract.analyzerId,
        analyzerVersion: contract.version,
        settings: effectiveSettingsForCache,
        result: validatedResult.data
      })
      const cacheWriteMs = Date.now() - cacheWriteStartMs

      this.updateJob(current, {
        status: 'completed',
        stage: 'completed',
        progress: 100,
        message: 'Analysis completed and cached locally.',
        fromCache: false,
        result: validatedResult.data,
        completedAt: new Date().toISOString()
      })
      const timingSummary: Record<string, unknown> = {
        jobId: current.jobId,
        analysisType: current.analysisType,
        probeMs,
        cacheLookupMs,
        workerMs,
        cacheWriteMs,
        totalMs: Date.now() - jobStartMs
      }
      if (isSceneDetection) {
        const sceneRes = validatedResult.data as SceneDetectionResult
        timingSummary['sceneCount'] = sceneRes.scenes.length
        timingSummary['framesProcessed'] = sceneRes.totalFramesProcessed
        if (sceneRes.timings) {
          timingSummary['decodeBackend'] = sceneRes.timings.decodeBackend
          timingSummary['keyframeBackend'] = sceneRes.timings.keyframeBackend
          timingSummary['detectMs'] = sceneRes.timings.detectMs
          timingSummary['keyframeMs'] = sceneRes.timings.keyframeMs
          timingSummary['effectiveFps'] = sceneRes.timings.effectiveFps
        }
      }
      logger.info('analysis-queue', 'Analysis job completed', timingSummary)
    } catch (error) {
      const isCancelled =
        item.cancelledBeforeStart ||
        (error instanceof WorkerProtocolError && error.code === 'CANCELLED')

      const completedAt = new Date().toISOString()
      if (isCancelled) {
        this.updateJob(current, {
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled by user.',
          error: null,
          completedAt
        })
        return
      }

      const code =
        error instanceof WorkerProtocolError || error instanceof IpcAppError
          ? error.code
          : 'ANALYSIS_FAILED'
      const message =
        error instanceof Error ? error.message : 'Analysis failed due to an unexpected error.'

      logger.warn('analysis-queue', 'Analysis job failed', {
        jobId: current.jobId,
        analysisType: current.analysisType,
        code
      })
      this.updateJob(current, {
        status: 'failed',
        stage: 'failed',
        message,
        error: { code, message },
        completedAt
      })
    }
  }

  async flushPersistence(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    await this.persistChain
    await this.persistNow()
  }

  dispose(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    for (const item of this.active.values()) {
      item.cancelledBeforeStart = true
      this.workerService.sendCancelFrame(item.requestId)
    }
  }
}
