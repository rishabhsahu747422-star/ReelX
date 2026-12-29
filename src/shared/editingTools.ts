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
  'transform.opacity'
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

export const TransformOpacityParamsSchema = z
  .object({
    opacity: z.number().finite().min(0).max(1)
  })
  .strict()
export type TransformOpacityParams = z.infer<typeof TransformOpacityParamsSchema>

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
 * Tools intentionally NOT registered in `EDITING_TOOL_REGISTRY` yet.
 * Listed transparently so callers and future AI planners never assume fake support.
 */
export const DEFERRED_EDITING_TOOLS: readonly DeferredToolEntry[] = [
  {
    toolId: 'transform.crop_fit',
    category: 'transform',
    label: 'Crop & Fit',
    reason: 'Deferred until interactive canvas framing handles and safe export crop/pad composition are built.',
    plannedMilestone: 'M19+'
  },
  {
    toolId: 'transition.fade',
    category: 'transition',
    label: 'Transition Fade',
    reason: 'Deferred until cross-clip transition track anchors and xfade/acrossfade graph segments are implemented.',
    plannedMilestone: 'M19+'
  }
] as const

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
}

export const EditingFilterCapabilitiesSchema = z
  .object({
    eq: z.boolean(),
    volume: z.boolean(),
    afade: z.boolean(),
    fade: z.boolean(),
    colorchannelmixer: z.boolean(),
    geq: z.boolean()
  })
  .strict()
