import { chooseInstalledWhisperModel, type AnalysisJob, type AnalysisType } from '@shared/analysis'
import { getAdaptiveVisionSampling, RunSceneUnderstandingRequestSchema } from '@shared/sceneUnderstanding'
import type { ModelStatus, WhisperModelSize } from "@shared/analysis"
import type { ClipEffectsMap } from '@shared/editingTools'
import type {
  CreativeDirectionProposal,
  CreativeEditPlan
} from '@shared/creativeEditPlan'
import type {
  CreativeDraftPlacementMode,
  CreativeFinishingOptions,
  CreativeTimelineDraft
} from '@shared/creativeTimelineDraft'
import type { ProjectFootageUnderstanding } from '@shared/footageUnderstanding'
import type { Project } from '@shared/project'
import { getMediaFileName, hasAudioStream } from '@shared/media'
import { bridge } from './bridge'

/**
 * M19.6 — Strictly Sequential Auto Edit & Creative Edit Workflow Orchestrator.
 *
 * Hardware safety invariants (RTX 3050 4 GB VRAM / 16 GB RAM):
 * - Every heavy stage executes strictly sequentially (max concurrency === 1).
 * - NEVER overlaps Python scene/audio analysis, Whisper transcription, VLM scene understanding,
 *   and LLM creative planning.
 * - Real cancellation propagates immediately to the active IPC operation (`cancelJob`,
 *   `cancelSceneUnderstanding`, `cancelCreativePlan`).
 * - NEVER automatically renders/exports; rendering requires a separate explicit user confirmation.
 * - Zero fake progress, zero mock plans, zero simulated stages.
 */

export type CreativeWorkflowStage =
  | 'idle'
  | 'scene_detection'
  | 'audio_analysis'
  | 'visual_analysis'
  | 'transcription'
  | 'scene_understanding'
  | 'footage_understanding'
  | 'generating_plan'
  | 'proposing_directions'
  | 'generating_direction_plan'
  | 'compiling_draft'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface CreativeWorkflowProgress {
  stage: CreativeWorkflowStage
  stageIndex: number
  totalStages: number
  assetId: string | null
  assetFileName: string | null
  message: string
  elapsedMs: number
  warnings: string[]
  /** Actual analyzer progress within the current workflow stage, when available. */
  stagePercent?: number
}

export interface CreativeWorkflowOptions {
  project: Project
  assetIds: string[]
  customInstructions?: string
  targetDurationUs?: number | null
  existingClipEffects?: ClipEffectsMap
  targetVideoTrackId?: string
  placementMode?: CreativeDraftPlacementMode
  finishingOptions?: CreativeFinishingOptions
  runTranscription?: boolean
  runSceneUnderstanding?: boolean
  /** Studio must not silently deliver an edit when requested analysis fails. */
  requireRequestedAnalysis?: boolean
  onProgress?: (progress: CreativeWorkflowProgress) => void
  signal?: AbortSignal
}

export interface CreativeWorkflowRunResult {
  ok: true
  plan: CreativeEditPlan
  draft: CreativeTimelineDraft
  understanding: ProjectFootageUnderstanding
  warnings: string[]
}

export interface CreativeDirectionsRunResult {
  ok: true
  directions: CreativeDirectionProposal[]
  understanding: ProjectFootageUnderstanding
  provider: 'groq' | 'ollama'
  model: string
  fallbackUsed: boolean
  projectFingerprint: string
  warnings: string[]
}

export interface CreativeWorkflowFailure {
  ok: false
  cancelled: boolean
  failedStage: CreativeWorkflowStage
  message: string
  warnings: string[]
}

