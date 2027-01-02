import { z } from 'zod'
import { ClipEffectInstanceSchema, type ClipEffectInstance, type Keyframe } from './editingTools'
import type { UnifiedSceneSegment } from './footageUnderstanding'
import { getStudioInstructionMode } from './studioModes'

export const MotionStyleSchema = z.enum(['off', 'subtle', 'dynamic'])
export type MotionStyle = z.infer<typeof MotionStyleSchema>
export const MOTION_STYLES: Record<MotionStyle, string> = { off: 'Off', subtle: 'Subtle cinematic', dynamic: 'Dynamic accents' }

type MotionParams = {
  style: MotionStyle; instructions: string; formatId: string; role: string;
  durationUs: number; sourceWidth: number | null | undefined; sourceHeight: number | null | undefined;
  outputWidth: number; outputHeight: number; segment: UnifiedSceneSegment | undefined;
  existingEffects: readonly ClipEffectInstance[]; effectId: string; ordinal: number
}
type MotionResult = { effects: ClipEffectInstance[]; preset: 'push-in' | 'pull-back' | 'cut-punch' | 'light-accent' | null }

const key = (timeUs: number, value: number, interpolation: Keyframe['interpolation'] = 'ease_in_out'): Keyframe => ({ timeUs, value, interpolation })

/** Generates one original, editable finishing recipe, never a retime or source replacement.
 * Known-good framing is required; full-body content is prioritized over zoom.
 */
export function buildMotionFinishing(p: MotionParams): MotionResult {
  const unchanged: MotionResult = { effects: [...p.existingEffects], preset: null }
  const mode = getStudioInstructionMode(p.instructions)
  const [app, ...userLines] = p.instructions.split('\nUser instructions: ')
  const user = userLines.join('\nUser instructions: ')
  if (!mode || p.style === 'off' || p.durationUs < 1_000_000 ||
      /\b(?:no|without|disable|avoid|skip|remove)\s+(?:any\s+)?(?:motion|animations?|effects?|zoom|punch.?in|crop|camera movement)\b|\b(?:keep|preserve)\s+(?:the\s+)?(?:original|source|full)\s+framing\b/i.test(user)) return unchanged
  const seg = p.segment
  if (!seg || seg.uncertain || (seg.confidence ?? 0) < 0.65 ||
      seg.qualityScores.framingScore < 0.7 || seg.qualityScores.sharpnessScore < 0.6 ||
      seg.modelInterpretation?.blur === true || seg.modelInterpretation?.cameraShake === true ||
      seg.modelInterpretation?.occlusion === true || seg.modelInterpretation?.poorExposure === true ||
      seg.observedFacts?.hasBlackFrame || seg.observedFacts?.blurredByMetric ||
      seg.observedFacts?.highMotionByMetric || seg.observedFacts?.poorlyExposedByMetric) return unchanged
  if (p.existingEffects.some(f => f.enabled && ['transition.fade', 'speed.ramp'].includes(f.toolId))) return unchanged

  const speechFirst = mode === 'quick' || p.formatId === 'speech_story' || p.formatId === 'fitness_educational' ||
    seg.hasSpeech || seg.speechSegments?.length > 0 || seg.contextCategories.includes('camera_facing_speech')
  const peak = p.role === 'hook' || p.role === 'peak'
  const bodyFraming = seg.contextCategories.some(c => c === 'workout_activity' || c === 'physique_posing') ||
    (/^(physique_flex|workout_montage|transformation)$/.test(p.formatId) && seg.shotType !== 'detail')
  const sw = p.sourceWidth ?? 0, sh = p.sourceHeight ?? 0
  const nearAspect = sw > 0 && sh > 0 && p.outputWidth > 0 && p.outputHeight > 0 &&
    Math.abs(Math.log((sw / sh) / (p.outputWidth / p.outputHeight))) < 0.018
  const enoughPixels = Math.min(sw, sh) >= Math.min(p.outputWidth, p.outputHeight) * 0.75
  const existingTransform = p.existingEffects.find(f => f.toolId === 'transform.crop_fit')
  // Never override a real framing decision (or a disabled effect).
  const neutralTransform = existingTransform?.enabled && existingTransform.params.mode === 0 &&
    existingTransform.params.zoom === 1 && (existingTransform.params.panX ?? 0) === 0 &&
    (existingTransform.params.panY ?? 0) === 0 && !existingTransform.keyframes
  const canZoom = nearAspect && enoughPixels && !bodyFraming && !seg.repetitive &&
    ['medium', 'wide', 'detail'].includes(seg.shotType) && (!existingTransform || neutralTransform)
  if (canZoom) {
    if (speechFirst && (seg.shotType !== 'medium' || p.durationUs < 2_000_000)) return unchanged
    const dynamic = p.style === 'dynamic' && !speechFirst && peak
    const last = Math.max(1, p.durationUs - 1)
    const zooms: Keyframe[] = dynamic
      ? [key(0, 1.10, 'ease_out'), key(Math.min(420_000, last), 1.02), key(last, 1.02)]
      : p.ordinal % 2 === 0 ? [key(0, 1.01), key(last, speechFirst ? 1.045 : 1.065)]
      : [key(0, speechFirst ? 1.045 : 1.065), key(last, 1.01)]
    const fx = ClipEffectInstanceSchema.parse({
      id: neutralTransform ? existingTransform!.id : p.effectId, toolId: 'transform.crop_fit', enabled: true,
      params: { mode: 2, zoom: zooms[0]!.value, panX: 0, panY: 0 }, keyframes: { zoom: zooms }
    })
    return {
      effects: [...p.existingEffects.filter(f => !neutralTransform || f.id !== existingTransform!.id), fx],
      preset: dynamic ? 'cut-punch' : p.ordinal % 2 === 0 ? 'push-in' : 'pull-back'
    }
  }
  // A full-body shot can receive a restrained highlight lift without cropping
  // its subject, only when color finishing was already enabled. No flashing.
  if (p.style !== 'dynamic' || !peak || speechFirst || !bodyFraming ||
      !app?.split('\n').includes('Apply appropriate supported color correction or grading.') ||
      /\b(?:color|colour|grad(?:e|ing)|monochrome|black and white|filter|lut|saturat\w*|contrast|brightness|flash)\b/i.test(user)) return unchanged
  const grade = p.existingEffects.find(f => f.enabled && f.toolId === 'color.basic' && !f.keyframes)
  if (!grade || (grade.params.brightness ?? 0) > 0.06 || (grade.params.contrast ?? 1) > 1.14) return unchanged
  const brightness = grade.params.brightness ?? 0
  const contrast = grade.params.contrast ?? 1
  const duration = Math.min(700_000, Math.floor(p.durationUs / 2))
  const lift = ClipEffectInstanceSchema.parse({
    ...grade, keyframes: {
      brightness: [key(0, brightness), key(Math.floor(duration / 3), Math.min(0.08, brightness + 0.025)),
        key(duration, brightness)],
      contrast: [key(0, contrast), key(Math.floor(duration / 3), Math.min(1.17, contrast + 0.025)),
        key(duration, contrast)]
    }
  })
  return { effects: p.existingEffects.map(f => f.id === grade.id ? lift : f), preset: 'light-accent' }
}
