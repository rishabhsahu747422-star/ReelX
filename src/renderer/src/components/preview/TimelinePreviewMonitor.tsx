import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Info,
  MonitorPlay,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX
} from 'lucide-react'
import type { MediaAsset, Project } from '@shared/project'
import { formatFrameRate } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import { clampVolume, isEditableElement } from '@shared/preview'
import { formatTimelineTimecode, getProjectTimelineDurationUs } from '@shared/timeline'
import {
  TimelineClock,
  evaluateTimelineAtTime,
  shouldResyncMediaElement,
  stepTimelineFrameUs,
  type TimelineEvaluation
} from '@shared/timelinePlayback'
import { PreviewStreamCache } from '../../lib/streamCache'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'

interface TimelinePreviewMonitorProps {
  project: Project | null
  availability: Record<string, boolean>
}

function arrayEquals(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function TimelinePreviewMonitor({ project, availability }: TimelinePreviewMonitorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const timecodeRef = useRef<HTMLSpanElement | null>(null)
  const clockRef = useRef<TimelineClock>(new TimelineClock())
  const streamCacheRef = useRef<PreviewStreamCache>(new PreviewStreamCache())
  const audioPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map())
  const attachedVideoUrlRef = useRef<string | null>(null)
  const attachedVideoClipIdRef = useRef<string | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const generationRef = useRef(0)
  const lastActiveClipIdsRef = useRef<string[]>([])
  const lastStoreTimePushRef = useRef(0)
  const lastPushedPlayheadRef = useRef<number | null>(null)
  const visualKindRef = useRef<'none' | 'video' | 'image' | 'missing' | 'error'>('none')
  const visualUrlRef = useRef<string | null>(null)
  const visualErrorRef = useRef<string | null>(null)
  const visualLabelRef = useRef<string | null>(null)
  const audioWarningRef = useRef<string | null>(null)

  const playheadUs = useTimelineStore((state) => state.playheadUs)
  const isPlaying = useTimelineStore((state) => state.isPlaying)
  const setPlayheadUs = useTimelineStore((state) => state.setPlayheadUs)
  const setIsPlaying = useTimelineStore((state) => state.setIsPlaying)
  const setActiveClipIds = useTimelineStore((state) => state.setActiveClipIds)

  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const [visualUrl, setVisualUrlState] = useState<string | null>(null)
  const [visualKind, setVisualKindState] = useState<'none' | 'video' | 'image' | 'missing' | 'error'>('none')
  const [visualError, setVisualErrorState] = useState<string | null>(null)
  const [visualLabel, setVisualLabelState] = useState<string | null>(null)
  const [audioWarning, setAudioWarningState] = useState<string | null>(null)

  const setVisualKind = useCallback((next: 'none' | 'video' | 'image' | 'missing' | 'error'): void => {
    if (visualKindRef.current === next) return
    visualKindRef.current = next
    setVisualKindState(next)
  }, [])
  const setVisualUrl = useCallback((next: string | null): void => {
    if (visualUrlRef.current === next) return
    visualUrlRef.current = next
    setVisualUrlState(next)
  }, [])
  const setVisualError = useCallback((next: string | null): void => {
    if (visualErrorRef.current === next) return
    visualErrorRef.current = next
    setVisualErrorState(next)
  }, [])
  const setVisualLabel = useCallback((next: string | null): void => {
    if (visualLabelRef.current === next) return
    visualLabelRef.current = next
    setVisualLabelState(next)
  }, [])
  const setAudioWarning = useCallback((next: string | null): void => {
    if (audioWarningRef.current === next) return
    audioWarningRef.current = next
    setAudioWarningState(next)
  }, [])

  const totalDurationUs = useMemo(
    () => (project ? getProjectTimelineDurationUs(project.tracks) : 0),
    [project]
  )

  const projectRef = useRef<Project | null>(project)
  const availabilityRef = useRef(availability)
  const volumeRef = useRef(volume)
  const mutedRef = useRef(isMuted)

  projectRef.current = project
  availabilityRef.current = availability
  volumeRef.current = volume
  mutedRef.current = isMuted

  const pauseAllAudio = useCallback((): void => {
    for (const audio of audioPoolRef.current.values()) {
      if (!audio.paused) {
        audio.pause()
      }
    }
  }, [])

  const destroyAllAudio = useCallback((): void => {
    for (const audio of audioPoolRef.current.values()) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    audioPoolRef.current.clear()
  }, [])

  const stopRaf = useCallback((): void => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const applyEvaluation = useCallback(
    (evaluation: TimelineEvaluation, playing: boolean, gen: number): void => {
      if (timecodeRef.current) {
        timecodeRef.current.textContent = formatTimelineTimecode(evaluation.timelineTimeUs)
      }

      if (!arrayEquals(lastActiveClipIdsRef.current, evaluation.allActiveClipIds)) {
        lastActiveClipIdsRef.current = evaluation.allActiveClipIds
        setActiveClipIds(evaluation.allActiveClipIds)
      }

      const video = videoRef.current
      const visual = evaluation.activeVisual

      // --- Visual Layer (top-most visible video track wins deterministically) ---
      if (!visual || !visual.asset) {
        if (video && !video.paused) video.pause()
        if (visual && !visual.asset) {
          setVisualKind('missing')
          setVisualError('Source asset for this clip is missing from the project.')
          setVisualLabel(null)
        } else {
          setVisualKind('none')
          setVisualError(null)
          setVisualLabel(null)
        }
        setVisualUrl(null)
      } else {
        const asset: MediaAsset = visual.asset
        const label = getMediaFileName(asset.path)
        setVisualLabel(label)

        if (availabilityRef.current[asset.id] === false) {
          if (video && !video.paused) video.pause()
          setVisualKind('missing')
          setVisualError(`Source media file is missing: ${label}`)
          setVisualUrl(null)
        } else if (asset.mediaType === 'image') {
          if (video && !video.paused) video.pause()
          setVisualKind('image')
          setVisualError(null)
          const cached = streamCacheRef.current.getCached(asset.path)
          if (cached) {
            setVisualUrl(cached.url)
          } else {
            void streamCacheRef.current.acquire(asset.path).then((res) => {
              if (generationRef.current !== gen) return
              if ('error' in res) {
                setVisualKind('error')
                setVisualError(res.error)
                setVisualUrl(null)
              } else {
                setVisualUrl(res.url)
              }
            })
          }
        } else if (asset.mediaType === 'video') {
          setVisualKind('video')
          setVisualError(null)

          const syncVideoEl = (url: string): void => {
            const el = videoRef.current
            if (!el || generationRef.current !== gen) return

            const srcChanged = attachedVideoUrlRef.current !== url
            if (srcChanged) {
              attachedVideoUrlRef.current = url
              el.src = url
              el.load()
            }
            const clipChanged = attachedVideoClipIdRef.current !== visual.clip.id
            attachedVideoClipIdRef.current = visual.clip.id

            el.playbackRate = Math.max(0.1, Math.min(16, visual.clip.playbackRate))
            el.volume = mutedRef.current ? 0 : volumeRef.current
            el.muted = mutedRef.current

            if (el.readyState >= 1) {
              if (
                clipChanged ||
                shouldResyncMediaElement(el.currentTime, visual.sourceTimeSec, playing)
              ) {
                try {
                  el.currentTime = visual.sourceTimeSec
                } catch {
                  // Transient seek errors handled on loadedmetadata.
                }
              }
            }

            if (playing && el.paused) {
              void el.play().catch(() => {
                // Browser autoplay/decoder errors surface via onError when persistent.
              })
            } else if (!playing && !el.paused) {
              el.pause()
            }
          }

          const cached = streamCacheRef.current.getCached(asset.path)
          if (cached) {
            setVisualUrl(cached.url)
            syncVideoEl(cached.url)
          } else {
            void streamCacheRef.current.acquire(asset.path).then((res) => {
              if (generationRef.current !== gen) return
              if ('error' in res) {
                setVisualKind('error')
                setVisualError(res.error)
                setVisualUrl(null)
                return
              }
              setVisualUrl(res.url)
              syncVideoEl(res.url)
            })
          }
        }
      }

      // --- Audio Layer (mix all active unmuted audio-track clips simultaneously) ---
      const activeAudioIds = new Set(evaluation.activeAudioClips.map((entry) => entry.clip.id))
      for (const [clipId, audioEl] of audioPoolRef.current.entries()) {
        if (!activeAudioIds.has(clipId) || !playing) {
          if (!audioEl.paused) audioEl.pause()
        }
      }

      let missingAudioCount = 0
      for (const entry of evaluation.activeAudioClips) {
        const asset = entry.asset
        if (!asset || availabilityRef.current[asset.id] === false) {
          missingAudioCount += 1
          continue
        }

        let audioEl = audioPoolRef.current.get(entry.clip.id)
        if (!audioEl) {
          audioEl = new Audio()
          audioEl.preload = 'auto'
          audioPoolRef.current.set(entry.clip.id, audioEl)
        }

        const currentAudioEl = audioEl
        const syncAudioEl = (url: string): void => {
          if (generationRef.current !== gen) return
          if (currentAudioEl.dataset['streamUrl'] !== url) {
            currentAudioEl.dataset['streamUrl'] = url
            currentAudioEl.src = url
            currentAudioEl.load()
          }
          currentAudioEl.playbackRate = Math.max(0.1, Math.min(16, entry.clip.playbackRate))
          currentAudioEl.volume = mutedRef.current ? 0 : volumeRef.current
          currentAudioEl.muted = mutedRef.current

          if (currentAudioEl.readyState >= 1) {
            if (shouldResyncMediaElement(currentAudioEl.currentTime, entry.sourceTimeSec, playing)) {
              try {
                currentAudioEl.currentTime = entry.sourceTimeSec
              } catch {
                // Ignore transient pre-metadata seek errors.
              }
            }
          }

          if (playing && currentAudioEl.paused) {
            void currentAudioEl.play().catch(() => {
              // Surface honest audio warning if playback fails consistently.
              if (generationRef.current === gen) {
                setAudioWarning(`Unable to play audio clip "${getMediaFileName(asset.path)}".`)
              }
            })
          } else if (!playing && !currentAudioEl.paused) {
            currentAudioEl.pause()
          }
        }

        const cached = streamCacheRef.current.getCached(asset.path)
        if (cached) {
          syncAudioEl(cached.url)
        } else {
          void streamCacheRef.current.acquire(asset.path).then((res) => {
            if (generationRef.current !== gen) return
            if ('error' in res) {
              setAudioWarning(res.error)
              return
            }
            syncAudioEl(res.url)
          })
        }
      }

      if (missingAudioCount > 0) {
        setAudioWarning(`${missingAudioCount} active audio clip(s) missing source media.`)
      } else {
        setAudioWarning(null)
      }
    },
    [setActiveClipIds, setAudioWarning, setVisualError, setVisualKind, setVisualLabel, setVisualUrl]
  )

  const syncAtTime = useCallback(
    (timeUs: number, playing: boolean): void => {
      const currentProject = projectRef.current
      if (!currentProject) {
        setVisualKind('none')
        setVisualUrl(null)
        setVisualError(null)
        setVisualLabel(null)
        return
      }
      const gen = (generationRef.current += 1)
      const evaluation = evaluateTimelineAtTime(currentProject, timeUs)
      applyEvaluation(evaluation, playing, gen)
    },
    [applyEvaluation, setVisualError, setVisualKind, setVisualLabel, setVisualUrl]
  )

  const startLoop = useCallback((): void => {
    stopRaf()
    const tick = (): void => {
      if (!clockRef.current.isPlaying()) {
        rafIdRef.current = null
        return
      }
      const { timeUs, ended } = clockRef.current.tick()
      const currentProject = projectRef.current
      if (currentProject) {
        const evalResult = evaluateTimelineAtTime(currentProject, timeUs)
        applyEvaluation(evalResult, !ended, generationRef.current)
      }

      const now = performance.now()
      if (ended || now - lastStoreTimePushRef.current >= 33) {
        lastStoreTimePushRef.current = now
        lastPushedPlayheadRef.current = timeUs
        setPlayheadUs(timeUs)
      }

      if (ended) {
        pauseAllAudio()
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause()
        }
        setIsPlaying(false)
        rafIdRef.current = null
        return
      }

      rafIdRef.current = requestAnimationFrame(tick)
    }
    rafIdRef.current = requestAnimationFrame(tick)
  }, [applyEvaluation, pauseAllAudio, setIsPlaying, setPlayheadUs, stopRaf])

  // Keep clock duration updated whenever project timeline length changes.
  useEffect(() => {
    clockRef.current.setDuration(totalDurationUs)
    if (totalDurationUs === 0 && clockRef.current.isPlaying()) {
      clockRef.current.stop()
      stopRaf()
      pauseAllAudio()
      setIsPlaying(false)
    }
  }, [totalDurationUs, pauseAllAudio, setIsPlaying, stopRaf])

  // Sync preview whenever external playhead seeks happen (e.g., ruler scrub) or project edits occur.
  // Skip redundant re-evaluation when playheadUs was just pushed by our own RAF loop.
  useEffect(() => {
    if (clockRef.current.isPlaying() && lastPushedPlayheadRef.current === playheadUs) {
      return
    }
    const clockDiff = Math.abs(clockRef.current.getTimeUs() - playheadUs)
    if (!clockRef.current.isPlaying() || clockDiff > 150_000) {
      clockRef.current.seek(playheadUs)
    }
    syncAtTime(playheadUs, clockRef.current.isPlaying())
  }, [playheadUs, project, availability, syncAtTime])

  // Apply live volume/mute changes immediately to video and audio pool.
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : volume
      videoRef.current.muted = isMuted
    }
    for (const audio of audioPoolRef.current.values()) {
      audio.volume = isMuted ? 0 : volume
      audio.muted = isMuted
    }
  }, [volume, isMuted])

  // Full cleanup when project changes or monitor unmounts.
  const projectId = project?.id ?? null
  useEffect(() => {
    return () => {
      stopRaf()
      clockRef.current.stop()
      setIsPlaying(false)
      pauseAllAudio()
      destroyAllAudio()
      if (videoRef.current) {
        videoRef.current.pause()
        videoRef.current.removeAttribute('src')
        videoRef.current.load()
      }
      attachedVideoUrlRef.current = null
      attachedVideoClipIdRef.current = null
      lastPushedPlayheadRef.current = null
      visualKindRef.current = 'none'
      visualUrlRef.current = null
      visualErrorRef.current = null
      visualLabelRef.current = null
      audioWarningRef.current = null
      streamCacheRef.current.releaseAll()
      setActiveClipIds([])
    }
  }, [projectId, destroyAllAudio, pauseAllAudio, setActiveClipIds, setIsPlaying, stopRaf])

  const handleTogglePlay = useCallback((): void => {
    if (!projectRef.current || totalDurationUs <= 0) return
    if (clockRef.current.isPlaying()) {
      const pausedAt = clockRef.current.pause()
      stopRaf()
      pauseAllAudio()
      if (videoRef.current) videoRef.current.pause()
      setIsPlaying(false)
      setPlayheadUs(pausedAt)
    } else {
      const started = clockRef.current.play()
      if (!started) return
      const startTime = clockRef.current.getTimeUs()
      setPlayheadUs(startTime)
      setIsPlaying(true)
      syncAtTime(startTime, true)
      startLoop()
    }
  }, [pauseAllAudio, setIsPlaying, setPlayheadUs, startLoop, stopRaf, syncAtTime, totalDurationUs])

  const handleStop = useCallback((): void => {
    clockRef.current.stop()
    stopRaf()
    pauseAllAudio()
    if (videoRef.current) videoRef.current.pause()
    setIsPlaying(false)
    setPlayheadUs(0)
    syncAtTime(0, false)
  }, [pauseAllAudio, setIsPlaying, setPlayheadUs, stopRaf, syncAtTime])

  const handleJump = useCallback(
    (targetUs: number): void => {
      const clamped = clockRef.current.seek(targetUs)
      setPlayheadUs(clamped)
      syncAtTime(clamped, clockRef.current.isPlaying())
    },
    [setPlayheadUs, syncAtTime]
  )

  const handleFrameStep = useCallback(
    (direction: -1 | 1): void => {
      const currentProject = projectRef.current
      if (!currentProject || totalDurationUs <= 0) return
      if (clockRef.current.isPlaying()) {
        clockRef.current.pause()
        stopRaf()
        pauseAllAudio()
        if (videoRef.current) videoRef.current.pause()
        setIsPlaying(false)
      }
      const nextUs = stepTimelineFrameUs(
        clockRef.current.getTimeUs(),
        direction,
        currentProject.settings,
        totalDurationUs
      )
      clockRef.current.seek(nextUs)
      setPlayheadUs(nextUs)
      syncAtTime(nextUs, false)
    },
    [pauseAllAudio, setIsPlaying, setPlayheadUs, stopRaf, syncAtTime, totalDurationUs]
  )

  // Timeline keyboard shortcuts (guarded against editable inputs)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (isEditableElement(event.target)) return
      if (!projectRef.current || totalDurationUs <= 0) return

      if (event.key === ' ') {
        event.preventDefault()
        handleTogglePlay()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        handleFrameStep(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        handleFrameStep(1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        handleJump(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        handleJump(totalDurationUs)
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault()
        setIsMuted((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleFrameStep, handleJump, handleTogglePlay, totalDurationUs])

  const evaluation = useMemo(
    () => (project ? evaluateTimelineAtTime(project, playheadUs) : null),
    [project, playheadUs]
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Monitor Surface */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#050608] p-3">
        {/* Persistent video element kept mounted in video mode to avoid recreation churn */}
        <video
          ref={videoRef}
          preload="auto"
          playsInline
          onClick={handleTogglePlay}
          onLoadedMetadata={(event) => {
            const currentProject = projectRef.current
            if (!currentProject) return
            const ev = evaluateTimelineAtTime(currentProject, clockRef.current.getTimeUs())
            if (ev.activeVisual && ev.activeVisual.asset?.mediaType === 'video') {
              event.currentTarget.playbackRate = Math.max(
                0.1,
                Math.min(16, ev.activeVisual.clip.playbackRate)
              )
              event.currentTarget.volume = mutedRef.current ? 0 : volumeRef.current
              event.currentTarget.muted = mutedRef.current
              try {
                event.currentTarget.currentTime = ev.activeVisual.sourceTimeSec
              } catch {
                // Ignore transient seek issues.
              }
              if (clockRef.current.isPlaying()) {
                void event.currentTarget.play().catch(() => undefined)
              }
            }
          }}
          onError={() => {
            setVisualKind('error')
            setVisualError(
              `Unable to decode video clip${visualLabel ? ` "${visualLabel}"` : ''}.`
            )
          }}
          className={`h-full w-full cursor-pointer object-contain ${
            visualKind === 'video' ? 'block' : 'hidden'
          }`}
        />

        {visualKind === 'image' && visualUrl && (
          <img
            src={visualUrl}
            alt={visualLabel ?? 'Timeline image clip'}
            className="h-full w-full object-contain"
            draggable={false}
          />
        )}

        {(!project || totalDurationUs === 0) && (
          <div className="flex flex-col items-center justify-center gap-2.5 px-6 text-center">
            <MonitorPlay className="h-8 w-8 text-[#3f4756]" strokeWidth={1.5} />
            <p className="text-[12.5px] font-medium text-[#8c96a7]">
              Timeline is empty
            </p>
            <p className="max-w-xs text-[11.5px] text-[#5d6676]">
              Drag clips from the Media Bin onto the timeline or click + to begin playback.
            </p>
          </div>
        )}

        {project && totalDurationUs > 0 && visualKind === 'none' && (
          <div className="flex flex-col items-center justify-center gap-1.5 text-center">
            <Badge tone="neutral">
              {evaluation?.atEnd
                ? 'End of timeline'
                : evaluation?.isGap
                  ? 'Gap'
                  : 'Audio only'}
            </Badge>
            <p className="text-[11px] text-[#5d6676]">
              {evaluation?.atEnd
                ? 'Press Play or Space to replay from the beginning.'
                : evaluation?.isGap
                  ? 'No active clips at current timeline position.'
                  : 'No visible video clip at current timeline position.'}
            </p>
          </div>
        )}

        {(visualKind === 'missing' || visualKind === 'error') && (
          <div className="flex max-w-md flex-col items-center justify-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-5 py-4 text-center">
            <AlertTriangle className="h-5 w-5 text-amber-300" />
            <p className="text-[12.5px] font-medium text-amber-100">Clip unavailable</p>
            <p className="text-[11.5px] text-amber-200/85">{visualError}</p>
          </div>
        )}

        {/* Active Audio Warning Badge */}
        {audioWarning && (
          <div className="absolute top-3 left-3 flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-[10.5px] text-amber-200">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{audioWarning}</span>
          </div>
        )}

        {/* Subtle status pill */}
        {project && totalDurationUs > 0 && (
          <div className="absolute top-3 right-3 flex items-center gap-1.5">
            <Badge tone={isPlaying ? 'success' : 'neutral'} className="text-[10px]">
              {isPlaying ? 'Playing' : evaluation?.atEnd ? 'Ended' : 'Paused'}
            </Badge>
          </div>
        )}
      </div>

      {/* Transport Controls */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-t border-white/[0.06] bg-[#0f1218] px-3">
        {/* Timecode & FPS */}
        <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <span ref={timecodeRef} className="text-[#eef1f6]">
            {formatTimelineTimecode(playheadUs)}
          </span>
          <span className="text-[#5d6676]">/</span>
          <span className="text-[#7c8698]">{formatTimelineTimecode(totalDurationUs)}</span>
          {project && (
            <span className="hidden xl:inline ml-1 text-[10px] text-[#5d6676]">
              {formatFrameRate(project.settings.fpsNumerator, project.settings.fpsDenominator)}
            </span>
          )}
        </div>

        {/* Core Timeline Transport */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => handleJump(0)}
            disabled={totalDurationUs <= 0}
            title="Jump to start (Home)"
            aria-label="Jump to timeline start"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => handleFrameStep(-1)}
            disabled={totalDurationUs <= 0}
            title="Step back 1 frame (←)"
            aria-label="Step back one frame"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={handleTogglePlay}
            disabled={totalDurationUs <= 0}
            title={isPlaying ? 'Pause timeline (Space)' : 'Play timeline (Space)'}
            aria-label={isPlaying ? 'Pause timeline' : 'Play timeline'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] bg-[#1a202c] text-[#f4f6fa] hover:border-[#6384f5]/50 hover:bg-[#232b3b] disabled:opacity-35"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={handleStop}
            disabled={totalDurationUs <= 0 && playheadUs === 0}
            title="Stop & return to start"
            aria-label="Stop timeline playback"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <Square className="h-3 w-3" />
          </button>

          <button
            type="button"
            onClick={() => handleFrameStep(1)}
            disabled={totalDurationUs <= 0}
            title="Step forward 1 frame (→)"
            aria-label="Step forward one frame"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => handleJump(totalDurationUs)}
            disabled={totalDurationUs <= 0}
            title="Jump to end (End)"
            aria-label="Jump to timeline end"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Master Volume & Compositing Rule Info */}
        <div className="flex items-center gap-2">
          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setIsMuted((prev) => !prev)}
              title={isMuted ? 'Unmute master (M)' : 'Mute master (M)'}
              aria-label={isMuted ? 'Unmute master audio' : 'Mute master audio'}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[#98a2b3] hover:bg-white/[0.06] hover:text-white"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>
            <input
              type="range"
              aria-label="Master volume"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              onChange={(event) => {
                const next = clampVolume(Number(event.target.value))
                setVolume(next)
                if (next > 0 && isMuted) setIsMuted(false)
              }}
              className="h-1 w-16 cursor-pointer accent-[#6384f5]"
            />
          </div>

          <span
            title="Overlap rule: top-most visible video track (lowest order) wins. Alpha/blend compositing is out of Phase 1 scope. All unmuted audio tracks mix together."
            className="flex h-7 w-7 cursor-help items-center justify-center rounded-md text-[#6e788a] hover:bg-white/[0.06] hover:text-[#dce2ec]"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>
    </div>
  )
}