export interface CreativeWorkflowDeps {
  runAnalysisJob: (params: {
    projectId: string
    assetId: string
    filePath: string
    analysisType: AnalysisType
    settings?: Record<string, unknown>
    signal?: AbortSignal
    onJobProgress?: (job: AnalysisJob) => void
  }) => Promise<{ ok: true; fromCache: boolean } | { ok: false; cancelled?: boolean; error: string }>
  listVisionModels: () => Promise<{ ok: true; count: number } | { ok: false; error: string }>
  runSceneUnderstanding: (params: {
    requestId: string
    projectId: string
    assetId: string
    filePath: string
    durationUs?: number
  }) => Promise<{ ok: true } | { ok: false; error: string }>
  cancelSceneUnderstanding: (requestId: string) => Promise<void>
  buildFootageUnderstanding: (params: {
    project: Project
    assetIds: string[]
  }) => Promise<
    { ok: true; data: ProjectFootageUnderstanding } | { ok: false; error: string }
  >
  generateAutoPlan: (params: {
    requestId: string
    project: Project
    assetIds?: string[]
    customInstructions?: string
    targetDurationUs?: number | null
  }) => Promise<{ ok: true; data: CreativeEditPlan } | { ok: false; error: string }>
  proposeDirections: (params: {
    requestId: string
    project: Project
    assetIds?: string[]
    customInstructions?: string
  }) => Promise<
    | {
        ok: true
        data: {
          directions: CreativeDirectionProposal[]
          warnings: string[]
          provider: 'groq' | 'ollama'
          model: string
          fallbackUsed: boolean
          projectFingerprint: string
        }
      }
    | { ok: false; error: string }
  >
  generateExecutionPlan: (params: {
    requestId: string
    project: Project
    assetIds?: string[]
    selectedDirection: CreativeDirectionProposal
    customInstructions?: string
    targetDurationUs?: number | null
  }) => Promise<{ ok: true; data: CreativeEditPlan } | { ok: false; error: string }>
  cancelCreativePlan: (requestId: string) => Promise<void>
  compileDraft: (params: {
    planId: string
    project: Project
    existingClipEffects?: ClipEffectsMap
    targetVideoTrackId?: string
    placementMode?: CreativeDraftPlacementMode
    finishingOptions?: CreativeFinishingOptions
  }) => Promise<{ ok: true; data: CreativeTimelineDraft } | { ok: false; error: string }>
}

