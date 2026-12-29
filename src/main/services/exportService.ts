import { spawn, type ChildProcess } from 'node:child_process'
import { promises as fs, unlinkSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { ProjectSchema, type Project } from '@shared/project'
import {
  ClipEffectsMapSchema,
  type ClipEffectsMap,
  type EditingFilterCapabilities
} from '@shared/editingTools'
import { findMissingFfmpegFilters } from '@shared/effectStack'
import {
  buildFfmpegArgs,
  compileRenderPlan,
  computeExportProgressPercent,
  estimateRemainingMs,
  parseFfmpegProgressLine,
  type ExportSettings,
  type ParsedFfmpegProgress
} from '@shared/export'
import type { ExportCompletedEvent, ExportProgressEvent } from '@shared/schemas'
import { IpcAppError, fileExists, mapNodeFsError, normalizeAbsolutePath } from './fileUtils'
import { analyzeMediaFile } from './mediaAnalysis'
import { logger } from './logger'

const STDERR_LOG_CAP_BYTES = 64 * 1024
const CANCEL_FORCE_KILL_DELAY_MS = 1500

export interface ExportCapabilities {
  ffmpegAvailable: boolean
  libx264: boolean
  aac: boolean
  filters: EditingFilterCapabilities
}

const EMPTY_FILTERS: EditingFilterCapabilities = {
  eq: false,
  volume: false,
  afade: false,
  fade: false,
  colorchannelmixer: false,
  geq: false
}

interface ActiveExportJob {
  taskId: string
  child: ChildProcess
  tempOutputPath: string
  finalOutputPath: string
  canceled: boolean
  killTimer: ReturnType<typeof setTimeout> | null
}

function forceKillProcessTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => undefined)
    } else {
      process.kill(pid, 'SIGKILL')
    }
  } catch {
    // Process already exited.
  }
}

export class ExportService {
  private readonly ffmpegPath: string
  private readonly ffprobePath: string
  private activeJob: ActiveExportJob | null = null

  constructor(options?: { ffmpegPath?: string; ffprobePath?: string }) {
    this.ffmpegPath = options?.ffmpegPath ?? 'ffmpeg'
    this.ffprobePath = options?.ffprobePath ?? 'ffprobe'
  }

  hasActiveExport(): boolean {
    return this.activeJob !== null
  }

  /**
   * Probes installed FFmpeg for required encoders (`libx264`, `aac`) AND editing tool filters.
   */
  async checkCapabilities(): Promise<ExportCapabilities> {
    const [encoders, filters] = await Promise.all([
      this.probeEncoders(),
      this.checkFilterCapabilities()
    ])
    return {
      ffmpegAvailable: encoders.ffmpegAvailable,
      libx264: encoders.libx264,
      aac: encoders.aac,
      filters
    }
  }

  private probeEncoders(): Promise<{ ffmpegAvailable: boolean; libx264: boolean; aac: boolean }> {
    return new Promise((resolve) => {
      let stdout = ''
      let settled = false

      const finish = (caps: { ffmpegAvailable: boolean; libx264: boolean; aac: boolean }): void => {
        if (settled) return
        settled = true
        resolve(caps)
      }

      let child: ChildProcess
      try {
        child = spawn(this.ffmpegPath, ['-hide_banner', '-encoders'], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore']
        })
      } catch {
        finish({ ffmpegAvailable: false, libx264: false, aac: false })
        return
      }

      const timer = setTimeout(() => {
        child.kill()
        finish({ ffmpegAvailable: false, libx264: false, aac: false })
      }, 5000)

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (stdout.length < 256_000) stdout += chunk
      })

