import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  buildFfmpegArgs,
  compileRenderPlan,
  mapClipBoundOverlaysForRender,
  type ExportSettings
} from '@shared/export'
import {
  compilePreviewTransformStyle,
  compilePreviewAudioGain,
  getRequiredFfmpegFilters
} from '@shared/effectStack'
import {
  evaluateTextOverlayPreviewOpacity,
  generateAssSubtitleDocument,
  sanitizeAssText,
  type TextOverlay
} from '@shared/textOverlays'
import { finishSkillShots } from '@shared/editorialKnowledge'
import { buildModeInstructions } from '@shared/studioModes'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import { computeProjectRevision } from '@shared/timelineDraft'
import type { AssetFootageUnderstanding } from '@shared/footageUnderstanding'
import type { CreativeEditPlan } from '@shared/creativeEditPlan'
import type { ClipEffectsMap } from '@shared/editingTools'
import type { MediaAsset, Project } from '@shared/project'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ExportService } from '../src/main/services/exportService'
import { EditingToolsStore } from '../src/main/services/editingToolsStore'
import {
  applyCreativeTimelineDraft,
  resetAppliedDraftsForTest
} from '../src/renderer/src/lib/autoEditActions'
import { useProjectStore } from '../src/renderer/src/store/projectStore'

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

function sampleRawRgbPixel(filePath: string, timeSec: number, x: number, y: number, w: number, _h: number): [number, number, number] {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      timeSec.toFixed(3),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-'
    ],
    { shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
  )
  if (res.status !== 0 || !res.stdout) {
    throw new Error(`Failed sampling pixel from ${filePath}: ${res.stderr?.toString() ?? ''}`)
  }
  const buf = res.stdout as Buffer
  const offset = (y * w + x) * 3
  return [buf[offset] ?? 0, buf[offset + 1] ?? 0, buf[offset + 2] ?? 0]
}

function sampleFrameMeanRgb(filePath: string, timeSec: number): [number, number, number] {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      timeSec.toFixed(3),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=16:16',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-'
    ],
    { shell: false, windowsHide: true, maxBuffer: 1024 * 1024 }
  )
  if (res.status !== 0 || !res.stdout) {
    throw new Error(`Failed sampling frame from ${filePath}`)
  }
  const buf = res.stdout as Buffer
  let r = 0
  let g = 0
  let b = 0
  const count = Math.floor(buf.length / 3)
  for (let i = 0; i < count; i += 1) {
    r += buf[i * 3]!
    g += buf[i * 3 + 1]!
    b += buf[i * 3 + 2]!
  }
  return [r / count, g / count, b / count]
}

let tempDir = ''
let redClipPath = ''
let blueClipPath = ''
let audioTonePath = ''
let hasFfmpeg = false
let exportCaps: Awaited<ReturnType<ExportService['checkCapabilities']>> | null = null

const FINGERPRINT_A = 'a'.repeat(64)
const FINGERPRINT_B = 'b'.repeat(64)

function makeMockAssetUnderstanding(
  assetId: string,
  fileName: string,
  gymContentDetected: boolean | null
): AssetFootageUnderstanding {
  return {
    schemaVersion: 1,
    aggregatorVersion: '1.0.0',
    projectId: 'proj_m195_test',
    assetId,
    assetFileName: fileName,
    assetFingerprint: 'a'.repeat(64),
    datasetFingerprint: 'a'.repeat(64),
    sourceAvailable: true,
    computedAt: new Date().toISOString(),
    fromCache: false,
    metadata: null,
    statuses: {
      scenes: 'completed',
      visual: 'completed',
      sceneUnderstanding: 'completed',
      speech: 'not_started',
      audio: 'not_started'
    },
    sourceDurationUs: 3_000_000,
    gymContentDetected,
    gymConfidence: gymContentDetected === null ? null : 0.9,
    speechCoverageRatio: 0,
    audioMetrics: null,
    sceneBoundaries: [{ sceneId: 'sc_0001', startUs: 0, endUs: 3_000_000 }],
    segments: [
      {
        segmentId: `${assetId}_seg_0001`,
        assetId,
        sceneId: 'sc_0001',
        startUs: 0,
        endUs: 3_000_000,
        durationUs: 3_000_000,
        shotType: 'medium',
        contextCategories: gymContentDetected ? ['workout_activity'] : ['non_gym'],
        description: gymContentDetected ? 'Gym dumbbell exercise' : 'Gameplay video clip',
        mergedDescriptions: [gymContentDetected ? 'Gym dumbbell exercise' : 'Gameplay video clip'],
        actionMoment: gymContentDetected ? 'workout set' : 'gameplay',
        labels: gymContentDetected ? ['dumbbell'] : ['gameplay'],
        isGymContent: gymContentDetected,
        confidence: 0.9,
        uncertain: false,
        uncertaintyReasons: [],
        mergedObservationIds: ['obs_1'],
        sourceFrameRefs: [],
        representativeDhash: null,
        observedFacts: null,
        modelInterpretation: null,
        speechSegments: [],
        hasSpeech: false,
        audioProfile: {
          hasAudio: false,
          silenceOverlapRatio: 0,
          lowVolumeOverlapRatio: 0,
          usefulAudio: false,
          clippingDetected: false,
          integratedLufs: null,
          rmsLevelDb: null
        },
        repetitive: false,
        repetitiveGroupId: null,
        qualityScores: {
          framingScore: 0.85,
          sharpnessScore: 0.85,
          exposureScore: 0.8,
          confidenceScore: 0.9,
          actionOrContextBonus: gymContentDetected ? 0.1 : 0,
          speechAudioBonus: 0,
          repetitionPenalty: 0,
          uncertaintyPenalty: 0,
          compositeScore: 0.85
        },
        summaryLine: 'Summary'
      }
    ],
    warnings: [],
    assetSummary: 'Summary'
  }
}