function waitForAnalysisJobCompletion(
  jobId: string,
  projectId: string,
  signal?: AbortSignal,
  onJobProgress?: (job: AnalysisJob) => void
): Promise<{ ok: true; job: AnalysisJob } | { ok: false; cancelled?: boolean; error: string }> {
  return new Promise((resolve) => {
    let settled = false
    let unsub: (() => void) | null = null
    let timer: ReturnType<typeof setInterval> | null = null
    let checking = false

    const finish = (
      result: { ok: true; job: AnalysisJob } | { ok: false; cancelled?: boolean; error: string }
    ): void => {
      if (settled) return
      settled = true
      if (unsub) unsub()
      if (timer) clearInterval(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const onAbort = (): void => {
      void bridge.analysis.cancelJob({ jobId }).catch(() => undefined)
      finish({ ok: false, cancelled: true, error: 'Cancelled by user.' })
    }

    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const acceptJob = (job: AnalysisJob): void => {
      if (settled || job.jobId !== jobId) return
      if (job.status === "processing" || job.status === "queued") onJobProgress?.(job)
      if (job.status === 'completed') {
        finish({ ok: true, job })
      } else if (job.status === 'cancelled') {
        finish({ ok: false, cancelled: true, error: 'Analysis job cancelled.' })
      } else if (job.status === 'failed') {
        finish({
          ok: false,
          error: job.error?.message ?? `Analysis job failed (${job.analysisType}).`
        })
      }
    }
    unsub = bridge.analysis.onJobUpdated(acceptJob)
    if (settled) { unsub(); return }
    // The worker can finish between submitJob's response and event subscription.
    // Reconcile immediately, then periodically if an event was lost.
    const reconcile = async (): Promise<void> => {
      if (settled || checking) return
      checking = true
      try {
        const res = await bridge.analysis.getStatus({ projectId })
        if (res.ok) {
          const job = res.data.jobs.find((entry) => entry.jobId === jobId)
          if (job) acceptJob(job)
        }
      } catch {
        // Keep the event subscription alive during transient IPC errors.
      } finally {
        checking = false
      }
    }
    timer = setInterval(() => void reconcile(), 5000)
    void reconcile()
  })
}

/** Prefer a capable installed model without making users download a second one. */
export function selectInstalledWhisperModel(models: readonly Pick<ModelStatus, 'modelSize' | 'valid'>[]): WhisperModelSize | undefined {
  return (['small', 'base', 'medium', 'tiny'] as const).find(size => models.some(m => m.modelSize === size && m.valid))
}

export function createDefaultCreativeWorkflowDeps(): CreativeWorkflowDeps {
  return {
    async runAnalysisJob({ projectId, assetId, filePath, analysisType, settings, signal, onJobProgress }) {
      let jobSettings = settings
      if (signal?.aborted) return { ok: false, cancelled: true, error: 'Analysis cancelled.' }
      if (analysisType === 'transcription' && !settings?.modelSize) {
        const models = await bridge.analysis.listModels()
        if (!models.ok) return { ok: false, error: models.error.message }
        const modelSize = chooseInstalledWhisperModel(models.data.models)
        if (!modelSize) return { ok: false, error: 'No valid local Whisper model is installed. Download a multilingual model in Analysis → Transcript, or turn off speech captions for this edit.' }
        jobSettings = { ...settings, modelSize, language: 'auto', device: 'auto', computeType: 'auto' }
      }
      if (signal?.aborted) return { ok: false, cancelled: true, error: 'Analysis cancelled.' }
      const submitRes = await bridge.analysis.submitJob({
        projectId,
        assetId,
        filePath,
        analysisType,
        ...(jobSettings ? { settings: jobSettings } : {})
      })
      if (!submitRes.ok) {
        return { ok: false, error: submitRes.error.message }
      }
      const { job } = submitRes.data
      if (job.status === 'completed') {
        return { ok: true, fromCache: job.fromCache }
      }
      if (job.status === 'cancelled') {
        return { ok: false, cancelled: true, error: 'Analysis job cancelled.' }
      }
      if (job.status === 'failed') {
        return { ok: false, error: job.error?.message ?? 'Analysis job failed.' }
      }
      const waitRes = await waitForAnalysisJobCompletion(job.jobId, projectId, signal, onJobProgress)
      if (!waitRes.ok) {
        return waitRes
      }
      return { ok: true, fromCache: waitRes.job.fromCache }
    },
    async listVisionModels() {
      const res = await bridge.ai.listVisionModels({ provider: 'ollama' })
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, count: res.data.models.filter((model) => model.supportsVision).length }
    },
    async runSceneUnderstanding(params) {
      const sampling = getAdaptiveVisionSampling(params.durationUs)
      // durationUs and maxFrames are renderer-only scheduling values, NOT IPC fields.
      const request = RunSceneUnderstandingRequestSchema.parse({
        requestId: params.requestId,
        projectId: params.projectId,
        assetId: params.assetId,
        filePath: params.filePath,
        maxWindows: sampling.maxWindows,
        framesPerWindow: sampling.framesPerWindow
      })
      const res = await bridge.ai.runSceneUnderstanding(request)
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true }
    },
    async cancelSceneUnderstanding(requestId) {
      await bridge.ai.cancelSceneUnderstanding({ requestId }).catch(() => undefined)
    },
    async buildFootageUnderstanding(params) {
      const res = await bridge.analysis.buildFootageUnderstanding(params)
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, data: res.data }
    },
    async generateAutoPlan(params) {
      const res = await bridge.ai.generateAutoCreativePlan(params)
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, data: res.data }
    },
    async proposeDirections(params) {
      const res = await bridge.ai.proposeCreativeDirections(params)
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, data: res.data }
    },
    async generateExecutionPlan(params) {
      const res = await bridge.ai.generateCreativeExecutionPlan(params)
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, data: res.data }
    },
    async cancelCreativePlan(requestId) {
      await bridge.ai.cancelCreativePlan({ requestId }).catch(() => undefined)
    },
    async compileDraft(params) {
      const res = await bridge.ai.compileCreativeTimelineDraft({
        ...params,
        placementMode: params.placementMode ?? 'append'
      })
      if (!res.ok) return { ok: false, error: res.error.message }
      return { ok: true, data: res.data }
    }
  }
}

