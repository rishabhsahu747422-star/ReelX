import { z } from 'zod'
import type { SilenceInterval, VisualActivityCurve } from './analysis'
import type { ContentFormatProfile } from './contentFormats'
import type {
  AssetFootageUnderstanding,
  ProjectFootageUnderstanding,
  UnifiedSceneSegment,
  UnifiedSpeechRef
} from './footageUnderstanding'

/**
 * Pure deterministic Moment-Level Editorial Intelligence (M19.9).
 *
 * Design guarantees:
 * - Zero LLM calls, zero mocks, zero gym-specific hardcoded timestamps or fake rep counters.
 * - Uses ONLY real observed signals:
 *     1. Lightweight 2 Hz 64x36 grayscale `activityCurve` (`motionScores`, `sharpnessScores`).
 *     2. Whisper `speechSegments` (so speech-first edits never cut words mid-sentence).
 *     3. `silenceIntervals` (to trim dead non-speech pauses at scene edges).
 *     4. Registered `ContentFormatProfile.preferredPacing` & `audioStrategy`.
 * - Preserves integer microseconds strictly inside `[sceneStartUs, sceneEndUs]` and `[0, sourceDurationUs]`.
 * - Records explicit evidence signals & excluded regions so every trim decision is inspectable.
 */

export const MAX_EDITORIAL_MOMENTS_PER_SCENE = 8

export const EDITORIAL_MOMENT_KINDS = [
  'speech_utterance',
  'steady_action',
  'action_peak',
  'pose_hold',
  'establishing',
  'full_scene'
] as const
export type EditorialMomentKind = (typeof EDITORIAL_MOMENT_KINDS)[number]
export const EditorialMomentKindSchema = z.enum(EDITORIAL_MOMENT_KINDS)

export const ExcludedMomentRegionSchema = z
  .object({
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    reason: z.enum([
      'leading_spike_or_setup',
      'trailing_occlusion_or_walkaway',
      'leading_silence',
      'trailing_silence'
    ])
  })
  .strict()
export type ExcludedMomentRegion = z.infer<typeof ExcludedMomentRegionSchema>

