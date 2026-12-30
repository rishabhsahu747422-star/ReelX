import { z } from 'zod'
import type { MediaAsset } from './project'

/**
 * Shared Editing Tool Registry & Keyframe Foundation (M18).
 *
 * Design invariants:
 * - Strictly preserves canonical `.reelx.json` `schemaVersion: 1`.
 * - Uses integer microseconds (`Us` suffix) for all time positions & durations.
 * - Modeled after `AnalysisProviderContract` in `src/shared/analysis.ts`.
 * - Only real, end-to-end implemented tools are registered in `EDITING_TOOL_REGISTRY`.
 *   Planned tools (`transform.crop_fit`, `transition.fade`) are listed separately in
 *   `DEFERRED_EDITING_TOOLS` and cannot be added to active effect stacks.
 * - Zero raw FFmpeg filter templates or shell commands are exposed to AI discovery.
 */

export const EDITING_TOOLS_SCHEMA_VERSION = 1 as const
export const MAX_EFFECTS_PER_CLIP = 24 as const
export const MAX_KEYFRAMES_PER_PARAM = 200 as const
export const MAX_TOOL_PRESETS = 100 as const

export const TOOL_CATEGORIES = [
  'transform',
  'color',
  'audio',
  'effect',
  'transition',
  'text',
  'mask'
] as const
export type ToolCategory = (typeof TOOL_CATEGORIES)[number]
export const ToolCategorySchema = z.enum(TOOL_CATEGORIES)

export const TOOL_TARGET_SCOPES = ['clip', 'track', 'transition'] as const
export type ToolTargetScope = (typeof TOOL_TARGET_SCOPES)[number]
export const ToolTargetScopeSchema = z.enum(TOOL_TARGET_SCOPES)

export const TOOL_PREVIEW_SUPPORT_LEVELS = [
  'exact',
  'approximate',
  'export_only',
  'none'
] as const
export type ToolPreviewSupport = (typeof TOOL_PREVIEW_SUPPORT_LEVELS)[number]
export const ToolPreviewSupportSchema = z.enum(TOOL_PREVIEW_SUPPORT_LEVELS)

export const TOOL_EXPORT_SUPPORT_LEVELS = [
  'ffmpeg_filter',
  'custom_compositor',
  'none'
] as const
export type ToolExportSupport = (typeof TOOL_EXPORT_SUPPORT_LEVELS)[number]
export const ToolExportSupportSchema = z.enum(TOOL_EXPORT_SUPPORT_LEVELS)

export const TOOL_MEDIA_TYPES = ['video', 'audio', 'image'] as const
export type ToolMediaType = MediaAsset['mediaType']
export const ToolMediaTypeSchema = z.enum(TOOL_MEDIA_TYPES)

export const INTERPOLATION_CURVES = [
  'linear',
  'hold',
  'ease_in',
  'ease_out',
  'ease_in_out'
] as const
export type InterpolationCurve = (typeof INTERPOLATION_CURVES)[number]
export const InterpolationCurveSchema = z.enum(INTERPOLATION_CURVES)

export const REGISTERED_TOOL_IDS = [
  'audio.gain',
  'audio.fade',
  'color.basic',
  'color.grade',
  'transform.opacity',
  'transform.crop_fit',
  'transition.fade',
  'speed.ramp'
] as const
export type RegisteredToolId = (typeof REGISTERED_TOOL_IDS)[number]
export const RegisteredToolIdSchema = z.enum(REGISTERED_TOOL_IDS)

// --- Parameter Schemas (strict Zod contracts, bounded finite values) ---

export const AudioGainParamsSchema = z
  .object({
    gainLinear: z.number().finite().min(0).max(4)
  })
  .strict()
export type AudioGainParams = z.infer<typeof AudioGainParamsSchema>

export const AudioFadeParamsSchema = z
  .object({
    fadeInUs: z.number().int().min(0).max(60_000_000),
    fadeOutUs: z.number().int().min(0).max(60_000_000)
  })
  .strict()
export type AudioFadeParams = z.infer<typeof AudioFadeParamsSchema>

export const ColorBasicParamsSchema = z
  .object({
    brightness: z.number().finite().min(-1).max(1),
    contrast: z.number().finite().min(0).max(2),
    saturation: z.number().finite().min(0).max(3),
    gamma: z.number().finite().min(0.1).max(10)
  })
  .strict()
