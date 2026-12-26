import { randomBytes } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { IpcAppError, mapNodeFsError, normalizeAbsolutePath, pathKey } from './fileUtils'
import { logger } from './logger'

export const PREVIEW_PROTOCOL_SCHEME = 'reelx-media' as const
export const PREVIEW_PROTOCOL_HOST = 'asset' as const

const MEDIA_MIME_TYPES: Readonly<Record<string, string>> = {
  // Video
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  // Audio
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export function getVideoMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MEDIA_MIME_TYPES[ext] ?? 'application/octet-stream'
}

export type ByteRangeResult =
  | { kind: 'full' }
  | { kind: 'range'; start: number; end: number }
  | { kind: 'unsatisfiable' }

/**
 * Parses an HTTP `Range: bytes=...` header strictly according to RFC 9110.
 * Never allows inverted ranges, NaN offsets, or out-of-bounds reads.
 */
export function parseByteRangeHeader(rangeHeader: string | null, totalSize: number): ByteRangeResult {
  if (!rangeHeader) return { kind: 'full' }
  if (!Number.isInteger(totalSize) || totalSize <= 0) return { kind: 'unsatisfiable' }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) return { kind: 'unsatisfiable' }

  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''

  // Must specify at least one bound.
  if (rawStart === '' && rawEnd === '') return { kind: 'unsatisfiable' }

  // Suffix byte-range: bytes=-N (last N bytes)
  if (rawStart === '') {
    const suffixLength = Number(rawEnd)
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return { kind: 'unsatisfiable' }
    const start = Math.max(0, totalSize - suffixLength)
    return { kind: 'range', start, end: totalSize - 1 }
  }

  const start = Number(rawStart)
  if (!Number.isInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' }
  }

  if (rawEnd === '') {
    return { kind: 'range', start, end: totalSize - 1 }
  }

  const requestedEnd = Number(rawEnd)
  if (!Number.isInteger(requestedEnd) || requestedEnd < start) {
    return { kind: 'unsatisfiable' }
  }

  return {
    kind: 'range',
    start,
    end: Math.min(requestedEnd, totalSize - 1)
  }
}

export function extractPreviewToken(requestUrl: string): string | null {
  try {
    const parsed = new URL(requestUrl)
    if (parsed.protocol !== `${PREVIEW_PROTOCOL_SCHEME}:`) return null
    if (parsed.host !== PREVIEW_PROTOCOL_HOST) return null
    const token = parsed.pathname.replace(/^\/+/, '')
    if (!/^[a-f0-9]{32}$/.test(token)) return null
    return token
  } catch {
    return null
  }
}

export function buildPreviewStreamUrl(token: string): string {
  return `${PREVIEW_PROTOCOL_SCHEME}://${PREVIEW_PROTOCOL_HOST}/${token}`
}

/**
 * Capability-based allowlist for local video streaming.
 *
 * Security model:
 * - Only media paths explicitly authorized by the main process (via native file import
 *   or opening a validated ReelX project) can obtain a stream token.
 * - Tokens are opaque 128-bit random hex IDs; filesystem paths never appear in URLs.
 * - Prevents directory traversal and arbitrary filesystem access from the renderer.
 */
export class MediaStreamRegistry {
  private readonly authorizedPaths = new Map<string, string>() // pathKey -> normalizedPath
  private readonly tokens = new Map<string, string>() // token -> normalizedPath
  private readonly pathToToken = new Map<string, string>() // pathKey -> token

  authorizePaths(filePaths: readonly string[]): void {
    for (const rawPath of filePaths) {
      try {
        const normalized = normalizeAbsolutePath(rawPath)
        this.authorizedPaths.set(pathKey(normalized), normalized)
      } catch {
        // Ignore invalid paths cleanly.
      }
    }
  }

  isAuthorizedPath(filePath: string): boolean {
    try {
      return this.authorizedPaths.has(pathKey(filePath))
    } catch {
      return false
    }
  }

