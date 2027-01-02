import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FolderOpen,
  Loader2,
  X,
  XCircle
} from 'lucide-react'
import { formatFrameRate, type Project } from '@shared/project'
import {
  EXPORT_AUDIO_BITRATES_KBPS,
  EXPORT_QUALITY_PRESETS,
  QUALITY_PRESET_CONFIG,
  resolveFpsProfile,
  resolveResolutionProfile,
  type ExportFpsProfile,
  type ExportQualityPreset,
  type ExportResolutionProfile
} from '@shared/export'
import { formatFileSize } from '@shared/media'
import { formatTimelineTimecode, getProjectTimelineDurationUs } from '@shared/timeline'
import type { ExportCompletedEvent, ExportProgressEvent } from '@shared/schemas'
import { bridge } from '../../lib/bridge'
import { makeStudioExportRequest } from '../../lib/studioGeneration'
import { useProjectStore } from '../../store/projectStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface ExportDialogProps {
  isOpen: boolean
  project: Project | null
  onClose: () => void
  autoOutputPath?: string
  onBusyChange?: (busy: boolean) => void
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

export function ExportDialog({ isOpen, project, onClose, autoOutputPath, onBusyChange }: ExportDialogProps) {
  const [outputPath, setOutputPath] = useState('')
  const [confirmedOverwritePath, setConfirmedOverwritePath] = useState<string | null>(null)
  const [needsOverwriteConfirm, setNeedsOverwriteConfirm] = useState(false)
  const [resProfile, setResProfile] = useState<ExportResolutionProfile>('project')
  const [fpsProfile, setFpsProfile] = useState<ExportFpsProfile>('project')
  const [quality, setQuality] = useState<ExportQualityPreset>('balanced')
  const [audioBitrateKbps, setAudioBitrateKbps] = useState<number>(192)
  const [preferNvenc, setPreferNvenc] = useState(true)
  const [normalizeLoudness, setNormalizeLoudness] = useState(false)

  const [capabilities, setCapabilities] = useState<{
    ffmpegAvailable: boolean
    libx264: boolean
    h264Nvenc?: boolean
    aac: boolean
  } | null>(null)
  const [isCheckingCaps, setIsCheckingCaps] = useState(false)

  const activeTextOverlayCount = useProjectStore(
    (s) => s.textOverlays.filter((o) => o.enabled && o.endUs > o.startUs).length
  )

  const [isStarting, setIsStarting] = useState(false)
  const startingRef = useRef(false)
  const earlyProgress = useRef(new Map<string, ExportProgressEvent>())
  const earlyCompletion = useRef(new Map<string, ExportCompletedEvent>())
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const activeTaskIdRef = useRef<string | null>(null)
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null)
  const [completion, setCompletion] = useState<ExportCompletedEvent | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [isCanceling, setIsCanceling] = useState(false)
  const [showLog, setShowLog] = useState(false)

  const totalDurationUs = useMemo(
    () => (project ? getProjectTimelineDurationUs(project.tracks) : 0),
    [project]
  )

  const resolvedRes = useMemo(
    () =>
      project
        ? resolveResolutionProfile(resProfile, project.settings.width, project.settings.height)
        : { width: 1920, height: 1080 },
    [project, resProfile]
  )

  const resolvedFps = useMemo(
    () =>
      project
        ? resolveFpsProfile(fpsProfile, project.settings.fpsNumerator, project.settings.fpsDenominator)
        : { fpsNumerator: 30, fpsDenominator: 1 },
    [project, fpsProfile]
  )

  useEffect(() => {
    onBusyChange?.(isOpen && (isStarting || activeTaskId !== null || Boolean(autoOutputPath && isCheckingCaps)))
    return () => onBusyChange?.(false)
  }, [isOpen, isStarting, activeTaskId, isCheckingCaps, autoOutputPath, onBusyChange])

  // Check real FFmpeg encoder support whenever the dialog opens.
  useEffect(() => {
    if (!isOpen) return
    setFormError(null)
    setNeedsOverwriteConfirm(false)
    setShowLog(false)
    if (!activeTaskIdRef.current) {
      setCompletion(null)
      setProgress(null)
      setConfirmedOverwritePath(null)
    }
    let disposed = false
    setIsCheckingCaps(true)
    if (autoOutputPath) {
      setOutputPath(autoOutputPath)
      setResProfile('project')
      setFpsProfile('project')
      setQuality('balanced')
      setAudioBitrateKbps(192)
      setPreferNvenc(true)
      setNormalizeLoudness(true)
    }
    void bridge.export
      .checkCapabilities()
      .then((res) => {
        if (disposed) return
        if (res.ok) {
          setCapabilities(res.data)
          if (autoOutputPath) void handleStartExport(false, { path: autoOutputPath, caps: res.data })
        } else {
          setCapabilities({ ffmpegAvailable: false, libx264: false, aac: false })
          if (autoOutputPath) setFormError(res.error.message)
        }
      })
      .catch(() => {
        if (!disposed) {
          setCapabilities({ ffmpegAvailable: false, libx264: false, aac: false })
          if (autoOutputPath) setFormError('Could not check FFmpeg. Your generated edit is still available.')
        }
      })
      .finally(() => { if (!disposed) setIsCheckingCaps(false) })
    return () => { disposed = true }
  }, [isOpen, autoOutputPath])

  // Subscribe once to real FFmpeg progress & completion events from main process.
  useEffect(() => {
    const unsubProgress = bridge.export.onProgress((event) => {
      const currentTaskId = activeTaskIdRef.current
      if (!currentTaskId && startingRef.current) earlyProgress.current.set(event.taskId, event)
      if (currentTaskId !== event.taskId) return
      setProgress(event)
    })
    const unsubCompleted = bridge.export.onCompleted((event) => {
      const currentTaskId = activeTaskIdRef.current
      if (!currentTaskId && startingRef.current) earlyCompletion.current.set(event.taskId, event)
      if (currentTaskId !== event.taskId) return
      activeTaskIdRef.current = null
      setActiveTaskId(null)
      setIsCanceling(false)
      setCompletion(event)
      if (event.status === 'completed') {
        setConfirmedOverwritePath(null)
        setProgress((prev) =>
          prev
            ? { ...prev, status: 'completed', percent: 100, outTimeUs: prev.totalDurationUs }
            : prev
        )
      }
    })
    return () => {
      unsubProgress()
      unsubCompleted()
    }
  }, [])

  const isExporting = activeTaskId !== null || isStarting || Boolean(autoOutputPath && isCheckingCaps)
  const encodersReady = Boolean(
    capabilities?.ffmpegAvailable &&
      (capabilities.libx264 || capabilities.h264Nvenc) &&
      capabilities.aac
  )

  const handleBrowseOutput = async (): Promise<void> => {
    if (!project || isExporting) return
    setFormError(null)
    setNeedsOverwriteConfirm(false)
    try {
      const result = await bridge.export.pickOutputPath({
        defaultFileName: `${project.name}.mp4`
      })
      if (!result.ok) {
        setFormError(result.error.message)
        return
      }
      if (result.data.path) {
        setOutputPath(result.data.path)
        // Native OS Save dialog prompted for overwrite confirmation for this selection.
        setConfirmedOverwritePath(result.data.path)
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to open save dialog.')
    }
  }

  const handleStartExport = async (
    explicitOverwrite = false,
    automatic?: { path: string; caps: NonNullable<typeof capabilities> }
  ): Promise<void> => {
    if (!project || startingRef.current || activeTaskIdRef.current) return
    setFormError(null)
    setNeedsOverwriteConfirm(false)
    setCompletion(null)
    setProgress(null)
    setShowLog(false)

    if (totalDurationUs <= 0) {
      setFormError('Timeline is empty. Add at least one clip before exporting.')
      return
    }
    const trimmedPath = (automatic?.path ?? outputPath).trim()
    if (!trimmedPath) {
      setFormError('Choose an output file path (.mp4).')
      return
    }
    const caps = automatic?.caps ?? capabilities
    if (!caps?.ffmpegAvailable || !(caps.libx264 || caps.h264Nvenc) || !caps.aac) {
      setFormError('FFmpeg with H.264 (libx264 or NVENC) and AAC encoders is required for MP4 export.')
      return
    }

    // Automatic generation never overwrites another file without a fresh explicit confirmation.
    const overwriteConfirmed = !automatic && (explicitOverwrite || confirmedOverwritePath === trimmedPath)
    startingRef.current = true
    setIsStarting(true)
    earlyProgress.current.clear()
    earlyCompletion.current.clear()

    try {
      const { clipEffects, textOverlays } = useProjectStore.getState()
      const result = await bridge.export.start(automatic ? makeStudioExportRequest(project, trimmedPath, clipEffects, textOverlays, Boolean(caps.h264Nvenc)) : {
        project,
        settings: {
          outputPath: trimmedPath,
          width: resolvedRes.width,
          height: resolvedRes.height,
          fpsNumerator: resolvedFps.fpsNumerator,
          fpsDenominator: resolvedFps.fpsDenominator,
          quality,
          audioSampleRate: project.settings.audioSampleRate,
          audioBitrateKbps,
          overwriteConfirmed,
          ...(normalizeLoudness ? { normalizeLoudness: true } : {})
        },
        ...(Object.keys(clipEffects).length > 0 ? { clipEffectsByClipId: clipEffects } : {}),
        ...(textOverlays.length > 0 ? { textOverlays } : {}),
        preferNvenc: Boolean(preferNvenc && caps.h264Nvenc)
      })

      if (!result.ok) {
        if (result.error.code === 'FILE_EXISTS') {
          setNeedsOverwriteConfirm(true)
        }
        setFormError(result.error.message)
        return
      }

      const completed = earlyCompletion.current.get(result.data.taskId)
      if (completed) {
        setCompletion(completed)
        return
      }
      activeTaskIdRef.current = result.data.taskId
      setActiveTaskId(result.data.taskId)
      setProgress(earlyProgress.current.get(result.data.taskId) ?? {
        taskId: result.data.taskId,
        status: 'running',
        percent: 0,
        outTimeUs: 0,
        totalDurationUs: result.data.totalDurationUs,
        elapsedMs: 0,
        etaMs: null,
        speed: null
      })
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to start export.')
    } finally {
      startingRef.current = false
      setIsStarting(false)
      earlyProgress.current.clear()
      earlyCompletion.current.clear()
    }
  }

  const handleCancelExport = async (): Promise<void> => {
    if (!activeTaskId) return
    setIsCanceling(true)
    try {
      await bridge.export.cancel({ taskId: activeTaskId })
    } catch {
      setIsCanceling(false)
    }
  }

  if (!isOpen || !project) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-dialog-title"
    >
      <div className="rx-export-dialog flex max-h-[calc(100vh-32px)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#101319] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
          <div>
            <h2 id="export-dialog-title" className="text-[15px] font-semibold text-[#f4f6fa]">
              Export Video
            </h2>
            <p className="mt-0.5 text-[12px] text-[#8c96a7]">
              Renders the active timeline via FFmpeg (H.264 / AAC · MP4 · yuv420p).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            aria-label="Close export dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#8c96a7] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
          {/* Encoder capability status */}
          {!isCheckingCaps && capabilities && !encodersReady && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[12px] text-amber-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                {!capabilities.ffmpegAvailable
                  ? 'FFmpeg was not detected on PATH.'
                  : `Installed FFmpeg is missing required encoder(s): ${!capabilities.libx264 ? 'libx264 ' : ''}${!capabilities.aac ? 'aac' : ''}.`}
              </span>
            </div>
          )}

          {formError && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[12px] text-red-200">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{formError}</span>
              </div>
              {needsOverwriteConfirm && (
                <button
                  type="button"
                  onClick={() => void handleStartExport(true)}
                  className="shrink-0 rounded-md border border-red-400/40 bg-red-500/20 px-2.5 py-1 text-[11px] font-medium text-red-100 hover:bg-red-500/30"
                >
                  Overwrite &amp; Export
                </button>
              )}
            </div>
          )}

          {/* Output Path */}
          <div className="space-y-1.5">
            <label
              htmlFor="export-output-path"
              className="block text-[12px] font-medium text-[#cfd6e3]"
            >
              Output File
            </label>
            <div className="flex gap-2">
              <input
                id="export-output-path"
                type="text"
                value={outputPath}
                readOnly
                placeholder="Choose destination .mp4 file…"
                className="h-9 min-w-0 flex-1 rounded-lg border border-white/[0.1] bg-[#111214] px-3 font-mono text-[12px] text-[#e6eaf2] placeholder-[#586274]"
              />
              <Button
                variant="secondary"
                size="md"
                onClick={() => void handleBrowseOutput()}
                disabled={isExporting}
              >
                <FolderOpen className="h-4 w-4" />
                Browse
              </Button>
            </div>
          </div>

          {/* Profiles Grid */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-[11.5px] text-[#98a2b3]">
              <span>Resolution Profile</span>
              <select
                value={resProfile}
                disabled={isExporting}
                onChange={(e) => setResProfile(e.target.value as ExportResolutionProfile)}
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none disabled:opacity-50"
              >
                <option value="project">
                  Project ({project.settings.width}×{project.settings.height})
                </option>
                <option value="1080p">
                  1080p ({project.settings.height > project.settings.width ? '1080×1920' : '1920×1080'})
                </option>
                <option value="720p">
                  720p ({project.settings.height > project.settings.width ? '720×1280' : '1280×720'})
                </option>
              </select>
            </label>

            <label className="space-y-1 text-[11.5px] text-[#98a2b3]">
              <span>Frame Rate</span>
              <select
                value={fpsProfile}
                disabled={isExporting}
                onChange={(e) => setFpsProfile(e.target.value as ExportFpsProfile)}
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none disabled:opacity-50"
              >
                <option value="project">
                  Project ({formatFrameRate(project.settings.fpsNumerator, project.settings.fpsDenominator)})
                </option>
                <option value="30">30 fps</option>
                <option value="60">60 fps</option>
              </select>
            </label>

            <label className="space-y-1 text-[11.5px] text-[#98a2b3]">
              <span>Quality (H.264)</span>
              <select
                value={quality}
                disabled={isExporting}
                onChange={(e) => setQuality(e.target.value as ExportQualityPreset)}
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none disabled:opacity-50"
              >
                {EXPORT_QUALITY_PRESETS.map((key) => (
                  <option key={key} value={key}>
                    {QUALITY_PRESET_CONFIG[key].label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11.5px] text-[#98a2b3]">
              <span>Audio Bitrate (AAC)</span>
              <select
                value={audioBitrateKbps}
                disabled={isExporting}
                onChange={(e) => setAudioBitrateKbps(Number(e.target.value))}
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none disabled:opacity-50"
              >
                {EXPORT_AUDIO_BITRATES_KBPS.map((kbps) => (
                  <option key={kbps} value={kbps}>
                    {kbps} kbps · {project.settings.audioSampleRate} Hz
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Output Summary */}
          <div className="rounded-lg border border-white/[0.07] bg-[#0c0e13] px-3.5 py-2.5 text-[11.5px] text-[#98a2b3]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[#eef1f6]">
                {resolvedRes.width}×{resolvedRes.height} ·{' '}
                {formatFrameRate(resolvedFps.fpsNumerator, resolvedFps.fpsDenominator)} · MP4
              </span>
              <div className="flex items-center gap-2">
                {activeTextOverlayCount > 0 && (
                  <Badge tone="accent" className="text-[10px]">
                    {activeTextOverlayCount} text overlay{activeTextOverlayCount === 1 ? '' : 's'}
                  </Badge>
                )}
                <span className="font-mono text-[#c8cfdc]">
                  Duration {formatTimelineTimecode(totalDurationUs)}
                </span>
              </div>
            </div>
            <div className="mt-2 flex flex-col gap-1.5 border-t border-white/[0.05] pt-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#cfd6e3]">
                <input
                  type="checkbox"
                  checked={Boolean(preferNvenc && capabilities?.h264Nvenc)}
                  disabled={isExporting || !capabilities?.h264Nvenc}
                  onChange={(e) => setPreferNvenc(e.target.checked)}
                  className="accent-[#C4F135]"
                />
                <span>
                  Use GPU encoding (NVENC)
                  {capabilities?.h264Nvenc
                    ? ' — falls back to CPU libx264 automatically if unavailable'
                    : ' — not detected on this FFmpeg build'}
                </span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#cfd6e3]">
                <input
                  type="checkbox"
                  checked={normalizeLoudness}
                  disabled={isExporting}
                  onChange={(e) => setNormalizeLoudness(e.target.checked)}
                  className="accent-[#6384f5]"
                />
                <span>Normalize audio loudness (two-pass EBU R128, -14 LUFS)</span>
              </label>
            </div>
            <p className="mt-1 text-[10.5px] text-[#6e788a]">
              {QUALITY_PRESET_CONFIG[quality].description}. Top-most visible video track wins on
              overlap; unmuted audio tracks mix at unity gain.
            </p>
          </div>

          {/* Live FFmpeg Progress */}
          {progress && (isExporting || progress.status === 'verifying') && (
            <div className="space-y-2 rounded-lg border border-[#C4F135]/30 bg-[#C4F135]/[0.07] p-3.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="flex items-center gap-2 font-medium text-[#eef1f6]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8da7ff]" />
                  {progress.status === 'verifying'
                    ? 'Verifying output with FFprobe…'
                    : isCanceling
                      ? 'Cancelling export…'
                      : 'Rendering with FFmpeg…'}
                </span>
                <span className="font-mono text-[12px] tabular-nums text-[#b3c4ff]">
                  {progress.percent.toFixed(1)}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
                  className="h-full bg-[#C4F135] transition-[width] duration-150"
                />
              </div>
              <div className="flex flex-wrap justify-between gap-2 font-mono text-[10.5px] text-[#98a2b3]">
                <span>
                  {formatTimelineTimecode(progress.outTimeUs)} /{' '}
                  {formatTimelineTimecode(progress.totalDurationUs)}
                </span>
                <span>
                  Elapsed {formatElapsed(progress.elapsedMs)}
                  {progress.speed ? ` · ${progress.speed}` : ''}
                  {progress.etaMs !== null ? ` · ETA ${formatElapsed(progress.etaMs)}` : ''}
                </span>
              </div>
            </div>
          )}

          {/* Completion Banner */}
          {completion && (
            <div
              className={`rounded-lg border p-3.5 text-[12px] ${
                completion.status === 'completed'
                  ? 'border-emerald-500/30 bg-emerald-500/[0.09] text-emerald-100'
                  : completion.status === 'cancelled'
                    ? 'border-amber-500/30 bg-amber-500/[0.09] text-amber-100'
                    : 'border-red-500/30 bg-red-500/[0.09] text-red-100'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  {completion.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : completion.status === 'cancelled' ? (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  )}
                  <div className="space-y-1">
                    <p className="font-medium">
                      {completion.status === 'completed'
                        ? 'Export completed and verified'
                        : completion.status === 'cancelled'
                          ? 'Export cancelled — partial output removed'
                          : 'Export failed'}
                    </p>
                    {completion.status === 'completed' && (
                      <div className="space-y-1.5">
                        <p className="break-all font-mono text-[11px] opacity-90">
                          {completion.outputPath} ·{' '}
                          {formatFileSize(completion.fileSizeBytes ?? undefined)} ·{' '}
                          {formatElapsed(completion.elapsedMs)}
                        </p>
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            void bridge.export.openOutputFolder({ filePath: completion.outputPath })
                          }}
                        >
                          <FolderOpen className="h-3 w-3" />
                          Open Output Folder
                        </Button>
                      </div>
                    )}
                    {completion.error && <p className="text-[11.5px] opacity-90">{completion.error}</p>}
                  </div>
                </div>
                <Badge
                  tone={
                    completion.status === 'completed'
                      ? 'success'
                      : completion.status === 'cancelled'
                        ? 'warning'
                        : 'neutral'
                  }
                  className="capitalize"
                >
                  {completion.status}
                </Badge>
              </div>
              {completion.diagnosticLog && (
                <div className="mt-2.5 border-t border-white/[0.1] pt-2">
                  <button
                    type="button"
                    onClick={() => setShowLog((v) => !v)}
                    className="text-[11px] underline opacity-85 hover:opacity-100"
                  >
                    {showLog ? 'Hide diagnostic log' : 'Show diagnostic log'}
                  </button>
                  {showLog && (
                    <pre className="mt-1.5 max-h-32 overflow-auto rounded bg-black/50 p-2 font-mono text-[10px] whitespace-pre-wrap text-[#dce2ec]">
                      {completion.diagnosticLog}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-[#0d1015] px-5 py-3.5">
          {isExporting ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCancelExport()}
              disabled={isCanceling || !activeTaskId}
              className="border-red-500/40 bg-red-500/15 text-red-100 hover:bg-red-500/25"
            >
              {!activeTaskId ? 'Preparing export…' : isCanceling ? 'Cancelling…' : 'Cancel Export'}
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" onClick={onClose}>
                Close
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleStartExport()}
                disabled={!encodersReady || totalDurationUs <= 0 || isCheckingCaps || !outputPath}
              >
                <Download className="h-3.5 w-3.5" />
                Start Export
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
