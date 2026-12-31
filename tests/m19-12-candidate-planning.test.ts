import { describe, expect, it } from 'vitest'
import type { VisualActivityCurve } from '@shared/analysis'
import {
  buildCandidateSelectionJsonSchema,
  buildCandidateSelectionOutputSchema,
  buildPlanningCandidateCatalog,
  materializePlanFromCandidates
} from '@shared/candidatePlanning'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  type AssetFootageUnderstanding,
  type ProjectFootageUnderstanding,
  type UnifiedSceneSegment
} from '@shared/footageUnderstanding'
import type { Project } from '@shared/project'

const FP = 'c'.repeat(64)

function makeSeg(assetId: string, sceneId: string, startUs: number, endUs: number): UnifiedSceneSegment {
  return {
    segmentId: `seg_${assetId}_${sceneId}`,
    assetId,
    sceneId,
    startUs,
    endUs,
    durationUs: endUs - startUs,
    shotType: 'medium',
    contextCategories: ['gym_environment', 'workout_activity'],
    description: `${assetId} ${sceneId} workout action`,
    mergedDescriptions: [`${assetId} ${sceneId} workout action`],
    actionMoment: 'workout set',
    labels: ['dumbbell'],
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
      compositeScore: 0.94
    },
    summaryLine: 'Workout'
  }
}

