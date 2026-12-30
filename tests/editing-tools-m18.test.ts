import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ClipEffectInstanceSchema,
  DEFERRED_EDITING_TOOLS,
  EDITING_TOOL_REGISTRY,
  MAX_EFFECTS_PER_CLIP,
  MAX_KEYFRAMES_PER_PARAM,
  REGISTERED_TOOL_IDS,
  ToolPresetSchema,
  evaluateKeyframeTrack,
  formatGainAsDb,
  getAiDiscoverableToolsSummary,
  listEditingToolsForMediaType,
  type ClipEffectInstance,
  type ToolPreset
} from '../src/shared/editingTools'
import {
  addEffect,
  addOrUpdateKeyframe,
  applyPreset,
  compileFfmpegAudioFilters,
  compileFfmpegVideoFilters,
  compileKeyframeFfmpegExpr,
  compilePreviewAudioGain,
  compilePreviewCssFilter,
  compilePreviewOpacity,
  findMissingFfmpegFilters,
  getRequiredFfmpegFilters,
  removeEffect,
  removeKeyframe,
  reorderEffects,
  resetEffectParams,
  splitEffectStackForClip,
  toggleEffectEnabled,
  updateEffectParams,
  validateEffectStack
} from '../src/shared/effectStack'
import { buildFfmpegArgs, compileRenderPlan, type ExportSettings } from '../src/shared/export'
import { ProjectSchema, buildNewProjectDocument, type MediaAsset, type Project } from '../src/shared/project'
import { EditingToolsStore } from '../src/main/services/editingToolsStore'
import { ExportService } from '../src/main/services/exportService'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ProjectService } from '../src/main/services/projectService'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { timelineActions } from '../src/renderer/src/lib/timelineActions'
import { useProjectStore } from '../src/renderer/src/store/projectStore'
import { useTimelineStore } from '../src/renderer/src/store/timelineStore'

function makeTestProject(): { project: Project; videoAsset: MediaAsset; audioAsset: MediaAsset } {
  let seq = 0
  const base = buildNewProjectDocument({
    name: 'M18 Test Project',
    settings: {
      width: 320,
      height: 180,
      fpsNumerator: 30,
      fpsDenominator: 1,
      audioSampleRate: 48000
    },
    generateId: () => `id_${++seq}`,
    nowIso: '2026-12-29T00:00:00.000Z'
  })

  const videoAsset: MediaAsset = {
    id: 'asset_vid_1',
    path: 'C:\\media\\sample.mp4',
    mediaType: 'video',
    durationUs: 2_000_000,
    width: 320,
    height: 180,
    fpsNumerator: 30,
    fpsDenominator: 1,
    videoCodec: 'h264',
    audioCodec: 'aac',
    audioChannels: 2,
    audioSampleRate: 48000
  }

  const audioAsset: MediaAsset = {
    id: 'asset_aud_1',
    path: 'C:\\media\\music.wav',
    mediaType: 'audio',
    durationUs: 2_000_000,
    audioCodec: 'pcm_s16le',
    audioChannels: 2,
    audioSampleRate: 48000
  }

  const project: Project = {
    ...base,
    assets: [videoAsset, audioAsset],
    tracks: [
      {
        ...base.tracks[0]!,
        clips: [
          {
            id: 'clip_v1',
            assetId: videoAsset.id,
            timelineStartUs: 0,
            sourceStartUs: 0,
            sourceEndUs: 2_000_000,
            playbackRate: 1
          }
        ]
      },
      {
        ...base.tracks[1]!,
        clips: [
          {
            id: 'clip_a1',
            assetId: audioAsset.id,
            timelineStartUs: 0,
            sourceStartUs: 0,
            sourceEndUs: 2_000_000,
            playbackRate: 1
          }
        ]
      }
    ]
  }

  return { project, videoAsset, audioAsset }
}

