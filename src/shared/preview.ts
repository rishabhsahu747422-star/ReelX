/**
 * Pure preview timing, seek, frame-stepping, error mapping, and shortcut helpers.
 * Zero Node.js or DOM runtime assumptions so all logic is unit-testable.
 */

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number]

export const DEFAULT_SEEK_STEP_SECONDS = 5
export const MICROSECONDS_PER_SECOND = 1_000_000

export function secondsToMicroseconds(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.round(seconds * MICROSECONDS_PER_SECOND)
}

export function microsecondsToSeconds(durationUs: number): number {
  if (!Number.isFinite(durationUs) || durationUs <= 0) return 0
  return durationUs / MICROSECONDS_PER_SECOND
}

export function clampSeekSeconds(targetSec: number, durationSec: number): number {
  if (!Number.isFinite(targetSec) || targetSec <= 0) return 0
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0
  return Math.min(targetSec, durationSec)
}

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1
  return Math.max(0, Math.min(1, volume))
}

export function computeSeekSecondsFromRatio(ratio: number, durationSec: number): number {
  if (!Number.isFinite(ratio) || !Number.isFinite(durationSec) || durationSec <= 0) {
    return 0
  }
  const clampedRatio = Math.max(0, Math.min(1, ratio))
  return clampedRatio * durationSec
}

export function computeSeekRatio(currentSec: number, durationSec: number): number {
  if (!Number.isFinite(currentSec) || !Number.isFinite(durationSec) || durationSec <= 0) {
    return 0
  }
  return Math.max(0, Math.min(1, currentSec / durationSec))
}

/**
 * Computes a single frame step duration from rational FFprobe FPS metadata.
 * Falls back to 1/30s marked as estimated when frame-rate metadata is absent.
 */
export function computeFrameStepSeconds(
  fpsNumerator?: number,
  fpsDenominator?: number
): { stepSec: number; isEstimated: boolean } {
  if (
    typeof fpsNumerator === 'number' &&
    typeof fpsDenominator === 'number' &&
    Number.isFinite(fpsNumerator) &&
    Number.isFinite(fpsDenominator) &&
    fpsNumerator > 0 &&
    fpsDenominator > 0
  ) {
    return {
      stepSec: fpsDenominator / fpsNumerator,
      isEstimated: false
    }
  }
  return {
    stepSec: 1 / 30,
    isEstimated: true
  }
}

/**
 * Formats seconds cleanly as `MM:SS.cc` or `HH:MM:SS.cc` for preview display.
 */
export function formatPreviewTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00'
  const totalCentiseconds = Math.floor(seconds * 100 + 1e-6)
  const cs = totalCentiseconds % 100
  const totalSeconds = Math.floor(totalCentiseconds / 100)
  const sec = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const min = totalMinutes % 60
  const hours = Math.floor(totalMinutes / 60)

  const base = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${base}` : base
}

/**
 * Maps standard HTML5 MediaError codes (1..4) to actionable user-facing messages.
 */
export function mapPreviewMediaError(code: number | undefined, nativeMessage?: string): string {
  switch (code) {
    case 1:
      return 'Playback was aborted before loading finished.'
    case 2:
      return 'A stream error occurred while reading the local video file. The file may have moved or become inaccessible.'
    case 3:
      return 'Failed to decode this video. The file may be corrupted or use an unsupported codec profile.'
    case 4:
      return 'This video format or codec is not supported by the built-in Chromium player.'
    default:
      return nativeMessage?.trim() || 'Unable to play this video file.'
  }
}

export type PreviewShortcutAction =
  | 'toggle-play'
  | 'seek-back'
  | 'seek-forward'
  | 'jump-start'
  | 'toggle-mute'

export function resolvePreviewActionForKey(key: string): PreviewShortcutAction | null {
  if (key === ' ') return 'toggle-play'
  if (key === 'ArrowLeft') return 'seek-back'
  if (key === 'ArrowRight') return 'seek-forward'
  if (key === 'Home') return 'jump-start'
  if (key === 'm' || key === 'M') return 'toggle-mute'
  return null
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as {
    tagName?: unknown
    isContentEditable?: unknown
  }
  if (el.isContentEditable === true) return true
  if (typeof el.tagName !== 'string') return false
  const tag = el.tagName.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION'
}
