import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PROJECT_FILE_EXTENSION } from '@shared/project'
import type { IpcErrorCode } from '@shared/schemas'

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export class IpcAppError extends Error {
  readonly code: IpcErrorCode

  constructor(code: IpcErrorCode, message: string) {
    super(message)
    this.name = 'IpcAppError'
    this.code = code
  }
}

export function normalizeAbsolutePath(inputPath: string): string {
  const trimmed = inputPath.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new IpcAppError('INVALID_PATH', 'The provided path is invalid.')
  }
  return path.normalize(path.resolve(trimmed))
}

export function pathKey(filePath: string): string {
  const normalized = normalizeAbsolutePath(filePath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function hasSupportedProjectExtension(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return lower.endsWith(PROJECT_FILE_EXTENSION) || lower.endsWith('.json')
}

export function ensureProjectExtension(filePath: string): string {
  const normalized = normalizeAbsolutePath(filePath)
  const lower = normalized.toLowerCase()
  if (lower.endsWith(PROJECT_FILE_EXTENSION)) {
    return normalized
  }
  if (lower.endsWith('.json')) {
    return `${normalized.slice(0, -'.json'.length)}${PROJECT_FILE_EXTENSION}`
  }
  return `${normalized}${PROJECT_FILE_EXTENSION}`
}

/**
 * Produces a Windows-safe project filename ending with `.reelx.json`.
 */
export function sanitizeProjectFileName(projectName: string): string {
  const cleaned = projectName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)

  const base = cleaned.length > 0 ? cleaned : 'Untitled Project'
  const safeBase = WINDOWS_RESERVED_NAMES.test(base) ? `${base}-project` : base
  return `${safeBase}${PROJECT_FILE_EXTENSION}`
}

export function mapNodeFsError(error: unknown, fallbackMessage: string): IpcAppError {
  if (error instanceof IpcAppError) return error
  const nodeError = error as NodeJS.ErrnoException
  const code = nodeError?.code

  if (code === 'ENOENT') {
    return new IpcAppError('FILE_NOT_FOUND', 'The requested file or folder does not exist.')
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new IpcAppError('PERMISSION_DENIED', 'Permission denied while accessing the path.')
  }
  if (code === 'EEXIST') {
    return new IpcAppError('FILE_EXISTS', 'A file with that name already exists.')
  }
  if (code === 'ENOSPC') {
    return new IpcAppError('INTERNAL_ERROR', 'Insufficient disk space to save the file.')
  }
  if (code === 'EISDIR' || code === 'ENOTDIR') {
    return new IpcAppError('INVALID_PATH', 'The target path is not valid for this operation.')
  }
  if (code === 'EINVAL' || code === 'ENAMETOOLONG') {
    return new IpcAppError('INVALID_PATH', 'The file path contains invalid characters or is too long.')
  }

  return new IpcAppError(
    'INTERNAL_ERROR',
    error instanceof Error ? error.message : fallbackMessage
  )
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

const FILE_WRITE_QUEUES = new Map<string, Promise<void>>()
const RENAME_RETRY_DELAYS_MS = [25, 60, 120, 220, 400] as const

async function withPerFileWriteLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = FILE_WRITE_QUEUES.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const queued = previous.then(() => gate, () => gate)
  FILE_WRITE_QUEUES.set(key, queued)

  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
    if (FILE_WRITE_QUEUES.get(key) === queued) {
      FILE_WRITE_QUEUES.delete(key)
    }
  }
}

async function renameWithWindowsRetry(tempPath: string, targetPath: string): Promise<void> {
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.rename(tempPath, targetPath)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (!retryable || attempt >= RENAME_RETRY_DELAYS_MS.length) {
        throw error
      }
      const baseDelay = RENAME_RETRY_DELAYS_MS[attempt]!
      const jitter = Math.floor(Math.random() * 20)
      await new Promise((resolve) => setTimeout(resolve, baseDelay + jitter))
    }
  }
}

/**
 * Writes JSON atomically (NFR-004):
 * 1. Serialize per target path so concurrent callers never race on rename.
 * 2. Serialize & verify JSON round-trip.
 * 3. Write to a uniquely named sibling temp file with exclusive creation ('wx').
 * 4. Flush buffers to disk via fsync.
 * 5. Close handle and rename temp file over the target path (with bounded retry for Windows EPERM/EACCES/EBUSY).
 * 6. Remove temp file if any step fails so existing files remain untouched.
 */
export async function atomicWriteJson(targetPath: string, data: unknown): Promise<void> {
  const normalizedTarget = normalizeAbsolutePath(targetPath)
  const lockKey = pathKey(normalizedTarget)
  return withPerFileWriteLock(lockKey, async () => {
    const dir = path.dirname(normalizedTarget)
    const baseName = path.basename(normalizedTarget)

    let serialized: string
    try {
      serialized = `${JSON.stringify(data, null, 2)}\n`
      JSON.parse(serialized)
    } catch (error) {
      throw new IpcAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? `Failed to serialize JSON: ${error.message}` : 'Failed to serialize JSON.'
      )
    }

    const stat = await fs.stat(dir).catch((error) => {
      throw mapNodeFsError(error, 'Destination folder is not accessible.')
    })
    if (!stat.isDirectory()) {
      throw new IpcAppError('INVALID_PATH', 'Destination folder must be a directory.')
    }

    const tempPath = path.join(
      dir,
      `.${baseName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    )

    let handle: fs.FileHandle | null = null
    try {
      handle = await fs.open(tempPath, 'wx')
      await handle.writeFile(serialized, 'utf8')
      await handle.sync()
      await handle.close()
      handle = null

      await renameWithWindowsRetry(tempPath, normalizedTarget)
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined)
      }
      await fs.unlink(tempPath).catch(() => undefined)
      throw mapNodeFsError(error, 'Failed to write file atomically.')
    }
  })
}
