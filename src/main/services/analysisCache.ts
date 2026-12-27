import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  ANALYSIS_CACHE_SCHEMA_VERSION,
  AnalysisCacheEntrySchema,
  stableStringify,
  type AnalysisCacheEntry,
  type AnalysisCacheStats,
  type AnalysisType
} from '@shared/analysis'
import { atomicWriteJson, normalizeAbsolutePath, pathKey } from './fileUtils'
import { logger } from './logger'

const PARTIAL_HASH_WINDOW_BYTES = 64 * 1024 // 64 KB head + 64 KB tail

export interface FileIdentity {
  pathKey: string
  sizeBytes: number
  mtimeMs: number
  fingerprint: string
}

/**
 * Computes a fast, memory-bounded file fingerprint without reading huge 4K videos into RAM.
 * - Files <= 128 KB: SHA-256 of the entire file.
 * - Files > 128 KB: SHA-256 of size + first 64 KB + last 64 KB.
 */
export async function computeFileIdentity(filePath: string): Promise<FileIdentity> {
  const normalized = normalizeAbsolutePath(filePath)
  const stat = await fs.stat(normalized)
  if (!stat.isFile()) {
    throw new Error('Path is not a regular file.')
  }

  const sizeBytes = stat.size
  const mtimeMs = Math.trunc(stat.mtimeMs)
  const hasher = createHash('sha256')
  hasher.update(`${sizeBytes}|`)

  const handle = await fs.open(normalized, 'r')
  try {
    if (sizeBytes <= PARTIAL_HASH_WINDOW_BYTES * 2) {
      const buffer = Buffer.allocUnsafe(sizeBytes)
      if (sizeBytes > 0) {
        await handle.read(buffer, 0, sizeBytes, 0)
        hasher.update(buffer)
      }
    } else {
      const head = Buffer.allocUnsafe(PARTIAL_HASH_WINDOW_BYTES)
      await handle.read(head, 0, PARTIAL_HASH_WINDOW_BYTES, 0)
      hasher.update(head)

      const tail = Buffer.allocUnsafe(PARTIAL_HASH_WINDOW_BYTES)
      await handle.read(tail, 0, PARTIAL_HASH_WINDOW_BYTES, sizeBytes - PARTIAL_HASH_WINDOW_BYTES)
      hasher.update(tail)
    }
  } finally {
    await handle.close()
  }

  return {
    pathKey: pathKey(normalized),
    sizeBytes,
    mtimeMs,
    fingerprint: hasher.digest('hex')
  }
}

export function hashAnalysisSettings(settings: Record<string, unknown>): string {
  return createHash('sha256').update(stableStringify(settings)).digest('hex')
}

export function computeAnalysisCacheKey(params: {
  fileIdentity: FileIdentity
  analysisType: AnalysisType
  analyzerVersion: string
  settingsHash: string
}): string {
  const material = [
    `v${ANALYSIS_CACHE_SCHEMA_VERSION}`,
    params.fileIdentity.pathKey,
    String(params.fileIdentity.sizeBytes),
    String(params.fileIdentity.mtimeMs),
    params.fileIdentity.fingerprint,
    params.analysisType,
    params.analyzerVersion,
    params.settingsHash
  ].join('|')
  return createHash('sha256').update(material).digest('hex')
}

/**
 * Persistent local JSON cache for analysis outputs (`userData/analysis-cache/`).
 * Uses atomic writes via `atomicWriteJson` and quarantines/removes corrupt entries safely.
 */
export class AnalysisCache {
  private readonly cacheDir: string

  constructor(cacheDir: string) {
    this.cacheDir = normalizeAbsolutePath(cacheDir)
  }

  getCacheDir(): string {
    return this.cacheDir
  }

  getKeyframeDir(cacheKey: string): string {
    if (!/^[a-f0-9]{64}$/.test(cacheKey)) {
      throw new Error('Invalid cache key for keyframe directory.')
    }
    return path.join(this.cacheDir, 'keyframes', cacheKey)
  }

  private entryPath(cacheKey: string): string {
    return path.join(this.cacheDir, `${cacheKey}.json`)
  }

