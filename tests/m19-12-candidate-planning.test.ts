import { buildEditorialBudget, validateEditorialBudget } from '@shared/editorialBudget'
import { materializeWithEditorialRepair } from '@shared/editorialRepair'
import { validateStoryRoleOrdering, type CanonicalStoryRole } from '@shared/creativeEditPlan'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { VisualActivityCurve } from '@shared/analysis'
import {
  buildAutoCandidateSelectionOutputSchema,
  buildAutoFormatSelectionJsonSchema,
  buildAutoFormatSelectionOutputSchema,
  buildCandidateSelectionJsonSchema,
  buildCandidateSelectionOutputSchema,
  buildPlanningCandidateCatalog,
  isExerciseCandidate,
  materializePlanFromCandidates,
  normalizeCandidateStoryRoles,
  sanitizeUserFacingWarnings,
  scoreCandidateVisualQuality,
  type PlanningCandidate,
  type PlanningCandidateCatalog
} from '@shared/candidatePlanning'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import { buildModeInstructions, TRANSCRIPT_CAPTION_REQUEST } from '@shared/studioModes'
import type { CreativeEditPlan } from '@shared/creativeEditPlan'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  type AssetFootageUnderstanding,
  type ProjectFootageUnderstanding,
  type UnifiedSceneSegment
} from '@shared/footageUnderstanding'
import type { Project } from '@shared/project'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import { CreativePlanService } from '../src/main/services/ai/creativePlanService'
import { CreativePlanStore } from '../src/main/services/ai/creativePlanStore'
import type { AiProvider } from '../src/main/services/ai/types'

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


function makeLongGameplayFixture() {
  const { project, understanding, a1 } = makeFixture()
  const durationUs = 923_000_000
  const segments = Array.from({length:20}, (_,i) => {
    const startUs = 10_000_000 + i * 40_000_000
    const endUs = startUs + 6_500_000
    return { ...makeSeg(a1.assetId, `game_${i}`, startUs, endUs),
      contextCategories: [], description: 'Observed gameplay action', mergedDescriptions: ['Gameplay action'],
      labels: ['gameplay'], actionMoment: 'Gameplay sequence', isGymContent: false, summaryLine: 'Gameplay',
      modelInterpretation: {
        provider: 'ollama' as const, model: 'test', promptVersion: '1', isGymContent: false,
        blur: i === 19, poorExposure: false, cameraShake: false, occlusion: false,
        framingQuality: 'good' as const, duplicateOrRedundant: false, qualityNotes: null
      }
    }
  })
  const asset = { ...a1, assetFileName:'gameplay.mp4', sourceDurationUs:durationUs, gymContentDetected:false,
    segments, sceneBoundaries:segments.map(s=>({sceneId:s.sceneId!,startUs:s.startUs,endUs:s.endUs})) }
  project.assets = [{ ...project.assets[0]!, durationUs }]
  Object.assign(understanding, { assets:[asset], gymContentDetected:false, assetCount:1, availableAssetCount:1,
    totalDurationUs:durationUs, totalSegmentCount:segments.length, contextBreakdown:{}, recomputedAssetIds:[asset.assetId] })
  const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('custom')!
  const catalog = buildPlanningCandidateCatalog({ project, understanding, formatProfile,
    maxCandidates:20, maxMomentsPerScene:2, diversifyTemporally:true, allowRepeatedSceneSlices:false })
  const budget = buildEditorialBudget({ candidates:catalog.candidates, formatId:'custom', targetShotUs:formatProfile.preferredPacing.targetShotUs })
  return { project, understanding, catalog, budget }
}

describe('Automatic editorial repair for long gaming footage', () => {
  const metadata = {
    planTitle:'Gaming highlights', creativeConcept:'Gameplay story', intendedAudience:'Game viewers',
    emotionalTone:'Energetic', openingHook:'Opening action', pacingStrategy:'Dynamic cuts',
    audioStrategy:'ambient' as const, rationale:'Select observed gameplay.', confidence:0.9, warnings:[]
  }
  it('repairs the reported 52-second plan into the unchanged 12–18 second auto range without repeating footage', () => {
    const f = makeLongGameplayFixture()
    expect(f.budget.minUs).toBe(12_000_000)
    expect(f.budget.maxUs).toBe(18_000_000)
    const clean = f.catalog.candidates.filter(c=>!c.walkAwayOrBlurRisk).slice(0,8)
    expect(clean).toHaveLength(8)
    const selections = clean.map((c,i)=>({
      candidateId:c.candidateId, role:(i===0?'hook':i===7?'ending':'main') as CanonicalStoryRole, playbackRate:1,
      rationale:'Observed action', recommendedEffects:[]
    }))
    const input = {...f,selection:{...metadata,selections},repairStoryRoles:true}
    const raw = materializePlanFromCandidates(input)
    expect(raw.ok && raw.estimatedOutputDurationUs).toBe(52_000_000)
    const repaired = materializeWithEditorialRepair(input)
    expect(repaired.repaired).toBe(true)
    expect(repaired.materialized.ok).toBe(true)
    if (!repaired.materialized.ok) throw new Error(repaired.materialized.errors.join('; '))
    expect(repaired.materialized.estimatedOutputDurationUs).toBeGreaterThanOrEqual(f.budget.minUs!)
    expect(repaired.materialized.estimatedOutputDurationUs).toBeLessThanOrEqual(f.budget.maxUs!)
    expect(repaired.materialized.warnings.join(' ')).toContain('Adjusted AI shot selection')
    const selected = repaired.selection.selections.map(s=>f.catalog.byId.get(s.candidateId)!)
    expect(new Set(selected.map(c=>c.candidateId)).size).toBe(selected.length)
    expect(repaired.materialized.aiPlanOutput.shotSelections.map(s=>[s.sourceStartUs,s.sourceEndUs]))
      .toEqual(selected.map(c=>[c.sourceStartUs,c.sourceEndUs]))
    expect(selected.every(c=>!c.walkAwayOrBlurRisk)).toBe(true)
    expect(validateEditorialBudget({budget:f.budget,actualDurationUs:repaired.materialized.estimatedOutputDurationUs,selectedCandidates:selected}).errors).toEqual([])
  })

  it('replaces a blur-flagged ending and retains a valid existing selection unchanged', () => {
    const f = makeLongGameplayFixture()
    const clean = f.catalog.candidates.filter(c=>!c.walkAwayOrBlurRisk)
    const risk = f.catalog.candidates.find(c=>c.walkAwayOrBlurRisk)!
    expect(risk).toBeDefined()
    const pick = (c:PlanningCandidate, role:CanonicalStoryRole) =>
      ({candidateId:c.candidateId,role,playbackRate:1,rationale:'Observed action',recommendedEffects:[]})
    const invalid = {...metadata,selections:[pick(clean[0]!,'hook'),pick(risk,'ending')]}
    const input = {...f,selection:invalid,repairStoryRoles:true}
    const repaired = materializeWithEditorialRepair(input)
    expect(repaired.repaired).toBe(true)
    expect(repaired.materialized.ok).toBe(true)
    expect(repaired.selection.selections.every(s=>!f.catalog.byId.get(s.candidateId)!.walkAwayOrBlurRisk)).toBe(true)
    const valid = {...metadata,selections:[pick(clean[0]!,'hook'),pick(clean[1]!,'ending')]}
    const unchanged = materializeWithEditorialRepair({...input,selection:valid})
    expect(unchanged.repaired).toBe(false)
    expect(unchanged.materialized.ok).toBe(true)
    expect(unchanged.selection).toEqual(valid)
    const duplicate = {...metadata,selections:[pick(clean[0]!,'hook'),pick(clean[0]!,'ending')]}
    const rejected = materializeWithEditorialRepair({...input,selection:duplicate})
    expect(rejected.repaired).toBe(false)
    expect(rejected.materialized.ok).toBe(false)
    const invalidFx = { ...invalid, selections: invalid.selections.map((s,i)=>i===1?{
      ...s,recommendedEffects:[{toolId:'not-a-tool',params:{x:1},rationale:'Invalid'}]
    }:s) }
    expect(materializeWithEditorialRepair({...input,selection:invalidFx}).repaired).toBe(false)
  })
})

