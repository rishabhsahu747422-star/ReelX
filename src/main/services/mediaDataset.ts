import { createHash } from 'node:crypto'
import type {
  AudioPreparationSegment,
  SilenceInterval
} from '@shared/analysis'

/**
 * Splits a media file's audio track into deterministic, bounded analysis segments
 * using integer microsecond timestamps.
 *
 * When cached silence intervals are available, boundaries snap cleanly to silence
 * midpoints near each target segment length so spoken phrases and musical sections
 * are not needlessly chopped in half.
 */
export function buildAudioPreparationSegments(params: {
  durationUs: number
  audioStreamIndex: number
  segmentDurationMs?: number
  silenceIntervals?: readonly SilenceInterval[]
}): AudioPreparationSegment[] {
  const durationUs = Math.max(0, Math.round(params.durationUs))
  if (durationUs <= 0) return []

  const targetUs = Math.max(1_000_000, Math.round((params.segmentDurationMs ?? 15_000) * 1000))
  const silences = params.silenceIntervals
    ? [...params.silenceIntervals].sort((a, b) => a.startUs - b.startUs)
    : []

  const boundaries: Array<{ timeUs: number; aligned: boolean }> = [{ timeUs: 0, aligned: false }]
  let cursorUs = 0
  const snapWindowUs = Math.round(targetUs * 0.35)
  const minSegmentUs = Math.min(durationUs, Math.max(1_000_000, Math.round(targetUs * 0.4)))

  while (cursorUs + targetUs < durationUs) {
    const idealUs = cursorUs + targetUs
    let chosenUs = idealUs
    let aligned = false

    // Look for a silence interval whose midpoint lies cleanly inside [ideal - window, ideal + window].
    let bestDist = snapWindowUs + 1
    for (const sil of silences) {
      const midUs = sil.startUs + Math.floor(sil.durationUs / 2)
      if (midUs <= cursorUs + minSegmentUs) continue
      if (midUs >= durationUs - 500_000) continue
      const dist = Math.abs(midUs - idealUs)
      if (dist <= snapWindowUs && dist < bestDist) {
        bestDist = dist
        chosenUs = midUs
        aligned = true
      }
    }

    if (chosenUs <= cursorUs) {
      chosenUs = Math.min(durationUs, cursorUs + targetUs)
      aligned = false
    }

    boundaries.push({ timeUs: chosenUs, aligned })
    cursorUs = chosenUs
  }

  boundaries.push({ timeUs: durationUs, aligned: false })

  const segments: AudioPreparationSegment[] = []
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const startUs = boundaries[i]!.timeUs
    const endUs = boundaries[i + 1]!.timeUs
    const segDurUs = endUs - startUs
    if (segDurUs <= 0) continue

    const containsSilence = silences.some(
      (sil) => sil.endUs > startUs && sil.startUs < endUs
    )
    segments.push({
      segmentId: `aseg_${String(i + 1).padStart(4, '0')}`,
      index: segments.length,
      startUs,
      endUs,
      durationUs: segDurUs,
      alignedWithSilence: boundaries[i + 1]!.aligned,
      containsSilence,
      audioStreamIndex: params.audioStreamIndex
    })
  }

  return segments
}

export function computeDatasetFingerprint(parts: {
  projectId: string
  assetId: string
  sourceAvailable: boolean
  durationUs: number
  scenesKey: string | null
  scenesVersion: string | null
  visualKey: string | null
  visualVersion: string | null
  speechKey: string | null
  speechVersion: string | null
  audioKey: string | null
  audioVersion: string | null
  audioSegmentDurationMs: number
}): string {
  const material = [
    'reelx-media-dataset-v1',
    parts.projectId,
    parts.assetId,
    String(parts.sourceAvailable),
    String(parts.durationUs),
    `sc:${parts.scenesKey ?? ''}:${parts.scenesVersion ?? ''}`,
    `vi:${parts.visualKey ?? ''}:${parts.visualVersion ?? ''}`,
    `sp:${parts.speechKey ?? ''}:${parts.speechVersion ?? ''}`,
    `au:${parts.audioKey ?? ''}:${parts.audioVersion ?? ''}`,
    `seg:${parts.audioSegmentDurationMs}`
  ].join('|')
  return createHash('sha256').update(material).digest('hex')
}
