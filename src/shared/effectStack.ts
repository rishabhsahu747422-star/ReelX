import {
  ClipEffectInstanceSchema,
  EffectStackSchema,
  MAX_EFFECTS_PER_CLIP,
  MAX_KEYFRAMES_PER_PARAM,
  evaluateKeyframeTrack,
  getEditingToolDescriptor,
  getParamSpec,
  type ClipEffectInstance,
  type ClipEffectsMap,
  type EditingFilterCapabilities,
  type Keyframe,
  type RegisteredToolId,
  type ToolPreset
} from './editingTools'

/**
 * Pure, immutable Effect Stack operations plus safe preview & FFmpeg filter compilers (M18).
 *
 * Security invariants:
 * - Zero raw user or AI strings are ever interpolated into FFmpeg filter expressions.
 * - Every FFmpeg numeric argument passes finite clamping and fixed-decimal formatting.
 * - Disabled or identity-valued effects emit no filter fragments (strict no-op).
 */

export type EffectStackOpResult =
  | { ok: true; stack: ClipEffectInstance[]; instance?: ClipEffectInstance }
  | { ok: false; code: 'INVALID_TOOL' | 'INVALID_PARAMS' | 'STACK_FULL' | 'NOT_FOUND' | 'INVALID_KEYFRAME'; message: string }

function cloneStack(stack: readonly ClipEffectInstance[]): ClipEffectInstance[] {
  return structuredClone(stack) as ClipEffectInstance[]
}

function formatBoundedFloat(value: number, min: number, max: number, decimals = 4): string {
  const safe = Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min
  const formatted = safe.toFixed(decimals)
  // Avoid "-0.0000"
  return /^-[0.]+$/.test(formatted) ? formatted.slice(1) : formatted
}

function resolveEffectParam(
  instance: ClipEffectInstance,
  key: string,
  localTimeUs: number,
  fallback: number
): number {
  const base = instance.params[key]
  const safeBase = typeof base === 'number' && Number.isFinite(base) ? base : fallback
  const kfTrack = instance.keyframes?.[key]
  return evaluateKeyframeTrack(kfTrack, localTimeUs, safeBase)
}

// --- Pure Immutable Stack Operations ---

export function validateEffectStack(
  stack: readonly ClipEffectInstance[]
): { valid: true } | { valid: false; message: string } {
  const parsed = EffectStackSchema.safeParse(stack)
  if (!parsed.success) {
    return {
      valid: false,
      message: parsed.error.issues[0]?.message ?? 'Effect stack failed validation.'
    }
  }
  return { valid: true }
}

export function addEffect(
  stack: readonly ClipEffectInstance[],
  input: {
    id: string
    toolId: RegisteredToolId
    enabled?: boolean
    params?: Record<string, number>
  }
): EffectStackOpResult {
  if (stack.length >= MAX_EFFECTS_PER_CLIP) {
    return {
      ok: false,
      code: 'STACK_FULL',
      message: `Maximum of ${MAX_EFFECTS_PER_CLIP} effects per clip reached.`
    }
  }

  const descriptor = getEditingToolDescriptor(input.toolId)
  if (!descriptor) {
    return {
      ok: false,
      code: 'INVALID_TOOL',
      message: `Editing tool "${input.toolId}" is not registered or implemented.`
    }
  }

  if (stack.some((item) => item.id === input.id)) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `Effect instance id "${input.id}" already exists in this clip stack.`
    }
  }

  const mergedParams = {
    ...descriptor.defaultParams,
    ...(input.params ?? {})
  }
  const parsed = ClipEffectInstanceSchema.safeParse({
    id: input.id,
    toolId: descriptor.toolId,
    enabled: input.enabled ?? true,
    params: mergedParams
  })

  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: parsed.error.issues[0]?.message ?? 'Invalid effect parameters.'
    }
  }

  return {
    ok: true,
    stack: [...cloneStack(stack), parsed.data],
    instance: parsed.data
  }
}

export function removeEffect(
  stack: readonly ClipEffectInstance[],
  instanceId: string
): EffectStackOpResult {
  const exists = stack.some((item) => item.id === instanceId)
  if (!exists) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }
  return {
    ok: true,
    stack: cloneStack(stack.filter((item) => item.id !== instanceId))
  }
}

export function reorderEffects(
  stack: readonly ClipEffectInstance[],
  fromIndex: number,
  toIndex: number
): EffectStackOpResult {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= stack.length ||
    toIndex < 0 ||
    toIndex >= stack.length
  ) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: 'Reorder indices are out of range.'
    }
  }
  if (fromIndex === toIndex) {
    return { ok: true, stack: cloneStack(stack) }
  }
  const next = cloneStack(stack)
  const [moved] = next.splice(fromIndex, 1)
  if (moved) {
    next.splice(toIndex, 0, moved)
  }
  return { ok: true, stack: next }
}

export function updateEffectParams(
  stack: readonly ClipEffectInstance[],
  instanceId: string,
  patch: Record<string, number>
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }

  const current = stack[index]!
  const candidate: ClipEffectInstance = {
    ...structuredClone(current),
    params: {
      ...current.params,
      ...patch
    }
  }

  const parsed = ClipEffectInstanceSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: parsed.error.issues[0]?.message ?? 'Invalid effect parameter update.'
    }
  }

  const next = cloneStack(stack)
  next[index] = parsed.data
  return { ok: true, stack: next, instance: parsed.data }
}

export function toggleEffectEnabled(
  stack: readonly ClipEffectInstance[],
  instanceId: string,
  enabled?: boolean
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }
  const next = cloneStack(stack)
  const target = next[index]!
  target.enabled = enabled ?? !target.enabled
  return { ok: true, stack: next, instance: target }
}

export function resetEffectParams(
  stack: readonly ClipEffectInstance[],
  instanceId: string
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }
  const current = stack[index]!
  const descriptor = getEditingToolDescriptor(current.toolId)
  if (!descriptor) {
    return {
      ok: false,
      code: 'INVALID_TOOL',
      message: `Editing tool "${current.toolId}" is not registered.`
    }
  }
  const next = cloneStack(stack)
  next[index] = {
    id: current.id,
    toolId: current.toolId,
    enabled: current.enabled,
    params: { ...descriptor.defaultParams }
  }
  return { ok: true, stack: next, instance: next[index] }
}

