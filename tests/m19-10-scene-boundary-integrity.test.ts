import { describe, expect, it } from 'vitest'
import type { VisualActivityCurve } from '@shared/analysis'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import {
  validateCreativeEditPlanSemantics,
  type AiCreativePlanOutput,
  type CreativeEditPlan
} from '@shared/creativeEditPlan'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import {
  buildEditorialMomentsForAsset,
  validateMomentProvenance,
  validateSceneBoundaryIntegrity
} from '@shared/editorialMoments'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  type AssetFootageUnderstanding,
  type ProjectFootageUnderstanding,
  type UnifiedSceneSegment
} from '@shared/footageUnderstanding'
import type { Project } from '@shared/project'

const FP = 'b'.repeat(64)

function makeSceneSegment(params: {
  assetId: string
  sceneId: string
  startUs: number
  endUs: number
}): UnifiedSceneSegment {
  return {
    segmentId: `seg_${params.sceneId}`,
    assetId: params.assetId,
    sceneId: params.sceneId,
    startUs: params.startUs,
    endUs: params.endUs,
    durationUs: params.endUs - params.startUs,
    shotType: 'medium',
    contextCategories: ['gym_environment', 'workout_activity'],
    description: 'Lateral raises at mirror',
    mergedDescriptions: ['Lateral raises at mirror'],
    actionMoment: 'lateral raises',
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
      compositeScore: 0.95
    },
    summaryLine: 'Lateral raises'
  }
}