export const EditorialMomentCandidateSchema = z
  .object({
    momentId: z.string().min(1).max(64),
    assetId: z.string().min(1).max(128),
    sceneId: z.string().min(1).max(64).nullable(),
    originalSceneStartUs: z.number().int().nonnegative(),
    originalSceneEndUs: z.number().int().positive(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    momentKind: EditorialMomentKindSchema,
    score: z.number().min(0).max(1),
    evidenceSignals: z.array(z.string().min(1).max(64)).max(12),
    excludedRegions: z.array(ExcludedMomentRegionSchema).max(8),
    reason: z.string().min(1).max(400),
    speechText: z.string().max(240).nullable()
  })
  .strict()
  .refine(
    (m) =>
      m.endUs > m.startUs &&
      m.durationUs === m.endUs - m.startUs &&
      m.startUs >= m.originalSceneStartUs &&
      m.endUs <= m.originalSceneEndUs,
    'EditorialMomentCandidate interval must stay strictly within its original scene bounds.'
  )
export type EditorialMomentCandidate = z.infer<typeof EditorialMomentCandidateSchema>

export interface MomentExtractionInputs {
  understanding: AssetFootageUnderstanding
  activityCurve?: VisualActivityCurve | null
  silenceIntervals?: readonly SilenceInterval[]
  formatProfile: ContentFormatProfile
  maxMomentsPerScene?: number
}

const MIN_TRIMMED_SCENE_FOR_ANOMALY_US = 4_000_000
const ANOMALY_SAFETY_MARGIN_US = 300_000
const SPEECH_LEAD_PAD_US = 120_000
const SPEECH_TAIL_PAD_US = 180_000
const MIN_ABSOLUTE_MOTION_SPIKE = 0.024

function fmtSec(us: number): string {
  return `${(Math.max(0, us) / 1_000_000).toFixed(2)}s`
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function robustMad(values: readonly number[], med: number): number {
  if (values.length === 0) return 0
  return 1.4826 * median(values.map((v) => Math.abs(v - med)))
}

interface CurveSample {
  timestampUs: number
  motion: number
  sharpness: number
  luma: number
}

function sliceActivityCurve(
  curve: VisualActivityCurve | null | undefined,
  startUs: number,
  endUs: number
): CurveSample[] {
  if (!curve || curve.timestampsUs.length === 0) return []
  const out: CurveSample[] = []
  for (let i = 0; i < curve.timestampsUs.length; i += 1) {
    const t = curve.timestampsUs[i]!
    if (t >= startUs && t <= endUs) {
      out.push({
        timestampUs: t,
        motion: curve.motionScores[i] ?? 0,
        sharpness: curve.sharpnessScores[i] ?? 0,
        luma: curve.meanLumas[i] ?? 128
      })
    }
  }
  return out
}

function isMotionOrOcclusionAnomaly(
  sample: CurveSample,
  idxInScene: number,
  motionThreshold: number,
  medSharp: number
): boolean {
  // First sample in a curve always has motionScore=0 (no previous frame); never treat as spike.
  if (idxInScene > 0 && sample.motion >= motionThreshold) return true
  if (medSharp > 40 && sample.sharpness > 0 && sample.sharpness < medSharp * 0.45) return true
  return false
}

function computeCleanSceneBounds(params: {
  segment: UnifiedSceneSegment
  activityCurve?: VisualActivityCurve | null
  silenceIntervals?: readonly SilenceInterval[]
  minKeepUs: number
}): {
  cleanStartUs: number
  cleanEndUs: number
  excludedRegions: ExcludedMomentRegion[]
  evidenceSignals: string[]
  curveSamples: CurveSample[]
} {
  const { segment, activityCurve, silenceIntervals, minKeepUs } = params
  let cleanStartUs = segment.startUs
  let cleanEndUs = segment.endUs
  const excludedRegions: ExcludedMomentRegion[] = []
  const evidenceSignals: string[] = []

  const sceneDurUs = segment.endUs - segment.startUs
  const curveSamples = sliceActivityCurve(activityCurve, segment.startUs, segment.endUs)

  // Coarse long-video samples rank candidates, but cannot justify precise edge trims.
  if (
    sceneDurUs >= MIN_TRIMMED_SCENE_FOR_ANOMALY_US &&
    curveSamples.length >= 6 &&
    (activityCurve?.sampleIntervalMs ?? Infinity) <= 1000
  ) {
    // Ignore sample 0 when estimating baseline motion (it's always 0 at clip start).
    const nonzeroMotions = curveSamples.slice(1).map((s) => s.motion)
    const medMotion = median(nonzeroMotions)
    const madMotion = robustMad(nonzeroMotions, medMotion)
    const medSharp = median(curveSamples.map((s) => s.sharpness))
    const motionThreshold = Math.max(
      MIN_ABSOLUTE_MOTION_SPIKE,
      medMotion * 3.0,
      medMotion + 4.0 * madMotion
    )

    // 1. Check leading 25% of scene for setup / camera-grab / lens-block spikes
    const leadCutoffUs = segment.startUs + Math.round(sceneDurUs * 0.25)
    let lastLeadAnomalyIdx = -1
    for (let i = 0; i < curveSamples.length; i += 1) {
      const s = curveSamples[i]!
      if (s.timestampUs > leadCutoffUs) break
      if (isMotionOrOcclusionAnomaly(s, i, motionThreshold, medSharp)) {
        lastLeadAnomalyIdx = i
      }
    }
    if (lastLeadAnomalyIdx >= 0) {
      const candidateStart = curveSamples[lastLeadAnomalyIdx]!.timestampUs + ANOMALY_SAFETY_MARGIN_US
      // Also advance to next clean sample timestamp if available
      const nextClean = curveSamples[lastLeadAnomalyIdx + 1]?.timestampUs
      const proposedStart = nextClean !== undefined ? Math.max(candidateStart, nextClean) : candidateStart
      if (proposedStart > cleanStartUs && cleanEndUs - proposedStart >= minKeepUs) {
        excludedRegions.push({
          startUs: cleanStartUs,
          endUs: Math.round(proposedStart),
          reason: 'leading_spike_or_setup'
        })
        cleanStartUs = Math.round(proposedStart)
        evidenceSignals.push('leading_spike_trimmed')
      }
    }

    // 2. Check trailing 25% of scene for walk-away / foreground occlusion / camera-grab spikes
    const trailStartUs = segment.endUs - Math.round(sceneDurUs * 0.25)
    let firstTrailAnomalyIdx = -1
    for (let i = curveSamples.length - 1; i >= 0; i -= 1) {
      const s = curveSamples[i]!
      if (s.timestampUs < trailStartUs) break
      if (isMotionOrOcclusionAnomaly(s, i, motionThreshold, medSharp)) {
        firstTrailAnomalyIdx = i
      } else if (firstTrailAnomalyIdx !== -1) {
        // Stop expanding backwards as soon as we hit two clean consecutive samples (~1s).
        const prev = i > 0 ? curveSamples[i - 1]! : null
        if (!prev || !isMotionOrOcclusionAnomaly(prev, i - 1, motionThreshold, medSharp)) {
          break
        }
      }
    }
    if (firstTrailAnomalyIdx >= 0) {
      const anomalyTs = curveSamples[firstTrailAnomalyIdx]!.timestampUs
      const proposedEnd = Math.max(cleanStartUs + minKeepUs, anomalyTs - ANOMALY_SAFETY_MARGIN_US)
      if (proposedEnd < cleanEndUs && proposedEnd - cleanStartUs >= minKeepUs) {
        excludedRegions.push({
          startUs: Math.round(proposedEnd),
          endUs: cleanEndUs,
          reason: 'trailing_occlusion_or_walkaway'
        })
        cleanEndUs = Math.round(proposedEnd)
        evidenceSignals.push('trailing_spike_trimmed')
      }
    }
  }

  // 3. Trim leading/trailing non-speech silence if present and not overlapping Whisper speech
  if (silenceIntervals && silenceIntervals.length > 0) {
    const overlapsSpeech = (s: number, e: number) =>
      segment.speechSegments.some((sp) => sp.endUs > s && sp.startUs < e)

    const leadSil = silenceIntervals.find(
      (sil) =>
        sil.startUs <= cleanStartUs + 200_000 &&
        sil.endUs > cleanStartUs + 500_000 &&
        !overlapsSpeech(cleanStartUs, sil.endUs)
    )
    if (leadSil && cleanEndUs - leadSil.endUs >= minKeepUs) {
      const nextStart = Math.max(cleanStartUs, leadSil.endUs - SPEECH_LEAD_PAD_US)
      if (nextStart > cleanStartUs + 300_000 && cleanEndUs - nextStart >= minKeepUs) {
        excludedRegions.push({
          startUs: cleanStartUs,
          endUs: Math.round(nextStart),
          reason: 'leading_silence'
        })
        cleanStartUs = Math.round(nextStart)
        evidenceSignals.push('leading_silence_trimmed')
      }
    }

    const trailSil = [...silenceIntervals]
      .reverse()
      .find(
        (sil) =>
          sil.endUs >= cleanEndUs - 200_000 &&
          sil.startUs < cleanEndUs - 500_000 &&
          !overlapsSpeech(sil.startUs, cleanEndUs)
      )
    if (trailSil && trailSil.startUs - cleanStartUs >= minKeepUs) {
      const nextEnd = Math.min(cleanEndUs, trailSil.startUs + SPEECH_TAIL_PAD_US)
      if (nextEnd < cleanEndUs - 300_000 && nextEnd - cleanStartUs >= minKeepUs) {
        excludedRegions.push({
          startUs: Math.round(nextEnd),
          endUs: cleanEndUs,
          reason: 'trailing_silence'
        })
        cleanEndUs = Math.round(nextEnd)
        evidenceSignals.push('trailing_silence_trimmed')
      }
    }
  }

  return {
    cleanStartUs: Math.max(segment.startUs, cleanStartUs),
    cleanEndUs: Math.min(segment.endUs, Math.max(cleanStartUs + 1, cleanEndUs)),
    excludedRegions,
    evidenceSignals,
    curveSamples
  }
}

export function buildSpeechMoments(params: {
  segment: UnifiedSceneSegment
  cleanStartUs: number
  cleanEndUs: number
  excludedRegions: readonly ExcludedMomentRegion[]
  baseSignals: readonly string[]
  formatProfile: ContentFormatProfile
  maxMoments: number
}): EditorialMomentCandidate[] {
  const { segment, cleanStartUs, cleanEndUs, excludedRegions, baseSignals, formatProfile, maxMoments } = params
  const { minShotUs, maxShotUs } = formatProfile.preferredPacing
  const eligible = segment.speechSegments
    .filter((sp) => sp.startUs >= cleanStartUs && sp.endUs <= cleanEndUs && sp.endUs > sp.startUs)
    .sort((a, b) => a.startUs - b.startUs)
  if (eligible.length === 0) return []

  // Group adjacent complete utterances cleanly up to maxShotUs without splitting a sentence.
  const groups: UnifiedSpeechRef[][] = []
  for (const utt of eligible) {
    const lastGroup = groups[groups.length - 1]
    if (!lastGroup) {
      groups.push([utt])
      continue
    }
    const mergedSpan = utt.endUs - lastGroup[0]!.startUs
    if (mergedSpan <= maxShotUs && utt.startUs - lastGroup[lastGroup.length - 1]!.endUs <= (formatProfile.id === 'speech_story' ? 600_000 : 1_000_000)) {
      lastGroup.push(utt)
    } else {
      groups.push([utt])
    }
  }

  const out: EditorialMomentCandidate[] = []
  let prevEndUs = cleanStartUs
  for (let i = 0; i < groups.length && (formatProfile.id === 'speech_story' || out.length < maxMoments); i += 1) {
    const grp = groups[i]!
    // Clamp speech padding inside anomaly-trimmed [cleanStartUs, cleanEndUs] and prevent adjacent overlap.
    const nextGrp = groups[i + 1]
    const rawStart = Math.max(cleanStartUs, prevEndUs, grp[0]!.startUs - SPEECH_LEAD_PAD_US)
    const maxAllowedEnd = nextGrp
      ? Math.max(grp[grp.length - 1]!.endUs, Math.min(cleanEndUs, Math.floor((grp[grp.length - 1]!.endUs + nextGrp[0]!.startUs) / 2)))
      : cleanEndUs
    const rawEnd = Math.min(maxAllowedEnd, cleanEndUs, grp[grp.length - 1]!.endUs + SPEECH_TAIL_PAD_US)
    const durUs = rawEnd - rawStart
    if (formatProfile.id === 'speech_story' && durUs > Math.round(maxShotUs * 1.35)) continue
    if (rawStart > grp[0]!.startUs || rawEnd < grp[grp.length - 1]!.endUs || durUs < Math.min(minShotUs, 800_000)) continue
    prevEndUs = Math.round(rawEnd)
    const text = grp.map((g) => g.text.trim()).join(' ').slice(0, 240)
    const signals = Array.from(new Set([...baseSignals, 'whisper_sentence_boundary']))
    const trimmed = rawStart > segment.startUs + 50_000 || rawEnd < segment.endUs - 50_000
    out.push({
      momentId: `mm_${segment.sceneId ?? segment.segmentId}_sp${i + 1}`,
      assetId: segment.assetId,
      sceneId: segment.sceneId,
      originalSceneStartUs: segment.startUs,
      originalSceneEndUs: segment.endUs,
      startUs: Math.round(rawStart),
      endUs: Math.round(rawEnd),
      durationUs: Math.round(rawEnd) - Math.round(rawStart),
      momentKind: 'speech_utterance',
      score: Math.min(1, 0.78 + segment.qualityScores.compositeScore * 0.2),
      evidenceSignals: signals,
      excludedRegions: [...excludedRegions],
      reason: trimmed
        ? `Complete spoken segment (${fmtSec(rawStart)}–${fmtSec(rawEnd)}) trimmed inside scene ${fmtSec(segment.startUs)}–${fmtSec(segment.endUs)} without cutting words mid-sentence.`
        : `Complete spoken segment preserving full utterance (${fmtSec(durUs)}).`,
      speechText: text
    })
  }
  // For a long continuous talking-head take, sample across the whole scene
  // instead of always offering the first few utterances.
  if (formatProfile.id === 'speech_story' && out.length > maxMoments && maxMoments > 1) {
    return Array.from({length:maxMoments}, (_,i)=>out[Math.round(i*(out.length-1)/(maxMoments-1))]!)
  }
  return out.slice(0,maxMoments)
}

function selectActiveSubWindows(params: {
  segment: UnifiedSceneSegment
  cleanStartUs: number
  cleanEndUs: number
  curveSamples: readonly CurveSample[]
  excludedRegions: readonly ExcludedMomentRegion[]
  baseSignals: readonly string[]
  formatProfile: ContentFormatProfile
  maxMoments: number
}): EditorialMomentCandidate[] {
  const { segment, cleanStartUs, cleanEndUs, curveSamples, excludedRegions, baseSignals, formatProfile, maxMoments } = params
  const cleanDurUs = cleanEndUs - cleanStartUs
  const { minShotUs, targetShotUs, maxShotUs } = formatProfile.preferredPacing
  // Concise target window: use format targetShotUs expanded moderately for clean action continuity
  const desiredWindowUs = Math.min(
    cleanDurUs,
    Math.min(maxShotUs, Math.max(minShotUs, Math.round(targetShotUs * 1.45)))
  )

  const wasTrimmedFromScene =
    cleanStartUs > segment.startUs + 50_000 || cleanEndUs < segment.endUs - 50_000

  // If the cleaned scene already fits within format maxShotUs, keep it intact!
  if (cleanDurUs <= maxShotUs || cleanDurUs <= desiredWindowUs + 1_000_000) {
    const trimDetail = excludedRegions.length
      ? `; excluded ${excludedRegions.map((r) => `${fmtSec(r.startUs)}–${fmtSec(r.endUs)} (${r.reason.replace(/_/g, ' ')})`).join(', ')}`
      : ''
    return [
      {
        momentId: `mm_${segment.sceneId ?? segment.segmentId}_01`,
        assetId: segment.assetId,
        sceneId: segment.sceneId,
        originalSceneStartUs: segment.startUs,
        originalSceneEndUs: segment.endUs,
        startUs: cleanStartUs,
        endUs: cleanEndUs,
        durationUs: cleanDurUs,
        momentKind: wasTrimmedFromScene ? 'steady_action' : 'full_scene',
        score: Math.min(1, Number((segment.qualityScores.compositeScore * (wasTrimmedFromScene ? 0.98 : 0.9)).toFixed(3))),
        evidenceSignals: Array.from(new Set([...baseSignals, ...(wasTrimmedFromScene ? ['motion_activity_band'] : ['scene_boundary'])])),
        excludedRegions: [...excludedRegions],
        reason: wasTrimmedFromScene
          ? `Retained clean interval ${fmtSec(cleanStartUs)}–${fmtSec(cleanEndUs)} from scene ${fmtSec(segment.startUs)}–${fmtSec(segment.endUs)}${trimDetail}.`
          : `Scene (${fmtSec(cleanDurUs)}) fits within ${formatProfile.id} pacing bounds.`,
        speechText: segment.speechSegments[0]?.text.slice(0, 240) ?? null
      }
    ]
  }

  // Long clean scene (> maxShotUs): score candidate sliding windows using real activityCurve motion & sharpness.
  const activeSamples = curveSamples.filter((s) => s.timestampUs >= cleanStartUs && s.timestampUs <= cleanEndUs)
  const medSharp = median(activeSamples.map((s) => s.sharpness))
  const medMotion = median(activeSamples.slice(1).map((s) => s.motion))
  const madMotion = robustMad(activeSamples.slice(1).map((s) => s.motion), medMotion)
  const spikeCap = Math.max(0.05, medMotion * 3.5, medMotion + 4.5 * madMotion)

  const stepUs = Math.max(500_000, Math.round(desiredWindowUs * 0.35))
  const scored: Array<{ startUs: number; endUs: number; score: number; meanMotion: number; sharpnessRatio: number }> = []

  for (let s = cleanStartUs; s + desiredWindowUs <= cleanEndUs; s += stepUs) {
    const e = s + desiredWindowUs
    const winSamples = activeSamples.filter((x) => x.timestampUs >= s && x.timestampUs <= e)
    let motionScore = 0.5
    let sharpRatio = 1.0
    let meanMotion = medMotion
    if (winSamples.length > 0) {
      const motions = winSamples.map((x) => x.motion)
      meanMotion = motions.reduce((a, b) => a + b, 0) / motions.length
      const hasSpike = motions.some((m) => m > spikeCap)
      // Prefer real steady subject activity (not frozen stillness, not violent camera-shake spikes).
      const activityRatio = medMotion > 0.0005 ? Math.min(1.4, meanMotion / medMotion) : 0.7
      motionScore = hasSpike ? Math.max(0.15, activityRatio * 0.45) : Math.min(1.0, 0.45 + activityRatio * 0.45)
      const meanSharp = winSamples.reduce((a, b) => a + b.sharpness, 0) / winSamples.length
      sharpRatio = medSharp > 1 ? Math.min(1.15, meanSharp / medSharp) : 1.0
    }
    // Slight preference away from the very edge of a long scene where setup/teardown often happens.
    const centerRatio = 1 - Math.abs((s + e) / 2 - (cleanStartUs + cleanEndUs) / 2) / Math.max(1, cleanDurUs)
    const composite = Math.max(
      0.1,
      Math.min(1.0, motionScore * 0.58 + Math.min(1, sharpRatio) * 0.27 + centerRatio * 0.15)
    )
    scored.push({
      startUs: Math.round(s),
      endUs: Math.round(e),
      score: Number(composite.toFixed(3)),
      meanMotion,
      sharpnessRatio: sharpRatio
    })
  }

  // Fallback centered window if step loop had no entries
  if (scored.length === 0) {
    const startUs = Math.round(cleanStartUs + (cleanDurUs - desiredWindowUs) / 2)
    scored.push({
      startUs,
      endUs: startUs + desiredWindowUs,
      score: 0.75,
      meanMotion: medMotion,
      sharpnessRatio: 1
    })
  }

  // Pick top non-overlapping moments (up to maxMoments)
  scored.sort((a, b) => b.score - a.score || a.startUs - b.startUs)
  const picked: typeof scored = []
  // Preserve the first two legacy moment IDs and their exact source ranges.
  // Any extra candidates are strictly disjoint from the existing ones and
  // appended in deterministic ranking order so expanding the catalog cannot
  // renumber persisted moments or make provenance checks ambiguous.
  for (const cand of scored) {
    if (picked.length >= Math.min(2, maxMoments)) break
    const overlaps = picked.some(
      (p) => Math.min(p.endUs, cand.endUs) - Math.max(p.startUs, cand.startUs) > desiredWindowUs * 0.25
    )
    if (!overlaps) picked.push(cand)
  }
  picked.sort((a, b) => a.startUs - b.startUs)
  for (const cand of scored) {
    if (picked.length >= maxMoments) break
    if (!picked.some((p) => Math.min(p.endUs, cand.endUs) > Math.max(p.startUs, cand.startUs))) {
      picked.push(cand)
    }
  }

  const trimNote = excludedRegions.length
    ? `; excluded ${excludedRegions.map((r) => `${fmtSec(r.startUs)}–${fmtSec(r.endUs)} (${r.reason.replace(/_/g, ' ')})`).join(', ')}`
    : ''
  const momentKind: EditorialMomentKind =
    formatProfile.id === 'physique_flex'
      ? 'pose_hold'
      : formatProfile.id === 'workout_montage'
        ? 'action_peak'
        : 'steady_action'

  return picked.map((p, idx) => ({
    momentId: `mm_${segment.sceneId ?? segment.segmentId}_${String(idx + 1).padStart(2, '0')}`,
    assetId: segment.assetId,
    sceneId: segment.sceneId,
    originalSceneStartUs: segment.startUs,
    originalSceneEndUs: segment.endUs,
    startUs: p.startUs,
    endUs: p.endUs,
    durationUs: p.endUs - p.startUs,
    momentKind,
    score: p.score,
    evidenceSignals: Array.from(
      new Set([
        ...baseSignals,
        ...(activeSamples.length > 0 ? ['motion_activity_band', 'sharpness_stability'] : ['format_pacing_window'])
      ])
    ),
    excludedRegions: [...excludedRegions],
    reason: `Selected ${fmtSec(p.endUs - p.startUs)} ${momentKind.replace(/_/g, ' ')} window (${fmtSec(p.startUs)}–${fmtSec(p.endUs)}) from ${fmtSec(segment.endUs - segment.startUs)} scene for ${formatProfile.id} pacing${trimNote}.`,
    speechText: null
  }))
}

export function buildEditorialMomentsForAsset(inputs: MomentExtractionInputs): EditorialMomentCandidate[] {
  const maxPerScene = Math.max(1, Math.min(MAX_EDITORIAL_MOMENTS_PER_SCENE, inputs.maxMomentsPerScene ?? 2))
  const candidates: EditorialMomentCandidate[] = []

  const numSegmentsByScene = new Map<string, number>()
  for (const segment of inputs.understanding.segments) {
    if (segment.sceneId) numSegmentsByScene.set(segment.sceneId, (numSegmentsByScene.get(segment.sceneId) ?? 0) + 1)
  }
  const withSourceProvenance = (segment: UnifiedSceneSegment, moments: EditorialMomentCandidate[]): EditorialMomentCandidate[] => {
    const scene = inputs.understanding.sceneBoundaries.find((s) => s.sceneId === segment.sceneId)
    const splitScene = Boolean(segment.sceneId && (numSegmentsByScene.get(segment.sceneId) ?? 0) > 1)
    return moments.map((moment) => ({
      ...moment,
      momentId: splitScene ? `${moment.momentId}_${segment.segmentId}` : moment.momentId,
      originalSceneStartUs: scene?.startUs ?? moment.originalSceneStartUs,
      originalSceneEndUs: scene?.endUs ?? moment.originalSceneEndUs
    }))
  }
  for (const segment of inputs.understanding.segments) {
    if (!inputs.understanding.sourceAvailable) continue
    const clean = computeCleanSceneBounds({
      segment,
      activityCurve: inputs.activityCurve,
      silenceIntervals: inputs.silenceIntervals,
      minKeepUs: Math.min(inputs.formatProfile.preferredPacing.minShotUs, segment.durationUs)
    })

    // For speech-first formats, extract sentence-complete Whisper moments first.
    if (inputs.formatProfile.audioStrategy === 'speech_first' && segment.hasSpeech) {
      const spMoments = buildSpeechMoments({
        segment,
        cleanStartUs: clean.cleanStartUs,
        cleanEndUs: clean.cleanEndUs,
        excludedRegions: clean.excludedRegions,
        baseSignals: clean.evidenceSignals,
        formatProfile: inputs.formatProfile,
        maxMoments: maxPerScene
      })
      if (spMoments.length > 0) {
        candidates.push(...withSourceProvenance(segment, spMoments))
        continue
      }
    }

    const actionMoments = selectActiveSubWindows({
      segment,
      cleanStartUs: clean.cleanStartUs,
      cleanEndUs: clean.cleanEndUs,
      curveSamples: clean.curveSamples,
      excludedRegions: clean.excludedRegions,
      baseSignals: clean.evidenceSignals,
      formatProfile: inputs.formatProfile,
      maxMoments: maxPerScene
    })
    candidates.push(...withSourceProvenance(segment, actionMoments))
  }

  return candidates
}

export function buildEditorialMomentsForProject(params: {
  understanding: ProjectFootageUnderstanding
  activityCurvesByAssetId?: Readonly<Record<string, VisualActivityCurve | null | undefined>>
  silenceIntervalsByAssetId?: Readonly<Record<string, readonly SilenceInterval[] | undefined>>
  formatProfile: ContentFormatProfile
  maxMomentsPerScene?: number
}): EditorialMomentCandidate[] {
  const all: EditorialMomentCandidate[] = []
  for (const asset of params.understanding.assets) {
    if (!asset.sourceAvailable) continue
    all.push(
      ...buildEditorialMomentsForAsset({
        understanding: asset,
        activityCurve: params.activityCurvesByAssetId?.[asset.assetId] ?? null,
        silenceIntervals: params.silenceIntervalsByAssetId?.[asset.assetId],
        formatProfile: params.formatProfile,
        maxMomentsPerScene: params.maxMomentsPerScene
      })
    )
  }
  return all
}

export interface SceneBoundaryInterval {
  sceneId: string
  startUs: number
  endUs: number
}

export interface SceneBoundaryValidationResult {
  valid: boolean
  errors: string[]
}

/**
 * Enforces strict scene-boundary integrity (M19.10).
 * When `sceneId` is specified and scene boundaries are known, a shot interval MUST lie
 * strictly inside `[sceneBoundary.startUs, sceneBoundary.endUs]`.
 * Never silently clamps a cross-scene interval into a different visual moment.
 */
export function validateSceneBoundaryIntegrity(params: {
  shotId: string
  assetId: string
  sceneId: string | null
  sourceStartUs: number
  sourceEndUs: number
  sceneBoundary: SceneBoundaryInterval | null
  assetDurationUs?: number
}): SceneBoundaryValidationResult {
  const errors: string[] = []
  const { shotId, assetId, sceneId, sourceStartUs, sourceEndUs, sceneBoundary, assetDurationUs } = params

  if (sourceStartUs < 0) {
    errors.push(`Shot "${shotId}" sourceStartUs (${sourceStartUs}) cannot be negative.`)
  }
  if (sourceEndUs <= sourceStartUs) {
    errors.push(
      `Shot "${shotId}" has invalid reversed/empty source interval [${sourceStartUs}, ${sourceEndUs}].`
    )
  }
  if (assetDurationUs !== undefined && assetDurationUs > 0 && sourceEndUs > assetDurationUs) {
    errors.push(
      `Shot "${shotId}" sourceEndUs (${sourceEndUs}) exceeds asset "${assetId}" duration (${assetDurationUs}).`
    )
  }

  if (sceneId !== null) {
    if (!sceneBoundary) {
      errors.push(
        `Shot "${shotId}" references unknown sceneId "${sceneId}" on asset "${assetId}".`
      )
    } else {
      if (sceneBoundary.sceneId !== sceneId) {
        errors.push(
          `Shot "${shotId}" scene boundary mismatch: requested "${sceneId}", resolved "${sceneBoundary.sceneId}".`
        )
      }
      if (sourceStartUs < sceneBoundary.startUs) {
        errors.push(
          `Shot "${shotId}" starts at ${fmtSec(sourceStartUs)} (${sourceStartUs}us), before scene "${sceneId}" start boundary ${fmtSec(sceneBoundary.startUs)} (${sceneBoundary.startUs}us). Cross-scene selections are rejected.`
        )
      }
      if (sourceEndUs > sceneBoundary.endUs) {
        errors.push(
          `Shot "${shotId}" ends at ${fmtSec(sourceEndUs)} (${sourceEndUs}us), beyond scene "${sceneId}" end boundary ${fmtSec(sceneBoundary.endUs)} (${sceneBoundary.endUs}us). Cross-scene selections are rejected.`
        )
      }
    }
  }

  return { valid: errors.length === 0, errors }
}

export type MomentProvenanceStatus = 'verified' | 'unavailable' | 'invalid'

export interface MomentProvenanceValidationResult {
  valid: boolean
  status: MomentProvenanceStatus
  errors: string[]
  warnings: string[]
}

/**
 * Enforces strict editorial-moment provenance integrity (M19.10 / M19.11).
 *
 * Explicit policy:
 * - When a candidate catalog is available and `momentId` is supplied, `momentId` MUST
 *   resolve to a candidate matching the exact `assetId` and `sceneId` (invented IDs rejected).
 * - When a candidate catalog is unavailable, `momentId` is NOT treated as verified.
 * - Legacy plans omitting `momentId` remain valid and backward-compatible.
 */
export function validateMomentProvenance(params: {
  shotId: string
  assetId: string
  sceneId: string | null
  sourceStartUs: number
  sourceEndUs: number
  momentId?: string | null
  originalSceneStartUs?: number
  originalSceneEndUs?: number
  sceneBoundary: SceneBoundaryInterval | null
  knownMoments?: readonly EditorialMomentCandidate[]
}): MomentProvenanceValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const {
    shotId,
    assetId,
    sceneId,
    sourceStartUs,
    sourceEndUs,
    momentId,
    originalSceneStartUs,
    originalSceneEndUs,
    sceneBoundary,
    knownMoments
  } = params

  if (sceneBoundary) {
    if (originalSceneStartUs !== undefined && originalSceneStartUs !== sceneBoundary.startUs) {
      errors.push(
        `Shot "${shotId}" originalSceneStartUs (${originalSceneStartUs}) does not match authoritative scene "${sceneBoundary.sceneId}" start (${sceneBoundary.startUs}).`
      )
    }
    if (originalSceneEndUs !== undefined && originalSceneEndUs !== sceneBoundary.endUs) {
      errors.push(
        `Shot "${shotId}" originalSceneEndUs (${originalSceneEndUs}) does not match authoritative scene "${sceneBoundary.sceneId}" end (${sceneBoundary.endUs}).`
      )
    }
  }

  let status: MomentProvenanceStatus = 'unavailable'
  const catalogAvailable = Boolean(knownMoments && knownMoments.length > 0)

  if (momentId) {
    if (!catalogAvailable) {
      status = 'unavailable'
      warnings.push(
        `Shot "${shotId}" momentId "${momentId}" could not be verified because no candidate moment catalog is available.`
      )
    } else {
      const exactMatch = knownMoments!.find(
        (m) => m.momentId === momentId && m.assetId === assetId && m.sceneId === sceneId
      )
      if (!exactMatch) {
        status = 'invalid'
        const foreignMatch = knownMoments!.find((m) => m.momentId === momentId)
        if (foreignMatch) {
          errors.push(
            `Shot "${shotId}" pairs momentId "${momentId}" with asset="${assetId}" scene="${sceneId ?? 'none'}", but that candidate belongs to asset="${foreignMatch.assetId}" scene="${foreignMatch.sceneId ?? 'none'}".`
          )
        } else {
          errors.push(
            `Shot "${shotId}" references unknown momentId "${momentId}" not found in the editorial moment catalog.`
          )
        }
      } else if (
        sourceStartUs < exactMatch.originalSceneStartUs ||
        sourceEndUs > exactMatch.originalSceneEndUs
      ) {
        status = 'invalid'
        errors.push(
          `Shot "${shotId}" [${sourceStartUs}, ${sourceEndUs}] exceeds candidate "${momentId}" original scene bounds [${exactMatch.originalSceneStartUs}, ${exactMatch.originalSceneEndUs}].`
        )
      } else {
        status = 'verified'
      }
    }
  } else if (errors.length > 0) {
    status = 'invalid'
  }

  if (errors.length > 0) {
    status = 'invalid'
  }

  return { valid: errors.length === 0, status, errors, warnings }
}

export interface ShotMomentValidationResult {
  errors: string[]
  warnings: string[]
  excludedRegionsHit: ExcludedMomentRegion[]
  midSentenceCut: boolean
  exceedsFormatPacing: boolean
}

export function validateShotMomentSelection(params: {
  shotId: string
  assetId?: string
  sceneId?: string | null
  startUs: number
  endUs: number
  segment: UnifiedSceneSegment | null
  sceneBoundary?: SceneBoundaryInterval | null
  assetDurationUs?: number
  momentId?: string | null
  originalSceneStartUs?: number
  originalSceneEndUs?: number
  knownMoments?: readonly EditorialMomentCandidate[]
  excludedRegions: readonly ExcludedMomentRegion[]
  formatProfile: ContentFormatProfile
  hasTrimmedAlternative: boolean
}): ShotMomentValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const excludedRegionsHit: ExcludedMomentRegion[] = []
  let midSentenceCut = false
  let exceedsFormatPacing = false

  // 0. Strict scene-boundary & provenance checks (M19.10)
  if (params.sceneId !== undefined || params.sceneBoundary !== undefined) {
    const boundaryCheck = validateSceneBoundaryIntegrity({
      shotId: params.shotId,
      assetId: params.assetId ?? params.segment?.assetId ?? 'unknown',
      sceneId: params.sceneId ?? null,
      sourceStartUs: params.startUs,
      sourceEndUs: params.endUs,
      sceneBoundary: params.sceneBoundary ?? null,
      assetDurationUs: params.assetDurationUs
    })
    errors.push(...boundaryCheck.errors)

    const provCheck = validateMomentProvenance({
      shotId: params.shotId,
      assetId: params.assetId ?? params.segment?.assetId ?? 'unknown',
      sceneId: params.sceneId ?? null,
      sourceStartUs: params.startUs,
      sourceEndUs: params.endUs,
      momentId: params.momentId,
      originalSceneStartUs: params.originalSceneStartUs,
      originalSceneEndUs: params.originalSceneEndUs,
      sceneBoundary: params.sceneBoundary ?? null,
      knownMoments: params.knownMoments
    })
    errors.push(...provCheck.errors)
  }

  const durUs = params.endUs - params.startUs

  // 1. Check overlap with detected leading/trailing walk-away or occlusion spikes (> 0.2s overlap)
  for (const region of params.excludedRegions) {
    if (
      region.reason === 'trailing_occlusion_or_walkaway' ||
      region.reason === 'leading_spike_or_setup'
    ) {
      const ov = Math.min(params.endUs, region.endUs) - Math.max(params.startUs, region.startUs)
      if (ov > 200_000) {
        excludedRegionsHit.push(region)
        errors.push(
          `Shot "${params.shotId}" (${fmtSec(params.startUs)}–${fmtSec(params.endUs)}) overlaps detected ${region.reason.replace(/_/g, ' ')} at ${fmtSec(region.startUs)}–${fmtSec(region.endUs)}. Trim inside the clean interval.`
        )
      }
    }
  }

  // 2. Prevent cutting mid-sentence in speech-first formats when Whisper boundaries exist
  if (params.formatProfile.audioStrategy === 'speech_first' && params.segment?.hasSpeech) {
    for (const sp of params.segment.speechSegments) {
      const cutsStart = params.startUs > sp.startUs + 250_000 && params.startUs < sp.endUs - 250_000
      const cutsEnd = params.endUs > sp.startUs + 250_000 && params.endUs < sp.endUs - 250_000
      if (cutsStart || cutsEnd) {
        midSentenceCut = true
        warnings.push(
          `Shot "${params.shotId}" cuts inside spoken segment ${fmtSec(sp.startUs)}–${fmtSec(sp.endUs)}; snap to full sentence boundaries where possible.`
        )
        break
      }
    }
  }

  // 3. Flag uncut overlong scenes when a concise format-paced sub-scene moment exists
  const maxAllowedUs = Math.round(params.formatProfile.preferredPacing.maxShotUs * 1.35)
  if (params.hasTrimmedAlternative && durUs > maxAllowedUs) {
    exceedsFormatPacing = true
    errors.push(
      `Shot "${params.shotId}" spans ${fmtSec(durUs)}, exceeding ${params.formatProfile.id} pacing max (${fmtSec(params.formatProfile.preferredPacing.maxShotUs)}). Select a trimmed moment from MOMENTS instead of the full scene.`
    )
  }

  return { errors, warnings, excludedRegionsHit, midSentenceCut, exceedsFormatPacing }
}

