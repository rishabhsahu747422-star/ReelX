import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Database,
  Film,
  Loader2,
  Play,
  Power,
  RefreshCw,
  Scissors,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import {
  isActiveJobState,
  type AnalysisCacheStats,
  type AnalysisJob,
  type AnalysisProviderDescriptor,
  type SceneAlgorithm,
  type SceneDetectionResult,
  type WorkerStatus
} from '@shared/analysis'
import type { Project } from '@shared/project'
import { formatDurationUs, formatFileSize, getMediaFileName } from '@shared/media'
import { formatTimelineTimecode } from '@shared/timeline'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { TranscriptPanel } from './TranscriptPanel'
import { AudioAnalysisPanel } from './AudioAnalysisPanel'
import { MediaIntelligenceOverviewPanel } from './MediaIntelligenceOverviewPanel'
import { EditPlanPanel } from './EditPlanPanel'
import { CreativeWorkflowPanel } from './CreativeWorkflowPanel'

export type AnalysisDialogTab =
  | 'overview'
  | 'scenes'
  | 'transcript'
  | 'audio'
  | 'plan'
  | 'creative'
  | 'system'

interface AnalysisDialogProps {
  isOpen: boolean
  project: Project | null
  selectedAssetId: string | null
  initialTab?: AnalysisDialogTab
  onOpenExport?: () => void
  onClose: () => void
}

function workerBadgeTone(state: WorkerStatus['state']): 'success' | 'warning' | 'accent' | 'neutral' {
  if (state === 'ready') return 'success'
  if (state === 'starting') return 'accent'
  if (state === 'crashed' || state === 'error' || state === 'unavailable') return 'warning'
  return 'neutral'
}

function jobBadgeTone(status: AnalysisJob['status']): 'success' | 'warning' | 'accent' | 'neutral' {
  if (status === 'completed') return 'success'
  if (status === 'queued' || status === 'preparing' || status === 'processing') return 'accent'
  if (status === 'failed' || status === 'cancelled') return 'warning'
  return 'neutral'
}

