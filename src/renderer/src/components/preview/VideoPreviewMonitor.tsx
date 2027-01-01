import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  MonitorPlay,
  Music,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  Volume2,
  VolumeX
} from 'lucide-react'
import type { MediaAsset } from '@shared/project'
import { formatFrameRate } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import {
  DEFAULT_SEEK_STEP_SECONDS,
  PLAYBACK_SPEEDS,
  clampSeekSeconds,
  clampVolume,
  computeFrameStepSeconds,
  computeSeekRatio,
  computeSeekSecondsFromRatio,
  formatPreviewTime,
  isEditableElement,
  mapPreviewMediaError,
  microsecondsToSeconds,
  resolvePreviewActionForKey,
  type PlaybackSpeed
} from '@shared/preview'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { Badge } from '../ui/Badge'

interface VideoPreviewMonitorProps {
  asset: MediaAsset | null
  isMissing: boolean
}

export function VideoPreviewMonitor({ asset, isMissing }: VideoPreviewMonitorProps) {
  const containerRef = useRef<HTMLElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const seekBarRef = useRef<HTMLDivElement | null>(null)
  const seekFillRef = useRef<HTMLDivElement | null>(null)
  const seekThumbRef = useRef<HTMLDivElement | null>(null)
  const currentTimeTextRef = useRef<HTMLSpanElement | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const activeTokenRef = useRef<string | null>(null)
  const pendingSeekSecRef = useRef<number | null>(null)
  const isScrubbingRef = useRef(false)
  const lastKnownDurationRef = useRef(0)

  const [streamUrl, setStreamUrl] = useState<string | null>(null)
  const [isLoadingStream, setIsLoadingStream] = useState(false)
  const [isMetadataReady, setIsMetadataReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [durationSec, setDurationSec] = useState(0)
  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [retryCounter, setRetryCounter] = useState(0)

  const isVideoAsset = asset?.mediaType === 'video'
  const assetId = isVideoAsset ? asset.id : null
  const assetPath = isVideoAsset ? asset.path : null
  const assetDurationUs = isVideoAsset ? asset.durationUs : 0
  const assetFpsNum = isVideoAsset ? asset.fpsNumerator : undefined
  const assetFpsDen = isVideoAsset ? asset.fpsDenominator : undefined

  const frameStep = useMemo(
    () => computeFrameStepSeconds(assetFpsNum, assetFpsDen),
    [assetFpsNum, assetFpsDen]
  )

  const paintTimeUi = useCallback((currentSec: number, duration: number): void => {
    const ratio = computeSeekRatio(currentSec, duration)
    const percent = `${(ratio * 100).toFixed(4)}%`
    if (seekFillRef.current) {
      seekFillRef.current.style.width = percent
    }
    if (seekThumbRef.current) {
      seekThumbRef.current.style.left = percent
    }
    if (currentTimeTextRef.current) {
      currentTimeTextRef.current.textContent = formatPreviewTime(currentSec)
    }
  }, [])

  const stopRafLoop = useCallback((): void => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const startRafLoop = useCallback((): void => {
    stopRafLoop()
    const tick = (): void => {
      const video = videoRef.current
      if (!video || video.paused || video.ended) {
        rafIdRef.current = null
        return
      }
      if (!isScrubbingRef.current) {
        const dur =
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : lastKnownDurationRef.current
        paintTimeUi(video.currentTime, dur)
      }
      rafIdRef.current = requestAnimationFrame(tick)
    }
    rafIdRef.current = requestAnimationFrame(tick)
  }, [paintTimeUi, stopRafLoop])

  const releaseActiveToken = useCallback((): void => {
    const token = activeTokenRef.current
    activeTokenRef.current = null
    if (token) {
      void bridge.media.releasePreviewStream({ token }).catch(() => undefined)
    }
  }, [])

  // Acquire/release token-gated streaming URL strictly when the selected video asset changes.
  useEffect(() => {
    let cancelled = false

    stopRafLoop()
    setIsPlaying(false)
    setIsMetadataReady(false)
    setErrorMessage(null)
    pendingSeekSecRef.current = null

    const fallbackDuration = microsecondsToSeconds(assetDurationUs)
    lastKnownDurationRef.current = fallbackDuration
    setDurationSec(fallbackDuration)
    paintTimeUi(0, fallbackDuration)

    // Detach previous source cleanly before acquiring next stream.
    const existingVideo = videoRef.current
    if (existingVideo) {
      existingVideo.pause()
      existingVideo.removeAttribute('src')
      existingVideo.load()
    }
    releaseActiveToken()
    setStreamUrl(null)

    if (!assetId || !assetPath) {
      setIsLoadingStream(false)
      return () => {
        cancelled = true
      }
    }

    if (isMissing) {
      setIsLoadingStream(false)
      setErrorMessage('Source video file is missing or inaccessible on disk.')
      return () => {
        cancelled = true
      }
    }

    setIsLoadingStream(true)

    void bridge.media
      .createPreviewStream({ filePath: assetPath })
      .then((result) => {
        if (cancelled) {
          if (result.ok) {
            void bridge.media.releasePreviewStream({ token: result.data.token }).catch(() => undefined)
          }
          return
        }
        if (!result.ok) {
          setIsLoadingStream(false)
          setErrorMessage(result.error.message)
          return
        }
        activeTokenRef.current = result.data.token
        setStreamUrl(result.data.url)
        setIsLoadingStream(false)
      })
      .catch((error) => {
        if (cancelled) return
        setIsLoadingStream(false)
        setErrorMessage(
          error instanceof Error ? error.message : 'Unable to open video preview stream.'
        )
      })

    return () => {
      cancelled = true
      stopRafLoop()
      const video = videoRef.current
      if (video) {
        video.pause()
      }
      releaseActiveToken()
    }
  }, [assetId, assetPath, assetDurationUs, isMissing, retryCounter, paintTimeUi, releaseActiveToken, stopRafLoop])

  // Keep native video element synchronized with discrete volume / mute / speed state.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.volume = volume
    video.muted = isMuted
    video.playbackRate = playbackSpeed
  }, [volume, isMuted, playbackSpeed, streamUrl])

  // Track native fullscreen changes cleanly.
  useEffect(() => {
    const onFullscreenChange = (): void => {
      setIsFullscreen(document.fullscreenElement === containerRef.current)
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  const seekToSeconds = useCallback(
    (targetSec: number): void => {
      const duration = lastKnownDurationRef.current
      const clamped = clampSeekSeconds(targetSec, duration > 0 ? duration : targetSec)
      const video = videoRef.current

      if (!video || !isMetadataReady) {
        pendingSeekSecRef.current = clamped
        paintTimeUi(clamped, duration)
        return
      }

      try {
        video.currentTime = clamped
      } catch {
        // Ignore transient invalid state seeks; pendingSeekSecRef covers pre-metadata seeks.
      }
      paintTimeUi(clamped, duration)
    },
    [isMetadataReady, paintTimeUi]
  )

  const togglePlayPause = useCallback((): void => {
    const video = videoRef.current
    if (!video || !streamUrl || errorMessage) return

    if (video.paused || video.ended) {
      if (video.ended) {
        video.currentTime = 0
      }
      void video.play().catch((error) => {
        setErrorMessage(
          error instanceof Error ? error.message : 'Unable to start video playback.'
        )
      })
    } else {
      video.pause()
    }
  }, [streamUrl, errorMessage])

  const seekRelative = useCallback(
    (deltaSec: number): void => {
      const video = videoRef.current
      if (!video || !streamUrl || errorMessage) return
      const current = pendingSeekSecRef.current ?? video.currentTime
      seekToSeconds(current + deltaSec)
    },
    [errorMessage, seekToSeconds, streamUrl]
  )

  const stepFrame = useCallback(
    (direction: -1 | 1): void => {
      const video = videoRef.current
      if (!video || !streamUrl || errorMessage) return
      if (!video.paused) {
        video.pause()
      }
      const current = pendingSeekSecRef.current ?? video.currentTime
      seekToSeconds(current + direction * frameStep.stepSec)
    },
    [errorMessage, frameStep.stepSec, seekToSeconds, streamUrl]
  )

  const toggleMute = useCallback((): void => {
    setIsMuted((prev) => !prev)
  }, [])

  const toggleFullscreen = useCallback((): void => {
    const el = containerRef.current
    if (!el) return
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => undefined)
    } else {
      void el.requestFullscreen().catch(() => undefined)
    }
  }, [])

  // Honor explicit preview seek requests (e.g., jumping to a detected scene boundary in M10).
  const pendingPreviewSeek = useMediaStore((state) => state.pendingPreviewSeek)
  const clearPendingPreviewSeek = useMediaStore((state) => state.clearPendingPreviewSeek)
  useEffect(() => {
    if (!pendingPreviewSeek || !assetId || pendingPreviewSeek.assetId !== assetId) return
    const targetSec = microsecondsToSeconds(pendingPreviewSeek.timeUs)
    const video = videoRef.current
    if (video && !video.paused) {
      video.pause()
    }
    seekToSeconds(targetSec)
    clearPendingPreviewSeek()
  }, [pendingPreviewSeek, assetId, seekToSeconds, clearPendingPreviewSeek])

  // Keyboard shortcuts (Space, ArrowLeft, ArrowRight, Home, M) guarded against text inputs.
  useEffect(() => {
    if (!streamUrl || errorMessage) return

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (isEditableElement(event.target)) return

      const action = resolvePreviewActionForKey(event.key)
      if (!action) return

      event.preventDefault()
      if (action === 'toggle-play') {
        togglePlayPause()
      } else if (action === 'seek-back') {
        seekRelative(-DEFAULT_SEEK_STEP_SECONDS)
      } else if (action === 'seek-forward') {
        seekRelative(DEFAULT_SEEK_STEP_SECONDS)
      } else if (action === 'jump-start') {
        seekToSeconds(0)
      } else if (action === 'toggle-mute') {
        toggleMute()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [streamUrl, errorMessage, togglePlayPause, seekRelative, seekToSeconds, toggleMute])

  // Pointer-capture scrubbing on the preview seek bar.
  const computeRatioFromPointer = (clientX: number): number => {
    const bar = seekBarRef.current
    if (!bar) return 0
    const rect = bar.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  }

  const handleSeekPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!streamUrl || errorMessage || lastKnownDurationRef.current <= 0) return
    event.preventDefault()
    isScrubbingRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    const ratio = computeRatioFromPointer(event.clientX)
    const targetSec = computeSeekSecondsFromRatio(ratio, lastKnownDurationRef.current)
    paintTimeUi(targetSec, lastKnownDurationRef.current)
    seekToSeconds(targetSec)
  }

  const handleSeekPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isScrubbingRef.current || lastKnownDurationRef.current <= 0) return
    const ratio = computeRatioFromPointer(event.clientX)
    const targetSec = computeSeekSecondsFromRatio(ratio, lastKnownDurationRef.current)
    paintTimeUi(targetSec, lastKnownDurationRef.current)
    seekToSeconds(targetSec)
  }

  const handleSeekPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isScrubbingRef.current) return
    isScrubbingRef.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const video = videoRef.current
    if (video && !video.paused) {
      startRafLoop()
    }
  }

  const hasInteractiveVideo = Boolean(isVideoAsset && streamUrl && !errorMessage)

  return (
    <section
      ref={containerRef}
      aria-label="Preview Monitor"
      className="flex min-h-0 flex-col bg-[#0a0c10]"
    >
      {/* Monitor Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] bg-[#0f1218] px-3">
        <div className="flex items-center gap-2 min-w-0 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
          <MonitorPlay className="h-3.5 w-3.5 shrink-0 text-[#7c8698]" />
          <span>Preview</span>
          {asset && (
            <span className="truncate font-normal normal-case tracking-normal text-[#8c96a7]">
              — {getMediaFileName(asset.path)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isVideoAsset && asset.width && asset.height ? (
            <span className="font-mono text-[10.5px] text-[#8c96a7]">
              {asset.width}×{asset.height}
              {asset.fpsNumerator && asset.fpsDenominator
                ? ` · ${formatFrameRate(asset.fpsNumerator, asset.fpsDenominator)}`
                : ''}
            </span>
          ) : (
            <Badge tone="planned" className="px-1.5 py-0 text-[10px]">
              Source
            </Badge>
          )}
        </div>
      </div>

      {/* Monitor Display Surface */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#050608] p-3">
        {!asset ? (
          <div className="flex flex-col items-center justify-center gap-2.5 px-6 text-center">
            <MonitorPlay className="h-8 w-8 text-[#3f4756]" strokeWidth={1.5} />
            <p className="text-[12.5px] font-medium text-[#8c96a7]">
              Select a video in the Media Bin to preview
            </p>
            <p className="max-w-xs text-[11.5px] text-[#5d6676]">
              Native local playback streams directly from disk without loading full files into RAM.
            </p>
          </div>
        ) : asset.mediaType === 'audio' ? (
          <div className="flex flex-col items-center justify-center gap-2.5 px-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-emerald-500/20 bg-emerald-500/[0.08] text-emerald-300">
              <Music className="h-6 w-6" />
            </div>
            <p className="text-[12.5px] font-medium text-[#c8cfdc]">
              {getMediaFileName(asset.path)}
            </p>
            <p className="max-w-sm text-[11.5px] text-[#768092]">
              Audio asset selected. The video monitor previews video files only in M4.
            </p>
          </div>
        ) : asset.mediaType === 'image' ? (
          <div className="flex flex-col items-center justify-center gap-2.5 px-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/[0.1] bg-[#141820] text-[#98a2b3]">
              <ImageIcon className="h-6 w-6" />
            </div>
            <p className="text-[12.5px] font-medium text-[#c8cfdc]">
              {getMediaFileName(asset.path)}
            </p>
            <p className="max-w-sm text-[11.5px] text-[#768092]">
              Image asset selected. The video monitor previews video files only in M4.
            </p>
          </div>
        ) : errorMessage ? (
          <div className="flex max-w-md flex-col items-center justify-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-6 py-5 text-center">
            <AlertTriangle className="h-6 w-6 text-amber-300" />
            <div className="space-y-1">
              <p className="text-[12.5px] font-medium text-amber-100">
                Cannot preview {getMediaFileName(asset.path)}
              </p>
              <p className="text-[11.5px] text-amber-200/85 leading-relaxed">{errorMessage}</p>
            </div>
            <button
              type="button"
              onClick={() => setRetryCounter((count) => count + 1)}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/30 bg-amber-500/15 px-3 py-1.5 text-[11.5px] font-medium text-amber-100 transition-colors hover:bg-amber-500/25"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              src={streamUrl ?? undefined}
              preload="metadata"
              playsInline
              onClick={togglePlayPause}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget
                const resolvedDuration =
                  Number.isFinite(video.duration) && video.duration > 0
                    ? video.duration
                    : microsecondsToSeconds(assetDurationUs)
                lastKnownDurationRef.current = resolvedDuration
                setDurationSec(resolvedDuration)
                setIsMetadataReady(true)

                video.volume = volume
                video.muted = isMuted
                video.playbackRate = playbackSpeed

                if (pendingSeekSecRef.current !== null) {
                  const target = clampSeekSeconds(pendingSeekSecRef.current, resolvedDuration)
                  pendingSeekSecRef.current = null
                  video.currentTime = target
                  paintTimeUi(target, resolvedDuration)
                } else {
                  paintTimeUi(video.currentTime, resolvedDuration)
                }
              }}
              onPlay={() => {
                setIsPlaying(true)
                startRafLoop()
              }}
              onPause={() => {
                setIsPlaying(false)
                stopRafLoop()
                const video = videoRef.current
                if (video && !isScrubbingRef.current) {
                  paintTimeUi(video.currentTime, lastKnownDurationRef.current)
                }
              }}
              onEnded={() => {
                setIsPlaying(false)
                stopRafLoop()
                paintTimeUi(lastKnownDurationRef.current, lastKnownDurationRef.current)
              }}
              onTimeUpdate={(event) => {
                if (isScrubbingRef.current || !event.currentTarget.paused) return
                paintTimeUi(event.currentTarget.currentTime, lastKnownDurationRef.current)
              }}
              onSeeked={(event) => {
                if (!isScrubbingRef.current) {
                  paintTimeUi(event.currentTarget.currentTime, lastKnownDurationRef.current)
                }
              }}
              onError={(event) => {
                const mediaError = event.currentTarget.error
                stopRafLoop()
                setIsPlaying(false)
                setIsLoadingStream(false)
                setErrorMessage(mapPreviewMediaError(mediaError?.code, mediaError?.message))
              }}
              className="h-full w-full cursor-pointer object-contain"
            />

            {isLoadingStream && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50">
                <div className="flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#17181C]/90 px-3 py-2 text-[12px] text-[#dce2ec]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#C4F135]" />
                  Opening stream…
                </div>
              </div>
            )}
          </>
        )}

        {/* Compact keyboard shortcuts popover */}
        {showShortcuts && (
          <div className="absolute right-3 bottom-3 z-10 w-56 rounded-lg border border-white/[0.12] bg-[#12161f]/95 p-3 text-[11px] shadow-xl backdrop-blur">
            <p className="mb-2 font-semibold text-[#eef1f6]">Preview Shortcuts</p>
            <dl className="space-y-1.5 text-[#98a2b3]">
              <div className="flex justify-between">
                <dt>Play / Pause</dt>
                <dd className="font-mono text-[#eef1f6]">Space</dd>
              </div>
              <div className="flex justify-between">
                <dt>Seek ±{DEFAULT_SEEK_STEP_SECONDS}s</dt>
                <dd className="font-mono text-[#eef1f6]">← / →</dd>
              </div>
              <div className="flex justify-between">
                <dt>Start of video</dt>
                <dd className="font-mono text-[#eef1f6]">Home</dd>
              </div>
              <div className="flex justify-between">
                <dt>Mute / Unmute</dt>
                <dd className="font-mono text-[#eef1f6]">M</dd>
              </div>
            </dl>
            <p className="mt-2 border-t border-white/[0.08] pt-2 text-[10px] text-[#6e788a]">
              Frame stepping uses FFprobe FPS ({frameStep.isEstimated ? 'est. 30 fps' : `${assetFpsNum}/${assetFpsDen}`}); exact frames may vary on VFR codecs in native HTML5 video.
            </p>
          </div>
        )}
      </div>

      {/* Preview Seek Bar (Preview scrubbing only — full editing timeline is M5) */}
      <div className="shrink-0 border-t border-white/[0.06] bg-[#17181C] px-3 pt-2 pb-1">
        <div
          ref={seekBarRef}
          role="slider"
          aria-label="Preview seek bar"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, Math.round(durationSec * 100) / 100)}
          aria-disabled={!hasInteractiveVideo}
          tabIndex={hasInteractiveVideo ? 0 : -1}
          onPointerDown={handleSeekPointerDown}
          onPointerMove={handleSeekPointerMove}
          onPointerUp={handleSeekPointerUp}
          onPointerCancel={handleSeekPointerUp}
          className={`group relative flex h-4 items-center ${
            hasInteractiveVideo ? 'cursor-pointer' : 'cursor-default opacity-40'
          }`}
        >
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
            <div
              ref={seekFillRef}
              style={{ width: '0%' }}
              className="h-full bg-[#C4F135] transition-none"
            />
          </div>
          <div
            ref={seekThumbRef}
            style={{ left: '0%' }}
            className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-[#C4F135] shadow transition-transform group-hover:scale-110"
          />
        </div>
      </div>

      {/* Transport Controls Bar */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 bg-[#0f1218] px-3">
        {/* Timecode */}
        <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <span ref={currentTimeTextRef} className="text-[#eef1f6]">
            00:00.00
          </span>
          <span className="text-[#5d6676]">/</span>
          <span className="text-[#7c8698]">{formatPreviewTime(durationSec)}</span>
        </div>

        {/* Core Playback Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => seekToSeconds(0)}
            disabled={!hasInteractiveVideo}
            title="Return to beginning (Home)"
            aria-label="Return to beginning"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => stepFrame(-1)}
            disabled={!hasInteractiveVideo}
            title={`Step back ~1 frame${frameStep.isEstimated ? ' (estimated 30 fps)' : ''}`}
            aria-label="Step back one frame"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={togglePlayPause}
            disabled={!hasInteractiveVideo}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] bg-[#1a202c] text-[#f4f6fa] hover:border-[#C4F135]/50 hover:bg-[#232b3b] disabled:opacity-35 disabled:hover:border-white/[0.1] disabled:hover:bg-[#1a202c]"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={() => stepFrame(1)}
            disabled={!hasInteractiveVideo}
            title={`Step forward ~1 frame${frameStep.isEstimated ? ' (estimated 30 fps)' : ''}`}
            aria-label="Step forward one frame"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        {/* Right Controls: Speed, Volume, Shortcuts, Fullscreen */}
        <div className="flex items-center gap-2">
          <select
            aria-label="Playback speed"
            title="Playback speed"
            value={playbackSpeed}
            disabled={!hasInteractiveVideo}
            onChange={(event) => setPlaybackSpeed(Number(event.target.value) as PlaybackSpeed)}
            className="h-7 rounded-md border border-white/[0.09] bg-[#111214] px-1.5 font-mono text-[11px] text-[#dce2ec] focus:border-[#C4F135] focus:outline-none disabled:opacity-35"
          >
            {PLAYBACK_SPEEDS.map((speed) => (
              <option key={speed} value={speed}>
                {speed}×
              </option>
            ))}
          </select>

          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleMute}
              disabled={!hasInteractiveVideo}
              title={isMuted ? 'Unmute (M)' : 'Mute (M)'}
              aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              disabled={!hasInteractiveVideo}
              onChange={(event) => {
                const next = clampVolume(Number(event.target.value))
                setVolume(next)
                if (next > 0 && isMuted) setIsMuted(false)
              }}
              className="h-1 w-16 cursor-pointer accent-[#C4F135] disabled:opacity-35"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowShortcuts((prev) => !prev)}
            title="Preview keyboard shortcuts"
            aria-label="Toggle keyboard shortcuts help"
            className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
              showShortcuts
                ? 'bg-[#C4F135]/20 text-[#D9FA7A]'
                : 'text-[#8c96a7] hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            disabled={!hasInteractiveVideo}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
            aria-label={isFullscreen ? 'Exit fullscreen preview' : 'Enter fullscreen preview'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
    </section>
  )
}