describe('M18 — Editing Tool Registry & Strict Validation', () => {
  it('registers all 8 real implemented editing tools including M19.5 crop, grade, transition, and speed ramp', () => {
    expect(Object.keys(EDITING_TOOL_REGISTRY).sort()).toEqual([...REGISTERED_TOOL_IDS].sort())
    expect(REGISTERED_TOOL_IDS).toEqual([
      'audio.gain',
      'audio.fade',
      'color.basic',
      'color.grade',
      'transform.opacity',
      'transform.crop_fit',
      'transition.fade',
      'speed.ramp'
    ])
    for (const tool of Object.values(EDITING_TOOL_REGISTRY)) {
      expect(tool.implemented).toBe(true)
      expect(tool.toolId in EDITING_TOOL_REGISTRY).toBe(true)
    }

    expect(DEFERRED_EDITING_TOOLS).toEqual([])
  })

  it('filters available tools accurately by media type', () => {
    const videoTools = listEditingToolsForMediaType('video').map((t) => t.toolId)
    const audioTools = listEditingToolsForMediaType('audio').map((t) => t.toolId)
    const imageTools = listEditingToolsForMediaType('image').map((t) => t.toolId)

    expect(videoTools).toEqual([
      'audio.gain',
      'audio.fade',
      'color.basic',
      'transform.opacity',
      'color.grade',
      'transform.crop_fit',
      'transition.fade',
      'speed.ramp'
    ])
    expect(audioTools).toEqual(['audio.gain', 'audio.fade'])
    expect(imageTools).toEqual([
      'color.basic',
      'transform.opacity',
      'color.grade',
      'transform.crop_fit',
      'transition.fade'
    ])
  })

  it('rejects unknown tools, unknown param keys, out-of-range numbers, NaN, Infinity, and injection strings', () => {
    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_1',
        toolId: 'fake.unregistered_tool',
        enabled: true,
        params: {}
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_2',
        toolId: 'audio.gain',
        enabled: true,
        params: { gainLinear: 1, extraKey: 99 }
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_3',
        toolId: 'audio.gain',
        enabled: true,
        params: { gainLinear: 999 }
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_4',
        toolId: 'color.basic',
        enabled: true,
        params: { brightness: Number.NaN, contrast: 1, saturation: 1, gamma: 1 }
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_5',
        toolId: 'transform.opacity',
        enabled: true,
        params: { opacity: Number.POSITIVE_INFINITY }
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad;rm -rf /',
        toolId: 'transform.opacity',
        enabled: true,
        params: { opacity: 0.5 }
      }).success
    ).toBe(false)

    expect(
      ClipEffectInstanceSchema.safeParse({
        id: 'fx_bad_6',
        toolId: 'color.basic',
        enabled: true,
        params: { brightness: '0;exec(whoami)' as unknown as number, contrast: 1, saturation: 1, gamma: 1 }
      }).success
    ).toBe(false)
  })

  it('exports compact AI-discoverable metadata without FFmpeg filter strings or shell syntax', () => {
    const summary = getAiDiscoverableToolsSummary()
    expect(summary).toHaveLength(8)
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('colorchannelmixer')
    expect(serialized).not.toContain('afade')
    expect(serialized).not.toContain('ffmpeg')
    expect(serialized).not.toContain('requiredFfmpegFilters')
    expect(serialized).not.toContain('-filter_complex')
  })

  it('formats linear gain accurately to dB labels', () => {
    expect(formatGainAsDb(0)).toBe('-∞ dB')
    expect(formatGainAsDb(1)).toBe('0.0 dB')
    expect(formatGainAsDb(2)).toBe('+6.0 dB')
    expect(formatGainAsDb(0.5)).toBe('-6.0 dB')
  })
})

describe('M18 — Deterministic Keyframe Interpolation', () => {
  it('evaluates all 5 interpolation curves and boundary cases in integer microseconds', () => {
    expect(evaluateKeyframeTrack([], 500_000, 0.75)).toBe(0.75)

    expect(
      evaluateKeyframeTrack(
        [{ timeUs: 1_000_000, value: 0.4, interpolation: 'linear' }],
        0,
        0.9
      )
    ).toBe(0.4)

    const kfs = [
      { timeUs: 0, value: 0, interpolation: 'linear' as const },
      { timeUs: 1_000_000, value: 1, interpolation: 'hold' as const },
      { timeUs: 2_000_000, value: 0, interpolation: 'ease_in' as const },
      { timeUs: 3_000_000, value: 1, interpolation: 'ease_out' as const },
      { timeUs: 4_000_000, value: 0, interpolation: 'ease_in_out' as const },
      { timeUs: 5_000_000, value: 1, interpolation: 'linear' as const }
    ]

    expect(evaluateKeyframeTrack(kfs, -50, 99)).toBe(0)
    expect(evaluateKeyframeTrack(kfs, 500_000, 99)).toBeCloseTo(0.5, 6) // linear midpoint
    expect(evaluateKeyframeTrack(kfs, 1_500_000, 99)).toBe(1) // hold
    expect(evaluateKeyframeTrack(kfs, 2_500_000, 99)).toBeCloseTo(0.25, 6) // ease_in t=0.5 -> 0.25
    expect(evaluateKeyframeTrack(kfs, 3_500_000, 99)).toBeCloseTo(0.25, 6) // ease_out 1 -> 0: 1 + (-1)*0.75 = 0.25
    expect(evaluateKeyframeTrack(kfs, 4_250_000, 99)).toBeCloseTo(0.125, 6) // ease_in_out t=0.25 -> 2*0.0625=0.125
    expect(evaluateKeyframeTrack(kfs, 4_750_000, 99)).toBeCloseTo(0.875, 6) // ease_in_out t=0.75 -> 0.875
    expect(evaluateKeyframeTrack(kfs, 9_999_999, 99)).toBe(1) // clamp after end
  })

  it('handles unsorted keyframes identically to sorted keyframes', () => {
    const unsorted = [
      { timeUs: 1_000_000, value: 10, interpolation: 'linear' as const },
      { timeUs: 0, value: 0, interpolation: 'linear' as const }
    ]
    expect(evaluateKeyframeTrack(unsorted, 250_000, 0)).toBeCloseTo(2.5, 6)
  })
})