async function runSequentialFootagePreparation(
  options: CreativeWorkflowOptions,
  deps: CreativeWorkflowDeps,
  startMs: number,
  extraFinalStages: number,
  warnings: string[]
): Promise<
  | { ok: true; understanding: ProjectFootageUnderstanding; nextStageIndex: number; totalStages: number }
  | CreativeWorkflowFailure
> {
  const { project, signal } = options
  const selectedAssets = project.assets.filter(
    (a) => a.mediaType === 'video' && options.assetIds.includes(a.id)
  )
  if (selectedAssets.length === 0) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'scene_detection',
      message: 'Select at least one imported video clip to run the AI workflow.',
      warnings
    }
  }

  const doTranscription = options.runTranscription ?? false
  const doSceneUnderstanding = options.runSceneUnderstanding ?? true

  const perAssetSteps = 3 + (doTranscription ? 1 : 0) + (doSceneUnderstanding ? 1 : 0)
  const musicForBeats = options.finishingOptions?.syncMusicBeats
    ? project.assets.find(a => a.mediaType === 'audio' && a.id === options.finishingOptions?.musicAssetId)
    : undefined
  const totalStages = selectedAssets.length * perAssetSteps + 1 + extraFinalStages + (musicForBeats ? 1 : 0)
  let stageIndex = 0

  const emit = (
    stage: CreativeWorkflowStage,
    message: string,
    assetId: string | null = null,
    assetFileName: string | null = null,
    stagePercent?: number
  ): void => {
    options.onProgress?.({
      stage,
      stageIndex,
      totalStages,
      assetId,
      assetFileName,
      message,
      elapsedMs: Date.now() - startMs,
      warnings: [...warnings],
      stagePercent
    })
  }

  const checkCancelled = (stage: CreativeWorkflowStage): CreativeWorkflowFailure | null => {
    if (!signal?.aborted) return null
    return {
      ok: false,
      cancelled: true,
      failedStage: stage,
      message: 'Workflow cancelled by user.',
      warnings
    }
  }

  // Strictly sequential per-asset intelligence pipeline (zero concurrent GPU stages!)
  for (const asset of selectedAssets) {
    const fileName = getMediaFileName(asset.path)
    const reportJob = (stage: CreativeWorkflowStage) => (job: AnalysisJob): void => {
      if (!signal?.aborted) emit(stage, job.message ?? `Analyzing ${fileName}…`, asset.id, fileName, job.progress)
    }

    // 1. Scene detection
    stageIndex += 1
    emit('scene_detection', `Detecting scenes in ${fileName}…`, asset.id, fileName)
    const cancel1 = checkCancelled('scene_detection')
    if (cancel1) return cancel1
    const sceneRes = await deps.runAnalysisJob({
      projectId: project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'scene_detection',
      onJobProgress: reportJob('scene_detection'),
      signal
    })
    if (!sceneRes.ok) {
      return {
        ok: false,
        cancelled: Boolean(sceneRes.cancelled),
        failedStage: 'scene_detection',
        message: sceneRes.error,
        warnings
      }
    }

    // 2. Audio rhythm/energy analysis
    stageIndex += 1
    emit('audio_analysis', `Analyzing audio & rhythm for ${fileName}…`, asset.id, fileName)
    const cancel2 = checkCancelled('audio_analysis')
    if (cancel2) return cancel2
    const audioRes = await deps.runAnalysisJob({
      projectId: project.id,
      assetId: asset.id,
      filePath: asset.path,
      analysisType: 'audio_analysis',
      onJobProgress: reportJob('audio_analysis'),
      signal
    })
    if (!audioRes.ok) {
      if (audioRes.cancelled) {
        return {
          ok: false,
          cancelled: true,
          failedStage: 'audio_analysis',
          message: audioRes.error,
          warnings
        }
      }
      // Silent B-roll is valid; an actual analysis failure on audio-bearing media is not.
      if (options.requireRequestedAnalysis && hasAudioStream(asset)) {
        return { ok: false, cancelled: false, failedStage: 'audio_analysis', message: `Audio analysis failed for ${fileName}: ${audioRes.error}`, warnings }
      }
      warnings.push(`Audio analysis skipped for ${fileName}: ${audioRes.error}`)
    }

    // 3. Optional speech transcription (Whisper). Silent sources do not require a model.
    if (doTranscription) {
      stageIndex += 1
      emit('transcription', `Transcribing speech in ${fileName}…`, asset.id, fileName)
      const cancel3 = checkCancelled('transcription')
      if (cancel3) return cancel3
      const txRes = hasAudioStream(asset) ? await deps.runAnalysisJob({
        projectId: project.id,
        assetId: asset.id,
        filePath: asset.path,
        analysisType: 'transcription',
        ...(options.finishingOptions?.autoCaptions ? { settings: { wordTimestamps: true } } : {}),
        onJobProgress: reportJob('transcription'),
        signal
      }) : { ok: true as const, fromCache: false }
      if (!txRes.ok) {
        if (txRes.cancelled) {
          return {
            ok: false,
            cancelled: true,
            failedStage: 'transcription',
            message: txRes.error,
            warnings
          }
        }
        if (options.requireRequestedAnalysis) {
          return { ok: false, cancelled: false, failedStage: 'transcription', message: `Speech analysis failed for ${fileName}: ${txRes.error}`, warnings }
        }
        warnings.push(`Transcription skipped for ${fileName}: ${txRes.error}`)
      }
    }

    // 4. Extract actual frame samples before scene understanding (and quality scoring).
    stageIndex += 1
    emit('visual_analysis', `Preparing visual frames for ${fileName}…`, asset.id, fileName)
    const cancelFrames = checkCancelled('visual_analysis')
    if (cancelFrames) return cancelFrames
    const frames = await deps.runAnalysisJob({
      projectId: project.id, assetId: asset.id, filePath: asset.path,
      analysisType: 'visual_analysis', settings: { strategy: 'scene_aware', maxFrames: getAdaptiveVisionSampling(asset.durationUs).maxFrames, analysisMaxWidth: 512, extractFrames: true }, signal, onJobProgress: reportJob('visual_analysis')
    })
    if (!frames.ok) {
      if (frames.cancelled || options.requireRequestedAnalysis) {
        return { ok: false, cancelled: Boolean(frames.cancelled), failedStage: 'visual_analysis', message: `Frame preparation failed for ${fileName}: ${frames.error}`, warnings }
      }
      warnings.push(`Visual frame preparation failed for ${fileName}: ${frames.error}`)
    }

    // 5. Optional visual scene understanding (VLM — runs alone after worker releases GPU)
    if (doSceneUnderstanding) {
      if (!frames.ok) {
        warnings.push(`Scene understanding skipped for ${fileName}: frame preparation failed.`)
        stageIndex += 1
        continue
      }
      const visionCheck = await deps.listVisionModels()
      if (!visionCheck.ok || visionCheck.count === 0) {
        if (options.requireRequestedAnalysis) {
          return { ok: false, cancelled: false, failedStage: 'scene_understanding', message: `Visual AI unavailable for ${fileName}: ${visionCheck.ok ? 'No local Ollama vision model is installed.' : visionCheck.error}`, warnings }
        }
        warnings.push(`Scene understanding skipped for ${fileName}: no local Ollama vision model available.`)
        stageIndex += 1
      } else {
        stageIndex += 1
        emit('scene_understanding', `Understanding visual scenes in ${fileName}…`, asset.id, fileName)
        const cancelled = checkCancelled('scene_understanding')
        if (cancelled) return cancelled
        const reqId = `suwf_${Date.now().toString(36)}_${stageIndex}`
        const onAbort = (): void => { void deps.cancelSceneUnderstanding(reqId) }
        signal?.addEventListener('abort', onAbort, { once: true })
        let suRes: Awaited<ReturnType<CreativeWorkflowDeps['runSceneUnderstanding']>>
        try {
          suRes = await deps.runSceneUnderstanding({
            requestId: reqId, projectId: project.id, assetId: asset.id,
            filePath: asset.path, durationUs: asset.durationUs
          })
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
        if (signal?.aborted) {
          return { ok: false, cancelled: true, failedStage: 'scene_understanding',
            message: 'Scene understanding cancelled by user.', warnings }
        }
        if (!suRes.ok) {
          return { ok: false, cancelled: false, failedStage: 'scene_understanding',
            message: `Visual understanding failed for ${fileName}: ${suRes.error}`, warnings }
        }
      }
    }
  }

  // Music is a separate authorized project asset, not source video evidence.
  // Analyze it sequentially so GPU/worker stages never overlap.
  if (musicForBeats) {
    stageIndex += 1
    const fileName = getMediaFileName(musicForBeats.path)
    emit('audio_analysis', `Analyzing soundtrack beats in ${fileName}…`, musicForBeats.id, fileName)
    const cancelled = checkCancelled('audio_analysis')
    if (cancelled) return cancelled
    const result = await deps.runAnalysisJob({
      projectId: project.id, assetId: musicForBeats.id, filePath: musicForBeats.path,
      analysisType: 'audio_analysis', signal, onJobProgress: job => {
        if (!signal?.aborted) emit('audio_analysis', job.message ?? `Analyzing soundtrack beats in ${fileName}…`, musicForBeats.id, fileName, job.progress)
      }
    })
    if (!result.ok) {
      if (result.cancelled || signal?.aborted) return { ok: false, cancelled: true, failedStage: 'audio_analysis', message: result.error, warnings }
      warnings.push(`Soundtrack beat analysis failed for ${fileName}: ${result.error}. Music will be added without beat alignment.`)
    }
  }

  // 5. Build deterministic unified Footage Understanding across all selected assets
  stageIndex += 1
  emit('footage_understanding', 'Aggregating unified footage understanding…')
  const cancelFu = checkCancelled('footage_understanding')
  if (cancelFu) return cancelFu

  const fuRes = await deps.buildFootageUnderstanding({
    project,
    assetIds: selectedAssets.map((a) => a.id)
  })
  if (!fuRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'footage_understanding',
      message: fuRes.error,
      warnings
    }
  }

  return {
    ok: true,
    understanding: fuRes.data,
    nextStageIndex: stageIndex,
    totalStages
  }
}

