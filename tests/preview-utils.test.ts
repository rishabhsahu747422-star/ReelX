import { describe, expect, it } from 'vitest'
import {
  PLAYBACK_SPEEDS,
  clampSeekSeconds,
  clampVolume,
  computeFrameStepSeconds,
  computeSeekRatio,
  computeSeekSecondsFromRatio,
  formatPreviewTime,
  isEditableElement,
  mapPreviewMediaError,
  microsecondsToSeconds,
  resolvePreviewActionForKey,
  secondsToMicroseconds
} from '../src/shared/preview'

describe('Preview timing, seek, error mapping, and shortcut helpers', () => {
  it('converts accurately between playback seconds and integer microseconds', () => {
    expect(secondsToMicroseconds(1.234567)).toBe(1_234_567)
    expect(secondsToMicroseconds(0)).toBe(0)
    expect(secondsToMicroseconds(-2)).toBe(0)
    expect(secondsToMicroseconds(Number.NaN)).toBe(0)
    expect(microsecondsToSeconds(2_500_000)).toBe(2.5)
    expect(microsecondsToSeconds(-5)).toBe(0)
  })

  it('clamps seek positions, ratios, and volume safely', () => {
    expect(clampSeekSeconds(-5, 10)).toBe(0)
    expect(clampSeekSeconds(15, 10)).toBe(10)
    expect(clampSeekSeconds(4.2, 10)).toBe(4.2)
    expect(clampSeekSeconds(4, 0)).toBe(0)

    expect(computeSeekSecondsFromRatio(-0.5, 20)).toBe(0)
    expect(computeSeekSecondsFromRatio(0.25, 20)).toBe(5)
    expect(computeSeekSecondsFromRatio(2, 20)).toBe(20)
    expect(computeSeekRatio(5, 20)).toBe(0.25)
    expect(computeSeekRatio(10, 0)).toBe(0)

    expect(clampVolume(-1)).toBe(0)
    expect(clampVolume(0.45)).toBe(0.45)
    expect(clampVolume(2)).toBe(1)
    expect(PLAYBACK_SPEEDS).toEqual([0.25, 0.5, 1, 1.5, 2])
  })

  it('computes frame step from rational FPS metadata with honest fallback', () => {
    const ntsc = computeFrameStepSeconds(30000, 1001)
    expect(ntsc.isEstimated).toBe(false)
    expect(ntsc.stepSec).toBeCloseTo(1001 / 30000, 8)

    const pal = computeFrameStepSeconds(25, 1)
    expect(pal.isEstimated).toBe(false)
    expect(pal.stepSec).toBe(0.04)

    const fallback = computeFrameStepSeconds(undefined, undefined)
    expect(fallback.isEstimated).toBe(true)
    expect(fallback.stepSec).toBeCloseTo(1 / 30, 8)
  })

  it('formats preview timestamps cleanly', () => {
    expect(formatPreviewTime(0)).toBe('00:00.00')
    expect(formatPreviewTime(65.43)).toBe('01:05.43')
    expect(formatPreviewTime(3725.09)).toBe('01:02:05.09')
    expect(formatPreviewTime(-3)).toBe('00:00.00')
    expect(formatPreviewTime(Number.NaN)).toBe('00:00.00')
  })

  it('maps MediaError codes to clear user-facing messages', () => {
    expect(mapPreviewMediaError(1)).toMatch(/aborted/i)
    expect(mapPreviewMediaError(2)).toMatch(/stream error/i)
    expect(mapPreviewMediaError(3)).toMatch(/decode/i)
    expect(mapPreviewMediaError(4)).toMatch(/not supported/i)
    expect(mapPreviewMediaError(undefined, 'Custom error')).toBe('Custom error')
  })

  it('resolves preview keyboard shortcuts and guards editable elements', () => {
    expect(resolvePreviewActionForKey(' ')).toBe('toggle-play')
    expect(resolvePreviewActionForKey('ArrowLeft')).toBe('seek-back')
    expect(resolvePreviewActionForKey('ArrowRight')).toBe('seek-forward')
    expect(resolvePreviewActionForKey('Home')).toBe('jump-start')
    expect(resolvePreviewActionForKey('m')).toBe('toggle-mute')
    expect(resolvePreviewActionForKey('M')).toBe('toggle-mute')
    expect(resolvePreviewActionForKey('Enter')).toBeNull()

    expect(isEditableElement({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableElement({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(isEditableElement({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableElement({ isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(isEditableElement({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false)
    expect(isEditableElement(null)).toBe(false)
  })
})