describe('M18 — Immutable Effect Stack & Safety Compilers', () => {
  it('supports all stack operations immutably with max-stack and keyframe bounds', () => {
    const empty: ClipEffectInstance[] = []
    const added1 = addEffect(empty, { id: 'fx_1', toolId: 'color.basic' })
    expect(added1.ok).toBe(true)
    if (!added1.ok) return
    expect(empty).toHaveLength(0)

    const added2 = addEffect(added1.stack, { id: 'fx_2', toolId: 'transform.opacity', params: { opacity: 0.6 } })
    expect(added2.ok).toBe(true)
    if (!added2.ok) return

    const reordered = reorderEffects(added2.stack, 1, 0)
    expect(reordered.ok).toBe(true)
    if (!reordered.ok) return
    expect(reordered.stack.map((e) => e.id)).toEqual(['fx_2', 'fx_1'])
    expect(added2.stack.map((e) => e.id)).toEqual(['fx_1', 'fx_2'])

    const updated = updateEffectParams(reordered.stack, 'fx_1', { brightness: 0.25 })
    expect(updated.ok).toBe(true)
    if (!updated.ok) return
    expect(updated.stack[1]?.params['brightness']).toBe(0.25)

    const toggled = toggleEffectEnabled(updated.stack, 'fx_2')
    expect(toggled.ok).toBe(true)
    if (!toggled.ok) return
    expect(toggled.stack[0]?.enabled).toBe(false)

    const kfAdded = addOrUpdateKeyframe(toggled.stack, 'fx_2', 'opacity', {
      timeUs: 500_000,
      value: 0.2,
      interpolation: 'ease_out'
    })
    expect(kfAdded.ok).toBe(true)
    if (!kfAdded.ok) return
    expect(kfAdded.stack[0]?.keyframes?.['opacity']).toHaveLength(1)

    // Non-animatable param rejected on audio.fade
    const withFade = addEffect(kfAdded.stack, { id: 'fx_fade', toolId: 'audio.fade' })
    expect(withFade.ok).toBe(true)
    if (!withFade.ok) return
    const badKf = addOrUpdateKeyframe(withFade.stack, 'fx_fade', 'fadeInUs', {
      timeUs: 0,
      value: 100_000,
      interpolation: 'linear'
    })
    expect(badKf.ok).toBe(false)

    const kfRemoved = removeKeyframe(withFade.stack, 'fx_2', 'opacity', 500_000)
    expect(kfRemoved.ok).toBe(true)
    if (!kfRemoved.ok) return
    expect(kfRemoved.stack[0]?.keyframes).toBeUndefined()

    const preset: ToolPreset = ToolPresetSchema.parse({
      id: 'preset_moody',
      name: 'Moody',
      toolId: 'color.basic',
      params: { brightness: -0.1, contrast: 1.3, saturation: 0.7, gamma: 0.9 },
      createdAt: '2026-12-29T00:00:00.000Z'
    })
    const applied = applyPreset(kfRemoved.stack, 'fx_1', preset)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.stack[1]?.params['contrast']).toBe(1.3)

    const reset = resetEffectParams(applied.stack, 'fx_1')
    expect(reset.ok).toBe(true)
    if (!reset.ok) return
    expect(reset.stack[1]?.params).toEqual({ brightness: 0, contrast: 1, saturation: 1, gamma: 1 })

    const removed = removeEffect(reset.stack, 'fx_2')
    expect(removed.ok).toBe(true)
    if (!removed.ok) return
    expect(removed.stack.map((e) => e.id)).toEqual(['fx_1', 'fx_fade'])
    expect(validateEffectStack(removed.stack).valid).toBe(true)

    // Stack cap enforcement
    let capped: ClipEffectInstance[] = []
    for (let i = 0; i < MAX_EFFECTS_PER_CLIP; i += 1) {
      const res = addEffect(capped, { id: `cap_${i}`, toolId: 'audio.gain' })
      expect(res.ok).toBe(true)
      if (res.ok) capped = res.stack
    }
    const overflow = addEffect(capped, { id: 'cap_overflow', toolId: 'audio.gain' })
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.code).toBe('STACK_FULL')

    // Keyframe cap enforcement
    let kfStack: ClipEffectInstance[] = [
      { id: 'kf_cap', toolId: 'transform.opacity', enabled: true, params: { opacity: 1 } }
    ]
    for (let i = 0; i < MAX_KEYFRAMES_PER_PARAM; i += 1) {
      const res = addOrUpdateKeyframe(kfStack, 'kf_cap', 'opacity', {
        timeUs: i * 1000,
        value: 0.5,
        interpolation: 'linear'
      })
      expect(res.ok).toBe(true)
      if (res.ok) kfStack = res.stack
    }
    const kfOverflow = addOrUpdateKeyframe(kfStack, 'kf_cap', 'opacity', {
      timeUs: MAX_KEYFRAMES_PER_PARAM * 1000,
      value: 0.5,
      interpolation: 'linear'
    })
    expect(kfOverflow.ok).toBe(false)
  })

  it('compiles safe preview mappings and strict numeric FFmpeg fragments (zero injection)', () => {
    const stack: ClipEffectInstance[] = [
      {
        id: 'fx_c',
        toolId: 'color.basic',
        enabled: true,
        params: { brightness: 0.15, contrast: 1.25, saturation: 0.8, gamma: 1.1 }
      },
      {
        id: 'fx_o',
        toolId: 'transform.opacity',
        enabled: true,
        params: { opacity: 0.5 }
      },
      {
        id: 'fx_g',
        toolId: 'audio.gain',
        enabled: true,
        params: { gainLinear: 2.0 }
      },
      {
        id: 'fx_f',
        toolId: 'audio.fade',
        enabled: true,
        params: { fadeInUs: 500_000, fadeOutUs: 500_000 }
      }
    ]

    expect(compilePreviewCssFilter(stack, 0)).toBe('brightness(1.150) contrast(1.250) saturate(0.800)')
    expect(compilePreviewOpacity(stack, 0)).toBeCloseTo(0.5, 4)

    const gainStart = compilePreviewAudioGain(stack, 0, 2_000_000)
    expect(gainStart.rawGain).toBe(0)
    expect(gainStart.clampedGain).toBe(0)

    const gainMid = compilePreviewAudioGain(stack, 1_000_000, 2_000_000)
    expect(gainMid.rawGain).toBeCloseTo(2.0, 4)
    expect(gainMid.clampedGain).toBe(1) // Honest HTML5 [0, 1] clamp
    expect(gainMid.isBoosted).toBe(true)

    const vFx = compileFfmpegVideoFilters(stack)
    expect(vFx).toEqual([
      'eq=brightness=0.1500:contrast=1.2500:saturation=0.8000:gamma=1.1000',
      'format=gbrp,colorchannelmixer=rr=0.5000:gg=0.5000:bb=0.5000'
    ])
    const aFx = compileFfmpegAudioFilters(stack, 2_000_000)
    expect(aFx).toEqual([
      'volume=2.0000',
      'afade=t=in:st=0:d=0.5000',
      'afade=t=out:st=1.5000:d=0.5000'
    ])

    // Split segment beginning mid-fade uses safe numeric `volume=...:eval=frame` (no negative `st`!)
    const splitAFx = compileFfmpegAudioFilters(stack, 2_000_000, {
      segmentOffsetUs: 250_000,
      segmentDurationUs: 1_750_000
    })
    expect(splitAFx.some((f) => f.includes('st=-'))).toBe(false)
    expect(splitAFx.some((f) => f.includes('eval=frame'))).toBe(true)

    // No-op when empty or disabled
    expect(compileFfmpegVideoFilters([])).toEqual([])
    expect(compileFfmpegAudioFilters([], 2_000_000)).toEqual([])
    const disabled = stack.map((e) => ({ ...e, enabled: false }))
    expect(compileFfmpegVideoFilters(disabled)).toEqual([])
    expect(compileFfmpegAudioFilters(disabled, 2_000_000)).toEqual([])

    // Missing capability detection (including dynamic `geq` requirement for animated opacity)
    const missing = findMissingFfmpegFilters(
      { clip_1: stack },
      { eq: true, volume: false, afade: true, fade: true, colorchannelmixer: false, geq: true }
    )
    expect(missing).toEqual(['colorchannelmixer', 'volume'])

    const animatedOpacityStack: ClipEffectInstance[] = [
      {
        id: 'fx_op_anim',
        toolId: 'transform.opacity',
        enabled: true,
        params: { opacity: 1 },
        keyframes: {
          opacity: [
            { timeUs: 0, value: 0.1, interpolation: 'linear' },
            { timeUs: 2_000_000, value: 1.0, interpolation: 'linear' }
          ]
        }
      }
    ]
    expect(getRequiredFfmpegFilters({ clip_1: animatedOpacityStack })).toEqual(['geq'])
    expect(
      findMissingFfmpegFilters(
        { clip_1: animatedOpacityStack },
        { eq: true, volume: true, afade: true, fade: true, colorchannelmixer: true, geq: false }
      )
    ).toEqual(['geq'])
    expect(
      compileFfmpegVideoFilters(animatedOpacityStack, { availableFilters: { geq: false } })
    ).toEqual([])
  })

  it('compiles flat O(1) time-varying FFmpeg expressions with segment offset for all 5 curves', () => {
    const kfs = [
      { timeUs: 0, value: 0.0, interpolation: 'linear' as const },
      { timeUs: 500_000, value: 0.5, interpolation: 'hold' as const },
      { timeUs: 1_000_000, value: 1.0, interpolation: 'ease_in' as const },
      { timeUs: 1_500_000, value: 0.2, interpolation: 'ease_out' as const },
      { timeUs: 2_000_000, value: 0.8, interpolation: 'ease_in_out' as const },
      { timeUs: 2_500_000, value: 1.0, interpolation: 'linear' as const }
    ]

    const videoExpr = compileKeyframeFfmpegExpr(kfs, 0, {
      min: 0,
      max: 1,
      timeVar: 't',
      segmentOffsetUs: 500_000
    })
    expect(videoExpr.animated).toBe(true)
    expect(videoExpr.expr).toContain('(t+0.5000)')
    expect(videoExpr.expr).toContain('pow(')

    const opacityExpr = compileKeyframeFfmpegExpr(
      [
        { timeUs: 0, value: 0.2, interpolation: 'linear' },
        { timeUs: 1_000_000, value: 1.0, interpolation: 'linear' }
      ],
      1,
      { min: 0, max: 1, timeVar: 'T', segmentOffsetUs: 250_000 }
    )
    expect(opacityExpr.animated).toBe(true)
    expect(opacityExpr.expr).toContain('(T+0.2500)')

    // Single or constant keyframes collapse to static numeric fast path
    const staticExpr = compileKeyframeFfmpegExpr(
      [
        { timeUs: 0, value: 0.5, interpolation: 'linear' },
        { timeUs: 1_000_000, value: 0.5, interpolation: 'linear' }
      ],
      1,
      { min: 0, max: 1, timeVar: 't' }
    )
    expect(staticExpr.animated).toBe(false)
    expect(staticExpr.expr).toBe('0.5000')
  })

  it('keeps buildFfmpegArgs 100% identical (no-op) when clips have no effects', () => {
    const { project } = makeTestProject()
    const settings: ExportSettings = {
      outputPath: 'C:\\out\\test.mp4',
      width: 320,
      height: 180,
      fpsNumerator: 30,
      fpsDenominator: 1,
      quality: 'fast',
      audioSampleRate: 48000,
      audioBitrateKbps: 128,
      overwriteConfirmed: true
    }
    const compiled = compileRenderPlan(project, settings)
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const baseline = buildFfmpegArgs(compiled.plan, 'C:\\out\\tmp.mp4')
    const emptyMap = buildFfmpegArgs(compiled.plan, 'C:\\out\\tmp.mp4', {})
    expect(emptyMap.filterComplex).toBe(baseline.filterComplex)
    expect(emptyMap.args).toEqual(baseline.args)
  })
})

