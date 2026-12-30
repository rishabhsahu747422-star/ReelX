import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createContentFormatRegistry } from '@shared/contentFormats'
import {
  buildDeterministicPacingSummary,
  buildDeterministicRoleSummary,
  classifyRequestedCapability,
  computeAssetCoverageReport,
  describeTransitionAdjacency,
  estimateCreativePlanDurationUs,
  validateCreativeDirections,
  validateCreativeEditPlanSemantics,
  validatePacingDurationConsistency,
  validateStoryRoleOrdering,
  validateTransitionAdjacency,
  type AiCreativeDirectionsOutput,
  type AiCreativePlanOutput,
  type CreativeEditPlan
} from '@shared/creativeEditPlan'
import {
  compileCreativeEditPlanToDraft,
  shouldPreserveFullFraming
} from '@shared/creativeTimelineDraft'
import {
  buildMeasuredLoudnormFilter,
  parseLoudnormJson
} from '@shared/export'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
  type ProjectFootageUnderstanding
} from '@shared/footageUnderstanding'
import type { MediaAsset, Project } from '@shared/project'
import { ExportService } from '../src/main/services/exportService'

let tempDir = ''
let quietMp4 = ''
let normalMp4 = ''
let loudMp4 = ''
let silentMp4 = ''
let portraitMp4 = ''
let landscapeMp4 = ''
let hasFfmpeg = false
const FP = 'd'.repeat(64)

function runFfmpeg(args: string[]): void {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    shell: false,
    windowsHide: true,
    encoding: 'utf8'
  })
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${res.status}): ${res.stderr || res.stdout}`)
  }
}

function measureVolumeDb(filePath: string): { meanDb: number; maxDb: number } {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-vn', '-f', 'null', '-'],
    { shell: false, windowsHide: true, encoding: 'utf8' }
  )
  const meanMatch = /mean_volume:\s*([-\d.inf]+)\s*dB/i.exec(res.stderr)
  const maxMatch = /max_volume:\s*([-\d.inf]+)\s*dB/i.exec(res.stderr)
  return {
    meanDb: meanMatch ? Number(meanMatch[1]) : Number.NEGATIVE_INFINITY,
    maxDb: maxMatch ? Number(maxMatch[1]) : Number.NEGATIVE_INFINITY
  }
}

function sampleRawRgbPixel(
  filePath: string,
  timeSec: number,
  x: number,
  y: number,
  w: number
): [number, number, number] {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner', '-loglevel', 'error',
      '-ss', timeSec.toFixed(3),
      '-i', filePath,
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-'
    ],
    { shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
  )
  const buf = res.stdout as Buffer
  const off = (y * w + x) * 3
  return [buf[off] ?? 0, buf[off + 1] ?? 0, buf[off + 2] ?? 0]
}

function makeUnderstanding(gymDetected: boolean | null): ProjectFootageUnderstanding {
  const now = new Date().toISOString()
  return {
    schemaVersion: FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_reg',
    projectFingerprint: FP,
    computedAt: now,
    assetCount: 2,
    availableAssetCount: 2,
    missingAssetIds: [],
    reusedAssetIds: [],
    recomputedAssetIds: ['asset_port', 'asset_land'],
    totalDurationUs: 4_000_000,
    totalSegmentCount: 0,
    gymContentDetected: gymDetected,
    contextBreakdown: {},
    shotBreakdown: {},
    uncertainSegmentCount: 0,
    repetitiveGroups: [],
    assets: [
      {
        schemaVersion: 1,
        aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
        projectId: 'proj_reg',
        assetId: 'asset_port',
        assetFileName: 'portrait.mp4',
        assetFingerprint: FP,
        datasetFingerprint: FP,
        sourceAvailable: true,
        computedAt: now,
        fromCache: false,
        metadata: null,
        statuses: {
          scenes: 'completed',
          visual: 'completed',
          sceneUnderstanding: 'completed',
          speech: 'not_started',
          audio: 'completed'
        },
        sourceDurationUs: 2_000_000,
        gymContentDetected: gymDetected,
        gymConfidence: 0.98,
        speechCoverageRatio: 0,
        audioMetrics: null,
        sceneBoundaries: [],
        segments: [],
        warnings: [],
        assetSummary: 'portrait clip'
      },
      {
        schemaVersion: 1,
        aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
        projectId: 'proj_reg',
        assetId: 'asset_land',
        assetFileName: 'landscape.mp4',
        assetFingerprint: FP,
        datasetFingerprint: FP,
        sourceAvailable: true,
        computedAt: now,
        fromCache: false,
        metadata: null,
        statuses: {
          scenes: 'completed',
          visual: 'completed',
          sceneUnderstanding: 'completed',
          speech: 'not_started',
          audio: 'completed'
        },
        sourceDurationUs: 2_000_000,
        gymContentDetected: gymDetected,
        gymConfidence: 0.98,
        speechCoverageRatio: 0,
        audioMetrics: null,
        sceneBoundaries: [],
        segments: [],
        warnings: [],
        assetSummary: 'landscape clip'
      }
    ],
    warnings: [],
    projectSummary: 'regression fixture'
  }
}

function makeProject(pPath?: string, lPath?: string): Project {
  const now = new Date().toISOString()
  const assets: MediaAsset[] = [
    {
      id: 'asset_port',
      path: pPath || 'C:\\fixtures\\port.mp4',
      mediaType: 'video',
      durationUs: 2_000_000,
      width: 360,
      height: 640,
      fpsNumerator: 30,
      fpsDenominator: 1,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000
    },
    {
      id: 'asset_land',
      path: lPath || 'C:\\fixtures\\land.mp4',
      mediaType: 'video',
      durationUs: 2_000_000,
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000
    }
  ]
  return {
    schemaVersion: 1,
    id: 'proj_reg',
    name: 'Regression Test',
    createdAt: now,
    updatedAt: now,
    settings: { width: 640, height: 360, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
    assets,
    tracks: [
      { id: 'trk_v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] },
      { id: 'trk_a1', type: 'audio', name: 'Audio 1', order: 1, muted: false, hidden: false, clips: [] }
    ]
  }
}

beforeAll(async () => {
  hasFfmpeg = spawnSync('ffmpeg', ['-version'], { shell: false, windowsHide: true }).status === 0
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-reg-fixes-'))
  if (!hasFfmpeg) return

  quietMp4 = path.join(tempDir, 'quiet.mp4')
  normalMp4 = path.join(tempDir, 'normal.mp4')
  loudMp4 = path.join(tempDir, 'loud.mp4')
  silentMp4 = path.join(tempDir, 'silent.mp4')
  portraitMp4 = path.join(tempDir, 'portrait.mp4')
  landscapeMp4 = path.join(tempDir, 'landscape.mp4')

  const makeTone = (out: string, volDb: string) =>
    runFfmpeg([
      '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=30:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-af', `volume=${volDb}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
      '-c:a', 'aac', '-b:a', '128k',
      out
    ])

  // Note: lavfi sine defaults to amplitude 0.125 (~-21 dBFS RMS)
  makeTone(quietMp4, '-16dB')  // ~-37 dB RMS (quiet, matches real GTA 6 clip!)
  makeTone(normalMp4, '+4dB')  // ~-17 dB RMS (normal)
  makeTone(loudMp4, '+16dB')   // ~-5 dB RMS (very loud!)
  makeTone(silentMp4, '-70dB') // near-silence (must NOT amplify!)

  // Portrait 360x640 with distinct GREEN top band (y=0..80) and BLUE body
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-vf', 'drawbox=x=0:y=0:w=360:h=90:color=lime@1:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    portraitMp4
  ])
  // Landscape 640x360 red
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    landscapeMp4
  ])
}, 60_000)