export type ColorBasicParams = z.infer<typeof ColorBasicParamsSchema>

export const ColorGradeParamsSchema = z
  .object({
    temperature: z.number().finite().min(-1).max(1),
    tint: z.number().finite().min(-1).max(1),
    vignette: z.number().finite().min(0).max(1),
    sharpen: z.number().finite().min(0).max(1)
  })
  .strict()
export type ColorGradeParams = z.infer<typeof ColorGradeParamsSchema>

export const TransformOpacityParamsSchema = z
  .object({
    opacity: z.number().finite().min(0).max(1)
  })
  .strict()
export type TransformOpacityParams = z.infer<typeof TransformOpacityParamsSchema>

/**
 * mode: 0 = fit (letterbox), 1 = fill (center-crop cover e.g. 16:9->9:16), 2 = zoom_crop (manual zoom/pan).
 */
export const TransformCropFitParamsSchema = z
  .object({
    mode: z.number().int().min(0).max(2),
    zoom: z.number().finite().min(1).max(4),
    panX: z.number().finite().min(-1).max(1),
    panY: z.number().finite().min(-1).max(1)
  })
  .strict()
export type TransformCropFitParams = z.infer<typeof TransformCropFitParamsSchema>

/**
 * kind: 0 = crossfade (xfade/acrossfade), 1 = fade_to_black, 2 = dip_to_black.
 * audioCrossfade: 0 = off, 1 = on.
 */
export const TransitionFadeParamsSchema = z
  .object({
    kind: z.number().int().min(0).max(2),
    durationUs: z.number().int().min(0).max(5_000_000),
    audioCrossfade: z.number().int().min(0).max(1)
  })
  .strict()
export type TransitionFadeParams = z.infer<typeof TransitionFadeParamsSchema>

export const SpeedRampParamsSchema = z
  .object({
    speedMultiplier: z.number().finite().min(0.25).max(4)
  })
  .strict()
export type SpeedRampParams = z.infer<typeof SpeedRampParamsSchema>

export interface EditingToolParamSpec {
  readonly key: string
  readonly label: string
  readonly unit: 'linear' | 'seconds' | 'ratio' | 'offset' | 'gamma'
  readonly min: number
  readonly max: number
  readonly step: number
  readonly defaultValue: number
  readonly animatable: boolean
  readonly description: string
}

export interface EditingToolDescriptor<TParams extends Record<string, number> = Record<string, number>> {
  readonly toolId: RegisteredToolId
  readonly version: string
  readonly category: ToolCategory
  readonly label: string
  readonly description: string
  readonly targetScopes: readonly ToolTargetScope[]
  readonly supportedMediaTypes: readonly ToolMediaType[]
  readonly implemented: true
  readonly paramsSchema: z.ZodType<TParams>
  readonly defaultParams: TParams
  readonly paramSpecs: readonly EditingToolParamSpec[]
  readonly animatableParams: readonly string[]
  readonly previewSupport: ToolPreviewSupport
  readonly previewSupportNote: string
  readonly exportSupport: ToolExportSupport
  readonly requiredFfmpegFilters: readonly string[]
  readonly aiMetadata: {
    readonly intentTags: readonly string[]
    readonly summary: string
    readonly safeForAutoEdit: boolean
  }
}

export interface DeferredToolEntry {
  readonly toolId: string
  readonly category: ToolCategory
  readonly label: string
  readonly reason: string
  readonly plannedMilestone: string
}

/**
 * Both `transform.crop_fit` and `transition.fade` were promoted into `EDITING_TOOL_REGISTRY` in M19.5.
 * Kept empty for strict backward compatibility with existing exports.
 */
export const DEFERRED_EDITING_TOOLS: readonly DeferredToolEntry[] = [] as const

