import { chooseInstalledWhisperModel } from '@shared/analysis'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  HardDrive,
  Loader2,
  Mic,
  Play,
  Search,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  isActiveJobState,
  type AnalysisJob,
  type AudioStreamInfo,
  type ModelDownloadProgress,
  type ModelStatus,
  type TranscriptionLanguage,
  type TranscriptionResult,
  type WhisperModelSize,
  type WorkerStatus
} from '@shared/analysis'
import type { Project } from '@shared/project'
import { formatDurationUs, formatFileSize, getMediaFileName } from '@shared/media'
import { formatTranscriptTimestamp, searchTranscriptSegments } from '@shared/transcript'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface TranscriptPanelProps {
  project: Project | null
  initialAssetId: string
  jobs: AnalysisJob[]
  worker: WorkerStatus | null
  onJobAdded: (job: AnalysisJob) => void
  onCancelJob: (jobId: string) => void
  onJumpAndClose: () => void
}

function renderHighlightedText(
  text: string,
  ranges: Array<{ start: number; end: number }> | undefined
) {
  if (!ranges || ranges.length === 0) return text
  const parts: Array<React.ReactNode> = []
  let cursor = 0
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i]!
    if (r.start > cursor) {
      parts.push(text.slice(cursor, r.start))
    }
    parts.push(
      <mark key={i} className="rounded bg-[#C4F135]/35 px-0.5 text-white">
        {text.slice(r.start, r.end)}
      </mark>
    )
    cursor = r.end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