it('normalizes the nine-shot story-order failure reported in AI Studio', () => {
  for (const roles of [
    ['hook', 'setup', 'context', 'main', 'main', 'peak', 'ending', 'main', 'main'],
    ['hook', 'setup', 'main', 'main', 'peak', 'ending', 'hook', 'setup', 'context'],
    ['hook', 'setup', 'main', 'main', 'peak', 'ending', 'context', 'main', 'peak']
  ] as CanonicalStoryRole[][]) {
    const toShots = (labels: CanonicalStoryRole[]) => labels.map((role, i) => ({ shotId: String(i), role }))
    expect(validateStoryRoleOrdering(toShots(roles), 'gym_vlog').errors.length).toBeGreaterThan(0)
    const repaired = normalizeCandidateStoryRoles(roles, 'gym_vlog')
    expect(validateStoryRoleOrdering(toShots(repaired), 'gym_vlog').errors).toEqual([])
    expect(repaired).toHaveLength(9)
    expect(repaired[0]).toBe('hook')
    expect(repaired[8]).toBe('ending')
  }
  const valid: CanonicalStoryRole[] = ['hook', 'setup', 'main', 'main', 'ending']
  expect(normalizeCandidateStoryRoles(valid, 'gym_vlog')).toEqual(valid)
})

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

    const expanded = buildPlanningCandidateCatalog({
      project, understanding, formatProfile,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve },
      maxMomentsPerScene: 8, maxCandidates: 36, allowRepeatedSceneSlices: true
    })
    expect(expanded.candidates.length).toBeGreaterThan(catalog.candidates.length)
    for (const old of catalog.allEditorialMoments) {
      expect(expanded.allEditorialMoments).toContainEqual(old)
    }
    for (const candidate of expanded.candidates) {
      for (const other of expanded.candidates) {
        if (candidate.candidateId === other.candidateId || candidate.assetId !== other.assetId) continue
        expect(Math.min(candidate.sourceEndUs, other.sourceEndUs) - Math.max(candidate.sourceStartUs, other.sourceStartUs)).toBeLessThanOrEqual(0)
      }
    }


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

    // Screenshot-style invalid story labels are repaired on AI output only;
    // all other validation remains strict. The selected candidate intervals are untouched.
    const badRoleSelection = { ...base, selections: [
      { candidateId: c1.candidateId, role: 'ending' as const, playbackRate: 1, rationale: 'First', recommendedEffects: [] },
      { candidateId: c2.candidateId, role: 'hook' as const, playbackRate: 1, rationale: 'Last', recommendedEffects: [] }
    ] }
    const repaired = materializePlanFromCandidates({
      selection: badRoleSelection, catalog, project, understanding, repairStoryRoles: true,
      activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve }
    })
    expect(repaired.ok).toBe(true)
    if (repaired.ok) {
      expect(repaired.aiPlanOutput.shotSelections.map((shot) => [shot.role, shot.assetId, shot.sourceStartUs, shot.sourceEndUs])).toEqual([
        ['hook', c1.assetId, c1.sourceStartUs, c1.sourceEndUs],
        ['ending', c2.assetId, c2.sourceStartUs, c2.sourceEndUs]
      ])
      expect(repaired.warnings.some((warning) => warning.includes('Normalized story labels'))).toBe(true)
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

  it('compiles only complete real transcript segments to the retained timeline when captions are enabled', () => {
    const {project, a1} = makeFixture()
    const speech = { segmentId:'spoken', startUs:2_200_000, endUs:3_600_000, text:'Today we train shoulders.', language:'en' }
    a1.segments[0]!.speechSegments = [speech, speech, {segmentId:'partial',startUs:3_900_000,endUs:5_500_000,text:'This sentence crosses the cut.',language:'en'}]
    a1.segments[0]!.hasSpeech = true
    const plan: CreativeEditPlan = {
      schemaVersion:1, planId:'cpl_cap_test',projectId:project.id,mode:'auto', selectedFormatId:'gym_vlog', selectedDirectionId:null,
      assetIds:[a1.assetId], customInstructions:TRANSCRIPT_CAPTION_REQUEST,planTitle:'Vlog',creativeConcept:'Speech',intendedAudience:'Fitness viewers',
      emotionalTone:'Natural',openingHook:'Introduction',pacingStrategy:'Natural speech',audioStrategy:'speech_first',
      rationale:'Retain the spoken introduction.',confidence:0.8,estimatedOutputDurationUs:2_000_000,
      shotSelections:[{shotId:'s1',assetId:a1.assetId,sceneId:null,sourceStartUs:2_000_000,sourceEndUs:4_000_000,role:'hook',playbackRate:1,
        rationale:'Complete introduction',evidenceRefs:[],recommendedEffects:[],requestedCapabilities:[],confidence:0.8}],
      textSuggestions:[],unsupportedCapabilityWarnings:[],warnings:[],provider:'ollama',model:'test',
      fallbackUsed:false,fallbackFrom:null,fallbackReason:null,projectFingerprint:FP,assetFingerprints:{[a1.assetId]:FP},generatedAt:new Date().toISOString()
    }
    const result = compileCreativeEditPlanToDraft({plan,project,currentProjectFingerprint:FP,assetUnderstandingsByAssetId:{[a1.assetId]:a1}})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.proposedTextOverlays).toHaveLength(1)
    expect(result.draft.proposedTextOverlays[0]).toMatchObject({kind:'caption',text:speech.text,startUs:200_000,endUs:1_600_000})
    const disabled = compileCreativeEditPlanToDraft({plan:{...plan,customInstructions:''},project,currentProjectFingerprint:FP,assetUnderstandingsByAssetId:{[a1.assetId]:a1}})
    expect(disabled.ok && disabled.draft.proposedTextOverlays).toEqual([])
  })

  it('compiles a 60-second nine-shot edit from separated observed windows of one 48-minute physical scene', () => {
    const { project, understanding, a1 } = makeFixture()
    const durationUs = 2_897_000_000
    const sceneId = 'sc_long'
    project.assets = [{ ...project.assets[0]!, durationUs }]
    const asset = {
      ...a1, sourceDurationUs: durationUs,
      sceneBoundaries: [{ sceneId, startUs: 0, endUs: durationUs }],
      segments: Array.from({ length: 36 }, (_, i) => ({
        ...makeSeg(a1.assetId, sceneId, 10_000_000 + i * 80_000_000, 16_666_667 + i * 80_000_000),
        segmentId: `useg_${i}`,
        description: `Observed exercise ${i}`
      }))
    }
    understanding.assets = [asset]
    understanding.assetCount = 1
    understanding.totalDurationUs = durationUs
    const format = DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!
    const catalog = buildPlanningCandidateCatalog({ project, understanding, formatProfile: format,
      maxCandidates: 36, maxMomentsPerScene: 4, diversifyTemporally: true, allowRepeatedSceneSlices: true })
    expect(catalog.candidates.length).toBeGreaterThanOrEqual(9)
    expect(new Set(catalog.candidates.map((cand) => cand.momentId)).size).toBe(catalog.candidates.length)
    const chosen = catalog.candidates.slice(0, 9)
    const invalidRoles: CanonicalStoryRole[] = ['hook', 'setup', 'context', 'main', 'peak', 'ending', 'context', 'main', 'peak']
    const materialized = materializePlanFromCandidates({
      selection: {
        planTitle: 'Long workout', creativeConcept: 'Workout progression', intendedAudience: 'Fitness',
        emotionalTone: 'Focused', openingHook: 'Exercise opening', pacingStrategy: 'Steady gym progression',
        audioStrategy: 'speech_first', rationale: 'Select different observed workout moments.', confidence: 0.9,
        selections: chosen.map((cand, i) => ({ candidateId: cand.candidateId, role: invalidRoles[i]!,
          playbackRate: 1, rationale: 'Observed workout', recommendedEffects: [] })), warnings: []
      },
      catalog, project, understanding, repairStoryRoles: true
    })
    if (!materialized.ok) throw new Error(materialized.errors.join('; '))
    expect(materialized.aiPlanOutput.shotSelections.map((s) => [s.sourceStartUs, s.sourceEndUs]))
      .toEqual(chosen.map((c) => [c.sourceStartUs, c.sourceEndUs]))
    expect(materialized.estimatedOutputDurationUs / 1_000_000).toBeCloseTo(60, 1)
    const budget = buildEditorialBudget({ candidates: catalog.candidates, requestedUs: 60_000_000, formatId: format.id, targetShotUs: 4_500_000 })
    expect(validateEditorialBudget({ budget, actualDurationUs: materialized.estimatedOutputDurationUs, selectedCandidates: chosen }).errors).toEqual([])
    const plan = {
      ...materialized.aiPlanOutput, schemaVersion: 1 as const, planId: 'long_test_plan',
      projectId: project.id, mode: 'auto' as const, selectedDirectionId: null, assetIds: [asset.assetId],
      customInstructions: '', estimatedOutputDurationUs: materialized.estimatedOutputDurationUs,
      unsupportedCapabilityWarnings: [], provider: 'ollama' as const, model: 'qwen3:4b',
      fallbackUsed: false, fallbackFrom: null, fallbackReason: null, projectFingerprint: FP,
      assetFingerprints: { [asset.assetId]: FP }, generatedAt: new Date().toISOString()
    }
    const compiled = compileCreativeEditPlanToDraft({ plan, project, currentProjectFingerprint: FP,
      assetUnderstandingsByAssetId: { [asset.assetId]: asset } })
    if (!compiled.ok) throw new Error(compiled.errors.join('; '))
    expect(compiled.draft.proposedClips).toHaveLength(9)
    expect(compiled.draft.proposedClips.every((clip) => clip.provenanceStatus === 'verified')).toBe(true)
    expect(compiled.draft.executionReport.totalOutputDurationUs / 1_000_000).toBeCloseTo(60, 1)
  })

  it('diversifies Auto Edit candidates across assets and temporal buckets (head, mid, tail)', () => {
    const now = new Date().toISOString()
    const scenes = [
      { sceneId: 'sc_0001', startUs: 0, endUs: 3_000_000, score: 0.99 },
      { sceneId: 'sc_0002', startUs: 3_000_000, endUs: 6_000_000, score: 0.98 },
      { sceneId: 'sc_0003', startUs: 15_000_000, endUs: 18_000_000, score: 0.72 },
      { sceneId: 'sc_0004', startUs: 27_000_000, endUs: 30_000_000, score: 0.65 }
    ]
    const makeMultiAsset = (id: string): AssetFootageUnderstanding => ({
      schemaVersion: 1,
      aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
      projectId: 'proj_div',
      assetId: id,
      assetFileName: `${id}.mp4`,
      assetFingerprint: FP,
      datasetFingerprint: FP,
      sourceAvailable: true,
      computedAt: now,
      fromCache: false,
      metadata: null,
      statuses: { scenes: 'completed', visual: 'completed', sceneUnderstanding: 'completed', speech: 'completed', audio: 'completed' },
      sourceDurationUs: 30_000_000,
      gymContentDetected: true,
      gymConfidence: 0.95,
      speechCoverageRatio: 0,
      audioMetrics: null,
      sceneBoundaries: scenes.map(({ sceneId, startUs, endUs }) => ({ sceneId, startUs, endUs })),
      segments: scenes.map((s) => ({
        ...makeSeg(id, s.sceneId, s.startUs, s.endUs),
        qualityScores: { ...makeSeg(id, s.sceneId, s.startUs, s.endUs).qualityScores, compositeScore: s.score }
      })),
      warnings: [],
      assetSummary: id
    })
    const a1 = makeMultiAsset('asset_a')
    const a2 = makeMultiAsset('asset_b')
    const understanding: ProjectFootageUnderstanding = {
      schemaVersion: 1,
      aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
      projectId: 'proj_div',
      projectFingerprint: FP,
      computedAt: now,
      assetCount: 2,
      availableAssetCount: 2,
      missingAssetIds: [],
      reusedAssetIds: [],
      recomputedAssetIds: ['asset_a', 'asset_b'],
      totalDurationUs: 60_000_000,
      totalSegmentCount: 8,
      gymContentDetected: true,
      contextBreakdown: { workout_activity: 8 },
      shotBreakdown: { medium: 8 },
      uncertainSegmentCount: 0,
      repetitiveGroups: [],
      assets: [a1, a2],
      warnings: [],
      projectSummary: 'Diversity fixture'
    }
    const project: Project = {
      id: 'proj_div',
      name: 'Diversity',
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      assets: ['asset_a', 'asset_b'].map((id) => ({
        id,
        path: `C:\\fixtures\\${id}.mp4`,
        mediaType: 'video' as const,
        durationUs: 30_000_000,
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
      })),
      tracks: [{ id: 'v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] }]
    }

    const catalog = buildPlanningCandidateCatalog({
      project,
      understanding,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!,
      maxCandidates: 6,
      maxMomentsPerScene: 1,
      diversifyTemporally: true
    })

    // Both assets represented in first 2 slots, and head + mid + tail scenes covered (not just first scenes)
    expect(new Set(catalog.candidates.slice(0, 2).map((c) => c.assetId))).toEqual(new Set(['asset_a', 'asset_b']))
    const coveredScenes = new Set(catalog.candidates.map((c) => c.sceneId))
    expect(coveredScenes.has('sc_0001')).toBe(true)
    expect(coveredScenes.has('sc_0003')).toBe(true)
    expect(coveredScenes.has('sc_0004')).toBe(true)
  })

  it('validates Auto Edit format before planning and enforces candidate-constrained retries & rejections', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-p1-auto-'))
    try {
      const { project, understanding, curve } = makeFixture()
      // Verify format schemas reject unknown format IDs & injected keys
      const allowed = ['workout_montage', 'gym_vlog', 'custom']
      const fmtSchema = buildAutoFormatSelectionOutputSchema(allowed)
      const fmtJsonSchema = buildAutoFormatSelectionJsonSchema(allowed)
      expect((fmtJsonSchema.properties as Record<string, any>).selectedFormatId.enum).toEqual(allowed)
      expect(fmtSchema.safeParse({ selectedFormatId: 'unknown_fmt', rationale: 'nope' }).success).toBe(false)
      expect(fmtSchema.safeParse({ selectedFormatId: 'custom', rationale: 'ok', extra: 1 }).success).toBe(false)

      // Auto Edit candidate schema rejects unknown IDs, model-supplied assetId/timestamps, and string params
      const cat = buildPlanningCandidateCatalog({
        project,
        understanding,
        formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!,
        activityCurvesByAssetId: { gym_shoulder_press: curve, gym_lateral_raises: curve },
        diversifyTemporally: true
      })
      const autoCandSchema = buildAutoCandidateSelectionOutputSchema(cat)
      const baseAuto = {
        planTitle: 'Auto Montage',
        creativeConcept: 'Action edit',
        intendedAudience: 'Gym',
        emotionalTone: 'Energetic',
        openingHook: 'Press peak',
        pacingStrategy: 'Fast cuts',
        audioStrategy: 'music_first' as const,
        rationale: 'Balanced multi-asset edit.',
        confidence: 0.9,
        warnings: []
      }
      expect(
        autoCandSchema.safeParse({
          ...baseAuto,
          selections: [{ candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'ok', recommendedEffects: [], assetId: 'gym_shoulder_press' }]
        }).success
      ).toBe(false)
      expect(
        autoCandSchema.safeParse({
          ...baseAuto,
          selections: [{ candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'ok', recommendedEffects: [], sourceStartUs: 0 }]
        }).success
      ).toBe(false)

      const makeAutoService = (responder: (req: Parameters<AiProvider['generateText']>[0], callIdx: number) => string, und: ProjectFootageUnderstanding, refs: import("@shared/editorialKnowledge").ReferenceMetrics[] = []) => {
        let calls = 0
        const recorded: Array<Parameters<AiProvider['generateText']>[0]> = []
        const stubProvider: AiProvider = {
          id: 'ollama',
          checkHealth: async () => ({ provider: 'ollama', ok: true, configured: true, endpoint: null, version: null, latencyMs: 1, availableModels: [], selectedModelAvailable: true, error: null, checkedAt: new Date().toISOString() }),
          listModels: async () => [],
          generateText: async (req) => {
            recorded.push(req)
            const text = responder(req, calls++)
            return {
              provider: 'ollama',
              model: 'qwen3:4b',
              text,
              finishReason: 'stop',
              usage: null,
              elapsedMs: 1,
              fallbackUsed: false,
              fallbackFrom: null,
              fallbackReason: null
            }
          }
        }
        const sub = path.join(tempDir, `run_${Math.random().toString(36).slice(2, 8)}`)
        const settingsStore = new AiSettingsStore(path.join(sub, 'settings.json'))
        const credStore = new AiCredentialStore(path.join(sub, 'creds.json'), {
          isEncryptionAvailable: () => true,
          encryptString: (s: string) => Buffer.from(s),
          decryptString: (b: Buffer) => b.toString('utf8')
        })
        const aiProviderService = new AiProviderService({
          settingsStore,
          credentialStore: credStore,
          groqProvider: stubProvider,
          ollamaProvider: stubProvider
        })
        const fakeQueue = {
          getAssetIntelligenceOverview: async (_pid: string, assetId: string) => ({
            audio: { status: 'not_started', job: null },
            visual: { status: 'completed', job: { result: { activityCurve: curve } } },
            scenes: { status: 'not_started', job: null },
            assetId
          })
        } as any
        const fakeFu = {
          buildProjectUnderstanding: async () => und,
          getProjectUnderstanding: async () => und
        } as any
        const service = new CreativePlanService({
          aiProviderService,
          analysisJobQueue: fakeQueue,
          footageUnderstandingService: fakeFu,
          store: new CreativePlanStore(path.join(sub, 'plans.json')),
          maxCorrectionRetries: 2,
          referenceLibrary: { metrics: async () => refs }
        })
        return { service, recorded }
      }

      // 1. Format invalid on attempt 1 -> retries -> valid workout_montage -> Step 2 rejects bad assetId/dup/unknown -> succeeds on retry
      const { service: s1, recorded: r1 } = makeAutoService((req, _idx) => {
        const isFmt = (req.systemPrompt ?? '').includes('Step 1: Format Selection')
        if (isFmt) {
          const fmtAttempt = r1.filter((x) => (x.systemPrompt ?? '').includes('Step 1: Format Selection')).length
          if (fmtAttempt === 1) return JSON.stringify({ selectedFormatId: 'made_up_format', rationale: 'Invalid' })
          return JSON.stringify({ selectedFormatId: 'workout_montage', rationale: 'Strong workout actions.' })
        }
        const planAttempt = r1.filter((x) => (x.systemPrompt ?? '').includes('Candidate-Constrained Auto Edit')).length
        if (planAttempt === 1) {
          // Model tries to inject assetId and unknown candidateId
          return JSON.stringify({
            ...baseAuto,
            selections: [{ candidateId: 'C999', role: 'hook', playbackRate: 1, rationale: 'bad', recommendedEffects: [], assetId: 'hacked' }]
          })
        }
        if (planAttempt === 2) {
          // Duplicate candidateId
          return JSON.stringify({
            ...baseAuto,
            selections: [
              { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'first', recommendedEffects: [] },
              { candidateId: 'C1', role: 'ending', playbackRate: 1, rationale: 'dup', recommendedEffects: [] }
            ]
          })
        }
        return JSON.stringify({
          ...baseAuto,
          selections: [
            { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'Opening press', recommendedEffects: [] },
            { candidateId: 'C2', role: 'ending', playbackRate: 1, rationale: 'Closing lateral raises', recommendedEffects: [] }
          ]
        })
      }, understanding)

      const autoPlan = await s1.generateAutoPlan({ project, provider: 'ollama', model: 'qwen3:4b' })
      expect(autoPlan.mode).toBe('auto')
      expect(autoPlan.selectedFormatId).toBe('workout_montage')
      expect(autoPlan.selectedDirectionId).toBeNull()
      expect(autoPlan.shotSelections.map((s) => s.shotId)).toEqual(['sh_0001', 'sh_0002'])
      expect(new Set(autoPlan.assetIds)).toEqual(new Set(['gym_shoulder_press', 'gym_lateral_raises']))
      expect(autoPlan.shotSelections[0]?.momentId).toBeTruthy()
      expect(r1.length).toBe(5) // 2 format calls + 3 candidate calls

      // 2. Bounded retry exhaustion when model keeps sending bad effect params
      const { service: s2, recorded: r2 } = makeAutoService((req) => {
        if ((req.systemPrompt ?? '').includes('Step 1: Format Selection')) {
          return JSON.stringify({ selectedFormatId: 'workout_montage', rationale: 'Valid' })
        }
        return JSON.stringify({
          ...baseAuto,
          selections: [
            {
              candidateId: 'C1',
              role: 'hook',
              playbackRate: 1,
              rationale: 'bad fx',
              recommendedEffects: [
                { toolId: 'transition.fade', params: { kind: 'fade', durationUs: 400_000, audioCrossfade: 1 }, rationale: 'bad' }
              ]
            }
          ]
        })
      }, understanding)
      await expect(s2.generateAutoPlan({ project, provider: 'ollama', model: 'qwen3:4b' })).rejects.toThrow(
        /failed validation after 3 attempt/i
      )
      expect(r2.length).toBe(4) // 1 format call + 3 bounded candidate attempts

      // 3. Non-gym footage excludes fitness formats from Step 1 JSON schema enum
      const nonGymUnd: ProjectFootageUnderstanding = { ...understanding, gymContentDetected: false }
      const { service: s3, recorded: r3 } = makeAutoService((req) => {
        if ((req.systemPrompt ?? '').includes('Step 1: Format Selection')) {
          return JSON.stringify({ selectedFormatId: 'custom', rationale: 'Non-gym footage.' })
        }
        return JSON.stringify({
          ...baseAuto,
          selections: [
            { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'Open', recommendedEffects: [] },
            { candidateId: 'C2', role: 'ending', playbackRate: 1, rationale: 'Close', recommendedEffects: [] }
          ]
        })
      }, nonGymUnd)
      const nonGymPlan = await s3.generateAutoPlan({ project, provider: 'ollama', model: 'qwen3:4b' })
      expect(nonGymPlan.selectedFormatId).toBe('custom')
      const fmtEnum = ((r3[0]!.jsonSchema as Record<string, any>).properties.selectedFormatId.enum) as string[]
      expect(fmtEnum).toContain('custom')
      expect(fmtEnum).not.toContain('workout_montage')

      // Regression: a schema-valid overlong model selection on a 15-minute source must
      // produce a validated 12–18s edit instead of exhausting all three AI retries.
      const gameplay = makeLongGameplayFixture()
      const { service: s4, recorded: r4 } = makeAutoService((req) => {
        if ((req.systemPrompt ?? '').includes('Step 1: Format Selection')) {
          return JSON.stringify({ selectedFormatId: 'custom', rationale: 'Gameplay footage.' })
        }
        const allowedIds = ((req.jsonSchema as any).properties.selections.items.properties.candidateId.enum as string[])
        return JSON.stringify({ ...baseAuto, planTitle:'Gameplay highlights', audioStrategy:'ambient',
          selections: allowedIds.slice(0,8).map((candidateId,i)=>({candidateId,role:i===0?'hook':i===7?'ending':'main',
            playbackRate:1,rationale:'Observed action',recommendedEffects:[]})) })
      }, gameplay.understanding)
      const gameplayPlan = await s4.generateAutoPlan({ project:gameplay.project, provider:'ollama',model:'qwen3:4b' })
      expect(gameplayPlan.estimatedOutputDurationUs).toBeGreaterThanOrEqual(12_000_000)
      expect(gameplayPlan.estimatedOutputDurationUs).toBeLessThanOrEqual(18_000_000)
      expect(gameplayPlan.warnings.join(' ')).toContain('Adjusted AI shot selection')
      expect(r4).toHaveLength(2)

      expect(fmtEnum).not.toContain('gym_vlog')

      // Quick Edit on mixed gym footage must route through speech-first planning
      // instead of blindly accepting the model's music-first montage choice.
      const mixed = makeFixture()
      for (const [i, asset] of mixed.understanding.assets.entries()) {
        asset.segments[0]!.hasSpeech = true
        asset.segments[0]!.speechSegments = [{
          segmentId: `spoken_${i}`, startUs: 3_000_000, endUs: 7_000_000,
          text: i === 0 ? 'Today I will explain the workout.' : 'Now I will explain the second movement.', language: 'en'
        }]
        asset.speechCoverageRatio = 0.15
      }
      const {service: quick, recorded: quickCalls} = makeAutoService(req => {
        const ids = ((req.jsonSchema as any).properties.selections.items.properties.candidateId.enum as string[])
        return JSON.stringify({ ...baseAuto,
          selections: [...ids].reverse().map((candidateId,i) => ({candidateId,role:i===0?'hook':'ending',
            playbackRate:1.25,rationale:'Complete spoken thought',recommendedEffects:[]})),
          textSuggestions: [{selectionIndex:0,kind:'title',text:'10-Minute Cardio Routine',rationale:'Generic title'}]
        })
      }, mixed.understanding, [{category:'speech_story',durationSec:15,cutCount:9,medianShotSec:1.2,width:1080,height:1920,hasAudio:true}])
      const quickPlan = await quick.generateAutoPlan({project:mixed.project,provider:'ollama',model:'qwen3:4b',
        customInstructions:buildModeInstructions('quick',{instructions:'',contentType:'Vlog',creativeStyle:'Gym & Fitness',
          targetSeconds:'auto',speech:true,captions:true,trimSilence:true,grading:true,energy:'Dynamic'})})
      expect(quickCalls).toHaveLength(1)
      expect(quickPlan.selectedFormatId).toBe('speech_story')
      expect(quickPlan.audioStrategy).toBe('speech_first')
      expect(quickPlan.shotSelections.map(s => s.assetId)).toEqual(mixed.project.assets.map(a=>a.id))
      expect(quickPlan.shotSelections.every(s=>s.playbackRate===1)).toBe(true)
      expect(quickPlan.textSuggestions).toEqual([])
      expect(quickCalls[0]!.systemPrompt).toContain('REELX EDITORIAL SKILL: Talking head / story')
      expect(quickCalls[0]!.systemPrompt).toContain('median detected shot length 1.20s')
      expect(quickCalls[0]!.systemPrompt).toContain('Do not shorten complete speech')
      expect(quickPlan.shotSelections.every(s=>s.recommendedEffects.some(fx=>fx.toolId==='color.basic'))).toBe(true)

      const {service: refService, recorded: refCalls} = makeAutoService(req => {
        if ((req.systemPrompt ?? '').includes('Step 1: Format Selection')) return JSON.stringify({selectedFormatId:'workout_montage',rationale:'Workout footage'})
        return JSON.stringify({...baseAuto,selections:[
          {candidateId:'C1',role:'hook',playbackRate:1,rationale:'Opening press',recommendedEffects:[]},
          {candidateId:'C2',role:'ending',playbackRate:1,rationale:'Closing exercise',recommendedEffects:[]}
        ]})
      }, understanding, [{category:'workout_montage',durationSec:15,cutCount:9,medianShotSec:1.2,width:1080,height:1920,hasAudio:true}])
      const studio = {instructions:'',contentType:'Vlog',creativeStyle:'Gym & Fitness',targetSeconds:'auto',speech:false,captions:false,trimSilence:true,grading:true,energy:'Dynamic'}
      const refPlan = await refService.generateAutoPlan({project,provider:'ollama',model:'qwen3:4b',customInstructions:buildModeInstructions('auto',studio)})
      expect(refCalls.at(-1)!.systemPrompt).toContain('median detected shot length 1.20s')
      expect(refPlan.shotSelections.every(s=>s.recommendedEffects.some(fx=>fx.toolId==='color.basic'))).toBe(true)
      await refService.generateAutoPlan({project,provider:'ollama',model:'qwen3:4b',customInstructions:buildModeInstructions('auto',{...studio,useReferences:false})})
      expect(refCalls.at(-1)!.systemPrompt).not.toContain('median detected shot length')
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('Phase 2A Rule 1: rejects overlapping source ranges on the same asset within one edit', () => {
    const { project, understanding } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!
    const catalog = {
      formatProfile,
      candidates: [
        {
          candidateId: 'C1',
          assetId: 'gym_shoulder_press',
          assetFileName: 'sp.mp4',
          sceneId: 'sc_0001',
          momentId: 'mm_1',
          originalSceneStartUs: 0,
          originalSceneEndUs: 12_000_000,
          sourceStartUs: 0,
          sourceEndUs: 5_170_000,
          durationUs: 5_170_000,
          momentKind: 'speech_utterance',
          score: 0.9,
          shotType: 'medium',
          contextCategories: ['workout_activity'],
          description: 'First line',
          speechText: null,
          evidenceSignals: ['test'],
          excludedRegionSummary: null,
          trimReason: 'test',
          isExercise: true,
          walkAwayOrBlurRisk: false,
          motionBlurPenalty: 0,
          qualityRiskNote: null
        },
        {
          candidateId: 'C2',
          assetId: 'gym_shoulder_press',
          assetFileName: 'sp.mp4',
          sceneId: 'sc_0001',
          momentId: 'mm_2',
          originalSceneStartUs: 0,
          originalSceneEndUs: 12_000_000,
          sourceStartUs: 4_850_000,
          sourceEndUs: 11_970_000,
          durationUs: 7_120_000,
          momentKind: 'speech_utterance',
          score: 0.88,
          shotType: 'medium',
          contextCategories: ['workout_activity'],
          description: 'Overlapping second line',
          speechText: null,
          evidenceSignals: ['test'],
          excludedRegionSummary: null,
          trimReason: 'test',
          isExercise: true,
          walkAwayOrBlurRisk: false,
          motionBlurPenalty: 0,
          qualityRiskNote: null
        }
      ],
      byId: new Map(),
      allEditorialMoments: []
    }
    catalog.byId = new Map(catalog.candidates.map((c) => [c.candidateId, c]))

    const res = materializePlanFromCandidates({
      selection: {
        planTitle: 'Overlap Check',
        creativeConcept: 'Test',
        intendedAudience: 'Gym',
        emotionalTone: 'Focused',
        openingHook: 'Open',
        pacingStrategy: 'Medium',
        audioStrategy: 'speech_first',
        rationale: 'Test',
        confidence: 0.9,
        selections: [
          { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'A', recommendedEffects: [] },
          { candidateId: 'C2', role: 'ending', playbackRate: 1, rationale: 'B', recommendedEffects: [] }
        ],
        warnings: []
      },
      catalog,
      project,
      understanding
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => /overlapping source ranges/i.test(e) && e.includes('0.32s'))).toBe(true)
    }
  })

  it('Phase 2A Rule 2: enforces exact format minShotUs with no 0.5x relaxation', () => {
    const { project, understanding } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')! // minShotUs = 1_500_000 (1.50s)
    const cShort = {
      candidateId: 'C1',
      assetId: 'gym_shoulder_press',
      assetFileName: 'sp.mp4',
      sceneId: 'sc_0001',
      momentId: 'mm_short',
      originalSceneStartUs: 0,
      originalSceneEndUs: 24_866_667,
      sourceStartUs: 2_000_000,
      sourceEndUs: 3_170_000,
      durationUs: 1_170_000, // 1.17s < 1.50s gym_vlog minimum
      momentKind: 'steady_action',
      score: 0.9,
      shotType: 'medium',
      contextCategories: ['workout_activity'],
      description: 'Short shot',
      speechText: null,
      evidenceSignals: ['test'],
      excludedRegionSummary: null,
      trimReason: 'test',
      isExercise: true,
      walkAwayOrBlurRisk: false,
      motionBlurPenalty: 0,
      qualityRiskNote: null
    }
    const catalog = {
      formatProfile,
      candidates: [cShort],
      byId: new Map([['C1', cShort]]),
      allEditorialMoments: []
    }
    const res = materializePlanFromCandidates({
      selection: {
        planTitle: 'Short Check',
        creativeConcept: 'Test',
        intendedAudience: 'Gym',
        emotionalTone: 'Focused',
        openingHook: 'Open',
        pacingStrategy: 'Medium',
        audioStrategy: 'speech_first',
        rationale: 'Test',
        confidence: 0.9,
        selections: [
          { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'Too short', recommendedEffects: [] }
        ],
        warnings: []
      },
      catalog,
      project,
      understanding
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => /below gym_vlog minimum shot duration 1\.50s/i.test(e))).toBe(true)
    }
  })

  it('Phase 2A Rule 3: penalizes motion-blurred / walk-away intervals and blocks them as hook or ending', () => {
    // Real-like steady baseline (motion ~0.01, sharp ~4000) with blurred high-motion tail spike (motion 0.20, sharp 1800)
    const curve: VisualActivityCurve = {
      sampleIntervalMs: 500,
      timestampsUs: Array.from({ length: 56 }, (_, i) => i * 500_000),
      motionScores: Array.from({ length: 56 }, (_, i) => (i === 0 ? 0 : i >= 48 ? 0.20 : 0.01)),
      sharpnessScores: Array.from({ length: 56 }, (_, i) => (i >= 48 ? 1800 : 4000)),
      meanLumas: Array.from({ length: 56 }, () => 110)
    }
    const cleanQ = scoreCandidateVisualQuality({
      sourceStartUs: 4_000_000,
      sourceEndUs: 8_000_000,
      assetDurationUs: 28_000_000,
      activityCurve: curve
    })
    const tailQ = scoreCandidateVisualQuality({
      sourceStartUs: 24_000_000,
      sourceEndUs: 27_500_000,
      assetDurationUs: 28_000_000,
      activityCurve: curve
    })
    expect(cleanQ.walkAwayOrBlurRisk).toBe(false)
    expect(cleanQ.motionBlurPenalty).toBe(0)
    expect(tailQ.walkAwayOrBlurRisk).toBe(true)
    expect(tailQ.motionBlurPenalty).toBeGreaterThanOrEqual(0.4)

    // Materializer blocks flagged candidate as hook/ending when a clean candidate exists
    const { project, understanding } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    const cClean = {
      candidateId: 'C1',
      assetId: 'gym_shoulder_press',
      assetFileName: 'sp.mp4',
      sceneId: 'sc_0001',
      momentId: 'mm_clean',
      originalSceneStartUs: 0,
      originalSceneEndUs: 24_866_667,
      sourceStartUs: 4_000_000,
      sourceEndUs: 6_500_000,
      durationUs: 2_500_000,
      momentKind: 'action_peak',
      score: 0.9,
      shotType: 'medium',
      contextCategories: ['workout_activity'],
      description: 'Clean lift',
      speechText: null,
      evidenceSignals: ['test'],
      excludedRegionSummary: null,
      trimReason: 'test',
      isExercise: true,
      walkAwayOrBlurRisk: false,
      motionBlurPenalty: 0,
      qualityRiskNote: null
    }
    const cBlurTail: PlanningCandidate = {
      ...cClean,
      candidateId: 'C2',
      momentId: 'mm_tail',
      sourceStartUs: 15_000_000,
      sourceEndUs: 17_500_000,
      score: 0.3,
      description: 'Blurred walk-away',
      walkAwayOrBlurRisk: true,
      motionBlurPenalty: 0.5,
      qualityRiskNote: 'high-motion tail / possible walk-away'
    }
    const catalog: PlanningCandidateCatalog = {
      formatProfile,
      candidates: [cClean, cBlurTail],
      byId: new Map<string, PlanningCandidate>([
        ['C1', cClean],
        ['C2', cBlurTail]
      ]),
      allEditorialMoments: []
    }
    const res = materializePlanFromCandidates({
      selection: {
        planTitle: 'Blur Check',
        creativeConcept: 'Test',
        intendedAudience: 'Gym',
        emotionalTone: 'Intense',
        openingHook: 'Open',
        pacingStrategy: 'Fast',
        audioStrategy: 'music_first',
        rationale: 'Test',
        confidence: 0.9,
        selections: [
          { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'Clean', recommendedEffects: [] },
          { candidateId: 'C2', role: 'ending', playbackRate: 1, rationale: 'Blur tail', recommendedEffects: [] }
        ],
        warnings: []
      },
      catalog,
      project,
      understanding
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => /blur\/walk-away risk/i.test(e) && e.includes('"ending"'))).toBe(true)
    }
  })

  it('Phase 2A Rule 4: enforces >50% exercise footage for gym_vlog and workout_montage when available', () => {
    expect(
      isExerciseCandidate({
        contextCategories: ['workout_activity'],
        shotType: 'medium',
        description: 'Seated press',
        speechText: null,
        momentKind: 'steady_action',
        isGymContent: true
      })
    ).toBe(true)
    expect(
      isExerciseCandidate({
        contextCategories: ['non_gym'],
        shotType: 'selfie_vlog',
        description: 'Talking in hoodie about the gym',
        speechText: 'Hey guys',
        momentKind: 'speech_utterance',
        isGymContent: true
      })
    ).toBe(false)
    expect(
      isExerciseCandidate({
        contextCategories: ['unknown'],
        shotType: 'wide',
        description: 'A man performs sit-ups on a gym floor.',
        labels: ['sit-ups', 'exercise equipment'],
        speechText: null,
        momentKind: 'steady_action',
        isGymContent: null
      })
    ).toBe(true)

    const { project, understanding } = makeFixture()
    const formatProfile = DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!
    const cTalk = {
      candidateId: 'C1',
      assetId: 'gym_shoulder_press',
      assetFileName: 'talk.mp4',
      sceneId: 'sc_0001',
      momentId: 'mm_talk',
      originalSceneStartUs: 0,
      originalSceneEndUs: 24_866_667,
      sourceStartUs: 0,
      sourceEndUs: 8_000_000,
      durationUs: 8_000_000,
      momentKind: 'speech_utterance',
      score: 0.9,
      shotType: 'selfie_vlog',
      contextCategories: ['non_gym'],
      description: 'Talking intro',
      speechText: 'Welcome back guys',
      evidenceSignals: ['test'],
      excludedRegionSummary: null,
      trimReason: 'test',
      isExercise: false,
      walkAwayOrBlurRisk: false,
      motionBlurPenalty: 0,
      qualityRiskNote: null
    }
    const cLift: PlanningCandidate = {
      candidateId: 'C2',
      assetId: 'gym_lateral_raises',
      assetFileName: 'lift.mp4',
      sceneId: 'sc_0001',
      momentId: 'mm_lift',
      originalSceneStartUs: 0,
      originalSceneEndUs: 23_766_667,
      sourceStartUs: 2_000_000,
      sourceEndUs: 5_000_000,
      durationUs: 3_000_000,
      momentKind: 'steady_action',
      score: 0.92,
      shotType: 'medium',
      contextCategories: ['workout_activity'],
      description: 'Lateral raises set',
      speechText: null,
      evidenceSignals: ['test'],
      excludedRegionSummary: null,
      trimReason: 'test',
      isExercise: true,
      walkAwayOrBlurRisk: false,
      motionBlurPenalty: 0,
      qualityRiskNote: null
    }
    const catalog: PlanningCandidateCatalog = {
      formatProfile,
      candidates: [cTalk, cLift],
      byId: new Map<string, PlanningCandidate>([
        ['C1', cTalk],
        ['C2', cLift]
      ]),
      allEditorialMoments: []
    }
    // 3s exercise / 11s total = 27% -> MUST reject!
    const res = materializePlanFromCandidates({
      selection: {
        planTitle: 'Too Much Talk',
        creativeConcept: 'Test',
        intendedAudience: 'Gym',
        emotionalTone: 'Focused',
        openingHook: 'Open',
        pacingStrategy: 'Variable',
        audioStrategy: 'speech_first',
        rationale: 'Test',
        confidence: 0.9,
        selections: [
          { candidateId: 'C1', role: 'hook', playbackRate: 1, rationale: 'Long talk', recommendedEffects: [] },
          { candidateId: 'C2', role: 'ending', playbackRate: 1, rationale: 'Short lift', recommendedEffects: [] }
        ],
        warnings: []
      },
      catalog,
      project,
      understanding
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => /more than 50% of edit duration/i.test(e))).toBe(true)
    }
  })

  it('Phase 2A Rule 5: strips echoed internal instructions from user-facing warnings while keeping real notes', () => {
    const cleaned = sanitizeUserFacingWarnings([
      'Rationale strings must be <=300 characters',
      'Return ONLY the single JSON object (no markdown, no reasoning).',
      'Do not output assetId or timestamps.',
      'Shot "sh_0002" cuts inside spoken segment 4.97s–21.26s.',
      'Asset "gym_cable_work" was excluded from this edit.'
    ])
    expect(cleaned).toEqual([
      'Shot "sh_0002" cuts inside spoken segment 4.97s–21.26s.',
      'Asset "gym_cable_work" was excluded from this edit.'
    ])
  })
})