export const EDITING_TOOL_REGISTRY: Readonly<Record<RegisteredToolId, EditingToolDescriptor>> = {
  'audio.gain': {
    toolId: 'audio.gain',
    version: '1.0.0',
    category: 'audio',
    label: 'Audio Gain',
    description: 'Adjusts clip audio loudness using a linear gain multiplier (0.0× to 4.0×).',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'audio'],
    implemented: true,
    paramsSchema: AudioGainParamsSchema,
    defaultParams: { gainLinear: 1 },
    paramSpecs: [
      {
        key: 'gainLinear',
        label: 'Gain',
        unit: 'linear',
        min: 0,
        max: 4,
        step: 0.05,
        defaultValue: 1,
        animatable: true,
        description: 'Linear volume multiplier (1.0 = 0 dB, 0.0 = silence, >1.0 boosts on export).'
      }
    ],
    animatableParams: ['gainLinear'],
    previewSupport: 'approximate',
    previewSupportNote:
      'HTML5 media elements clamp volume to [0, 1]; gain boosts above 1.0× are rendered accurately on FFmpeg export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['volume'],
    aiMetadata: {
      intentTags: ['audio', 'volume', 'loudness', 'gain', 'duck', 'boost'],
      summary: 'Scale a clip audio level from mute (0) up to 4× (+12 dB).',
      safeForAutoEdit: true
    }
  },
  'audio.fade': {
    toolId: 'audio.fade',
    version: '1.0.0',
    category: 'audio',
    label: 'Audio Fade',
    description: 'Applies smooth fade-in and fade-out ramps at the start and end of a clip.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'audio'],
    implemented: true,
    paramsSchema: AudioFadeParamsSchema,
    defaultParams: { fadeInUs: 0, fadeOutUs: 0 },
    paramSpecs: [
      {
        key: 'fadeInUs',
        label: 'Fade In',
        unit: 'seconds',
        min: 0,
        max: 60_000_000,
        step: 50_000,
        defaultValue: 0,
        animatable: false,
        description: 'Duration in microseconds for the opening linear fade-in.'
      },
      {
        key: 'fadeOutUs',
        label: 'Fade Out',
        unit: 'seconds',
        min: 0,
        max: 60_000_000,
        step: 50_000,
        defaultValue: 0,
        animatable: false,
        description: 'Duration in microseconds for the closing linear fade-out.'
      }
    ],
    animatableParams: [],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview updates element volume once per animation frame; FFmpeg applies sample-accurate afade envelopes on export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['afade'],
    aiMetadata: {
      intentTags: ['audio', 'fade', 'fade-in', 'fade-out', 'smooth', 'ramp'],
      summary: 'Smoothly ramp audio level up at clip start and down at clip end.',
      safeForAutoEdit: true
    }
  },
  'color.basic': {
    toolId: 'color.basic',
    version: '1.0.0',
    category: 'color',
    label: 'Basic Color',
    description: 'Adjusts brightness, contrast, saturation, and gamma using FFmpeg eq.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'image'],
    implemented: true,
    paramsSchema: ColorBasicParamsSchema,
    defaultParams: { brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
    paramSpecs: [
      {
        key: 'brightness',
        label: 'Brightness',
        unit: 'offset',
        min: -1,
        max: 1,
        step: 0.02,
        defaultValue: 0,
        animatable: true,
        description: 'Luminance offset (-1.0 dark to +1.0 bright, 0.0 neutral).'
      },
      {
        key: 'contrast',
        label: 'Contrast',
        unit: 'ratio',
        min: 0,
        max: 2,
        step: 0.02,
        defaultValue: 1,
        animatable: true,
        description: 'Contrast multiplier (1.0 neutral).'
      },
      {
        key: 'saturation',
        label: 'Saturation',
        unit: 'ratio',
        min: 0,
        max: 3,
        step: 0.05,
        defaultValue: 1,
        animatable: true,
        description: 'Color saturation multiplier (0.0 grayscale, 1.0 neutral).'
      },
      {
        key: 'gamma',
        label: 'Gamma',
        unit: 'gamma',
        min: 0.1,
        max: 10,
        step: 0.05,
        defaultValue: 1,
        animatable: true,
        description: 'Midtone gamma exponent (1.0 neutral; exact rendering occurs on FFmpeg export).'
      }
    ],
    animatableParams: ['brightness', 'contrast', 'saturation', 'gamma'],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview approximates brightness, contrast, and saturation using CSS filters; gamma is rendered accurately on FFmpeg export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['eq'],
    aiMetadata: {
      intentTags: ['color', 'grade', 'brightness', 'contrast', 'saturation', 'gamma', 'exposure'],
      summary: 'Perform basic primary color adjustments (brightness, contrast, saturation, gamma).',
      safeForAutoEdit: true
    }
  },
  'transform.opacity': {
    toolId: 'transform.opacity',
    version: '1.0.0',
    category: 'transform',
    label: 'Opacity',
    description: 'Controls clip visual opacity over the black timeline canvas (0.0 to 1.0).',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'image'],
    implemented: true,
    paramsSchema: TransformOpacityParamsSchema,
    defaultParams: { opacity: 1 },
    paramSpecs: [
      {
        key: 'opacity',
        label: 'Opacity',
        unit: 'ratio',
        min: 0,
        max: 1,
        step: 0.02,
        defaultValue: 1,
        animatable: true,
        description: 'Visual opacity multiplier (0.0 black/transparent to 1.0 fully opaque).'
      }
    ],
    animatableParams: ['opacity'],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview uses CSS opacity over the dark monitor surface; export blends against black in planar RGB (colorchannelmixer when static, geq when keyframed) before yuv420p encoding.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['colorchannelmixer'],
    aiMetadata: {
      intentTags: ['transform', 'opacity', 'fade', 'alpha', 'dim'],
      summary: 'Dim or fade a visual clip against the black project background.',
      safeForAutoEdit: true
    }
  },
  'color.grade': {
    toolId: 'color.grade',
    version: '1.0.0',
    category: 'color',
    label: 'Color Grade',
    description: 'Warm/cool temperature, green/magenta tint, vignette, and sharpening.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'image'],
    implemented: true,
    paramsSchema: ColorGradeParamsSchema,
    defaultParams: { temperature: 0, tint: 0, vignette: 0, sharpen: 0 },
    paramSpecs: [
      {
        key: 'temperature',
        label: 'Temperature',
        unit: 'offset',
        min: -1,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: false,
        description: 'Cool blue (-1) to warm amber (+1) midtone balance.'
      },
      {
        key: 'tint',
        label: 'Tint',
        unit: 'offset',
        min: -1,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: false,
        description: 'Green (-1) to magenta (+1) midtone tint.'
      },
      {
        key: 'vignette',
        label: 'Vignette',
        unit: 'ratio',
        min: 0,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: false,
        description: 'Subtle edge darkening intensity (0 off, 1 strong).'
      },
      {
        key: 'sharpen',
        label: 'Sharpen',
        unit: 'ratio',
        min: 0,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: false,
        description: 'Unsharp mask clarity boost (0 off, 1 strong).'
      }
    ],
    animatableParams: [],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview approximates temperature/vignette with CSS filters; FFmpeg renders colorbalance, vignette, and unsharp accurately on export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['colorbalance', 'vignette', 'unsharp'],
    aiMetadata: {
      intentTags: ['color', 'temperature', 'warm', 'cool', 'tint', 'vignette', 'sharpen', 'cinematic'],
      summary: 'Apply secondary color grade (temperature, tint, vignette, sharpen).',
      safeForAutoEdit: true
    }
  },
  'transform.crop_fit': {
    toolId: 'transform.crop_fit',
    version: '1.0.0',
    category: 'transform',
    label: 'Crop & Fit',
    description: 'Controls fit (letterbox), fill (center-crop cover e.g. 9:16/1:1), and animated zoom/pan.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'image'],
    implemented: true,
    paramsSchema: TransformCropFitParamsSchema,
    defaultParams: { mode: 0, zoom: 1, panX: 0, panY: 0 },
    paramSpecs: [
      {
        key: 'mode',
        label: 'Mode',
        unit: 'ratio',
        min: 0,
        max: 2,
        step: 1,
        defaultValue: 0,
        animatable: false,
        description: '0 = Fit (letterbox), 1 = Fill (cover crop), 2 = Zoom & Pan crop.'
      },
      {
        key: 'zoom',
        label: 'Zoom',
        unit: 'ratio',
        min: 1,
        max: 4,
        step: 0.05,
        defaultValue: 1,
        animatable: true,
        description: 'Scale factor applied around the panned crop window (1.0–4.0×).'
      },
      {
        key: 'panX',
        label: 'Pan X',
        unit: 'offset',
        min: -1,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: true,
        description: 'Horizontal crop offset (-1 left edge, 0 center, +1 right edge).'
      },
      {
        key: 'panY',
        label: 'Pan Y',
        unit: 'offset',
        min: -1,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        animatable: true,
        description: 'Vertical crop offset (-1 top edge, 0 center, +1 bottom edge).'
      }
    ],
    animatableParams: ['zoom', 'panX', 'panY'],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview applies CSS object-fit and transform scale/translate; FFmpeg applies exact crop+scale with animated zoom/pan on export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['crop'],
    aiMetadata: {
      intentTags: ['crop', 'fit', 'fill', 'reframe', '9:16', 'vertical', 'zoom', 'pan', 'ken-burns'],
      summary: 'Reframe video (fit/fill/crop) for 9:16, 1:1, or 16:9 with optional animated zoom and pan.',
      safeForAutoEdit: true
    }
  },
  'transition.fade': {
    toolId: 'transition.fade',
    version: '1.0.0',
    category: 'transition',
    label: 'Transition',
    description: 'Applies crossfade (xfade/acrossfade), fade to black, or dip to black at clip boundaries.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video', 'image'],
    implemented: true,
    paramsSchema: TransitionFadeParamsSchema,
    defaultParams: { kind: 0, durationUs: 500_000, audioCrossfade: 1 },
    paramSpecs: [
      {
        key: 'kind',
        label: 'Kind',
        unit: 'ratio',
        min: 0,
        max: 2,
        step: 1,
        defaultValue: 0,
        animatable: false,
        description: '0 = Crossfade into clip, 1 = Fade to black out, 2 = Dip to black (in/out).'
      },
      {
        key: 'durationUs',
        label: 'Duration',
        unit: 'seconds',
        min: 0,
        max: 5_000_000,
        step: 50_000,
        defaultValue: 500_000,
        animatable: false,
        description: 'Transition duration in microseconds.'
      },
      {
        key: 'audioCrossfade',
        label: 'Audio Xfade',
        unit: 'ratio',
        min: 0,
        max: 1,
        step: 1,
        defaultValue: 1,
        animatable: false,
        description: '1 = crossfade embedded audio alongside video crossfade, 0 = video only.'
      }
    ],
    animatableParams: [],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview applies opacity dip envelope near cut edges; FFmpeg renders exact xfade/acrossfade and fade-to-black on export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['xfade', 'acrossfade', 'fade'],
    aiMetadata: {
      intentTags: ['transition', 'crossfade', 'fade', 'dip-to-black', 'fade-to-black', 'smooth'],
      summary: 'Transition between clips using crossfade, fade-to-black, or dip-to-black.',
      safeForAutoEdit: true
    }
  },
  'speed.ramp': {
    toolId: 'speed.ramp',
    version: '1.0.0',
    category: 'effect',
    label: 'Speed / Ramp',
    description: 'Controls slow motion, fast motion, or keyframed piecewise speed ramps.',
    targetScopes: ['clip'],
    supportedMediaTypes: ['video'],
    implemented: true,
    paramsSchema: SpeedRampParamsSchema,
    defaultParams: { speedMultiplier: 1 },
    paramSpecs: [
      {
        key: 'speedMultiplier',
        label: 'Speed',
        unit: 'ratio',
        min: 0.25,
        max: 4,
        step: 0.05,
        defaultValue: 1,
        animatable: true,
        description: 'Playback speed multiplier (0.25× slow motion to 4.0× fast motion).'
      }
    ],
    animatableParams: ['speedMultiplier'],
    previewSupport: 'approximate',
    previewSupportNote:
      'Preview adjusts HTML5 playbackRate per animation frame; FFmpeg renders synchronized piecewise setpts + atempo segments on export.',
    exportSupport: 'ffmpeg_filter',
    requiredFfmpegFilters: ['volume'],
    aiMetadata: {
      intentTags: ['speed', 'slow-motion', 'slowmo', 'ramp', 'fast', 'timelapse'],
      summary: 'Apply constant slow/fast motion or keyframed speed ramp with synchronized audio.',
      safeForAutoEdit: true
    }
  }
}