export function addOrUpdateKeyframe(
  stack: readonly ClipEffectInstance[],
  instanceId: string,
  paramKey: string,
  keyframe: Keyframe
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }

  const current = stack[index]!
  const descriptor = getEditingToolDescriptor(current.toolId)
  if (!descriptor || !descriptor.animatableParams.includes(paramKey)) {
    return {
      ok: false,
      code: 'INVALID_KEYFRAME',
      message: `Parameter "${paramKey}" cannot be keyframed on "${current.toolId}".`
    }
  }

  const spec = getParamSpec(descriptor, paramKey)
  if (
    !spec ||
    !Number.isInteger(keyframe.timeUs) ||
    keyframe.timeUs < 0 ||
    !Number.isFinite(keyframe.value) ||
    keyframe.value < spec.min ||
    keyframe.value > spec.max
  ) {
    return {
      ok: false,
      code: 'INVALID_KEYFRAME',
      message: `Keyframe value or timestamp for "${paramKey}" is out of range.`
    }
  }

  const existingTrack = current.keyframes?.[paramKey] ?? []
  const withoutSameTime = existingTrack.filter((kf) => kf.timeUs !== keyframe.timeUs)
  if (withoutSameTime.length >= MAX_KEYFRAMES_PER_PARAM) {
    return {
      ok: false,
      code: 'INVALID_KEYFRAME',
      message: `Maximum of ${MAX_KEYFRAMES_PER_PARAM} keyframes per parameter reached.`
    }
  }

  const nextTrack = [...withoutSameTime, { ...keyframe }].sort((a, b) => a.timeUs - b.timeUs)
  const candidate: ClipEffectInstance = {
    ...structuredClone(current),
    keyframes: {
      ...(current.keyframes ? structuredClone(current.keyframes) : {}),
      [paramKey]: nextTrack
    }
  }

  const parsed = ClipEffectInstanceSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_KEYFRAME',
      message: parsed.error.issues[0]?.message ?? 'Invalid keyframe.'
    }
  }

  const next = cloneStack(stack)
  next[index] = parsed.data
  return { ok: true, stack: next, instance: parsed.data }
}

export function removeKeyframe(
  stack: readonly ClipEffectInstance[],
  instanceId: string,
  paramKey: string,
  timeUs: number
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }

  const current = stack[index]!
  const existingTrack = current.keyframes?.[paramKey]
  if (!existingTrack || !existingTrack.some((kf) => kf.timeUs === timeUs)) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `No keyframe found at ${timeUs}µs for "${paramKey}".`
    }
  }

  const remaining = existingTrack.filter((kf) => kf.timeUs !== timeUs)
  const nextKeyframes = { ...(current.keyframes ? structuredClone(current.keyframes) : {}) }
  if (remaining.length > 0) {
    nextKeyframes[paramKey] = remaining
  } else {
    delete nextKeyframes[paramKey]
  }

  const next = cloneStack(stack)
  const updated: ClipEffectInstance = {
    id: current.id,
    toolId: current.toolId,
    enabled: current.enabled,
    params: { ...current.params },
    ...(Object.keys(nextKeyframes).length > 0 ? { keyframes: nextKeyframes } : {})
  }
  next[index] = updated
  return { ok: true, stack: next, instance: updated }
}

