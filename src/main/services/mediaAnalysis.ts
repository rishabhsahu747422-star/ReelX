import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  DetailedMediaMetadataSchema,
  type DetailedAudioStream,
  type DetailedMediaMetadata,
  type DetailedVideoStream
} from '@shared/analysis'
import { MediaAssetSchema, type MediaAsset } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import type { MediaImportFailure } from '@shared/schemas'
import { IpcAppError, mapNodeFsError, normalizeAbsolutePath } from './fileUtils'
import { mapWithConcurrency } from './concurrency'
import { logger } from './logger'

const FFPROBE_TIMEOUT_MS = 15_000
const FFPROBE_MAX_STDOUT_BYTES = 2 * 1024 * 1024 // 2 MB cap for JSON metadata
const FFPROBE_MAX_STDERR_BYTES = 64 * 1024
const MEDIA_ANALYSIS_CONCURRENCY = 3
const AVAILABILITY_CHECK_CONCURRENCY = 6

const IMAGE_DEMUXER_FORMATS = new Set([
  'image2',
  'image2pipe',
  'png_pipe',
  'jpeg_pipe',
  'webp_pipe',
  'bmp_pipe',
  'tiff_pipe',
  'svg_pipe',
  'gif_pipe'
])

const IMAGE_CODECS = new Set(['png', 'mjpeg', 'jpeg2000', 'webp', 'bmp', 'tiff', 'svg'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

interface FfprobeStream {
  codec_type?: unknown
  codec_name?: unknown
  width?: unknown
  height?: unknown
  avg_frame_rate?: unknown
  r_frame_rate?: unknown
  duration?: unknown
  nb_frames?: unknown
  sample_rate?: unknown
  channels?: unknown
  disposition?: {
    attached_pic?: unknown
  }
}

interface FfprobeFormat {
  format_name?: unknown
  duration?: unknown
}

interface FfprobeOutput {
  streams?: unknown
  format?: unknown
}

export function parseRationalFrameRate(
  raw: unknown
): { numerator: number; denominator: number } | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined

  if (trimmed.includes('/')) {
    const parts = trimmed.split('/')
    if (parts.length !== 2) return undefined
    const num = Number(parts[0])
    const den = Number(parts[1])
    if (
      !Number.isInteger(num) ||
      !Number.isInteger(den) ||
      num <= 0 ||
      den <= 0 ||
      !Number.isFinite(num / den)
    ) {
      return undefined
    }
    return { numerator: num, denominator: den }
  }

  const parsed = Number(trimmed)
  if (Number.isInteger(parsed) && parsed > 0) {
    return { numerator: parsed, denominator: 1 }
  }
  return undefined
}

function parseDurationUs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 1_000_000)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.toLowerCase() === 'n/a') return undefined
    const value = Number(trimmed)
    if (Number.isFinite(value) && value >= 0) {
      return Math.round(value * 1_000_000)
    }
  }
  return undefined
}

function parsePositiveInt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed
    }
  }
  return undefined
}

function parseNonEmptyString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 128) : undefined
}

function isImageFormat(
  formatName: string | undefined,
  videoStream: FfprobeStream,
  filePath: string
): boolean {
  const tokens = (formatName ?? '')
    .toLowerCase()
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  if (tokens.some((token) => IMAGE_DEMUXER_FORMATS.has(token))) {
    return true
  }

  const codec = parseNonEmptyString(videoStream.codec_name)?.toLowerCase()
  const ext = path.extname(filePath).toLowerCase()
  const nbFrames = parsePositiveInt(videoStream.nb_frames)
  const durationUs = parseDurationUs(videoStream.duration)

  // Handle single-frame image codecs where container format is generic (e.g. mjpeg).
  if (codec && IMAGE_CODECS.has(codec) && IMAGE_EXTENSIONS.has(ext)) {
    if (nbFrames === 1 || durationUs === undefined || durationUs <= 100_000) {
      return true
    }
  }

  return false
}

/**
 * Pure FFprobe JSON output parser that validates and normalizes metadata into a canonical MediaAsset.
 * Never trusts file extension alone; relies on inspected stream and container metadata.
 */