describe('M18 — Unified Undo/Redo History in ProjectStore', () => {
  beforeEach(() => {
    useProjectStore.getState().clearActiveProject()
  })

  it('shares a single logical undo/redo stack across effect edits and clip deletions', () => {
    const { project } = makeTestProject()
    const store = useProjectStore.getState()
    store.setLoadedProject(project, 'C:\\proj\\m18.reelx.json')
    expect(useProjectStore.getState().isDirty).toBe(false)

    // 1. Add effect -> marks dirty, 1 undo entry
    const fx1: ClipEffectInstance = {
      id: 'fx_gain_1',
      toolId: 'audio.gain',
      enabled: true,
      params: { gainLinear: 0.5 }
    }
    const r1 = useProjectStore.getState().commitClipEffects({ clip_v1: [fx1] })
    expect(r1.ok).toBe(true)
    expect(useProjectStore.getState().isDirty).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(1)
    expect(useProjectStore.getState().effectUndoStack.length).toBe(1)

    // Undo add effect -> clean again
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects).toEqual({})
    expect(useProjectStore.getState().isDirty).toBe(false)

    // Redo add effect
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(0.5)

    // 2. Edit parameter -> undo restores 0.5
    const r2 = useProjectStore.getState().commitClipEffects({
      clip_v1: [{ ...fx1, params: { gainLinear: 1.8 } }]
    })
    expect(r2.ok).toBe(true)
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(0.5)
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(1.8)

    // 3. Delete clip_v1 that owns fx1 -> prunes effect AND undo restores BOTH clip & effect!
    const tracksWithoutV1 = useProjectStore.getState().activeProject!.tracks.map((t) =>
      t.id === project.tracks[0]!.id ? { ...t, clips: [] } : t
    )
    const r3 = useProjectStore.getState().commitTracks(tracksWithoutV1)
    expect(r3.ok).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips).toHaveLength(0)
    expect(useProjectStore.getState().clipEffects['clip_v1']).toBeUndefined()

    // Undo deletion -> BOTH clip_v1 AND its effect return atomically!
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips.map((c) => c.id)).toEqual(['clip_v1'])
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(1.8)

    // Redo deletion -> removes both again
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips).toHaveLength(0)
    expect(useProjectStore.getState().clipEffects['clip_v1']).toBeUndefined()
  })

  it('inherits and rebases clip effects & keyframes on split with single-step atomic Undo/Redo', () => {
    const { project } = makeTestProject()
    useProjectStore.getState().setLoadedProject(project, 'C:\\proj\\split.reelx.json')
    useTimelineStore.getState().resetForProject()

    const initialStack: ClipEffectInstance[] = [
      {
        id: 'fx_split_col',
        toolId: 'color.basic',
        enabled: true,
        params: { brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
        keyframes: {
          brightness: [
            { timeUs: 0, value: 0.0, interpolation: 'linear' },
            { timeUs: 2_000_000, value: 1.0, interpolation: 'linear' }
          ]
        }
      },
      {
        id: 'fx_split_fade',
        toolId: 'audio.fade',
        enabled: true,
        params: { fadeInUs: 400_000, fadeOutUs: 300_000 }
      }
    ]
    expect(useProjectStore.getState().commitClipEffects({ clip_v1: initialStack }).ok).toBe(true)

    // Pure helper sanity check
    let idSeq = 0
    const pureSplit = splitEffectStackForClip(initialStack, {
      splitLocalTimeUs: 1_000_000,
      leftClipDurationUs: 1_000_000,
      rightClipDurationUs: 1_000_000,
      generateEffectId: () => `fx_r_${++idSeq}`
    })
    expect(pureSplit.leftStack[0]?.id).toBe('fx_split_col')
    expect(pureSplit.rightStack[0]?.id).toBe('fx_r_1')
    expect(pureSplit.leftStack[0]?.keyframes?.['brightness']).toEqual([
      { timeUs: 0, value: 0.0, interpolation: 'linear' },
      { timeUs: 1_000_000, value: 0.5, interpolation: 'linear' }
    ])
    expect(pureSplit.rightStack[0]?.keyframes?.['brightness']).toEqual([
      { timeUs: 0, value: 0.5, interpolation: 'linear' },
      { timeUs: 1_000_000, value: 1.0, interpolation: 'linear' }
    ])
    expect(pureSplit.leftStack[1]?.params).toEqual({ fadeInUs: 400_000, fadeOutUs: 0 })
    expect(pureSplit.rightStack[1]?.params).toEqual({ fadeInUs: 0, fadeOutUs: 300_000 })

    // Real timelineActions.splitAtPlayhead() integration + atomic Undo/Redo
    useTimelineStore.getState().selectClip('clip_v1', false)
    useTimelineStore.getState().setPlayheadUs(1_000_000)
    const undoBefore = useProjectStore.getState().undoStack.length
    expect(timelineActions.splitAtPlayhead()).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(undoBefore + 1)

    const splitClips = useProjectStore.getState().activeProject!.tracks[0]!.clips
    expect(splitClips).toHaveLength(2)
    const leftId = splitClips[0]!.id
    const rightId = splitClips[1]!.id
    expect(leftId).toBe('clip_v1')
    expect(rightId).not.toBe(leftId)

    const leftFx = useProjectStore.getState().clipEffects[leftId]!
    const rightFx = useProjectStore.getState().clipEffects[rightId]!
    expect(leftFx).toHaveLength(2)
    expect(rightFx).toHaveLength(2)
    expect(rightFx[0]!.id).not.toBe(leftFx[0]!.id)
    expect(leftFx[0]!.keyframes?.['brightness']?.[1]?.value).toBeCloseTo(0.5, 5)
    expect(rightFx[0]!.keyframes?.['brightness']?.[0]?.timeUs).toBe(0)
    expect(rightFx[0]!.keyframes?.['brightness']?.[0]?.value).toBeCloseTo(0.5, 5)
    expect(rightFx[0]!.keyframes?.['brightness']?.[1]?.timeUs).toBe(1_000_000)
    expect(leftFx[1]!.params).toEqual({ fadeInUs: 400_000, fadeOutUs: 0 })
    expect(rightFx[1]!.params).toEqual({ fadeInUs: 0, fadeOutUs: 300_000 })

    // Single Undo restores original unsplit clip AND original effect stack
    expect(timelineActions.undo()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips.map((c) => c.id)).toEqual(['clip_v1'])
    expect(useProjectStore.getState().clipEffects[rightId]).toBeUndefined()
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[1]?.params).toEqual({
      fadeInUs: 400_000,
      fadeOutUs: 300_000
    })

    // Single Redo restores both split clips AND both inherited stacks
    expect(timelineActions.redo()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips).toHaveLength(2)
    expect(useProjectStore.getState().clipEffects[rightId]?.[0]?.keyframes?.['brightness']?.[0]?.value).toBeCloseTo(0.5, 5)
  })

  it('coalesces continuous slider drags into exactly one logical Undo/Redo entry', () => {
    const { project } = makeTestProject()
    useProjectStore.getState().setLoadedProject(project, 'C:\\proj\\slider.reelx.json')

    const fx: ClipEffectInstance = {
      id: 'fx_gain_drag',
      toolId: 'audio.gain',
      enabled: true,
      params: { gainLinear: 1.0 }
    }
    expect(useProjectStore.getState().commitClipEffects({ clip_v1: [fx] }).ok).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(1)

    // Simulate 15 continuous drag updates inside one gesture
    useProjectStore.getState().beginEffectsGesture()
    for (let step = 1; step <= 15; step += 1) {
      const nextGain = Number((1.0 + step * 0.05).toFixed(2))
      expect(
        useProjectStore.getState().previewClipEffects({
          clip_v1: [{ ...fx, params: { gainLinear: nextGain } }]
        }).ok
      ).toBe(true)
      // No intermediate undo entries pushed mid-drag!
      expect(useProjectStore.getState().undoStack.length).toBe(1)
    }
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(1.75)

    // Commit gesture -> EXACTLY ONE new undo entry!
    expect(useProjectStore.getState().commitEffectsGesture()).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(2)

    // Undo jumps straight back from 1.75 -> 1.00
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(1.0)
    // Redo jumps straight back to 1.75
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().clipEffects['clip_v1']?.[0]?.params['gainLinear']).toBe(1.75)

    // Dragging away and returning to exact start value creates ZERO undo entries
    useProjectStore.getState().beginEffectsGesture()
    useProjectStore.getState().previewClipEffects({
      clip_v1: [{ ...fx, params: { gainLinear: 0.4 } }]
    })
    useProjectStore.getState().previewClipEffects({
      clip_v1: [{ ...fx, params: { gainLinear: 1.75 } }]
    })
    expect(useProjectStore.getState().commitEffectsGesture()).toBe(false)
    expect(useProjectStore.getState().undoStack.length).toBe(2)

    // Synthetic/direct previewClipEffects without an active gesture still commits safely
    expect(
      useProjectStore.getState().previewClipEffects({
        clip_v1: [{ ...fx, params: { gainLinear: 0.5 } }]
      }).ok
    ).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(3)
  })
})

