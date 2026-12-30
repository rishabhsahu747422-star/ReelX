import { describe, expect, it } from 'vitest'
import type { SilenceInterval, VisualActivityCurve } from '@shared/analysis'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import {
  adjustIntervalToAvoidAnomalies,
  buildEditorialMomentsForAsset,
  validateShotMomentSelection
} from '@shared/editorialMoments'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  type AssetFootageUnderstanding,
  type UnifiedSceneSegment
} from '@shared/footageUnderstanding'
import type { CreativeEditPlan } from '@shared/creativeEditPlan'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import type { Project } from '@shared/project'

const FP = 'a'.repeat(64)

function makeSegment(overrides: Partial<UnifiedSceneSegment> = {}): UnifiedSceneSegment {
  const startUs = overrides.startUs ?? 0
  const endUs = overrides.endUs ?? 24_000_000
  return {
    segmentId: 'seg_0001',
    assetId: 'gym_lat',
    sceneId: 'sc_0001',
    startUs,
    endUs,
    durationUs: endUs - startUs,
    shotType: 'medium',
    contextCategories: ['gym_environment', 'workout_activity'],
    description: 'Man performs lateral raises in front of mirror.',
    mergedDescriptions: ['Man performs lateral raises in front of mirror.'],
    actionMoment: 'lateral raises',
    labels: ['dumbbell', 'mirror'],
    isGymContent: true,
    confidence: 0.96,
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
      hasAudio: true,
      silenceOverlapRatio: 0,
      lowVolumeOverlapRatio: 0,
      usefulAudio: true,
      clippingDetected: false,
      integratedLufs: -19,
      rmsLevelDb: -22
    },
    repetitive: false,
    repetitiveGroupId: null,
    qualityScores: {
      framingScore: 0.9,
      sharpnessScore: 0.9,
      exposureScore: 0.9,
      confidenceScore: 0.96,
      actionOrContextBonus: 0.1,
      speechAudioBonus: 0,
      repetitionPenalty: 0,
      uncertaintyPenalty: 0,
      compositeScore: 0.95
    },
    summaryLine: 'Lateral raises',
    ...overrides
  }
}

function makeAssetUnd(seg: UnifiedSceneSegment, durUs = 28_000_000): AssetFootageUnderstanding {
  return {
    schemaVersion: 1,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_m199',
    assetId: seg.assetId,
    assetFileName: 'gym_lat.mp4',
    assetFingerprint: FP,
    datasetFingerprint: FP,
    sourceAvailable: true,
    computedAt: new Date().toISOString(),
    fromCache: false,
    metadata: null,
    statuses: {
      scenes: 'completed',
      visual: 'completed',
      sceneUnderstanding: 'completed',
      speech: 'completed',
      audio: 'completed'
    },
    sourceDurationUs: durUs,
    gymContentDetected: true,
    gymConfidence: 0.96,
    speechCoverageRatio: seg.hasSpeech ? 0.9 : 0,
    audioMetrics: null,
    sceneBoundaries: [{ sceneId: seg.sceneId ?? 'sc_0001', startUs: seg.startUs, endUs: seg.endUs }],
    segments: [seg],
    warnings: [],
    assetSummary: 'gym clip'
  }
}

/**
 * Mirrors the exact real signal profile observed on gym_03_lateral_raises.mp4:
 * - Leading bend/setup spike at 1.0–1.5s (~0.032)
 * - Clean steady lateral raise motion at 2.0–21.5s (~0.0055)
 * - Trailing foreground walk-away occlusion spike at 22.5–23.5s (~0.036–0.040)
 */
function makeLateralRaiseCurve(): VisualActivityCurve {
  const timestampsUs: number[] = []
  const motionScores: number[] = []
  const sharpnessScores: number[] = []
  const meanLumas: number[] = []
  for (let i = 0; i <= 48; i += 1) {
    const t = i * 500_000
    timestampsUs.push(t)
    let m = 0.0055
    let s = 3200
    if (i === 0) m = 0
    else if (t === 1_000_000 || t === 1_500_000) m = 0.032
    else if (t === 22_500_000) m = 0.017
    else if (t === 23_000_000 || t === 23_500_000) {
      m = 0.038
      s = 2870
    } else if (t >= 24_000_000) {
      m = 0.14
      s = 980
    }
    motionScores.push(m)
    sharpnessScores.push(s)
    meanLumas.push(95)
  }
  return {
    sampleIntervalMs: 500,
    timestampsUs,
    motionScores,
    sharpnessScores,
    meanLumas
  }
}