function makeFixture(): {
  project: Project
  assetUnd: AssetFootageUnderstanding
  otherAssetUnd: AssetFootageUnderstanding
  understanding: ProjectFootageUnderstanding
  curve: VisualActivityCurve
} {
  const now = new Date().toISOString()
  const sc1 = makeSceneSegment({ assetId: 'gym_lateral_raises', sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 })
  const sc2 = makeSceneSegment({ assetId: 'gym_lateral_raises', sceneId: 'sc_0002', startUs: 23_766_667, endUs: 24_333_333 })
  const sc3 = makeSceneSegment({ assetId: 'gym_lateral_raises', sceneId: 'sc_0003', startUs: 24_333_333, endUs: 25_733_333 })
  const otherSc = makeSceneSegment({ assetId: 'gym_intro', sceneId: 'sc_0001', startUs: 0, endUs: 11_966_667 })
  otherSc.hasSpeech = true
  otherSc.speechSegments = [
    { segmentId: 'sp_1', startUs: 50_000, endUs: 4_970_000, text: 'Let us hit shoulders.', language: 'en' }
  ]

  const assetUnd: AssetFootageUnderstanding = {
    schemaVersion: 1,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_m1910',
    assetId: 'gym_lateral_raises',
    assetFileName: 'gym_03_lateral_raises.mp4',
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
    sceneBoundaries: [
      { sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 },
      { sceneId: 'sc_0002', startUs: 23_766_667, endUs: 24_333_333 },
      { sceneId: 'sc_0003', startUs: 24_333_333, endUs: 25_733_333 }
    ],
    segments: [sc1, sc2, sc3],
    warnings: [],
    assetSummary: 'Lateral raises'
  }

  const otherAssetUnd: AssetFootageUnderstanding = {
    ...assetUnd,
    assetId: 'gym_intro',
    assetFileName: 'gym_01_vlog_intro.mp4',
    sourceDurationUs: 25_000_000,
    sceneBoundaries: [{ sceneId: 'sc_0001', startUs: 0, endUs: 11_966_667 }],
    segments: [otherSc]
  }

  const understanding: ProjectFootageUnderstanding = {
    schemaVersion: 1,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: 'proj_m1910',
    projectFingerprint: FP,
    computedAt: now,
    assetCount: 2,
    availableAssetCount: 2,
    missingAssetIds: [],
    reusedAssetIds: [],
    recomputedAssetIds: ['gym_lateral_raises', 'gym_intro'],
    totalDurationUs: 53_000_000,
    totalSegmentCount: 4,
    gymContentDetected: true,
    contextBreakdown: { workout_activity: 4 },
    shotBreakdown: { medium: 4 },
    uncertainSegmentCount: 0,
    repetitiveGroups: [],
    assets: [assetUnd, otherAssetUnd],
    warnings: [],
    projectSummary: 'M19.10 fixture'
  }

  const project: Project = {
    id: 'proj_m1910',
    name: 'M19.10 Fixture',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
    assets: [
      {
        id: 'gym_lateral_raises',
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
      },
      {
        id: 'gym_intro',
        path: 'C:\\fixtures\\gym_intro.mp4',
        mediaType: 'video',
        durationUs: 25_000_000,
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
    tracks: [{ id: 'v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] }]
  }

  const timestampsUs: number[] = []
  const motionScores: number[] = []
  const sharpnessScores: number[] = []
  const meanLumas: number[] = []
  for (let i = 0; i <= 50; i += 1) {
    const t = i * 500_000
    timestampsUs.push(t)
    let m = 0.0055
    let s = 3200
    if (i === 0) m = 0
    else if (t === 1_000_000 || t === 1_500_000) m = 0.032
    else if (t === 23_000_000 || t === 23_500_000) {
      m = 0.039
      s = 2850
    } else if (t >= 24_000_000) {
      m = 0.14
      s = 980
    }
    motionScores.push(m)
    sharpnessScores.push(s)
    meanLumas.push(95)
  }
  const curve: VisualActivityCurve = {
    sampleIntervalMs: 500,
    timestampsUs,
    motionScores,
    sharpnessScores,
    meanLumas
  }

  return { project, assetUnd, otherAssetUnd, understanding, curve }
}

function makePlan(shotOverrides: Partial<CreativeEditPlan['shotSelections'][number]>): CreativeEditPlan {
  return {
    schemaVersion: 1,
    planId: 'cpl_m1910',
    projectId: 'proj_m1910',
    mode: 'creative',
    selectedFormatId: 'workout_montage',
    selectedDirectionId: 'dir_m1910',
    assetIds: ['gym_lateral_raises'],
    customInstructions: '',
    planTitle: 'M19.10 Scene Boundary Test',
    creativeConcept: 'Strict scene validation',
    intendedAudience: 'Gym',
    emotionalTone: 'Energetic',
    openingHook: 'Lateral raises',
    pacingStrategy: 'Fast cuts',
    audioStrategy: 'music_first',
    rationale: 'Tests M19.10 rules',
    confidence: 0.9,
    estimatedOutputDurationUs: 2_000_000,
    shotSelections: [
      {
        shotId: 'sh_1',
        assetId: 'gym_lateral_raises',
        sceneId: 'sc_0001',
        sourceStartUs: 10_000_000,
        sourceEndUs: 12_000_000,
        role: 'hook',
        playbackRate: 1,
        rationale: 'Clean lateral raises (2.00s).',
        evidenceRefs: ['sc_0001'],
        recommendedEffects: [],
        requestedCapabilities: [],
        confidence: 0.95,
        ...shotOverrides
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
    assetFingerprints: { gym_lateral_raises: FP },
    generatedAt: new Date().toISOString()
  }
}

function toAiOutput(plan: CreativeEditPlan): AiCreativePlanOutput {
  return {
    selectedFormatId: plan.selectedFormatId,
    planTitle: plan.planTitle,
    creativeConcept: plan.creativeConcept,
    intendedAudience: plan.intendedAudience,
    emotionalTone: plan.emotionalTone,
    openingHook: plan.openingHook,
    pacingStrategy: plan.pacingStrategy,
    audioStrategy: plan.audioStrategy,
    rationale: plan.rationale,
    confidence: plan.confidence,
    shotSelections: plan.shotSelections,
    textSuggestions: plan.textSuggestions,
    requestedUnsupportedCapabilities: [],
    warnings: plan.warnings
  }
}

describe('M19.10 Strict Scene-Boundary Integrity & Editorial Moment Validation', () => {
  it('1. accepts a selection lying strictly inside its specified scene', () => {
    const { project, assetUnd, understanding, curve } = makeFixture()
    const plan = makePlan({ sourceStartUs: 10_000_000, sourceEndUs: 12_000_000 })
    const sem = validateCreativeEditPlanSemantics(
      toAiOutput(plan),
      { project, understanding, activityCurvesByAssetId: { gym_lateral_raises: curve } }
    )
    expect(sem.valid).toBe(true)

    const compiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd },
      activityCurvesByAssetId: { gym_lateral_raises: curve }
    })
    expect(compiled.ok).toBe(true)
  })

  it('2. rejects the exact M19.9 defect (ending beyond scene boundary: 23.46s–24.89s for sc_0001 [0–23.77s])', () => {
    const { project, assetUnd, understanding, curve } = makeFixture()
    const badPlan = makePlan({
      sceneId: 'sc_0001',
      sourceStartUs: 23_456_789,
      sourceEndUs: 24_890_123
    })

    const sem = validateCreativeEditPlanSemantics(
      toAiOutput(badPlan),
      { project, understanding, activityCurvesByAssetId: { gym_lateral_raises: curve } }
    )
    expect(sem.valid).toBe(false)
    expect(sem.errors.some((e) => e.includes('beyond scene "sc_0001" end boundary'))).toBe(true)

    // Compiler MUST reject rather than silently clamping into sc_0001!
    const compiled = compileCreativeEditPlanToDraft({
      plan: badPlan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd },
      activityCurvesByAssetId: { gym_lateral_raises: curve }
    })
    expect(compiled.ok).toBe(false)
    if (!compiled.ok) {
      expect(compiled.code).toBe('INVALID_PLAN')
      expect(compiled.errors.some((e) => e.includes('Cross-scene selections are rejected'))).toBe(true)
    }
  })

  it('3. rejects a selection beginning before its specified scene start boundary', () => {
    const check = validateSceneBoundaryIntegrity({
      shotId: 'sh_before',
      assetId: 'gym_lateral_raises',
      sceneId: 'sc_0002',
      sourceStartUs: 23_500_000, // before sc_0002 start (23_766_667)
      sourceEndUs: 24_200_000,
      sceneBoundary: { sceneId: 'sc_0002', startUs: 23_766_667, endUs: 24_333_333 },
      assetDurationUs: 28_000_000
    })
    expect(check.valid).toBe(false)
    expect(check.errors.some((e) => e.includes('before scene "sc_0002" start boundary'))).toBe(true)
  })

  it('4. rejects a selection crossing from sc_0002 into adjacent sc_0003 even without activityCurve', () => {
    const { project, assetUnd, understanding } = makeFixture()
    const badPlan = makePlan({
      sceneId: 'sc_0002',
      sourceStartUs: 23_800_000,
      sourceEndUs: 24_800_000 // crosses 24_333_333 into sc_0003!
    })
    const sem = validateCreativeEditPlanSemantics(
      toAiOutput(badPlan),
      { project, understanding }
    )
    expect(sem.valid).toBe(false)
    expect(sem.errors.some((e) => e.includes('beyond scene "sc_0002" end boundary'))).toBe(true)

    const compiled = compileCreativeEditPlanToDraft({
      plan: badPlan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd }
    })
    expect(compiled.ok).toBe(false)
  })

  it('5. accepts and transparently reports a valid deterministic adjustment strictly inside the same scene', () => {
    const { project, assetUnd, curve } = makeFixture()
    // Entirely inside sc_0001 [0, 23_766_667], but reaches trailing walk-away spike [22.7–23.77s]
    const plan = makePlan({
      sceneId: 'sc_0001',
      sourceStartUs: 19_000_000,
      sourceEndUs: 23_700_000
    })
    const compiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd },
      activityCurvesByAssetId: { gym_lateral_raises: curve }
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const clip = compiled.draft.proposedClips[0]!
    expect(clip.adjustedByValidation).toBe(true)
    expect(clip.adjustmentReason).toContain('trimmed trailing walk-away/occlusion')
    expect(clip.sourceStartUs).toBeGreaterThanOrEqual(0)
    expect(clip.sourceEndUs).toBeLessThan(23_000_000)
    expect(clip.originalSceneStartUs).toBe(0)
    expect(clip.originalSceneEndUs).toBe(23_766_667)
  })

  it('6. rejects a candidate momentId paired with a different scene or asset', () => {
    const { project, assetUnd, otherAssetUnd, understanding, curve } = makeFixture()
    const introMoments = buildEditorialMomentsForAsset({
      understanding: otherAssetUnd,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!
    })
    expect(introMoments.some((m) => m.momentId === 'mm_sc_0001_sp1')).toBe(true)

    const provCrossAsset = validateMomentProvenance({
      shotId: 'sh_bad_prov',
      assetId: 'gym_lateral_raises',
      sceneId: 'sc_0001',
      sourceStartUs: 10_000_000,
      sourceEndUs: 12_000_000,
      momentId: 'mm_sc_0001_sp1', // belongs to gym_intro!
      sceneBoundary: { sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 },
      knownMoments: introMoments
    })
    expect(provCrossAsset.valid).toBe(false)
    expect(provCrossAsset.errors.some((e) => e.includes('belongs to asset="gym_intro"'))).toBe(true)

    // Cross-scene originalSceneEndUs mismatch rejected in both semantic validation and compiler
    const badBoundsPlan = makePlan({
      sceneId: 'sc_0001',
      sourceStartUs: 10_000_000,
      sourceEndUs: 12_000_000,
      originalSceneStartUs: 0,
      originalSceneEndUs: 25_000_000 // wrong end boundary!
    })
    const sem = validateCreativeEditPlanSemantics(
      toAiOutput(badBoundsPlan),
      { project, understanding, activityCurvesByAssetId: { gym_lateral_raises: curve } }
    )
    expect(sem.valid).toBe(false)
    expect(sem.errors.some((e) => e.includes('originalSceneEndUs'))).toBe(true)

    const compiled = compileCreativeEditPlanToDraft({
      plan: badBoundsPlan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd }
    })
    expect(compiled.ok).toBe(false)
  })

  it('7. keeps legacy plans without sceneId backward-compatible while strictly enforcing asset duration bounds', () => {
    const { project, assetUnd } = makeFixture()
    const validLegacy = makePlan({
      sceneId: null,
      sourceStartUs: 5_000_000,
      sourceEndUs: 7_500_000
    })
    const okRes = compileCreativeEditPlanToDraft({
      plan: validLegacy,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd }
    })
    expect(okRes.ok).toBe(true)

    const outOfAssetLegacy = makePlan({
      sceneId: null,
      sourceStartUs: 25_000_000,
      sourceEndUs: 29_500_000 // exceeds 28s asset duration!
    })
    const badRes = compileCreativeEditPlanToDraft({
      plan: outOfAssetLegacy,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd }
    })
    expect(badRes.ok).toBe(false)
    if (!badRes.ok) expect(badRes.code).toBe('INVALID_PLAN')
  })

  it('8. M19.11 explicit provenance policy: rejects invented momentId when catalog exists, marks unavailable without catalog, verifies exact matches', () => {
    const { project, assetUnd, understanding, curve } = makeFixture()
    const moments = buildEditorialMomentsForAsset({
      understanding: assetUnd,
      activityCurve: curve,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    })
    const validMoment = moments.find((m) => m.sceneId === 'sc_0001')!

    // Invented momentId MUST be rejected with status 'invalid' when catalog is available
    const invented = validateMomentProvenance({
      shotId: 'sh_inv',
      assetId: 'gym_lateral_raises',
      sceneId: 'sc_0001',
      sourceStartUs: validMoment.startUs,
      sourceEndUs: validMoment.endUs,
      momentId: 'mm_hallucinated_999',
      sceneBoundary: { sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 },
      knownMoments: moments
    })
    expect(invented.valid).toBe(false)
    expect(invented.status).toBe('invalid')
    expect(invented.errors.some((e) => e.includes('mm_hallucinated_999'))).toBe(true)

    // Without catalog, arbitrary momentId is NOT treated as verified (unavailable + warning)
    const noCatalog = validateMomentProvenance({
      shotId: 'sh_nocat',
      assetId: 'gym_lateral_raises',
      sceneId: 'sc_0001',
      sourceStartUs: validMoment.startUs,
      sourceEndUs: validMoment.endUs,
      momentId: 'mm_unverified_1',
      sceneBoundary: { sceneId: 'sc_0001', startUs: 0, endUs: 23_766_667 },
      knownMoments: []
    })
    expect(noCatalog.valid).toBe(true)
    expect(noCatalog.status).toBe('unavailable')
    expect(noCatalog.warnings.length).toBeGreaterThan(0)

    // Valid exact moment resolves to 'verified' in both validator and compiled draft
    const exactPlan = makePlan({
      sceneId: 'sc_0001',
      sourceStartUs: validMoment.startUs,
      sourceEndUs: validMoment.endUs,
      momentId: validMoment.momentId,
      originalSceneStartUs: validMoment.originalSceneStartUs,
      originalSceneEndUs: validMoment.originalSceneEndUs
    })
    const sem = validateCreativeEditPlanSemantics(toAiOutput(exactPlan), {
      project,
      understanding,
      activityCurvesByAssetId: { gym_lateral_raises: curve }
    })
    expect(sem.valid).toBe(true)

    const compiled = compileCreativeEditPlanToDraft({
      plan: exactPlan,
      project,
      currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { gym_lateral_raises: assetUnd },
      activityCurvesByAssetId: { gym_lateral_raises: curve }
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    expect(compiled.draft.proposedClips[0]?.provenanceStatus).toBe('verified')
  })
})
