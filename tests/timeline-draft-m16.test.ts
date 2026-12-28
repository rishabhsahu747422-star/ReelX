import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type {
  AssetIntelligenceOverview,
  AudioAnalysisResult,
  SceneDetectionResult
} from '../src/shared/analysis'
import {
  EDIT_PLAN_SCHEMA_VERSION,
  type AiEditPlan,
  type EditPlanDecision
} from '../src/shared/editPlan'
import {
  DEFAULT_PROJECT_SETTINGS,
  PROJECT_SCHEMA_VERSION,
  ProjectSchema,
  type MediaAsset,
  type Project
} from '../src/shared/project'
import {
  areTracksReferentiallyValid,
  findTrackReferentialIntegrityError
} from '../src/shared/timeline'
import {
  TIMELINE_DRAFT_SCHEMA_VERSION,
  TimelineDraftSchema,
  compileEditPlanToDraft,
  computeProjectRevision
} from '../src/shared/timelineDraft'
import { AiEditPlanStore } from '../src/main/services/ai/editPlanStore'
import { buildEditPlanContext } from '../src/main/services/ai/editPlanContextBuilder'
import { TimelineDraftService } from '../src/main/services/ai/timelineDraftService'
import type { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ProjectService } from '../src/main/services/projectService'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import {
  applyTimelineDraft,
  hasDraftBeenApplied,
  resetAppliedDraftsForTest
} from '../src/renderer/src/lib/autoEditActions'
import { useProjectStore } from '../src/renderer/src/store/projectStore'
import { useTimelineStore } from '../src/renderer/src/store/timelineStore'

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg fixture failed (${code}): ${stderr}`))
    })
  })
}

async function sha256File(filePath: string): Promise<string> {
  const data = await fs.readFile(filePath)
  return createHash('sha256').update(data).digest('hex')
}

function makeSceneResult(durationUs: number): SceneDetectionResult {
  const quarter = Math.floor(durationUs / 4)
  return {
    analyzerId: 'reelx.scene_detection',
    analyzerVersion: '1.0.0',
    keyframeExtractorVersion: '1.0.0',
    algorithm: 'content',
    sourceDurationUs: durationUs,
    fpsNumerator: 30,
    fpsDenominator: 1,
    totalFramesProcessed: Math.round((durationUs / 1_000_000) * 30),
    keyframeDirKey: null,
    elapsedMs: 500,
    scenes: [0, 1, 2, 3].map((i) => ({
      sceneId: `sc_${String(i + 1).padStart(4, '0')}`,
      index: i,
      startUs: i * quarter,
      endUs: i === 3 ? durationUs : (i + 1) * quarter,
      durationUs: i === 3 ? durationUs - i * quarter : quarter,
      startFrame: i * 90,
      endFrame: (i + 1) * 90,
      keyframeTimestampUs: i * quarter + 50_000,
      keyframeFileName: null,
      keyframeWidth: null,
      keyframeHeight: null
    }))
  }
}

function makeAudioResult(durationUs: number): AudioAnalysisResult {
  return {
    analyzerId: 'reelx.audio_analysis',
    analyzerVersion: '1.0.0',
    ffmpegVersion: '9.0.2',
    audioStreamIndex: 0,
    durationUs,
    sampleRate: 48000,
    channels: 2,
    codecName: 'aac',
    noiseThresholdDb: -35,
    minSilenceDurationMs: 500,
    lowVolumeThresholdDb: -25,
    minLowVolumeDurationMs: 2000,
    metrics: {
      integratedLufs: -18.0,
      loudnessRangeLu: 5.0,
      truePeakDb: -1.5,
      samplePeakDb: -1.8,
      rmsLevelDb: -20.5,
      crestFactorDb: 18.7,
      flatFactor: 0,
      sampleCount: 480_000,
      clippingDetected: false,
      clippedSampleCount: 0
    },
    silenceIntervals: [],
    lowVolumeIntervals: [],
    totalSilenceDurationUs: 0,
    elapsedMs: 300,
    notes: []
  }
}

function makeMockJobQueue(
  durationUs: number,
  options?: { sceneStale?: boolean }
): AnalysisJobQueue {
  const sceneResult = makeSceneResult(durationUs)
  const audioResult = makeAudioResult(durationUs)
  const now = '2026-12-28T00:00:00.000Z'
  return {
    getAssetIntelligenceOverview: async (
      projectId: string,
      assetId: string,
      filePath: string
    ): Promise<AssetIntelligenceOverview> => ({
      projectId,
      assetId,
      sourceAvailable: true,
      checkedAt: now,
      visual: {
        analysisType: 'scene_detection',
        status: options?.sceneStale ? 'stale' : 'completed',
        statusReason: options?.sceneStale ? 'Source file changed.' : null,
        fromCache: !options?.sceneStale,
        analyzerVersion: '1.0.0',
        progress: options?.sceneStale ? 0 : 100,
        updatedAt: now,
        job: options?.sceneStale
          ? null
          : {
              jobId: 'job_scene_1',
              projectId,
              assetId,
              fileName: path.basename(filePath),
              mediaType: 'video',
              analysisType: 'scene_detection',
              analyzerId: 'reelx.scene_detection',
              analyzerVersion: '1.0.0',
              settings: {},
              cacheKey: 'c'.repeat(64),
              status: 'completed',
              progress: 100,
              stage: 'completed',
              message: 'ok',
              error: null,
              fromCache: true,
              createdAt: now,
              updatedAt: now,
              startedAt: now,
              completedAt: now,
              result: sceneResult
            }
      },
      speech: {
        analysisType: 'transcription',
        status: 'not_started',
        statusReason: null,
        fromCache: false,
        analyzerVersion: '1.0.0',
        progress: 0,
        updatedAt: now,
        job: null
      },
      audio: {
        analysisType: 'audio_analysis',
        status: 'completed',
        statusReason: null,
        fromCache: true,
        analyzerVersion: '1.0.0',
        progress: 100,
        updatedAt: now,
        job: {
          jobId: 'job_audio_1',
          projectId,
          assetId,
          fileName: path.basename(filePath),
          mediaType: 'video',
          analysisType: 'audio_analysis',
          analyzerId: 'reelx.audio_analysis',
          analyzerVersion: '1.0.0',
          settings: {},
          cacheKey: 'd'.repeat(64),
          status: 'completed',
          progress: 100,
          stage: 'completed',
          message: 'ok',
          error: null,
          fromCache: true,
          createdAt: now,
          updatedAt: now,
          startedAt: now,
          completedAt: now,
          result: audioResult
        }
      }
    })
  } as unknown as AnalysisJobQueue
}

function makePlan(params: {
  planId?: string
  projectId: string
  assetId: string
  sourceDurationUs: number
  analysisFingerprint: string
  decisions: EditPlanDecision[]
  suggestedOrder?: string[]
  estimatedOutputDurationUs?: number
  warnings?: string[]
  uncertainDecisions?: Array<{ decisionId: string; reason: string }>
}): AiEditPlan {
  return {
    schemaVersion: EDIT_PLAN_SCHEMA_VERSION,
    planId: params.planId ?? 'plan_m16_test_001',
    projectId: params.projectId,
    assetId: params.assetId,
    sourceDurationUs: params.sourceDurationUs,
    generatedAt: '2026-12-28T09:00:00.000Z',
    provider: 'ollama',
    model: 'gemma3:4b',
    fallbackUsed: false,
    fallbackFrom: null,
    fallbackReason: null,
    planTitle: 'Punchy Action Cut',
    objective: 'gameplay_highlight',
    customInstructions: '',
    creativeDirection: 'Fast opening with clean pacing and audio review.',
    editorialSummary: 'Opens with highlight hook, trims middle pause, flags audio check.',
    estimatedOutputDurationUs: params.estimatedOutputDurationUs ?? 8_000_000,
    decisions: params.decisions,
    suggestedOrder: params.suggestedOrder ?? params.decisions.map((d) => d.decisionId),
    warnings: params.warnings ?? [],
    uncertainDecisions: params.uncertainDecisions ?? [],
    analysisFingerprint: params.analysisFingerprint,
    analysisUsed: { visual: 'used', speech: 'missing', audio: 'used' }
  }
}

function makeTestProject(params: {
  projectId?: string
  primaryVideo: MediaAsset
  secondaryVideo: MediaAsset
  audioAsset: MediaAsset
  withExistingClips?: boolean
}): Project {
  const withClips = params.withExistingClips ?? false
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: params.projectId ?? 'proj_m16_001',
    name: 'M16 Auto Edit Test',
    createdAt: '2026-12-28T08:00:00.000Z',
    updatedAt: '2026-12-28T08:00:00.000Z',
    settings: {
      ...DEFAULT_PROJECT_SETTINGS,
      width: 640,
      height: 360,
      fpsNumerator: 30,
      fpsDenominator: 1
    },
    assets: [params.primaryVideo, params.secondaryVideo, params.audioAsset],
    tracks: [
      {
        id: 'trk_v1',
        name: 'Video 1',
        type: 'video',
        order: 0,
        muted: false,
        hidden: false,
        clips: withClips
          ? [
              {
                id: 'clip_existing_primary',
                assetId: params.primaryVideo.id,
                timelineStartUs: 0,
                sourceStartUs: 0,
                sourceEndUs: 2_000_000,
                playbackRate: 1
              },
              {
                id: 'clip_existing_other',
                assetId: params.secondaryVideo.id,
                timelineStartUs: 2_000_000,
                sourceStartUs: 0,
                sourceEndUs: 1_500_000,
                playbackRate: 1
              }
            ]
          : []
      },
      {
        id: 'trk_v2',
        name: 'Video 2 Overlay',
        type: 'video',
        order: 1,
        muted: false,
        hidden: false,
        clips: withClips
          ? [
              {
                id: 'clip_v2_untouched',
                assetId: params.secondaryVideo.id,
                timelineStartUs: 500_000,
                sourceStartUs: 0,
                sourceEndUs: 1_000_000,
                playbackRate: 1
              }
            ]
          : []
      },
      {
        id: 'trk_a1',
        name: 'Audio 1',
        type: 'audio',
        order: 2,
        muted: false,
        hidden: false,
        clips: withClips
          ? [
              {
                id: 'clip_a1_untouched',
                assetId: params.audioAsset.id,
                timelineStartUs: 0,
                sourceStartUs: 0,
                sourceEndUs: 3_000_000,
                playbackRate: 1
              }
            ]
          : []
      }
    ]
  }
}

const VALID_FP = 'a'.repeat(64)
const KNOWN_SCENES = new Set(['sc_0001', 'sc_0002', 'sc_0003', 'sc_0004'])

describe('M16 AI Auto Edit Engine — Timeline Draft Compiler, Safety & Persistence', () => {
  let tempDir: string
  let videoPath: string
  let secondaryVideoPath: string
  let audioPath: string
  let videoAsset: MediaAsset
  let secondaryVideoAsset: MediaAsset
  let audioAsset: MediaAsset
  let videoShaBefore: string
  let projectDir: string
  let recentStorePath: string
  let planStorePath: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m16-'))
    projectDir = path.join(tempDir, 'projects')
    await fs.mkdir(projectDir, { recursive: true })
    recentStorePath = path.join(tempDir, 'recent-projects.json')
    planStorePath = path.join(tempDir, 'ai-edit-plans.json')

    videoPath = path.join(tempDir, 'source_main.mp4')
    secondaryVideoPath = path.join(tempDir, 'source_broll.mp4')
    audioPath = path.join(tempDir, 'music_bed.wav')

    await runFfmpeg([
      '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10:sample_rate=48000',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      videoPath
    ])
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'color=c=blue:duration=4:size=320x180:rate=30',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      secondaryVideoPath
    ])
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5:sample_rate=48000',
      '-c:a', 'pcm_s16le',
      audioPath
    ])

    videoAsset = await analyzeMediaFile(videoPath)
    secondaryVideoAsset = await analyzeMediaFile(secondaryVideoPath)
    audioAsset = await analyzeMediaFile(audioPath)
    videoShaBefore = await sha256File(videoPath)
  }, 30_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    resetAppliedDraftsForTest()
    useProjectStore.getState().clearActiveProject()
    useTimelineStore.getState().resetForProject()
  })

  it('compiles all 8 M15 operations deterministically with REMOVE subtraction, REORDER preservation, and AUDIO_REVIEW annotation', () => {
    const dur = videoAsset.durationUs
    const project = makeTestProject({
      primaryVideo: videoAsset,
      secondaryVideo: secondaryVideoAsset,
      audioAsset,
      withExistingClips: true
    })
    const originalProjectJson = JSON.stringify(project)

    const decisions: EditPlanDecision[] = [
      {
        decisionId: 'd_open',
        operation: 'OPENING',
        assetId: videoAsset.id,
        startUs: 0,
        endUs: 1_500_000,
        sceneIds: ['sc_0001'],
        priority: 'high',
        confidence: 0.9,
        explanation: 'Strong opening hook.',
        evidence: ['Scene 1 action frame'],
        optional: false
      },
      {
        decisionId: 'd_trim_split',
        operation: 'TRIM',
        assetId: videoAsset.id,
        startUs: 2_000_000,
        endUs: 5_000_000,
        sceneIds: ['sc_0002'],
        priority: 'medium',
        confidence: 0.85,
        explanation: 'Trim action sequence (contains brief dead pause).',
        evidence: ['Pause at 3.0s-3.5s'],
        optional: false
      },
      {
        decisionId: 'd_rem',
        operation: 'REMOVE',
        assetId: videoAsset.id,
        startUs: 3_000_000,
        endUs: 3_500_000,
        sceneIds: [],
        priority: 'medium',
        confidence: 0.88,
        explanation: 'Exclude dead pause.',
        evidence: ['Silence interval'],
        optional: false
      },
      {
        decisionId: 'd_keep',
        operation: 'KEEP',
        assetId: videoAsset.id,
        startUs: 5_000_000,
        endUs: 6_000_000,
        sceneIds: ['sc_0003'],
        priority: 'medium',
        confidence: 0.8,
        explanation: 'Keep bridge shot.',
        evidence: ['Narrative continuity'],
        optional: false
      },
      {
        decisionId: 'd_highlight',
        operation: 'HIGHLIGHT',
        assetId: videoAsset.id,
        startUs: 6_000_000,
        endUs: 7_500_000,
        sceneIds: ['sc_0003'],
        priority: 'high',
        confidence: 0.95,
        explanation: 'Peak climax moment.',
        evidence: ['High energy scene'],
        optional: false
      },
      {
        decisionId: 'd_reorder',
        operation: 'REORDER',
        assetId: videoAsset.id,
        startUs: 7_500_000,
        endUs: 8_500_000,
        sceneIds: ['sc_0004'],
        priority: 'medium',
        confidence: 0.78,
        explanation: 'Teaser shot moved ahead of bridge.',
        evidence: ['Good visual hook'],
        optional: true
      },
      {
        decisionId: 'd_ending',
        operation: 'ENDING',
        assetId: videoAsset.id,
        startUs: 8_500_000,
        endUs: dur,
        sceneIds: ['sc_0004'],
        priority: 'high',
        confidence: 0.87,
        explanation: 'Clean closing shot.',
        evidence: ['Final scene boundary'],
        optional: false
      },
      {
        decisionId: 'd_audio',
        operation: 'AUDIO_REVIEW',
        assetId: videoAsset.id,
        startUs: 1_500_000,
        endUs: 2_000_000,
        sceneIds: [],
        priority: 'low',
        confidence: 0.72,
        explanation: 'Check background hum level before export.',
        evidence: ['RMS spike'],
        optional: true
      }
    ]

    const plan = makePlan({
      projectId: project.id,
      assetId: videoAsset.id,
      sourceDurationUs: dur,
      analysisFingerprint: VALID_FP,
      decisions,
      suggestedOrder: ['d_open', 'd_reorder', 'd_trim_split', 'd_keep', 'd_highlight', 'd_ending'],
      uncertainDecisions: [{ decisionId: 'd_reorder', reason: 'Verify narrative transition.' }]
    })

    const resA = compileEditPlanToDraft({
      plan,
      project,
      assetId: videoAsset.id,
      knownSceneIds: KNOWN_SCENES,
      currentAnalysisFingerprint: VALID_FP,
      authoritativeDurationUs: dur,
      targetVideoTrackId: 'trk_v1',
      placementMode: 'append'
    })
    const resB = compileEditPlanToDraft({
      plan,
      project,
      assetId: videoAsset.id,
      knownSceneIds: KNOWN_SCENES,
      currentAnalysisFingerprint: VALID_FP,
      authoritativeDurationUs: dur,
      targetVideoTrackId: 'trk_v1',
      placementMode: 'append'
    })

    expect(resA.ok).toBe(true)
    expect(resB.ok).toBe(true)
    if (!resA.ok || !resB.ok) return

    // Determinism: identical outputs byte-for-byte
    expect(resA.draft).toEqual(resB.draft)
    expect(TimelineDraftSchema.safeParse(resA.draft).success).toBe(true)

    // Input project NEVER mutated
    expect(JSON.stringify(project)).toBe(originalProjectJson)

    // d_trim_split [2s, 5s] minus REMOVE [3s, 3.5s] => 2 surviving clips
    // Total clips: d_open(1) + d_reorder(1) + d_trim_split(2) + d_keep(1) + d_highlight(1) + d_ending(1) = 7
    expect(resA.draft.proposedClips).toHaveLength(7)
    expect(resA.draft.schemaVersion).toBe(TIMELINE_DRAFT_SCHEMA_VERSION)
    expect(resA.draft.summary.removedCount).toBe(1)
    expect(resA.draft.summary.audioReviewCount).toBe(1)
    expect(resA.draft.summary.highlightedCount).toBe(1)
    expect(resA.draft.summary.reorderedCount).toBeGreaterThanOrEqual(1)
    expect(resA.draft.summary.preservedUnrelatedClipCount).toBe(4) // 2 on V1 + 1 on V2 + 1 on A1

    // REORDER preserves exact source in/out points
    const reorderedClip = resA.draft.proposedClips.find((c) => c.decisionId === 'd_reorder')
    expect(reorderedClip?.sourceStartUs).toBe(7_500_000)
    expect(reorderedClip?.sourceEndUs).toBe(8_500_000)
    expect(reorderedClip?.reordered).toBe(true)
    expect(reorderedClip?.timelineStartUs).toBe(3_500_000 + 1_500_000) // after existing V1 end (3.5s) + d_open (1.5s)

    // REMOVE split produced exact [2s, 3s] and [3.5s, 5s]
    const trimSplits = resA.draft.proposedClips.filter((c) => c.decisionId === 'd_trim_split')
    expect(trimSplits.map((c) => [c.sourceStartUs, c.sourceEndUs])).toEqual([
      [2_000_000, 3_000_000],
      [3_500_000, 5_000_000]
    ])

    // AUDIO_REVIEW creates annotation and NEVER mutes Audio 1 or alters its clips
    const audioAnn = resA.draft.reviewAnnotations.find((a) => a.kind === 'audio_review')
    expect(audioAnn?.decisionId).toBe('d_audio')
    const nextAudioTrack = resA.draft.proposedNextTracks.find((t) => t.id === 'trk_a1')
    expect(nextAudioTrack?.muted).toBe(false)
    expect(nextAudioTrack?.clips).toHaveLength(1)
    expect(nextAudioTrack?.clips[0]?.id).toBe('clip_a1_untouched')

    // HIGHLIGHT flag + annotation present
    expect(resA.draft.proposedClips.find((c) => c.decisionId === 'd_highlight')?.highlighted).toBe(true)
    expect(resA.draft.reviewAnnotations.some((a) => a.kind === 'highlight')).toBe(true)
    expect(resA.draft.reviewAnnotations.some((a) => a.kind === 'warning')).toBe(true)
  })

  it('replaces only target asset clips in replace_asset_clips mode while preserving unrelated assets and tracks', () => {
    const project = makeTestProject({
      primaryVideo: videoAsset,
      secondaryVideo: secondaryVideoAsset,
      audioAsset,
      withExistingClips: true
    })

    const plan = makePlan({
      projectId: project.id,
      assetId: videoAsset.id,
      sourceDurationUs: videoAsset.durationUs,
      analysisFingerprint: VALID_FP,
      decisions: [
        {
          decisionId: 'd_keep_1',
          operation: 'KEEP',
          assetId: videoAsset.id,
          startUs: 1_000_000,
          endUs: 3_000_000,
          sceneIds: ['sc_0001'],
          priority: 'high',
          confidence: 0.9,
          explanation: 'Keep primary segment.',
          evidence: ['Action'],
          optional: false
        }
      ]
    })

    const res = compileEditPlanToDraft({
      plan,
      project,
      assetId: videoAsset.id,
      knownSceneIds: KNOWN_SCENES,
      currentAnalysisFingerprint: VALID_FP,
      authoritativeDurationUs: videoAsset.durationUs,
      targetVideoTrackId: 'trk_v1',
      placementMode: 'replace_asset_clips'
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return

    const v1 = res.draft.proposedNextTracks.find((t) => t.id === 'trk_v1')!
    // Old primary clip removed, secondaryVideo clip preserved, 1 new clip appended after secondary (3.5s)
    expect(v1.clips.some((c) => c.id === 'clip_existing_primary')).toBe(false)
    expect(v1.clips.some((c) => c.id === 'clip_existing_other')).toBe(true)
    expect(v1.clips).toHaveLength(2)
    expect(res.draft.summary.preservedUnrelatedClipCount).toBe(3) // 1 other on V1 + 1 on V2 + 1 on A1
  })

  it('skips duplicate identical inclusion intervals with an explicit warning', () => {
    const project = makeTestProject({
      primaryVideo: videoAsset,
      secondaryVideo: secondaryVideoAsset,
      audioAsset
    })
    const plan = makePlan({
      projectId: project.id,
      assetId: videoAsset.id,
      sourceDurationUs: videoAsset.durationUs,
      analysisFingerprint: VALID_FP,
      decisions: [
        {
          decisionId: 'd_1',
          operation: 'KEEP',
          assetId: videoAsset.id,
          startUs: 1_000_000,
          endUs: 3_000_000,
          sceneIds: [],
          priority: 'high',
          confidence: 0.9,
          explanation: 'Keep 1-3s',
          evidence: ['A'],
          optional: false
        },
        {
          decisionId: 'd_2',
          operation: 'HIGHLIGHT',
          assetId: videoAsset.id,
          startUs: 1_000_000,
          endUs: 3_000_000,
          sceneIds: [],
          priority: 'high',
          confidence: 0.95,
          explanation: 'Duplicate interval highlight',
          evidence: ['B'],
          optional: false
        }
      ]
    })
    const res = compileEditPlanToDraft({
      plan,
      project,
      assetId: videoAsset.id,
      knownSceneIds: KNOWN_SCENES,
      currentAnalysisFingerprint: VALID_FP,
      authoritativeDurationUs: videoAsset.durationUs
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.draft.proposedClips).toHaveLength(1)
    expect(res.draft.warnings.some((w) => w.includes('duplicate identical source interval'))).toBe(true)
  })

  it('rejects invalid, contradictory, stale, and out-of-range plans without silent repair', () => {
    const project = makeTestProject({
      primaryVideo: videoAsset,
      secondaryVideo: secondaryVideoAsset,
      audioAsset
    })
    const validDecision: EditPlanDecision = {
      decisionId: 'd_ok',
      operation: 'KEEP',
      assetId: videoAsset.id,
      startUs: 1_000_000,
      endUs: 3_000_000,
      sceneIds: ['sc_0001'],
      priority: 'high',
      confidence: 0.9,
      explanation: 'Valid keep.',
      evidence: ['e'],
      optional: false
    }

    // Wrong projectId
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: 'other_project',
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [validDecision]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)

    // Stale analysisFingerprint
    const staleRes = compileEditPlanToDraft({
      plan: makePlan({
        projectId: project.id,
        assetId: videoAsset.id,
        sourceDurationUs: videoAsset.durationUs,
        analysisFingerprint: 'b'.repeat(64),
        decisions: [validDecision]
      }),
      project,
      assetId: videoAsset.id,
      knownSceneIds: KNOWN_SCENES,
      currentAnalysisFingerprint: VALID_FP
    })
    expect(staleRes.ok).toBe(false)
    if (!staleRes.ok) expect(staleRes.code).toBe('STALE_PLAN')

    // Unknown sceneId
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [{ ...validDecision, sceneIds: ['sc_9999'] }]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)

    // Out-of-range endUs > sourceDurationUs
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [{ ...validDecision, endUs: videoAsset.durationUs + 500_000 }]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)

    // Contradictory heavy overlap KEEP + REMOVE
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [
            validDecision,
            { ...validDecision, decisionId: 'd_rem_conflict', operation: 'REMOVE' }
          ]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)

    // Invalid bounds startUs >= endUs
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [{ ...validDecision, startUs: 3_000_000, endUs: 2_000_000 }]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)

    // Audio track rejected as target video track
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: videoAsset.id,
          sourceDurationUs: videoAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [validDecision]
        }),
        project,
        assetId: videoAsset.id,
        knownSceneIds: KNOWN_SCENES,
        currentAnalysisFingerprint: VALID_FP,
        targetVideoTrackId: 'trk_a1'
      }).ok
    ).toBe(false)

    // Audio asset rejected
    expect(
      compileEditPlanToDraft({
        plan: makePlan({
          projectId: project.id,
          assetId: audioAsset.id,
          sourceDurationUs: audioAsset.durationUs,
          analysisFingerprint: VALID_FP,
          decisions: [{ ...validDecision, assetId: audioAsset.id, sceneIds: [] }]
        }),
        project,
        assetId: audioAsset.id,
        knownSceneIds: new Set(),
        currentAnalysisFingerprint: VALID_FP
      }).ok
    ).toBe(false)
  })

  it('validates via TimelineDraftService, rejects stale revisions & tampered payloads, applies atomically with undo/redo, rolls back on failure, and persists cleanly across save/reopen', async () => {
    const planStore = new AiEditPlanStore(planStorePath)
    const jobQueue = makeMockJobQueue(videoAsset.durationUs)
    const draftService = new TimelineDraftService({
      editPlanStore: planStore,
      analysisJobQueue: jobQueue
    })

    const recentStore = new RecentProjectsStore(recentStorePath)
    const projectService = new ProjectService(recentStore)
    const created = await projectService.createProject({
      name: 'M16 Roundtrip',
      directory: projectDir,
      settings: {
        ...DEFAULT_PROJECT_SETTINGS,
        width: 320,
        height: 180,
        fpsNumerator: 30,
        fpsDenominator: 1
      }
    })

    const initialProject: Project = {
      ...created.project,
      assets: [videoAsset, secondaryVideoAsset, audioAsset],
      tracks: makeTestProject({
        projectId: created.project.id,
        primaryVideo: videoAsset,
        secondaryVideo: secondaryVideoAsset,
        audioAsset,
        withExistingClips: true
      }).tracks
    }

    const savedBefore = await projectService.saveProject({
      filePath: created.filePath,
      project: initialProject
    })

    // Build authoritative live analysis fingerprint
    const ctx = await buildEditPlanContext({
      analysisJobQueue: jobQueue,
      projectId: savedBefore.project.id,
      assetId: videoAsset.id,
      filePath: videoPath,
      assetMeta: videoAsset
    })

    const plan = makePlan({
      planId: 'plan_m16_service_01',
      projectId: savedBefore.project.id,
      assetId: videoAsset.id,
      sourceDurationUs: videoAsset.durationUs,
      analysisFingerprint: ctx.readiness.analysisFingerprint,
      decisions: [
        {
          decisionId: 'd_s1',
          operation: 'KEEP',
          assetId: videoAsset.id,
          startUs: 0,
          endUs: 2_500_000,
          sceneIds: ['sc_0001'],
          priority: 'high',
          confidence: 0.91,
          explanation: 'Keep opening scene.',
          evidence: ['Visual hook'],
          optional: false
        },
        {
          decisionId: 'd_s2',
          operation: 'HIGHLIGHT',
          assetId: videoAsset.id,
          startUs: 5_000_000,
          endUs: 7_500_000,
          sceneIds: ['sc_0003'],
          priority: 'high',
          confidence: 0.94,
          explanation: 'Highlight mid action.',
          evidence: ['Peak motion'],
          optional: false
        }
      ]
    })
    await planStore.add(plan)
    const plansSnapshotBefore = JSON.stringify(await planStore.list({ projectId: savedBefore.project.id }))

    // Compile through authoritative main-process service
    const draft = await draftService.compileDraft({
      planId: plan.planId,
      project: savedBefore.project,
      assetId: videoAsset.id,
      filePath: videoPath,
      targetVideoTrackId: 'trk_v1',
      placementMode: 'replace_asset_clips'
    })
    expect(draft.proposedClips).toHaveLength(2)

    // Pre-apply validation passes for matching state
    const validCheck = await draftService.validateForApply({
      draft,
      project: savedBefore.project,
      filePath: videoPath
    })
    expect(validCheck.valid).toBe(true)

    // Tampered proposedNextTracks MUST fail integrity check
    const tamperedDraft = structuredClone(draft)
    tamperedDraft.proposedNextTracks[0]!.clips[0]!.sourceEndUs += 1000
    const tamperedCheck = await draftService.validateForApply({
      draft: tamperedDraft,
      project: savedBefore.project,
      filePath: videoPath
    })
    expect(tamperedCheck.valid).toBe(false)
    expect(tamperedCheck.errors.some((e) => e.includes('integrity verification'))).toBe(true)

    // Load project into Zustand store & select an old clip that will be replaced
    useProjectStore.getState().setLoadedProject(savedBefore.project, savedBefore.filePath)
    useTimelineStore.getState().selectClip('clip_existing_primary')

    // Simulated mid-apply failure in afterCommitHook triggers full atomic rollback!
    const failApply = await applyTimelineDraft(draft, videoPath, {
      validateFn: async (req) => ({
        ok: true,
        data: await draftService.validateForApply(req)
      }),
      afterCommitHook: () => {
        throw new Error('Injected post-commit failure')
      }
    })
    expect(failApply.ok).toBe(false)
    expect(hasDraftBeenApplied(savedBefore.project.id, draft.draftId)).toBe(false)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(computeProjectRevision(useProjectStore.getState().activeProject!)).toBe(
      draft.projectRevision
    )

    // Real atomic apply succeeds as single undo step
    const applyRes = await applyTimelineDraft(draft, videoPath, {
      validateFn: async (req) => ({
        ok: true,
        data: await draftService.validateForApply(req)
      })
    })
    expect(applyRes.ok).toBe(true)
    expect(useProjectStore.getState().isDirty).toBe(true)
    expect(useProjectStore.getState().undoStack).toHaveLength(1)
    expect(hasDraftBeenApplied(savedBefore.project.id, draft.draftId)).toBe(true)
    // Old deleted selection pruned cleanly
    expect(useTimelineStore.getState().selectedClipIds).toEqual([])

    // Duplicate apply strictly rejected
    const dupRes = await applyTimelineDraft(draft, videoPath, {
      validateFn: async (req) => ({
        ok: true,
        data: await draftService.validateForApply(req)
      })
    })
    expect(dupRes.ok).toBe(false)
    if (!dupRes.ok) expect(dupRes.code).toBe('ALREADY_APPLIED')

    // Single Undo restores original timeline cleanly; Redo reapplies it
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(computeProjectRevision(useProjectStore.getState().activeProject!)).toBe(
      draft.projectRevision
    )
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().isDirty).toBe(true)

    // Save & reopen round-trip through real ProjectService (.reelx.json schemaVersion: 1 intact!)
    const updatedProject = useProjectStore.getState().activeProject!
    const savedAfter = await projectService.saveProject({
      filePath: created.filePath,
      project: updatedProject
    })
    const reopened = await projectService.openProject(savedAfter.filePath)
    expect(reopened.project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    const reopenedV1 = reopened.project.tracks.find((t) => t.id === 'trk_v1')!
    expect(reopenedV1.clips).toHaveLength(3) // 1 preserved other asset + 2 AI draft clips
    expect(reopenedV1.clips.some((c) => c.id === 'clip_existing_other')).toBe(true)
    expect(reopened.project.tracks.find((t) => t.id === 'trk_a1')?.clips).toHaveLength(1)

    // M15 saved edit-plan history and source media bytes remain completely untouched
    const plansSnapshotAfter = JSON.stringify(await planStore.list({ projectId: savedBefore.project.id }))
    expect(plansSnapshotAfter).toBe(plansSnapshotBefore)
    expect(await sha256File(videoPath)).toBe(videoShaBefore)
  }, 30_000)

  it('prevents duplicate canonical clip ID collisions when re-compiling in append mode or across tracks, and preserves strict integrity checks', () => {
    // Mirrors exact real GTA 6 project structure & 6-decision plan timestamps
    const gtaAsset: MediaAsset = {
      id: 'seXx-SsEj5VzMsGo',
      path: 'C:\\videos\\GTA6.mp4',
      mediaType: 'video',
      durationUs: 923_254_000,
      width: 3840,
      height: 2160,
      fpsNumerator: 60000,
      fpsDenominator: 1001,
      videoCodec: 'av1',
      audioCodec: 'opus',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      audioChannels: 2,
      audioSampleRate: 48000,
      fileSizeBytes: 1_430_461_880
    }
    const baseProject: Project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: 'x9T2qF4gsh-UneZL',
      name: 'Gta',
      createdAt: '2026-12-28T06:24:51.220Z',
      updatedAt: '2026-12-28T10:00:43.208Z',
      settings: {
        ...DEFAULT_PROJECT_SETTINGS,
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      },
      assets: [gtaAsset],
      tracks: [
        {
          id: 'GGdS_geMxFfYJY3D',
          type: 'video',
          name: 'Video 1',
          order: 0,
          muted: false,
          hidden: false,
          clips: [
            {
              id: '46f40f74d2234438',
              assetId: gtaAsset.id,
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 923_254_000,
              playbackRate: 1
            }
          ]
        },
        {
          id: 'qqnOtzhvQw0GKzOV',
          type: 'audio',
          name: 'Audio 1',
          order: 1,
          muted: false,
          hidden: false,
          clips: []
        }
      ]
    }
    const fp = '9e545773fa3f573236b52a9a751d0a69546fa2fff92d862d606669330079c761'
    const plan = makePlan({
      planId: 'plan_WGn4j7o55wlH',
      projectId: baseProject.id,
      assetId: gtaAsset.id,
      sourceDurationUs: gtaAsset.durationUs,
      analysisFingerprint: fp,
      decisions: [
        [15_500_000, 17_800_000],
        [237_870_000, 239_870_000],
        [629_740_000, 631_740_000],
        [755_440_000, 757_440_000],
        [773_440_000, 775_440_000],
        [848_660_000, 850_660_000]
      ].map(([s, e], i) => ({
        decisionId: `d_0${i + 1}`,
        operation: 'KEEP' as const,
        assetId: gtaAsset.id,
        startUs: s!,
        endUs: e!,
        sceneIds: [],
        priority: 'high' as const,
        confidence: 0.9,
        explanation: `Beat ${i + 1}`,
        evidence: [`transcript:${s}-${e}`],
        optional: false
      }))
    })

    // First compile in append mode succeeds
    const first = compileEditPlanToDraft({
      plan,
      project: baseProject,
      assetId: gtaAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: gtaAsset.durationUs,
      targetVideoTrackId: 'GGdS_geMxFfYJY3D',
      placementMode: 'append'
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.draft.proposedClips).toHaveLength(6)
    expect(areTracksReferentiallyValid(first.draft.proposedNextTracks, baseProject.assets)).toBe(true)

    // Re-compile SAME plan in append mode AFTER first draft was applied (previously failed!)
    const projectAfterFirst: Project = {
      ...baseProject,
      tracks: first.draft.proposedNextTracks
    }
    const secondA = compileEditPlanToDraft({
      plan,
      project: projectAfterFirst,
      assetId: gtaAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: gtaAsset.durationUs,
      targetVideoTrackId: 'GGdS_geMxFfYJY3D',
      placementMode: 'append'
    })
    const secondB = compileEditPlanToDraft({
      plan,
      project: projectAfterFirst,
      assetId: gtaAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: gtaAsset.durationUs,
      targetVideoTrackId: 'GGdS_geMxFfYJY3D',
      placementMode: 'append'
    })
    expect(secondA.ok).toBe(true)
    expect(secondB.ok).toBe(true)
    if (!secondA.ok || !secondB.ok) return

    // Deterministic unique _2 clip IDs, zero collisions, original clips preserved!
    expect(secondA.draft).toEqual(secondB.draft)
    expect(secondA.draft.proposedClips.every((c) => c.clipId.endsWith('_2'))).toBe(true)
    expect(secondA.draft.warnings.some((w) => w.includes('already existed'))).toBe(true)
    expect(findTrackReferentialIntegrityError(secondA.draft.proposedNextTracks, baseProject.assets)).toBeNull()
    expect(secondA.draft.proposedNextTracks[0]!.clips).toHaveLength(13) // 1 original + 6 first + 6 second
    expect(secondA.draft.proposedNextTracks[0]!.clips[0]!.id).toBe('46f40f74d2234438')
    expect(ProjectSchema.safeParse({ ...baseProject, tracks: secondA.draft.proposedNextTracks }).success).toBe(true)

    // Cross-track replace_asset_clips mode also avoids duplicate clip IDs
    const projectWithV2: Project = {
      ...projectAfterFirst,
      tracks: [
        ...projectAfterFirst.tracks,
        { id: 'trk_v2_overlay', type: 'video', name: 'Video 2', order: 2, muted: false, hidden: false, clips: [] }
      ]
    }
    const crossTrack = compileEditPlanToDraft({
      plan,
      project: projectWithV2,
      assetId: gtaAsset.id,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: fp,
      authoritativeDurationUs: gtaAsset.durationUs,
      targetVideoTrackId: 'trk_v2_overlay',
      placementMode: 'replace_asset_clips'
    })
    expect(crossTrack.ok).toBe(true)
    if (!crossTrack.ok) return
    expect(findTrackReferentialIntegrityError(crossTrack.draft.proposedNextTracks, baseProject.assets)).toBeNull()
    expect(crossTrack.draft.proposedClips.every((c) => c.clipId.endsWith('_2'))).toBe(true)

    // Strict canonical referential integrity checks remain intact with actionable messages
    expect(
      findTrackReferentialIntegrityError(
        [{ ...baseProject.tracks[0]!, clips: [{ ...baseProject.tracks[0]!.clips[0]!, assetId: 'missing_asset' }] }],
        baseProject.assets
      )
    ).toContain('missing asset "missing_asset"')
    expect(
      findTrackReferentialIntegrityError(
        [
          {
            ...baseProject.tracks[0]!,
            clips: [
              baseProject.tracks[0]!.clips[0]!,
              { ...baseProject.tracks[0]!.clips[0]!, timelineStartUs: 100 }
            ]
          }
        ],
        baseProject.assets
      )
    ).toContain('Duplicate clip id')
    expect(
      findTrackReferentialIntegrityError([baseProject.tracks[0]!, baseProject.tracks[0]!], baseProject.assets)
    ).toContain('Duplicate track id')
    expect(
      findTrackReferentialIntegrityError(
        [{ ...baseProject.tracks[0]!, clips: [{ ...baseProject.tracks[0]!.clips[0]!, sourceEndUs: 0 }] }],
        baseProject.assets
      )
    ).toContain('invalid timing bounds')
    expect(
      findTrackReferentialIntegrityError(
        [{ ...baseProject.tracks[0]!, clips: [{ ...baseProject.tracks[0]!.clips[0]!, playbackRate: 0 }] }],
        baseProject.assets
      )
    ).toContain('invalid playbackRate')
  })

  it('compiles the actual local GTA 6 project and saved M15 edit plan (read-only) when present on disk', async () => {
    const gtaProjectPath = 'E:\\Reelx\\Gta ^.reelx.json'
    const plansPath = path.join(
      process.env['APPDATA'] ?? '',
      'reelx',
      'ai-edit-plans.json'
    )
    if (!existsSync(gtaProjectPath) || !existsSync(plansPath)) return

    const rawProject = JSON.parse(await fs.readFile(gtaProjectPath, 'utf8')) as Project
    const planFile = JSON.parse(await fs.readFile(plansPath, 'utf8')) as { plans: AiEditPlan[] }
    const matchingPlan = planFile.plans.find((p) => p.projectId === rawProject.id)
    if (!matchingPlan) return

    const appendRes = compileEditPlanToDraft({
      plan: matchingPlan,
      project: rawProject,
      assetId: matchingPlan.assetId,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: matchingPlan.analysisFingerprint,
      authoritativeDurationUs: matchingPlan.sourceDurationUs,
      targetVideoTrackId: rawProject.tracks.find((t) => t.type === 'video')?.id,
      placementMode: 'append'
    })
    const replaceRes = compileEditPlanToDraft({
      plan: matchingPlan,
      project: rawProject,
      assetId: matchingPlan.assetId,
      knownSceneIds: new Set(),
      currentAnalysisFingerprint: matchingPlan.analysisFingerprint,
      authoritativeDurationUs: matchingPlan.sourceDurationUs,
      targetVideoTrackId: rawProject.tracks.find((t) => t.type === 'video')?.id,
      placementMode: 'replace_asset_clips'
    })

    expect(appendRes.ok).toBe(true)
    expect(replaceRes.ok).toBe(true)
    if (appendRes.ok) {
      expect(findTrackReferentialIntegrityError(appendRes.draft.proposedNextTracks, rawProject.assets)).toBeNull()
    }
    if (replaceRes.ok) {
      expect(findTrackReferentialIntegrityError(replaceRes.draft.proposedNextTracks, rawProject.assets)).toBeNull()
    }
  })
})
