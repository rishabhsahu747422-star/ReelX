import type { TranscriptSegment } from './analysis'

export interface TranscriptMatch {
  segmentId: string
  index: number
  matchCount: number
  ranges: Array<{ start: number; end: number }>
}

/**
 * Case-insensitive word/phrase search over actual transcript segments.
 * Returns matching segment references and character highlight ranges.
 */
export function searchTranscriptSegments(
  segments: readonly TranscriptSegment[],
  rawQuery: string
): { matches: TranscriptMatch[]; matchedIds: Set<string>; totalHits: number } {
  const query = rawQuery.trim().toLowerCase()
  if (!query) {
    return { matches: [], matchedIds: new Set(), totalHits: 0 }
  }

  const matches: TranscriptMatch[] = []
  const matchedIds = new Set<string>()
  let totalHits = 0

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!
    const lowerText = seg.text.toLowerCase()
    const ranges: Array<{ start: number; end: number }> = []

    let searchFrom = 0
    while (searchFrom <= lowerText.length - query.length) {
      const idx = lowerText.indexOf(query, searchFrom)
      if (idx === -1) break
      ranges.push({ start: idx, end: idx + query.length })
      searchFrom = idx + Math.max(1, query.length)
    }

    if (ranges.length > 0) {
      matchedIds.add(seg.segmentId)
      totalHits += ranges.length
      matches.push({
        segmentId: seg.segmentId,
        index: i,
        matchCount: ranges.length,
        ranges
      })
    }
  }

  return { matches, matchedIds, totalHits }
}

/**
 * Formats integer microseconds as HH:MM:SS.mmm (or MM:SS.mmm when < 1 hour).
 */
export function formatTranscriptTimestamp(timeUs: number): string {
  if (!Number.isFinite(timeUs) || timeUs <= 0) return '00:00.000'
  const totalMs = Math.floor(timeUs / 1000)
  const ms = totalMs % 1000
  const totalSec = Math.floor(totalMs / 1000)
  const sec = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const min = totalMin % 60
  const hours = Math.floor(totalMin / 60)
  const core = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${core}` : core
}

/**
 * Normalizes text for overlap duplicate comparison across chunk boundaries.
 */
function normalizeTextToken(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim()
}

/**
 * Merges transcript segments emitted by an overlapping subsequent audio chunk
 * without losing dialogue or duplicating boundary sentences.
 */
export function mergeChunkSegments(
  existing: readonly TranscriptSegment[],
  incoming: readonly TranscriptSegment[],
  overlapBoundaryUs: number
): TranscriptSegment[] {
  if (existing.length === 0) return [...incoming]
  if (incoming.length === 0) return [...existing]

  const merged = [...existing]
  for (const candidate of incoming) {
    const isDuplicate = merged.some((prev) => {
      // Only consider near-boundary segments for overlap deduplication.
      if (prev.endUs < overlapBoundaryUs - 500_000) return false
      const overlapStart = Math.max(prev.startUs, candidate.startUs)
      const overlapEnd = Math.min(prev.endUs, candidate.endUs)
      const overlaps = overlapEnd > overlapStart
      if (!overlaps) return false

      const a = normalizeTextToken(prev.text)
      const b = normalizeTextToken(candidate.text)
      return a.length > 0 && a === b
    })

    if (!isDuplicate) {
      merged.push(candidate)
    }
  }

  return merged.sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
}

/**
 * Validates canonical transcript segment invariants:
 * - startUs >= 0 and startUs < endUs
 * - Monotonically ordered by startUs
 * - No segment ending past sourceDurationUs (when > 0, with 250ms muxer tolerance)
 * - Word timestamps, if present, stay ordered within segment bounds
 */
export function validateTranscriptSegments(
  segments: readonly TranscriptSegment[],
  sourceDurationUs: number
): { valid: true } | { valid: false; reason: string } {
  const maxAllowedEndUs = sourceDurationUs > 0 ? sourceDurationUs + 250_000 : Number.MAX_SAFE_INTEGER
  let prevStartUs = 0

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!
    if (seg.startUs < 0 || seg.endUs <= seg.startUs) {
      return {
        valid: false,
        reason: `Segment ${seg.segmentId} has invalid bounds [${seg.startUs}, ${seg.endUs}].`
      }
    }
    if (i > 0 && seg.startUs < prevStartUs) {
      return {
        valid: false,
        reason: `Segment ${seg.segmentId} is out of chronological order (${seg.startUs} < ${prevStartUs}).`
      }
    }
    if (seg.endUs > maxAllowedEndUs) {
      return {
        valid: false,
        reason: `Segment ${seg.segmentId} endUs (${seg.endUs}) exceeds sourceDurationUs (${sourceDurationUs}).`
      }
    }
    if (seg.words) {
      for (const word of seg.words) {
        if (word.startUs < 0 || word.endUs < word.startUs) {
          return {
            valid: false,
            reason: `Word timestamp invalid inside segment ${seg.segmentId}.`
          }
        }
      }
    }
    prevStartUs = seg.startUs
  }
  return { valid: true }
}