  /**
   * Read-only lookup of a cached entry by exact cacheKey (does not mutate disk).
   * Used by M13 overview to detect stale or missing cache artifacts accurately.
   */
  async inspectEntry(cacheKey: string): Promise<AnalysisCacheEntry | null> {
    if (!/^[a-f0-9]{64}$/.test(cacheKey)) {
      return null
    }
    try {
      const rawText = await fs.readFile(this.entryPath(cacheKey), 'utf8')
      const parsedJson: unknown = JSON.parse(rawText)
      const parsed = AnalysisCacheEntrySchema.safeParse(parsedJson)
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  async verifyKeyframes(
    cacheKey: string,
    fileNames: readonly (string | null)[]
  ): Promise<boolean> {
    const dir = this.getKeyframeDir(cacheKey)
    for (const fileName of fileNames) {
      if (!fileName) continue
      if (!/^[a-zA-Z0-9_-]+\.jpg$/.test(fileName)) return false
      try {
        const stat = await fs.stat(path.join(dir, fileName))
        if (!stat.isFile() || stat.size === 0) return false
      } catch {
        return false
      }
    }
    return true
  }

  async readKeyframeDataUrl(cacheKey: string, fileName: string): Promise<string | null> {
    if (!/^[a-f0-9]{64}$/.test(cacheKey) || !/^[a-zA-Z0-9_-]+\.jpg$/.test(fileName)) {
      return null
    }
    const target = path.join(this.getKeyframeDir(cacheKey), fileName)
    try {
      const stat = await fs.stat(target)
      if (!stat.isFile() || stat.size === 0 || stat.size > 4 * 1024 * 1024) {
        return null
      }
      const buffer = await fs.readFile(target)
      return `data:image/jpeg;base64,${buffer.toString('base64')}`
    } catch {
      return null
    }
  }

  async lookup(params: {
    fileIdentity: FileIdentity
    analysisType: AnalysisType
    analyzerId: string
    analyzerVersion: string
    settings: Record<string, unknown>
  }): Promise<{ cacheKey: string; entry: AnalysisCacheEntry | null }> {
    const settingsHash = hashAnalysisSettings(params.settings)
    const cacheKey = computeAnalysisCacheKey({
      fileIdentity: params.fileIdentity,
      analysisType: params.analysisType,
      analyzerVersion: params.analyzerVersion,
      settingsHash
    })
    const target = this.entryPath(cacheKey)

    let rawText: string
    try {
      rawText = await fs.readFile(target, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        logger.warn('analysis-cache', 'Unable to read cache entry', { code })
      }
      return { cacheKey, entry: null }
    }

    try {
      const parsedJson: unknown = JSON.parse(rawText)
      const parsed = AnalysisCacheEntrySchema.safeParse(parsedJson)
      if (!parsed.success) {
        logger.warn('analysis-cache', 'Removing invalid cache entry schema')
        await fs.unlink(target).catch(() => undefined)
        return { cacheKey, entry: null }
      }

      const entry = parsed.data
      // Double-check key, identity, version, and settings match exactly.
      if (
        entry.cacheKey !== cacheKey ||
        entry.analysisType !== params.analysisType ||
        entry.analyzerId !== params.analyzerId ||
        entry.analyzerVersion !== params.analyzerVersion ||
        entry.settingsHash !== settingsHash ||
        entry.fileIdentity.pathKey !== params.fileIdentity.pathKey ||
        entry.fileIdentity.sizeBytes !== params.fileIdentity.sizeBytes ||
        entry.fileIdentity.mtimeMs !== params.fileIdentity.mtimeMs ||
        entry.fileIdentity.fingerprint !== params.fileIdentity.fingerprint
      ) {
        await fs.unlink(target).catch(() => undefined)
        return { cacheKey, entry: null }
      }

      return { cacheKey, entry }
    } catch {
      logger.warn('analysis-cache', 'Removing corrupted cache JSON entry')
      await fs.unlink(target).catch(() => undefined)
      return { cacheKey, entry: null }
    }
  }

  async store(params: {
    cacheKey: string
    fileIdentity: FileIdentity
    analysisType: AnalysisType
    analyzerId: string
    analyzerVersion: string
    settings: Record<string, unknown>
    result: unknown
  }): Promise<AnalysisCacheEntry> {
    await fs.mkdir(this.cacheDir, { recursive: true })
    const entry: AnalysisCacheEntry = AnalysisCacheEntrySchema.parse({
      schemaVersion: ANALYSIS_CACHE_SCHEMA_VERSION,
      cacheKey: params.cacheKey,
      fileIdentity: params.fileIdentity,
      analysisType: params.analysisType,
      analyzerId: params.analyzerId,
      analyzerVersion: params.analyzerVersion,
      settingsHash: hashAnalysisSettings(params.settings),
      createdAt: new Date().toISOString(),
      result: params.result
    })

    await atomicWriteJson(this.entryPath(params.cacheKey), entry)
    return entry
  }

  async invalidate(cacheKey: string): Promise<boolean> {
    try {
      await fs.unlink(this.entryPath(cacheKey))
      return true
    } catch {
      return false
    }
  }

  async clear(): Promise<{ removed: number }> {
    let files: string[]
    try {
      files = await fs.readdir(this.cacheDir)
    } catch {
      return { removed: 0 }
    }

    let removed = 0
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      await fs.unlink(path.join(this.cacheDir, file)).catch(() => undefined)
      removed += 1
    }
    await fs.rm(path.join(this.cacheDir, 'keyframes'), { recursive: true, force: true }).catch(() => undefined)
    return { removed }
  }

  async getStats(): Promise<AnalysisCacheStats> {
    let files: string[]
    try {
      files = await fs.readdir(this.cacheDir)
    } catch {
      return { cacheDir: this.cacheDir, entryCount: 0, totalBytes: 0 }
    }

    let entryCount = 0
    let totalBytes = 0
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        const stat = await fs.stat(path.join(this.cacheDir, file))
        if (stat.isFile()) {
          entryCount += 1
          totalBytes += stat.size
        }
      } catch {
        // Ignore vanished entry.
      }
    }

    // Include cached keyframe JPEGs in reported disk usage.
    const kfRoot = path.join(this.cacheDir, 'keyframes')
    try {
      const dirs = await fs.readdir(kfRoot)
      for (const dirName of dirs) {
        const dirPath = path.join(kfRoot, dirName)
        const imgs = await fs.readdir(dirPath).catch(() => [] as string[])
        for (const img of imgs) {
          const stat = await fs.stat(path.join(dirPath, img)).catch(() => null)
          if (stat?.isFile()) totalBytes += stat.size
        }
      }
    } catch {
      // No keyframes directory yet.
    }

    return { cacheDir: this.cacheDir, entryCount, totalBytes }
  }
}