describe('M18 — Sidecar Persistence Store & Real FFmpeg Export', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m18-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('persists atomically with project isolation, orphan pruning, preset CRUD, and corrupt recovery', async () => {
    const storePath = path.join(tempDir, 'editing-tools.json')
    const store = new EditingToolsStore(storePath)

    const fxColor: ClipEffectInstance = {
      id: 'fx_col',
      toolId: 'color.basic',
      enabled: true,
      params: { brightness: 0.1, contrast: 1.2, saturation: 1.1, gamma: 1.0 }
    }

    await store.saveProjectEffects({
      projectId: 'proj_a',
      clipEffects: {
        clip_live: [fxColor],
        clip_orphan: [fxColor]
      },
      validClipIds: ['clip_live']
    })

    // Re-open fresh instance to verify real disk persistence
    const reopened = new EditingToolsStore(storePath)
    const loadedA = await reopened.getProjectEffects('proj_a')
    expect(Object.keys(loadedA)).toEqual(['clip_live'])
    expect(loadedA['clip_live']?.[0]?.params['contrast']).toBe(1.2)
    expect(await reopened.getProjectEffects('proj_b')).toEqual({})

    // Preset CRUD
    const preset: ToolPreset = {
      id: 'preset_warm',
      name: 'Warm Contrast',
      toolId: 'color.basic',
      params: { brightness: 0.05, contrast: 1.15, saturation: 1.25, gamma: 1.0 },
      createdAt: '2026-12-29T00:00:00.000Z'
    }
    await reopened.savePreset(preset)
    expect((await reopened.listPresets()).map((p) => p.id)).toEqual(['preset_warm'])
    expect(await reopened.deletePreset('preset_warm')).toBe(true)
    expect(await reopened.listPresets()).toEqual([])

    // Corrupt sidecar recovery
    await fs.writeFile(storePath, '{ not valid json !!!', 'utf8')
    const recovered = new EditingToolsStore(storePath)
    expect(await recovered.getProjectEffects('proj_a')).toEqual({})
  })

  it('keeps existing real GTA 6 schemaVersion 1 project file readable and unmodified', async () => {
    const gtaPath = 'E:\\Reelx\\Gta ^.reelx.json'
    let content: string
    try {
      content = await fs.readFile(gtaPath, 'utf8')
    } catch {
      return // Skip cleanly on machines without this local sample project
    }
    const parsed = ProjectSchema.safeParse(JSON.parse(content))
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.schemaVersion).toBe(1)
    }
  })

  it('probes FFmpeg filters and exports a real short video with color, opacity, gain, and fade applied', async () => {
    const service = new ExportService()
    const caps = await service.checkCapabilities()
    expect(caps.ffmpegAvailable).toBe(true)
    expect(caps.libx264).toBe(true)
    expect(caps.aac).toBe(true)
    expect(caps.filters.eq).toBe(true)
    expect(caps.filters.volume).toBe(true)
    expect(caps.filters.afade).toBe(true)
    expect(caps.filters.colorchannelmixer).toBe(true)
    expect(caps.filters.geq).toBe(true)

    const inputPath = path.join(tempDir, 'fixture.mp4')
    const outputPath = path.join(tempDir, 'exported-fx.mp4')

    const gen = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x180:rate=30:duration=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        inputPath
      ],
      { shell: false, windowsHide: true }
    )
    expect(gen.status).toBe(0)

    const probed = await analyzeMediaFile(inputPath)
    let seq = 0
    const base = buildNewProjectDocument({
      name: 'M18 Export Smoke',
      settings: {
        width: 320,
        height: 180,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      },
      generateId: () => `exp_${++seq}`,
      nowIso: '2026-12-29T00:00:00.000Z'
    })

    const project: Project = {
      ...base,
      assets: [{ ...probed, id: 'asset_fixture' }],
      tracks: [
        {
          ...base.tracks[0]!,
          clips: [
            {
              id: 'clip_fx_1',
              assetId: 'asset_fixture',
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: Math.min(probed.durationUs, 2_000_000),
              playbackRate: 1
            }
          ]
        },
        base.tracks[1]!
      ]
    }

    const done = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
      void service
        .startExport({
          project,
          settings: {
            outputPath,
            width: 320,
            height: 180,
            fpsNumerator: 30,
            fpsDenominator: 1,
            quality: 'fast',
            audioSampleRate: 48000,
            audioBitrateKbps: 128,
            overwriteConfirmed: true
          },
          clipEffectsByClipId: {
            clip_fx_1: [
              {
                id: 'fx_col',
                toolId: 'color.basic',
                enabled: true,
                params: { brightness: 0.1, contrast: 1.2, saturation: 1.3, gamma: 1.1 }
              },
              {
                id: 'fx_op',
                toolId: 'transform.opacity',
                enabled: true,
                params: { opacity: 0.7 }
              },
              {
                id: 'fx_gn',
                toolId: 'audio.gain',
                enabled: true,
                params: { gainLinear: 1.5 }
              },
              {
                id: 'fx_fd',
                toolId: 'audio.fade',
                enabled: true,
                params: { fadeInUs: 300_000, fadeOutUs: 300_000 }
              }
            ]
          },
          onProgress: () => undefined,
          onCompleted: (evt) => resolve({ status: evt.status, error: evt.error })
        })
        .catch(reject)
    })

    expect(done.error).toBeNull()
    expect(done.status).toBe('completed')

    const outMeta = await analyzeMediaFile(outputPath)
    expect(outMeta.mediaType).toBe('video')
    expect(outMeta.width).toBe(320)
    expect(outMeta.height).toBe(180)
    expect(outMeta.audioCodec).toBeTruthy()
    expect(outMeta.durationUs).toBeGreaterThan(1_800_000)
  }, 30_000)

  it('isolates Save As copies with distinct project IDs so sidecar edits never leak to the original', async () => {
    const recentStore = new RecentProjectsStore(path.join(tempDir, 'recent.json'))
    const projectService = new ProjectService(recentStore)
    const toolsStore = new EditingToolsStore(path.join(tempDir, 'editing-tools.json'))

    const created = await projectService.createProject({
      name: 'Original Project',
      directory: tempDir,
      settings: {
        width: 1280,
        height: 720,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      }
    })
    const originalProject: Project = {
      ...created.project,
      assets: [
        {
          id: 'asset_1',
          path: 'C:\\media\\a.mp4',
          mediaType: 'video',
          durationUs: 2_000_000
        }
      ],
      tracks: [
        {
          ...created.project.tracks[0]!,
          clips: [
            {
              id: 'clip_1',
              assetId: 'asset_1',
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 2_000_000,
              playbackRate: 1
            }
          ]
        },
        created.project.tracks[1]!
      ]
    }
    await projectService.saveProject({ project: originalProject, filePath: created.filePath })
    await toolsStore.saveProjectEffects({
      projectId: originalProject.id,
      clipEffects: {
        clip_1: [
          {
            id: 'fx_orig',
            toolId: 'transform.opacity',
            enabled: true,
            params: { opacity: 0.8 }
          }
        ]
      },
      validClipIds: ['clip_1']
    })

    // Save As copy with assignNewProjectId: true
    const copyPath = path.join(tempDir, 'Copy Project.reelx.json')
    const savedCopy = await projectService.saveProject({
      project: originalProject,
      filePath: copyPath,
      enforceReelXExtension: true,
      assignNewProjectId: true
    })
    expect(savedCopy.project.schemaVersion).toBe(1)
    expect(savedCopy.project.id).not.toBe(originalProject.id)

    // Clone effects into copy's isolated sidecar entry, then modify copy's opacity
    const origEffects = await toolsStore.getProjectEffects(originalProject.id)
    await toolsStore.saveProjectEffects({
      projectId: savedCopy.project.id,
      clipEffects: origEffects,
      validClipIds: ['clip_1']
    })
    await toolsStore.saveProjectEffects({
      projectId: savedCopy.project.id,
      clipEffects: {
        clip_1: [
          {
            id: 'fx_orig',
            toolId: 'transform.opacity',
            enabled: true,
            params: { opacity: 0.2 }
          }
        ]
      },
      validClipIds: ['clip_1']
    })

    // Re-read fresh store from disk to verify full isolation
    const reopened = new EditingToolsStore(path.join(tempDir, 'editing-tools.json'))
    const reloadedOrig = await reopened.getProjectEffects(originalProject.id)
    const reloadedCopy = await reopened.getProjectEffects(savedCopy.project.id)
    expect(reloadedOrig['clip_1']?.[0]?.params['opacity']).toBe(0.8)
    expect(reloadedCopy['clip_1']?.[0]?.params['opacity']).toBe(0.2)
  })

  it('exports genuinely time-varying animated video opacity, color brightness, and audio gain via real FFmpeg', async () => {
    const service = new ExportService()
    const inputPath = path.join(tempDir, 'anim_fixture.mp4')
    const outputPath = path.join(tempDir, 'anim_exported.mp4')

    // White video + constant 440Hz tone so animation is cleanly measurable
    const gen = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=white:s=160x90:r=30:d=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        inputPath
      ],
      { shell: false, windowsHide: true }
    )
    expect(gen.status).toBe(0)

    const probed = await analyzeMediaFile(inputPath)
    let seq = 0
    const base = buildNewProjectDocument({
      name: 'M18.1 Animated Export',
      settings: {
        width: 160,
        height: 90,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      },
      generateId: () => `anim_${++seq}`,
      nowIso: '2026-12-29T00:00:00.000Z'
    })
    const project: Project = {
      ...base,
      assets: [{ ...probed, id: 'asset_anim' }],
      tracks: [
        {
          ...base.tracks[0]!,
          clips: [
            {
              id: 'clip_anim',
              assetId: 'asset_anim',
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 2_000_000,
              playbackRate: 1
            }
          ]
        },
        base.tracks[1]!
      ]
    }

    const done = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
      void service
        .startExport({
          project,
          settings: {
            outputPath,
            width: 160,
            height: 90,
            fpsNumerator: 30,
            fpsDenominator: 1,
            quality: 'fast',
            audioSampleRate: 48000,
            audioBitrateKbps: 128,
            overwriteConfirmed: true
          },
          clipEffectsByClipId: {
            clip_anim: [
              {
                id: 'fx_op_anim',
                toolId: 'transform.opacity',
                enabled: true,
                params: { opacity: 1 },
                keyframes: {
                  opacity: [
                    { timeUs: 0, value: 0.1, interpolation: 'linear' },
                    { timeUs: 2_000_000, value: 1.0, interpolation: 'linear' }
                  ]
                }
              },
              {
                id: 'fx_col_anim',
                toolId: 'color.basic',
                enabled: true,
                params: { brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
                keyframes: {
                  brightness: [
                    { timeUs: 0, value: -0.2, interpolation: 'linear' },
                    { timeUs: 2_000_000, value: 0.2, interpolation: 'linear' }
                  ]
                }
              },
              {
                id: 'fx_gn_anim',
                toolId: 'audio.gain',
                enabled: true,
                params: { gainLinear: 1 },
                keyframes: {
                  gainLinear: [
                    { timeUs: 0, value: 0.1, interpolation: 'linear' },
                    { timeUs: 2_000_000, value: 2.0, interpolation: 'linear' }
                  ]
                }
              }
            ]
          },
          onProgress: () => undefined,
          onCompleted: (evt) => resolve({ status: evt.status, error: evt.error })
        })
        .catch(reject)
    })

    expect(done.error).toBeNull()
    expect(done.status).toBe('completed')

    // Measure average luminance (YAVG) of first frame vs late frame
    const yavgRes = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        outputPath,
        '-vf',
        'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-',
        '-f',
        'null',
        '-'
      ],
      { shell: false, windowsHide: true, encoding: 'utf8' }
    )
    expect(yavgRes.status).toBe(0)
    const yavgMatches = [...(yavgRes.stdout || '').matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1]))
    expect(yavgMatches.length).toBeGreaterThanOrEqual(40)
    const earlyY = yavgMatches[2]!
    const midY = yavgMatches[Math.floor(yavgMatches.length / 2)]!
    const lateY = yavgMatches[yavgMatches.length - 3]!
    expect(midY).toBeGreaterThan(earlyY + 30)
    expect(lateY).toBeGreaterThan(midY + 30)

    // Measure RMS audio level in first 0.5s vs last 0.5s (dB, closer to 0 = louder)
    const measureRmsDb = (ss: string): number => {
      const res = spawnSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-ss',
          ss,
          '-t',
          '0.4',
          '-i',
          outputPath,
          '-af',
          'astats=metadata=1:reset=0',
          '-f',
          'null',
          '-'
        ],
        { shell: false, windowsHide: true, encoding: 'utf8' }
      )
      const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      const m = text.match(/RMS level dB:\s*(-?[0-9.]+)/)
      return m ? Number(m[1]) : Number.NEGATIVE_INFINITY
    }
    const earlyDb = measureRmsDb('0.05')
    const lateDb = measureRmsDb('1.45')
    expect(Number.isFinite(earlyDb)).toBe(true)
    expect(Number.isFinite(lateDb)).toBe(true)
    expect(lateDb).toBeGreaterThan(earlyDb + 8)
  }, 30_000)
})