export function parseFfprobeOutput(
  rawJson: unknown,
  context: {
    filePath: string
    fileSizeBytes: number
    generateId?: () => string
  }
): MediaAsset {
  if (typeof rawJson !== 'object' || rawJson === null || Array.isArray(rawJson)) {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe returned invalid metadata structure.')
  }

  const doc = rawJson as FfprobeOutput
  const streams = Array.isArray(doc.streams) ? (doc.streams as FfprobeStream[]) : []
  const format =
    typeof doc.format === 'object' && doc.format !== null ? (doc.format as FfprobeFormat) : {}

  if (streams.length === 0) {
    throw new IpcAppError(
      'UNSUPPORTED_MEDIA',
      'No supported video, audio, or image streams were found in this file.'
    )
  }

  // Exclude embedded album art (attached_pic) when identifying real video streams.
  const primaryVideoStream = streams.find(
    (stream) => stream?.codec_type === 'video' && stream.disposition?.attached_pic !== 1
  )
  const primaryAudioStream = streams.find((stream) => stream?.codec_type === 'audio')

  const containerFormat = parseNonEmptyString(format.format_name)
  const generateId = context.generateId ?? (() => nanoid(16))

  if (primaryVideoStream) {
    const isImage = isImageFormat(containerFormat, primaryVideoStream, context.filePath)
    const width = parsePositiveInt(primaryVideoStream.width)
    const height = parsePositiveInt(primaryVideoStream.height)

    if (!width || !height) {
      throw new IpcAppError(
        'UNSUPPORTED_MEDIA',
        'Visual stream is missing valid frame dimensions.'
      )
    }

    if (isImage) {
      const asset: MediaAsset = {
        id: generateId(),
        path: context.filePath,
        mediaType: 'image',
        durationUs: 0,
        width,
        height,
        ...(parseNonEmptyString(primaryVideoStream.codec_name)
          ? { videoCodec: parseNonEmptyString(primaryVideoStream.codec_name) }
          : {}),
        ...(containerFormat ? { containerFormat } : {}),
        fileSizeBytes: context.fileSizeBytes
      }
      return MediaAssetSchema.parse(asset)
    }

    const fps =
      parseRationalFrameRate(primaryVideoStream.avg_frame_rate) ??
      parseRationalFrameRate(primaryVideoStream.r_frame_rate)
    const durationUs =
      parseDurationUs(format.duration) ??
      parseDurationUs(primaryVideoStream.duration) ??
      parseDurationUs(primaryAudioStream?.duration) ??
      0

    const videoCodec = parseNonEmptyString(primaryVideoStream.codec_name)
    // Always record an audioCodec marker if an audio stream exists so audio availability is preserved in schema v1.
    const audioCodec = primaryAudioStream
      ? (parseNonEmptyString(primaryAudioStream.codec_name) ?? 'unknown')
      : undefined
    const audioChannels = primaryAudioStream
      ? parsePositiveInt(primaryAudioStream.channels)
      : undefined
    const audioSampleRate = primaryAudioStream
      ? parsePositiveInt(primaryAudioStream.sample_rate)
      : undefined

    const asset: MediaAsset = {
      id: generateId(),
      path: context.filePath,
      mediaType: 'video',
      durationUs,
      width,
      height,
      ...(fps ? { fpsNumerator: fps.numerator, fpsDenominator: fps.denominator } : {}),
      ...(videoCodec ? { videoCodec } : {}),
      ...(audioCodec ? { audioCodec } : {}),
      ...(containerFormat ? { containerFormat } : {}),
      ...(audioChannels ? { audioChannels } : {}),
      ...(audioSampleRate ? { audioSampleRate } : {}),
      fileSizeBytes: context.fileSizeBytes
    }
    return MediaAssetSchema.parse(asset)
  }

  if (primaryAudioStream) {
    const durationUs =
      parseDurationUs(format.duration) ?? parseDurationUs(primaryAudioStream.duration) ?? 0
    const audioCodec = parseNonEmptyString(primaryAudioStream.codec_name) ?? 'unknown'
    const audioChannels = parsePositiveInt(primaryAudioStream.channels)
    const audioSampleRate = parsePositiveInt(primaryAudioStream.sample_rate)

    const asset: MediaAsset = {
      id: generateId(),
      path: context.filePath,
      mediaType: 'audio',
      durationUs,
      audioCodec,
      ...(containerFormat ? { containerFormat } : {}),
      ...(audioChannels ? { audioChannels } : {}),
      ...(audioSampleRate ? { audioSampleRate } : {}),
      fileSizeBytes: context.fileSizeBytes
    }
    return MediaAssetSchema.parse(asset)
  }

  throw new IpcAppError(
    'UNSUPPORTED_MEDIA',
    'No supported video, audio, or image streams were found in this file.'
  )
}

