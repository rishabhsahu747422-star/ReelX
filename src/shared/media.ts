import type { MediaAsset } from './project'

/**
 * Pure media formatting and path helpers shared by main and renderer.
 * Zero Node.js or DOM dependencies.
 */

export function getMediaFileName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

export function normalizeMediaPathKey(filePath: string): string {
  return filePath.trim().replace(/\//g, '\\').toLowerCase()
}

export function formatDurationUs(durationUs: number): string {
  if (!Number.isFinite(durationUs) || durationUs <= 0) return '0:00'
  const totalSeconds = Math.floor(durationUs / 1_000_000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatFileSize(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'Unknown'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex] ?? 'KB'}`
}

export function formatContainerFormat(rawFormat?: string): string {
  if (!rawFormat) return 'Unknown'
  const lower = rawFormat.toLowerCase()
  if (lower.includes('mp4') || lower.includes('mov')) return 'MP4 / MOV'
  if (lower.includes('matroska') && lower.includes('webm')) return 'MKV / WebM'
  if (lower.includes('webm')) return 'WebM'
  if (lower.includes('matroska')) return 'MKV'
  if (lower === 'mp3') return 'MP3'
  if (lower === 'wav') return 'WAV'
  if (lower === 'aac') return 'AAC'
  if (lower.includes('png')) return 'PNG'
  if (lower.includes('jpeg') || lower.includes('mjpeg') || lower.includes('image2')) return 'JPEG'
  if (lower.includes('webp')) return 'WebP'
  return rawFormat.split(',')[0]?.toUpperCase() ?? rawFormat.toUpperCase()
}

export function hasAudioStream(asset: MediaAsset): boolean {
  return Boolean(asset.audioCodec || asset.audioChannels || asset.audioSampleRate)
}
