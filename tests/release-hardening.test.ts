import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildFfmpegDuckingVolumeFilter,
  buildSpeechDuckingIntervals,
  evaluateDuckingMultiplier,
  snapCutToNearestBeatUs
} from '@shared/audioDucking'
import {
  buildAutoCandidateSelectionOutputSchema,
  buildAutoCandidateSelectionJsonSchema,
  buildCandidateSelectionJsonSchema,
  buildPlanningCandidateCatalog,
  materializePlanFromCandidates
} from '@shared/candidatePlanning'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import { validateCreativeDirections } from '@shared/creativeEditPlan'
import { buildSpeechMoments } from '@shared/editorialMoments'
import { getClipCrossfadeTransition } from '@shared/effectStack'
import {
  buildAudioOnlyLoudnessArgs,
  compileRenderPlan
} from '@shared/export'
import {
  buildProjectFootageUnderstanding,
  type AssetFootageUnderstanding
} from '@shared/footageUnderstanding'
import { buildNewProjectDocument } from '@shared/project'
import {
  exportOverlaysToSrt,
  parseSrtToOverlays,
  transcriptionToTextOverlays
} from '@shared/subtitles'
import {
  escapeAssFilterPath,
  generateAssSubtitleDocument,
  resolveSubtitleFont,
  type TextOverlay
} from '@shared/textOverlays'
import { AutosaveService } from '../src/main/services/autosaveService'
import { atomicWriteJson } from '../src/main/services/fileUtils'

let tmpDir: string

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-hardening-'))
})

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
})