/**
 * Deterministically clamps/adjusts an interval to avoid detected spike/occlusion regions
 * (recording explicit provenance — never silent!).
 */
export function adjustIntervalToAvoidAnomalies(params: {
  startUs: number
  endUs: number
  sceneBoundary?: SceneBoundaryInterval | null
  excludedRegions: readonly ExcludedMomentRegion[]
  minKeepUs: number
}): {
  startUs: number
  endUs: number
  adjusted: boolean
  reason: string | null
} {
  let startUs = params.startUs
  let endUs = params.endUs
  const notes: string[] = []

  // Never adjust a cross-scene interval silently (M19.10).
  if (
    params.sceneBoundary &&
    (startUs < params.sceneBoundary.startUs || endUs > params.sceneBoundary.endUs)
  ) {
    return { startUs, endUs, adjusted: false, reason: null }
  }

  for (const r of params.excludedRegions) {
    // Only apply anomaly exclusions lying within the same scene boundary.
    if (
      params.sceneBoundary &&
      (r.startUs < params.sceneBoundary.startUs || r.endUs > params.sceneBoundary.endUs)
    ) {
      continue
    }
    if (r.reason === 'leading_spike_or_setup' && startUs < r.endUs && r.endUs < endUs) {
      if (endUs - r.endUs >= params.minKeepUs) {
        startUs = r.endUs
        notes.push(`trimmed leading spike (${fmtSec(r.startUs)}–${fmtSec(r.endUs)})`)
      }
    }
    if (r.reason === 'trailing_occlusion_or_walkaway' && endUs > r.startUs && r.startUs > startUs) {
      if (r.startUs - startUs >= params.minKeepUs) {
        endUs = r.startUs
        notes.push(`trimmed trailing walk-away/occlusion (${fmtSec(r.startUs)}–${fmtSec(r.endUs)})`)
      }
    }
  }

  return {
    startUs,
    endUs,
    adjusted: notes.length > 0,
    reason: notes.length > 0 ? notes.join('; ') : null
  }
}