function makeFixture() {
  const now = new Date().toISOString()
  const a1: AssetFootageUnderstanding = {
    schemaVersion: 1,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_m1912',
    assetId: 'gym_shoulder_press',
    assetFileName: 'gym_02_shoulder_press.mp4',
    assetFingerprint: FP,
    datasetFingerprint: FP,
    sourceAvailable: true,
    computedAt: now,
    fromCache: false,
    metadata: null,
    statuses: { scenes: 'completed', visual: 'completed', sceneUnderstanding: 'completed', speech: 'completed', audio: 'completed' },
    sourceDurationUs: 28_000_000,
    gymContentDetected: true,
    gymConfidence: 0.96,
    speechCoverageRatio: 0,
    audioMetrics: null,
    sceneBoundaries: [{ sceneId: 'sc_0001', startUs: 0, endUs: 24_866_667 }],
    segments: [makeSeg('gym_shoulder_press', 'sc_0001', 0, 24_866_667)],
    warnings: [],
    assetSummary: 'Shoulder press'
  }
  const a2: AssetFootageUnderstanding = {
    ...a1,
    assetId: 'gym_lateral_raises',
    assetFileName: 'gym_03_lateral_raises.mp4',
    sceneBoundaries: [{ sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 }],
    segments: [makeSeg('gym_lateral_raises', 'sc_0001', 0, 23_766_667)]
  }
  const understanding: ProjectFootageUnderstanding = {
    schemaVersion: 1,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_m1912',
    projectFingerprint: FP,
    computedAt: now,
    assetCount: 2,
    availableAssetCount: 2,
    missingAssetIds: [],
    reusedAssetIds: [],
    recomputedAssetIds: ['gym_shoulder_press', 'gym_lateral_raises'],
    totalDurationUs: 56_000_000,
    totalSegmentCount: 2,
    gymContentDetected: true,
    contextBreakdown: { workout_activity: 2 },
    shotBreakdown: { medium: 2 },
    uncertainSegmentCount: 0,
    repetitiveGroups: [],
    assets: [a1, a2],
    warnings: [],
    projectSummary: 'M19.12 fixture'
  }
  const project: Project = {
    id: 'proj_m1912',
    name: 'M19.12 Test',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
    assets: [
      { id: 'gym_shoulder_press', path: 'C:\\fixtures\\sp.mp4', mediaType: 'video', durationUs: 28_000_000, width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, videoCodec: 'h264', audioCodec: 'aac', containerFormat: 'mp4', audioChannels: 2, audioSampleRate: 48000, fileSizeBytes: 1000 },
      { id: 'gym_lateral_raises', path: 'C:\\fixtures\\lr.mp4', mediaType: 'video', durationUs: 28_000_000, width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, videoCodec: 'h264', audioCodec: 'aac', containerFormat: 'mp4', audioChannels: 2, audioSampleRate: 48000, fileSizeBytes: 1000 }
    ],
    tracks: [{ id: 'v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] }]
  }
  const curve: VisualActivityCurve = {
    sampleIntervalMs: 500,
    timestampsUs: Array.from({ length: 50 }, (_, i) => i * 500_000),
    motionScores: Array.from({ length: 50 }, (_, i) => (i === 0 ? 0 : i >= 46 ? 0.04 : 0.006)),
    sharpnessScores: Array.from({ length: 50 }, (_, i) => (i >= 46 ? 2500 : 3200)),
    meanLumas: Array.from({ length: 50 }, () => 100)
  }
  return { project, understanding, a1, a2, curve }
}

describe('M19.12 Candidate-Constrained Creative Planning', () => {
  it('builds a dynamic enum JSON schema strictly bound to catalog candidate IDs and rejects overrides/unknowns', () => {
    const { project, understanding, curve } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    const catalog = buildPlanningCandidateCatalog({
      project,
      understanding,
      formatProfile,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(catalog.candidates.length).toBeGreaterThanOrEqual(2)

    const schema = buildCandidateSelectionOutputSchema(catalog)
    const jsonSchema = buildCandidateSelectionJsonSchema(catalog)
    const enumIds = ((jsonSchema.properties as Record<string, any>).selections.items.properties.candidateId.enum) as string[]
    expect(enumIds).toEqual(catalog.candidates.map((c) => c.candidateId))

    const base = {
      planTitle: 'Montage',
      creativeConcept: 'Fast cuts',
      intendedAudience: 'Gym',
      emotionalTone: 'High energy',
      openingHook: 'Shoulder press',
      pacingStrategy: 'Fast cuts',
      audioStrategy: 'music_first' as const,
      rationale: 'Selected clean candidates.',
      confidence: 0.9,
      warnings: []
    }

    // Reject unknown candidateId
    expect(
      schema.safeParse({
        ...base,
        selections: [{ candidateId: 'C999', role: 'hook', playbackRate: 1, rationale: 'Bad', recommendedEffects: [] }]
      }).success
    ).toBe(false)

    // Reject injected timestamp/assetId override (.strict())
    expect(
      schema.safeParse({
        ...base,
        selections: [
          {
            candidateId: 'C1',
            role: 'hook',
            playbackRate: 1,
            rationale: 'Override attempt',
            recommendedEffects: [],
            sourceEndUs: 29_000_000
          }
        ]
      }).success
    ).toBe(false)

    // Reject string effect param (no coercion!)
    expect(
      schema.safeParse({
        ...base,
        selections: [
          {
            candidateId: 'C1',
            role: 'hook',
            playbackRate: 1,
            rationale: 'String kind',
            recommendedEffects: [
              { toolId: 'transition.fade', params: { kind: 'crossfade', durationUs: 400_000, audioCrossfade: 1 }, rationale: 'bad' }
            ]
          }
        ]
      }).success
    ).toBe(false)
  })

  it('rejects duplicate candidates & pacing violations, and materializes verified shots deterministically', () => {
    const { project, understanding, a1, a2, curve } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    const catalog = buildPlanningCandidateCatalog({
      project,
      understanding,
      formatProfile,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    const c1 = catalog.candidates.find((c) => c.assetId === 'gym_shoulder_press')!
    const c2 = catalog.candidates.find((c) => c.assetId === 'gym_lateral_raises')!

    const base = {
      planTitle: 'Workout Montage',
      creativeConcept: 'Action cuts',
      intendedAudience: 'Gym',
      emotionalTone: 'Intense',
      openingHook: 'Press peak',
      pacingStrategy: 'Rapid action cuts',
      audioStrategy: 'music_first' as const,
      rationale: 'Selected distinct action peaks.',
      confidence: 0.92,
      warnings: ['Excluded gym_shoulder_press: should be dropped automatically because included']
    }

    // Duplicate candidateId rejected
    const dup = materializePlanFromCandidates({
      selection: {
        ...base,
        selections: [
          { candidateId: c1.candidateId, role: 'hook', playbackRate: 1, rationale: 'Hook', recommendedEffects: [] },
          { candidateId: c1.candidateId, role: 'ending', playbackRate: 1, rationale: 'Dup', recommendedEffects: [] }
        ]
      },
      catalog,
      project,
      understanding,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.errors.some((e) => e.includes('Duplicate candidateId'))).toBe(true)

    // Slow playback stretching candidate beyond montage max rejected
    const tooSlow = materializePlanFromCandidates({
      selection: {
        ...base,
        selections: [
          { candidateId: c1.candidateId, role: 'hook', playbackRate: 0.25, rationale: 'Too slow', recommendedEffects: [] }
        ]
      },
      catalog,
      project,
      understanding,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(tooSlow.ok).toBe(false)
    if (!tooSlow.ok) expect(tooSlow.errors.some((e) => e.includes('exceeding workout_montage pacing max'))).toBe(true)

    // Valid selection materializes deterministic shotIds, exact candidate bounds & compiles as verified!
    const ok = materializePlanFromCandidates({
      selection: {
        ...base,
        selections: [
          {
            candidateId: c1.candidateId,
            role: 'hook',
            playbackRate: 1,
            rationale: 'Dynamic press peak',
            recommendedEffects: [
              { toolId: 'color.basic', params: { brightness: 0.05, contrast: 1.1, saturation: 1.05, gamma: 1 }, rationale: 'Crisp' }
            ]
          },
          {
            candidateId: c2.candidateId,
            role: 'ending',
            playbackRate: 1,
            rationale: 'Clean lateral raise finish',
            recommendedEffects: [
              { toolId: 'transition.fade', params: { kind: 0, durationUs: 400_000, audioCrossfade: 1 }, rationale: 'Crossfade sh_0001 to sh_0002' }
            ]
          }
        ]
      },
      catalog,
      project,
      understanding,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.aiPlanOutput.shotSelections.map((s) => s.shotId)).toEqual(['sh_0001', 'sh_0002'])
    expect(ok.aiPlanOutput.shotSelections[0]?.sourceStartUs).toBe(c1.sourceStartUs)
    expect(ok.aiPlanOutput.shotSelections[0]?.sourceEndUs).toBe(c1.sourceEndUs)
    expect(ok.aiPlanOutput.shotSelections[0]?.momentId).toBe(c1.momentId)
    expect(ok.warnings.some((w) => w.includes('Excluded gym_shoulder_press'))).toBe(false)

    const compiled = compileCreativeEditPlanToDraft({
      plan: {
        schemaVersion: 1,
        planId: 'cpl_m1912_ok',
        projectId: project.id,
        mode: 'creative',
        selectedFormatId: 'workout_montage',
        selectedDirectionId: 'dir_1',
        assetIds: ['gym_shoulder_press', 'gym_lateral_raises'],
        customInstructions: '',
        planTitle: ok.aiPlanOutput.planTitle,
        creativeConcept: ok.aiPlanOutput.creativeConcept,
        intendedAudience: ok.aiPlanOutput.intendedAudience,
        emotionalTone: ok.aiPlanOutput.emotionalTone,
        openingHook: ok.aiPlanOutput.openingHook,
        pacingStrategy: ok.aiPlanOutput.pacingStrategy,
        audioStrategy: ok.aiPlanOutput.audioStrategy,
        rationale: ok.aiPlanOutput.rationale,
        confidence: ok.aiPlanOutput.confidence,
        estimatedOutputDurationUs: ok.estimatedOutputDurationUs,
        shotSelections: ok.aiPlanOutput.shotSelections,
        textSuggestions: [],
        unsupportedCapabilityWarnings: [],
        warnings: ok.warnings,
        provider: 'ollama',
        model: 'qwen3:4b',
        fallbackUsed: false,
        fallbackFrom: null,
        fallbackReason: null,
        projectFingerprint: FP,
        assetFingerprints: { gym_shoulder_press: FP, gym_lateral_raises: FP },
        generatedAt: new Date().toISOString()
      },
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_shoulder_press: a1, gym_lateral_raises: a2 },
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    for (const clip of compiled.draft.proposedClips) {
      expect(clip.provenanceStatus).toBe('verified')
      expect(clip.sourceStartUs).toBeGreaterThanOrEqual(clip.originalSceneStartUs!)
      expect(clip.sourceEndUs).toBeLessThanOrEqual(clip.originalSceneEndUs!)
    }
  })
})
