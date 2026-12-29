import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FrameThumbnailResponse, ThumbnailResponse } from '@shared/schemas'
import { createConcurrencyLimiter } from './concurrency'
import { normalizeAbsolutePath, pathKey } from './fileUtils'
import { logger } from './logger'

const THUMBNAIL_TIMEOUT_MS = 15_000
const THUMBNAIL_CONCURRENCY = 2
const THUMBNAIL_MAX_WIDTH = 320
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const CACHE_MAX_ENTRIES = 500
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024 // safety cap when reading cached jpeg

/**
 * Computes a sensible representative timestamp (in seconds) for video thumbnails.
 * Avoids seeking beyond the end of short clips or defaulting blindly to a fixed offset.
 */
export function computeRepresentativeTimestampSec(durationUs: number): number {
  if (!Number.isFinite(durationUs) || durationUs <= 0) return 0
  const durationSec = durationUs / 1_000_000
  if (durationSec <= 0.25) return 0
  const target = Math.min(durationSec * 0.1, 10)
  return Number(Math.min(target, Math.max(0, durationSec - 0.1)).toFixed(3))
}

function buildCacheKey(filePath: string, sizeBytes: number, mtimeMs: number): string {
  return createHash('sha256')
    .update(`${pathKey(filePath)}|${sizeBytes}|${Math.trunc(mtimeMs)}|v1`)
    .digest('hex')
    .slice(0, 32)
}

function buildFrameCacheKey(
  filePath: string,
  sizeBytes: number,
  mtimeMs: number,
  timestampUs: number,
  maxWidth: number
): string {
  const tsBucketMs = Math.max(0, Math.round(timestampUs / 1000))
  return createHash('sha256')
    .update(`frame|${pathKey(filePath)}|${sizeBytes}|${Math.trunc(mtimeMs)}|${tsBucketMs}|${maxWidth}|v1`)
    .digest('hex')
    .slice(0, 32)
}

function runFfmpegThumbnail(params: {
  inputPath: string
  outputPath: string
  timestampSec?: number
  maxWidth?: number
  ffmpegPath: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    let stderr = ''
    let settled = false
    const width = Math.max(80, Math.min(640, Math.round(params.maxWidth ?? THUMBNAIL_MAX_WIDTH)))

    const finish = (result: { ok: true } | { ok: false; error: string }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const args = ['-hide_banner', '-loglevel', 'error', '-y']
    if (params.timestampSec !== undefined && params.timestampSec > 0) {
      args.push('-ss', String(params.timestampSec))
    }
    args.push(
      '-i',
      params.inputPath,
      '-frames:v',
      '1',
      '-vf',
      `scale='min(${width},iw)':'-2'`,
      '-q:v',
      '4',
      '-f',
      'image2',
      params.outputPath
    )

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(params.ffmpegPath, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe']
      })
    } catch (error) {
      finish({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to start FFmpeg.'
      })
      return
    }

    const timer = setTimeout(() => {
      child.kill()
      finish({
        ok: false,
        error: `Thumbnail generation timed out after ${THUMBNAIL_TIMEOUT_MS / 1000}s.`
      })
    }, THUMBNAIL_TIMEOUT_MS)

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk
    })

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      const message =
        error.code === 'ENOENT'
          ? 'FFmpeg was not found on PATH.'
          : `FFmpeg error: ${error.message}`
      finish({ ok: false, error: message })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        finish({ ok: true })
      } else {
        const detail = stderr.trim().split(/\r?\n/)[0] || `FFmpeg exited with code ${code}.`
        finish({ ok: false, error: detail })
      }
    })
  })
}

export class ThumbnailService {
  private readonly cacheDir: string
  private readonly ffmpegPath: string
  private readonly limiter = createConcurrencyLimiter(THUMBNAIL_CONCURRENCY)
  private readonly inFlight = new Map<string, Promise<ThumbnailResponse>>()
  private readonly inFlightFrames = new Map<string, Promise<FrameThumbnailResponse>>()

  constructor(cacheDir: string, options?: { ffmpegPath?: string; concurrency?: number }) {
    this.cacheDir = normalizeAbsolutePath(cacheDir)
    this.ffmpegPath = options?.ffmpegPath ?? 'ffmpeg'
    if (options?.concurrency !== undefined) {
      this.limiter = createConcurrencyLimiter(options.concurrency)
    }
  }