afterAll(async () => {
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
})

describe('Validation Fix — Gym Classification Contradictions & Capabilities', () => {
  it('rejects fitness formats when VLM detects non-gym footage while allowing custom and non-fitness formats', () => {
    const project = makeProject()
    const nonGymUnd = makeUnderstanding(false)

    const basePlan: AiCreativePlanOutput = {
      selectedFormatId: 'gym_vlog',
      planTitle: 'Test Plan',
      creativeConcept: 'Test concept.',
      intendedAudience: 'Viewers',
      emotionalTone: 'Calm',
      openingHook: 'Open',
      pacingStrategy: 'Steady',
      audioStrategy: 'ambient',
      rationale: 'Grounded.',
      confidence: 0.8,
      shotSelections: [
        {
          shotId: 's1',
          assetId: 'asset_land',
          sceneId: null,
          sourceStartUs: 0,
          sourceEndUs: 1_500_000,
          role: 'hook',
          playbackRate: 1,
          rationale: 'Opener',
          evidenceRefs: ['asset_land:s1'],
          recommendedEffects: [],
          requestedCapabilities: [],
          confidence: 0.9
        }
      ],
      textSuggestions: [],
      requestedUnsupportedCapabilities: [],
      warnings: []
    }

    // Fitness formats rejected when gymContentDetected === false
    for (const fmt of ['gym_vlog', 'physique_flex', 'workout_montage']) {
      const check = validateCreativeEditPlanSemantics(
        { ...basePlan, selectedFormatId: fmt },
        { project, understanding: nonGymUnd }
      )
      expect(check.valid).toBe(false)
      expect(check.errors.some((e) => e.includes('contradicts'))).toBe(true)
    }

    // `custom` accepted for non-gym footage
    expect(
      validateCreativeEditPlanSemantics(
        { ...basePlan, selectedFormatId: 'custom' },
        { project, understanding: nonGymUnd }
      ).valid
    ).toBe(true)

    // Registered non-fitness format accepted seamlessly (extensibility preserved!)
    const extRegistry = createContentFormatRegistry([
      {
        id: 'gaming_montage',
        category: 'gaming',
        label: 'Gaming Montage',
        description: 'Gameplay highlights.',
        suitableFootage: ['Gameplay'],
        preferredPacing: { minShotUs: 500_000, maxShotUs: 5_000_000, targetShotUs: 2_000_000, rhythmLabel: 'fast' },
        hookStrategy: 'Fast logo or action reveal',
        storytellingStrategy: 'Build hype',
        aspectRatioPreference: '16:9',
        audioStrategy: 'music_first',
        beatSyncPreference: 'moderate',
        typography: { requirement: 'optional', styleHint: null },
        preferredToolIds: ['color.grade', 'transition.fade'],
        guidance: 'Preserve HUD and framing.'
      }
    ])
    expect(
      validateCreativeEditPlanSemantics(
        { ...basePlan, selectedFormatId: 'gaming_montage' },
        { project, understanding: nonGymUnd, formatRegistry: extRegistry }
      ).valid
    ).toBe(true)

    // Contradictory Creative Edit direction also rejected
    const badDirs: AiCreativeDirectionsOutput = {
      directions: [
        {
          directionId: 'd1', formatId: 'gym_vlog', title: 'Vlog', concept: 'c', intendedAudience: 'a',
          emotionalTone: 't', openingHook: 'h', pacingStrategy: 'p', audioStrategy: 'ambient',
          typographyPlan: null, rationale: 'r', evidenceAssetIds: ['asset_land'], estimatedDurationUs: 2_000_000, confidence: 0.8
        },
        {
          directionId: 'd2', formatId: 'custom', title: 'Cinematic', concept: 'c2', intendedAudience: 'a',
          emotionalTone: 't', openingHook: 'h2', pacingStrategy: 'p', audioStrategy: 'ambient',
          typographyPlan: null, rationale: 'r', evidenceAssetIds: ['asset_land'], estimatedDurationUs: 2_000_000, confidence: 0.8
        }
      ],
      warnings: []
    }
    expect(validateCreativeDirections(badDirs, { understanding: nonGymUnd }).valid).toBe(false)
  })

  it('distinguishes implemented M18/M19.5 tools from genuinely unsupported and unknown requests', () => {
    for (const impl of ['color.grade', 'transform.crop_fit', 'transition.fade', 'speed.ramp', 'text.overlay', 'crossfade']) {
      expect(classifyRequestedCapability(impl).status).toBe('implemented')
    }
    for (const unsup of ['whip transition', 'face tracking auto reframe', 'chroma key masking', 'music generation']) {
      expect(classifyRequestedCapability(unsup).status).toBe('unsupported')
      expect(classifyRequestedCapability(unsup).warning).not.toBeNull()
    }
    const unk = classifyRequestedCapability('quantum_flux_effect')
    expect(unk.status).toBe('unknown')
    expect(unk.warning).toContain('quantum_flux_effect')

    const project = makeProject()
    const nonGymUnd = makeUnderstanding(false)
    const res = validateCreativeEditPlanSemantics(
      {
        selectedFormatId: 'custom',
        planTitle: 'Check Warnings',
        creativeConcept: 'No stale warnings.',
        intendedAudience: 'a',
        emotionalTone: 't',
        openingHook: 'h',
        pacingStrategy: 'p',
        audioStrategy: 'ambient',
        rationale: 'r',
        confidence: 0.9,
        shotSelections: [
          {
            shotId: 's1', assetId: 'asset_land', sceneId: null, sourceStartUs: 0, sourceEndUs: 1_500_000,
            role: 'hook', playbackRate: 1, rationale: 'r', evidenceRefs: ['asset_land'],
            recommendedEffects: [{ toolId: 'color.grade', params: { temperature: 0.1, tint: 0, vignette: 0, sharpen: 0 }, rationale: 'warm' }],
            requestedCapabilities: ['color.grade', 'transform.crop_fit'],
            confidence: 0.9
          }
        ],
        textSuggestions: [{ textId: 't1', startUs: 0, endUs: 1_000_000, kind: 'title', text: 'Title', rationale: 'r' }],
        requestedUnsupportedCapabilities: ['whip transition'],
        warnings: []
      },
      { project, understanding: nonGymUnd }
    )
    expect(res.valid).toBe(true)
    expect(res.unsupportedCapabilityWarnings.some((w) => w.includes('planned M19.5'))).toBe(false)
    expect(res.unsupportedCapabilityWarnings.some((w) => w.includes('color.grade'))).toBe(false)
    expect(res.unsupportedCapabilityWarnings.some((w) => w.includes('Stylized transitions'))).toBe(true)
    // Transparent multi-asset exclusion note (non-blocking)
    expect(res.warnings.some((w) => w.includes('asset_port'))).toBe(true)
  })

  it('rejects near-duplicate creative directions and computes transition-aware output duration', () => {
    const nonGymUnd = makeUnderstanding(false)
    // Two proposals differing ONLY by title/concept text (< 2 meaningful creative dimensions)
    const tooSimilar: AiCreativeDirectionsOutput = {
      directions: [
        {
          directionId: 'd1', formatId: 'custom', title: 'Version A', concept: 'Cut A', intendedAudience: 'All',
          emotionalTone: 'Moody', openingHook: 'Doorway hold', pacingStrategy: 'Slow cuts', audioStrategy: 'ambient',
          typographyPlan: null, rationale: 'r', evidenceAssetIds: ['asset_port'], estimatedDurationUs: 5_000_000, confidence: 0.8
        },
        {
          directionId: 'd2', formatId: 'custom', title: 'Version B', concept: 'Cut B', intendedAudience: 'All',
          emotionalTone: 'Moody', openingHook: 'Doorway hold', pacingStrategy: 'Slow cuts', audioStrategy: 'ambient',
          typographyPlan: null, rationale: 'r', evidenceAssetIds: ['asset_port'], estimatedDurationUs: 5_000_000, confidence: 0.8
        }
      ],
      warnings: []
    }
    expect(validateCreativeDirections(tooSimilar, { understanding: nonGymUnd }).valid).toBe(false)

    // Genuinely distinct directions (differ in pacing, hook, audio, tone, typography, and assets!)
    const distinct: AiCreativeDirectionsOutput = {
      directions: [
        tooSimilar.directions[0]!,
        {
          directionId: 'd2', formatId: 'custom', title: 'High-Impact Logo Teaser', concept: 'Fast opener with title card',
          intendedAudience: 'Fans', emotionalTone: 'Energetic', openingHook: '4K logo reveal', pacingStrategy: 'Fast 1.5s cuts',
          audioStrategy: 'music_first', typographyPlan: 'Bold minimal title', rationale: 'r',
          evidenceAssetIds: ['asset_land', 'asset_port'], estimatedDurationUs: 8_000_000, confidence: 0.85
        }
      ],
      warnings: []
    }
    expect(validateCreativeDirections(distinct, { understanding: nonGymUnd }).valid).toBe(true)

    // Transition-aware duration: two 2s shots with 0.5s crossfade => 3.5s (not 4.0s!)
    const durUs = estimateCreativePlanDurationUs([
      {
        shotId: 's1', assetId: 'asset_land', sceneId: null, sourceStartUs: 0, sourceEndUs: 2_000_000,
        role: 'hook', playbackRate: 1, rationale: 'r', evidenceRefs: ['asset_land'],
        recommendedEffects: [], requestedCapabilities: [], confidence: 0.9
      },
      {
        shotId: 's2', assetId: 'asset_port', sceneId: null, sourceStartUs: 0, sourceEndUs: 2_000_000,
        role: 'outro', playbackRate: 1, rationale: 'r', evidenceRefs: ['asset_port'],
        recommendedEffects: [
          { toolId: 'transition.fade', params: { kind: 0, durationUs: 500_000, audioCrossfade: 1 }, rationale: 'xfade' }
        ],
        requestedCapabilities: [], confidence: 0.9
      }
    ])
    expect(durUs).toBe(3_500_000)
  })
})

