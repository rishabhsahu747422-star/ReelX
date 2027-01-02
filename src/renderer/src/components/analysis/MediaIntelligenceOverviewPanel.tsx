import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  Film,
  Loader2,
  Mic,
  RefreshCw,
  Scissors
} from 'lucide-react'
import {
  isActiveJobState,
  type AnalyzerOverview,
  type AssetIntelligenceOverview,
  type AssetIntelligenceStatus,
  type AudioAnalysisResult,
  type MediaIntelligenceDataset,
  type SceneDetectionResult,
  type TranscriptionResult
} from '@shared/analysis'
import type { GetSceneUnderstandingResponse } from '@shared/sceneUnderstanding'
import type { Project } from '@shared/project'
import { formatDurationUs, getMediaFileName } from '@shared/media'
import { formatTimelineTimecode } from '@shared/timeline'
import { formatTranscriptTimestamp } from '@shared/transcript'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface MediaIntelligenceOverviewPanelProps {
  project: Project | null
  initialAssetId: string
  refreshToken: number
  onSelectAssetId: (assetId: string) => void
  onOpenTab: (tab: 'scenes' | 'transcript' | 'audio') => void
  onClose: () => void
}

function statusMeta(status: AssetIntelligenceStatus): {
  label: string
  tone: 'success' | 'warning' | 'accent' | 'neutral'
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', tone: 'success' }
    case 'queued':
      return { label: 'Queued', tone: 'accent' }
    case 'preparing':
      return { label: 'Preparing', tone: 'accent' }
    case 'processing':
      return { label: 'Processing', tone: 'accent' }
    case 'stale':
      return { label: 'Stale · Re-analyze', tone: 'warning' }
    case 'failed':
      return { label: 'Failed', tone: 'warning' }
    case 'cancelled':
      return { label: 'Cancelled', tone: 'warning' }
    default:
      return { label: 'Not started', tone: 'neutral' }
  }
}

function StatusRow({ entry }: { entry: AnalyzerOverview }) {
  const meta = statusMeta(entry.status)
  const active = entry.status === 'queued' || entry.status === 'preparing' || entry.status === 'processing'
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={meta.tone} className="text-[10px]">
        {active && <Loader2 className="h-3 w-3 animate-spin" />}
        {meta.label}
      </Badge>
      {entry.status === 'completed' && entry.fromCache && (
        <Badge tone="neutral" className="text-[9.5px]">
          Cached
        </Badge>
      )}
      {entry.analyzerVersion && (
        <span className="font-mono text-[10px] text-[#6e788a]">v{entry.analyzerVersion}</span>
      )}
    </div>
  )
}

function formatMetric(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Unavailable'
  return `${value.toFixed(1)} ${unit}`
}