      child.on('error', () => {
        clearTimeout(timer)
        finish({ ffmpegAvailable: false, libx264: false, aac: false })
      })

      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          finish({ ffmpegAvailable: false, libx264: false, aac: false })
          return
        }
        finish({
          ffmpegAvailable: true,
          libx264: /\blibx264\b/.test(stdout),
          aac: /\baac\b/.test(stdout)
        })
      })
    })
  }

  /**
   * Probes installed FFmpeg for filter support required by M18 editing tools.
   */
  checkFilterCapabilities(): Promise<EditingFilterCapabilities> {
    return new Promise((resolve) => {
      let stdout = ''
      let settled = false

      const finish = (caps: EditingFilterCapabilities): void => {
        if (settled) return
        settled = true
        resolve(caps)
      }

      let child: ChildProcess
      try {
        child = spawn(this.ffmpegPath, ['-hide_banner', '-filters'], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore']
        })
      } catch {
        finish({ ...EMPTY_FILTERS })
        return
      }

      const timer = setTimeout(() => {
        child.kill()
        finish({ ...EMPTY_FILTERS })
      }, 5000)

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (stdout.length < 512_000) stdout += chunk
      })

      child.on('error', () => {
        clearTimeout(timer)
        finish({ ...EMPTY_FILTERS })
      })

      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          finish({ ...EMPTY_FILTERS })
          return
        }
        const hasFilter = (name: string): boolean =>
          new RegExp(`^\\s*[T.][S.][C.]?\\s+${name}\\s+`, 'm').test(stdout)
        finish({
          eq: hasFilter('eq'),
          volume: hasFilter('volume'),
          afade: hasFilter('afade'),
          fade: hasFilter('fade'),
          colorchannelmixer: hasFilter('colorchannelmixer'),
          geq: hasFilter('geq')
        })
      })
    })
  }

  async startExport(params: {
    project: Project
    settings: ExportSettings
    clipEffectsByClipId?: ClipEffectsMap
    onProgress: (event: ExportProgressEvent) => void
    onCompleted: (event: ExportCompletedEvent) => void
  }): Promise<{ taskId: string; outputPath: string; totalDurationUs: number }> {
    if (this.activeJob) {
      throw new IpcAppError(
        'EXPORT_IN_PROGRESS',
        'An export is already running. Cancel or wait for it to finish before starting another.'
      )
    }

    // Take an immutable validated snapshot so later editor edits cannot affect this export.
    const snapshotResult = ProjectSchema.safeParse(structuredClone(params.project))
    if (!snapshotResult.success) {
      throw new IpcAppError('INVALID_PROJECT', 'Project snapshot failed validation before export.')
    }
    const snapshot = snapshotResult.data

    const finalOutputPath = normalizeAbsolutePath(params.settings.outputPath)
    if (!finalOutputPath.toLowerCase().endsWith('.mp4')) {
      throw new IpcAppError('INVALID_PATH', 'Export output path must end with .mp4.')
    }

    const outputDir = path.dirname(finalOutputPath)
    const dirStat = await fs.stat(outputDir).catch((error) => {
      throw mapNodeFsError(error, 'Export destination folder is missing or inaccessible.')
    })
    if (!dirStat.isDirectory()) {
      throw new IpcAppError('INVALID_PATH', 'Export destination must be inside an existing folder.')
    }

    if (await fileExists(finalOutputPath)) {
      const targetStat = await fs.stat(finalOutputPath).catch((error) => {
        throw mapNodeFsError(error, 'Unable to inspect existing destination file.')
      })
      if (!targetStat.isFile()) {
        throw new IpcAppError('INVALID_PATH', 'Export output path cannot overwrite a directory.')
      }
      if (!params.settings.overwriteConfirmed) {
        throw new IpcAppError(
          'FILE_EXISTS',
          'A file already exists at the selected output path. Confirm overwrite to replace it.'
        )
      }
    }

    // Verify FFmpeg and required encoders are actually available before spawning.
    const caps = await this.checkCapabilities()
    if (!caps.ffmpegAvailable) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        'FFmpeg was not found on PATH. Install FFmpeg to export video.'
      )
    }
    if (!caps.libx264 || !caps.aac) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        `Installed FFmpeg is missing required encoders (${!caps.libx264 ? 'libx264 ' : ''}${!caps.aac ? 'aac' : ''}).`
      )
    }

    // Compile deterministic render plan matching M6 playback semantics.
    const planResult = compileRenderPlan(snapshot, {
      ...params.settings,
      outputPath: finalOutputPath
    })
    if (!planResult.ok) {
      throw new IpcAppError('INVALID_PROJECT', planResult.message)
    }
    const { plan } = planResult

    // Verify every referenced media file in the render plan exists and is readable.
    const checkedPaths = new Set<string>()
    for (const seg of [...plan.visualSegments, ...plan.audioSegments]) {
      const filePath = seg.filePath
      if (!filePath || checkedPaths.has(filePath)) continue
      checkedPaths.add(filePath)
      const stat = await fs.stat(filePath).catch((error) => {
        throw mapNodeFsError(error, `Source media file is missing: ${filePath}`)
      })
      if (!stat.isFile()) {
        throw new IpcAppError('FILE_NOT_FOUND', `Source media path is not a file: ${filePath}`)
      }
    }

    // Compile immutable snapshot of clip effects when provided.
    let effectsSnapshot: ClipEffectsMap | undefined
    if (params.clipEffectsByClipId && Object.keys(params.clipEffectsByClipId).length > 0) {
      const fxResult = ClipEffectsMapSchema.safeParse(structuredClone(params.clipEffectsByClipId))
      if (!fxResult.success) {
        throw new IpcAppError('INVALID_PAYLOAD', 'Clip effect stack failed validation before export.')
      }
      const missingFilters = findMissingFfmpegFilters(fxResult.data, caps.filters)
      if (missingFilters.length > 0) {
        throw new IpcAppError(
          'TOOL_UNAVAILABLE',
          `Installed FFmpeg is missing required filter(s) for active effects: ${missingFilters.join(', ')}.`
        )
      }
      effectsSnapshot = fxResult.data
    }

    const taskId = `exp_${nanoid(12)}`
    const tempOutputPath = path.join(
      outputDir,
      `.${path.basename(finalOutputPath, '.mp4')}.${taskId}.partial.mp4`
    )

    const { args } = buildFfmpegArgs(plan, tempOutputPath, effectsSnapshot, caps.filters)
    const startMs = Date.now()

    let child: ChildProcess
    try {
      child = spawn(this.ffmpegPath, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        error instanceof Error ? error.message : 'Failed to start FFmpeg.'
      )
    }

    const job: ActiveExportJob = {
      taskId,
      child,
      tempOutputPath,
      finalOutputPath,
      canceled: false,
      killTimer: null
    }
    this.activeJob = job

    params.onProgress({
      taskId,
      status: 'running',
      percent: 0,
      outTimeUs: 0,
      totalDurationUs: plan.totalDurationUs,
      elapsedMs: 0,
      etaMs: null,
      speed: null
    })

    logger.info('export', 'Started FFmpeg export job', {
      taskId,
      totalDurationUs: plan.totalDurationUs,
      width: plan.outputWidth,
      height: plan.outputHeight,
      fps: `${plan.fpsNumerator}/${plan.fpsDenominator}`,
      visualSegments: plan.visualSegments.length,
      audioSegments: plan.audioSegments.length
    })

    let stdoutBuffer = ''
    let stderrLog = ''
    let progressState: ParsedFfmpegProgress = {
      outTimeUs: null,
      speed: null,
      speedRatio: null,
      ended: false
    }
    let finalized = false

    const cleanupTemp = async (): Promise<void> => {
      await fs.unlink(tempOutputPath).catch(() => undefined)
    }

    const finalize = async (
      status: 'completed' | 'cancelled' | 'failed',
      errorMessage: string | null
    ): Promise<void> => {
      if (finalized) return
      finalized = true

      if (job.killTimer) {
        clearTimeout(job.killTimer)
        job.killTimer = null
      }
      if (this.activeJob?.taskId === taskId) {
        this.activeJob = null
      }

      const elapsedMs = Date.now() - startMs

      if (status !== 'completed') {
        await cleanupTemp()
        logger.warn('export', `Export finished with status: ${status}`, {
          taskId,
          errorMessage
        })
        params.onCompleted({
          taskId,
          status,
          outputPath: finalOutputPath,
          elapsedMs,
          fileSizeBytes: null,
          error: errorMessage,
          diagnosticLog: stderrLog.trim() || null
        })
        return
      }

      // Post-export verification: ensure file exists, is non-zero, and passes FFprobe readability check.
      params.onProgress({
        taskId,
        status: 'verifying',
        percent: 99.9,
        outTimeUs: plan.totalDurationUs,
        totalDurationUs: plan.totalDurationUs,
        elapsedMs,
        etaMs: null,
        speed: progressState.speed
      })

      try {
        const tempStat = await fs.stat(tempOutputPath)
        if (!tempStat.isFile() || tempStat.size === 0) {
          throw new Error('Rendered MP4 file is empty.')
        }

        const verified = await analyzeMediaFile(tempOutputPath, {
          ffprobePath: this.ffprobePath
        })
        if (verified.mediaType !== 'video' || verified.durationUs <= 0) {
          throw new Error('Rendered output did not contain a valid playable video stream.')
        }

        await fs.rename(tempOutputPath, finalOutputPath)
        const finalStat = await fs.stat(finalOutputPath)

        logger.info('export', 'Export completed and verified', {
          taskId,
          fileSizeBytes: finalStat.size,
          elapsedMs: Date.now() - startMs
        })

        params.onProgress({
          taskId,
          status: 'completed',
          percent: 100,
          outTimeUs: plan.totalDurationUs,
          totalDurationUs: plan.totalDurationUs,
          elapsedMs: Date.now() - startMs,
          etaMs: 0,
          speed: progressState.speed
        })

        params.onCompleted({
          taskId,
          status: 'completed',
          outputPath: finalOutputPath,
          elapsedMs: Date.now() - startMs,
          fileSizeBytes: finalStat.size,
          error: null,
          diagnosticLog: null
        })
      } catch (verifyError) {
        await cleanupTemp()
        const message =
          verifyError instanceof Error
            ? `Export verification failed: ${verifyError.message}`
            : 'Export verification failed.'
        logger.error('export', message, { taskId })
        params.onCompleted({
          taskId,
          status: 'failed',
          outputPath: finalOutputPath,
          elapsedMs: Date.now() - startMs,
          fileSizeBytes: null,
          error: message,
          diagnosticLog: stderrLog.trim() || null
        })
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() ?? ''

      for (const line of lines) {
        const { updated, flush } = parseFfmpegProgressLine(line, progressState)
        progressState = updated
        if (flush && !job.canceled) {
          const elapsedMs = Date.now() - startMs
          const outTimeUs = progressState.outTimeUs ?? 0
          params.onProgress({
            taskId,
            status: 'running',
            percent: computeExportProgressPercent(progressState.outTimeUs, plan.totalDurationUs),
            outTimeUs,
            totalDurationUs: plan.totalDurationUs,
            elapsedMs,
            etaMs: estimateRemainingMs(progressState.outTimeUs, plan.totalDurationUs, elapsedMs),
            speed: progressState.speed
          })
        }
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (stderrLog.length < STDERR_LOG_CAP_BYTES) {
        stderrLog += chunk
      }
    })

    child.on('error', (error: NodeJS.ErrnoException) => {
      const message =
        error.code === 'ENOENT'
          ? 'FFmpeg was not found on PATH.'
          : `FFmpeg failed to run: ${error.message}`
      void finalize(job.canceled ? 'cancelled' : 'failed', job.canceled ? null : message)
    })

    child.on('close', (code) => {
      if (job.canceled) {
        void finalize('cancelled', 'Export was cancelled by the user.')
        return
      }
      if (code === 0) {
        void finalize('completed', null)
      } else {
        const firstLine =
          stderrLog
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-3)
            .join(' | ') || `FFmpeg exited with code ${code ?? 'unknown'}.`
        void finalize('failed', `Render failed: ${firstLine}`)
      }
    })

    return {
      taskId,
      outputPath: finalOutputPath,
      totalDurationUs: plan.totalDurationUs
    }
  }

  cancelExport(taskId: string): boolean {
    const job = this.activeJob
    if (!job || job.taskId !== taskId) {
      return false
    }

    job.canceled = true
    const pid = job.child.pid

    try {
      job.child.kill('SIGTERM')
    } catch {
      // Ignore if already exiting.
    }

    if (pid && !job.killTimer) {
      job.killTimer = setTimeout(() => {
        if (this.activeJob?.taskId === taskId) {
          forceKillProcessTree(pid)
        }
      }, CANCEL_FORCE_KILL_DELAY_MS)
    }

    logger.info('export', 'Cancellation requested for FFmpeg export', { taskId })
    return true
  }

  dispose(): void {
    const job = this.activeJob
    if (!job) return
    job.canceled = true
    if (job.killTimer) {
      clearTimeout(job.killTimer)
      job.killTimer = null
    }
    if (job.child.pid) {
      forceKillProcessTree(job.child.pid)
    }
    try {
      unlinkSync(job.tempOutputPath)
    } catch {
      // On Windows the exiting FFmpeg handle may briefly stay locked; ignore best-effort cleanup failure.
    }
    this.activeJob = null
  }
}
