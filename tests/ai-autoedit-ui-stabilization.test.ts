import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_INFO } from '../src/shared/constants'
import { AiEditPlanSchema, type AiEditPlan } from '../src/shared/editPlan'
import { buildNewProjectDocument, type MediaAsset, type Project } from '../src/shared/project'
import { getClipTimelineEndUs } from '../src/shared/timeline'
import { compileEditPlanToDraft } from '../src/shared/timelineDraft'
import { EditingToolsStore } from '../src/main/services/editingToolsStore'
import { ProjectService } from '../src/main/services/projectService'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import {
  applyTimelineDraft,
  hasDraftBeenApplied,
  resetAppliedDraftsForTest
} from '../src/renderer/src/lib/autoEditActions'
import { useProjectStore } from '../src/renderer/src/store/projectStore'
import { useTimelineStore } from '../src/renderer/src/store/timelineStore'

function makeSixDecisionPlan(params: {
  projectId: string
  assetId: string
  sourceDurationUs: number
  fingerprint: string
}): AiEditPlan {
  const decisions = [0, 1, 2, 3, 4, 5].map((i) => ({
    decisionId: `d_${i + 1}`,
    operation: (i % 2 === 0 ? 'KEEP' : 'TRIM') as 'KEEP' | 'TRIM',
    assetId: params.assetId,
    startUs: i * 10_000_000,
    endUs: i * 10_000_000 + 4_000_000,
    sceneIds: [] as string[],
    priority: 'high' as const,
    confidence: 0.9,
    explanation: `Selected highlight segment #${i + 1}.`,
    evidence: [`Segment ${i + 1} action peak`],
    optional: false
  }))

  return AiEditPlanSchema.parse({
    schemaVersion: 1,
    planId: 'plan_six_clips_test',
    projectId: params.projectId,
    assetId: params.assetId,
    sourceDurationUs: params.sourceDurationUs,
    analysisFingerprint: params.fingerprint,
    objective: 'gameplay_highlight',
    provider: 'ollama',
    model: 'qwen3:4b',
    fallbackUsed: false,
    fallbackFrom: null,
    fallbackReason: null,
    generatedAt: '2026-12-29T00:00:00.000Z',
    customInstructions: '',
    analysisUsed: { visual: 'used', speech: 'missing', audio: 'missing' },
    planTitle: 'Six-Clip Gameplay Highlight',
    creativeDirection: 'Fast-paced highlights.',
    editorialSummary: 'Six highlight clips selected deterministically.',
    estimatedOutputDurationUs: 24_000_000,
    decisions,
    suggestedOrder: decisions.map((d) => d.decisionId),
    warnings: [],
    uncertainDecisions: []
  })
}