function makeFixtureProject(assets: MediaAsset[], tracks?: Project['tracks']): Project {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    id: 'proj_m195_test',
    name: 'M19.5 Test Project',
    createdAt: now,
    updatedAt: now,
    settings: {
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1,
      audioSampleRate: 48000
    },
    assets,
    tracks: tracks ?? [
      { id: 'trk_v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] },
      { id: 'trk_v2', type: 'video', name: 'Video 2', order: 1, muted: false, hidden: false, clips: [] },
      { id: 'trk_a1', type: 'audio', name: 'Audio 1', order: 2, muted: false, hidden: false, clips: [] }
    ]
  }
}

function makeAssets(): [MediaAsset, MediaAsset, MediaAsset] {
  return [
    {
      id: 'asset_a',
      path: redClipPath || 'C:\\fixtures\\a.mp4',
      mediaType: 'video',
      durationUs: 3_000_000,
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000
    },
    {
      id: 'asset_b',
      path: blueClipPath || 'C:\\fixtures\\b.mp4',
      mediaType: 'video',
      durationUs: 3_000_000,
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000
    },
    {
      id: 'asset_audio',
      path: audioTonePath || 'C:\\fixtures\\tone.m4a',
      mediaType: 'audio',
      durationUs: 3_000_000,
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000
    }
  ]
}

function makeCreativePlan(overrides?: Partial<CreativeEditPlan>): CreativeEditPlan {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    planId: 'cpl_m195_01',
    projectId: 'proj_m195_test',
    mode: 'auto',
    selectedFormatId: 'workout_montage',
    selectedDirectionId: null,
    assetIds: ['asset_a', 'asset_b'],
    customInstructions: '',
    planTitle: 'M19.5 Multi-Asset Montage',
    creativeConcept: 'High-energy multi-clip test sequence.',
    intendedAudience: 'Test verification',
    emotionalTone: 'Energetic',
    openingHook: 'Fast red opener',
    pacingStrategy: 'Consecutive tight cuts',
    audioStrategy: 'music_first',
    rationale: 'Multi-asset compilation test.',
    confidence: 0.9,
    estimatedOutputDurationUs: 4_000_000,
    shotSelections: [
      {
        shotId: 'shot_hook',
        assetId: 'asset_a',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 2_000_000,
        role: 'hook',
        playbackRate: 1,
        rationale: 'Opening shot from asset A',
        evidenceRefs: ['asset_a'],
        recommendedEffects: [
          {
            toolId: 'color.grade',
            params: { temperature: 0.25, tint: 0, vignette: 0.3, sharpen: 0.2 },
            rationale: 'Warm punchy hook look'
          },
          {
            toolId: 'fake.unregistered_effect',
            params: { magic: 1 },
            rationale: 'Should be skipped with honest warning'
          }
        ],
        requestedCapabilities: [],
        confidence: 0.9
      },
      {
        shotId: 'shot_body',
        assetId: 'asset_b',
        sceneId: null,
        sourceStartUs: 500_000,
        sourceEndUs: 2_500_000,
        role: 'body',
        playbackRate: 0.5,
        rationale: 'Slow-mo body shot from asset B',
        evidenceRefs: ['asset_b'],
        recommendedEffects: [
          {
            toolId: 'transform.crop_fit',
            params: { mode: 1, zoom: 1.1, panX: 0, panY: 0 },
            rationale: 'Fill frame crop'
          }
        ],
        requestedCapabilities: [],
        confidence: 0.85
      }
    ],
    textSuggestions: [
      {
        textId: 'txt_quote_1',
        startUs: 100_000,
        endUs: 1_800_000,
        kind: 'quote',
        text: 'Discipline > Motivation — शक्ति {test} \\ $(nope)',
        rationale: 'Motivational opener quote'
      }
    ],
    unsupportedCapabilityWarnings: [],
    warnings: [],
    provider: 'ollama',
    model: 'qwen3:4b',
    fallbackUsed: false,
    fallbackFrom: null,
    fallbackReason: null,
    projectFingerprint: FINGERPRINT_A,
    assetFingerprints: {
      asset_a: FINGERPRINT_A,
      asset_b: FINGERPRINT_B
    },
    generatedAt: now,
    ...overrides
  }
}

beforeAll(async () => {
  const probe = spawnSync('ffmpeg', ['-version'], { shell: false, windowsHide: true })
  hasFfmpeg = probe.status === 0
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m195-'))
  if (!hasFfmpeg) return

  exportCaps = await new ExportService().checkCapabilities()

  redClipPath = path.join(tempDir, 'asset_a_red.mp4')
  blueClipPath = path.join(tempDir, 'asset_b_blue.mp4')
  audioTonePath = path.join(tempDir, 'tone_440.m4a')

  // Generate 3s 640x360 30fps red/white-grid video with 440Hz audio
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
    '-vf', 'drawgrid=w=80:h=60:t=2:c=white@0.8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    redClipPath
  ])

  // Generate 3s 640x360 30fps blue/yellow-box video with 880Hz audio
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=3',
    '-vf', 'drawbox=x=200:y=100:w=240:h=160:color=yellow@1:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    blueClipPath
  ])

  // Generate 3s separate audio tone
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=3',
    '-c:a', 'aac', '-b:a', '128k',
    audioTonePath
  ])
}, 60_000)