/**
 * Auto Edit end-to-end sequential orchestration:
 * Footage prep -> Auto Creative Plan (LLM) -> Multi-Asset Timeline Draft compilation.
 * Stops before applying and NEVER starts rendering automatically.
 */
export async function runAutoEditWorkflow(
  options: CreativeWorkflowOptions,
  deps: CreativeWorkflowDeps = createDefaultCreativeWorkflowDeps()
): Promise<CreativeWorkflowRunResult | CreativeWorkflowFailure> {
  const startMs = Date.now()
  const warnings: string[] = []

  const prep = await runSequentialFootagePreparation(options, deps, startMs, 2, warnings)
  if (!prep.ok) return prep

  let stageIndex = prep.nextStageIndex
  const totalStages = prep.totalStages

  const emit = (stage: CreativeWorkflowStage, message: string): void => {
    options.onProgress?.({
      stage,
      stageIndex,
      totalStages,
      assetId: null,
      assetFileName: null,
      message,
      elapsedMs: Date.now() - startMs,
      warnings: [...warnings]
    })
  }

  // Generate Auto Edit Creative Plan (runs alone on GPU/LLM)
  stageIndex += 1
  emit('generating_plan', 'Generating AI Auto Edit creative plan…')
  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'generating_plan',
      message: 'Cancelled by user.',
      warnings
    }
  }

  const planReqId = `auto_${Date.now().toString(36)}`
  const onAbortPlan = (): void => {
    void deps.cancelCreativePlan(planReqId)
  }
  options.signal?.addEventListener('abort', onAbortPlan, { once: true })
  const planRes = await deps.generateAutoPlan({
    requestId: planReqId,
    project: options.project,
    assetIds: options.assetIds,
    customInstructions: options.customInstructions,
    targetDurationUs: options.targetDurationUs
  })
  options.signal?.removeEventListener('abort', onAbortPlan)

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'generating_plan',
      message: 'Cancelled by user.',
      warnings
    }
  }
  if (!planRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'generating_plan',
      message: planRes.error,
      warnings
    }
  }

  // Compile & validate deterministic M19.5 multi-asset timeline draft
  stageIndex += 1
  emit('compiling_draft', 'Compiling and validating multi-asset timeline draft…')
  const draftRes = await deps.compileDraft({
    planId: planRes.data.planId,
    project: options.project,
    existingClipEffects: options.existingClipEffects,
    targetVideoTrackId: options.targetVideoTrackId,
    placementMode: options.placementMode ?? 'append',
    ...(options.finishingOptions ? { finishingOptions: options.finishingOptions } : {})
  })
  if (!draftRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'compiling_draft',
      message: draftRes.error,
      warnings
    }
  }

  if (options.signal?.aborted) return { ok: false, cancelled: true, failedStage: 'compiling_draft', message: 'Workflow cancelled.', warnings }
  emit('completed', 'AI edit compiled and validated.')
  return {
    ok: true,
    plan: planRes.data,
    draft: draftRes.data,
    understanding: prep.understanding,
    warnings: [
      ...warnings,
      ...planRes.data.unsupportedCapabilityWarnings,
      ...draftRes.data.executionReport.unsupportedCapabilityWarnings,
      ...draftRes.data.executionReport.warnings
    ]
  }
}