describe('Critical Stabilization — AI Auto Edit Integration, Rollback & Branding', () => {
  let tempDir = ''

  beforeEach(async () => {
    resetAppliedDraftsForTest()
    useProjectStore.getState().clearActiveProject()
    useTimelineStore.getState().resetForProject()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-stab-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('compiles and applies a 6-clip AI draft onto an empty Video 1 track with immediate store update, focus metadata, and persistence round-trip', async () => {
    const recentStore = new RecentProjectsStore(path.join(tempDir, 'recent.json'))
    const projectService = new ProjectService(recentStore)
    const toolsStore = new EditingToolsStore(path.join(tempDir, 'editing-tools.json'))

    const created = await projectService.createProject({
      name: 'Six Clip Test',
      directory: tempDir,
      settings: {
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      }
    })

    const asset: MediaAsset = {
      id: 'asset_src_6',
      path: 'C:\\media\\gameplay.mp4',
      mediaType: 'video',
      durationUs: 120_000_000,
      width: 1920,
      height: 1080,
      fpsNumerator: 30,
      fpsDenominator: 1
    }

    const baseProject: Project = {
      ...created.project,
      assets: [asset]
    }
    const videoTrackId = baseProject.tracks.find((t) => t.type === 'video')!.id
    const audioTrackId = baseProject.tracks.find((t) => t.type === 'audio')!.id
    const fingerprint = 'a'.repeat(64)

    const plan = makeSixDecisionPlan({
      projectId: baseProject.id,
      assetId: asset.id,
      sourceDurationUs: asset.durationUs,
      fingerprint
    })

    const compiled = compileEditPlanToDraft({
      plan,
      project: baseProject,
      assetId: asset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fingerprint,
      authoritativeDurationUs: asset.durationUs,
      targetVideoTrackId: videoTrackId,
      placementMode: 'append'
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    expect(compiled.draft.summary.proposedClipCount).toBe(6)

    // Load into store (simulating user viewing Source monitor before Apply)
    useProjectStore.getState().setLoadedProject(baseProject, created.filePath)
    useTimelineStore.getState().setPreviewMode('source')

    const applyRes = await applyTimelineDraft(compiled.draft, asset.path, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(applyRes.ok).toBe(true)
    if (!applyRes.ok) return

    expect(applyRes.appliedClipCount).toBe(6)
    expect(applyRes.targetVideoTrackId).toBe(videoTrackId)
    expect(applyRes.firstAppliedClipId).toBeTruthy()
    expect(applyRes.firstAppliedTimelineStartUs).toBe(0)
    expect(applyRes.lastAppliedTimelineEndUs).toBe(24_000_000)

    // Simulate EditPlanPanel post-apply UI handoff
    const ts = useTimelineStore.getState()
    ts.setPreviewMode('timeline')
    ts.selectTrack(applyRes.targetVideoTrackId)
    if (applyRes.firstAppliedClipId) ts.selectClip(applyRes.firstAppliedClipId, false)
    ts.setPlayheadUs(applyRes.firstAppliedTimelineStartUs)
    ts.requestFocusRange(applyRes.firstAppliedTimelineStartUs, applyRes.lastAppliedTimelineEndUs)

    const after = useProjectStore.getState().activeProject!
    const vTrack = after.tracks.find((t) => t.id === videoTrackId)!
    const aTrack = after.tracks.find((t) => t.id === audioTrackId)!
    expect(vTrack.clips).toHaveLength(6)
    expect(aTrack.clips).toHaveLength(0)
    expect(useProjectStore.getState().isDirty).toBe(true)
    expect(useTimelineStore.getState().previewMode).toBe('timeline')
    expect(useTimelineStore.getState().selectedClipIds).toEqual([vTrack.clips[0]!.id])
    expect(useTimelineStore.getState().focusRangeRequest).toMatchObject({
      startUs: 0,
      endUs: 24_000_000
    })

    // All 6 clips are contiguous, non-overlapping, valid asset refs
    let expectedStart = 0
    for (const c of vTrack.clips) {
      expect(c.assetId).toBe(asset.id)
      expect(c.timelineStartUs).toBe(expectedStart)
      expect(c.sourceEndUs).toBeGreaterThan(c.sourceStartUs)
      expectedStart = getClipTimelineEndUs(c)
    }

    // Apply an M18 effect on first AI clip, save & reopen both `.reelx.json` and sidecar
    const firstClipId = vTrack.clips[0]!.id
    expect(
      useProjectStore.getState().commitClipEffects({
        [firstClipId]: [
          {
            id: 'fx_ai_color',
            toolId: 'color.basic',
            enabled: true,
            params: { brightness: 0.1, contrast: 1.15, saturation: 1.1, gamma: 1.0 }
          }
        ]
      }).ok
    ).toBe(true)

    const saved = await projectService.saveProject({ project: after, filePath: created.filePath })
    await toolsStore.saveProjectEffects({
      projectId: saved.project.id,
      clipEffects: useProjectStore.getState().clipEffects,
      validClipIds: saved.project.tracks.flatMap((t) => t.clips.map((c) => c.id))
    })

    const reopenedProject = await projectService.openProject(created.filePath)
    const reopenedEffects = await toolsStore.getProjectEffects(reopenedProject.project.id)
    expect(reopenedProject.project.schemaVersion).toBe(1)
    expect(reopenedProject.project.tracks.find((t) => t.id === videoTrackId)!.clips).toHaveLength(6)
    expect(reopenedEffects[firstClipId]?.[0]?.params['contrast']).toBe(1.15)
  })

  it('rolls back BOTH timeline tracks and M18 effect undo stacks atomically when apply fails mid-way', async () => {
    const asset: MediaAsset = {
      id: 'asset_rb',
      path: 'C:\\media\\rb.mp4',
      mediaType: 'video',
      durationUs: 60_000_000
    }
    const base = buildNewProjectDocument({
      name: 'Rollback M18',
      settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: (() => {
        let i = 0
        return () => `rb_${++i}`
      })(),
      nowIso: '2026-12-29T00:00:00.000Z'
    })
    const project: Project = {
      ...base,
      assets: [asset],
      tracks: [
        {
          ...base.tracks[0]!,
          clips: [
            {
              id: 'clip_orig',
              assetId: asset.id,
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 5_000_000,
              playbackRate: 1
            }
          ]
        },
        base.tracks[1]!
      ]
    }

    useProjectStore.getState().setLoadedProject(project, 'C:\\proj\\rb.reelx.json')
    expect(
      useProjectStore.getState().commitClipEffects({
        clip_orig: [
          {
            id: 'fx_keep',
            toolId: 'transform.opacity',
            enabled: true,
            params: { opacity: 0.7 }
          }
        ]
      }).ok
    ).toBe(true)

    const fp = 'b'.repeat(64)
    const plan = makeSixDecisionPlan({
      projectId: project.id,
      assetId: asset.id,
      sourceDurationUs: asset.durationUs,
      fingerprint: fp
    })
    const compiled = compileEditPlanToDraft({
      plan,
      project: useProjectStore.getState().activeProject!,
      assetId: asset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: asset.durationUs,
      targetVideoTrackId: project.tracks[0]!.id,
      placementMode: 'replace_asset_clips'
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const undoBefore = useProjectStore.getState().undoStack.length
    const fxUndoBefore = useProjectStore.getState().effectUndoStack.length

    const failed = await applyTimelineDraft(compiled.draft, asset.path, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } }),
      afterCommitHook: () => {
        throw new Error('Simulated mid-apply failure')
      }
    })
    expect(failed.ok).toBe(false)
    expect(hasDraftBeenApplied(project.id, compiled.draft.draftId)).toBe(false)
    expect(useProjectStore.getState().undoStack.length).toBe(undoBefore)
    expect(useProjectStore.getState().effectUndoStack.length).toBe(fxUndoBefore)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips.map((c) => c.id)).toEqual([
      'clip_orig'
    ])
    expect(useProjectStore.getState().clipEffects['clip_orig']?.[0]?.params['opacity']).toBe(0.7)
  })

  it('compiles real saved GTA 6 edit plan from AppData (read-only) into 6 valid timeline clips when present', async () => {
    const gtaPath = 'E:\\Reelx\\Gta ^.reelx.json'
    const plansPath = path.join(process.env['APPDATA'] ?? '', 'reelx', 'ai-edit-plans.json')
    let gtaRaw: string
    let plansRaw: string
    try {
      gtaRaw = await fs.readFile(gtaPath, 'utf8')
      plansRaw = await fs.readFile(plansPath, 'utf8')
    } catch {
      return // Skip cleanly on environments without local user fixtures
    }

    const gta = JSON.parse(gtaRaw) as Project
    const plansDoc = JSON.parse(plansRaw) as { plans: AiEditPlan[] }
    const matchingPlan = plansDoc.plans.find((p) => p.projectId === gta.id && p.decisions.length === 6)
    if (!matchingPlan) return

    // Simulate clean empty timeline on Video 1 with the exact real GTA project metadata & asset
    const emptyGta: Project = {
      ...gta,
      tracks: gta.tracks.map((t) => ({ ...t, clips: [] }))
    }
    const videoTrackId = emptyGta.tracks.find((t) => t.type === 'video')!.id
    const knownScenes = new Set(matchingPlan.decisions.flatMap((d) => d.sceneIds))

    const compiled = compileEditPlanToDraft({
      plan: matchingPlan,
      project: emptyGta,
      assetId: matchingPlan.assetId,
      knownSceneIds: knownScenes,
      currentAnalysisFingerprint: matchingPlan.analysisFingerprint,
      authoritativeDurationUs: matchingPlan.sourceDurationUs,
      targetVideoTrackId: videoTrackId,
      placementMode: 'append'
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    expect(compiled.draft.proposedClips.length).toBeGreaterThan(0)
    expect(compiled.draft.proposedNextTracks.find((t) => t.id === videoTrackId)!.clips.length).toBe(
      compiled.draft.proposedClips.length
    )
    expect(compiled.draft.proposedClips[0]!.timelineStartUs).toBe(0)
  })

  it('reports up-to-date Release branding instead of stale M13/M18.1/Phase 2 strings', () => {
    expect(APP_INFO.phase).toBe('Local-First AI Video Editor')
    expect(APP_INFO.currentMilestone).toBe('Release')
    expect(APP_INFO.currentMilestoneTitle).not.toContain('M13')
    expect(APP_INFO.currentMilestoneTitle).not.toContain('M18.1')
    expect(APP_INFO.currentMilestoneTitle).toContain('Auto Edit')
  })

  it('enforces explicit contiguous placement policy with full-length existing clips, unrelated tracks, out-of-order suggestedOrder, Undo/Redo, and save/reopen', async () => {
    const recentStore = new RecentProjectsStore(path.join(tempDir, 'recent-placement.json'))
    const projectService = new ProjectService(recentStore)
    const created = await projectService.createProject({
      name: 'Placement Policy Test',
      directory: tempDir,
      settings: {
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      }
    })

    const videoAsset: MediaAsset = {
      id: 'asset_long',
      path: 'C:\\media\\long.mp4',
      mediaType: 'video',
      durationUs: 923_254_000
    }
    const audioAsset: MediaAsset = {
      id: 'asset_bgm',
      path: 'C:\\media\\bgm.wav',
      mediaType: 'audio',
      durationUs: 600_000_000
    }

    const vTrackId = created.project.tracks.find((t) => t.type === 'video')!.id
    const aTrackId = created.project.tracks.find((t) => t.type === 'audio')!.id
    const fullLengthClip = {
      id: 'clip_full_src',
      assetId: videoAsset.id,
      timelineStartUs: 0,
      sourceStartUs: 0,
      sourceEndUs: videoAsset.durationUs,
      playbackRate: 1
    }
    const otherTrackClip = {
      id: 'clip_audio_bed',
      assetId: audioAsset.id,
      timelineStartUs: 0,
      sourceStartUs: 0,
      sourceEndUs: 500_000_000,
      playbackRate: 1
    }

    const fp = 'c'.repeat(64)
    // Out-of-order suggestedOrder matching real-world AI output (early intro placed 6th)
    const plan: AiEditPlan = AiEditPlanSchema.parse({
      schemaVersion: 1,
      planId: 'plan_placement_6',
      projectId: created.project.id,
      assetId: videoAsset.id,
      sourceDurationUs: videoAsset.durationUs,
      analysisFingerprint: fp,
      objective: 'gameplay_highlight',
      provider: 'ollama',
      model: 'qwen3:4b',
      fallbackUsed: false,
      fallbackFrom: null,
      fallbackReason: null,
      generatedAt: '2026-12-29T00:00:00.000Z',
      customInstructions: '',
      analysisUsed: { visual: 'used', speech: 'missing', audio: 'missing' },
      planTitle: 'Six Continuous Highlights',
      creativeDirection: 'Tight pacing.',
      editorialSummary: 'Six contiguous clips with reordered intro.',
      estimatedOutputDurationUs: 25_800_000,
      decisions: [
        { decisionId: 'd_01', operation: 'KEEP', assetId: videoAsset.id, startUs: 15_500_000, endUs: 17_800_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '1', evidence: [], optional: false },
        { decisionId: 'd_02', operation: 'KEEP', assetId: videoAsset.id, startUs: 237_870_000, endUs: 239_870_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '2', evidence: [], optional: false },
        { decisionId: 'd_03', operation: 'KEEP', assetId: videoAsset.id, startUs: 629_740_000, endUs: 631_740_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '3', evidence: [], optional: false },
        { decisionId: 'd_04', operation: 'KEEP', assetId: videoAsset.id, startUs: 755_440_000, endUs: 757_440_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '4', evidence: [], optional: false },
        { decisionId: 'd_05', operation: 'KEEP', assetId: videoAsset.id, startUs: 848_660_000, endUs: 850_660_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '5', evidence: [], optional: false },
        { decisionId: 'd_06', operation: 'TRIM', assetId: videoAsset.id, startUs: 0, endUs: 15_500_000, sceneIds: [], priority: 'high', confidence: 0.9, explanation: '6', evidence: [], optional: false }
      ],
      suggestedOrder: ['d_01', 'd_02', 'd_03', 'd_04', 'd_05', 'd_06'],
      warnings: [],
      uncertainDecisions: []
    })

    // Case A: Existing clips on ANOTHER track only (Audio 1) -> Video 1 starts at 0, Audio 1 untouched
    const projectWithOtherTrack: Project = {
      ...created.project,
      assets: [videoAsset, audioAsset],
      tracks: created.project.tracks.map((t) =>
        t.id === aTrackId ? { ...t, clips: [otherTrackClip] } : t
      )
    }
    const draftOtherTrack = compileEditPlanToDraft({
      plan,
      project: projectWithOtherTrack,
      assetId: videoAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: videoAsset.durationUs,
      targetVideoTrackId: vTrackId,
      placementMode: 'append'
    })
    expect(draftOtherTrack.ok).toBe(true)
    if (!draftOtherTrack.ok) return
    expect(draftOtherTrack.draft.proposedClips[0]!.timelineStartUs).toBe(0)
    expect(draftOtherTrack.draft.proposedClips[5]!.timelineEndUs).toBe(25_800_000)
    expect(draftOtherTrack.draft.proposedNextTracks.find((t) => t.id === aTrackId)!.clips).toEqual([
      otherTrackClip
    ])
    for (let i = 1; i < draftOtherTrack.draft.proposedClips.length; i += 1) {
      expect(draftOtherTrack.draft.proposedClips[i]!.timelineStartUs).toBe(
        draftOtherTrack.draft.proposedClips[i - 1]!.timelineEndUs
      )
    }

    // Case B: Existing full-length clip on TARGET track in APPEND mode -> preserves clip,
    // appends all 6 clips CONSECUTIVELY at 923.254s, AND emits explicit same-asset warning
    const projectWithFullClip: Project = {
      ...projectWithOtherTrack,
      tracks: projectWithOtherTrack.tracks.map((t) =>
        t.id === vTrackId ? { ...t, clips: [fullLengthClip] } : t
      )
    }
    const draftAppend = compileEditPlanToDraft({
      plan,
      project: projectWithFullClip,
      assetId: videoAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: videoAsset.durationUs,
      targetVideoTrackId: vTrackId,
      placementMode: 'append'
    })
    expect(draftAppend.ok).toBe(true)
    if (!draftAppend.ok) return
    expect(draftAppend.draft.proposedClips[0]!.timelineStartUs).toBe(videoAsset.durationUs)
    expect(draftAppend.draft.proposedClips[5]!.timelineEndUs).toBe(
      videoAsset.durationUs + 25_800_000
    )
    expect(
      draftAppend.draft.warnings.some((w) => w.includes('Replace this asset\'s clips on track'))
    ).toBe(true)
    for (let i = 1; i < draftAppend.draft.proposedClips.length; i += 1) {
      expect(draftAppend.draft.proposedClips[i]!.timelineStartUs).toBe(
        draftAppend.draft.proposedClips[i - 1]!.timelineEndUs
      )
    }

    // Case C: Explicit REPLACE mode -> replaces full-length clip, places all 6 consecutively at 0,
    // preserves Audio 1, Undo/Redo works, and save/reopen preserves exact sequence!
    const draftReplace = compileEditPlanToDraft({
      plan,
      project: projectWithFullClip,
      assetId: videoAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: videoAsset.durationUs,
      targetVideoTrackId: vTrackId,
      placementMode: 'replace_asset_clips'
    })
    expect(draftReplace.ok).toBe(true)
    if (!draftReplace.ok) return
    expect(draftReplace.draft.proposedClips.map((c) => c.decisionId)).toEqual([
      'd_01', 'd_02', 'd_03', 'd_04', 'd_05', 'd_06'
    ])
    expect(draftReplace.draft.proposedClips.map((c) => c.timelineStartUs)).toEqual([
      0, 2_300_000, 4_300_000, 6_300_000, 8_300_000, 10_300_000
    ])
    expect(draftReplace.draft.proposedClips[5]!.timelineEndUs).toBe(25_800_000)

    useProjectStore.getState().setLoadedProject(projectWithFullClip, created.filePath)
    const applied = await applyTimelineDraft(draftReplace.draft, videoAsset.path, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(applied.ok).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks.find((t) => t.id === vTrackId)!.clips).toHaveLength(6)
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(
      useProjectStore.getState().activeProject!.tracks.find((t) => t.id === vTrackId)!.clips.map((c) => c.id)
    ).toEqual(['clip_full_src'])
    expect(useProjectStore.getState().redoTracks()).toBe(true)

    const saved = await projectService.saveProject({
      project: useProjectStore.getState().activeProject!,
      filePath: created.filePath
    })
    const reopened = await projectService.openProject(saved.filePath)
    expect(reopened.project.schemaVersion).toBe(1)
    const reopenedClips = reopened.project.tracks.find((t) => t.id === vTrackId)!.clips
    expect(reopenedClips.map((c) => c.timelineStartUs)).toEqual([
      0, 2_300_000, 4_300_000, 6_300_000, 8_300_000, 10_300_000
    ])
    expect(reopened.project.tracks.find((t) => t.id === aTrackId)!.clips).toEqual([otherTrackClip])
  })
})
