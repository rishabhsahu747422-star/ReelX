import type { TranscriptionResult } from './analysis'
import { TextOverlaySchema, type TextOverlay } from './textOverlays'

/**
 * Pure SRT/ASS subtitle import, export, and Whisper-transcript-to-caption conversion.
 *
 * Security invariants:
 * - Zero shell/FFmpeg calls.
 * - Every emitted overlay is validated against `TextOverlaySchema`.
 * - Preserves full UTF-8 (English, Hindi Devanagari, Hinglish).
 */

function formatSrtTimestamp(timeUs: number): string {
  const safe = Math.max(0, Math.round(timeUs))
  const totalMs = Math.floor(safe / 1000)
  const ms = totalMs % 1000
  const totalSec = Math.floor(totalMs / 1000)
  const sec = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const min = totalMin % 60
  const hrs = Math.floor(totalMin / 60)
  return `${String(hrs).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function parseSrtTimestampUs(raw: string): number | null {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(raw.trim())
  if (!match) return null
  const hrs = Number(match[1])
  const min = Number(match[2])
  const sec = Number(match[3])
  const ms = Number(match[4])
  if (!Number.isFinite(hrs) || !Number.isFinite(min) || !Number.isFinite(sec) || !Number.isFinite(ms)) {
    return null
  }
  return ((hrs * 3600 + min * 60 + sec) * 1000 + ms) * 1000
}

/**
 * Exports enabled text overlays (sorted chronologically) as a standard UTF-8 SRT document.
 */
export function exportOverlaysToSrt(overlays: readonly TextOverlay[]): string {
  const active = [...overlays]
    .filter((o) => o.enabled && o.endUs > o.startUs && o.text.trim().length > 0)
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)

  const blocks: string[] = []
  for (let i = 0; i < active.length; i += 1) {
    const ov = active[i]!
    const text = ov.text.replace(/\r\n|\r/g, '\n').trim()
    blocks.push(`${i + 1}\n${formatSrtTimestamp(ov.startUs)} --> ${formatSrtTimestamp(ov.endUs)}\n${text}`)
  }
  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '')
}

/**
 * Parses UTF-8 SRT content into validated ReelX `TextOverlay[]` caption items.
 */
export function parseSrtToOverlays(
  srtText: string,
  options?: {
    idPrefix?: string
    fontFamily?: string
    fontSize?: number
    maxItems?: number
  }
): { overlays: TextOverlay[]; skipped: number } {
  const normalized = srtText.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n').trim()
  if (!normalized) return { overlays: [], skipped: 0 }

  const idPrefix = (options?.idPrefix ?? 'srt').replace(/[^a-zA-Z0-9_-]/g, '') || 'srt'
  const fontFamily = options?.fontFamily ?? 'Arial'
  const fontSize = options?.fontSize ?? 42
  const maxItems = Math.max(1, Math.min(200, options?.maxItems ?? 200))

  const blocks = normalized.split(/\n{2,}/)
  const overlays: TextOverlay[] = []
  let skipped = 0

  for (let i = 0; i < blocks.length; i += 1) {
    if (overlays.length >= maxItems) {
      skipped += blocks.length - i
      break
    }
    const lines = blocks[i]!.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length < 2) {
      skipped += 1
      continue
    }
    const tsLineIdx = lines[0]!.includes('-->') ? 0 : lines[1]!.includes('-->') ? 1 : -1
    if (tsLineIdx === -1) {
      skipped += 1
      continue
    }
    const [startRaw, endRaw] = lines[tsLineIdx]!.split('-->')
    const startUs = startRaw ? parseSrtTimestampUs(startRaw) : null
    const endUs = endRaw ? parseSrtTimestampUs(endRaw) : null
    const text = lines
      .slice(tsLineIdx + 1)
      .join('\n')
      .replace(/<[^>]{1,32}>/g, '')
      .trim()
      .slice(0, 500)

    if (startUs === null || endUs === null || endUs <= startUs || !text) {
      skipped += 1
      continue
    }

    const parsed = TextOverlaySchema.safeParse({
      id: `${idPrefix}_${String(overlays.length + 1).padStart(4, '0')}`,
      clipId: null,
      startUs,
      endUs,
      kind: 'caption',
      text,
      fontFamily,
      fontSize,
      colorHex: '#FFFFFF',
      backgroundHex: '#000000',
      backgroundOpacity: 0.55,
      positionX: 0.5,
      positionY: 0.86,
      alignment: 'center',
      fadeInUs: 80_000,
      fadeOutUs: 80_000,
      enabled: true
    })
    if (parsed.success) {
      overlays.push(parsed.data)
    } else {
      skipped += 1
    }
  }

  return { overlays, skipped }
}

/**
 * Converts a Whisper `TranscriptionResult` into editable caption overlays mapped to a
 * timeline clip's `[sourceStartUs, sourceEndUs] -> timelineStartUs` window.
 */
export function transcriptionToTextOverlays(
  transcription: Pick<TranscriptionResult, 'segments'>,
  options: {
    clipId: string | null
    sourceStartUs: number
    sourceEndUs: number
    timelineStartUs: number
    playbackRate?: number
    maxCharsPerLine?: number
    idPrefix?: string
  }
): TextOverlay[] {
  const rate = options.playbackRate && options.playbackRate > 0 ? options.playbackRate : 1
  const maxChars = Math.max(24, Math.min(120, options.maxCharsPerLine ?? 64))
  const idPrefix = (options.idPrefix ?? 'cap').replace(/[^a-zA-Z0-9_-]/g, '') || 'cap'
  const out: TextOverlay[] = []

  for (let i = 0; i < transcription.segments.length; i += 1) {
    const seg = transcription.segments[i]!
    const text = seg.text.trim().replace(/\s+/g, ' ')
    if (!text) continue

    const overlapStart = Math.max(seg.startUs, options.sourceStartUs)
    const overlapEnd = Math.min(seg.endUs, options.sourceEndUs)
    if (overlapEnd <= overlapStart) continue

    const tlStartUs = options.timelineStartUs + Math.round((overlapStart - options.sourceStartUs) / rate)
    const tlEndUs = options.timelineStartUs + Math.round((overlapEnd - options.sourceStartUs) / rate)
    if (tlEndUs <= tlStartUs) continue

    // Wrap long utterances gently onto two lines for readability.
    const wrapped = wrapCaptionText(text, maxChars).slice(0, 500)
    const parsed = TextOverlaySchema.safeParse({
      id: `${idPrefix}_${String(out.length + 1).padStart(4, '0')}`,
      clipId: options.clipId,
      startUs: Math.max(0, tlStartUs),
      endUs: Math.max(tlStartUs + 100_000, tlEndUs),
      kind: 'caption',
      text: wrapped,
      fontFamily: 'Arial',
      fontSize: 42,
      colorHex: '#FFFFFF',
      backgroundHex: '#000000',
      backgroundOpacity: 0.55,
      positionX: 0.5,
      positionY: 0.86,
      alignment: 'center',
      fadeInUs: 60_000,
      fadeOutUs: 60_000,
      enabled: true
    })
    if (parsed.success) out.push(parsed.data)
    if (out.length >= 200) break
  }

  return out
}

function wrapCaptionText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const words = text.split(' ')
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (!current) {
      current = word
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  return lines.slice(0, 3).join('\n')
}