export function getEditingToolDescriptor(toolId: string): EditingToolDescriptor | undefined {
  return (EDITING_TOOL_REGISTRY as Record<string, EditingToolDescriptor | undefined>)[toolId]
}

export function listEditingToolsForMediaType(mediaType: ToolMediaType): EditingToolDescriptor[] {
  return Object.values(EDITING_TOOL_REGISTRY).filter((descriptor) =>
    descriptor.supportedMediaTypes.includes(mediaType)
  )
}

export function getParamSpec(
  descriptor: EditingToolDescriptor,
  paramKey: string
): EditingToolParamSpec | undefined {
  return descriptor.paramSpecs.find((spec) => spec.key === paramKey)
}

// --- Keyframe & Interpolation Schemas ---

export const KeyframeSchema = z
  .object({
    timeUs: z.number().int().min(0).max(86_400_000_000), // Up to 24h clip-local time
    value: z.number().finite(),
    interpolation: InterpolationCurveSchema
  })
  .strict()
export type Keyframe = z.infer<typeof KeyframeSchema>

export const KeyframeTrackSchema = z.array(KeyframeSchema).max(MAX_KEYFRAMES_PER_PARAM)

export function applyInterpolationCurve(t: number, curve: InterpolationCurve): number {
  const clamped = Math.max(0, Math.min(1, t))
  switch (curve) {
    case 'hold':
      return 0
    case 'ease_in':
      return clamped * clamped
    case 'ease_out':
      return 1 - (1 - clamped) * (1 - clamped)
    case 'ease_in_out':
      return clamped < 0.5
        ? 2 * clamped * clamped
        : 1 - ((-2 * clamped + 2) * (-2 * clamped + 2)) / 2
    case 'linear':
    default:
      return clamped
  }
}