  private async readAsDataUrl(filePath: string): Promise<string> {
    const stat = await fs.stat(filePath)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_THUMBNAIL_BYTES) {
      throw new Error('Generated thumbnail file is empty or invalid.')
    }
    const buffer = await fs.readFile(filePath)
    return `data:image/jpeg;base64,${buffer.toString('base64')}`
  }

  async getThumbnail(params: {
    assetId: string
    filePath: string
    mediaType: 'video' | 'audio' | 'image'
    durationUs: number
  }): Promise<ThumbnailResponse> {
    if (params.mediaType === 'audio') {
      return {
        assetId: params.assetId,
        status: 'audio',
        dataUrl: null,
        cached: false,
        error: null
      }
    }

    const normalizedPath = normalizeAbsolutePath(params.filePath)

    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(normalizedPath)
    } catch {
      return {
        assetId: params.assetId,
        status: 'missing',
        dataUrl: null,
        cached: false,
        error: 'Source media file is missing or inaccessible.'
      }
    }

    if (!stat.isFile()) {
      return {
        assetId: params.assetId,
        status: 'missing',
        dataUrl: null,
        cached: false,
        error: 'Source media path is not a regular file.'
      }
    }

    const cacheKey = buildCacheKey(normalizedPath, stat.size, stat.mtimeMs)
    const cachedFilePath = path.join(this.cacheDir, `${cacheKey}.jpg`)

    // Fast path: reuse existing cached thumbnail when source file is unchanged.
    try {
      const dataUrl = await this.readAsDataUrl(cachedFilePath)
      return {
        assetId: params.assetId,
        status: 'ready',
        dataUrl,
        cached: true,
        error: null
      }
    } catch {
      // Cache miss or stale/corrupt cached file; regenerate below.
    }

    // Deduplicate concurrent requests for the exact same source file state.
    const existingTask = this.inFlight.get(cacheKey)
    if (existingTask) {
      const shared = await existingTask
      return { ...shared, assetId: params.assetId }
    }

    const task = this.limiter(async (): Promise<ThumbnailResponse> => {
      await fs.mkdir(this.cacheDir, { recursive: true })
      const tempPath = path.join(
        this.cacheDir,
        `.${cacheKey}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.jpg`
      )

      try {
        const preferredTs =
          params.mediaType === 'video' ? computeRepresentativeTimestampSec(params.durationUs) : 0

        let result = await runFfmpegThumbnail({
          inputPath: normalizedPath,
          outputPath: tempPath,
          timestampSec: preferredTs,
          ffmpegPath: this.ffmpegPath
        })

        // Retry at timestamp 0 if seeking to the representative timestamp failed or emitted no frame.
        const tempValid =
          result.ok &&
          (await fs
            .stat(tempPath)
            .then((s) => s.size > 0)
            .catch(() => false))

        if ((!result.ok || !tempValid) && params.mediaType === 'video' && preferredTs > 0) {
          await fs.unlink(tempPath).catch(() => undefined)
          result = await runFfmpegThumbnail({
            inputPath: normalizedPath,
            outputPath: tempPath,
            timestampSec: 0,
            ffmpegPath: this.ffmpegPath
          })
        }

        if (!result.ok) {
          await fs.unlink(tempPath).catch(() => undefined)
          logger.warn('thumbnails', 'Thumbnail generation failed', {
            assetId: params.assetId,
            error: result.error
          })
          return {
            assetId: params.assetId,
            status: 'failed',
            dataUrl: null,
            cached: false,
            error: result.error
          }
        }

        const tempStat = await fs.stat(tempPath).catch(() => null)
        if (!tempStat || tempStat.size === 0) {
          await fs.unlink(tempPath).catch(() => undefined)
          return {
            assetId: params.assetId,
            status: 'failed',
            dataUrl: null,
            cached: false,
            error: 'FFmpeg produced an empty thumbnail.'
          }
        }

        await fs.rename(tempPath, cachedFilePath)
        const dataUrl = await this.readAsDataUrl(cachedFilePath)
        return {
          assetId: params.assetId,
          status: 'ready',
          dataUrl,
          cached: false,
          error: null
        }
      } catch (error) {
        await fs.unlink(tempPath).catch(() => undefined)
        const message = error instanceof Error ? error.message : 'Thumbnail generation failed.'
        logger.warn('thumbnails', 'Unexpected thumbnail error', {
          assetId: params.assetId,
          message
        })
        return {
          assetId: params.assetId,
          status: 'failed',
          dataUrl: null,
          cached: false,
          error: message
        }
      } finally {
        this.inFlight.delete(cacheKey)
      }
    })

    this.inFlight.set(cacheKey, task)
    return task
  }

  /**
   * Extracts and caches a real video frame at an exact timestamp (integer microseconds)
   * for timeline filmstrips and AI Auto Edit storyboard cards. Never generates fake imagery.
   */
  async getFrameThumbnail(params: {
    assetId: string
    filePath: string
    timestampUs: number
    maxWidth?: number
  }): Promise<FrameThumbnailResponse> {
    const normalizedPath = normalizeAbsolutePath(params.filePath)
    const safeTsUs = Math.max(0, Math.round(params.timestampUs))
    const maxWidth = Math.max(80, Math.min(640, Math.round(params.maxWidth ?? 240)))

    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(normalizedPath)
    } catch {
      return {
        assetId: params.assetId,
        timestampUs: safeTsUs,
        status: 'missing',
        dataUrl: null,
        cached: false,
        error: 'Source media file is missing or inaccessible.'
      }
    }

    if (!stat.isFile()) {
      return {
        assetId: params.assetId,
        timestampUs: safeTsUs,
        status: 'missing',
        dataUrl: null,
        cached: false,
        error: 'Source media path is not a regular file.'
      }
    }

    const cacheKey = buildFrameCacheKey(normalizedPath, stat.size, stat.mtimeMs, safeTsUs, maxWidth)
    const cachedFilePath = path.join(this.cacheDir, `f_${cacheKey}.jpg`)

    try {
      const dataUrl = await this.readAsDataUrl(cachedFilePath)
      return {
        assetId: params.assetId,
        timestampUs: safeTsUs,
        status: 'ready',
        dataUrl,
        cached: true,
        error: null
      }
    } catch {
      // Cache miss; extract below.
    }

    const existing = this.inFlightFrames.get(cacheKey)
    if (existing) {
      const shared = await existing
      return { ...shared, assetId: params.assetId, timestampUs: safeTsUs }
    }

    const task = this.limiter(async (): Promise<FrameThumbnailResponse> => {
      await fs.mkdir(this.cacheDir, { recursive: true })
      const tempPath = path.join(
        this.cacheDir,
        `.f_${cacheKey}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.jpg`
      )
      try {
        const targetSec = Number((safeTsUs / 1_000_000).toFixed(3))
        let result = await runFfmpegThumbnail({
          inputPath: normalizedPath,
          outputPath: tempPath,
          timestampSec: targetSec,
          maxWidth,
          ffmpegPath: this.ffmpegPath
        })
        const valid =
          result.ok &&
          (await fs
            .stat(tempPath)
            .then((s) => s.size > 0)
            .catch(() => false))
        if ((!result.ok || !valid) && targetSec > 0) {
          await fs.unlink(tempPath).catch(() => undefined)
          result = await runFfmpegThumbnail({
            inputPath: normalizedPath,
            outputPath: tempPath,
            timestampSec: 0,
            maxWidth,
            ffmpegPath: this.ffmpegPath
          })
        }
        if (!result.ok) {
          await fs.unlink(tempPath).catch(() => undefined)
          return {
            assetId: params.assetId,
            timestampUs: safeTsUs,
            status: 'failed',
            dataUrl: null,
            cached: false,
            error: result.error
          }
        }
        await fs.rename(tempPath, cachedFilePath)
        const dataUrl = await this.readAsDataUrl(cachedFilePath)
        return {
          assetId: params.assetId,
          timestampUs: safeTsUs,
          status: 'ready',
          dataUrl,
          cached: false,
          error: null
        }
      } catch (error) {
        await fs.unlink(tempPath).catch(() => undefined)
        return {
          assetId: params.assetId,
          timestampUs: safeTsUs,
          status: 'failed',
          dataUrl: null,
          cached: false,
          error: error instanceof Error ? error.message : 'Frame extraction failed.'
        }
      } finally {
        this.inFlightFrames.delete(cacheKey)
      }
    })

    this.inFlightFrames.set(cacheKey, task)
    return task
  }

  /**
   * Safely prunes old or excess thumbnail cache files without touching source media.
   */
  async pruneStaleCache(options?: {
    maxAgeMs?: number
    maxEntries?: number
  }): Promise<{ removed: number }> {
    const maxAgeMs = options?.maxAgeMs ?? CACHE_MAX_AGE_MS
    const maxEntries = options?.maxEntries ?? CACHE_MAX_ENTRIES

    let entries: string[]
    try {
      entries = await fs.readdir(this.cacheDir)
    } catch {
      return { removed: 0 }
    }

    const now = Date.now()
    const stats: Array<{ filePath: string; mtimeMs: number; isTemp: boolean }> = []

    for (const name of entries) {
      const filePath = path.join(this.cacheDir, name)
      if (!name.endsWith('.jpg') && !name.endsWith('.tmp.jpg')) continue
      try {
        const stat = await fs.stat(filePath)
        if (!stat.isFile()) continue
        stats.push({ filePath, mtimeMs: stat.mtimeMs, isTemp: name.endsWith('.tmp.jpg') })
      } catch {
        // Ignore vanished entries.
      }
    }

    let removed = 0
    const keep: Array<{ filePath: string; mtimeMs: number }> = []

    for (const entry of stats) {
      // Remove orphaned temp files older than 1 hour or regular cache entries older than maxAgeMs.
      const maxAge = entry.isTemp ? 60 * 60 * 1000 : maxAgeMs
      if (now - entry.mtimeMs > maxAge) {
        await fs.unlink(entry.filePath).catch(() => undefined)
        removed += 1
      } else if (!entry.isTemp) {
        keep.push({ filePath: entry.filePath, mtimeMs: entry.mtimeMs })
      }
    }

    if (keep.length > maxEntries) {
      keep.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const excess = keep.slice(maxEntries)
      for (const entry of excess) {
        await fs.unlink(entry.filePath).catch(() => undefined)
        removed += 1
      }
    }

    if (removed > 0) {
      logger.info('thumbnails', 'Pruned stale thumbnail cache entries', { removed })
    }
    return { removed }
  }
}
