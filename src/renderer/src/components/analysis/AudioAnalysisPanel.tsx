import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  AudioLines,
  Loader2,
  Play,
  Volume2,
  XCircle
} from 'lucide-react'
import {
  isActiveJobState,
  type AnalysisJob,
  type AudioAnalysisResult,
  type AudioStreamInfo,
  type SceneDetectionResult,
  type TranscriptionResult
} from '@shared/analysis'
import type { Project } from '@shared/project'
import { formatDurationUs, getMediaFileName } from '@shared/media'
import { formatTranscriptTimestamp } from '@shared/transcript'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface AudioAnalysisPanelProps {
  project: Project | null
  initialAssetId: string
  jobs: AnalysisJob[]
  onJobAdded: (job: AnalysisJob) => void
  onCancelJob: (jobId: string) => void
  onJumpAndClose: () => void
}

function formatMetric(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A'
  return `${value.toFixed(1)} ${unit}`
}

export function AudioAnalysisPanel({
  project,
  initialAssetId,
  jobs,
  onJobAdded,
  onCancelJob,
  onJumpAndClose
}: AudioAnalysisPanelProps) {
  const mediaAssets = useMemo(
    () =>
      project
        ? project.assets.filter((a) => a.mediaType === 'video' || a.mediaType === 'audio')
        : [],
    [project]
  )

  const [targetAssetId, setTargetAssetId] = useState(initialAssetId)
  const [audioStreams, setAudioStreams] = useState<AudioStreamInfo[]>([])
  const [audioStreamIndex, setAudioStreamIndex] = useState(0)
  const [isLoadingStreams, setIsLoadingStreams] = useState(false)

  const [noiseThresholdDb, setNoiseThresholdDb] = useState(-35)
  const [minSilenceDurationMs, setMinSilenceDurationMs] = useState(500)
  const [detectLowVolume, setDetectLowVolume] = useState(true)
  const [lowVolumeThresholdDb, setLowVolumeThresholdDb] = useState(-25)
  const [minLowVolumeDurationMs, setMinLowVolumeDurationMs] = useState(2000)

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialAssetId && mediaAssets.some((a) => a.id === initialAssetId)) {
      setTargetAssetId(initialAssetId)
    } else if (!targetAssetId || !mediaAssets.some((a) => a.id === targetAssetId)) {
      setTargetAssetId(mediaAssets[0]?.id ?? '')
    }
  }, [initialAssetId, mediaAssets, targetAssetId])

  const selectedAsset = useMemo(
    () => mediaAssets.find((a) => a.id === targetAssetId) ?? null,
    [mediaAssets, targetAssetId]
  )

  useEffect(() => {
    if (!selectedAsset) {
      setAudioStreams([])
      return
    }
    let cancelled = false
    setIsLoadingStreams(true)
    setAudioStreamIndex(0)
    void bridge.analysis
      .listAudioStreams({ filePath: selectedAsset.path })
      .then((res) => {
        if (!cancelled) setAudioStreams(res.ok ? res.data.streams : [])
      })
      .catch(() => {
        if (!cancelled) setAudioStreams([])
      })
      .finally(() => {
        if (!cancelled) setIsLoadingStreams(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedAsset])

  const activeJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.analysisType === 'audio_analysis' &&
          j.assetId === targetAssetId &&
          isActiveJobState(j.status)
      ) ?? null,
    [jobs, targetAssetId]
  )

  const latestAudioJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.analysisType === 'audio_analysis' &&
          j.assetId === targetAssetId &&
          j.status === 'completed' &&
          j.result !== null
      ) ?? null,
    [jobs, targetAssetId]
  )

  // Optional non-coupled context from completed M10 scene detection and M11 transcription.
  const sceneResult = useMemo(() => {
    const job = jobs.find(
      (j) =>
        j.analysisType === 'scene_detection' &&
        j.assetId === targetAssetId &&
        j.status === 'completed' &&
        j.result !== null
    )
    return (job?.result as SceneDetectionResult | null) ?? null
  }, [jobs, targetAssetId])

  const transcriptResult = useMemo(() => {
    const job = jobs.find(
      (j) =>
        j.analysisType === 'transcription' &&
        j.assetId === targetAssetId &&
        j.status === 'completed' &&
        j.result !== null
    )
    return (job?.result as TranscriptionResult | null) ?? null
  }, [jobs, targetAssetId])

  const audioResult = useMemo(
    () => (latestAudioJob?.result as AudioAnalysisResult | null) ?? null,
    [latestAudioJob]
  )

  const handleAnalyze = async (): Promise<void> => {
    if (!project || !selectedAsset) {
      setError('Select an imported video or audio asset first.')
      return
    }
    if (audioStreams.length === 0) {
      setError('Selected media has no audio stream to analyze.')
      return
    }
    setIsSubmitting(true)
    setError(null)
    try {
      const res = await bridge.analysis.submitJob({
        projectId: project.id,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        analysisType: 'audio_analysis',
        settings: {
          audioStreamIndex,
          noiseThresholdDb: Number(noiseThresholdDb),
          minSilenceDurationMs: Math.max(50, Math.round(Number(minSilenceDurationMs) || 500)),
          detectLowVolume,
          lowVolumeThresholdDb: Number(lowVolumeThresholdDb),
          minLowVolumeDurationMs: Math.max(200, Math.round(Number(minLowVolumeDurationMs) || 2000))
        }
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      onJobAdded(res.data.job)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start audio analysis.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSeek = (startUs: number): void => {
    if (!selectedAsset || selectedAsset.mediaType !== 'video') return
    useTimelineStore.getState().clearClipSelection()
    useTimelineStore.getState().setPreviewMode('source')
    useMediaStore.getState().selectAsset(selectedAsset.id)
    useMediaStore.getState().requestPreviewSeek(selectedAsset.id, startUs)
    onJumpAndClose()
  }

  const findNearbyContext = (startUs: number, endUs: number): string[] => {
    const hints: string[] = []
    if (sceneResult) {
      const hasCut = sceneResult.scenes.some(
        (s) =>
          (s.startUs >= startUs - 500_000 && s.startUs <= endUs + 500_000) ||
          (s.endUs >= startUs - 500_000 && s.endUs <= endUs + 500_000)
      )
      if (hasCut) hints.push('Near scene boundary')
    }
    if (transcriptResult) {
      const seg = transcriptResult.segments.find(
        (s) => s.startUs >= endUs - 300_000 && s.startUs <= endUs + 1_500_000
      )
      if (seg) {
        const snippet = seg.text.length > 36 ? `${seg.text.slice(0, 36)}…` : seg.text
        hints.push(`Before: "${snippet}"`)
      }
    }
    return hints
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Configuration Card */}
      <div className="space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#eef1f6]">
            <AudioLines className="h-4 w-4 text-[#6384f5]" />
            Silence Detection &amp; Audio Intelligence (FFmpeg)
          </div>
          <Badge tone="neutral" className="text-[10px]">
            Analysis only · No auto-cuts
          </Badge>
        </div>

        {!project || mediaAssets.length === 0 ? (
          <p className="text-[12px] text-[#7c8698]">
            Import a video or audio file into the active project to analyze silence and loudness.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-2.5">
              <label className="min-w-[200px] flex-1 space-y-1 text-[11px] text-[#98a2b3]">
                <span>Media Asset</span>
                <select
                  value={targetAssetId}
                  onChange={(e) => setTargetAssetId(e.target.value)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6]"
                >
                  {mediaAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {getMediaFileName(asset.path)} ({asset.mediaType} · {formatDurationUs(asset.durationUs)})
                    </option>
                  ))}
                </select>
              </label>

              <label className="w-44 space-y-1 text-[11px] text-[#98a2b3]">
                <span>Audio Stream</span>
                <select
                  value={audioStreamIndex}
                  disabled={isLoadingStreams || audioStreams.length === 0}
                  onChange={(e) => setAudioStreamIndex(Number(e.target.value))}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[12px] text-[#eef1f6] disabled:opacity-50"
                >
                  {audioStreams.length === 0 ? (
                    <option value={0}>
                      {isLoadingStreams ? 'Checking…' : 'No audio stream'}
                    </option>
                  ) : (
                    audioStreams.map((stream) => (
                      <option key={stream.audioIndex} value={stream.audioIndex}>
                        Track {stream.audioIndex + 1}
                        {stream.language ? ` (${stream.language})` : ''}
                        {stream.codecName ? ` · ${stream.codecName}` : ''}
                      </option>
                    ))
                  )}
                </select>
              </label>

              {activeJob ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onCancelJob(activeJob.jobId)}
                  className="border-red-500/40 bg-red-500/15 text-red-100 hover:bg-red-500/25"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleAnalyze()}
                  disabled={isSubmitting || audioStreams.length === 0}
                >
                  {isSubmitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Analyze Audio
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Silence Threshold (dB)</span>
                <input
                  type="number"
                  min={-90}
                  max={-5}
                  step={1}
                  value={noiseThresholdDb}
                  onChange={(e) => setNoiseThresholdDb(Number(e.target.value))}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                />
              </label>

              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Min Silence (ms)</span>
                <input
                  type="number"
                  min={50}
                  max={30000}
                  step={50}
                  value={minSilenceDurationMs}
                  onChange={(e) => setMinSilenceDurationMs(Number(e.target.value))}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6]"
                />
              </label>

              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Low-Vol Threshold (dB)</span>
                <input
                  type="number"
                  min={-80}
                  max={-5}
                  step={1}
                  disabled={!detectLowVolume}
                  value={lowVolumeThresholdDb}
                  onChange={(e) => setLowVolumeThresholdDb(Number(e.target.value))}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6] disabled:opacity-45"
                />
              </label>

              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Min Low-Vol (ms)</span>
                <input
                  type="number"
                  min={200}
                  max={60000}
                  step={100}
                  disabled={!detectLowVolume}
                  value={minLowVolumeDurationMs}
                  onChange={(e) => setMinLowVolumeDurationMs(Number(e.target.value))}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 font-mono text-[12px] text-[#eef1f6] disabled:opacity-45"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8c96a7]">
              <label className="inline-flex items-center gap-2 text-[#cfd6e3]">
                <input
                  type="checkbox"
                  checked={detectLowVolume}
                  onChange={(e) => setDetectLowVolume(e.target.checked)}
                  className="accent-[#6384f5]"
                />
                Also detect long low-volume regions
              </label>
              <span className="text-[10.5px] text-[#6e788a]">
                Lower thresholds (e.g. -45 dB) avoid flagging quiet speech; raise (e.g. -28 dB) for
                noisy rooms.
              </span>
            </div>
          </>
        )}

        {activeJob && (
          <div className="space-y-1.5 rounded-md border border-[#6384f5]/30 bg-[#6384f5]/[0.08] p-3">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="flex items-center gap-2 font-medium text-[#eef1f6]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8da7ff]" />
                {activeJob.stage ?? activeJob.status}
              </span>
              <span className="font-mono text-[#b3c4ff]">{activeJob.progress.toFixed(1)}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                style={{ width: `${Math.min(100, Math.max(0, activeJob.progress))}%` }}
                className="h-full bg-[#6384f5] transition-[width] duration-150"
              />
            </div>
            <p className="text-[10.5px] text-[#9fb3ff]">{activeJob.message ?? 'Scanning audio…'}</p>
          </div>
        )}
      </div>

      {/* Results View */}
      {audioResult && latestAudioJob && (
        <div className="space-y-3">
          {/* Audio Measurements Summary */}
          <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-[#6384f5]" />
                <h3 className="text-[12.5px] font-semibold text-[#eef1f6]">
                  Audio Measurements (Stream #{audioResult.audioStreamIndex + 1})
                </h3>
                {latestAudioJob.fromCache && (
                  <Badge tone="success" className="text-[10px]">
                    Cached
                  </Badge>
                )}
              </div>
              <Badge tone={audioResult.metrics.clippingDetected ? 'warning' : 'success'} className="text-[10px]">
                {audioResult.metrics.clippingDetected ? (
                  <>
                    <AlertTriangle className="h-3 w-3" />
                    Clipping detected
                  </>
                ) : (
                  'No clipping'
                )}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: 'Integrated (I)', val: formatMetric(audioResult.metrics.integratedLufs, 'LUFS') },
                { label: 'Loudness Range', val: formatMetric(audioResult.metrics.loudnessRangeLu, 'LU') },
                { label: 'True Peak', val: formatMetric(audioResult.metrics.truePeakDb, 'dBFS') },
                { label: 'Sample Peak', val: formatMetric(audioResult.metrics.samplePeakDb, 'dBFS') },
                { label: 'RMS Level', val: formatMetric(audioResult.metrics.rmsLevelDb, 'dBFS') },
                { label: 'Crest Factor', val: formatMetric(audioResult.metrics.crestFactorDb, 'dB') }
              ].map((item) => (
                <div key={item.label} className="rounded-md border border-white/[0.06] bg-[#090b0f] px-2.5 py-2">
                  <div className="text-[9.5px] text-[#6e788a]">{item.label}</div>
                  <div className="mt-0.5 font-mono text-[12px] font-medium text-[#eef1f6]">
                    {item.val}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-3 font-mono text-[10.5px] text-[#8c96a7]">
              <span>Codec: {audioResult.codecName ?? 'N/A'}</span>
              <span>Rate: {audioResult.sampleRate ? `${audioResult.sampleRate} Hz` : 'N/A'}</span>
              <span>Channels: {audioResult.channels ?? 'N/A'}</span>
              <span>Silence total: {formatTranscriptTimestamp(audioResult.totalSilenceDurationUs)}</span>
              {audioResult.metrics.clippedSampleCount !== null && (
                <span>Clipped samples: {audioResult.metrics.clippedSampleCount}</span>
              )}
            </div>

            {audioResult.notes.length > 0 && (
              <p className="text-[10.5px] text-[#7c8698]">{audioResult.notes.join(' ')}</p>
            )}
          </div>

          {/* Visual Silence Distribution Bar */}
          {audioResult.durationUs > 0 && (
            <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
              <div className="flex justify-between text-[10.5px] text-[#8c96a7]">
                <span>Silence &amp; Low-Volume Map</span>
                <span className="font-mono">
                  {audioResult.silenceIntervals.length} silence · {audioResult.lowVolumeIntervals.length} low-vol
                </span>
              </div>
              <div className="relative h-6 w-full overflow-hidden rounded bg-[#141923]">
                {audioResult.lowVolumeIntervals.map((iv) => (
                  <button
                    key={iv.intervalId}
                    type="button"
                    title={`Low volume ${formatTranscriptTimestamp(iv.startUs)} → ${formatTranscriptTimestamp(iv.endUs)}`}
                    onClick={() => handleSeek(iv.startUs)}
                    style={{
                      left: `${(iv.startUs / audioResult.durationUs) * 100}%`,
                      width: `${Math.max(0.5, (iv.durationUs / audioResult.durationUs) * 100)}%`
                    }}
                    className="absolute inset-y-0 bg-amber-400/35 hover:bg-amber-400/60"
                  />
                ))}
                {audioResult.silenceIntervals.map((iv) => (
                  <button
                    key={iv.intervalId}
                    type="button"
                    title={`Silence ${formatTranscriptTimestamp(iv.startUs)} → ${formatTranscriptTimestamp(iv.endUs)}`}
                    onClick={() => handleSeek(iv.startUs)}
                    style={{
                      left: `${(iv.startUs / audioResult.durationUs) * 100}%`,
                      width: `${Math.max(0.5, (iv.durationUs / audioResult.durationUs) * 100)}%`
                    }}
                    className="absolute inset-y-0 bg-[#6384f5]/75 hover:bg-[#8da7ff]"
                  />
                ))}
              </div>
              <div className="flex gap-4 text-[10px] text-[#7c8698]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-[#6384f5]/80" /> Silence ({audioResult.noiseThresholdDb} dB)
                </span>
                {audioResult.lowVolumeThresholdDb !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm bg-amber-400/50" /> Low volume ({audioResult.lowVolumeThresholdDb} dB)
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Silence Intervals List */}
          <div className="space-y-2 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
            <h3 className="text-[12px] font-semibold text-[#eef1f6]">
              Silence Intervals ({audioResult.silenceIntervals.length})
            </h3>
            {audioResult.silenceIntervals.length === 0 ? (
              <p className="text-[11.5px] text-[#6e788a]">
                No silence intervals detected with current threshold ({audioResult.noiseThresholdDb} dB, min {audioResult.minSilenceDurationMs} ms).
              </p>
            ) : (
              <div className="max-h-56 divide-y divide-white/[0.05] overflow-y-auto rounded-md border border-white/[0.06] bg-[#090b0f]">
                {audioResult.silenceIntervals.map((iv) => {
                  const hints = findNearbyContext(iv.startUs, iv.endUs)
                  return (
                    <button
                      key={iv.intervalId}
                      type="button"
                      onClick={() => handleSeek(iv.startUs)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[11.5px] hover:bg-white/[0.04]"
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-[#eef1f6]">
                          {formatTranscriptTimestamp(iv.startUs)} → {formatTranscriptTimestamp(iv.endUs)}
                        </span>
                        {hints.length > 0 && (
                          <p className="mt-0.5 truncate text-[10px] text-[#8c96a7]">
                            {hints.join(' · ')}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px]">
                        <span className="text-[#9fb3ff]">
                          {(iv.durationUs / 1_000_000).toFixed(2)}s
                        </span>
                        {selectedAsset?.mediaType === 'video' && (
                          <span className="text-[#6e788a]">Seek</span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