/**
 * Creative Edit Stage 1:
 * Sequential footage prep -> propose 2–3 genuinely different creative directions.
 */
export async function runCreativeDirectionsWorkflow(
  options: CreativeWorkflowOptions,
  deps: CreativeWorkflowDeps = createDefaultCreativeWorkflowDeps()
): Promise<CreativeDirectionsRunResult | CreativeWorkflowFailure> {
  const startMs = Date.now()
  const warnings: string[] = []

  const prep = await runSequentialFootagePreparation(options, deps, startMs, 1, warnings)
  if (!prep.ok) return prep

  const stageIndex = prep.nextStageIndex + 1
  options.onProgress?.({
    stage: 'proposing_directions',
    stageIndex,
    totalStages: prep.totalStages,
    assetId: null,
    assetFileName: null,
    message: 'Generating 2–3 distinct creative directions…',
    elapsedMs: Date.now() - startMs,
    warnings: [...warnings]
  })

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'proposing_directions',
      message: 'Cancelled by user.',
      warnings
    }
  }

  const reqId = `cdir_${Date.now().toString(36)}`
  const onAbort = (): void => {
    void deps.cancelCreativePlan(reqId)
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const dirRes = await deps.proposeDirections({
    requestId: reqId,
    project: options.project,
    assetIds: options.assetIds,
    customInstructions: options.customInstructions
  })
  options.signal?.removeEventListener('abort', onAbort)

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'proposing_directions',
      message: 'Cancelled by user.',
      warnings
    }
  }
  if (!dirRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'proposing_directions',
      message: dirRes.error,
      warnings
    }
  }

  options.onProgress?.({
    stage: 'completed',
    stageIndex,
    totalStages: prep.totalStages,
    assetId: null,
    assetFileName: null,
    message: `Proposed ${dirRes.data.directions.length} creative directions.`,
    elapsedMs: Date.now() - startMs,
    warnings: [...warnings, ...dirRes.data.warnings]
  })

  return {
    ok: true,
    directions: dirRes.data.directions,
    understanding: prep.understanding,
    provider: dirRes.data.provider,
    model: dirRes.data.model,
    fallbackUsed: dirRes.data.fallbackUsed,
    projectFingerprint: dirRes.data.projectFingerprint,
    warnings: [...warnings, ...dirRes.data.warnings]
  }
}