export function TranscriptPanel({
  project,
  initialAssetId,
  jobs,
  worker,
  onJobAdded,
  onCancelJob,
  onJumpAndClose
}: TranscriptPanelProps) {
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

  const [modelsDir, setModelsDir] = useState('')
  const [models, setModels] = useState<ModelStatus[]>([])
  const [downloadProgress, setDownloadProgress] = useState<ModelDownloadProgress | null>(null)
  const [isDownloadingModel, setIsDownloadingModel] = useState(false)

  const [modelSize, setModelSize] = useState<WhisperModelSize>('base')
  const [language, setLanguage] = useState<TranscriptionLanguage>('auto')
  const [device, setDevice] = useState<'auto' | 'cpu' | 'cuda'>('auto')
  const [wordTimestamps, setWordTimestamps] = useState(false)
  const [vadFilter, setVadFilter] = useState(true)

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showModels, setShowModels] = useState(false)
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

  const loadModels = useCallback(async (): Promise<void> => {
    const res = await bridge.analysis.listModels()
    if (res.ok) {
      setModelsDir(res.data.modelsDir)
      setModels(res.data.models)
      setModelSize((current) => res.data.models.some((model) => model.modelSize === current && model.installed && model.valid)
        ? current : chooseInstalledWhisperModel(res.data.models) ?? current)
    }
  }, [])

  useEffect(() => {
    void loadModels()
  }, [loadModels])

  // Subscribe to explicit model download progress events.
  useEffect(() => {
    return bridge.analysis.onModelDownloadProgress((evt) => {
      setDownloadProgress(evt)
      if (evt.status === 'completed' || evt.status === 'cancelled' || evt.status === 'failed') {
        setIsDownloadingModel(false)
        void loadModels()
      }
    })
  }, [loadModels])

  // Enumerate actual audio streams for the selected video/audio asset.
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
        if (cancelled) return
        if (res.ok) setAudioStreams(res.data.streams)
        else setAudioStreams([])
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
          j.analysisType === 'transcription' &&
          j.assetId === targetAssetId &&
          isActiveJobState(j.status)
      ) ?? null,
    [jobs, targetAssetId]
  )

  const latestCompletedJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.analysisType === 'transcription' &&
          j.assetId === targetAssetId &&
          j.status === 'completed' &&
          j.result !== null
      ) ?? null,
    [jobs, targetAssetId]
  )

  const txResult = useMemo(
    () => (latestCompletedJob?.result as TranscriptionResult | null) ?? null,
    [latestCompletedJob]
  )

  const selectedModelStatus = useMemo(
    () => models.find((m) => m.modelSize === modelSize) ?? null,
    [models, modelSize]
  )

  const searchResult = useMemo(
    () => (txResult ? searchTranscriptSegments(txResult.segments, searchQuery) : null),
    [txResult, searchQuery]
  )

  const rangesBySegId = useMemo(() => {
    const map = new Map<string, Array<{ start: number; end: number }>>()
    if (searchResult) {
      for (const m of searchResult.matches) {
        map.set(m.segmentId, m.ranges)
      }
    }
    return map
  }, [searchResult])

  const visibleSegments = useMemo(() => {
    if (!txResult) return []
    if (!searchQuery.trim() || !searchResult) return txResult.segments
    return txResult.segments.filter((s) => searchResult.matchedIds.has(s.segmentId))
  }, [txResult, searchQuery, searchResult])

  const handleDownloadModel = async (size: WhisperModelSize): Promise<void> => {
    setError(null)
    setIsDownloadingModel(true)
    try {
      const res = await bridge.analysis.downloadModel({ modelSize: size })
      if (!res.ok) {
        setError(res.error.message)
      }
      await loadModels()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model download failed.')
    } finally {
      setIsDownloadingModel(false)
    }
  }

  const handleCancelDownload = async (): Promise<void> => {
    await bridge.analysis.cancelModelDownload()
  }

  const handleDeleteModel = async (size: WhisperModelSize): Promise<void> => {
    setError(null)
    const res = await bridge.analysis.deleteModel({ modelSize: size })
    if (!res.ok) setError(res.error.message)
    await loadModels()
  }

  const handleStartTranscription = async (): Promise<void> => {
    if (!project || !selectedAsset) {
      setError('Select an imported video or audio asset to transcribe.')
      return
    }
    if (audioStreams.length === 0) {
      setError('The selected media file has no audio stream to transcribe.')
      return
    }
    if (!selectedModelStatus?.valid) {
      setShowModels(true)
      setError(
        `Whisper model "${modelSize}" is not installed yet. Download it below before transcribing.`
      )
      return
    }

    setIsSubmitting(true)
    setError(null)
    try {
      const res = await bridge.analysis.submitJob({
        projectId: project.id,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        analysisType: 'transcription',
        settings: {
          modelSize,
          language,
          audioStreamIndex,
          device,
          computeType: 'auto',
          wordTimestamps,
          vadFilter
        }
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      onJobAdded(res.data.job)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start transcription.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSegmentClick = (segId: string, startUs: number): void => {
    setSelectedSegmentId(segId)
    if (selectedAsset?.mediaType === 'video') {
      useTimelineStore.getState().clearClipSelection()
      useTimelineStore.getState().setPreviewMode('source')
      useMediaStore.getState().selectAsset(selectedAsset.id)
      useMediaStore.getState().requestPreviewSeek(selectedAsset.id, startUs)
      onJumpAndClose()
    }
  }

  const handleCopyText = async (key: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(key)
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1500)
    } catch {
      setError('Unable to copy text to clipboard.')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Transcription Controls */}
      <div className="space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#eef1f6]">
            <Mic className="h-4 w-4 text-[#C4F135]" />
            Local Speech Transcription (faster-whisper)
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowModels((v) => !v)}
            >
              <HardDrive className="h-3.5 w-3.5" />
              Models ({models.filter((m) => m.valid).length}/{models.length})
            </Button>
            <Badge
              tone={worker?.deviceInfo?.cudaAvailable ? 'success' : 'neutral'}
              className="text-[10px]"
            >
              {worker?.deviceInfo?.cudaAvailable ? 'CUDA Ready' : 'CPU Fallback'}
            </Badge>
          </div>
        </div>

        {!project || mediaAssets.length === 0 ? (
          <p className="text-[12px] text-[#7c8698]">
            Import a video or audio file into the active project to transcribe speech locally.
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
                  onClick={() => void handleStartTranscription()}
                  disabled={isSubmitting || audioStreams.length === 0}
                >
                  {isSubmitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Transcribe
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Model Size</span>
                <select
                  value={modelSize}
                  onChange={(e) => setModelSize(e.target.value as WhisperModelSize)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[12px] text-[#eef1f6]"
                >
                  {models.map((m) => (
                    <option key={m.modelSize} value={m.modelSize}>
                      {m.modelSize} (~{m.approxSizeMb} MB){m.valid ? ' ✓' : ' — not downloaded'}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Language</span>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as TranscriptionLanguage)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[12px] text-[#eef1f6]"
                >
                  <option value="auto">Auto-detect (incl. Hinglish)</option>
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                </select>
              </label>

              <label className="space-y-1 text-[10.5px] text-[#8c96a7]">
                <span>Device</span>
                <select
                  value={device}
                  onChange={(e) => setDevice(e.target.value as 'auto' | 'cpu' | 'cuda')}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[12px] text-[#eef1f6]"
                >
                  <option value="auto">Auto (CUDA w/ CPU fallback)</option>
                  <option value="cpu">CPU (int8)</option>
                  <option value="cuda">CUDA GPU</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap gap-4 text-[11.5px] text-[#cfd6e3]">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={vadFilter}
                  onChange={(e) => setVadFilter(e.target.checked)}
                  className="accent-[#C4F135]"
                />
                Voice activity filter (reduces silent hallucinations)
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wordTimestamps}
                  onChange={(e) => setWordTimestamps(e.target.checked)}
                  className="accent-[#C4F135]"
                />
                Word-level timestamps
              </label>
            </div>

            <p className="text-[10.5px] text-[#6e788a]">
              Full media duration is processed in bounded 10-minute audio chunks. Multilingual
              models support Hindi and English; mixed Hinglish accuracy varies by model size and
              audio clarity.
            </p>
          </>
        )}

        {/* Active Job Progress */}
        {activeJob && (
          <div className="space-y-1.5 rounded-md border border-[#C4F135]/30 bg-[#C4F135]/[0.08] p-3">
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
                className="h-full bg-[#C4F135] transition-[width] duration-150"
              />
            </div>
            <p className="text-[10.5px] text-[#D9FA7A]">{activeJob.message ?? 'Processing…'}</p>
          </div>
        )}
      </div>

      {/* Explicit User-Controlled Model Manager */}
      {showModels && (
        <div className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[12.5px] font-semibold text-[#eef1f6]">
                Whisper Model Manager (Local Only)
              </h3>
              <p className="break-all font-mono text-[10px] text-[#6e788a]">
                Storage: {modelsDir || 'userData/models/whisper'}
              </p>
            </div>
            {isDownloadingModel && (
              <Button variant="ghost" size="sm" onClick={() => void handleCancelDownload()}>
                <XCircle className="h-3.5 w-3.5" />
                Cancel Download
              </Button>
            )}
          </div>

          {downloadProgress &&
            (downloadProgress.status === 'downloading' ||
              downloadProgress.status === 'validating') && (
              <div className="space-y-1 rounded border border-[#C4F135]/30 bg-[#C4F135]/[0.07] p-2.5 text-[11px]">
                <div className="flex justify-between font-mono text-[#b3c4ff]">
                  <span>
                    {downloadProgress.status === 'validating'
                      ? `Validating ${downloadProgress.modelSize}…`
                      : `Downloading ${downloadProgress.modelSize}…`}
                  </span>
                  <span>{downloadProgress.percent.toFixed(1)}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    style={{ width: `${Math.min(100, downloadProgress.percent)}%` }}
                    className="h-full bg-[#C4F135]"
                  />
                </div>
                <p className="text-[10px] text-[#98a2b3]">{downloadProgress.message}</p>
              </div>
            )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {models.map((m) => (
              <div
                key={m.modelSize}
                className="flex flex-col justify-between gap-2 rounded-md border border-white/[0.07] bg-[#090b0f] p-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#eef1f6]">{m.label}</span>
                    <Badge tone={m.valid ? 'success' : 'neutral'} className="text-[9.5px]">
                      {m.valid ? 'Installed' : m.installed ? 'Invalid' : 'Not installed'}
                    </Badge>
                  </div>
                  <p className="font-mono text-[10px] text-[#8c96a7]">
                    ~{m.approxSizeMb} MB · {m.approxRamGb} GB RAM / {m.approxVramGb} GB VRAM
                    {m.diskSizeBytes ? ` · On disk: ${formatFileSize(m.diskSizeBytes)}` : ''}
                  </p>
                  <p className="text-[10.5px] text-[#6e788a] leading-snug">{m.note}</p>
                </div>

                <div className="flex items-center gap-1.5">
                  {!m.valid ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isDownloadingModel}
                      onClick={() => void handleDownloadModel(m.modelSize)}
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isDownloadingModel}
                      onClick={() => void handleDeleteModel(m.modelSize)}
                      className="text-red-300 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Searchable Transcript Viewer */}
      {txResult && latestCompletedJob && (
        <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[12.5px] font-semibold text-[#eef1f6]">
                Transcript ({txResult.segments.length} segments)
              </h3>
              {txResult.detectedLanguage && (
                <Badge tone="accent" className="text-[10px] uppercase">
                  {txResult.detectedLanguage}
                  {txResult.languageProbability !== null && txResult.requestedLanguage === 'auto'
                    ? ` ${(txResult.languageProbability * 100).toFixed(0)}%`
                    : ''}
                </Badge>
              )}
              <Badge tone="neutral" className="text-[10px]">
                {txResult.modelSize} · {txResult.actualDevice.toUpperCase()} ({txResult.actualComputeType})
              </Badge>
              {latestCompletedJob.fromCache && (
                <Badge tone="success" className="text-[10px]">
                  Cached
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {selectedSegmentId && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const seg = txResult.segments.find((s) => s.segmentId === selectedSegmentId)
                    if (seg) void handleCopyText(seg.segmentId, seg.text)
                  }}
                >
                  {copiedId === selectedSegmentId ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy Selected
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void handleCopyText(
                    '__all__',
                    txResult.segments
                      .map((s) => `[${formatTranscriptTimestamp(s.startUs)}] ${s.text}`)
                      .join('\n')
                  )
                }
              >
                {copiedId === '__all__' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy All
              </Button>
            </div>
          </div>

          {txResult.fallbackReason && (
            <div className="rounded border border-amber-500/25 bg-amber-500/[0.08] px-3 py-1.5 text-[11px] text-amber-200">
              {txResult.fallbackReason}
            </div>
          )}

          {txResult.warning && (
            <div className="rounded border border-amber-500/25 bg-amber-500/[0.08] px-3 py-1.5 text-[11px] text-amber-200">
              {txResult.warning}
            </div>
          )}

          {/* Search Bar */}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6e788a]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search words or phrases in transcript…"
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] pr-20 pl-8 text-[12px] text-[#eef1f6] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none"
            />
            {searchQuery.trim() && searchResult && (
              <span className="absolute top-1/2 right-2.5 -translate-y-1/2 font-mono text-[10px] text-[#D9FA7A]">
                {searchResult.totalHits} hit{searchResult.totalHits === 1 ? '' : 's'}
              </span>
            )}
          </div>

          {/* Segment List */}
          {visibleSegments.length === 0 ? (
            <p className="py-4 text-center text-[11.5px] text-[#6e788a]">
              {searchQuery.trim()
                ? 'No transcript segments match your search.'
                : 'No speech segments were detected.'}
            </p>
          ) : (
            <div className="max-h-72 divide-y divide-white/[0.05] overflow-y-auto rounded-md border border-white/[0.06] bg-[#090b0f]">
              {visibleSegments.map((seg) => {
                const isSelected = selectedSegmentId === seg.segmentId
                return (
                  <button
                    key={seg.segmentId}
                    type="button"
                    onClick={() => handleSegmentClick(seg.segmentId, seg.startUs)}
                    className={`flex w-full items-start gap-3 px-3 py-2 text-left transition-colors ${
                      isSelected ? 'bg-[#C4F135]/20' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="shrink-0 pt-0.5 font-mono text-[10.5px] text-[#8da7ff]">
                      {formatTranscriptTimestamp(seg.startUs)}
                    </span>
                    <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-[#e6eaf2]">
                      {renderHighlightedText(seg.text, rangesBySegId.get(seg.segmentId))}
                    </span>
                    {selectedAsset?.mediaType === 'video' && (
                      <span className="shrink-0 pt-0.5 text-[10px] text-[#6e788a]">Seek</span>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {selectedAsset?.mediaType === 'audio' && (
            <p className="text-[10.5px] text-[#6e788a]">
              Tip: Source preview monitor plays video files only in M4; audio transcript segments
              can be selected, searched, and copied here.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