function runFfprobe(filePath: string, executable = 'ffprobe'): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdoutChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderr = ''
    let settled = false
    let overflowed = false

    const finishError = (error: IpcAppError): void => {
      if (settled) return
      settled = true
      reject(error)
    }

    const finishOk = (output: string): void => {
      if (settled) return
      settled = true
      resolve(output)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(
        executable,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          filePath
        ],
        {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
    } catch (error) {
      finishError(
        new IpcAppError(
          'TOOL_UNAVAILABLE',
          error instanceof Error ? error.message : 'Failed to start FFprobe.'
        )
      )
      return
    }

    const timer = setTimeout(() => {
      child.kill()
      finishError(
        new IpcAppError(
          'UNSUPPORTED_MEDIA',
          `FFprobe timed out after ${FFPROBE_TIMEOUT_MS / 1000}s while reading this file.`
        )
      )
    }, FFPROBE_TIMEOUT_MS)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (overflowed) return
      stdoutBytes += chunk.length
      if (stdoutBytes > FFPROBE_MAX_STDOUT_BYTES) {
        overflowed = true
        child.kill()
        finishError(
          new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe metadata output exceeded safety limit.')
        )
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < FFPROBE_MAX_STDERR_BYTES) {
        stderr += chunk
      }
    })

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      if (error.code === 'ENOENT') {
        finishError(
          new IpcAppError(
            'TOOL_UNAVAILABLE',
            'FFprobe was not found on PATH. Install FFmpeg/FFprobe to import media.'
          )
        )
      } else {
        finishError(new IpcAppError('INTERNAL_ERROR', `FFprobe error: ${error.message}`))
      }
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (settled) return
      if (code !== 0) {
        const detail = stderr.trim().split(/\r?\n/)[0] || `FFprobe exited with code ${code}.`
        finishError(
          new IpcAppError(
            'UNSUPPORTED_MEDIA',
            `Unsupported or unreadable media file (${detail}).`
          )
        )
        return
      }
      finishOk(Buffer.concat(stdoutChunks).toString('utf8'))
    })
  })
}

export async function analyzeMediaFile(
  rawFilePath: string,
  options?: { ffprobePath?: string; generateId?: () => string }
): Promise<MediaAsset> {
  const filePath = normalizeAbsolutePath(rawFilePath)
  const stat = await fs.stat(filePath).catch((error) => {
    throw mapNodeFsError(error, 'Could not access the selected media file.')
  })

  if (!stat.isFile()) {
    throw new IpcAppError('INVALID_PATH', 'Selected media path is not a regular file.')
  }

  // Ensure the file is readable without loading it into memory.
  const handle = await fs.open(filePath, 'r').catch((error) => {
    throw mapNodeFsError(error, 'Media file cannot be opened for reading.')
  })
  await handle.close().catch(() => undefined)

  if (stat.size === 0) {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'This file is empty (0 bytes) and cannot be imported.')
  }

  const rawOutput = await runFfprobe(filePath, options?.ffprobePath ?? 'ffprobe')

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawOutput)
  } catch {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe returned malformed JSON metadata.')
  }

  return parseFfprobeOutput(parsedJson, {
    filePath,
    fileSizeBytes: stat.size,
    generateId: options?.generateId
  })
}