afterAll(async () => {
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
})

beforeEach(() => {
  resetAppliedDraftsForTest()
  useProjectStore.getState().clearActiveProject()
})

describe('M19.5 — Multi-Asset Deterministic Compiler & Atomic Undo/Redo', () => {
  it('compiles multi-asset plan deterministically with frame alignment, effects, overlays, and honest skipped-tool warnings', () => {
    const [a, b, aud] = makeAssets()
    const project = makeFixtureProject([a, b, aud], [
      { id: 'trk_v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] },
      {
        id: 'trk_a1',
        type: 'audio',
        name: 'Audio 1',
        order: 1,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'existing_aud_1',
            assetId: aud.id,
            timelineStartUs: 0,
            sourceStartUs: 0,
            sourceEndUs: 1_000_000,
            playbackRate: 1
          }
        ]
      }
    ])
    const plan = makeCreativePlan()

    const r1 = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FINGERPRINT_A,
      placementMode: 'append'
    })
    const r2 = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FINGERPRINT_A,
      placementMode: 'append'
    })

    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    if (!r1.ok || !r2.ok) return

    // Strict determinism
    expect(r1.draft.draftId).toBe(r2.draft.draftId)
    expect(r1.draft.proposedClips).toEqual(r2.draft.proposedClips)
    expect(r1.draft.proposedNextClipEffects).toEqual(r2.draft.proposedNextClipEffects)
    expect(r1.draft.proposedTextOverlays).toEqual(r2.draft.proposedTextOverlays)

    // Multi-asset & roles
    expect(r1.draft.executionReport.appliedClipCount).toBe(2)
    expect(r1.draft.executionReport.assetCount).toBe(2)
    expect(r1.draft.executionReport.preservedUnrelatedClipCount).toBe(1) // existing audio clip kept
    expect(r1.draft.proposedClips[0]?.assetId).toBe('asset_a')
    expect(r1.draft.proposedClips[0]?.role).toBe('hook')
    expect(r1.draft.proposedClips[1]?.assetId).toBe('asset_b')
    expect(r1.draft.proposedClips[1]?.playbackRate).toBe(0.5)
    // Contiguous frame-aligned timing (second clip starts exactly where first clip ends)
    expect(r1.draft.proposedClips[1]?.timelineStartUs).toBe(r1.draft.proposedClips[0]?.timelineEndUs)

    // Valid M18 effects attached, unregistered tool skipped with warning
    expect(r1.draft.executionReport.attachedEffectCount).toBe(2)
    expect(r1.draft.executionReport.skippedEffectCount).toBe(1)
    expect(r1.draft.executionReport.skippedEffects[0]?.toolId).toBe('fake.unregistered_effect')
    expect(r1.draft.executionReport.textOverlayCount).toBe(1)
  })

  it('rejects stale fingerprint plans and out-of-range source intervals', () => {
    const [a, b] = makeAssets()
    const project = makeFixtureProject([a, b])

    const stale = compileCreativeEditPlanToDraft({
      plan: makeCreativePlan(),
      project,
      currentProjectFingerprint: FINGERPRINT_B
    })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.code).toBe('STALE_PLAN')

    const outOfRange = compileCreativeEditPlanToDraft({
      plan: makeCreativePlan({
        shotSelections: [
          {
            shotId: 'shot_bad',
            assetId: 'asset_a',
            sceneId: null,
            sourceStartUs: 0,
            sourceEndUs: 9_000_000, // exceeds 3s asset_a
            role: 'hook',
            playbackRate: 1,
            rationale: 'Too long',
            evidenceRefs: [],
            recommendedEffects: [],
            requestedCapabilities: [],
            confidence: 0.5
          }
        ]
      }),
      project,
      currentProjectFingerprint: FINGERPRINT_A
    })
    expect(outOfRange.ok).toBe(false)
    if (!outOfRange.ok) expect(outOfRange.code).toBe('INVALID_PLAN')
  })

  it('applies clips, effects, and overlays in ONE atomic undo step, blocks duplicates, and rolls back on failure', async () => {
    const [a, b] = makeAssets()
    const project = makeFixtureProject([a, b])
    useProjectStore.getState().setLoadedProject(project, 'C:\\test\\proj.reelx.json')

    const compiled = compileCreativeEditPlanToDraft({
      plan: makeCreativePlan(),
      project,
      currentProjectFingerprint: FINGERPRINT_A,
      placementMode: 'append'
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    // Simulate mid-apply exception and verify FULL rollback
    const failRes = await applyCreativeTimelineDraft(compiled.draft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } }),
      afterCommitHook: () => {
        throw new Error('simulated post-commit failure')
      }
    })
    expect(failRes.ok).toBe(false)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(0)
    expect(Object.keys(useProjectStore.getState().clipEffects)).toHaveLength(0)
    expect(useProjectStore.getState().textOverlays).toHaveLength(0)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    // Real apply succeeds
    const applyRes = await applyCreativeTimelineDraft(compiled.draft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(applyRes.ok).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(2)
    expect(Object.keys(useProjectStore.getState().clipEffects)).toHaveLength(2)
    expect(useProjectStore.getState().textOverlays).toHaveLength(1)
    expect(useProjectStore.getState().undoStack).toHaveLength(1)

    // Duplicate apply rejected
    const dupRes = await applyCreativeTimelineDraft(compiled.draft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(dupRes.ok).toBe(false)
    if (!dupRes.ok) expect(dupRes.code).toBe('ALREADY_APPLIED')

    // Single Undo step restores ALL three cleanly
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(0)
    expect(Object.keys(useProjectStore.getState().clipEffects)).toHaveLength(0)
    expect(useProjectStore.getState().textOverlays).toHaveLength(0)

    // Single Redo step restores ALL three cleanly
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(2)
    expect(Object.keys(useProjectStore.getState().clipEffects)).toHaveLength(2)
    expect(useProjectStore.getState().textOverlays).toHaveLength(1)

    // Stale revision rejected
    const staleDraft = {
      ...compiled.draft,
      draftId: 'ctd_different_id',
      projectRevision: computeProjectRevision(project) // old empty project rev != current 2-clip rev
    }
    const staleRes = await applyCreativeTimelineDraft(staleDraft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(staleRes.ok).toBe(false)
    if (!staleRes.ok) expect(staleRes.code).toBe('STALE_PROJECT')
  })

  it('persists textOverlays in EditingToolsStore without breaking legacy sidecar files', async () => {
    const storeFile = path.join(tempDir, 'editing-tools-legacy.json')
    // Seed legacy M18 file WITHOUT `textOverlays` field
    await fs.writeFile(
      storeFile,
      JSON.stringify({
        schemaVersion: 1,
        projects: {
          proj_legacy: {
            clipEffects: {}
          }
        },
        presets: []
      }),
      'utf8'
    )

    const store = new EditingToolsStore(storeFile)
    expect(await store.getProjectTextOverlays('proj_legacy')).toEqual([])

    const overlay: TextOverlay = {
      id: 'ov_01',
      clipId: null,
      startUs: 0,
      endUs: 2_000_000,
      kind: 'quote',
      text: 'No excuses — शक्ति',
      fontFamily: 'Arial',
      fontSize: 48,
      colorHex: '#FFFFFF',
      backgroundHex: '#000000',
      backgroundOpacity: 0.5,
      positionX: 0.5,
      positionY: 0.8,
      alignment: 'center',
      fadeInUs: 200_000,
      fadeOutUs: 200_000,
      enabled: true
    }
    await store.saveProjectTextOverlays({ projectId: 'proj_new', textOverlays: [overlay] })

    const reloaded = new EditingToolsStore(storeFile)
    expect(await reloaded.getProjectTextOverlays('proj_new')).toEqual([overlay])
    expect(await reloaded.getProjectTextOverlays('proj_legacy')).toEqual([])
  })

  it('sanitizes ASS override injection and evaluates preview opacity accurately', () => {
    const sanitized = sanitizeAssText('Hello {\\b1}world\\N$(rm -rf /)')
    expect(sanitized).not.toContain('{')
    expect(sanitized).not.toContain('}')
    expect(sanitized).not.toContain('\\N')

    const doc = generateAssSubtitleDocument(
      [
        {
          id: 'ov_utf8',
          clipId: null,
          startUs: 0,
          endUs: 2_000_000,
          kind: 'quote',
          text: 'Focus {\\pos(0,0)} शक्ति',
          fontFamily: 'Arial',
          fontSize: 42,
          colorHex: '#FFFFFF',
          backgroundHex: '#000000',
          backgroundOpacity: 0.5,
          positionX: 0.5,
          positionY: 0.5,
          alignment: 'center',
          fadeInUs: 200_000,
          fadeOutUs: 200_000,
          enabled: true
        }
      ],
      { width: 640, height: 360 }
    )
    expect(doc).toContain('PlayResX: 640')
    expect(doc).toContain('PlayResY: 360')
    expect(doc).toContain('शक्ति')
    expect(doc).not.toContain('{\\pos(0,0)}')

    const ov: TextOverlay = {
      id: 'ov_fade',
      clipId: null,
      startUs: 1_000_000,
      endUs: 3_000_000,
      kind: 'caption',
      text: 'Fade check',
      fontFamily: 'Arial',
      fontSize: 32,
      colorHex: '#FFFFFF',
      backgroundHex: null,
      backgroundOpacity: 0,
      positionX: 0.5,
      positionY: 0.85,
      alignment: 'center',
      fadeInUs: 500_000,
      fadeOutUs: 500_000,
      enabled: true
    }
    expect(evaluateTextOverlayPreviewOpacity(ov, 500_000)).toBe(0)
    expect(evaluateTextOverlayPreviewOpacity(ov, 1_250_000)).toBeCloseTo(0.5, 2)
    expect(evaluateTextOverlayPreviewOpacity(ov, 2_000_000)).toBe(1)
    expect(evaluateTextOverlayPreviewOpacity(ov, 2_750_000)).toBeCloseTo(0.5, 2)
    expect(evaluateTextOverlayPreviewOpacity(ov, 3_000_000)).toBe(0)
  })
})