describe('Framing Guard — Portrait-to-Landscape & Close-Up Protection', () => {
  it('downgrades fill/zoom on portrait-in-landscape & close-ups while preserving fill on matching landscape', () => {
    expect(
      shouldPreserveFullFraming({
        sourceWidth: 1080, sourceHeight: 1920,
        targetWidth: 1920, targetHeight: 1080,
        shotType: 'closeup', requestedMode: 1, requestedZoom: 1.2
      }).preserve
    ).toBe(true)

    expect(
      shouldPreserveFullFraming({
        sourceWidth: 1920, sourceHeight: 1080,
        targetWidth: 1920, targetHeight: 1080,
        shotType: 'wide', requestedMode: 1, requestedZoom: 1.1
      }).preserve
    ).toBe(false)

    const project = makeProject(portraitMp4, landscapeMp4)
    const plan: CreativeEditPlan = {
      schemaVersion: 1,
      planId: 'cpl_frame_reg',
      projectId: project.id,
      mode: 'creative',
      selectedFormatId: 'custom',
      selectedDirectionId: null,
      assetIds: ['asset_port', 'asset_land'],
      customInstructions: '',
      planTitle: 'Mixed Orientation',
      creativeConcept: 'c',
      intendedAudience: 'a',
      emotionalTone: 't',
      openingHook: 'h',
      pacingStrategy: 'p',
      audioStrategy: 'ambient',
      rationale: 'r',
      confidence: 0.9,
      estimatedOutputDurationUs: 3_000_000,
      shotSelections: [
        {
          shotId: 's_port', assetId: 'asset_port', sceneId: null, sourceStartUs: 0, sourceEndUs: 1_500_000,
          role: 'hook', playbackRate: 1, rationale: 'portrait', evidenceRefs: ['asset_port'],
          recommendedEffects: [{ toolId: 'transform.crop_fit', params: { mode: 1, zoom: 1.2, panX: 0, panY: 0 }, rationale: 'crop' }],
          requestedCapabilities: [], confidence: 0.9
        },
        {
          shotId: 's_land', assetId: 'asset_land', sceneId: null, sourceStartUs: 0, sourceEndUs: 1_500_000,
          role: 'outro', playbackRate: 1, rationale: 'landscape', evidenceRefs: ['asset_land'],
          recommendedEffects: [{ toolId: 'transform.crop_fit', params: { mode: 1, zoom: 1.1, panX: 0, panY: 0 }, rationale: 'fill' }],
          requestedCapabilities: [], confidence: 0.9
        }
      ],
      textSuggestions: [],
      unsupportedCapabilityWarnings: [],
      warnings: [],
      provider: 'ollama',
      model: 'qwen3:4b',
      fallbackUsed: false,
      fallbackFrom: null,
      fallbackReason: null,
      projectFingerprint: FP,
      assetFingerprints: { asset_port: FP, asset_land: FP },
      generatedAt: new Date().toISOString()
    }

    const compiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FP,
      shotTypesByShotId: { s_port: 'closeup', s_land: 'wide' }
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const portClipId = compiled.draft.proposedClips[0]!.clipId
    const landClipId = compiled.draft.proposedClips[1]!.clipId
    expect(compiled.draft.proposedNextClipEffects[portClipId]?.[0]?.params).toEqual({ mode: 0, zoom: 1, panX: 0, panY: 0 })
    expect(compiled.draft.proposedNextClipEffects[landClipId]?.[0]?.params).toEqual({ mode: 1, zoom: 1.1, panX: 0, panY: 0 })
    expect(compiled.draft.executionReport.warnings.some((w) => w.includes('orientations differ'))).toBe(true)
  })

  it('renders mixed-orientation sequence preserving the full portrait top lime band (no crop!)', async () => {
    if (!hasFfmpeg) return
    const project = makeProject(portraitMp4, landscapeMp4)
    project.tracks[0]!.clips = [
      { id: 'c_port', assetId: 'asset_port', timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_500_000, playbackRate: 1 },
      { id: 'c_land', assetId: 'asset_land', timelineStartUs: 1_500_000, sourceStartUs: 0, sourceEndUs: 1_500_000, playbackRate: 1 }
    ]
    const outPath = path.join(tempDir, 'out_mixed_fit.mp4')
    const res = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
      void new ExportService()
        .startExport({
          project,
          settings: {
            outputPath: outPath, width: 640, height: 360, fpsNumerator: 30, fpsDenominator: 1,
            quality: 'fast', audioSampleRate: 48000, audioBitrateKbps: 128, overwriteConfirmed: true
          },
          clipEffectsByClipId: {
            c_port: [{ id: 'fx_fit', toolId: 'transform.crop_fit', enabled: true, params: { mode: 0, zoom: 1, panX: 0, panY: 0 } }]
          },
          onProgress: () => undefined,
          onCompleted: (ev) => resolve({ status: ev.status, error: ev.error })
        })
        .catch(reject)
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    // Center top of pillarboxed portrait frame (320, 20) MUST still be LIME (not cropped off!)
    const [r, g, b] = sampleRawRgbPixel(outPath, 0.5, 320, 20, 640)
    expect(g).toBeGreaterThan(150)
    expect(r).toBeLessThan(80)
    expect(b).toBeLessThan(80)
    // Landscape second clip fills full corner (20, 20) with RED
    const [lr, , lb] = sampleRawRgbPixel(outPath, 2.0, 20, 20, 640)
    expect(lr).toBeGreaterThan(150)
    expect(lb).toBeLessThan(80)
  }, 30_000)

  it('chains concat followed by xfade across mixed-FPS clips without timebase mismatch error', async () => {
    if (!hasFfmpeg) return
    // Create a 60fps clip to mix with 30fps clip before xfade (reproduces real GTA 6 v3 failure!)
    const clip60 = path.join(tempDir, 'clip_60fps.mp4')
    runFfmpeg([
      '-f', 'lavfi', '-i', 'color=c=purple:s=320x180:r=60:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=1.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
      '-c:a', 'aac', '-b:a', '128k',
      clip60
    ])
    const p = makeProject(clip60, landscapeMp4)
    p.assets[0]!.width = 320
    p.assets[0]!.height = 180
    p.assets[0]!.fpsNumerator = 60
    p.assets[0]!.durationUs = 1_500_000
    p.tracks[0]!.clips = [
      { id: 'c1', assetId: 'asset_port', timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 1 },
      { id: 'c2', assetId: 'asset_land', timelineStartUs: 1_000_000, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 1 },
      { id: 'c3', assetId: 'asset_land', timelineStartUs: 2_000_000, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 1 }
    ]
    const outPath = path.join(tempDir, 'out_concat_then_xfade.mp4')
    const res = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
      void new ExportService()
        .startExport({
          project: p,
          settings: {
            outputPath: outPath, width: 320, height: 180, fpsNumerator: 30, fpsDenominator: 1,
            quality: 'fast', audioSampleRate: 48000, audioBitrateKbps: 128, overwriteConfirmed: true
          },
          clipEffectsByClipId: {
            c3: [{ id: 'fx_xf3', toolId: 'transition.fade', enabled: true, params: { kind: 0, durationUs: 400_000, audioCrossfade: 0 } }]
          },
          onProgress: () => undefined,
          onCompleted: (ev) => resolve({ status: ev.status, error: ev.error })
        })
        .catch(reject)
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')
  }, 30_000)
})