export async function analyzeMediaBatch(
  filePaths: readonly string[],
  options?: { concurrency?: number; ffprobePath?: string }
): Promise<{ imported: MediaAsset[]; failed: MediaImportFailure[] }> {
  const outcomes = await mapWithConcurrency(
    filePaths,
    options?.concurrency ?? MEDIA_ANALYSIS_CONCURRENCY,
    async (filePath) => {
      try {
        const asset = await analyzeMediaFile(filePath, { ffprobePath: options?.ffprobePath })
        return { ok: true as const, asset }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to analyze media file.'
        logger.warn('media', 'Failed to analyze imported file', {
          fileName: getMediaFileName(filePath),
          message
        })
        return {
          ok: false as const,
          failure: {
            filePath,
            fileName: getMediaFileName(filePath),
            message
          }
        }
      }
    }
  )

  const imported: MediaAsset[] = []
  const failed: MediaImportFailure[] = []

  for (const outcome of outcomes) {
    if (outcome.ok) {
      imported.push(outcome.asset)
    } else {
      failed.push(outcome.failure)
    }
  }

  logger.info('media', 'Completed batch media analysis', {
    total: filePaths.length,
    imported: imported.length,
    failed: failed.length
  })

  return { imported, failed }
}

export async function checkAssetsAvailability(
  assets: readonly { id: string; path: string }[]
): Promise<Record<string, boolean>> {
  const results = await mapWithConcurrency(
    assets,
    AVAILABILITY_CHECK_CONCURRENCY,
    async (asset) => {
      try {
        const normalized = normalizeAbsolutePath(asset.path)
        const stat = await fs.stat(normalized)
        return { id: asset.id, available: stat.isFile() }
      } catch {
        return { id: asset.id, available: false }
      }
    }
  )

  const availability: Record<string, boolean> = {}
  for (const item of results) {
    availability[item.id] = item.available
  }
  return availability
}

export interface ProbedAudioStream {
  audioIndex: number
  streamIndex: number
  codecName: string | null
  language: string | null
  title: string | null
  channels: number | null
  sampleRate: number | null
}

/**
 * Enumerates all audio streams inside a media file using FFprobe so multi-track
 * videos expose explicit, predictable audio stream selection for M11 transcription.
 */
function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y !== 0) {
    const t = y
    y = x % y
    x = t
  }
  return x || 1
}

function normalizeRotationDegrees(raw: unknown): 0 | 90 | 180 | 270 {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw.trim())
        : 0
  if (!Number.isFinite(num)) return 0
  const normalized = ((Math.round(num / 90) * 90) % 360 + 360) % 360
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized
  }
  return 0
}

function extractStreamRotation(stream: Record<string, unknown>): 0 | 90 | 180 | 270 {
  const tags =
    typeof stream['tags'] === 'object' && stream['tags'] !== null
      ? (stream['tags'] as Record<string, unknown>)
      : null
  if (tags && tags['rotate'] !== undefined) {
    const rot = normalizeRotationDegrees(tags['rotate'])
    if (rot !== 0) return rot
  }
  const sideDataList = Array.isArray(stream['side_data_list'])
    ? (stream['side_data_list'] as Array<Record<string, unknown>>)
    : []
  for (const item of sideDataList) {
    if (item && item['rotation'] !== undefined) {
      // FFprobe Display Matrix stores counter-clockwise angle (e.g. -90 for 90° CW portrait).
      const rot = normalizeRotationDegrees(item['rotation'])
      if (rot !== 0) return rot
    }
  }
  return 0
}

function formatAspectRatio(width: number, height: number): string {
  const d = gcd(width, height)
  const w = Math.max(1, Math.round(width / d))
  const h = Math.max(1, Math.round(height / d))
  // Guard against overly huge simplified ratios (e.g. 1919:1081)
  if (w > 100 || h > 100) {
    return `${(width / Math.max(1, height)).toFixed(2)}:1`
  }
  return `${w}:${h}`
}

function parseNonNegativeInt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && parsed >= 0) return parsed
  }
  return undefined
}

/**
 * Pure FFprobe parser producing rich M19.1 metadata (rotation, display dimensions, DAR/SAR,
 * full video & audio stream descriptors) without altering canonical `MediaAssetSchema` v1.
 */