describe('M19.9 Action-Aware Shot Selection & Precision Trimming', () => {
  it('trims leading setup spike and trailing walk-away occlusion cleanly from activityCurve', () => {
    const seg = makeSegment({ startUs: 0, endUs: 23_766_667 })
    const und = makeAssetUnd(seg)
    const curve = makeLateralRaiseCurve()
    const format = DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!

    const moments = buildEditorialMomentsForAsset({
      understanding: und,
      activityCurve: curve,
      formatProfile: format,
      maxMomentsPerScene: 2
    })

    expect(moments.length).toBeGreaterThanOrEqual(1)
    for (const m of moments) {
      expect(m.startUs).toBeGreaterThanOrEqual(1_800_000) // leading setup spike excluded!
      expect(m.endUs).toBeLessThanOrEqual(22_700_000) // trailing walk-away spike excluded!
      expect(m.durationUs).toBeLessThanOrEqual(format.preferredPacing.maxShotUs)
      expect(m.originalSceneStartUs).toBe(0)
      expect(m.originalSceneEndUs).toBe(23_766_667)
      expect(m.excludedRegions.some((r) => r.reason === 'leading_spike_or_setup')).toBe(true)
      expect(m.excludedRegions.some((r) => r.reason === 'trailing_occlusion_or_walkaway')).toBe(true)
    }
  })

  it('produces different format-aware pacing windows for workout_montage vs gym_vlog vs fitness_educational', () => {
    const seg = makeSegment({ startUs: 0, endUs: 23_766_667 })
    const und = makeAssetUnd(seg)
    const curve = makeLateralRaiseCurve()

    const montage = buildEditorialMomentsForAsset({
      understanding: und,
      activityCurve: curve,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!,
      maxMomentsPerScene: 1
    })[0]!
    const vlog = buildEditorialMomentsForAsset({
      understanding: und,
      activityCurve: curve,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!,
      maxMomentsPerScene: 1
    })[0]!
    const edu = buildEditorialMomentsForAsset({
      understanding: und,
      activityCurve: curve,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('fitness_educational')!,
      maxMomentsPerScene: 1
    })[0]!

    expect(montage.durationUs).toBeLessThan(vlog.durationUs)
    expect(vlog.durationUs).toBeLessThanOrEqual(edu.durationUs)
  })

  it('snaps speech-first moments to complete Whisper utterance boundaries without cutting mid-sentence', () => {
    const seg = makeSegment({
      assetId: 'gym_intro',
      startUs: 0,
      endUs: 25_000_000,
      hasSpeech: true,
      speechSegments: [
        { segmentId: 'sp1', startUs: 50_000, endUs: 4_970_000, text: 'I really already start thinking about your workout right now.', language: 'en' },
        { segmentId: 'sp2', startUs: 4_970_000, endUs: 11_500_000, text: 'Alright done, you see I am breaking a sweat.', language: 'en' }
      ]
    })
    const und = makeAssetUnd(seg, 25_000_000)
    const vlog = DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!
    const silences: SilenceInterval[] = [
      { intervalId: 'sil_1', index: 0, startUs: 11_800_000, endUs: 25_000_000, durationUs: 13_200_000, thresholdDb: -35, audioStreamIndex: 0 }
    ]

    const moments = buildEditorialMomentsForAsset({
      understanding: und,
      silenceIntervals: silences,
      formatProfile: vlog,
      maxMomentsPerScene: 2
    })
    expect(moments.length).toBeGreaterThanOrEqual(1)
    expect(moments[0]!.momentKind).toBe('speech_utterance')
    expect(moments[0]!.endUs).toBeGreaterThanOrEqual(4_970_000) // does not cut sp1 mid-sentence!
    expect(moments[0]!.evidenceSignals).toContain('whisper_sentence_boundary')

    // Mid-sentence cut warning fires deterministically
    const badCut = validateShotMomentSelection({
      shotId: 'sh_cut',
      startUs: 0,
      endUs: 2_500_000, // cuts right inside sp1 [0.05-4.97s]!
      segment: seg,
      excludedRegions: [],
      formatProfile: vlog,
      hasTrimmedAlternative: false
    })
    expect(badCut.midSentenceCut).toBe(true)
    expect(badCut.warnings.length).toBeGreaterThan(0)
  })

  it('rejects walk-away overlap and overlong uncut scenes, and reports validation adjustments transparently in compiled draft', () => {
    const seg = makeSegment({ startUs: 0, endUs: 23_766_667 })
    const und = makeAssetUnd(seg)
    const curve = makeLateralRaiseCurve()
    const format = DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    const moments = buildEditorialMomentsForAsset({
      understanding: und,
      activityCurve: curve,
      formatProfile: format
    })
    const excluded = moments.flatMap((m) => m.excludedRegions)

    const validation = validateShotMomentSelection({
      shotId: 'sh_bad',
      startUs: 0,
      endUs: 23_766_667,
      segment: seg,
      excludedRegions: excluded,
      formatProfile: format,
      hasTrimmedAlternative: true
    })
    expect(validation.exceedsFormatPacing).toBe(true)
    expect(validation.excludedRegionsHit.length).toBeGreaterThan(0)
    expect(validation.errors.length).toBeGreaterThanOrEqual(2)

    // Adjustment helper trims both spikes deterministically
    const adj = adjustIntervalToAvoidAnomalies({
      startUs: 0,
      endUs: 23_766_667,
      excludedRegions: excluded,
      minKeepUs: 600_000
    })
    expect(adj.adjusted).toBe(true)
    expect(adj.startUs).toBeGreaterThan(0)
    expect(adj.endUs).toBeLessThan(23_766_667)

    // Compiler reports originalScene*, trimmedFromScene, adjustedByValidation, and adjustmentReason
    const project: Project = {
      id: 'proj_m199',
      name: 'M19.9 Test',
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      assets: [
        {
          id: 'gym_lat',
          path: 'C:\\fixtures\\gym_lat.mp4',
          mediaType: 'video',
          durationUs: 28_000_000,
          width: 1920,
          height: 1080,
          fpsNumerator: 30,
          fpsDenominator: 1,
          videoCodec: 'h264',
          audioCodec: 'aac',
          containerFormat: 'mp4',
          audioChannels: 2,
          audioSampleRate: 48000,
          fileSizeBytes: 1000
        }
      ],
      tracks: [
        { id: 'v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] }
      ]
    }
    const plan: CreativeEditPlan = {
      schemaVersion: 1,
      planId: 'cpl_m199_test',
      projectId: project.id,
      mode: 'auto',
      selectedFormatId: 'workout_montage',
      selectedDirectionId: null,
      assetIds: ['gym_lat'],
      customInstructions: '',
      planTitle: 'Trim Test',
      creativeConcept: 'Action trim',
      intendedAudience: 'Gym',
      emotionalTone: 'Energetic',
      openingHook: 'Lateral raises',
      pacingStrategy: 'Concise action',
      audioStrategy: 'music_first',
      rationale: 'Tests M19.9 trim reporting',
      confidence: 0.9,
      estimatedOutputDurationUs: 23_766_667,
      shotSelections: [
        {
          shotId: 'sh_1',
          assetId: 'gym_lat',
          sceneId: 'sc_0001',
          sourceStartUs: 0,
          sourceEndUs: 23_766_667,
          role: 'hook',
          playbackRate: 1,
          rationale: 'Full scene requested (23.77s)',
          evidenceRefs: ['sc_0001'],
          recommendedEffects: [],
          requestedCapabilities: [],
          confidence: 0.9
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
      assetFingerprints: { gym_lat: FP },
      generatedAt: new Date().toISOString()
    }

    const compiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lat: und },
      activityCurvesByAssetId: { gym_lat: curve }
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const clip = compiled.draft.proposedClips[0]!
    expect(clip.originalSceneStartUs).toBe(0)
    expect(clip.originalSceneEndUs).toBe(23_766_667)
    expect(clip.trimmedFromScene).toBe(true)
    expect(clip.adjustedByValidation).toBe(true)
    expect(clip.adjustmentReason).toContain('trimmed trailing walk-away/occlusion')
    expect(clip.sourceEndUs).toBeLessThan(23_000_000)
  })
})
