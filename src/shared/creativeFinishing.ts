import type { CreativeDraftProposedClip } from './creativeTimelineDraft'
import type { AssetFootageUnderstanding } from './footageUnderstanding'
import type { Keyframe } from './editingTools'
import { buildSpeechDuckingIntervals, evaluateDuckingMultiplier, DEFAULT_DUCK_RAMP_US } from './audioDucking'
import { TextOverlaySchema, type TextOverlay } from './textOverlays'

/** Maps actual transcript timestamps into the new edit. Never invents speech or timestamps. */
export function collectEditSpeech(
  clips: readonly CreativeDraftProposedClip[],
  understandings: Readonly<Record<string, AssetFootageUnderstanding | undefined>>,
  muted: boolean
): Array<{ clipId: string; startUs: number; endUs: number; text: string }> {
  if (muted) return []
  const result: Array<{ clipId: string; startUs: number; endUs: number; text: string }> = []
  for (const clip of clips) {
    const seen = new Set<string>()
    for (const ref of understandings[clip.assetId]?.segments.flatMap((segment) => segment.speechSegments) ?? []) {
      const key = `${ref.startUs}|${ref.endUs}|${ref.text}`
      if (seen.has(key)) continue
      seen.add(key)
      const start = Math.max(ref.startUs, clip.sourceStartUs)
      const end = Math.min(ref.endUs, clip.sourceEndUs)
      if (end <= start) continue
      result.push({
        clipId: clip.clipId,
        startUs: clip.timelineStartUs + Math.round((start - clip.sourceStartUs) / clip.playbackRate),
        endUs: Math.min(clip.timelineEndUs, clip.timelineStartUs + Math.round((end - clip.sourceStartUs) / clip.playbackRate)),
        // Without word timings, don't display a complete sentence if only part is audible.
        text: start === ref.startUs && end === ref.endUs ? ref.text.trim() : ''
      })
    }
  }
  return result.filter((s) => s.endUs > s.startUs).sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
}

export function createSpeechCaptions(
  speech: ReturnType<typeof collectEditSpeech>,
  outputWidth: number
): TextOverlay[] {
  const overlays: TextOverlay[] = []
  for (const s of speech) {
    if (!s.text || s.endUs - s.startUs < 250_000) continue
    const startUs = Math.max(s.startUs, overlays[overlays.length - 1]?.endUs ?? 0)
    if (s.endUs - startUs < 250_000) continue
    overlays.push(TextOverlaySchema.parse({
      id: `cc_${s.clipId.slice(0, 90)}_${overlays.length}`,
      clipId: s.clipId,
      startUs,
      endUs: s.endUs,
      text: s.text.slice(0, 500),
      kind: 'caption',
      fontFamily: /[\u0900-\u097f]/u.test(s.text) ? 'Nirmala UI' : 'Arial',
      fontSize: Math.max(24, Math.min(56, Math.round(outputWidth * 0.035))),
      positionY: 0.86,
      backgroundOpacity: 0.55,
      fadeInUs: 0,
      fadeOutUs: 0
    }))
  }
  return overlays
}

/** Editable gain automation, shared by existing preview and FFmpeg audio effect compilers. */
export function createMusicGainKeyframes(
  speech: ReadonlyArray<{ startUs: number; endUs: number }>,
  musicStartUs: number,
  durationUs: number
): Keyframe[] {
  let intervals = buildSpeechDuckingIntervals(
    speech.map((s) => ({ startUs: s.startUs - musicStartUs, endUs: s.endUs - musicStartUs })),
    { maxDurationUs: durationUs, mergeGapUs: 2 * DEFAULT_DUCK_RAMP_US }
  )
  // Stay below the existing 200-key limit. Conservatively keep music down if many
  // speech intervals would otherwise exceed it; never silently drop later speech.
  if (intervals.length > 45) intervals = [{ startUs: intervals[0]!.startUs, endUs: intervals[intervals.length - 1]!.endUs }]
  const fadeUs = Math.min(400_000, Math.floor(durationUs / 2))
  const points = new Set([0, fadeUs, durationUs - fadeUs, durationUs])
  for (const s of intervals) {
    for (const t of [s.startUs - DEFAULT_DUCK_RAMP_US, s.startUs, s.endUs, s.endUs + DEFAULT_DUCK_RAMP_US]) {
      points.add(Math.min(durationUs, Math.max(0, t)))
    }
  }
  return [...points].sort((a, b) => a - b).map((timeUs) => ({
    timeUs,
    value: 0.32 * evaluateDuckingMultiplier(intervals, timeUs) *
      (fadeUs ? Math.min(1, timeUs / fadeUs, (durationUs - timeUs) / fadeUs) : 1),
    interpolation: 'linear' as const
  }))
}