  async createStream(rawFilePath: string): Promise<{ token: string; url: string }> {
    const normalized = normalizeAbsolutePath(rawFilePath)
    const key = pathKey(normalized)

    if (!this.authorizedPaths.has(key)) {
      logger.warn('security', 'Blocked preview stream request for unauthorized path')
      throw new IpcAppError(
        'PERMISSION_DENIED',
        'This file is not authorized for preview streaming. Import it via Media Bin first.'
      )
    }

    const stat = await fs.stat(normalized).catch((error) => {
      throw mapNodeFsError(error, 'Source video file is missing or inaccessible.')
    })
    if (!stat.isFile()) {
      throw new IpcAppError('INVALID_PATH', 'Preview source path is not a regular file.')
    }

    const existingToken = this.pathToToken.get(key)
    if (existingToken && this.tokens.has(existingToken)) {
      return { token: existingToken, url: buildPreviewStreamUrl(existingToken) }
    }

    const token = randomBytes(16).toString('hex')
    this.tokens.set(token, normalized)
    this.pathToToken.set(key, token)
    return { token, url: buildPreviewStreamUrl(token) }
  }

  resolveToken(token: string): string | null {
    return this.tokens.get(token) ?? null
  }

  releaseToken(token: string): boolean {
    const filePath = this.tokens.get(token)
    if (!filePath) return false
    this.tokens.delete(token)
    const key = pathKey(filePath)
    if (this.pathToToken.get(key) === token) {
      this.pathToToken.delete(key)
    }
    return true
  }

  clearAllTokens(): void {
    this.tokens.clear()
    this.pathToToken.clear()
  }

  /**
   * Revokes any active stream token and authorization entry for a specific file path.
   */
  revokePath(filePath: string): boolean {
    let key: string
    try {
      key = pathKey(filePath)
    } catch {
      return false
    }
    const token = this.pathToToken.get(key)
    if (token) {
      this.tokens.delete(token)
      this.pathToToken.delete(key)
    }
    return this.authorizedPaths.delete(key)
  }
}

function nodeReadStreamToWebStream(
  nodeStream: ReturnType<typeof createReadStream>
): ReadableStream<Uint8Array> {
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>
  // Ensure underlying FD is destroyed cleanly if Chromium cancels mid-seek.
  const reader = webStream.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        nodeStream.destroy()
        controller.error(error)
      }
    },
    cancel(reason) {
      nodeStream.destroy()
      return reader.cancel(reason)
    }
  })
}

/**
 * Handles `reelx-media://asset/<token>` requests with HTTP Byte-Range streaming.
 * Uses Node streams so full video files are never buffered in RAM.
 */
export async function handlePreviewMediaRequest(
  request: Request,
  registry: MediaStreamRegistry
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const token = extractPreviewToken(request.url)
  if (!token) {
    return new Response('Not Found', { status: 404 })
  }

  const filePath = registry.resolveToken(token)
  if (!filePath) {
    return new Response('Not Found', { status: 404 })
  }

  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    return new Response('Source file not found', { status: 404 })
  }

  if (!stat.isFile()) {
    return new Response('Not Found', { status: 404 })
  }

  const totalSize = stat.size
  const mimeType = getVideoMimeType(filePath)
  const rangeResult = parseByteRangeHeader(request.headers.get('range'), totalSize)

  if (rangeResult.kind === 'unsatisfiable') {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: {
        'Content-Range': `bytes */${totalSize}`,
        'Accept-Ranges': 'bytes'
      }
    })
  }

  if (rangeResult.kind === 'range') {
    const { start, end } = rangeResult
    const chunkLength = end - start + 1
    const headers = {
      'Content-Type': mimeType,
      'Content-Length': String(chunkLength),
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }

    if (request.method === 'HEAD') {
      return new Response(null, { status: 206, headers })
    }

    const stream = createReadStream(filePath, { start, end })
    return new Response(nodeReadStreamToWebStream(stream), {
      status: 206,
      headers
    })
  }

  const headers = {
    'Content-Type': mimeType,
    'Content-Length': String(totalSize),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers })
  }

  const stream = createReadStream(filePath)
  return new Response(nodeReadStreamToWebStream(stream), {
    status: 200,
    headers
  })
}
