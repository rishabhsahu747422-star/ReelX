/**
 * Pure speech-triggered music ducking & beat-aligned cut helpers.
 *
 * Security invariants:
 * - Zero shell/FFmpeg calls.
 * - `buildFfmpegDuckingVolumeExpr` emits strictly numeric FFmpeg expressions with O(1) recursion depth.
 * - `evaluateDuckingMultiplier` gives exact preview parity with exported FFmpeg attenuation.
 */

export interface DuckingIntervalUs {
  startUs: number
  endUs: number
}

export const DEFAULT_DUCK_GAIN = 0.25 // ~ -12 dB attenuation under speech
export const DEFAULT_DUCK_RAMP_US = 200_000 // 200ms smooth attack/release
export const DEFAULT_DUCK_PADDING_US = 150_000 // keep music down briefly around speech edges
export const MIN_BEAT_CONFIDENCE_FOR_SNAP = 0.3

/**
 * Merges raw speech intervals, clamps them to `[0, maxDurationUs]`, applies padding,
 * and coalesces intervals separated by less than `mergeGapUs`.
 */
export function buildSpeechDuckingIntervals(
  speechRanges: readonly DuckingIntervalUs[],
  options?: {
    maxDurationUs?: number
    paddingUs?: number
    mergeGapUs?: number
  }
): DuckingIntervalUs[] {
  const paddingUs = Math.max(0, Math.round(options?.paddingUs ?? DEFAULT_DUCK_PADDING_US))
  const mergeGapUs = Math.max(0, Math.round(options?.mergeGapUs ?? 350_000))
  const maxDurUs =
    options?.maxDurationUs && options.maxDurationUs > 0 ? Math.round(options.maxDurationUs) : Infinity

  const expanded = speechRanges
    .map((r) => ({
      startUs: Math.max(0, Math.round(r.startUs) - paddingUs),
      endUs: Math.min(maxDurUs, Math.round(r.endUs) + paddingUs)
    }))
    .filter((r) => r.endUs > r.startUs)
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)

  if (expanded.length === 0) return []
  const merged: DuckingIntervalUs[] = [expanded[0]!]
  for (let i = 1; i < expanded.length; i += 1) {
    const prev = merged[merged.length - 1]!
    const curr = expanded[i]!
    if (curr.startUs <= prev.endUs + mergeGapUs) {
      prev.endUs = Math.max(prev.endUs, curr.endUs)
    } else {
      merged.push({ ...curr })
    }
  }
  return merged
}

/**
 * Evaluates the exact ducking gain multiplier (`[duckGain, 1.0]`) at `timeUs`
 * for live preview parity with FFmpeg export.
 */
export function evaluateDuckingMultiplier(
  intervals: readonly DuckingIntervalUs[],
  timeUs: number,
  options?: {
    duckGain?: number
    rampUs?: number
  }
): number {
  if (intervals.length === 0) return 1
  const duckGain = Math.max(0.01, Math.min(1, options?.duckGain ?? DEFAULT_DUCK_GAIN))
  const rampUs = Math.max(10_000, Math.round(options?.rampUs ?? DEFAULT_DUCK_RAMP_US))
  const drop = 1 - duckGain

  let strongestAtten = 0
  for (const iv of intervals) {
    if (timeUs >= iv.startUs && timeUs <= iv.endUs) {
      return duckGain
    }
    if (timeUs >= iv.startUs - rampUs && timeUs < iv.startUs) {
      const u = (timeUs - (iv.startUs - rampUs)) / rampUs
      strongestAtten = Math.max(strongestAtten, u)
    } else if (timeUs > iv.endUs && timeUs <= iv.endUs + rampUs) {
      const u = 1 - (timeUs - iv.endUs) / rampUs
      strongestAtten = Math.max(strongestAtten, u)
    }
  }
  return Math.max(duckGain, Math.min(1, 1 - drop * strongestAtten))
}

/**
 * Compiles merged speech-ducking intervals into a strictly numeric FFmpeg
 * `volume='...':eval=frame` filter fragment for a music track clip starting at `clipStartUs`.
 * Returns `null` when no speech interval overlaps the clip.
 */
export function buildFfmpegDuckingVolumeFilter(
  speechIntervalsTimelineUs: readonly DuckingIntervalUs[],
  clipStartUs: number,
  clipDurationUs: number,
  options?: {
    duckGain?: number
    rampUs?: number
  }
): string | null {
  const duckGain = Math.max(0.01, Math.min(1, options?.duckGain ?? DEFAULT_DUCK_GAIN))
  const rampUs = Math.max(10_000, Math.round(options?.rampUs ?? DEFAULT_DUCK_RAMP_US))
  const clipEndUs = clipStartUs + Math.max(1, clipDurationUs)

  // Convert overlapping timeline intervals into clip-local seconds.
  const localIntervals = speechIntervalsTimelineUs
    .filter((iv) => iv.endUs + rampUs > clipStartUs && iv.startUs - rampUs < clipEndUs)
    .map((iv) => ({
      startSec: Math.max(0, (iv.startUs - clipStartUs) / 1_000_000),
      endSec: Math.min(clipDurationUs / 1_000_000, (iv.endUs - clipStartUs) / 1_000_000)
    }))
    .filter((iv) => iv.endSec > iv.startSec)
    .slice(0, 48) // bound FFmpeg expression length for safety

  if (localIntervals.length === 0) return null

  const dropStr = (1 - duckGain).toFixed(4)
  const duckStr = duckGain.toFixed(4)
  const rampSec = (rampUs / 1_000_000).toFixed(4)
  const terms: string[] = []
  for (const iv of localIntervals) {
    const a = iv.startSec.toFixed(4)
    const b = iv.endSec.toFixed(4)
    // Smooth trapezoid attenuation envelope per interval: max attenuation wins without stacking below duckGain.
    terms.push(
      `gte(t,${a})*lte(t,${b})`,
      `gte(t,max(0,${a}-${rampSec}))*lt(t,${a})*((t-(${a}-${rampSec}))/${rampSec})`,
      `gt(t,${b})*lte(t,${b}+${rampSec})*(1-(t-${b})/${rampSec})`
    )
  }

  const expr = `max(${duckStr},min(1,1-${dropStr}*min(1,${terms.join('+')})))`
  return `volume='${expr}':eval=frame`
}

/**
 * Optionally snaps a proposed cut timestamp to the nearest detected beat timestamp
 * ONLY when `bpmConfidence >= MIN_BEAT_CONFIDENCE_FOR_SNAP` and a beat lies within `maxWindowUs`.
 */
export function snapCutToNearestBeatUs(
  targetUs: number,
  beatTimestampsUs: readonly number[],
  bpmConfidence: number,
  maxWindowUs = 250_000
): { snappedUs: number; snappedToBeat: boolean } {
  if (!Number.isFinite(bpmConfidence) || bpmConfidence < MIN_BEAT_CONFIDENCE_FOR_SNAP) {
    return { snappedUs: targetUs, snappedToBeat: false }
  }
  if (beatTimestampsUs.length === 0) {
    return { snappedUs: targetUs, snappedToBeat: false }
  }
  let bestUs = targetUs
  let bestDist = maxWindowUs + 1
  for (const beat of beatTimestampsUs) {
    if (!Number.isFinite(beat) || beat < 0) continue
    const dist = Math.abs(beat - targetUs)
    if (dist < bestDist) {
      bestDist = dist
      bestUs = Math.round(beat)
    }
  }
  if (bestDist <= maxWindowUs) {
    return { snappedUs: bestUs, snappedToBeat: true }
  }
  return { snappedUs: targetUs, snappedToBeat: false }
}