export function AnalysisDialog({
  isOpen,
  project,
  selectedAssetId,
  initialTab = 'overview',
  onOpenExport,
  onClose
}: AnalysisDialogProps) {
  const [activeTab, setActiveTab] = useState<AnalysisDialogTab>(initialTab)

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab)
    }
  }, [isOpen, initialTab])
  const [overviewRefreshToken, setOverviewRefreshToken] = useState(0)
  const [worker, setWorker] = useState<WorkerStatus | null>(null)
  const [jobs, setJobs] = useState<AnalysisJob[]>([])
  const [providers, setProviders] = useState<AnalysisProviderDescriptor[]>([])
  const [cacheStats, setCacheStats] = useState<AnalysisCacheStats | null>(null)
  const [targetAssetId, setTargetAssetId] = useState<string>('')
  const [keyframeUrls, setKeyframeUrls] = useState<Record<string, string | null>>({})

  // Scene detection configuration (M10)
  const [algorithm, setAlgorithm] = useState<SceneAlgorithm>('content')
  const [sensitivity, setSensitivity] = useState(27)
  const [adaptiveThreshold, setAdaptiveThreshold] = useState(3.0)
  const [fadeThreshold, setFadeThreshold] = useState(12.0)
  const [minSceneDurationMs, setMinSceneDurationMs] = useState(500)
  const [maxSceneDurationMs, setMaxSceneDurationMs] = useState<string>('')
  const [frameSkip, setFrameSkip] = useState(0)
  const [extractKeyframes, setExtractKeyframes] = useState(true)

  const [isLoading, setIsLoading] = useState(false)
  const [isProbing, setIsProbing] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isClearingCache, setIsClearingCache] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const videoAssets = useMemo(
    () => (project ? project.assets.filter((a) => a.mediaType === 'video') : []),
    [project]
  )

  const refreshStatus = useCallback(async (): Promise<void> => {
    setIsLoading(true)
    setError(null)
    try {
      const res = await bridge.analysis.getStatus(
        project ? { projectId: project.id } : undefined
      )
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setWorker(res.data.worker)
      setJobs(res.data.jobs)
      setProviders(res.data.providers)
      setCacheStats(res.data.cacheStats)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to query analysis status.')
    } finally {
      setIsLoading(false)
    }
  }, [project])

  // Load status lazily (NEVER spawns the Python worker automatically).
  useEffect(() => {
    if (!isOpen) return
    void refreshStatus()
  }, [isOpen, refreshStatus])

  // Default video selector to currently selected Media Bin video asset.
  useEffect(() => {
    if (!isOpen) return
    if (selectedAssetId && videoAssets.some((a) => a.id === selectedAssetId)) {
      setTargetAssetId(selectedAssetId)
    } else if (!targetAssetId || !videoAssets.some((a) => a.id === targetAssetId)) {
      setTargetAssetId(videoAssets[0]?.id ?? '')
    }
  }, [isOpen, selectedAssetId, videoAssets, targetAssetId])

  // Subscribe to real push updates for jobs & worker lifecycle.
  useEffect(() => {
    if (!isOpen) return
    const unsubJob = bridge.analysis.onJobUpdated((updatedJob) => {
      if (project && updatedJob.projectId !== project.id) return
      setJobs((prev) => {
        const index = prev.findIndex((item) => item.jobId === updatedJob.jobId)
        if (index === -1) return [updatedJob, ...prev]
        const next = prev.slice()
        next[index] = updatedJob
        return next
      })
      if (updatedJob.status === 'completed' || updatedJob.status === 'failed' || updatedJob.status === 'cancelled') {
        setOverviewRefreshToken((t) => t + 1)
        void bridge.analysis.getStatus(project ? { projectId: project.id } : undefined).then((r) => {
          if (r.ok) setCacheStats(r.data.cacheStats)
        })
      }
    })
    const unsubWorker = bridge.analysis.onWorkerStatus((nextStatus) => {
      setWorker(nextStatus)
    })
    return () => {
      unsubJob()
      unsubWorker()
    }
  }, [isOpen, project])

  // Find latest active or completed scene_detection job for the selected video.
  const activeSceneJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.analysisType === 'scene_detection' &&
          j.assetId === targetAssetId &&
          isActiveJobState(j.status)
      ) ?? null,
    [jobs, targetAssetId]
  )

  const latestCompletedSceneJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.analysisType === 'scene_detection' &&
          j.assetId === targetAssetId &&
          j.status === 'completed' &&
          j.result !== null
      ) ?? null,
    [jobs, targetAssetId]
  )

  const sceneResult = useMemo(
    () => (latestCompletedSceneJob?.result as SceneDetectionResult | null) ?? null,
    [latestCompletedSceneJob]
  )

  // Fetch cached keyframe JPEG thumbnails on demand for the displayed scene result.
  useEffect(() => {
    if (!isOpen || !sceneResult?.keyframeDirKey) return
    const dirKey = sceneResult.keyframeDirKey
    let cancelled = false

    for (const scene of sceneResult.scenes) {
      if (!scene.keyframeFileName) continue
      const cacheEntryId = `${dirKey}:${scene.keyframeFileName}`
      if (cacheEntryId in keyframeUrls) continue

      void bridge.analysis
        .getKeyframe({ cacheKey: dirKey, fileName: scene.keyframeFileName })
        .then((res) => {
          if (cancelled) return
          setKeyframeUrls((prev) => ({
            ...prev,
            [cacheEntryId]: res.ok ? res.data.dataUrl : null
          }))
        })
        .catch(() => {
          if (cancelled) return
          setKeyframeUrls((prev) => ({ ...prev, [cacheEntryId]: null }))
        })
    }

    return () => {
      cancelled = true
    }
  }, [isOpen, sceneResult, keyframeUrls])

  if (!isOpen) return null

  const handleAnalyzeScenes = async (): Promise<void> => {
    if (!project) return
    const asset = videoAssets.find((a) => a.id === targetAssetId)
    if (!asset) {
      setError('Select an imported video asset to analyze.')
      return
    }

    const parsedMax = maxSceneDurationMs.trim()
      ? Math.max(500, Math.round(Number(maxSceneDurationMs)))
      : null
    if (parsedMax !== null && !Number.isFinite(parsedMax)) {
      setError('Max scene duration must be a valid number in milliseconds.')
      return
    }

    setIsSubmitting(true)
    setError(null)
    try {
      const res = await bridge.analysis.submitJob({
        projectId: project.id,
        assetId: asset.id,
        filePath: asset.path,
        analysisType: 'scene_detection',
        settings: {
          algorithm,
          sensitivity: Number(sensitivity),
          adaptiveThreshold: Number(adaptiveThreshold),
          fadeThreshold: Number(fadeThreshold),
          minSceneDurationMs: Math.max(100, Math.round(Number(minSceneDurationMs) || 500)),
          maxSceneDurationMs: parsedMax,
          frameSkip: Math.max(0, Math.min(10, Math.round(Number(frameSkip) || 0))),
          downscale: 0,
          extractKeyframes,
          keyframeMaxWidth: 480,
          keyframeQuality: 82
        }
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setJobs((prev) => {
        if (prev.some((j) => j.jobId === res.data.job.jobId)) return prev
        return [res.data.job, ...prev]
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start scene detection.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleJumpToScene = (assetId: string, startUs: number): void => {
    useTimelineStore.getState().clearClipSelection()
    useTimelineStore.getState().setPreviewMode('source')
    useMediaStore.getState().selectAsset(assetId)
    useMediaStore.getState().requestPreviewSeek(assetId, startUs)
    onClose()
  }

  const handleProbeWorker = async (): Promise<void> => {
    setIsProbing(true)
    setError(null)
    try {
      const res = await bridge.analysis.probeWorker()
      if (res.ok) setWorker(res.data)
      else setError(res.error.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Worker probe failed.')
    } finally {
      setIsProbing(false)
    }
  }

  const handleShutdownWorker = async (): Promise<void> => {
    setError(null)
    try {
      const res = await bridge.analysis.shutdownWorker()
      if (res.ok) setWorker(res.data)
      else setError(res.error.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to stop worker.')
    }
  }

  const handleRunPipelineProbe = async (): Promise<void> => {
    if (!project) return
    const asset = project.assets.find((a) => a.id === targetAssetId) ?? project.assets[0]
    if (!asset) {
      setError('Import a media asset first.')
      return
    }
    setIsSubmitting(true)
    setError(null)
    try {
      const res = await bridge.analysis.submitJob({
        projectId: project.id,
        assetId: asset.id,
        filePath: asset.path,
        analysisType: 'diagnostics_probe',
        settings: { computeChecksum: true }
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setJobs((prev) =>
        prev.some((j) => j.jobId === res.data.job.jobId) ? prev : [res.data.job, ...prev]
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit pipeline probe.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCancelJob = async (jobId: string): Promise<void> => {
    try {
      await bridge.analysis.cancelJob({ jobId })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel job.')
    }
  }

  const handleClearCache = async (): Promise<void> => {
    setIsClearingCache(true)
    setError(null)
    try {
      const res = await bridge.analysis.clearCache()
      if (res.ok) {
        setCacheStats(res.data.cacheStats)
        setKeyframeUrls({})
      } else {
        setError(res.error.message)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cache.')
    } finally {
      setIsClearingCache(false)
    }
  }

  const futureProviders = providers.filter((p) => !p.implemented)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="analysis-dialog-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-[960px] flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#17181C] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4.5 w-4.5 text-[#C4F135]" />
            <div>
              <h2 id="analysis-dialog-title" className="text-[14.5px] font-semibold text-[#F4F5F6]">
                {activeTab === 'creative'
                  ? 'AI Auto Edit & Creative Edit'
                  : activeTab === 'plan'
                    ? 'AI Edit Plan (Legacy Single-Asset)'
                    : 'Media Analysis'}
              </h2>
              <p className="text-[11px] text-[#787E8A]">
                {activeTab === 'creative'
                  ? 'Analyze footage sequentially, generate Auto or Creative edits, apply atomically, and render separately.'
                  : activeTab === 'plan'
                    ? 'Select a plan, preview the sequence, and apply to the timeline.'
                    : 'Local scene detection, transcription, audio levels, and worker queue.'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="inline-flex shrink-0 items-center rounded-md border border-white/[0.08] bg-[#111214] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'overview'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('scenes')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'scenes'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Scenes
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('transcript')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'transcript'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Transcript
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('audio')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'audio'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Audio
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('creative')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'creative'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Auto / Creative
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('plan')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'plan'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Edit Plan
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('system')}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === 'system'
                    ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                    : 'text-[#A3A8B3] hover:text-white'
                }`}
              >
                Worker ({jobs.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close analysis dialog"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[#8c96a7] transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {activeTab === 'overview' ? (
            <MediaIntelligenceOverviewPanel
              project={project}
              initialAssetId={targetAssetId || selectedAssetId || ''}
              refreshToken={overviewRefreshToken}
              onSelectAssetId={(id) => setTargetAssetId(id)}
              onOpenTab={(tab) => setActiveTab(tab)}
              onClose={onClose}
            />
          ) : activeTab === 'creative' ? (
            <CreativeWorkflowPanel
              project={project}
              initialAssetId={targetAssetId || selectedAssetId || ''}
              onOpenExport={onOpenExport}
              onClose={onClose}
            />
          ) : activeTab === 'plan' ? (
            <EditPlanPanel
              project={project}
              initialAssetId={targetAssetId || selectedAssetId || ''}
              refreshToken={overviewRefreshToken}
              onJumpAndClose={onClose}
            />
          ) : activeTab === 'audio' ? (
            <AudioAnalysisPanel
              project={project}
              initialAssetId={targetAssetId || selectedAssetId || ''}
              jobs={jobs}
              onJobAdded={(job) =>
                setJobs((prev) =>
                  prev.some((j) => j.jobId === job.jobId) ? prev : [job, ...prev]
                )
              }
              onCancelJob={(jobId) => void handleCancelJob(jobId)}
              onJumpAndClose={onClose}
            />
          ) : activeTab === 'transcript' ? (
            <TranscriptPanel
              project={project}
              initialAssetId={targetAssetId || selectedAssetId || ''}
              jobs={jobs}
              worker={worker}
              onJobAdded={(job) =>
                setJobs((prev) =>
                  prev.some((j) => j.jobId === job.jobId) ? prev : [job, ...prev]
                )
              }
              onCancelJob={(jobId) => void handleCancelJob(jobId)}
              onJumpAndClose={onClose}
            />
          ) : activeTab === 'scenes' ? (
            <>
              {/* Source Video & Settings Card */}
              <div className="space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#eef1f6]">
                    <Scissors className="h-4 w-4 text-[#C4F135]" />
                    Scene Detection Settings
                  </div>
                  <Badge tone={worker ? workerBadgeTone(worker.state) : 'neutral'} className="capitalize">
                    Worker: {worker?.state ?? (isLoading ? 'loading' : 'stopped')}
                  </Badge>
                </div>

                {!project || videoAssets.length === 0 ? (
                  <p className="text-[12px] text-[#7c8698]">
                    Import at least one video file into the active project to run scene detection.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-end gap-2.5">
                      <label className="min-w-[220px] flex-1 space-y-1 text-[11px] text-[#98a2b3]">
                        <span>Video Asset</span>
                        <select
                          aria-label="Video asset for scene detection"
                          value={targetAssetId}
                          onChange={(e) => setTargetAssetId(e.target.value)}
                          className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
                        >
                          {videoAssets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                              {getMediaFileName(asset.path)} · {formatDurationUs(asset.durationUs)}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="w-44 space-y-1 text-[11px] text-[#98a2b3]">
                        <span>Algorithm</span>
                        <select
                          value={algorithm}
                          onChange={(e) => setAlgorithm(e.target.value as SceneAlgorithm)}
                          className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
                        >
                          <option value="content">Content (Default)</option>
                          <option value="adaptive">Adaptive (Motion)</option>
                          <option value="threshold">Threshold (Fades)</option>
                        </select>
                      </label>

                      {activeSceneJob ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCancelJob(activeSceneJob.jobId)}
                          className="border-red-500/40 bg-red-500/15 text-red-100 hover:bg-red-500/25"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Cancel
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => void handleAnalyzeScenes()}
                          disabled={isSubmitting || !targetAssetId}
                        >
                          {isSubmitting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          Analyze Scenes
                        </Button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4">
                      {algorithm === 'content' && (
                        <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                          <span>Sensitivity (5–80)</span>
                          <input
                            type="number"
                            min={5}
                            max={80}
                            step={1}
                            value={sensitivity}
                            onChange={(e) => setSensitivity(Number(e.target.value))}
                            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                          />
                        </label>
                      )}
                      {algorithm === 'adaptive' && (
                        <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                          <span>Adaptive Threshold</span>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            step={0.5}
                            value={adaptiveThreshold}
                            onChange={(e) => setAdaptiveThreshold(Number(e.target.value))}
                            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                          />
                        </label>
                      )}
                      {algorithm === 'threshold' && (
                        <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                          <span>Fade Threshold</span>
                          <input
                            type="number"
                            min={1}
                            max={50}
                            step={1}
                            value={fadeThreshold}
                            onChange={(e) => setFadeThreshold(Number(e.target.value))}
                            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                          />
                        </label>
                      )}

                      <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                        <span>Min Scene (ms)</span>
                        <input
                          type="number"
                          min={100}
                          max={60000}
                          step={100}
                          value={minSceneDurationMs}
                          onChange={(e) => setMinSceneDurationMs(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                        />
                      </label>

                      <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                        <span>Max Scene (ms, opt.)</span>
                        <input
                          type="number"
                          min={500}
                          placeholder="None"
                          value={maxSceneDurationMs}
                          onChange={(e) => setMaxSceneDurationMs(e.target.value)}
                          className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6] placeholder-[#586274]"
                        />
                      </label>

                      <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                        <span>Frame Skip (0–10)</span>
                        <input
                          type="number"
                          min={0}
                          max={10}
                          step={1}
                          value={frameSkip}
                          onChange={(e) => setFrameSkip(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                        />
                      </label>
                    </div>

                    <label className="inline-flex items-center gap-2 text-[11.5px] text-[#cfd6e3]">
                      <input
                        type="checkbox"
                        checked={extractKeyframes}
                        onChange={(e) => setExtractKeyframes(e.target.checked)}
                        className="accent-[#C4F135]"
                      />
                      Extract representative non-black JPEG keyframes (cached separately from project JSON)
                    </label>
                  </>
                )}

                {/* Active Scene Job Real Progress */}
                {activeSceneJob && (
                  <div className="space-y-1.5 rounded-md border border-[#C4F135]/30 bg-[#C4F135]/[0.08] p-3">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="flex items-center gap-2 font-medium text-[#eef1f6]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8da7ff]" />
                        {activeSceneJob.stage ?? activeSceneJob.status}
                      </span>
                      <span className="font-mono text-[#b3c4ff]">
                        {activeSceneJob.progress.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        style={{ width: `${Math.min(100, Math.max(0, activeSceneJob.progress))}%` }}
                        className="h-full bg-[#C4F135] transition-[width] duration-150"
                      />
                    </div>
                    <p className="text-[10.5px] text-[#D9FA7A]">
                      {activeSceneJob.message ?? 'Processing…'}
                    </p>
                  </div>
                )}
              </div>

              {/* Scene Results Browser */}
              {sceneResult && latestCompletedSceneJob && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-[12.5px] font-semibold text-[#eef1f6]">
                        Detected Scenes ({sceneResult.scenes.length})
                      </h3>
                      <Badge tone="neutral" className="text-[10px] capitalize">
                        {sceneResult.algorithm}
                      </Badge>
                      {latestCompletedSceneJob.fromCache && (
                        <Badge tone="success" className="text-[10px]">
                          Cached
                        </Badge>
                      )}
                    </div>
                    <span className="font-mono text-[10.5px] text-[#7c8698]">
                      {sceneResult.totalFramesProcessed} frames · {Math.round(sceneResult.elapsedMs)} ms
                      {sceneResult.timings ? ` · ${sceneResult.timings.effectiveFps.toFixed(0)} fps` : ''}
                      {sceneResult.decodeBackend ? ` · ${sceneResult.decodeBackend}` : ''}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {sceneResult.scenes.map((scene) => {
                      const kfKey =
                        sceneResult.keyframeDirKey && scene.keyframeFileName
                          ? `${sceneResult.keyframeDirKey}:${scene.keyframeFileName}`
                          : null
                      const dataUrl = kfKey ? keyframeUrls[kfKey] : null

                      return (
                        <button
                          key={scene.sceneId}
                          type="button"
                          onClick={() =>
                            handleJumpToScene(latestCompletedSceneJob.assetId, scene.startUs)
                          }
                          className="group flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#0c0e13] text-left transition-colors hover:border-[#C4F135]/50 hover:bg-[#121620]"
                        >
                          <div className="relative aspect-video w-full overflow-hidden bg-[#06070a]">
                            {dataUrl ? (
                              <img
                                src={dataUrl}
                                alt={`Scene ${scene.index + 1}`}
                                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                                draggable={false}
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-[#495264]">
                                <Film className="h-5 w-5" />
                              </div>
                            )}
                            <span className="absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#eef1f6]">
                              Scene {scene.index + 1}
                            </span>
                            <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-[#dce2ec]">
                              {formatTimelineTimecode(scene.durationUs)}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-[10.5px]">
                            <span className="font-mono text-[#cfd6e3]">
                              {formatTimelineTimecode(scene.startUs)} →{' '}
                              {formatTimelineTimecode(scene.endUs)}
                            </span>
                            <span className="text-[#7c8698] group-hover:text-[#D9FA7A]">
                              Seek
                            </span>
                          </div>
                          {scene.startFrame !== null && scene.endFrame !== null && (
                            <div className="flex items-center justify-between border-t border-white/[0.05] px-2.5 py-1 font-mono text-[9.5px] text-[#6e788a]">
                              <span>
                                f{scene.startFrame}–{scene.endFrame}
                              </span>
                              {scene.isBlackFallback && (
                                <span className="text-amber-300/80">Dark scene</span>
                              )}
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {!sceneResult && !activeSceneJob && videoAssets.length > 0 && (
                <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-4 py-6 text-center text-[11.5px] text-[#6e788a]">
                  No scene analysis completed for this video yet. Click <strong>Analyze Scenes</strong> to detect cuts and extract keyframes.
                </div>
              )}
            </>
          ) : (
            <>
              {/* Worker Status & Cache Summary (M9) */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-[#eef1f6]">
                      <Cpu className="h-4 w-4 text-[#C4F135]" />
                      Python Worker
                    </div>
                    <Badge tone={worker ? workerBadgeTone(worker.state) : 'neutral'} className="capitalize">
                      {worker?.state ?? (isLoading ? 'loading' : 'stopped')}
                    </Badge>
                  </div>

                  <div className="space-y-1 font-mono text-[10.5px] text-[#8c96a7]">
                    <div>
                      Runtime:{' '}
                      <span className="text-[#dce2ec]">
                        {worker?.pythonVersion ? `Python ${worker.pythonVersion}` : 'Starts on demand'}
                      </span>
                    </div>
                    {worker?.pid && (
                      <div>
                        PID: <span className="text-[#dce2ec]">{worker.pid}</span> · Restarts:{' '}
                        <span className="text-[#dce2ec]">{worker.restartCount}</span>
                      </div>
                    )}
                    {worker?.deviceInfo && (
                      <div>
                        Device:{' '}
                        <span className="text-[#dce2ec]">
                          {worker.deviceInfo.defaultDevice.toUpperCase()}
                        </span>
                        {worker.deviceInfo.cudaAvailable
                          ? ` (CUDA detected ×${worker.deviceInfo.cudaDeviceCount})`
                          : ' (CPU only)'}
                      </div>
                    )}
                    {worker?.lastError && (
                      <p className="break-words text-amber-300">{worker.lastError}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleProbeWorker()}
                      disabled={isProbing}
                    >
                      {isProbing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {worker?.state === 'ready' ? 'Check Health' : 'Start & Probe'}
                    </Button>
                    {worker?.state === 'ready' && (
                      <Button variant="ghost" size="sm" onClick={() => void handleShutdownWorker()}>
                        <Power className="h-3.5 w-3.5" />
                        Stop
                      </Button>
                    )}
                    {project && project.assets.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleRunPipelineProbe()}
                        disabled={isSubmitting}
                      >
                        <Play className="h-3.5 w-3.5" />
                        Pipeline Probe
                      </Button>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-[#eef1f6]">
                      <Database className="h-4 w-4 text-[#C4F135]" />
                      Analysis Cache
                    </div>
                    <span className="font-mono text-[10.5px] text-[#98a2b3]">
                      {cacheStats ? `${cacheStats.entryCount} entries` : '—'}
                    </span>
                  </div>

                  <div className="space-y-1 font-mono text-[10.5px] text-[#8c96a7]">
                    <div>
                      Size:{' '}
                      <span className="text-[#dce2ec]">
                        {cacheStats ? formatFileSize(cacheStats.totalBytes) : '—'}
                      </span>
                    </div>
                    <div className="truncate" title={cacheStats?.cacheDir}>
                      Path:{' '}
                      <span className="text-[#c8cfdc]">
                        {cacheStats?.cacheDir ?? 'userData/analysis-cache'}
                      </span>
                    </div>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleClearCache()}
                    disabled={isClearingCache || !cacheStats || cacheStats.entryCount === 0}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear Cache &amp; Keyframes
                  </Button>
                </div>
              </div>

              {/* Job History */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#8c96a7]">
                    Job History ({jobs.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => void refreshStatus()}
                    className="text-[11px] text-[#8c96a7] hover:text-white"
                  >
                    Refresh
                  </button>
                </div>

                {jobs.length === 0 ? (
                  <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-4 py-5 text-center text-[11.5px] text-[#6e788a]">
                    No analysis jobs recorded for this project yet.
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.07] bg-[#0c0e13]">
                    {jobs.map((job) => {
                      const active = isActiveJobState(job.status)
                      return (
                        <div key={job.jobId} className="space-y-1.5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[12px] font-medium text-[#eef1f6]">
                                  {job.fileName}
                                </span>
                                <Badge tone={jobBadgeTone(job.status)} className="capitalize text-[10px]">
                                  {job.status}
                                </Badge>
                                {job.fromCache && (
                                  <Badge tone="neutral" className="text-[10px]">
                                    Cached
                                  </Badge>
                                )}
                              </div>
                              <p className="mt-0.5 text-[10.5px] text-[#7c8698]">
                                {job.analysisType} · v{job.analyzerVersion}
                                {job.stage ? ` · ${job.stage}` : ''}
                              </p>
                            </div>

                            {active ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void handleCancelJob(job.jobId)}
                                className="text-red-300 hover:bg-red-500/10 hover:text-red-200"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Cancel
                              </Button>
                            ) : job.status === 'completed' ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                            ) : null}
                          </div>

                          {active && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                              <div
                                style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                                className="h-full bg-[#C4F135] transition-[width] duration-150"
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap justify-between gap-2 text-[10.5px] text-[#8c96a7]">
                            <span>{job.error ? job.error.message : (job.message ?? '')}</span>
                            <span className="font-mono tabular-nums">{job.progress.toFixed(0)}%</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Additional Standalone Analyzer Contracts */}
              <div className="space-y-2 border-t border-white/[0.06] pt-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#7c8698]">
                  Additional Analyzer Contracts
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {futureProviders.map((provider) => {
                    const statusLabel =
                      provider.analysisType === 'silence_detection'
                        ? 'Included in M12'
                        : provider.analysisType === 'keyframe_extraction'
                          ? 'Included in M10'
                          : 'Planned'
                    const badgeTone =
                      provider.analysisType === 'silence_detection' ||
                      provider.analysisType === 'keyframe_extraction'
                        ? 'success'
                        : 'planned'
                    return (
                      <div
                        key={provider.analysisType}
                        className="rounded-lg border border-white/[0.05] bg-[#0c0e13] px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11.5px] font-medium text-[#cfd6e3]">
                            {provider.label}
                          </span>
                          <Badge tone={badgeTone} className="text-[9.5px]">
                            {statusLabel}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-[10.5px] text-[#6e788a] leading-snug">
                          {provider.description}
                        </p>
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-white/[0.07] bg-[#0d1015] px-5 py-3">
          <span className="text-[11px] text-[#6e788a]">
            Analysis does not modify source media or create timeline clips automatically.
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  )
}