describe('Phase 2A fix: catalog pruning and code-generated warnings', () => {
  const build = () => {
    const { project, understanding } = makeFixture()
    const catalog = buildPlanningCandidateCatalog({
      project,
      understanding,
      formatProfile: DEFAULT_CONTENT_FORMAT_REGISTRY.get('gym_vlog')!,
      diversifyTemporally: true
    })
    return { project, understanding, catalog }
  }

  it('never offers overlapping candidates, and one slice per exercise scene when assets allow variety', () => {
    const { catalog } = build()
    const list = catalog.candidates
    for (const a of list) {
      for (const b of list) {
        if (a === b || a.assetId !== b.assetId) continue
        expect(Math.min(a.sourceEndUs, b.sourceEndUs)).toBeLessThanOrEqual(Math.max(a.sourceStartUs, b.sourceStartUs))
      }
    }
    expect(list.map((c) => c.assetId).sort()).toEqual(['gym_lateral_raises', 'gym_shoulder_press'])
  })

  it('does not show model-written warnings and reports unused files from the selection itself', () => {
    const { project, understanding, catalog } = build()
    const only = catalog.candidates[0]!
    const other = catalog.candidates[1]!
    const res = materializePlanFromCandidates({
      selection: {
        planTitle: 'T',
        creativeConcept: 'C',
        intendedAudience: 'A',
        emotionalTone: 'E',
        openingHook: 'H',
        pacingStrategy: 'P',
        audioStrategy: 'ambient',
        rationale: 'R',
        confidence: 0.8,
        selections: [
          { candidateId: only.candidateId, role: 'hook', playbackRate: 1, rationale: 'r', recommendedEffects: [] }
        ],
        warnings: ['All selected candidates are non-RISK flagged', 'C11 and C3 share similar speech content']
      },
      catalog,
      project,
      understanding
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.warnings.join(' ')).not.toMatch(/RISK|C11/)
    expect(res.aiPlanOutput.warnings).toEqual([`No shot was used from "${other.assetFileName}".`])
  })
})