/**
 * Pure, deterministic keyframe evaluator using clip-local integer microsecond timestamps.
 * Never throws on unsorted keyframes or boundary inputs.
 */
export function evaluateKeyframeTrack(
  keyframes: readonly Keyframe[] | undefined,
  localTimeUs: number,
  fallbackValue: number
): number {
  if (!keyframes || keyframes.length === 0) {
    return fallbackValue
  }

  const safeTime = Number.isFinite(localTimeUs) ? Math.max(0, Math.round(localTimeUs)) : 0
  if (keyframes.length === 1) {
    return keyframes[0]!.value
  }

  const sorted =
    keyframes.every((kf, i) => i === 0 || kf.timeUs >= keyframes[i - 1]!.timeUs)
      ? keyframes
      : [...keyframes].sort((a, b) => a.timeUs - b.timeUs)

  const first = sorted[0]!
  if (safeTime <= first.timeUs) {
    return first.value
  }

  const last = sorted[sorted.length - 1]!
  if (safeTime >= last.timeUs) {
    return last.value
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i]!
    const b = sorted[i + 1]!
    if (safeTime === a.timeUs) return a.value
    if (safeTime === b.timeUs) return b.value
    if (safeTime > a.timeUs && safeTime < b.timeUs) {
      const span = b.timeUs - a.timeUs
      if (span <= 0) return b.value
      if (a.interpolation === 'hold') return a.value
      const ratio = (safeTime - a.timeUs) / span
      const eased = applyInterpolationCurve(ratio, a.interpolation)
      return a.value + (b.value - a.value) * eased
    }
  }

  return last.value
}

