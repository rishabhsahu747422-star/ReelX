import { RunSceneUnderstandingRequestSchema } from '@shared/sceneUnderstanding'
import { SubmitAnalysisJobRequestSchema } from '@shared/schemas'
import { WHISPER_MODEL_CATALOG, chooseInstalledWhisperModel, type ModelStatus } from '@shared/analysis'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreativeDirectionProposal, CreativeEditPlan } from '@shared/creativeEditPlan'
import type { AnalysisJob } from '@shared/analysis'
import { compileCreativeEditPlanToDraft } from '@shared/creativeTimelineDraft'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
  type ProjectFootageUnderstanding
} from '@shared/footageUnderstanding'
import type { MediaAsset, Project } from '@shared/project'
import { EditingToolsStore } from '../src/main/services/editingToolsStore'
import { ExportService } from '../src/main/services/exportService'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import {
  applyCreativeTimelineDraft,
  resetAppliedDraftsForTest
} from '../src/renderer/src/lib/autoEditActions'
import {
  runAutoEditWorkflow,
  selectInstalledWhisperModel,
  createDefaultCreativeWorkflowDeps,
  runCreativeDirectionExecutionWorkflow,
  runCreativeDirectionsWorkflow,
  type CreativeWorkflowDeps,
  type CreativeWorkflowProgress
} from '../src/renderer/src/lib/creativeWorkflow'
import { useProjectStore } from '../src/renderer/src/store/projectStore'
import { finalizeStudioEdit, makeStudioExportRequest } from '../src/renderer/src/lib/studioGeneration'
import { useTimelineStore } from '../src/renderer/src/store/timelineStore'

let tempDir = ''
let clipAPath = ''
let clipBPath = ''
let hasFfmpeg = false
const FP = 'c'.repeat(64)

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