export function MediaIntelligenceOverviewPanel({
  project,
  initialAssetId,
  refreshToken,
  onSelectAssetId,
  onOpenTab,
  onClose
}: MediaIntelligenceOverviewPanelProps) {
  const assets = useMemo(() => project?.assets ?? [], [project])
  const [targetAssetId, setTargetAssetId] = useState(initialAssetId)
  const [overview, setOverview] = useState<AssetIntelligenceOverview | null>(null)
  const [dataset, setDataset] = useState<MediaIntelligenceDataset | null>(null)
  const [understanding, setUnderstanding] = useState<GetSceneUnderstandingResponse | null>(null)
  const [isRunningUnderstanding, setIsRunningUnderstanding] = useState(false)
  const [understandingReqId, setUnderstandingReqId] = useState<string | null>(null)
  const [visualJobId, setVisualJobId] = useState<string | null>(null)
  const [isStartingVisual, setIsStartingVisual] = useState(false)
  const [keyframeUrls, setKeyframeUrls] = useState<Record<string, string | null>>({})
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialAssetId && assets.some((a) => a.id === initialAssetId)) {
      setTargetAssetId(initialAssetId)
    } else if (!targetAssetId || !assets.some((a) => a.id === targetAssetId)) {
      setTargetAssetId(assets[0]?.id ?? '')
    }
  }, [initialAssetId, assets, targetAssetId])

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === targetAssetId) ?? null,
    [assets, targetAssetId]
  )

  const loadOverview = useCallback(async (): Promise<void> => {
    if (!project || !selectedAsset) {
      setOverview(null)
      return
    }
    setIsLoading(true)
    setError(null)
    try {
      const [res, dsRes, undRes] = await Promise.all([
        bridge.analysis.getAssetOverview({
          projectId: project.id,
          assetId: selectedAsset.id,
          filePath: selectedAsset.path
        }),
        bridge.analysis.getMediaDataset({
          projectId: project.id,
          assetId: selectedAsset.id,
          filePath: selectedAsset.path,
          audioSegmentDurationMs: 15_000
        }),
        bridge.ai.getSceneUnderstanding({
          projectId: project.id,
          assetId: selectedAsset.id,
          filePath: selectedAsset.path
        })
      ])
      if (!res.ok) {
        setError(res.error.message)
        setOverview(null)
        setDataset(null)
        setUnderstanding(null)
        return
      }
      setOverview(res.data)
      setDataset(dsRes.ok ? dsRes.data : null)
      setUnderstanding(undRes.ok ? undRes.data : null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Media Intelligence overview.')
      setOverview(null)
    } finally {
      setIsLoading(false)
    }
  }, [project, selectedAsset])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshToken])

  const sceneResult = useMemo(
    () =>
      overview?.visual.job?.status === 'completed'
        ? ((overview.visual.job.result as SceneDetectionResult | null) ?? null)
        : null,
    [overview]
  )

  const txResult = useMemo(
    () =>
      overview?.speech.job?.status === 'completed'
        ? ((overview.speech.job.result as TranscriptionResult | null) ?? null)
        : null,
    [overview]
  )

  const audioResult = useMemo(
    () =>
      overview?.audio.job?.status === 'completed'
        ? ((overview.audio.job.result as AudioAnalysisResult | null) ?? null)
        : null,
    [overview]
  )

  // Fetch up to 4 representative keyframe previews for the visual summary strip.
  useEffect(() => {
    if (!sceneResult?.keyframeDirKey) return
    const dirKey = sceneResult.keyframeDirKey
    let cancelled = false

    for (const scene of sceneResult.scenes.slice(0, 4)) {
      if (!scene.keyframeFileName) continue
      const id = `${dirKey}:${scene.keyframeFileName}`
      if (id in keyframeUrls) continue
      void bridge.analysis
        .getKeyframe({ cacheKey: dirKey, fileName: scene.keyframeFileName })
        .then((res) => {
          if (cancelled) return
          setKeyframeUrls((prev) => ({ ...prev, [id]: res.ok ? res.data.dataUrl : null }))
        })
        .catch(() => {
          if (cancelled) return
          setKeyframeUrls((prev) => ({ ...prev, [id]: null }))
        })
    }

    return () => {
      cancelled = true
    }
  }, [sceneResult, keyframeUrls])

  const handlePrepareVisualFrames = async (): Promise<void> => {
    if (!project || !selectedAsset || selectedAsset.mediaType === 'audio') return
    setIsStartingVisual(true)
    setError(null)
    try {
      const res = await bridge.analysis.submitJob({
        projectId: project.id,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        analysisType: 'visual_analysis',
        settings: {
          strategy: 'scene_aware',
          sampleIntervalMs: 2000,
          maxFrames: 24,
          analysisMaxWidth: 512,
          jpegQuality: 82,
          dedupeThreshold: 0.04,
          minFrameGapMs: 500,
          extractFrames: true
        }
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setVisualJobId(res.data.job.jobId)
      void loadOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start frame preparation.')
    } finally {
      setIsStartingVisual(false)
    }
  }

  const handleCancelVisualFrames = async (): Promise<void> => {
    if (!visualJobId) return
    await bridge.analysis.cancelJob({ jobId: visualJobId })
    void loadOverview()
  }

  const handleRunSceneUnderstanding = async (): Promise<void> => {
    if (!project || !selectedAsset || selectedAsset.mediaType === 'audio') return
    const reqId = `su_ui_${Date.now()}`
    setUnderstandingReqId(reqId)
    setIsRunningUnderstanding(true)
    setError(null)
    try {
      const res = await bridge.ai.runSceneUnderstanding({
        requestId: reqId,
        projectId: project.id,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        maxWindows: 12,
        framesPerWindow: 2
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setUnderstanding({ result: res.data, stale: false, staleReason: null })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run visual scene understanding.')
    } finally {
      setIsRunningUnderstanding(false)
      setUnderstandingReqId(null)
    }
  }

  const handleCancelSceneUnderstanding = async (): Promise<void> => {
    if (!understandingReqId) return
    await bridge.ai.cancelSceneUnderstanding({ requestId: understandingReqId })
  }

  const handleSeekTo = (timeUs: number): void => {
    if (!selectedAsset || selectedAsset.mediaType !== 'video') return
    useTimelineStore.getState().clearClipSelection()
    useTimelineStore.getState().setPreviewMode('source')
    useMediaStore.getState().selectAsset(selectedAsset.id)
    useMediaStore.getState().requestPreviewSeek(selectedAsset.id, timeUs)
    onClose()
  }

  if (!project || assets.length === 0) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-5 py-8 text-center text-[12px] text-[#7c8698]">
        Import a video or audio file into the active project to inspect Media Intelligence.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Asset Selector Header */}
      <div className="flex flex-wrap items-end gap-2.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
        <label className="min-w-[220px] flex-1 space-y-1 text-[11px] text-[#98a2b3]">
          <span>Media Asset</span>
          <select
            value={targetAssetId}
            onChange={(e) => {
              setTargetAssetId(e.target.value)
              onSelectAssetId(e.target.value)
            }}
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6]"
          >
            {assets.map((asset) => (
              <option key={asset.id} value={asset.id}>
                {getMediaFileName(asset.path)} ({asset.mediaType}
                {asset.durationUs > 0 ? ` · ${formatDurationUs(asset.durationUs)}` : ''})
              </option>
            ))}
          </select>
        </label>

        {overview && (
          <Badge tone={overview.sourceAvailable ? 'success' : 'warning'} className="h-8 px-2.5 text-[10.5px]">
            {overview.sourceAvailable ? 'Source available' : 'Source missing'}
          </Badge>
        )}

        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadOverview()}
          disabled={isLoading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Status
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {overview && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {/* A. Visual Intelligence */}
          <section className="flex flex-col justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#eef1f6]">
                <Scissors className="h-4 w-4 text-[#C4F135]" />
                Visual Intelligence
              </div>
              <StatusRow entry={overview.visual} />

              {overview.visual.statusReason && (
                <p className="text-[10.5px] text-amber-200/85">{overview.visual.statusReason}</p>
              )}

              {selectedAsset?.mediaType !== 'video' ? (
                <p className="text-[11px] text-[#6e788a]">
                  Scene detection applies to video assets only.
                </p>
              ) : isActiveJobState(overview.visual.job?.status ?? 'completed') &&
                overview.visual.status !== 'completed' &&
                overview.visual.status !== 'stale' ? (
                <div className="space-y-1">
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      style={{ width: `${Math.min(100, overview.visual.progress)}%` }}
                      className="h-full bg-[#C4F135]"
                    />
                  </div>
                  <p className="font-mono text-[10px] text-[#D9FA7A]">
                    {overview.visual.progress.toFixed(0)}%
                  </p>
                </div>
              ) : sceneResult ? (
                <div className="space-y-2 text-[11px]">
                  <dl className="space-y-1 text-[#98a2b3]">
                    <div className="flex justify-between">
                      <dt>Scenes detected</dt>
                      <dd className="font-mono text-[#eef1f6]">{sceneResult.scenes.length}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Algorithm</dt>
                      <dd className="font-mono capitalize text-[#eef1f6]">{sceneResult.algorithm}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Frames scanned</dt>
                      <dd className="font-mono text-[#eef1f6]">{sceneResult.totalFramesProcessed}</dd>
                    </div>
                  </dl>

                  {sceneResult.scenes.length > 0 && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      {sceneResult.scenes.slice(0, 4).map((scene) => {
                        const kfKey =
                          sceneResult.keyframeDirKey && scene.keyframeFileName
                            ? `${sceneResult.keyframeDirKey}:${scene.keyframeFileName}`
                            : null
                        const url = kfKey ? keyframeUrls[kfKey] : null
                        return (
                          <button
                            key={scene.sceneId}
                            type="button"
                            onClick={() => handleSeekTo(scene.startUs)}
                            title={`Jump to Scene ${scene.index + 1} (${formatTimelineTimecode(scene.startUs)})`}
                            className="group relative aspect-video overflow-hidden rounded border border-white/[0.08] bg-[#06070a]"
                          >
                            {url ? (
                              <img
                                src={url}
                                alt={`Scene ${scene.index + 1}`}
                                className="h-full w-full object-cover"
                                draggable={false}
                              />
                            ) : (
                              <Film className="mx-auto my-auto h-4 w-4 text-[#495264]" />
                            )}
                            <span className="absolute right-0.5 bottom-0.5 rounded bg-black/75 px-1 font-mono text-[8.5px] text-white">
                              {formatTimelineTimecode(scene.startUs)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-[#6e788a]">No scene detection results available.</p>
              )}
            </div>

            <Button
              variant="secondary"
              size="sm"
              disabled={selectedAsset?.mediaType !== 'video'}
              onClick={() => onOpenTab('scenes')}
              className="w-full justify-between"
            >
              Open Scene Analysis
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </section>

          {/* B. Speech Intelligence */}
          <section className="flex flex-col justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#eef1f6]">
                <Mic className="h-4 w-4 text-[#C4F135]" />
                Speech Intelligence
              </div>
              <StatusRow entry={overview.speech} />

              {overview.speech.statusReason && (
                <p className="text-[10.5px] text-amber-200/85">{overview.speech.statusReason}</p>
              )}

              {selectedAsset?.mediaType === 'image' ? (
                <p className="text-[11px] text-[#6e788a]">
                  Transcription applies to video and audio assets only.
                </p>
              ) : txResult ? (
                <dl className="space-y-1.5 text-[11px] text-[#98a2b3]">
                  <div className="flex justify-between">
                    <dt>Language</dt>
                    <dd className="font-mono uppercase text-[#eef1f6]">
                      {txResult.detectedLanguage ?? 'Unknown'}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Model</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {txResult.modelSize} ({txResult.actualDevice.toUpperCase()})
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Segments</dt>
                    <dd className="font-mono text-[#eef1f6]">{txResult.segments.length}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Audio stream</dt>
                    <dd className="font-mono text-[#eef1f6]">#{txResult.audioStreamIndex + 1}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Compute</dt>
                    <dd className="font-mono text-[#eef1f6]">{txResult.actualComputeType}</dd>
                  </div>
                  {txResult.warning && (
                    <p className="pt-1 text-[10.5px] text-amber-200/85">{txResult.warning}</p>
                  )}
                </dl>
              ) : (
                <p className="text-[11px] text-[#6e788a]">
                  No transcript available for this asset yet.
                </p>
              )}
            </div>

            <Button
              variant="secondary"
              size="sm"
              disabled={selectedAsset?.mediaType === 'image'}
              onClick={() => onOpenTab('transcript')}
              className="w-full justify-between"
            >
              Open Transcript
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </section>

          {/* C. Audio Intelligence */}
          <section className="flex flex-col justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#eef1f6]">
                <AudioLines className="h-4 w-4 text-[#C4F135]" />
                Audio Intelligence
              </div>
              <StatusRow entry={overview.audio} />

              {overview.audio.statusReason && (
                <p className="text-[10.5px] text-amber-200/85">{overview.audio.statusReason}</p>
              )}

              {selectedAsset?.mediaType === 'image' ? (
                <p className="text-[11px] text-[#6e788a]">
                  Audio analysis applies to video and audio assets only.
                </p>
              ) : audioResult ? (
                <dl className="space-y-1.5 text-[11px] text-[#98a2b3]">
                  <div className="flex justify-between">
                    <dt>Silence intervals</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {audioResult.silenceIntervals.length}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Total silence</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {formatTranscriptTimestamp(audioResult.totalSilenceDurationUs)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Audio stream</dt>
                    <dd className="font-mono text-[#eef1f6]">#{audioResult.audioStreamIndex + 1}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Loudness (I)</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {formatMetric(audioResult.metrics.integratedLufs, 'LUFS')}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>True Peak</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {formatMetric(audioResult.metrics.truePeakDb, 'dBFS')}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>RMS Level</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {formatMetric(audioResult.metrics.rmsLevelDb, 'dBFS')}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Clipping</dt>
                    <dd
                      className={`font-mono ${audioResult.metrics.clippingDetected ? 'text-amber-300' : 'text-emerald-300'}`}
                    >
                      {audioResult.metrics.clippingDetected ? 'Detected' : 'None'}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Threshold / min</dt>
                    <dd className="font-mono text-[#eef1f6]">
                      {audioResult.noiseThresholdDb} dB / {audioResult.minSilenceDurationMs} ms
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-[11px] text-[#6e788a]">
                  No silence or loudness analysis completed yet.
                </p>
              )}
            </div>

            <Button
              variant="secondary"
              size="sm"
              disabled={selectedAsset?.mediaType === 'image'}
              onClick={() => onOpenTab('audio')}
              className="w-full justify-between"
            >
              Open Audio Analysis
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </section>
        </div>
      )}

      {/* M19.1 Unified Media Intelligence Dataset (minimal status + invocation) */}
      {dataset && (
        <section className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-semibold text-[#eef1f6]">
                Media Intelligence Dataset
              </span>
              <Badge tone={dataset.status.overallReady ? 'success' : 'neutral'} className="text-[9.5px]">
                {dataset.status.overallReady ? 'Ready' : 'Incomplete'}
              </Badge>
              <span className="font-mono text-[10px] text-[#6e788a]">
                v{dataset.schemaVersion}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {selectedAsset?.mediaType !== 'audio' &&
                (dataset.status.visual === 'queued' ||
                dataset.status.visual === 'preparing' ||
                dataset.status.visual === 'processing' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCancelVisualFrames()}
                    disabled={!visualJobId}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Cancel
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePrepareVisualFrames()}
                    disabled={isStartingVisual || !dataset.sourceAvailable}
                  >
                    Prepare Frames
                  </Button>
                ))}
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-[#98a2b3] sm:grid-cols-4">
            <div className="flex justify-between gap-2">
              <dt>Display</dt>
              <dd className="font-mono text-[#eef1f6]">
                {dataset.metadata?.displayWidth && dataset.metadata?.displayHeight
                  ? `${dataset.metadata.displayWidth}×${dataset.metadata.displayHeight}`
                  : 'n/a'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Aspect / Rot</dt>
              <dd className="font-mono text-[#eef1f6]">
                {dataset.metadata?.displayAspectRatio ?? 'n/a'} / {dataset.metadata?.rotationDegrees ?? 0}°
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Sampled frames</dt>
              <dd className="font-mono text-[#eef1f6]">
                {dataset.visualAnalysisRef.extractedCount}
                {dataset.visualAnalysisRef.dedupedCount > 0
                  ? ` (-${dataset.visualAnalysisRef.dedupedCount} dup)`
                  : ''}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Audio segments</dt>
              <dd className="font-mono text-[#eef1f6]">{dataset.audioPrep.segments.length}</dd>
            </div>
          </dl>

          {/* M19.2 Scene & Action Understanding summary */}
          <div className="border-t border-white/[0.06] pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[11.5px] font-semibold text-[#eef1f6]">
                  Visual Scene Understanding
                </span>
                {understanding?.result && (
                  <Badge
                    tone={understanding.stale ? 'warning' : understanding.result.gymContentDetected ? 'success' : 'neutral'}
                    className="text-[9.5px]"
                  >
                    {understanding.stale
                      ? 'Stale'
                      : understanding.result.gymContentDetected
                        ? `Gym detected (${Math.round(understanding.result.gymConfidence * 100)}%)`
                        : 'Non-gym / General'}
                  </Badge>
                )}
              </div>
              {selectedAsset?.mediaType !== 'audio' &&
                (isRunningUnderstanding ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCancelSceneUnderstanding()}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Cancel
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRunSceneUnderstanding()}
                    disabled={dataset.status.visual !== 'completed' || !dataset.sourceAvailable}
                  >
                    Analyze Scenes (Vision)
                  </Button>
                ))}
            </div>

            {understanding?.result ? (
              <div className="mt-2 space-y-1.5">
                <p className="text-[10px] text-[#6e788a]">
                  Model: <span className="font-mono text-[#98a2b3]">{understanding.result.model}</span> ·{' '}
                  {understanding.result.windowCount} window(s) · {understanding.result.frameCountAnalyzed} frame(s) ·{' '}
                  {understanding.result.uncertainCount} uncertain
                </p>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {understanding.result.observations.map((obs) => (
                    <div
                      key={obs.observationId}
                      className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5 text-[10.5px]"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[#C4F135]">
                          {formatTimelineTimecode(obs.startUs)}–{formatTimelineTimecode(obs.endUs)}
                        </span>
                        <Badge tone="neutral" className="text-[9px]">
                          {obs.shotType}
                        </Badge>
                        {obs.uncertain && (
                          <Badge tone="warning" className="text-[9px]">
                            Uncertain
                          </Badge>
                        )}
                        <span className="ml-auto font-mono text-[9.5px] text-[#6e788a]">
                          {Math.round(obs.confidence * 100)}%
                        </span>
                      </div>
                      <p className="mt-0.5 text-[#c8d0df]">{obs.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="mt-1 text-[10.5px] text-[#6e788a]">
                {dataset.status.visual === 'completed'
                  ? 'Ready to analyze prepared frames with a local vision model.'
                  : 'Run Prepare Frames above first to enable vision scene understanding.'}
              </p>
            )}
          </div>
        </section>
      )}

      <p className="text-[10.5px] text-[#6e788a]">
        Visual, Speech, and Audio analyses run independently and share only source timestamps
        (integer microseconds). No results are duplicated inside canonical project JSON.
      </p>
    </div>
  )
}