/**
 * Creative Edit Stage 2:
 * Execute user-selected creative direction + additional instructions -> compile draft.
 * Stops before applying and NEVER renders automatically.
 */
export async function runCreativeDirectionExecutionWorkflow(
  options: {
    project: Project
    selectedDirection: CreativeDirectionProposal
    customInstructions?: string
    targetDurationUs?: number | null
    existingClipEffects?: ClipEffectsMap
    targetVideoTrackId?: string
    placementMode?: CreativeDraftPlacementMode
    finishingOptions?: CreativeFinishingOptions
    understanding: ProjectFootageUnderstanding
    onProgress?: (progress: CreativeWorkflowProgress) => void
    signal?: AbortSignal
  },
  deps: CreativeWorkflowDeps = createDefaultCreativeWorkflowDeps()
): Promise<CreativeWorkflowRunResult | CreativeWorkflowFailure> {
  const startMs = Date.now()
  const warnings: string[] = []

  options.onProgress?.({
    stage: 'generating_direction_plan',
    stageIndex: 1,
    totalStages: 2,
    assetId: null,
    assetFileName: null,
    message: `Building execution plan for "${options.selectedDirection.title}"…`,
    elapsedMs: 0,
    warnings
  })

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'generating_direction_plan',
      message: 'Cancelled by user.',
      warnings
    }
  }

  const reqId = `cexec_${Date.now().toString(36)}`
  const onAbort = (): void => {
    void deps.cancelCreativePlan(reqId)
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const planRes = await deps.generateExecutionPlan({
    requestId: reqId,
    project: options.project,
    assetIds: options.understanding.assets.map((asset) => asset.assetId),
    selectedDirection: options.selectedDirection,
    customInstructions: options.customInstructions,
    targetDurationUs: options.targetDurationUs
  })
  options.signal?.removeEventListener('abort', onAbort)

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      failedStage: 'generating_direction_plan',
      message: 'Cancelled by user.',
      warnings
    }
  }
  if (!planRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'generating_direction_plan',
      message: planRes.error,
      warnings
    }
  }

  options.onProgress?.({
    stage: 'compiling_draft',
    stageIndex: 2,
    totalStages: 2,
    assetId: null,
    assetFileName: null,
    message: 'Compiling and validating multi-asset timeline draft…',
    elapsedMs: Date.now() - startMs,
    warnings
  })

  const draftRes = await deps.compileDraft({
    planId: planRes.data.planId,
    project: options.project,
    existingClipEffects: options.existingClipEffects,
    targetVideoTrackId: options.targetVideoTrackId,
    placementMode: options.placementMode ?? 'append',
    ...(options.finishingOptions ? { finishingOptions: options.finishingOptions } : {})
  })
  if (!draftRes.ok) {
    return {
      ok: false,
      cancelled: false,
      failedStage: 'compiling_draft',
      message: draftRes.error,
      warnings
    }
  }

  if (options.signal?.aborted) return { ok: false, cancelled: true, failedStage: 'compiling_draft', message: 'Workflow cancelled.', warnings }
  options.onProgress?.({
    stage: 'completed',
    stageIndex: 2,
    totalStages: 2,
    assetId: null,
    assetFileName: null,
    message: 'Creative edit compiled and validated.',
    elapsedMs: Date.now() - startMs,
    warnings
  })

  return {
    ok: true,
    plan: planRes.data,
    draft: draftRes.data,
    understanding: options.understanding,
    warnings: [
      ...warnings,
      ...planRes.data.unsupportedCapabilityWarnings,
      ...draftRes.data.executionReport.unsupportedCapabilityWarnings,
      ...draftRes.data.executionReport.warnings
    ]
  }
}