function makeProject(): Project {
  const now = new Date().toISOString()
  const assets: MediaAsset[] = [
    {
      id: 'vid_1',
      path: clipAPath || 'C:\\fixtures\\vid_1.mp4',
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
    },
    {
      id: 'vid_2',
      path: clipBPath || 'C:\\fixtures\\vid_2.mp4',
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
    id: 'proj_m196_test',
    name: 'M19.6 Workflow Test',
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
    tracks: [
      { id: 'trk_v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] },
      { id: 'trk_a1', type: 'audio', name: 'Audio 1', order: 1, muted: false, hidden: false, clips: [] }
    ]
  }
}

function makeUnderstanding(project: Project): ProjectFootageUnderstanding {
  const now = new Date().toISOString()
  return {
    schemaVersion: FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
    aggregatorVersion: FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
    projectId: project.id,
    projectFingerprint: FP,
    computedAt: now,
    assetCount: project.assets.length,
    availableAssetCount: project.assets.length,
    missingAssetIds: [],
    reusedAssetIds: [],
    recomputedAssetIds: project.assets.map((a) => a.id),
    totalDurationUs: project.assets.reduce((acc, a) => acc + a.durationUs, 0),
    totalSegmentCount: 0,
    gymContentDetected: null,
    contextBreakdown: {},
    shotBreakdown: {},
    uncertainSegmentCount: 0,
    repetitiveGroups: [],
    assets: [],
    warnings: [],
    projectSummary: 'Test fixture project footage understanding.'
  }
}

function makePlan(project: Project, overrides?: Partial<CreativeEditPlan>): CreativeEditPlan {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    planId: 'cpl_m196_auto',
    projectId: project.id,
    mode: 'auto',
    selectedFormatId: 'workout_montage',
    selectedDirectionId: null,
    assetIds: ['vid_1', 'vid_2'],
    customInstructions: '',
    planTitle: 'M19.6 Auto Montage',
    creativeConcept: 'Two-clip workout edit with warm grade and UTF-8 quote.',
    intendedAudience: 'Test',
    emotionalTone: 'Focused',
    openingHook: 'Open on clip 1',
    pacingStrategy: 'Tight sequential cuts',
    audioStrategy: 'music_first',
    rationale: 'Grounded in both imported video assets.',
    confidence: 0.88,
    estimatedOutputDurationUs: 3_000_000,
    shotSelections: [
      {
        shotId: 's1',
        assetId: 'vid_1',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 1_500_000,
        role: 'hook',
        playbackRate: 1,
        rationale: 'Opening clip 1',
        evidenceRefs: ['vid_1'],
        recommendedEffects: [
          {
            toolId: 'color.grade',
            params: { temperature: 0.2, tint: 0, vignette: 0.25, sharpen: 0.1 },
            rationale: 'Warm opener'
          }
        ],
        requestedCapabilities: [],
        confidence: 0.9
      },
      {
        shotId: 's2',
        assetId: 'vid_2',
        sceneId: null,
        sourceStartUs: 0,
        sourceEndUs: 1_500_000,
        role: 'outro',
        playbackRate: 1,
        rationale: 'Closing clip 2',
        evidenceRefs: ['vid_2'],
        recommendedEffects: [
          {
            toolId: 'transition.fade',
            params: { kind: 0, durationUs: 400_000, audioCrossfade: 1 },
            rationale: 'Smooth crossfade into clip 2'
          }
        ],
        requestedCapabilities: [],
        confidence: 0.85
      }
    ],
    textSuggestions: [
      {
        textId: 't1',
        startUs: 100_000,
        endUs: 1_400_000,
        kind: 'quote',
        text: 'Consistent Effort — मेहनत',
        rationale: 'Opening quote'
      }
    ],
    unsupportedCapabilityWarnings: [],
    warnings: [],
    provider: 'ollama',
    model: 'qwen3:4b',
    fallbackUsed: false,
    fallbackFrom: null,
    fallbackReason: null,
    projectFingerprint: FP,
    assetFingerprints: { vid_1: FP, vid_2: FP },
    generatedAt: now,
    ...overrides
  }
}

function makeDirections(): CreativeDirectionProposal[] {
  return [
    {
      directionId: 'dir_1',
      formatId: 'workout_montage',
      title: 'High-Energy Montage',
      concept: 'Fast rhythmic cuts across both clips.',
      intendedAudience: 'Short-form viewers',
      emotionalTone: 'Intense',
      openingHook: 'Start on peak movement',
      pacingStrategy: 'Fast 1.5s cuts',
      audioStrategy: 'music_first',
      typographyPlan: 'Bold motivational title',
      rationale: 'Strong pacing contrast.',
      evidenceAssetIds: ['vid_1', 'vid_2'],
      estimatedDurationUs: 3_000_000,
      confidence: 0.9
    },
    {
      directionId: 'dir_2',
      formatId: 'gym_vlog',
      title: 'Calm Cinematic Vlog',
      concept: 'Slower ambient edit preserving continuity.',
      intendedAudience: 'Community followers',
      emotionalTone: 'Authentic',
      openingHook: 'Gentle fade-in opener',
      pacingStrategy: 'Measured 2s–3s holds',
      audioStrategy: 'ambient',
      typographyPlan: 'Minimal lower-third caption',
      rationale: 'Balanced story pacing.',
      evidenceAssetIds: ['vid_1', 'vid_2'],
      estimatedDurationUs: 4_000_000,
      confidence: 0.82
    }
  ]
}

beforeAll(async () => {
  hasFfmpeg = spawnSync('ffmpeg', ['-version'], { shell: false, windowsHide: true }).status === 0
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m196-'))
  if (!hasFfmpeg) return

  clipAPath = path.join(tempDir, 'vid_1.mp4')
  clipBPath = path.join(tempDir, 'vid_2.mp4')

  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=darkred:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    clipAPath
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=navy:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '128k',
    clipBPath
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

describe('M19.6 — Sequential Auto Edit & Creative Edit Workflow', () => {
  it('sends only schema-authorized vision IPC fields for 48-minute footage, and chooses installed medium Whisper', async () => {
    const model = (size: ModelStatus['modelSize'], installed: boolean): ModelStatus => ({
      ...WHISPER_MODEL_CATALOG[size], installed, valid: installed,
      localPath: installed ? 'models/medium' : null, diskSizeBytes: installed ? 100 : null,
      validationError: null
    })
    const models = [model('base', false), model('medium', true)]
    expect(chooseInstalledWhisperModel(models)).toBe('medium')
    const submitJob = vi.fn(async (raw: unknown) => {
      const parsed = SubmitAnalysisJobRequestSchema.parse(raw)
      expect(parsed.settings).toMatchObject({ modelSize: 'medium', language: 'auto', device: 'auto' })
      return { ok: true, data: { job: { jobId: 'tx', status: 'completed', fromCache: true } } }
    })
    const runSceneUnderstanding = vi.fn(async (raw: unknown) => {
      const req = RunSceneUnderstandingRequestSchema.parse(raw)
      expect(req.maxWindows).toBe(36)
      expect(req.framesPerWindow).toBe(2)
      expect(raw).not.toHaveProperty('durationUs')
      return { ok: true, data: {} }
    })
    vi.stubGlobal('window', { reelx: {
      analysis: { listModels: async () => ({ ok: true, data: { models } }), submitJob },
      ai: { runSceneUnderstanding }
    } })
    try {
      const deps = createDefaultCreativeWorkflowDeps()
      const fields = { projectId: 'gym_project', assetId: 'gym_asset', filePath: 'gym.mp4' }
      expect(await deps.runAnalysisJob({ ...fields, analysisType: 'transcription' })).toEqual({ ok: true, fromCache: true })
      expect(await deps.runSceneUnderstanding({ ...fields, requestId: 'gym_request', durationUs: 48 * 60 * 1_000_000 })).toEqual({ ok: true })
      expect(runSceneUnderstanding).toHaveBeenCalledOnce()
      expect(submitJob).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })

  it('reconciles a worker job completed before the progress subscription', async () => {
    const unsubscribe = vi.fn()
    vi.stubGlobal('window', { reelx: { analysis: {
      submitJob: async () => ({ ok: true, data: { job: { jobId: 'fast-job', status: 'processing' } } }),
      onJobUpdated: () => unsubscribe,
      getStatus: async () => ({ ok: true, data: { jobs: [{ jobId: 'fast-job', status: 'completed', fromCache: false }] } })
    } } })
    try {
      const result = await createDefaultCreativeWorkflowDeps().runAnalysisJob({
        projectId: 'proj', assetId: 'asset', filePath: 'fixture.mp4', analysisType: 'scene_detection'
      })
      expect(result).toEqual({ ok: true, fromCache: false })
      expect(unsubscribe).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })

  it('enforces strictly sequential GPU/analysis execution (max concurrency = 1) and compiles real draft', async () => {
    const project = makeProject()
    project.assets.push({id:'music',path:'C:\\fixtures\\beat.wav',mediaType:'audio',durationUs:8_000_000,audioCodec:'pcm_s16le',audioChannels:1,audioSampleRate:48000})
    const understanding = makeUnderstanding(project)
    const plan = makePlan(project)
    let activeCount = 0
    let maxConcurrent = 0
    const order: string[] = []
    const progress: CreativeWorkflowProgress[] = []

    const track = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      activeCount += 1
      maxConcurrent = Math.max(maxConcurrent, activeCount)
      order.push(`start:${label}`)
      await new Promise((r) => setTimeout(r, 8))
      try {
        return await fn()
      } finally {
        order.push(`end:${label}`)
        activeCount -= 1
      }
    }

    const deps: CreativeWorkflowDeps = {
      runAnalysisJob: ({ assetId, analysisType, onJobProgress }) =>
        track(`${analysisType}:${assetId}`, async () => {
          if (analysisType === 'visual_analysis') {
            onJobProgress?.({ progress: 72, message: 'Measuring distributed motion samples' } as AnalysisJob)
          }
          return { ok: true as const, fromCache: false }
        }),
      listVisionModels: async () => ({ ok: true, count: 1 }),
      runSceneUnderstanding: ({ assetId }) =>
        track(`vlm:${assetId}`, async () => ({ ok: true as const })),
      cancelSceneUnderstanding: async () => undefined,
      buildFootageUnderstanding: () =>
        track('fu', async () => ({ ok: true as const, data: understanding })),
      generateAutoPlan: ({ assetIds }) => {
        expect(assetIds).toEqual(['vid_1', 'vid_2'])
        return track('auto_plan', async () => ({ ok: true as const, data: plan }))
      },
      proposeDirections: async () => ({
        ok: true,
        data: {
          directions: makeDirections(),
          warnings: [],
          provider: 'ollama',
          model: 'qwen3:4b',
          fallbackUsed: false,
          projectFingerprint: FP
        }
      }),
      generateExecutionPlan: async () => ({ ok: true, data: plan }),
      cancelCreativePlan: async () => undefined,
      compileDraft: ({ project: p, existingClipEffects, targetVideoTrackId, placementMode, finishingOptions }) =>
        track('compile', async () => {
          const compiled = compileCreativeEditPlanToDraft({
            plan,
            project: p,
            existingClipEffects,
            currentProjectFingerprint: FP,
            targetVideoTrackId,
            placementMode,
            finishingOptions
          })
          return compiled.ok
            ? { ok: true as const, data: compiled.draft }
            : { ok: false as const, error: compiled.errors.join(' ') }
        })
    }

    const res = await runAutoEditWorkflow(
      {
        project,
        assetIds: ['vid_1', 'vid_2'],
        finishingOptions: {autoCaptions:false,musicAssetId:'music',syncMusicBeats:true},
        runTranscription: true,
        runSceneUnderstanding: true,
        onProgress: (event) => progress.push(event)
      },
      deps
    )

    expect(res.ok).toBe(true)
    expect(progress.some(p => p.stage === 'visual_analysis' && p.stagePercent === 72 &&
      p.message === 'Measuring distributed motion samples')).toBe(true)
    expect(order.indexOf('end:visual_analysis:vid_1')).toBeGreaterThan(order.indexOf('end:scene_detection:vid_1'))
    expect(order.indexOf('end:visual_analysis:vid_1')).toBeLessThan(order.indexOf('start:vlm:vid_1'))
    expect(order.indexOf('end:visual_analysis:vid_2')).toBeLessThan(order.indexOf('start:vlm:vid_2'))
    expect(maxConcurrent).toBe(1) // ZERO overlapping heavy stages!
    expect(order.indexOf('end:visual_analysis:vid_1')).toBeLessThan(order.indexOf('start:vlm:vid_1'))
    expect(order.indexOf('end:vlm:vid_1')).toBeLessThan(order.indexOf('start:scene_detection:vid_2'))
    expect(order.indexOf('end:vlm:vid_2')).toBeLessThan(order.indexOf('start:audio_analysis:music'))
    expect(order.indexOf('end:audio_analysis:music')).toBeLessThan(order.indexOf('start:fu'))
    expect(order.indexOf('end:fu')).toBeLessThan(order.indexOf('start:auto_plan'))
    expect(order.indexOf('end:auto_plan')).toBeLessThan(order.indexOf('start:compile'))
    if (res.ok) {
      expect(res.draft.executionReport.appliedClipCount).toBe(2)
      expect(res.draft.executionReport.attachedEffectCount).toBe(3)
      expect(res.draft.executionReport.musicClipCount).toBe(1)
      expect(res.draft.executionReport.textOverlayCount).toBe(1)
    }
  })

  it('selects an existing medium model instead of assuming base is installed', () => {
    expect(selectInstalledWhisperModel([{modelSize:'base',valid:false},{modelSize:'medium',valid:true}])).toBe('medium')
    expect(selectInstalledWhisperModel([{modelSize:'base',valid:false}])).toBeUndefined()
    expect(selectInstalledWhisperModel([{modelSize:'small',valid:true},{modelSize:'medium',valid:true}])).toBe('small')
  })

  it('stops premium generation rather than silently creating a blind edit when frames or transcription fail', async () => {
    const project = makeProject()
    let failedType = 'transcription'
    const calls: string[] = []
    const deps: CreativeWorkflowDeps = {
      runAnalysisJob: async ({analysisType}) => {
        calls.push(analysisType)
        return analysisType === failedType ? {ok:false,error:'missing prerequisite'} : {ok:true,fromCache:false}
      },
      listVisionModels: async () => ({ok:true,count:1}),
      runSceneUnderstanding: async () => { calls.push('vlm'); return {ok:true} },
      cancelSceneUnderstanding: async () => undefined,
      buildFootageUnderstanding: async () => { throw new Error('must not aggregate') },
      generateAutoPlan: async () => { throw new Error('must not plan') },
      proposeDirections: async () => { throw new Error('must not propose') },
      generateExecutionPlan: async () => { throw new Error('must not plan') },
      cancelCreativePlan: async () => undefined,
      compileDraft: async () => { throw new Error('must not compile') }
    }
    const options = {project, assetIds:['vid_1'],runTranscription:true,runSceneUnderstanding:true,requireRequestedAnalysis:true}
    expect(await runAutoEditWorkflow(options,deps)).toMatchObject({ok:false,failedStage:'transcription'})
    failedType = 'visual_analysis'
    expect(await runAutoEditWorkflow(options,deps)).toMatchObject({ok:false,failedStage:'visual_analysis'})
    expect(calls).not.toContain('vlm')
    failedType = 'none'
    deps.listVisionModels = async () => ({ok:true,count:0})
    expect(await runAutoEditWorkflow(options,deps)).toMatchObject({ok:false,failedStage:'scene_understanding'})
    expect(calls).not.toContain('vlm')
  })

  it('propagates real cancellation immediately and stops downstream stages', async () => {
    const project = makeProject()
    const ctrl = new AbortController()
    let cancelledReqId: string | null = null
    let planCalled = false

    const deps: CreativeWorkflowDeps = {
      runAnalysisJob: async () => ({ ok: true, fromCache: false }),
      listVisionModels: async () => ({ ok: true, count: 1 }),
      runSceneUnderstanding: async ({ requestId }) => {
        ctrl.abort()
        cancelledReqId = requestId
        return { ok: false, error: 'aborted' }
      },
      cancelSceneUnderstanding: async (reqId) => {
        cancelledReqId = reqId
      },
      buildFootageUnderstanding: async () => ({ ok: true, data: makeUnderstanding(project) }),
      generateAutoPlan: async () => {
        planCalled = true
        return { ok: true, data: makePlan(project) }
      },
      proposeDirections: async () => ({
        ok: true,
        data: {
          directions: makeDirections(),
          warnings: [],
          provider: 'ollama',
          model: 'qwen3:4b',
          fallbackUsed: false,
          projectFingerprint: FP
        }
      }),
      generateExecutionPlan: async () => ({ ok: true, data: makePlan(project) }),
      cancelCreativePlan: async () => undefined,
      compileDraft: async () => ({ ok: false, error: 'should not compile' })
    }

    const res = await runAutoEditWorkflow(
      {
        project,
        assetIds: ['vid_1'],
        runSceneUnderstanding: true,
        signal: ctrl.signal
      },
      deps
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.cancelled).toBe(true)
    expect(cancelledReqId).not.toBeNull()
    expect(planCalled).toBe(false)
  })

  it('surfaces honest warnings when vision model or audio stream is missing and supports retry after failure', async () => {
    const project = makeProject()
    const understanding = makeUnderstanding(project)
    const plan = makePlan(project)
    let attempt = 0

    const deps: CreativeWorkflowDeps = {
      runAnalysisJob: async ({ analysisType }) => {
        if (analysisType === 'audio_analysis') return { ok: false, error: 'No audio stream' }
        return { ok: true, fromCache: true }
      },
      listVisionModels: async () => ({ ok: true, count: 0 }), // no VLM installed
      runSceneUnderstanding: async () => ({ ok: false, error: 'unused' }),
      cancelSceneUnderstanding: async () => undefined,
      buildFootageUnderstanding: async () => ({ ok: true, data: understanding }),
      generateAutoPlan: async () => {
        attempt += 1
        if (attempt === 1) return { ok: false, error: 'Temporary LLM timeout' }
        return { ok: true, data: plan }
      },
      proposeDirections: async () => ({ ok: false, error: 'unused' }),
      generateExecutionPlan: async () => ({ ok: true, data: plan }),
      cancelCreativePlan: async () => undefined,
      compileDraft: async ({ project: p }) => {
        const c = compileCreativeEditPlanToDraft({ plan, project: p, currentProjectFingerprint: FP })
        return c.ok ? { ok: true, data: c.draft } : { ok: false, error: c.errors.join(' ') }
      }
    }

    // Attempt 1 fails cleanly at generating_plan with honest warnings
    const first = await runAutoEditWorkflow({ project, assetIds: ['vid_1', 'vid_2'] }, deps)
    expect(first.ok).toBe(false)
    if (!first.ok) {
      expect(first.failedStage).toBe('generating_plan')
      expect(first.warnings.some((w) => w.includes('Audio analysis skipped'))).toBe(true)
      expect(first.warnings.some((w) => w.includes('no local Ollama vision model'))).toBe(true)
    }

    // Retry succeeds cleanly
    const second = await runAutoEditWorkflow({ project, assetIds: ['vid_1', 'vid_2'] }, deps)
    expect(second.ok).toBe(true)
    expect(attempt).toBe(2)
  })

  it('runs Creative Edit (2 distinct directions -> selection + instructions -> compile -> atomic apply)', async () => {
    const project = makeProject()
    useProjectStore.getState().setLoadedProject(project, 'C:\\test\\creative.reelx.json')
    const understanding = makeUnderstanding(project)
    let capturedInstructions = ''
    let capturedDirectionId = ''

    const deps: CreativeWorkflowDeps = {
      runAnalysisJob: async () => ({ ok: true, fromCache: true }),
      listVisionModels: async () => ({ ok: true, count: 0 }),
      runSceneUnderstanding: async () => ({ ok: true }),
      cancelSceneUnderstanding: async () => undefined,
      buildFootageUnderstanding: async () => ({ ok: true, data: understanding }),
      generateAutoPlan: async () => ({ ok: false, error: 'unused' }),
      proposeDirections: async () => ({
        ok: true,
        data: {
          directions: makeDirections(),
          warnings: [],
          provider: 'ollama',
          model: 'qwen3:4b',
          fallbackUsed: false,
          projectFingerprint: FP
        }
      }),
      generateExecutionPlan: async ({ selectedDirection, customInstructions, assetIds }) => {
        expect(assetIds).toEqual(understanding.assets.map((asset) => asset.assetId))
        capturedDirectionId = selectedDirection.directionId
        capturedInstructions = customInstructions ?? ''
        return {
          ok: true,
          data: makePlan(project, {
            planId: 'cpl_m196_creative',
            mode: 'creative',
            selectedDirectionId: selectedDirection.directionId,
            selectedFormatId: selectedDirection.formatId,
            customInstructions: capturedInstructions
          })
        }
      },
      cancelCreativePlan: async () => undefined,
      compileDraft: async ({ project: p, existingClipEffects }) => {
        const c = compileCreativeEditPlanToDraft({
          plan: makePlan(project, {
            planId: 'cpl_m196_creative',
            mode: 'creative',
            selectedDirectionId: capturedDirectionId,
            selectedFormatId: 'gym_vlog'
          }),
          project: p,
          existingClipEffects,
          currentProjectFingerprint: FP
        })
        return c.ok ? { ok: true, data: c.draft } : { ok: false, error: c.errors.join(' ') }
      }
    }

    const dirRes = await runCreativeDirectionsWorkflow(
      { project, assetIds: ['vid_1', 'vid_2'] },
      deps
    )
    expect(dirRes.ok).toBe(true)
    if (!dirRes.ok) return
    expect(dirRes.directions).toHaveLength(2)
    expect(dirRes.directions[0]!.formatId).not.toBe(dirRes.directions[1]!.formatId)

    const execRes = await runCreativeDirectionExecutionWorkflow(
      {
        project,
        selectedDirection: dirRes.directions[1]!,
        customInstructions: 'Make opening calm and add Hindi quote',
        understanding: dirRes.understanding
      },
      deps
    )
    expect(execRes.ok).toBe(true)
    if (!execRes.ok) return
    expect(capturedDirectionId).toBe('dir_2')
    expect(capturedInstructions).toContain('Hindi quote')

    const applyRes = await applyCreativeTimelineDraft(execRes.draft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(applyRes.ok).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(2)
    expect(useProjectStore.getState().textOverlays).toHaveLength(1)
  })

  it('Studio automatically applies a validated edit and requests export only after commit', async () => {
    const project = makeProject()
    useProjectStore.getState().setLoadedProject(project, path.join(tempDir, 'studio.reelx.json'))
    const compiled = compileCreativeEditPlanToDraft({ plan: makePlan(project), project, currentProjectFingerprint: FP })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const renderRequests: string[] = []
    const result = await finalizeStudioEdit(compiled.draft, {
      outputPath: 'studio.mp4',
      validation: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } }),
      onRender: (output) => {
        const current = useProjectStore.getState()
        expect(current.activeProject?.tracks[0]?.clips).toHaveLength(2)
        expect(current.textOverlays).toHaveLength(1)
        expect(useTimelineStore.getState().previewMode).toBe('timeline')
        const request = makeStudioExportRequest(current.activeProject!, output, current.clipEffects, current.textOverlays, true)
        expect(request.settings).toMatchObject({ width: 640, height: 360, overwriteConfirmed: false, normalizeLoudness: true })
        expect(request.clipEffectsByClipId).toEqual(current.clipEffects)
        expect(request.textOverlays).toEqual(current.textOverlays)
        expect(request.preferNvenc).toBe(true)
        renderRequests.push(output)
      }
    })
    expect(result.ok).toBe(true)
    expect(renderRequests).toEqual(['studio.mp4'])
    expect(useProjectStore.getState().undoStack).toHaveLength(1)
    const duplicate = await finalizeStudioEdit(compiled.draft, { outputPath: 'studio.mp4', onRender: (output) => renderRequests.push(output) })
    expect(duplicate.ok).toBe(false)
    expect(renderRequests).toHaveLength(1)
  })

  it('Studio never renders when authoritative validation fails or cancellation arrives before commit', async () => {
    const project = makeProject()
    useProjectStore.getState().setLoadedProject(project, path.join(tempDir, 'studio-cancel.reelx.json'))
    const compiled = compileCreativeEditPlanToDraft({ plan: makePlan(project), project, currentProjectFingerprint: FP })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const output: string[] = []
    const failed = await finalizeStudioEdit(compiled.draft, {
      outputPath: 'studio.mp4', onRender: (file) => output.push(file),
      validation: async () => ({ ok: true, data: { valid: false, errors: ['Rejected'], warnings: [] } })
    })
    expect(failed.ok).toBe(false)
    const ctrl = new AbortController()
    const cancelled = await finalizeStudioEdit(compiled.draft, {
      signal: ctrl.signal, outputPath: 'studio.mp4', onRender: (file) => output.push(file),
      validation: async () => {
        ctrl.abort()
        return { ok: true, data: { valid: true, errors: [], warnings: [] } }
      }
    })
    expect(cancelled.ok).toBe(false)
    expect(output).toEqual([])
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toEqual([])
    expect(useProjectStore.getState().undoStack).toEqual([])
  })

  it('completes AI edit -> atomic apply -> sidecar persistence -> real FFmpeg studio export', async () => {
    if (!hasFfmpeg) return
    const project = makeProject()
    useProjectStore.getState().setLoadedProject(project, path.join(tempDir, 'auto.reelx.json'))
    const plan = makePlan(project)
    const compiled = compileCreativeEditPlanToDraft({
      plan,
      project,
      currentProjectFingerprint: FP
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    // Apply atomically
    const applyRes = await applyCreativeTimelineDraft(compiled.draft, {
      validateFn: async () => ({ ok: true, data: { valid: true, errors: [], warnings: [] } })
    })
    expect(applyRes.ok).toBe(true)

    const editedProject = useProjectStore.getState().activeProject!
    const clipEffects = useProjectStore.getState().clipEffects
    const textOverlays = useProjectStore.getState().textOverlays

    // Sidecar persistence round-trip preserves effects AND UTF-8 text overlays
    const storeFile = path.join(tempDir, 'editing-tools-m196.json')
    const store = new EditingToolsStore(storeFile)
    await store.saveProjectEffects({
      projectId: editedProject.id,
      clipEffects,
      validClipIds: editedProject.tracks.flatMap((t) => t.clips.map((c) => c.id))
    })
    await store.saveProjectTextOverlays({
      projectId: editedProject.id,
      textOverlays
    })
    const reloaded = new EditingToolsStore(storeFile)
    expect(Object.keys(await reloaded.getProjectEffects(editedProject.id))).toHaveLength(2)
    expect(await reloaded.getProjectTextOverlays(editedProject.id)).toHaveLength(1)

    // The same MP4 request constructed by the automatic studio export path (real FFmpeg).
    const outPath = path.join(tempDir, 'm196_auto_edit_final.mp4')
    const service = new ExportService()
    const renderResult = await new Promise<{ status: string; error: string | null }>((resolve, reject) => {
      void service
        .startExport({
          ...makeStudioExportRequest(editedProject, outPath, clipEffects, textOverlays, true),
          onProgress: () => undefined,
          onCompleted: (ev) => resolve({ status: ev.status, error: ev.error })
        })
        .catch(reject)
    })

    expect(renderResult.error).toBeNull()
    expect(renderResult.status).toBe('completed')

    // Two 1.5s clips with 0.4s crossfade => exact ~2.6s duration!
    const meta = await analyzeMediaFile(outPath)
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(360)
    expect(Math.abs(meta.durationUs - 2_600_000)).toBeLessThan(150_000)
    expect(meta.audioChannels).toBeGreaterThan(0)
  }, 45_000)
})