describe('Audio Loudness — Optional Two-Pass EBU R128 loudnorm', () => {
  it('skips near-silence safely and builds strictly numeric linear loudnorm filter', () => {
    expect(parseLoudnormJson('no json')).toBeNull()
    expect(parseLoudnormJson('{"input_i":"-inf","input_tp":"-inf","input_lra":"0.0","input_thresh":"-70.0","target_offset":"0.0"}')).toBeNull()
    expect(parseLoudnormJson('{"input_i":"-68.0","input_tp":"-50.0","input_lra":"1.0","input_thresh":"-78.0","target_offset":"0.0"}')).toBeNull()
    const valid = parseLoudnormJson('{"input_i":"-34.2","input_tp":"-14.3","input_lra":"5.1","input_thresh":"-44.0","target_offset":"1.2"}')
    expect(valid).not.toBeNull()
    const filt = buildMeasuredLoudnormFilter(valid)
    expect(filt).toContain('measured_I=-34.20')
    expect(filt).toContain('linear=true')
  })

  it('normalizes quiet, normal, and loud real FFmpeg clips cleanly without amplifying silence or clipping', async () => {
    if (!hasFfmpeg) return
    const runNorm = async (src: string, outName: string, normalize: boolean) => {
      const p = makeProject(src, landscapeMp4)
      p.assets[0]!.width = 320
      p.assets[0]!.height = 180
      p.tracks[0]!.clips = [
        { id: 'c_aud', assetId: 'asset_port', timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_500_000, playbackRate: 1 }
      ]
      const outPath = path.join(tempDir, outName)
      const res = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
        void new ExportService()
          .startExport({
            project: p,
            settings: {
              outputPath: outPath, width: 320, height: 180, fpsNumerator: 30, fpsDenominator: 1,
              quality: 'fast', audioSampleRate: 48000, audioBitrateKbps: 128, overwriteConfirmed: true,
              normalizeLoudness: normalize
            },
            onProgress: () => undefined,
            onCompleted: (ev) => resolve({ status: ev.status, error: ev.error })
          })
          .catch(reject)
      })
      expect(res.error).toBeNull()
      expect(res.status).toBe('completed')
      return measureVolumeDb(outPath)
    }

    const quietRaw = measureVolumeDb(quietMp4)
    const quietNorm = await runNorm(quietMp4, 'norm_quiet.mp4', true)
    expect(quietNorm.meanDb).toBeGreaterThan(quietRaw.meanDb + 8) // meaningfully louder!
    expect(quietNorm.maxDb).toBeLessThanOrEqual(0.1) // zero clipping

    const normalNorm = await runNorm(normalMp4, 'norm_normal.mp4', true)
    expect(normalNorm.meanDb).toBeGreaterThan(-20)
    expect(normalNorm.maxDb).toBeLessThanOrEqual(0.1)

    const loudRaw = measureVolumeDb(loudMp4)
    const loudNorm = await runNorm(loudMp4, 'norm_loud.mp4', true)
    expect(loudNorm.meanDb).toBeLessThan(loudRaw.meanDb - 4) // tamed down safely!
    expect(loudNorm.maxDb).toBeLessThanOrEqual(0.1)

    const silentNorm = await runNorm(silentMp4, 'norm_silent.mp4', true)
    expect(silentNorm.meanDb).toBeLessThan(-60) // silence NOT amplified!
  }, 60_000)

  it('enforces duration/pacing consistency, transition adjacency, story-role ordering, and disjoint asset coverage', () => {
    const shots = [
      {
        shotId: 'hook_01',
        assetId: 'asset_port',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 4_883_333,
        role: 'hook' as const,
        playbackRate: 1,
        rationale: 'Opening logo card. Fits 0.5s hook duration.',
        evidenceRefs: ['logo'],
        recommendedEffects: [
          { toolId: 'transition.fade', params: { kind: 0, durationUs: 500_000, audioCrossfade: 0 }, rationale: 'Invalid opening crossfade' }
        ],
        requestedCapabilities: [],
        confidence: 0.9
      },
      {
        shotId: 'setup_01',
        assetId: 'asset_land',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 4_000_000,
        role: 'hook' as const, // duplicate hook!
        playbackRate: 1,
        rationale: 'Second shot establishing context.',
        evidenceRefs: ['ctx'],
        recommendedEffects: [],
        requestedCapabilities: [],
        confidence: 0.9
      },
      {
        shotId: 'peak_01',
        assetId: 'asset_land',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 3_000_000,
        role: 'climax' as const,
        playbackRate: 1,
        rationale: 'Peak moment.',
        evidenceRefs: ['pk'],
        recommendedEffects: [
          { toolId: 'transition.fade', params: { kind: 0, durationUs: 500_000, audioCrossfade: 0 }, rationale: 'Crossfade between logo reveal and doorway scene' }
        ],
        requestedCapabilities: [],
        confidence: 0.9
      },
      {
        shotId: 'end_01',
        assetId: 'asset_land',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 2_000_000,
        role: 'climax' as const, // trailing duplicate peak on non-montage!
        playbackRate: 1,
        rationale: 'Ending moment.',
        evidenceRefs: ['end'],
        recommendedEffects: [],
        requestedCapabilities: [],
        confidence: 0.9
      }
    ]

    const durCheck = validatePacingDurationConsistency({
      pacingStrategy: 'Quick hook (0.5s) -> setup (1.5s) -> peak (1.0s) -> ending (0.5s)',
      shotSelections: shots
    })
    expect(durCheck.errors.some((e) => e.includes('hook_01') && e.includes('0.50s') && e.includes('4.88s'))).toBe(true)
    expect(durCheck.warnings.some((w) => w.includes('pacingStrategy'))).toBe(true)

    const trCheck = validateTransitionAdjacency(shots)
    expect(trCheck.errors.some((e) => e.includes('hook_01') && e.includes('no preceding clip'))).toBe(true)
    expect(trCheck.errors.some((e) => e.includes('logo') && e.includes('setup_01') && e.includes('peak_01'))).toBe(true)

    const roleCheck = validateStoryRoleOrdering(shots, 'custom')
    expect(roleCheck.errors.some((e) => e.includes('repeats role "hook"'))).toBe(true)
    expect(roleCheck.errors.some((e) => e.includes('Duplicate "peak" role on the final shot'))).toBe(true)

    // Clean sequence passes ALL deterministic checks!
    const cleanShots = [
      { ...shots[0]!, rationale: 'Opening card (4.88s).', recommendedEffects: [] },
      { ...shots[1]!, role: 'setup' as const },
      {
        ...shots[2]!,
        role: 'peak' as const,
        recommendedEffects: [
          { toolId: 'transition.fade', params: { kind: 0, durationUs: 500_000, audioCrossfade: 0 }, rationale: 'Crossfade from setup_01 to peak_01' }
        ]
      },
      { ...shots[3]!, role: 'ending' as const }
    ]
    expect(validatePacingDurationConsistency({ pacingStrategy: '4 shots', shotSelections: cleanShots }).errors).toEqual([])
    expect(validateTransitionAdjacency(cleanShots).errors).toEqual([])
    expect(validateStoryRoleOrdering(cleanShots, 'custom').errors).toEqual([])
    // Repeated peaks are legitimately allowed in workout_montage when not trailing ending issue
    expect(
      validateStoryRoleOrdering(
        [
          { shotId: 's1', role: 'hook' },
          { shotId: 's2', role: 'peak' },
          { shotId: 's3', role: 'peak' }
        ],
        'workout_montage'
      ).errors
    ).toEqual([])
    expect(
      buildDeterministicPacingSummary(cleanShots)
    ).toContain('13.38s') // 4.883 + 4.0 + 3.0 + 2.0 - 0.5 = 13.383s
    expect(buildDeterministicRoleSummary(cleanShots)).toBe(
      '#1 hook (hook_01) → #2 setup (setup_01) → #3 peak (peak_01) → #4 ending (end_01)'
    )
    const adj = describeTransitionAdjacency(cleanShots)
    expect(adj).toHaveLength(1)
    expect(adj[0]?.fromShotId).toBe('setup_01')
    expect(adj[0]?.shotId).toBe('peak_01')

    // Disjoint asset coverage distinguishes single_opening_shot vs multi_shot vs excluded
    const coverage = computeAssetCoverageReport(
      [
        { assetId: 'asset_port', assetFileName: 'logo.mp4' },
        { assetId: 'asset_land', assetFileName: 'main.mp4' },
        { assetId: 'asset_unused', assetFileName: 'unused.mp4' }
      ],
      cleanShots,
      ['Excluded asset_unused: blurry footage', 'Excluded asset_land sc_0002: filler']
    )
    expect(coverage.find((c) => c.assetId === 'asset_port')?.usageKind).toBe('single_opening_shot')
    expect(coverage.find((c) => c.assetId === 'asset_land')?.usageKind).toBe('multi_shot')
    expect(coverage.find((c) => c.assetId === 'asset_unused')?.usageKind).toBe('excluded')
    expect(coverage.find((c) => c.assetId === 'asset_unused')?.reason).toBe('Excluded asset_unused: blurry footage')
  })

  it('rejects contradictory whole-asset exclusion warnings in semantic validation and filters them in compiled drafts', () => {
    const project = makeProject(portraitMp4, landscapeMp4)
    const understanding = makeUnderstanding(false)
    const basePlanOut: AiCreativePlanOutput = {
      selectedFormatId: 'custom',
      planTitle: 'Two Clip Edit',
      creativeConcept: 'Logo opener into main scene',
      intendedAudience: 'General',
      emotionalTone: 'Crisp',
      openingHook: 'Logo card',
      pacingStrategy: '2 shots',
      audioStrategy: 'ambient',
      rationale: 'Both clips used.',
      confidence: 0.9,
      shotSelections: [
        {
          shotId: 's1', assetId: 'asset_port', sceneId: null, sourceStartUs: 0, sourceEndUs: 2_000_000,
          role: 'hook', playbackRate: 1, rationale: 'Opener (2.0s)', evidenceRefs: ['asset_port'],
          recommendedEffects: [], requestedCapabilities: [], confidence: 0.9
        },
        {
          shotId: 's2', assetId: 'asset_land', sceneId: null, sourceStartUs: 0, sourceEndUs: 2_000_000,
          role: 'ending', playbackRate: 1, rationale: 'Main payoff (2.0s)', evidenceRefs: ['asset_land'],
          recommendedEffects: [
            { toolId: 'transition.fade', params: { kind: 0, durationUs: 500_000, audioCrossfade: 0 }, rationale: 'Crossfade s1 to s2' }
          ],
          requestedCapabilities: [], confidence: 0.9
        }
      ],
      textSuggestions: [],
      requestedUnsupportedCapabilities: [],
      warnings: [
        'Excluded asset_port: Used only for logo reveal', // CONTRADICTORY whole-asset warning!
        'Excluded asset_land sc_0002: filler shot' // Scene-scoped warning is allowed!
      ]
    }
    const sem = validateCreativeEditPlanSemantics(basePlanOut, { project, understanding })
    expect(sem.valid).toBe(false)
    expect(sem.errors.some((e) => e.includes('asset_port') && e.includes('included'))).toBe(true)

    // Even when compiling a legacy pre-saved plan with that warning, compiled report NEVER keeps it as an exclusion
    const legacyPlan: CreativeEditPlan = {
      schemaVersion: 1,
      planId: 'cpl_legacy_check',
      projectId: project.id,
      mode: 'auto',
      selectedFormatId: 'custom',
      selectedDirectionId: null,
      assetIds: ['asset_port', 'asset_land'],
      customInstructions: '',
      planTitle: basePlanOut.planTitle,
      creativeConcept: basePlanOut.creativeConcept,
      intendedAudience: basePlanOut.intendedAudience,
      emotionalTone: basePlanOut.emotionalTone,
      openingHook: basePlanOut.openingHook,
      pacingStrategy: basePlanOut.pacingStrategy,
      audioStrategy: basePlanOut.audioStrategy,
      rationale: basePlanOut.rationale,
      confidence: 0.9,
      estimatedOutputDurationUs: 3_500_000,
      shotSelections: basePlanOut.shotSelections,
      textSuggestions: [],
      unsupportedCapabilityWarnings: [],
      warnings: basePlanOut.warnings,
      provider: 'ollama',
      model: 'qwen3:4b',
      fallbackUsed: false,
      fallbackFrom: null,
      fallbackReason: null,
      projectFingerprint: FP,
      assetFingerprints: { asset_port: FP, asset_land: FP },
      generatedAt: new Date().toISOString()
    }
    const compiled = compileCreativeEditPlanToDraft({
      plan: legacyPlan,
      project,
      currentProjectFingerprint: FP
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    // 29.97fps frame-snapped clips: each 2.0s clip snaps slightly under 2_000_000us
    const rawTotal = compiled.draft.executionReport.rawSequenceDurationUs!
    expect(Math.abs(rawTotal - 4_000_000)).toBeLessThan(1_000)
    expect(compiled.draft.executionReport.totalTransitionOverlapUs).toBe(500_000)
    expect(compiled.draft.executionReport.totalOutputDurationUs).toBe(rawTotal - 500_000)
    expect(compiled.draft.executionReport.includedAssetIds).toEqual(['asset_port', 'asset_land'])
    expect(compiled.draft.executionReport.excludedAssetIds).toEqual([])
    expect(compiled.draft.executionReport.warnings.some((w) => w.startsWith('Excluded asset_port:'))).toBe(false)
    expect(compiled.draft.executionReport.warnings.some((w) => w.includes('sc_0002'))).toBe(true)
    expect(compiled.draft.executionReport.transitions?.[0]?.fromShotId).toBe('s1')
    expect(compiled.draft.executionReport.transitions?.[0]?.shotId).toBe('s2')
    expect(compiled.draft.executionReport.pacingSummary).toContain('3.50s')
    expect(compiled.draft.executionReport.roleSummary).toBe('#1 hook (s1) → #2 ending (s2)')
    expect(compiled.draft.executionReport.consistencyChecks?.valid).toBe(true)
  })
})