// --- Effect Instance, Stack & Preset Schemas ---

function validateToolParamsAndKeyframes(
  value: {
    toolId: string
    params: Record<string, number>
    keyframes?: Record<string, Keyframe[]>
  },
  ctx: z.RefinementCtx
): void {
  const descriptor = getEditingToolDescriptor(value.toolId)
  if (!descriptor) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Unknown or unimplemented editing tool "${value.toolId}".`,
      path: ['toolId']
    })
    return
  }

  const parsedParams = descriptor.paramsSchema.safeParse(value.params)
  if (!parsedParams.success) {
    for (const issue of parsedParams.error.issues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: issue.message,
        path: ['params', ...issue.path]
      })
    }
  }

  if (value.keyframes) {
    const allowedAnimatable = new Set(descriptor.animatableParams)
    for (const [paramKey, track] of Object.entries(value.keyframes)) {
      if (!allowedAnimatable.has(paramKey)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Parameter "${paramKey}" on tool "${value.toolId}" is not animatable.`,
          path: ['keyframes', paramKey]
        })
        continue
      }
      const spec = getParamSpec(descriptor, paramKey)
      if (!spec) continue
      for (let i = 0; i < track.length; i += 1) {
        const kf = track[i]!
        if (kf.value < spec.min || kf.value > spec.max) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Keyframe value ${kf.value} for "${paramKey}" is out of range [${spec.min}, ${spec.max}].`,
            path: ['keyframes', paramKey, i, 'value']
          })
        }
      }
    }
  }
}

export const ClipEffectInstanceSchema = z
  .object({
    id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    toolId: RegisteredToolIdSchema,
    enabled: z.boolean(),
    params: z.record(z.string(), z.number().finite()),
    keyframes: z.record(z.string(), KeyframeTrackSchema).optional()
  })
  .strict()
  .superRefine((instance, ctx) => {
    validateToolParamsAndKeyframes(instance, ctx)
  })
export type ClipEffectInstance = z.infer<typeof ClipEffectInstanceSchema>

export const EffectStackSchema = z
  .array(ClipEffectInstanceSchema)
  .max(MAX_EFFECTS_PER_CLIP)
  .superRefine((stack, ctx) => {
    const seen = new Set<string>()
    for (let i = 0; i < stack.length; i += 1) {
      const id = stack[i]!.id
      if (seen.has(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate effect instance id "${id}".`,
          path: [i, 'id']
        })
      }
      seen.add(id)
    }
  })