export function parseDetailedFfprobeOutput(
  rawJson: unknown,
  context: { filePath: string; fileSizeBytes: number }
): DetailedMediaMetadata {
  if (typeof rawJson !== 'object' || rawJson === null || Array.isArray(rawJson)) {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe returned invalid metadata structure.')
  }

  const doc = rawJson as FfprobeOutput
  const rawStreams = Array.isArray(doc.streams)
    ? (doc.streams as Array<Record<string, unknown>>)
    : []
  const format =
    typeof doc.format === 'object' && doc.format !== null
      ? (doc.format as Record<string, unknown>)
      : {}

  const videoStreams: DetailedVideoStream[] = []
  const audioStreams: DetailedAudioStream[] = []
  let audioIndex = 0
  let primaryVideoRaw: Record<string, unknown> | null = null

  for (const s of rawStreams) {
    const codecType = s?.['codec_type']
    if (codecType === 'video') {
      const disp =
        typeof s['disposition'] === 'object' && s['disposition'] !== null
          ? (s['disposition'] as Record<string, unknown>)
          : null
      if (disp?.['attached_pic'] === 1) continue
      const width = parsePositiveInt(s['width'])
      const height = parsePositiveInt(s['height'])
      if (!width || !height) continue
      if (!primaryVideoRaw) primaryVideoRaw = s

      const rotationDegrees = extractStreamRotation(s)
      const swapped = rotationDegrees === 90 || rotationDegrees === 270
      const displayWidth = swapped ? height : width
      const displayHeight = swapped ? width : height
      const sarRaw = parseNonEmptyString(s['sample_aspect_ratio'])
      const sampleAspectRatio = sarRaw && sarRaw !== '0:1' && sarRaw !== 'N/A' ? sarRaw : null
      const darRaw = parseNonEmptyString(s['display_aspect_ratio'])
      const displayAspectRatio =
        !swapped && darRaw && darRaw !== '0:1' && darRaw !== 'N/A'
          ? darRaw
          : formatAspectRatio(displayWidth, displayHeight)
      const fps =
        parseRationalFrameRate(s['avg_frame_rate']) ?? parseRationalFrameRate(s['r_frame_rate'])

      videoStreams.push({
        streamIndex: typeof s['index'] === 'number' ? s['index'] : videoStreams.length,
        codecName: parseNonEmptyString(s['codec_name']) ?? null,
        profile: parseNonEmptyString(s['profile']) ?? null,
        width,
        height,
        displayWidth,
        displayHeight,
        rotationDegrees,
        sampleAspectRatio,
        displayAspectRatio,
        fpsNumerator: fps?.numerator ?? null,
        fpsDenominator: fps?.denominator ?? null,
        pixelFormat: parseNonEmptyString(s['pix_fmt']) ?? null,
        durationUs: parseDurationUs(s['duration']) ?? null,
        bitRate: parseNonNegativeInt(s['bit_rate']) ?? null
      })
    } else if (codecType === 'audio') {
      const tags =
        typeof s['tags'] === 'object' && s['tags'] !== null
          ? (s['tags'] as Record<string, unknown>)
          : {}
      audioStreams.push({
        audioIndex,
        streamIndex: typeof s['index'] === 'number' ? s['index'] : audioIndex,
        codecName: parseNonEmptyString(s['codec_name']) ?? null,
        sampleRate: parsePositiveInt(s['sample_rate']) ?? null,
        channels: parsePositiveInt(s['channels']) ?? null,
        channelLayout: parseNonEmptyString(s['channel_layout']) ?? null,
        language: parseNonEmptyString(tags['language']) ?? null,
        title: parseNonEmptyString(tags['title']) ?? null,
        durationUs: parseDurationUs(s['duration']) ?? null,
        bitRate: parseNonNegativeInt(s['bit_rate']) ?? null
      })
      audioIndex += 1
    }
  }

  if (videoStreams.length === 0 && audioStreams.length === 0) {
    throw new IpcAppError(
      'UNSUPPORTED_MEDIA',
      'No supported video, audio, or image streams were found in this file.'
    )
  }

  const containerFormat = parseNonEmptyString(format['format_name']) ?? null
  const primaryVideo = videoStreams[0] ?? null
  const isImage =
    primaryVideoRaw !== null &&
    isImageFormat(containerFormat ?? undefined, primaryVideoRaw as FfprobeStream, context.filePath)
  const mediaType: DetailedMediaMetadata['mediaType'] = primaryVideo
    ? isImage
      ? 'image'
      : 'video'
    : 'audio'

  const durationUs =
    mediaType === 'image'
      ? 0
      : (parseDurationUs(format['duration']) ??
        primaryVideo?.durationUs ??
        audioStreams[0]?.durationUs ??
        0)

  return DetailedMediaMetadataSchema.parse({
    mediaType,
    durationUs,
    containerFormat,
    fileSizeBytes: context.fileSizeBytes,
    bitRate: parseNonNegativeInt(format['bit_rate']) ?? null,
    width: primaryVideo?.width ?? null,
    height: primaryVideo?.height ?? null,
    displayWidth: primaryVideo?.displayWidth ?? null,
    displayHeight: primaryVideo?.displayHeight ?? null,
    rotationDegrees: primaryVideo?.rotationDegrees ?? 0,
    sampleAspectRatio: primaryVideo?.sampleAspectRatio ?? null,
    displayAspectRatio: primaryVideo?.displayAspectRatio ?? null,
    fpsNumerator: mediaType === 'video' ? (primaryVideo?.fpsNumerator ?? null) : null,
    fpsDenominator: mediaType === 'video' ? (primaryVideo?.fpsDenominator ?? null) : null,
    videoStreams,
    audioStreams
  })
}