function makeMockAssetUnderstanding(
  assetId: string,
  fileName: string,
  gymContentDetected: boolean | null
): AssetFootageUnderstanding {
  return {
    schemaVersion: 1,
    aggregatorVersion: '1.0.0',
    projectId: 'proj_test',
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
    sourceDurationUs: 15_000_000,
    gymContentDetected,
    gymConfidence: gymContentDetected === null ? null : 0.9,
    speechCoverageRatio: 0,
    audioMetrics: null,
    sceneBoundaries: [{ sceneId: 'sc_0001', startUs: 0, endUs: 15_000_000 }],
    segments: [
      {
        segmentId: `${assetId}_seg_0001`,
        assetId,
        sceneId: 'sc_0001',
        startUs: 0,
        endUs: 15_000_000,
        durationUs: 15_000_000,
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

describe('ReelX Release Hardening Regressions', () => {
  it('handles 20 concurrent atomicWriteJson calls to the same file without EPERM', async () => {
    const target = path.join(tmpDir, 'concurrent.json')
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => atomicWriteJson(target, { seq: i, ts: Date.now() }))
    )
    const saved = JSON.parse(await fs.readFile(target, 'utf8')) as { seq: number }
    expect(typeof saved.seq).toBe('number')
  })

  it('uses majority rule for project gymContentDetected instead of single false positive', () => {
    const proj = buildProjectFootageUnderstanding({
      projectId: 'proj_maj',
      projectFingerprint: 'f'.repeat(64),
      assets: [
        makeMockAssetUnderstanding('a1', 'game1.mp4', false),
        makeMockAssetUnderstanding('a2', 'game2.mp4', false),
        makeMockAssetUnderstanding('a3', 'stray.mp4', true)
      ],
      reusedAssetIds: [],
      recomputedAssetIds: ['a1', 'a2', 'a3']
    })
    expect(proj.gymContentDetected).toBe(false)

    const gymProj = buildProjectFootageUnderstanding({
      projectId: 'proj_gym',
      projectFingerprint: 'e'.repeat(64),
      assets: [
        makeMockAssetUnderstanding('a1', 'g1.mp4', true),
        makeMockAssetUnderstanding('a2', 'g2.mp4', true),
        makeMockAssetUnderstanding('a3', 'intro.mp4', false)
      ],
      reusedAssetIds: [],
      recomputedAssetIds: ['a1', 'a2', 'a3']
    })
    expect(gymProj.gymContentDetected).toBe(true)
  })

  it('keeps padded speech moments inside clean bounds and non-overlapping (B11)', () => {
    const assetUnd = makeMockAssetUnderstanding('asset_sp', 'speech.mp4', true)
    const seg = assetUnd.segments[0]!
    seg.speechSegments = [
      { segmentId: 'sp1', startUs: 2_050_000, endUs: 4_500_000, text: 'First sentence here.', language: 'en' },
      { segmentId: 'sp2', startUs: 4_550_000, endUs: 7_500_000, text: 'Second sentence right after.', language: 'en' }
    ]
    const moments = buildSpeechMoments({
      segment: seg,
      cleanStartUs: 2_000_000,
      cleanEndUs: 10_000_000,
      excludedRegions: [],
      baseSignals: ['whisper_speech'],
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!,
      maxMoments: 4
    })
    for (const m of moments) {
      expect(m.startUs).toBeGreaterThanOrEqual(2_000_000)
      expect(m.endUs).toBeLessThanOrEqual(10_000_000)
    }
    const sorted = [...moments].sort((a, b) => a.startUs - b.startUs)
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i]!.startUs).toBeGreaterThanOrEqual(sorted[i - 1]!.endUs)
    }
  })

  it('rejects prose-only duplicate creative directions and accepts structurally distinct ones', () => {
    const und = buildProjectFootageUnderstanding({
      projectId: 'proj_dir',
      projectFingerprint: 'd'.repeat(64),
      assets: [
        makeMockAssetUnderstanding('a1', 'clip1.mp4', true),
        makeMockAssetUnderstanding('a2', 'clip2.mp4', true)
      ],
      reusedAssetIds: [],
      recomputedAssetIds: ['a1', 'a2']
    })

    const dup = validateCreativeDirections(
      {
        directions: [
          {
            directionId: 'dir_1',
            formatId: 'workout_montage',
            title: 'High Energy',
            concept: 'Fast workout cuts',
            intendedAudience: 'Lifters',
            emotionalTone: 'Intense',
            openingHook: 'Open on lift',
            pacingStrategy: 'Fast cuts',
            audioStrategy: 'music_first',
            typographyPlan: null,
            rationale: 'Fits gym footage',
            evidenceAssetIds: ['a1', 'a2'],
            estimatedDurationUs: 15_000_000,
            confidence: 0.8
          },
          {
            directionId: 'dir_2',
            formatId: 'workout_montage',
            title: 'Bold Power Cut',
            concept: 'Punchy aggressive cuts',
            intendedAudience: 'Athletes',
            emotionalTone: 'Powerful',
            openingHook: 'Smash cut opener',
            pacingStrategy: 'Rapid rhythm',
            audioStrategy: 'music_first',
            typographyPlan: 'Bold titles',
            rationale: 'Different wording only',
            evidenceAssetIds: ['a1', 'a2'],
            estimatedDurationUs: 15_000_000,
            confidence: 0.82
          }
        ],
        warnings: []
      },
      { understanding: und, formatRegistry: DEFAULT_CONTENT_FORMAT_REGISTRY }
    )
    expect(dup.valid).toBe(false)

    const distinct = validateCreativeDirections(
      {
        directions: [
          {
            directionId: 'dir_1',
            formatId: 'workout_montage',
            title: 'Music Montage',
            concept: 'Beat driven montage',
            intendedAudience: 'Lifters',
            emotionalTone: 'Intense',
            openingHook: 'Open on dumbbell lift',
            pacingStrategy: 'Fast cuts',
            audioStrategy: 'music_first',
            typographyPlan: null,
            rationale: 'High energy option',
            evidenceAssetIds: ['a1', 'a2'],
            estimatedDurationUs: 15_000_000,
            confidence: 0.85
          },
          {
            directionId: 'dir_2',
            formatId: 'gym_vlog',
            title: 'Story Vlog',
            concept: 'Speech led storytelling',
            intendedAudience: 'Beginners',
            emotionalTone: 'Friendly',
            openingHook: 'Open with voice',
            pacingStrategy: 'Relaxed pacing',
            audioStrategy: 'speech_first',
            typographyPlan: 'Captions',
            rationale: 'Narrative option',
            evidenceAssetIds: ['a1'],
            estimatedDurationUs: 20_000_000,
            confidence: 0.8
          }
        ],
        warnings: []
      },
      { understanding: und, formatRegistry: DEFAULT_CONTENT_FORMAT_REGISTRY }
    )
    expect(distinct.valid).toBe(true)
  })

  it('materializes optional grounded textSuggestions in Auto Edit candidate planning', () => {
    let seq = 0
    const project = buildNewProjectDocument({
      name: 'TextTest',
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `id_${++seq}`
    })
    project.assets.push(
      {
        id: 'a1',
        path: 'C:\\media\\g1.mp4',
        mediaType: 'video',
        durationUs: 15_000_000,
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        fileSizeBytes: 1000
      },
      {
        id: 'a2',
        path: 'C:\\media\\g2.mp4',
        mediaType: 'video',
        durationUs: 15_000_000,
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        fileSizeBytes: 1000
      }
    )
    const und = buildProjectFootageUnderstanding({
      projectId: project.id,
      projectFingerprint: 'c'.repeat(64),
      assets: [
        makeMockAssetUnderstanding('a1', 'g1.mp4', true),
        makeMockAssetUnderstanding('a2', 'g2.mp4', true)
      ],
      reusedAssetIds: [],
      recomputedAssetIds: ['a1', 'a2']
    })
    const catalog = buildPlanningCandidateCatalog({
      project,
      understanding: und,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!,
      diversifyTemporally: true
    })
    expect(catalog.candidates.length).toBeGreaterThanOrEqual(2)
    const c1 = catalog.candidates[0]!
    const c2 = catalog.candidates[1]!
    const jsonSchema = buildAutoCandidateSelectionJsonSchema(catalog)
    expect((jsonSchema.properties as Record<string, unknown>)['textSuggestions']).toBeDefined()

    const schema = buildAutoCandidateSelectionOutputSchema(catalog)
    const parsed = schema.parse({
      planTitle: 'Gym Cut',
      creativeConcept: 'Energetic set cut',
      intendedAudience: 'Lifters',
      emotionalTone: 'Focused',
      openingHook: 'Open on press',
      pacingStrategy: 'Crisp cuts',
      audioStrategy: 'music_first',
      rationale: 'Clean flow',
      confidence: 0.85,
      selections: [
        { candidateId: c1.candidateId, role: 'hook', playbackRate: 1, rationale: 'Strong opener', recommendedEffects: [] },
        { candidateId: c2.candidateId, role: 'ending', playbackRate: 1, rationale: 'Clean finish', recommendedEffects: [] }
      ],
      textSuggestions: [
        { selectionIndex: 0, kind: 'title', text: 'Push Day', rationale: 'Label workout set' }
      ],
      warnings: []
    })
    const mat = materializePlanFromCandidates({ selection: parsed, catalog, project, understanding: und })
    if (!mat.ok) {
      throw new Error(`Unexpected materialization error: ${mat.errors.join(' | ')}`)
    }
    expect(mat.ok).toBe(true)
    expect(mat.aiPlanOutput.textSuggestions).toHaveLength(1)
    expect(mat.aiPlanOutput.textSuggestions[0]!.text).toBe('Push Day')
    expect(mat.aiPlanOutput.textSuggestions[0]!.startUs).toBe(0)

    // Guided output advertises the same optional grounded-text contract.
    const guided = buildCandidateSelectionJsonSchema(catalog, { minShots: 2, maxShots: 2 })
    const properties = guided.properties as Record<string, { minItems?: number; maxItems?: number }>
    expect(properties.textSuggestions).toBeDefined()
    expect(properties.selections?.minItems).toBe(2)
    expect(properties.selections?.maxItems).toBe(2)

    // Text on the second shot must start at the crossfade-adjusted timeline offset.
    const withCrossfade = {
      ...parsed,
      selections: [
        parsed.selections[0]!,
        { ...parsed.selections[1]!, recommendedEffects: [{ toolId: 'transition.fade', params: {
          kind: 0, durationUs: 300_000, audioCrossfade: 1
        }, rationale: 'Smooth blend' }] }
      ],
      textSuggestions: [{ selectionIndex: 1, kind: 'title' as const, text: 'Finish strong', rationale: 'Closing title' }]
    }
    const transitioned = materializePlanFromCandidates({ selection: withCrossfade, catalog, project, understanding: und })
    if (!transitioned.ok) throw new Error(transitioned.errors.join(' | '))
    expect(transitioned.aiPlanOutput.textSuggestions[0]!.startUs).toBe(c1.durationUs - 300_000)

  })

  it('supports Devanagari font fallback, ASS escaping, SRT round-trip, and transcript captions', () => {
    expect(resolveSubtitleFont('मेहनत जारी रखो', 'Arial')).toBe('Nirmala UI')
    expect(resolveSubtitleFont('Push hard today', 'Arial')).toBe('Arial')
    expect(escapeAssFilterPath('C:\\tmp\\a[1];b,c.ass')).toContain('\\[1\\]')
    expect(escapeAssFilterPath('C:\\tmp\\a[1];b,c.ass')).toContain('\\;')
    expect(escapeAssFilterPath('C:\\tmp\\a[1];b,c.ass')).toContain('\\,')

    const overlays: TextOverlay[] = [
      {
        id: 'ov_hi',
        clipId: null,
        startUs: 1_000_000,
        endUs: 4_000_000,
        kind: 'caption',
        text: 'नमस्ते — Let us train!',
        fontFamily: 'Arial',
        fontSize: 44,
        colorHex: '#FFFFFF',
        backgroundHex: '#000000',
        backgroundOpacity: 0.5,
        positionX: 0.5,
        positionY: 0.85,
        alignment: 'center',
        fadeInUs: 100_000,
        fadeOutUs: 100_000,
        enabled: true
      }
    ]
    const ass = generateAssSubtitleDocument(overlays, { width: 1280, height: 720 })
    expect(ass).toContain('\\fnNirmala UI')
    const srt = exportOverlaysToSrt(overlays)
    expect(srt).toContain('00:00:01,000 --> 00:00:04,000')
    const reimported = parseSrtToOverlays(srt)
    expect(reimported.overlays).toHaveLength(1)
    expect(reimported.overlays[0]!.text).toBe('नमस्ते — Let us train!')

    const caps = transcriptionToTextOverlays(
      {
        segments: [
          {
            segmentId: 'seg_1',
            index: 0,
            startUs: 2_000_000,
            endUs: 5_000_000,
            text: 'Aaj chest day hai',
            language: 'hinglish'
          }
        ]
      },
      { clipId: 'clip_1', sourceStartUs: 1_000_000, sourceEndUs: 6_000_000, timelineStartUs: 0 }
    )
    expect(caps).toHaveLength(1)
    expect(caps[0]!.startUs).toBe(1_000_000)
    expect(caps[0]!.endUs).toBe(4_000_000)
  })

  it('computes speech ducking parity and produces measurable dB reduction with real FFmpeg', () => {
    const intervals = buildSpeechDuckingIntervals([{ startUs: 2_000_000, endUs: 4_000_000 }])
    expect(evaluateDuckingMultiplier(intervals, 500_000)).toBe(1)
    expect(evaluateDuckingMultiplier(intervals, 3_000_000)).toBeCloseTo(0.25, 2)
    expect(snapCutToNearestBeatUs(1_950_000, [2_000_000], 0.8).snappedUs).toBe(2_000_000)
    expect(snapCutToNearestBeatUs(1_950_000, [2_000_000], 0.1).snappedToBeat).toBe(false)

    const filter = buildFfmpegDuckingVolumeFilter(intervals, 0, 5_000_000, { duckGain: 0.25 })
    expect(filter).not.toBeNull()

    // Measure actual RMS / mean volume of a 1kHz tone during non-speech vs speech via FFmpeg!
    const ffProbe = spawnSync('ffmpeg', ['-version'], { shell: false, encoding: 'utf8' })
    if (ffProbe.status === 0 && filter) {
      const unducked = spawnSync(
        'ffmpeg',
        ['-hide_banner', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-af', 'volumedetect', '-f', 'null', '-'],
        { shell: false, encoding: 'utf8' }
      )
      const ducked = spawnSync(
        'ffmpeg',
        ['-hide_banner', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-af', `${filter},atrim=start=2.5:duration=1,volumedetect`, '-f', 'null', '-'],
        { shell: false, encoding: 'utf8' }
      )
      const parseMean = (s: string) => {
        const m = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(s)
        return m ? Number(m[1]) : null
      }
      const meanBase = parseMean(unducked.stderr)
      const meanDuck = parseMean(ducked.stderr)
      expect(meanBase).not.toBeNull()
      expect(meanDuck).not.toBeNull()
      if (meanBase !== null && meanDuck !== null) {
        // Expect ~12 dB attenuation under speech (0.25 linear gain = -12.04 dB).
        expect(meanBase - meanDuck).toBeGreaterThan(10)
      }
    }
  })

  it('excludes fade_to_black/dip_to_black from crossfade overlap and omits video in loudness pass', () => {
    const fx = [
      {
        id: 't1',
        toolId: 'transition.fade' as const,
        enabled: true,
        params: { kind: 1, durationUs: 500_000, audioCrossfade: 1 }
      }
    ]
    expect(getClipCrossfadeTransition(fx)?.kind).toBe(1)
    expect(getClipCrossfadeTransition(fx, { crossfadeOnly: true })).toBeNull()

    let seq = 0
    const project = buildNewProjectDocument({
      name: 'LoudTest',
      settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `lid_${++seq}`
    })
    project.assets.push({
      id: 'v1',
      path: 'C:\\media\\v1.mp4',
      mediaType: 'video',
      durationUs: 5_000_000,
      width: 1280,
      height: 720,
      fpsNumerator: 30,
      fpsDenominator: 1,
      audioCodec: 'aac',
      fileSizeBytes: 100
    })
    project.tracks[0]!.clips.push({
      id: 'c1',
      assetId: 'v1',
      timelineStartUs: 0,
      sourceStartUs: 0,
      sourceEndUs: 5_000_000,
      playbackRate: 1
    })
    const compiled = compileRenderPlan(project, {
      outputPath: 'C:\\out\\test.mp4',
      width: 1280,
      height: 720,
      fpsNumerator: 30,
      fpsDenominator: 1,
      quality: 'balanced',
      audioSampleRate: 48000,
      audioBitrateKbps: 192,
      overwriteConfirmed: false
    })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) {
      const meas = buildAudioOnlyLoudnessArgs(compiled.plan)
      expect(meas.args).toContain('-vn')
      expect(meas.args).toContain('[ameas]')
      expect(meas.args).not.toContain('[vout]')
    }
  })

  it('saves, lists, loads, and discards crash-recovery snapshots without modifying .reelx.json', async () => {
    const autosave = new AutosaveService(path.join(tmpDir, 'recovery'))
    let seq = 0
    const project = buildNewProjectDocument({
      name: 'RecoveryProj',
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `rid_${++seq}`
    })
    await autosave.saveSnapshot({
      project,
      originalFilePath: null,
      clipEffects: {},
      textOverlays: []
    })
    const list = await autosave.listSnapshots()
    expect(list).toHaveLength(1)
    expect(list[0]!.projectName).toBe('RecoveryProj')

    const loaded = await autosave.loadSnapshot(project.id)
    expect(loaded?.project.id).toBe(project.id)

    expect(await autosave.discardSnapshot(project.id)).toBe(true)
    expect(await autosave.listSnapshots()).toHaveLength(0)
  })
})