export const ClipEffectsMapSchema = z.record(
  z.string().min(1).max(128),
  EffectStackSchema
)
export type ClipEffectsMap = z.infer<typeof ClipEffectsMapSchema>

export const ToolPresetSchema = z
  .object({
    id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().trim().min(1).max(80),
    toolId: RegisteredToolIdSchema,
    params: z.record(z.string(), z.number().finite()),
    createdAt: z.string().datetime()
  })
  .strict()
  .superRefine((preset, ctx) => {
    validateToolParamsAndKeyframes(preset, ctx)
  })
export type ToolPreset = z.infer<typeof ToolPresetSchema>

// --- AI Discovery Export (pure metadata, zero shell/FFmpeg strings) ---

export interface AiDiscoverableToolSummary {
  readonly toolId: RegisteredToolId
  readonly version: string
  readonly category: ToolCategory
  readonly label: string
  readonly summary: string
  readonly intentTags: readonly string[]
  readonly safeForAutoEdit: boolean
  readonly supportedMediaTypes: readonly ToolMediaType[]
  readonly targetScopes: readonly ToolTargetScope[]
  readonly previewSupport: ToolPreviewSupport
  readonly params: readonly {
    readonly key: string
    readonly label: string
    readonly unit: EditingToolParamSpec['unit']
    readonly min: number
    readonly max: number
    readonly defaultValue: number
    readonly animatable: boolean
  }[]
}

/**
 * Returns compact, strictly bounded tool metadata suitable for future AI planning prompts.
 * Intentionally excludes FFmpeg filter names, templates, shell flags, and executable details.
 */
export function getAiDiscoverableToolsSummary(): AiDiscoverableToolSummary[] {
  return Object.values(EDITING_TOOL_REGISTRY).map((descriptor) => ({
    toolId: descriptor.toolId,
    version: descriptor.version,
    category: descriptor.category,
    label: descriptor.label,
    summary: descriptor.aiMetadata.summary,
    intentTags: [...descriptor.aiMetadata.intentTags],
    safeForAutoEdit: descriptor.aiMetadata.safeForAutoEdit,
    supportedMediaTypes: [...descriptor.supportedMediaTypes],
    targetScopes: [...descriptor.targetScopes],
    previewSupport: descriptor.previewSupport,
    params: descriptor.paramSpecs.map((spec) => ({
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      min: spec.min,
      max: spec.max,
      defaultValue: spec.defaultValue,
      animatable: spec.animatable
    }))
  }))
}

export function formatGainAsDb(gainLinear: number): string {
  if (!Number.isFinite(gainLinear) || gainLinear <= 0.0001) return '-∞ dB'
  const db = 20 * Math.log10(gainLinear)
  if (Math.abs(db) < 0.05) return '0.0 dB'
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`
}

export interface EditingFilterCapabilities {
  eq: boolean
  volume: boolean
  afade: boolean
  fade: boolean
  colorchannelmixer: boolean
  geq: boolean
  crop?: boolean
  zoompan?: boolean
  xfade?: boolean
  acrossfade?: boolean
  ass?: boolean
  colorbalance?: boolean
  vignette?: boolean
  unsharp?: boolean
  loudnorm?: boolean
}

export const EditingFilterCapabilitiesSchema = z
  .object({
    eq: z.boolean(),
    volume: z.boolean(),
    afade: z.boolean(),
    fade: z.boolean(),
    colorchannelmixer: z.boolean(),
    geq: z.boolean(),
    crop: z.boolean().optional(),
    zoompan: z.boolean().optional(),
    xfade: z.boolean().optional(),
    acrossfade: z.boolean().optional(),
    ass: z.boolean().optional(),
    colorbalance: z.boolean().optional(),
    vignette: z.boolean().optional(),
    unsharp: z.boolean().optional(),
    loudnorm: z.boolean().optional()
  })
  .strict()
