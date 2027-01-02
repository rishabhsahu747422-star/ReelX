import { z } from 'zod'
import type { CreativeDraftProposedClip } from './creativeTimelineDraft'
import type { AssetFootageUnderstanding } from './footageUnderstanding'
import type { Keyframe } from './editingTools'
import { buildSpeechDuckingIntervals, evaluateDuckingMultiplier, DEFAULT_DUCK_RAMP_US } from './audioDucking'
import { TextOverlaySchema, type TextOverlay } from './textOverlays'

export const CaptionStyleSchema = z.enum(['clean', 'impact', 'boxed'])
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>
export const CAPTION_STYLES: Record<CaptionStyle, string> = { clean: 'Clean outline', impact: 'Impact yellow', boxed: 'Dark label' }

type CaptionWord = { startUs: number; endUs: number; word: string }
type EditSpeech = { clipId: string; startUs: number; endUs: number; text: string; words?: CaptionWord[] }

/** Maps actual transcript timestamps into the new edit. Never invents speech or timestamps. */
export function collectEditSpeech(
  clips: readonly CreativeDraftProposedClip[],
  understandings: Readonly<Record<string, AssetFootageUnderstanding | undefined>>,
  muted: boolean
): EditSpeech[] {
  if (muted) return []
  const result: EditSpeech[] = []
  for (const clip of clips) {
    const seen = new Set<string>()
    for (const ref of understandings[clip.assetId]?.segments.flatMap((segment) => segment.speechSegments) ?? []) {
      const key = `${ref.startUs}|${ref.endUs}|${ref.text}`
      if (seen.has(key)) continue
      seen.add(key)
      const start = Math.max(ref.startUs, clip.sourceStartUs)
      const end = Math.min(ref.endUs, clip.sourceEndUs)
      if (end <= start) continue
      const complete = start === ref.startUs && end === ref.endUs
      const mapTime = (timeUs: number) => Math.min(clip.timelineEndUs,
        clip.timelineStartUs + Math.round((timeUs - clip.sourceStartUs) / clip.playbackRate))
      const sourceWords = ref.words ?? []
      // Word timing is usable only when it accounts for the retained transcript, with
      // ordered, valid intervals. Never invent evenly-spaced word timestamps.
      const normalized = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '')
      const validWords = complete && sourceWords.length > 0 &&
        normalized(sourceWords.map(w => w.word).join(' ')) === normalized(ref.text) &&
        sourceWords.every((w,i) => w.word.trim() && w.endUs > w.startUs && w.startUs >= start &&
          w.endUs <= end && (i === 0 || w.startUs >= sourceWords[i-1]!.endUs))
      result.push({
        clipId: clip.clipId,
        startUs: clip.timelineStartUs + Math.round((start - clip.sourceStartUs) / clip.playbackRate),
        endUs: Math.min(clip.timelineEndUs, clip.timelineStartUs + Math.round((end - clip.sourceStartUs) / clip.playbackRate)),
        // Without word timings, don't display a complete sentence if only part is audible.
        text: complete ? ref.text.trim() : '',
        ...(validWords ? { words: sourceWords.map(w => ({ ...w, startUs: mapTime(w.startUs), endUs: mapTime(w.endUs) })) } : {})
      })
    }
  }
  return result.filter((s) => s.endUs > s.startUs).sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
}

/** Short caption cards follow actual word intervals when available. Older cached
 * segment-only transcripts still render exactly as supplied, at their real times. */
export function createSpeechCaptions(
  speech: ReturnType<typeof collectEditSpeech>,
  outputWidth: number,
  outputHeight = Math.round(outputWidth * 9 / 16),
  style: CaptionStyle = 'clean'
): TextOverlay[] {
  const overlays: TextOverlay[] = []
  const shortSide = Math.min(outputWidth, outputHeight)
  const fontSize = Math.max(24, Math.min(style === 'impact' ? 84 : 72, Math.round(shortSide * (style === 'impact' ? 0.054 : style === 'boxed' ? 0.043 : 0.047))))
  const maxWords = style === 'impact' ? 4 : 5
  const maxChars = style === 'impact' ? 24 : 30
  for (const s of speech) {
    if (!s.text || s.endUs - s.startUs < 250_000) continue
    const groups: CaptionWord[][] = []
    for (const word of s.words ?? []) {
      const group = groups.at(-1)
      if (!group || group.length >= maxWords || (group.map(w => w.word.trim()).join(' ') + ' ' + word.word.trim()).length > maxChars ||
        word.startUs - group.at(-1)!.endUs > 500_000) groups.push([word])
      else group.push(word)
    }
    // Merge an extremely short card with its adjacent card rather than flash a
    // single word too quickly or omit it. All timing still comes from Whisper.
    for (let i = 0; i < groups.length && groups.length > 1; ) {
      const group = groups[i]!
      const durationUs = group.at(-1)!.endUs - group[0]!.startUs
      if (durationUs >= 250_000) { i++; continue }
      if (i > 0) { groups[i-1]!.push(...group); groups.splice(i,1) }
      else { groups[1]!.unshift(...group); groups.shift() }
    }
    const cards = groups.length ? groups.map(group => ({
      text: group.map(word => word.word.trim()).join(' '),
      startUs: group[0]!.startUs, endUs: group.at(-1)!.endUs
    })) : [{text:s.text,startUs:s.startUs,endUs:s.endUs}]
    for (const card of cards) {
      const startUs = Math.max(card.startUs, overlays[overlays.length - 1]?.endUs ?? 0)
      if (card.endUs - startUs < 250_000) continue
      overlays.push(TextOverlaySchema.parse({
        id: `cc_${s.clipId.slice(0, 90)}_${overlays.length}`,
        clipId: s.clipId,
        startUs,
        endUs: card.endUs,
        text: card.text.slice(0, 500),
        kind: 'caption',
        fontFamily: /[\u0900-\u097f]/u.test(card.text) ? 'Nirmala UI' : 'Segoe UI',
        fontSize,
        positionY: outputHeight > outputWidth ? 0.80 : 0.85,
        colorHex: style === 'impact' ? '#F8D44F' : '#FFFFFF',
        backgroundHex: style === 'boxed' ? '#111111' : null,
        backgroundOpacity: style === 'boxed' ? 0.82 : 0,
        fadeInUs: style === 'impact' && card.endUs - startUs >= 400_000 ? 60_000 : 0,
        fadeOutUs: 0
      }))
    }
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

/** Sparse cut accents, never on known dialogue. A user-selected short audio
 * asset is reused only at editorial reveals or meaningful source changes. */
export function selectSoundAccentCuts(
  clips: readonly CreativeDraftProposedClip[],
  speech: ReadonlyArray<{ startUs: number; endUs: number }>,
  accentDurationUs: number
): number[] {
  const result: number[] = []
  for (let i = 1; i < clips.length && result.length < 4; i++) {
    const clip = clips[i]!, prev = clips[i - 1]!
    const at = clip.timelineStartUs
    const meaningful = ['peak', 'ending'].includes(clip.role) || clip.assetId !== prev.assetId
    if (!meaningful || clip.durationUs < accentDurationUs || (result.length && at - result.at(-1)! < 4_000_000)) continue
    if (speech.some(s => s.startUs < at + accentDurationUs + 150_000 && s.endUs > at - 150_000)) continue
    result.push(at)
  }
  return result
}