export async function probeDetailedMediaMetadata(
  rawFilePath: string,
  options?: { ffprobePath?: string }
): Promise<DetailedMediaMetadata> {
  const filePath = normalizeAbsolutePath(rawFilePath)
  const stat = await fs.stat(filePath).catch((error) => {
    throw mapNodeFsError(error, 'Could not access the selected media file.')
  })
  if (!stat.isFile()) {
    throw new IpcAppError('INVALID_PATH', 'Media path is not a regular file.')
  }
  if (stat.size === 0) {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'This file is empty (0 bytes).')
  }

  const rawOutput = await runFfprobe(filePath, options?.ffprobePath ?? 'ffprobe')
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawOutput)
  } catch {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe returned malformed JSON metadata.')
  }
  return parseDetailedFfprobeOutput(parsedJson, { filePath, fileSizeBytes: stat.size })
}

export async function probeAudioStreams(
  rawFilePath: string,
  options?: { ffprobePath?: string }
): Promise<ProbedAudioStream[]> {
  const filePath = normalizeAbsolutePath(rawFilePath)
  const stat = await fs.stat(filePath).catch((error) => {
    throw mapNodeFsError(error, 'Could not access the selected media file.')
  })
  if (!stat.isFile()) {
    throw new IpcAppError('INVALID_PATH', 'Media path is not a regular file.')
  }

  const rawOutput = await runFfprobe(filePath, options?.ffprobePath ?? 'ffprobe')
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawOutput)
  } catch {
    throw new IpcAppError('UNSUPPORTED_MEDIA', 'FFprobe returned malformed JSON metadata.')
  }

  if (typeof parsedJson !== 'object' || parsedJson === null) {
    return []
  }
  const streams = Array.isArray((parsedJson as FfprobeOutput).streams)
    ? ((parsedJson as FfprobeOutput).streams as Array<Record<string, unknown>>)
    : []

  const audioStreams: ProbedAudioStream[] = []
  let audioIndex = 0
  for (const stream of streams) {
    if (stream?.['codec_type'] !== 'audio') continue
    const tags =
      typeof stream['tags'] === 'object' && stream['tags'] !== null
        ? (stream['tags'] as Record<string, unknown>)
        : {}
    audioStreams.push({
      audioIndex,
      streamIndex: typeof stream['index'] === 'number' ? stream['index'] : audioIndex,
      codecName: parseNonEmptyString(stream['codec_name']) ?? null,
      language: parseNonEmptyString(tags['language']) ?? null,
      title: parseNonEmptyString(tags['title']) ?? null,
      channels: parsePositiveInt(stream['channels']) ?? null,
      sampleRate: parsePositiveInt(stream['sample_rate']) ?? null
    })
    audioIndex += 1
  }
  return audioStreams
}