describe('M19.5 — Real FFmpeg Renders & FFprobe Verification', () => {
  async function waitExport(
    service: ExportService,
    params: Parameters<ExportService['startExport']>[0] extends infer T
      ? Omit<T, 'onProgress' | 'onCompleted'>
      : never
  ) {
    return new Promise<{ status: string; outputPath: string; error: string | null }>((resolve, reject) => {
      void service
        .startExport({
          ...params,
          onProgress: () => undefined,
          onCompleted: (ev) => resolve({ status: ev.status, outputPath: ev.outputPath, error: ev.error })
        })
        .catch(reject)
    })
  }

  it('compiles real editable speech captions and a selected music bed, then renders the resulting project', async () => {
    if (!hasFfmpeg) return
    const project = makeFixtureProject(makeAssets())
    const a = makeMockAssetUnderstanding('asset_a', 'a.mp4', true)
    const b = makeMockAssetUnderstanding('asset_b', 'b.mp4', true)
    const speech = { segmentId: 'speech1', startUs: 700_000, endUs: 1_300_000,
      text: 'Keep moving', language: 'en' }
    a.segments[0]!.speechSegments = [speech, speech]
    a.segments[0]!.hasSpeech = true
    b.segments[0]!.speechSegments = [{ segmentId: 'speech2', startUs: 1_000_000, endUs: 1_500_000, text: 'आगे बढ़ो', language: 'hi' }]
    b.segments[0]!.hasSpeech = true
    const plan = makeCreativePlan({ textSuggestions: [] })
    // This test isolates finishing from editorial effect requests.
    plan.shotSelections.forEach((shot) => { shot.recommendedEffects = [] })
    const request = { plan, project, currentProjectFingerprint: FINGERPRINT_A,
      assetUnderstandingsByAssetId: { asset_a: a, asset_b: b },
      finishingOptions: { autoCaptions: true, musicAssetId: 'asset_audio' } }
    const result = compileCreativeEditPlanToDraft(request)
    if (!result.ok) throw new Error(result.errors.join('; '))
    const { draft } = result
    expect(compileCreativeEditPlanToDraft(request)).toEqual(result)
    expect(draft.executionReport.generatedCaptionCount).toBe(2)
    expect(draft.proposedTextOverlays.map((o) => o.text)).toEqual(['Keep moving', 'आगे बढ़ो'])
    expect(draft.proposedTextOverlays[0]!.startUs).toBe(700_000)
    // Expected timestamp uses the actual frame-aligned source and 0.5x clip rate.
    const second = draft.proposedClips[1]!
    expect(draft.proposedTextOverlays[1]!.startUs).toBe(second.timelineStartUs + Math.round((1_000_000 - second.sourceStartUs) / second.playbackRate))
    expect(draft.proposedTextOverlays[1]!.endUs).toBe(second.timelineStartUs + Math.round((1_500_000 - second.sourceStartUs) / second.playbackRate))
    const bed = draft.proposedNextTracks.find((t) => t.name === 'AI music bed')!
    expect(bed.clips[0]?.assetId).toBe('asset_audio')
    const fx = draft.proposedNextClipEffects[bed.clips[0]!.id]
    expect(compilePreviewAudioGain(fx, 1_000_000, 3_000_000).rawGain).toBeCloseTo(0.08)
    expect(compilePreviewAudioGain(fx, 2_000_000, 3_000_000).rawGain).toBeCloseTo(0.32)
    const out = path.join(tempDir, 'out_ai_finish.mp4')
    const edited = { ...project, tracks: draft.proposedNextTracks }
    const settings: ExportSettings = {
      outputPath: out, width: 640, height: 360, fpsNumerator: 30, fpsDenominator: 1,
      quality: 'fast', audioSampleRate: 48000, audioBitrateKbps: 128, overwriteConfirmed: true
    }
    const rp = compileRenderPlan(edited, settings)
    if (!rp.ok) throw new Error(rp.message)
    expect(rp.plan.audioSegments.some((seg) => seg.assetId === 'asset_audio')).toBe(true)
    const res = await waitExport(new ExportService(), { project: edited, settings,
      clipEffectsByClipId: draft.proposedNextClipEffects, textOverlays: draft.proposedTextOverlays })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')
    const meta = await analyzeMediaFile(out)
    expect(meta.audioCodec).toBeTruthy()
    expect(meta.durationUs).toBeGreaterThan(5_800_000)
  }, 30_000)

  it('renders editable user-selected sound accents and skill color finishing on hard cuts', async () => {
    if (!hasFfmpeg) return
    const accentPath = path.join(tempDir, 'accent.wav')
    runFfmpeg(['-f','lavfi','-i','sine=frequency=1300:sample_rate=48000:duration=0.4',accentPath])
    const accent = {...await analyzeMediaFile(accentPath), id:'asset_accent'}
    const project = makeFixtureProject([...makeAssets(),accent])
    const plan = makeCreativePlan({ textSuggestions: [], customInstructions: buildModeInstructions('creative', {
      instructions:'',contentType:'Vlog',creativeStyle:'Gym & Fitness',targetSeconds:'auto',speech:false,captions:false,trimSilence:true,grading:true,energy:'Dynamic'
    }) })
    plan.shotSelections = finishSkillShots(plan.shotSelections.map(shot=>({...shot,recommendedEffects:[]})), 'workout_montage', plan.customInstructions)
    const request = {plan,project,currentProjectFingerprint:FINGERPRINT_A,finishingOptions:{autoCaptions:false,musicAssetId:null,soundAccentAssetId:accent.id}}
    const result=compileCreativeEditPlanToDraft(request)
    if(!result.ok) throw new Error(result.errors.join('; '))
    const {draft}=result
    expect(draft.executionReport.soundAccentClipCount).toBe(1)
    const track=draft.proposedNextTracks.find(t=>t.name==='AI sound accents')!
    expect(track.clips[0]).toMatchObject({assetId:accent.id,timelineStartUs:draft.proposedClips[1]!.timelineStartUs})
    expect(draft.proposedNextClipEffects[track.clips[0]!.id]?.map(f=>f.toolId)).toEqual(['audio.gain','audio.fade'])
    expect(draft.proposedNextClipEffects[draft.proposedClips[0]!.clipId]?.[0]?.toolId).toBe('color.basic')
    const edited={...project,tracks:draft.proposedNextTracks}
    expect(compileCreativeEditPlanToDraft({...request,project:edited,placementMode:'replace_timeline'})).toMatchObject({ok:true,draft:{executionReport:{soundAccentClipCount:1}}})
    const out=path.join(tempDir,'out_skill_accent.mp4')
    const settings:ExportSettings={outputPath:out,width:640,height:360,fpsNumerator:30,fpsDenominator:1,quality:'fast',audioSampleRate:48000,audioBitrateKbps:128,overwriteConfirmed:true}
    const rp=compileRenderPlan(edited,settings)
    if(!rp.ok) throw new Error(rp.message)
    expect(rp.plan.audioSegments.some(seg=>seg.assetId===accent.id)).toBe(true)
    const res=await waitExport(new ExportService(),{project:edited,settings,clipEffectsByClipId:draft.proposedNextClipEffects})
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')
    expect((await analyzeMediaFile(out)).audioCodec).toBeTruthy()
  },30_000)

  it('exports automatic keyframed motion with mixed source FPS, slow motion, captions and beat-aligned audio', async () => {
    if (!hasFfmpeg) return
    const files = [path.join(tempDir,'motion_60.mp4'),path.join(tempDir,'motion_24.mp4')]
    for (const [i, fps] of [60,24].entries()) runFfmpeg([
      '-f','lavfi','-i',`color=blue:s=640x360:r=${fps}:d=3`,'-vf','drawbox=x=100:y=60:w=440:h=240:color=yellow@1:t=fill',
      '-c:v','libx264','-pix_fmt','yuv420p','-preset','ultrafast','-threads','2',files[i]!
    ])
    const musicPath=path.join(tempDir,'beat_test.wav')
    runFfmpeg(['-f','lavfi','-i','aevalsrc=0.02*sin(2*PI*170*t)+if(lt(mod(t+0.3\\,0.5)\\,0.04)\\,0.6*sin(2*PI*900*t)\\,0):s=16000:d=9',musicPath])
    const a={...await analyzeMediaFile(files[0]!),id:'asset_a'}
    const b={...await analyzeMediaFile(files[1]!),id:'asset_b'}
    const music={...await analyzeMediaFile(musicPath),id:'asset_music'}
    const project=makeFixtureProject([a,b,music])
    const aUnd=makeMockAssetUnderstanding(a.id,'a.mp4',false), bUnd=makeMockAssetUnderstanding(b.id,'b.mp4',false)
    // Validated visual observations in fixtures; the animation engine never infers framing from names.
    aUnd.segments[0]!.hasSpeech=true
    aUnd.segments[0]!.speechSegments=[{segmentId:'one',startUs:200_000,endUs:1_400_000,text:'Focus on quality',language:'en'}]
    const plan=makeCreativePlan({selectedFormatId:'custom',textSuggestions:[],customInstructions:buildModeInstructions('creative',{
      instructions:'',contentType:'Vlog',creativeStyle:'Cinematic',targetSeconds:'auto',speech:true,captions:true,trimSilence:true,grading:true,energy:'Dynamic'
    }),estimatedOutputDurationUs:6_000_000})
    plan.shotSelections=plan.shotSelections.map((shot,i)=>({...shot,sourceStartUs:0,sourceEndUs:i===0?3_000_000:1_500_000,playbackRate:i===0?1:0.5,recommendedEffects:[]}))
    const beatTimes=Array.from({length:17},(_,i)=>200_000+i*500_000)
    const request:Parameters<typeof compileCreativeEditPlanToDraft>[0]={plan,project,currentProjectFingerprint:FINGERPRINT_A,
      assetUnderstandingsByAssetId:{asset_a:aUnd,asset_b:bUnd},
      musicRhythm:{windowMs:20,rmsEnergyCurve:[],beatTimestampsUs:beatTimes,onsetTimestampsUs:beatTimes,estimatedBpm:120,bpmConfidence:0.93,dominantContent:'music'},
      finishingOptions:{autoCaptions:true,captionStyle:'impact',motionStyle:'dynamic',musicAssetId:music.id,syncMusicBeats:true}}
    const result=compileCreativeEditPlanToDraft(request)
    if(!result.ok) throw new Error(result.errors.join('; '))
    const {draft}=result
    expect(draft.executionReport.motionClipCount).toBe(2)
    expect(draft.executionReport.musicBeatAlignedCuts).toBe(1)
    expect(draft.executionReport.musicBeatOffsetUs).toBeCloseTo(200_000,-3)
    expect(draft.proposedNextTracks.find(t=>t.name==='AI music bed')!.clips[0]!.sourceStartUs).toBe(draft.executionReport.musicBeatOffsetUs)
    expect(draft.proposedTextOverlays[0]).toMatchObject({text:'Focus on quality',colorHex:'#F8D44F',fadeInUs:60_000})
    expect(compileCreativeEditPlanToDraft(request)).toEqual(result)
    const edited={...project,tracks:draft.proposedNextTracks}
    const out=path.join(tempDir,'out_motion_beats.mp4')
    const settings:ExportSettings={outputPath:out,width:640,height:360,fpsNumerator:30,fpsDenominator:1,quality:'fast',audioSampleRate:48000,audioBitrateKbps:128,overwriteConfirmed:true}
    const res=await waitExport(new ExportService(),{project:edited,settings,clipEffectsByClipId:draft.proposedNextClipEffects,textOverlays:draft.proposedTextOverlays})
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')
    const meta=await analyzeMediaFile(out)
    expect(Math.abs(meta.durationUs-6_000_000)).toBeLessThan(100_000)
    expect(meta.fpsNumerator/meta.fpsDenominator).toBeCloseTo(30)
    // Speaking clip gets a gentle push-in instead of an aggressive punch; the end remains intact.
    const early=sampleFrameMeanRgb(out,0.03),late=sampleFrameMeanRgb(out,2.0)
    expect(late[0]+late[1]).toBeGreaterThan(early[0]+early[1]+2)
    expect(sampleFrameMeanRgb(out,5.9).reduce((s,v)=>s+v,0)).toBeGreaterThan(50)
  },30_000)

  it('exports 16:9 landscape clip into real 9:16 portrait (360x640) fill/crop with ZERO black bars', async () => {
    if (!hasFfmpeg) return
    const [a] = makeAssets()
    const project = makeFixtureProject([a], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'clip_916', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_500_000, playbackRate: 1 }
        ]
      }
    ])
    const effects: ClipEffectsMap = {
      clip_916: [
        { id: 'fx_crop', toolId: 'transform.crop_fit', enabled: true, params: { mode: 1, zoom: 1, panX: 0, panY: 0 } }
      ]
    }
    const previewStyle = compilePreviewTransformStyle(effects.clip_916, 0)
    expect(previewStyle.objectFit).toBe('cover')

    const outPath = path.join(tempDir, 'out_916_fill.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 360,
        height: 640,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      clipEffectsByClipId: effects
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const meta = await analyzeMediaFile(outPath)
    expect(meta.width).toBe(360)
    expect(meta.height).toBe(640)
    expect(Math.abs(meta.durationUs - 1_500_000)).toBeLessThan(150_000)

    // Verify top corner is red (no letterbox black bar!)
    const [r, g, b] = sampleRawRgbPixel(outPath, 0.5, 20, 20, 360, 640)
    expect(r).toBeGreaterThan(150)
    expect(g).toBeLessThan(80)
    expect(b).toBeLessThan(80)
  }, 30_000)

  it('exports real animated zoompan motion verified by frame pixel delta', async () => {
    if (!hasFfmpeg) return
    const [, b] = makeAssets() // blue background with yellow center box -> zoom changes box size!
    const project = makeFixtureProject([b], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'clip_zp', assetId: b.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 }
        ]
      }
    ])
    const effects: ClipEffectsMap = {
      clip_zp: [
        {
          id: 'fx_zp',
          toolId: 'transform.crop_fit',
          enabled: true,
          params: { mode: 2, zoom: 1, panX: 0, panY: 0 },
          keyframes: {
            zoom: [
              { timeUs: 0, value: 1.0, interpolation: 'linear' },
              { timeUs: 2_000_000, value: 2.0, interpolation: 'linear' }
            ]
          }
        }
      ]
    }
    expect(getRequiredFfmpegFilters(effects)).toContain('zoompan')

    const outPath = path.join(tempDir, 'out_zoompan.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 640,
        height: 360,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      clipEffectsByClipId: effects
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const meta = await analyzeMediaFile(outPath)
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(360)

    // Near start (zoom ~1.0): outer pixel (120, 80) is blue. Near end (zoom ~2.0): yellow box expands into (170, 120)!
    const early = sampleFrameMeanRgb(outPath, 0.1)
    const late = sampleFrameMeanRgb(outPath, 1.8)
    // Yellow area grows significantly as zoom goes 1.0 -> 2.0 so mean red/green brightness increases!
    expect(late[0] + late[1]).toBeGreaterThan(early[0] + early[1] + 25)
  }, 30_000)

  it('exports real crossfade (xfade + audio fade) with exact shortened duration', async () => {
    if (!hasFfmpeg) return
    const [a, b] = makeAssets()
    const project = makeFixtureProject([a, b], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c1', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 },
          { id: 'c2', assetId: b.id, timelineStartUs: 2_000_000, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 }
        ]
      }
    ])
    const effects: ClipEffectsMap = {
      c2: [
        {
          id: 'fx_xf',
          toolId: 'transition.fade',
          enabled: true,
          params: { kind: 0, durationUs: 500_000, audioCrossfade: 1 }
        }
      ]
    }
    const settings: ExportSettings = {
      outputPath: path.join(tempDir, 'out_xfade.mp4'),
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1,
      quality: 'fast',
      audioSampleRate: 48000,
      audioBitrateKbps: 128,
      overwriteConfirmed: true
    }

    const planRes = compileRenderPlan(project, settings)
    expect(planRes.ok).toBe(true)
    if (planRes.ok) {
      const built = buildFfmpegArgs(planRes.plan, settings.outputPath, effects, exportCaps?.filters)
      expect(built.filterComplex).toContain('xfade=transition=fade')
      expect(built.effectiveDurationUs).toBe(3_500_000)
      const caption: TextOverlay = {
        id: 'caption_after_xfade', clipId: 'c2', startUs: 2_500_000, endUs: 3_500_000,
        kind: 'caption', text: 'After cut', fontFamily: 'Arial', fontSize: 42, colorHex: '#FFFFFF',
        backgroundHex: '#000000', backgroundOpacity: 0.4, positionX: 0.5, positionY: 0.8,
        alignment: 'center', fadeInUs: 0, fadeOutUs: 0, enabled: true
      }
      expect(mapClipBoundOverlaysForRender(planRes.plan, [caption], effects)[0]).toMatchObject({
        startUs: 2_000_000, endUs: 3_000_000
      })
    }

    const res = await waitExport(new ExportService(), { project, settings, clipEffectsByClipId: effects })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const meta = await analyzeMediaFile(settings.outputPath)
    expect(Math.abs(meta.durationUs - 3_500_000)).toBeLessThan(150_000)
  }, 30_000)

  it('exports real dip-to-black transition verified by dark start/end frames vs bright midpoint', async () => {
    if (!hasFfmpeg) return
    const [a] = makeAssets()
    const project = makeFixtureProject([a], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'clip_dip', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 }
        ]
      }
    ])
    const effects: ClipEffectsMap = {
      clip_dip: [
        {
          id: 'fx_dip',
          toolId: 'transition.fade',
          enabled: true,
          params: { kind: 2, durationUs: 500_000, audioCrossfade: 0 }
        }
      ]
    }
    const outPath = path.join(tempDir, 'out_dip.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 640,
        height: 360,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      clipEffectsByClipId: effects
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const startRgb = sampleFrameMeanRgb(outPath, 0.02)
    const midRgb = sampleFrameMeanRgb(outPath, 1.0)
    const endRgb = sampleFrameMeanRgb(outPath, 1.96)
    expect(startRgb[0]).toBeLessThan(40)
    expect(midRgb[0]).toBeGreaterThan(150)
    expect(endRgb[0]).toBeLessThan(40)
  }, 30_000)

  it('exports UTF-8 ASS text overlay with special/injection characters safely and cleans up temp .ass', async () => {
    if (!hasFfmpeg) return
    const [a] = makeAssets()
    const project = makeFixtureProject([a], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'clip_txt', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 }
        ]
      }
    ])
    const markerFile = path.join(tempDir, 'should_not_exist_injection.txt')
    const overlays: TextOverlay[] = [
      {
        id: 'ov_safe_1',
        clipId: null,
        startUs: 100_000,
        endUs: 1_900_000,
        kind: 'quote',
        text: `NO EXCUSES शक्ति "quote" {\\b1} \\ ; & | $(echo x > ${markerFile})`,
        fontFamily: 'Arial',
        fontSize: 36,
        colorHex: '#FFFFFF',
        backgroundHex: '#000000',
        backgroundOpacity: 0.6,
        positionX: 0.5,
        positionY: 0.5,
        alignment: 'center',
        fadeInUs: 100_000,
        fadeOutUs: 100_000,
        enabled: true
      }
    ]
    const outPath = path.join(tempDir, 'out_utf8_ass.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 640,
        height: 360,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      textOverlays: overlays
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    // Zero shell injection side effect
    await expect(fs.access(markerFile)).rejects.toThrow()

    const meta = await analyzeMediaFile(outPath)
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(360)
    expect(Math.abs(meta.durationUs - 2_000_000)).toBeLessThan(150_000)

    // Temp .ass files should be cleaned up
    const tmpEntries = await fs.readdir(os.tmpdir())
    expect(tmpEntries.filter((f) => f.startsWith('reelx-exp_') && f.endsWith('.ass'))).toEqual([])
  }, 30_000)

  it('exports slow-motion + color.grade + multi-layer compositing + separate audio track mix', async () => {
    if (!hasFfmpeg) return
    const [a, b, aud] = makeAssets()
    const project = makeFixtureProject([a, b, aud], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Top Video',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c_top', assetId: b.id, timelineStartUs: 500_000, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 1 }
        ]
      },
      {
        id: 'trk_v2',
        type: 'video',
        name: 'Base Video',
        order: 1,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c_base', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 0.5 }
        ]
      },
      {
        id: 'trk_a1',
        type: 'audio',
        name: 'Music',
        order: 2,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c_aud', assetId: aud.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 }
        ]
      }
    ])
    const effects: ClipEffectsMap = {
      c_base: [
        { id: 'fx_grade', toolId: 'color.grade', enabled: true, params: { temperature: 0.3, tint: -0.1, vignette: 0.4, sharpen: 0.3 } }
      ]
    }
    const outPath = path.join(tempDir, 'out_multilayer.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 640,
        height: 360,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      clipEffectsByClipId: effects
    })
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const meta = await analyzeMediaFile(outPath)
    expect(Math.abs(meta.durationUs - 2_000_000)).toBeLessThan(150_000)
    expect(meta.audioChannels).toBeGreaterThan(0)

    // At 0.2s base red video wins; at 1.0s top blue video wins!
    const early = sampleRawRgbPixel(outPath, 0.2, 40, 40, 640, 360)
    const mid = sampleRawRgbPixel(outPath, 1.0, 40, 40, 640, 360)
    expect(early[0]).toBeGreaterThan(100)
    expect(mid[2]).toBeGreaterThan(120)
  }, 30_000)

  it('supports preferNvenc with real h264_nvenc or automatic CPU libx264 fallback', async () => {
    if (!hasFfmpeg) return
    const [a] = makeAssets()
    const project = makeFixtureProject([a], [
      {
        id: 'trk_v1',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c_nv', assetId: a.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 1_000_000, playbackRate: 1 }
        ]
      }
    ])
    const outPath = path.join(tempDir, 'out_nvenc_or_fallback.mp4')
    const res = await waitExport(new ExportService(), {
      project,
      settings: {
        outputPath: outPath,
        width: 640,
        height: 360,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'fast',
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        overwriteConfirmed: true
      },
      preferNvenc: true
    })
    // Whether RTX 3050 NVENC succeeds natively OR falls back to libx264, export MUST complete cleanly!
    expect(res.error).toBeNull()
    expect(res.status).toBe('completed')

    const meta = await analyzeMediaFile(outPath)
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(360)
    expect(Math.abs(meta.durationUs - 1_000_000)).toBeLessThan(150_000)
  }, 30_000)
})