export function applyPreset(
  stack: readonly ClipEffectInstance[],
  instanceId: string,
  preset: ToolPreset
): EffectStackOpResult {
  const index = stack.findIndex((item) => item.id === instanceId)
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Effect "${instanceId}" was not found.`
    }
  }
  const current = stack[index]!
  if (current.toolId !== preset.toolId) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `Preset "${preset.name}" targets "${preset.toolId}", not "${current.toolId}".`
    }
  }
  return updateEffectParams(stack, instanceId, preset.params)
}

/**
 * Returns a clean map containing only non-empty effect stacks belonging to `validClipIds`.
 */
export function pruneClipEffectsMap(
  effectsMap: Readonly<ClipEffectsMap>,
  validClipIds: ReadonlySet<string>
): ClipEffectsMap {
  const pruned: ClipEffectsMap = {}
  for (const [clipId, stack] of Object.entries(effectsMap)) {
    if (!validClipIds.has(clipId)) continue
    if (stack.length > 0) {
      pruned[clipId] = cloneStack(stack)
    }
  }
  return pruned
}

function getSortedKeyframes(keyframes: readonly Keyframe[] | undefined): Keyframe[] {
  if (!keyframes || keyframes.length === 0) return []
  return [...keyframes].sort((a, b) => a.timeUs - b.timeUs)
}

function hasAnimatedKeyframes(keyframes: readonly Keyframe[] | undefined): boolean {
  const sorted = getSortedKeyframes(keyframes)
  if (sorted.length < 2) return false
  const firstVal = sorted[0]!.value
  return sorted.some((kf) => Math.abs(kf.value - firstVal) > 1e-6)
}

/**
 * Splits a clip's effect stack cleanly at `splitLocalTimeUs` so both resulting clips inherit
 * valid, continuous effect parameters and clip-local keyframes without ID collisions.
 *
 * For `audio.fade`:
 * - Left clip keeps `fadeInUs` (clamped to left duration) and clears `fadeOutUs` (no fade at cut).
 * - Right clip clears `fadeInUs` (no fade at cut) and keeps `fadeOutUs` (clamped to right duration).
 *
 * For animated parameters:
 * - Both halves slice & rebase keyframes relative to each new clip's local start (0µs).
 * - When the split falls strictly inside an active keyframe span, the interpolated boundary value
 *   is inserted at `leftClipDurationUs` / `0µs` so both clips animate continuously.
 */
export function splitEffectStackForClip(
  stack: readonly ClipEffectInstance[],
  options: {
    splitLocalTimeUs: number
    leftClipDurationUs: number
    rightClipDurationUs: number
    generateEffectId: () => string
  }
): { leftStack: ClipEffectInstance[]; rightStack: ClipEffectInstance[] } {
  const splitUs = Math.max(0, Math.round(options.splitLocalTimeUs))
  const leftDurUs = Math.max(1, Math.round(options.leftClipDurationUs))
  const rightDurUs = Math.max(1, Math.round(options.rightClipDurationUs))

  const leftStack: ClipEffectInstance[] = []
  const rightStack: ClipEffectInstance[] = []

  for (const instance of stack) {
    const leftParams: Record<string, number> = { ...instance.params }
    const rightParams: Record<string, number> = { ...instance.params }

    if (instance.toolId === 'audio.fade') {
      const fadeInUs = Math.max(0, Math.round(instance.params['fadeInUs'] ?? 0))
      const fadeOutUs = Math.max(0, Math.round(instance.params['fadeOutUs'] ?? 0))
      leftParams['fadeInUs'] = Math.min(fadeInUs, leftDurUs)
      leftParams['fadeOutUs'] = 0
      rightParams['fadeInUs'] = 0
      rightParams['fadeOutUs'] = Math.min(fadeOutUs, rightDurUs)
    }

    const leftKeyframes: Record<string, Keyframe[]> = {}
    const rightKeyframes: Record<string, Keyframe[]> = {}

    if (instance.keyframes) {
      for (const [paramKey, rawTrack] of Object.entries(instance.keyframes)) {
        const sorted = getSortedKeyframes(rawTrack)
        if (sorted.length === 0) continue

        const baseVal = instance.params[paramKey] ?? sorted[0]!.value
        const boundaryVal = evaluateKeyframeTrack(sorted, splitUs, baseVal)
        const exactAtSplit = sorted.find((kf) => kf.timeUs === splitUs)
        const before = sorted.filter((kf) => kf.timeUs < splitUs)
        const after = sorted.filter((kf) => kf.timeUs > splitUs)

        // Left half: keyframes <= splitUs (plus interpolated boundary when splitting mid-span)
        const nextLeft: Keyframe[] = before.map((kf) => ({ ...kf }))
        if (exactAtSplit) {
          nextLeft.push({ ...exactAtSplit })
        } else if (before.length > 0 && after.length > 0) {
          nextLeft.push({
            timeUs: splitUs,
            value: boundaryVal,
            interpolation: 'linear'
          })
        }

        // Right half: keyframes >= splitUs rebased by -splitUs (plus boundary when splitting mid-span)
        const nextRight: Keyframe[] = []
        if (exactAtSplit) {
          nextRight.push({
            timeUs: 0,
            value: exactAtSplit.value,
            interpolation: exactAtSplit.interpolation
          })
        } else if (before.length > 0 && after.length > 0) {
          const prevKf = before[before.length - 1]!
          nextRight.push({
            timeUs: 0,
            value: boundaryVal,
            interpolation: prevKf.interpolation === 'hold' ? 'hold' : 'linear'
          })
        }
        for (const kf of after) {
          nextRight.push({
            timeUs: kf.timeUs - splitUs,
            value: kf.value,
            interpolation: kf.interpolation
          })
        }

        if (nextLeft.length > 0) {
          leftKeyframes[paramKey] = nextLeft
        } else {
          leftParams[paramKey] = boundaryVal
        }

        if (nextRight.length > 0) {
          rightKeyframes[paramKey] = nextRight
        } else {
          rightParams[paramKey] = boundaryVal
        }
      }
    }

    const leftInstance: ClipEffectInstance = {
      id: instance.id,
      toolId: instance.toolId,
      enabled: instance.enabled,
      params: leftParams,
      ...(Object.keys(leftKeyframes).length > 0 ? { keyframes: leftKeyframes } : {})
    }
    const rightInstance: ClipEffectInstance = {
      id: options.generateEffectId(),
      toolId: instance.toolId,
      enabled: instance.enabled,
      params: rightParams,
      ...(Object.keys(rightKeyframes).length > 0 ? { keyframes: rightKeyframes } : {})
    }

    leftStack.push(leftInstance)
    rightStack.push(rightInstance)
  }

  return { leftStack, rightStack }
}

/**
 * Computes which FFmpeg filters are required by the currently enabled effects across a map.
 * Dynamic filter check: animated `transform.opacity` requires `geq`; static opacity uses `colorchannelmixer`.
 */
export function getRequiredFfmpegFilters(
  effectsMap: Readonly<ClipEffectsMap> | undefined
): string[] {
  if (!effectsMap) return []
  const needed = new Set<string>()
  for (const stack of Object.values(effectsMap)) {
    for (const instance of stack) {
      if (!instance.enabled) continue
      const descriptor = getEditingToolDescriptor(instance.toolId)
      if (!descriptor) continue
      if (instance.toolId === 'transform.opacity') {
        if (hasAnimatedKeyframes(instance.keyframes?.['opacity'])) {
          needed.add('geq')
        } else if ((instance.params['opacity'] ?? 1) < 0.9999) {
          needed.add('colorchannelmixer')
        }
        continue
      }
      if (instance.toolId === 'transform.crop_fit') {
        const mode = Math.round(instance.params['mode'] ?? 0)
        const zoom = instance.params['zoom'] ?? 1
        if (hasAnimatedKeyframes(instance.keyframes?.['zoom'])) {
          needed.add('zoompan')
          needed.add('crop')
        } else if (
          mode !== 0 ||
          zoom > 1.001 ||
          hasAnimatedKeyframes(instance.keyframes?.['panX']) ||
          hasAnimatedKeyframes(instance.keyframes?.['panY'])
        ) {
          needed.add('crop')
        }
        continue
      }
      if (instance.toolId === 'color.grade') {
        if (Math.abs(instance.params['temperature'] ?? 0) > 1e-3 || Math.abs(instance.params['tint'] ?? 0) > 1e-3) {
          needed.add('colorbalance')
        }
        if ((instance.params['vignette'] ?? 0) > 1e-3) needed.add('vignette')
        if ((instance.params['sharpen'] ?? 0) > 1e-3) needed.add('unsharp')
        continue
      }
      if (instance.toolId === 'transition.fade') {
        const kind = Math.round(instance.params['kind'] ?? 0)
        const durUs = Math.round(instance.params['durationUs'] ?? 0)
        if (durUs <= 0) continue
        if (kind === 0) {
          needed.add('xfade')
          if ((instance.params['audioCrossfade'] ?? 1) >= 1) needed.add('acrossfade')
        } else {
          needed.add('fade')
        }
        continue
      }
      if (instance.toolId === 'speed.ramp') {
        continue
      }
      for (const filterName of descriptor.requiredFfmpegFilters) {
        needed.add(filterName)
      }
    }
  }
  return Array.from(needed).sort()
}

export function findMissingFfmpegFilters(
  effectsMap: Readonly<ClipEffectsMap> | undefined,
  capabilities: EditingFilterCapabilities
): string[] {
  const required = getRequiredFfmpegFilters(effectsMap)
  return required.filter((name) => !capabilities[name as keyof EditingFilterCapabilities])
}

// --- Pure Preview Compilers (Zero FFmpeg invocations!) ---

/**
 * Compiles enabled `color.basic` effects into a CSS `filter` string for live preview.
 * Note: approximate parity only — CSS has no native `gamma` filter equivalent.
 */
export function compilePreviewCssFilter(
  effects: readonly ClipEffectInstance[] | undefined,
  localTimeUs: number
): string {
  if (!effects || effects.length === 0) return ''
  const parts: string[] = []

  for (const effect of effects) {
    if (!effect.enabled) continue
    if (effect.toolId === 'color.basic') {
      const brightness = resolveEffectParam(effect, 'brightness', localTimeUs, 0)
      const contrast = resolveEffectParam(effect, 'contrast', localTimeUs, 1)
      const saturation = resolveEffectParam(effect, 'saturation', localTimeUs, 1)

      // FFmpeg eq brightness is additive in [-1, 1]; CSS brightness() is multiplicative around 1.
      const cssBrightness = Math.max(0, Math.min(2, 1 + brightness))
      if (Math.abs(cssBrightness - 1) > 1e-3) {
        parts.push(`brightness(${cssBrightness.toFixed(3)})`)
      }
      if (Math.abs(contrast - 1) > 1e-3) {
        parts.push(`contrast(${Math.max(0, Math.min(2, contrast)).toFixed(3)})`)
      }
      if (Math.abs(saturation - 1) > 1e-3) {
        parts.push(`saturate(${Math.max(0, Math.min(3, saturation)).toFixed(3)})`)
      }
    } else if (effect.toolId === 'color.grade') {
      const temp = Math.max(-1, Math.min(1, effect.params['temperature'] ?? 0))
      const tint = Math.max(-1, Math.min(1, effect.params['tint'] ?? 0))
      // Approximate warmth/coolness and tint cleanly for live CSS preview.
      if (temp > 0.02) {
        parts.push(`sepia(${(temp * 0.35).toFixed(3)})`)
      } else if (temp < -0.02) {
        parts.push(`hue-rotate(${(temp * 25).toFixed(1)}deg)`)
      }
      if (Math.abs(tint) > 0.02) {
        parts.push(`hue-rotate(${(tint * 18).toFixed(1)}deg)`)
      }
    }
  }

  return parts.join(' ')
}

export interface PreviewTransformResult {
  objectFit: 'contain' | 'cover'
  transform: string
}

/**
 * Compiles enabled `transform.crop_fit` effects into matching CSS preview fit/zoom/pan styling.
 */
export function compilePreviewTransformStyle(
  effects: readonly ClipEffectInstance[] | undefined,
  localTimeUs: number
): PreviewTransformResult {
  if (!effects || effects.length === 0) {
    return { objectFit: 'contain', transform: '' }
  }
  let objectFit: 'contain' | 'cover' = 'contain'
  let zoom = 1
  let panX = 0
  let panY = 0
  for (const effect of effects) {
    if (!effect.enabled || effect.toolId !== 'transform.crop_fit') continue
    const mode = Math.round(effect.params['mode'] ?? 0)
    if (mode === 1 || mode === 2) objectFit = 'cover'
    zoom = Math.max(1, Math.min(4, resolveEffectParam(effect, 'zoom', localTimeUs, 1)))
    panX = Math.max(-1, Math.min(1, resolveEffectParam(effect, 'panX', localTimeUs, 0)))
    panY = Math.max(-1, Math.min(1, resolveEffectParam(effect, 'panY', localTimeUs, 0)))
  }
  const hasTransform = zoom > 1.001 || Math.abs(panX) > 1e-3 || Math.abs(panY) > 1e-3
  if (!hasTransform) return { objectFit, transform: '' }
  const maxShiftPct = ((zoom - 1) / (2 * zoom)) * 100
  const tx = -panX * maxShiftPct
  const ty = -panY * maxShiftPct
  return {
    objectFit,
    transform: `scale(${zoom.toFixed(3)}) translate(${tx.toFixed(2)}%, ${ty.toFixed(2)}%)`
  }
}

export interface ClipCrossfadeConfig {
  kind: number
  durationUs: number
  audioCrossfade: boolean
}

/**
 * Returns transition config if the clip carries an enabled `transition.fade`
 * (`kind`: 0 = crossfade, 1 = fade_to_black, 2 = dip_to_black).
 */
export function getClipCrossfadeTransition(
  effects: readonly ClipEffectInstance[] | undefined,
  options?: { crossfadeOnly?: boolean }
): ClipCrossfadeConfig | null {
  if (!effects || effects.length === 0) return null
  for (const effect of effects) {
    if (!effect.enabled || effect.toolId !== 'transition.fade') continue
    const kind = Math.round(effect.params['kind'] ?? 0)
    const durationUs = Math.max(0, Math.round(effect.params['durationUs'] ?? 0))
    if (durationUs <= 0) continue
    if (options?.crossfadeOnly && kind !== 0) continue
    if (kind === 0 || kind === 1 || kind === 2) {
      return {
        kind,
        durationUs,
        audioCrossfade: (effect.params['audioCrossfade'] ?? 1) >= 1
      }
    }
  }
  return null
}

/**
 * Evaluates effective playback speed multiplier from an enabled `speed.ramp` effect.
 */
export function getEffectiveSpeedRampMultiplier(
  effects: readonly ClipEffectInstance[] | undefined,
  localTimeUs: number
): number {
  if (!effects || effects.length === 0) return 1
  for (const effect of effects) {
    if (!effect.enabled || effect.toolId !== 'speed.ramp') continue
    return Math.max(0.25, Math.min(4, resolveEffectParam(effect, 'speedMultiplier', localTimeUs, 1)))
  }
  return 1
}

/**
 * Builds the FFmpeg scale/crop/pad fragment for a visual clip honoring `transform.crop_fit`.
 * Always emits exact even target dimensions `(w, h)` with `setsar=1`.
 */
export function compileFfmpegTransformChain(
  effects: readonly ClipEffectInstance[] | undefined,
  options: {
    outputWidth: number
    outputHeight: number
    fpsNumerator?: number
    fpsDenominator?: number
    segmentOffsetUs?: number
    availableFilters?: Partial<EditingFilterCapabilities>
  }
): string {
  const w = Math.max(16, Math.round(options.outputWidth))
  const h = Math.max(16, Math.round(options.outputHeight))
  const fpsNum = Math.max(1, Math.round(options.fpsNumerator ?? 30))
  const fpsDen = Math.max(1, Math.round(options.fpsDenominator ?? 1))
  const fpsFloat = fpsNum / fpsDen
  const fpsExpr = `${fpsNum}/${fpsDen}`
  const segOffsetUs = Math.max(0, options.segmentOffsetUs ?? 0)
  const cropAllowed = !options.availableFilters || options.availableFilters.crop !== false
  const zoompanAllowed = !options.availableFilters || options.availableFilters.zoompan !== false

  const active = effects?.find((e) => e.enabled && e.toolId === 'transform.crop_fit')
  if (!active || (!cropAllowed && !zoompanAllowed)) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
  }

  const mode = Math.round(active.params['mode'] ?? 0)
  const zoomExpr = compileKeyframeFfmpegExpr(
    active.keyframes?.['zoom'],
    active.params['zoom'] ?? 1,
    { min: 1, max: 4, timeVar: 't', segmentOffsetUs: segOffsetUs }
  )
  const panXExpr = compileKeyframeFfmpegExpr(
    active.keyframes?.['panX'],
    active.params['panX'] ?? 0,
    { min: -1, max: 1, timeVar: 't', segmentOffsetUs: segOffsetUs }
  )
  const panYExpr = compileKeyframeFfmpegExpr(
    active.keyframes?.['panY'],
    active.params['panY'] ?? 0,
    { min: -1, max: 1, timeVar: 't', segmentOffsetUs: segOffsetUs }
  )

  const zoomVal = zoomExpr.animated ? 1.5 : Number(zoomExpr.expr)
  const anyAnimated = zoomExpr.animated || panXExpr.animated || panYExpr.animated

  if (mode === 0 && !anyAnimated && zoomVal <= 1.001) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
  }

  // Animated zoom (Ken Burns / punch-in): use FFmpeg `zoompan` with `d=1` (1 output frame per input frame)
  // so output frame dimensions remain exact (w x h) while zoom AND pan vary smoothly over time.
  if (anyAnimated && zoompanAllowed && cropAllowed) {
    const fpsStr = formatBoundedFloat(fpsFloat, 1, 240, 4)
    const timeSub = `(on/${fpsStr})`
    const zExpr = zoomExpr.animated ? zoomExpr.expr.replace(/\bt\b/g, timeSub) : zoomExpr.expr
    const pxExpr = panXExpr.animated ? panXExpr.expr.replace(/\bt\b/g, timeSub) : panXExpr.expr
    const pyExpr = panYExpr.animated ? panYExpr.expr.replace(/\bt\b/g, timeSub) : panYExpr.expr
    return (
      `fps=${fpsExpr},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},` +
      `zoompan=z='${zExpr}':x='max(0,min(iw-iw/zoom,(iw-iw/zoom)*(0.5+0.5*(${pxExpr}))))':` +
      `y='max(0,min(ih-ih/zoom,(ih-ih/zoom)*(0.5+0.5*(${pyExpr}))))':d=1:s=${w}x${h}:fps=${fpsExpr},setsar=1`
    )
  }

  if (!cropAllowed) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
  }

  // Fill/cover: scale UP so the canvas is completely covered with zero black bars (e.g. 16:9 -> 9:16),
  // then crop to exact (w, h) using panX/panY offsets.
  if (!anyAnimated) {
    const z = Math.max(1, Math.min(4, Number(zoomExpr.expr)))
    const px = Math.max(-1, Math.min(1, Number(panXExpr.expr)))
    const py = Math.max(-1, Math.min(1, Number(panYExpr.expr)))
    const scaledW = Math.max(w, Math.round((w * z) / 2) * 2)
    const scaledH = Math.max(h, Math.round((h * z) / 2) * 2)
    const xRatio = ((px + 1) / 2).toFixed(4)
    const yRatio = ((py + 1) / 2).toFixed(4)
    return (
      `scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,` +
      `crop=${w}:${h}:(iw-ow)*${xRatio}:(ih-oh)*${yRatio},setsar=1`
    )
  }

  if (zoomExpr.animated) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
  }

  // Animated pan at static zoom headroom using dynamic `crop` x/y coordinates.
  const safeZoom = Math.max(1.25, Math.min(4, Number(zoomExpr.expr) || 1.5))
  const hw = Math.round((w * safeZoom) / 2) * 2
  const hh = Math.round((h * safeZoom) / 2) * 2
  const pxSafe = panXExpr.animated ? `(${panXExpr.expr})` : panXExpr.expr
  const pySafe = panYExpr.animated ? `(${panYExpr.expr})` : panYExpr.expr
  return (
    `scale=${hw}:${hh}:force_original_aspect_ratio=increase,` +
    `crop=${w}:${h}:x='max(0,min(iw-ow,(iw-ow)*(0.5+0.5*${pxSafe})))':y='max(0,min(ih-oh,(ih-oh)*(0.5+0.5*${pySafe})))',setsar=1`
  )
}

/**
 * Compiles enabled `transform.opacity` effects into a clamped `[0, 1]` opacity multiplier.
 */
export function compilePreviewOpacity(
  effects: readonly ClipEffectInstance[] | undefined,
  localTimeUs: number
): number {
  if (!effects || effects.length === 0) return 1
  let opacity = 1

  for (const effect of effects) {
    if (!effect.enabled || effect.toolId !== 'transform.opacity') continue
    const val = resolveEffectParam(effect, 'opacity', localTimeUs, 1)
    opacity *= Math.max(0, Math.min(1, val))
  }

  return Math.max(0, Math.min(1, opacity))
}

export interface PreviewAudioGainResult {
  rawGain: number
  clampedGain: number
  isBoosted: boolean
}

/**
 * Compiles enabled `audio.gain` and `audio.fade` effects into a preview volume multiplier.
 * HTML5 `<audio>` / `<video>` clamps volume to `[0, 1]`; `isBoosted` flags values > 1.
 */
export function compilePreviewAudioGain(
  effects: readonly ClipEffectInstance[] | undefined,
  localTimeUs: number,
  clipDurationUs: number
): PreviewAudioGainResult {
  if (!effects || effects.length === 0) {
    return { rawGain: 1, clampedGain: 1, isBoosted: false }
  }

  const safeLocalUs = Math.max(0, localTimeUs)
  const safeDurUs = Math.max(1, clipDurationUs)
  let rawGain = 1

  for (const effect of effects) {
    if (!effect.enabled) continue
    if (effect.toolId === 'audio.gain') {
      const gain = resolveEffectParam(effect, 'gainLinear', safeLocalUs, 1)
      rawGain *= Math.max(0, Math.min(4, gain))
    } else if (effect.toolId === 'audio.fade') {
      let fadeInUs = Math.max(0, Math.round(effect.params['fadeInUs'] ?? 0))
      let fadeOutUs = Math.max(0, Math.round(effect.params['fadeOutUs'] ?? 0))
      const totalFade = fadeInUs + fadeOutUs
      if (totalFade > safeDurUs) {
        const scale = safeDurUs / totalFade
        fadeInUs = Math.floor(fadeInUs * scale)
        fadeOutUs = Math.floor(fadeOutUs * scale)
      }
      let env = 1
      if (fadeInUs > 0 && safeLocalUs < fadeInUs) {
        env *= safeLocalUs / fadeInUs
      }
      if (fadeOutUs > 0 && safeLocalUs > safeDurUs - fadeOutUs) {
        env *= Math.max(0, safeDurUs - safeLocalUs) / fadeOutUs
      }
      rawGain *= Math.max(0, Math.min(1, env))
    }
  }

  const boundedRaw = Math.max(0, rawGain)
  return {
    rawGain: boundedRaw,
    clampedGain: Math.max(0, Math.min(1, boundedRaw)),
    isBoosted: boundedRaw > 1.0001
  }
}

// --- Pure Safe FFmpeg Filter Compilers (Strict Numeric Formatting Only) ---

/**
 * Compiles a sorted keyframe track into a flat (O(1) recursion depth), strictly numeric
 * FFmpeg expression in segment-relative time (`t` for `eq`/`volume`, `T` for `geq`).
 *
 * Returns `{ expr, animated }`:
 * - When `animated === false`, `expr` is a plain fixed-decimal float literal (fast static path).
 * - When `animated === true`, `expr` is a sum of mutually exclusive interval terms wrapped in
 *   `max(minV,min(maxV,...))`, matching `applyInterpolationCurve` across all 5 curves.
 */
export function compileKeyframeFfmpegExpr(
  keyframes: readonly Keyframe[] | undefined,
  fallbackValue: number,
  options: {
    min: number
    max: number
    timeVar: 't' | 'T'
    segmentOffsetUs?: number
    decimals?: number
  }
): { expr: string; animated: boolean } {
  const decimals = options.decimals ?? 4
  const sorted = getSortedKeyframes(keyframes)
  if (sorted.length === 0) {
    return {
      expr: formatBoundedFloat(fallbackValue, options.min, options.max, decimals),
      animated: false
    }
  }

  // Collapse duplicate timestamps deterministically (keep last value at a given timestamp).
  const deduped: Keyframe[] = []
  for (const kf of sorted) {
    if (deduped.length > 0 && deduped[deduped.length - 1]!.timeUs === kf.timeUs) {
      deduped[deduped.length - 1] = kf
    } else {
      deduped.push(kf)
    }
  }

  if (deduped.length === 1 || !hasAnimatedKeyframes(deduped)) {
    return {
      expr: formatBoundedFloat(deduped[0]!.value, options.min, options.max, decimals),
      animated: false
    }
  }

  const segOffsetSec = Math.max(0, (options.segmentOffsetUs ?? 0) / 1_000_000)
  const localT =
    segOffsetSec > 1e-6
      ? `(${options.timeVar}+${formatBoundedFloat(segOffsetSec, 0, 86400, 4)})`
      : options.timeVar

  const terms: string[] = []
  const first = deduped[0]!
  const firstTimeStr = formatBoundedFloat(first.timeUs / 1_000_000, 0, 86400, 4)
  const firstValStr = formatBoundedFloat(first.value, options.min, options.max, decimals)
  if (first.timeUs > 0) {
    terms.push(`lt(${localT},${firstTimeStr})*${firstValStr}`)
  }

  for (let i = 0; i < deduped.length - 1; i += 1) {
    const a = deduped[i]!
    const b = deduped[i + 1]!
    const aSec = a.timeUs / 1_000_000
    const bSec = b.timeUs / 1_000_000
    const spanSec = bSec - aSec
    if (spanSec <= 0) continue

    const aTimeStr = formatBoundedFloat(aSec, 0, 86400, 4)
    const bTimeStr = formatBoundedFloat(bSec, 0, 86400, 4)
    const aVal = Math.max(options.min, Math.min(options.max, a.value))
    const bVal = Math.max(options.min, Math.min(options.max, b.value))
    const aValStr = formatBoundedFloat(aVal, options.min, options.max, decimals)
    const dv = bVal - aVal
    const dvStr = dv.toFixed(decimals)
    const spanStr = formatBoundedFloat(spanSec, 0.0001, 86400, 4)
    const u = `max(0,min(1,(${localT}-${aTimeStr})/${spanStr}))`

    let segValueExpr: string
    if (a.interpolation === 'hold' || Math.abs(dv) < 1e-6) {
      segValueExpr = aValStr
    } else if (a.interpolation === 'linear') {
      segValueExpr = `(${aValStr}+(${dvStr})*${u})`
    } else if (a.interpolation === 'ease_in') {
      segValueExpr = `(${aValStr}+(${dvStr})*pow(${u},2))`
    } else if (a.interpolation === 'ease_out') {
      segValueExpr = `(${aValStr}+(${dvStr})*(1-pow(1-${u},2)))`
    } else {
      // ease_in_out
      segValueExpr = `if(lt(${u},0.5),${aValStr}+(${dvStr})*2*pow(${u},2),${aValStr}+(${dvStr})*(1-pow(-2*${u}+2,2)/2))`
    }

    terms.push(`gte(${localT},${aTimeStr})*lt(${localT},${bTimeStr})*${segValueExpr}`)
  }

  const last = deduped[deduped.length - 1]!
  const lastTimeStr = formatBoundedFloat(last.timeUs / 1_000_000, 0, 86400, 4)
  const lastValStr = formatBoundedFloat(last.value, options.min, options.max, decimals)
  terms.push(`gte(${localT},${lastTimeStr})*${lastValStr}`)

  const minStr = formatBoundedFloat(options.min, options.min, options.max, decimals)
  const maxStr = formatBoundedFloat(options.max, options.min, options.max, decimals)
  return {
    expr: `max(${minStr},min(${maxStr},${terms.join('+')}))`,
    animated: true
  }
}

/**
 * Compiles enabled video effects (`color.basic`, `transform.opacity`) into safe FFmpeg filter fragments.
 * Returns `[]` when no active non-identity video filters apply (strict no-op).
 *
 * Keyframe support:
 * - `color.basic` (`brightness`, `contrast`, `saturation`, `gamma`): time-varying `eq=...:eval=frame`.
 * - `transform.opacity`: fast static `colorchannelmixer` when constant; time-varying `geq` when animated.
 */
export function compileFfmpegVideoFilters(
  effects: readonly ClipEffectInstance[] | undefined,
  options?: {
    sampleTimeUs?: number
    segmentDurationUs?: number
    availableFilters?: Partial<EditingFilterCapabilities>
  }
): string[] {
  if (!effects || effects.length === 0) return []
  const segOffsetUs = Math.max(0, options?.sampleTimeUs ?? 0)
  const segDurUs = Math.max(1, options?.segmentDurationUs ?? 0)
  const available = options?.availableFilters
  const fragments: string[] = []

  for (const effect of effects) {
    if (!effect.enabled) continue

    if (effect.toolId === 'color.basic') {
      if (available && available.eq === false) continue
      const b = compileKeyframeFfmpegExpr(
        effect.keyframes?.['brightness'],
        effect.params['brightness'] ?? 0,
        { min: -1, max: 1, timeVar: 't', segmentOffsetUs: segOffsetUs }
      )
      const c = compileKeyframeFfmpegExpr(
        effect.keyframes?.['contrast'],
        effect.params['contrast'] ?? 1,
        { min: 0, max: 2, timeVar: 't', segmentOffsetUs: segOffsetUs }
      )
      const s = compileKeyframeFfmpegExpr(
        effect.keyframes?.['saturation'],
        effect.params['saturation'] ?? 1,
        { min: 0, max: 3, timeVar: 't', segmentOffsetUs: segOffsetUs }
      )
      const g = compileKeyframeFfmpegExpr(
        effect.keyframes?.['gamma'],
        effect.params['gamma'] ?? 1,
        { min: 0.1, max: 10, timeVar: 't', segmentOffsetUs: segOffsetUs }
      )

      const anyAnimated = b.animated || c.animated || s.animated || g.animated
      if (!anyAnimated) {
        const bNum = Number(b.expr)
        const cNum = Number(c.expr)
        const sNum = Number(s.expr)
        const gNum = Number(g.expr)
        const isIdentity =
          Math.abs(bNum) < 1e-4 &&
          Math.abs(cNum - 1) < 1e-4 &&
          Math.abs(sNum - 1) < 1e-4 &&
          Math.abs(gNum - 1) < 1e-4
        if (isIdentity) continue
        fragments.push(`eq=brightness=${b.expr}:contrast=${c.expr}:saturation=${s.expr}:gamma=${g.expr}`)
      } else {
        const bArg = b.animated ? `'${b.expr}'` : b.expr
        const cArg = c.animated ? `'${c.expr}'` : c.expr
        const sArg = s.animated ? `'${s.expr}'` : s.expr
        const gArg = g.animated ? `'${g.expr}'` : g.expr
        fragments.push(`eq=brightness=${bArg}:contrast=${cArg}:saturation=${sArg}:gamma=${gArg}:eval=frame`)
      }
    } else if (effect.toolId === 'transform.opacity') {
      const op = compileKeyframeFfmpegExpr(
        effect.keyframes?.['opacity'],
        effect.params['opacity'] ?? 1,
        { min: 0, max: 1, timeVar: 'T', segmentOffsetUs: segOffsetUs }
      )
      if (!op.animated) {
        if (available && available.colorchannelmixer === false) continue
        const opacityVal = Number(op.expr)
        if (opacityVal >= 0.9999) continue
        // Blend toward black in planar RGB space, then encode back to yuv420p downstream.
        fragments.push(`format=gbrp,colorchannelmixer=rr=${op.expr}:gg=${op.expr}:bb=${op.expr}`)
      } else {
        if (available && available.geq === false) continue
        // Animated opacity in planar RGB using FFmpeg `geq` with uppercase `T`.
        fragments.push(
          `format=gbrp,geq=r='r(X,Y)*${op.expr}':g='g(X,Y)*${op.expr}':b='b(X,Y)*${op.expr}'`
        )
      }
    } else if (effect.toolId === 'color.grade') {
      const temp = Math.max(-1, Math.min(1, effect.params['temperature'] ?? 0))
      const tint = Math.max(-1, Math.min(1, effect.params['tint'] ?? 0))
      const vignette = Math.max(0, Math.min(1, effect.params['vignette'] ?? 0))
      const sharpen = Math.max(0, Math.min(1, effect.params['sharpen'] ?? 0))

      if ((Math.abs(temp) > 1e-3 || Math.abs(tint) > 1e-3) && (!available || available.colorbalance !== false)) {
        const rm = formatBoundedFloat(temp * 0.25, -0.5, 0.5)
        const bm = formatBoundedFloat(-temp * 0.25, -0.5, 0.5)
        const gm = formatBoundedFloat(-tint * 0.2, -0.5, 0.5)
        fragments.push(`colorbalance=rm=${rm}:gm=${gm}:bm=${bm}`)
      }
      if (vignette > 1e-3 && (!available || available.vignette !== false)) {
        // Angle in [PI/10, PI/2.2] scaled by vignette strength
        const angle = formatBoundedFloat(0.2 + vignette * 0.9, 0.2, 1.35)
        fragments.push(`vignette=angle=${angle}`)
      }
      if (sharpen > 1e-3 && (!available || available.unsharp !== false)) {
        const amount = formatBoundedFloat(sharpen * 1.5, 0.05, 1.5)
        fragments.push(`unsharp=5:5:${amount}:5:5:0.0`)
      }
    } else if (effect.toolId === 'transition.fade') {
      if (available && available.fade === false) continue
      const kind = Math.round(effect.params['kind'] ?? 0)
      const durUs = Math.max(0, Math.round(effect.params['durationUs'] ?? 0))
      if (durUs <= 0 || segDurUs <= 0) continue
      const safeFadeUs = Math.min(durUs, Math.floor(segDurUs / 2))
      if (safeFadeUs < 10_000) continue
      const dSec = formatBoundedFloat(safeFadeUs / 1_000_000, 0.01, 5, 4)

      if (kind === 1) {
        // fade_to_black at clip end
        const outStartSec = formatBoundedFloat(Math.max(0, segDurUs - safeFadeUs) / 1_000_000, 0, 86400, 4)
        fragments.push(`fade=t=out:st=${outStartSec}:d=${dSec}`)
      } else if (kind === 2) {
        // dip_to_black (fade in from black AND fade out to black)
        const outStartSec = formatBoundedFloat(Math.max(0, segDurUs - safeFadeUs) / 1_000_000, 0, 86400, 4)
        fragments.push(`fade=t=in:st=0:d=${dSec}`)
        fragments.push(`fade=t=out:st=${outStartSec}:d=${dSec}`)
      }
    }
  }

  return fragments
}

/**
 * Compiles enabled audio effects (`audio.gain`, `audio.fade`) into safe FFmpeg filter fragments.
 * Returns `[]` when no active non-identity audio filters apply (strict no-op).
 *
 * Keyframe support:
 * - `audio.gain` (`gainLinear`): time-varying `volume='...':eval=frame` when animated.
 * - `audio.fade`: exact `afade` (or bounded numeric `volume=...:eval=frame` ramp on mid-fade splits).
 */
export function compileFfmpegAudioFilters(
  effects: readonly ClipEffectInstance[] | undefined,
  clipDurationUs: number,
  options?: {
    segmentOffsetUs?: number
    segmentDurationUs?: number
    availableFilters?: Partial<EditingFilterCapabilities>
  }
): string[] {
  if (!effects || effects.length === 0) return []
  const safeClipDurUs = Math.max(1, clipDurationUs)
  const segOffsetUs = Math.max(0, options?.segmentOffsetUs ?? 0)
  const segDurUs = Math.max(1, options?.segmentDurationUs ?? safeClipDurUs)
  const available = options?.availableFilters
  const fragments: string[] = []

  for (const effect of effects) {
    if (!effect.enabled) continue

    if (effect.toolId === 'audio.gain') {
      if (available && available.volume === false) continue
      const gain = compileKeyframeFfmpegExpr(
        effect.keyframes?.['gainLinear'],
        effect.params['gainLinear'] ?? 1,
        { min: 0, max: 4, timeVar: 't', segmentOffsetUs: segOffsetUs }
      )
      if (!gain.animated) {
        if (Math.abs(Number(gain.expr) - 1) < 1e-4) continue
        fragments.push(`volume=${gain.expr}`)
      } else {
        fragments.push(`volume='${gain.expr}':eval=frame`)
      }
    } else if (effect.toolId === 'audio.fade') {
      if (available && available.afade === false) continue
      let fadeInUs = Math.max(0, Math.round(effect.params['fadeInUs'] ?? 0))
      let fadeOutUs = Math.max(0, Math.round(effect.params['fadeOutUs'] ?? 0))
      if (fadeInUs <= 0 && fadeOutUs <= 0) continue

      const totalFade = fadeInUs + fadeOutUs
      if (totalFade > safeClipDurUs) {
        const scale = safeClipDurUs / totalFade
        fadeInUs = Math.floor(fadeInUs * scale)
        fadeOutUs = Math.floor(fadeOutUs * scale)
      }

      if (fadeInUs > 0 && segOffsetUs < fadeInUs) {
        const remainingInUs = Math.min(segDurUs, fadeInUs - segOffsetUs)
        if (remainingInUs > 0) {
          const fiSec = formatBoundedFloat(fadeInUs / 1_000_000, 0.001, 60, 4)
          if (segOffsetUs === 0) {
            fragments.push(`afade=t=in:st=0:d=${fiSec}`)
          } else if (!available || available.volume !== false) {
            // FFmpeg `afade` rejects negative `st`. For split segments beginning mid-fade,
            // emit a strictly bounded numeric linear ramp via `volume=...:eval=frame`.
            const startRatio = Math.max(0, Math.min(1, segOffsetUs / fadeInUs))
            const slopePerSec = Math.max(0, Math.min(1000, 1 / (fadeInUs / 1_000_000)))
            const remSecStr = formatBoundedFloat(remainingInUs / 1_000_000, 0.001, 60, 4)
            const startStr = formatBoundedFloat(startRatio, 0, 1, 4)
            const slopeStr = formatBoundedFloat(slopePerSec, 0, 1000, 4)
            fragments.push(
              `volume='if(lt(t,${remSecStr}),min(1,${startStr}+${slopeStr}*t),1)':eval=frame`
            )
          }
        }
      }

      if (fadeOutUs > 0) {
        const fadeOutStartInClipUs = safeClipDurUs - fadeOutUs
        const segEndInClipUs = segOffsetUs + segDurUs
        if (segEndInClipUs > fadeOutStartInClipUs) {
          const foSec = formatBoundedFloat(fadeOutUs / 1_000_000, 0.001, 60, 4)
          const localStartUs = fadeOutStartInClipUs - segOffsetUs
          if (localStartUs >= 0) {
            const stSec = formatBoundedFloat(localStartUs / 1_000_000, 0, 86400, 4)
            fragments.push(`afade=t=out:st=${stSec}:d=${foSec}`)
          } else if (!available || available.volume !== false) {
            // Segment begins inside fade-out; emit strictly bounded descending linear ramp.
            const remainingOutUs = Math.max(0, safeClipDurUs - segOffsetUs)
            const startRatio = Math.max(0, Math.min(1, remainingOutUs / fadeOutUs))
            const slopePerSec = Math.max(0, Math.min(1000, 1 / (fadeOutUs / 1_000_000)))
            const remSecStr = formatBoundedFloat(Math.max(1000, remainingOutUs) / 1_000_000, 0.001, 60, 4)
            const startStr = formatBoundedFloat(startRatio, 0, 1, 4)
            const slopeStr = formatBoundedFloat(slopePerSec, 0, 1000, 4)
            fragments.push(
              `volume='if(lt(t,${remSecStr}),max(0,${startStr}-${slopeStr}*t),0)':eval=frame`
            )
          }
        }
      }
    }
  }

  return fragments
}
