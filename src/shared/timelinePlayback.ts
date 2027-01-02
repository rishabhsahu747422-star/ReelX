import type { MediaAsset, Project, ProjectSettings, TimelineClip, Track } from './project'
import {
  getClipTimelineEndUs,
  getFrameDurationUs
} from './timeline'

/**
 * Pure deterministic timeline evaluation & playback clock (SRS §4.3, §4.4, M6).
 *
 * Overlapping & compositing policy (documented intentionally):
 * - Video tracks are evaluated in ascending `track.order` (lower index = top-most layer).
 * - Hidden video tracks (`track.hidden === true`) are skipped completely.
 * - On the same track, if two clips overlap at `timelineTimeUs`, the clip with the later
 *   `timelineStartUs` wins deterministically (tie-break: lexicographically greater `id`).
 * - Across multiple video tracks, the top-most visible track with an active clip wins.
 *   Alpha/blend compositing across multiple visual layers is outside Phase 1 scope.
 * - Audio tracks are mixed together: all active clips on unmuted audio tracks play simultaneously.
 */

export const DEFAULT_RESYNC_THRESHOLD_SEC = 0.09
export const MICROSECONDS_PER_SECOND = 1_000_000

export interface ActiveMediaEntry {
  clip: TimelineClip
  track: Track
  asset: MediaAsset | null
  sourceTimeUs: number
  sourceTimeSec: number
}

export interface TimelineEvaluation {
  timelineTimeUs: number
  totalDurationUs: number
  atEnd: boolean
  activeVisual: ActiveMediaEntry | null
  activeAudioClips: ActiveMediaEntry[]
  isGap: boolean
  allActiveClipIds: string[]
}

/** Solo is a playback-only audition; never modify canonical track mute flags. */
export function projectForAudioSolo(project: Project, soloTrackIds: readonly string[]): Project {
  const solo = new Set(soloTrackIds.filter((id) => project.tracks.some((t) => t.id === id && t.type === 'audio')))
  if (solo.size === 0) return project
  return { ...project, tracks: project.tracks.map((track) => ({ ...track, muted: !solo.has(track.id) })) }
}

export function clampTimelineTimeUs(timeUs: number, totalDurationUs: number): number {
  if (!Number.isFinite(timeUs) || timeUs <= 0) return 0
  if (!Number.isFinite(totalDurationUs) || totalDurationUs <= 0) return 0
  return Math.min(Math.round(timeUs), Math.round(totalDurationUs))
}

/**
 * Maps a timeline position inside a clip to the corresponding source-media timestamp
 * in integer microseconds, accounting for source in/out bounds and playbackRate.
 */
export function mapTimelineToSourceTimeUs(
  clip: Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>,
  timelineTimeUs: number
): number {
  const rate = Number.isFinite(clip.playbackRate) && clip.playbackRate > 0 ? clip.playbackRate : 1
  const offsetUs = Math.max(0, Math.round(timelineTimeUs) - clip.timelineStartUs)
  const rawSourceUs = clip.sourceStartUs + Math.round(offsetUs * rate)
  return Math.max(clip.sourceStartUs, Math.min(clip.sourceEndUs, rawSourceUs))
}

export function isClipActiveAtTime(clip: TimelineClip, timelineTimeUs: number): boolean {
  const startUs = clip.timelineStartUs
  const endUs = getClipTimelineEndUs(clip)
  return timelineTimeUs >= startUs && timelineTimeUs < endUs
}

function selectWinningClipOnTrack(clips: readonly TimelineClip[], timelineTimeUs: number): TimelineClip | null {
  let winner: TimelineClip | null = null
  for (const clip of clips) {
    if (!isClipActiveAtTime(clip, timelineTimeUs)) continue
    if (!winner) {
      winner = clip
      continue
    }
    if (
      clip.timelineStartUs > winner.timelineStartUs ||
      (clip.timelineStartUs === winner.timelineStartUs && clip.id.localeCompare(winner.id) > 0)
    ) {
      winner = clip
    }
  }
  return winner
}

/**
 * Computes the actual playable timeline end across enabled tracks only:
 * visible video tracks (`!hidden`) and unmuted audio tracks (`!muted`).
 * Returns 0 when the timeline is empty or all tracks are disabled.
 */
export function getPlayableTimelineDurationUs(tracks: readonly Track[]): number {
  let maxEnd = 0
  for (const track of tracks) {
    if (track.type === 'video' && track.hidden) continue
    if (track.type === 'audio' && track.muted) continue
    for (const clip of track.clips) {
      const end = getClipTimelineEndUs(clip)
      if (end > maxEnd) maxEnd = end
    }
  }
  return maxEnd
}

/**
 * Evaluates the entire project timeline at an exact integer microsecond position.
 * Driven strictly by `rawTimeUs` and enabled track state — never by clip selection.
 */
export function evaluateTimelineAtTime(
  project: Pick<Project, 'tracks' | 'assets'>,
  rawTimeUs: number
): TimelineEvaluation {
  const totalDurationUs = getPlayableTimelineDurationUs(project.tracks)
  const timelineTimeUs = clampTimelineTimeUs(rawTimeUs, totalDurationUs)
  const atEnd = totalDurationUs > 0 && timelineTimeUs >= totalDurationUs

  const assetMap = new Map<string, MediaAsset>()
  for (const asset of project.assets) {
    assetMap.set(asset.id, asset)
  }

  const orderedTracks = [...project.tracks].sort((a, b) => a.order - b.order)
  let activeVisual: ActiveMediaEntry | null = null
  const activeAudioClips: ActiveMediaEntry[] = []
  const allActiveClipIds: string[] = []

  if (!atEnd && totalDurationUs > 0) {
    for (const track of orderedTracks) {
      if (track.type === 'video') {
        if (track.hidden) continue
        const clip = selectWinningClipOnTrack(track.clips, timelineTimeUs)
        if (!clip) continue
        allActiveClipIds.push(clip.id)
        if (!activeVisual) {
          const sourceTimeUs = mapTimelineToSourceTimeUs(clip, timelineTimeUs)
          activeVisual = {
            clip,
            track,
            asset: assetMap.get(clip.assetId) ?? null,
            sourceTimeUs,
            sourceTimeSec: sourceTimeUs / MICROSECONDS_PER_SECOND
          }
        }
      } else if (track.type === 'audio') {
        if (track.muted) continue
        for (const clip of track.clips) {
          if (!isClipActiveAtTime(clip, timelineTimeUs)) continue
          allActiveClipIds.push(clip.id)
          const sourceTimeUs = mapTimelineToSourceTimeUs(clip, timelineTimeUs)
          activeAudioClips.push({
            clip,
            track,
            asset: assetMap.get(clip.assetId) ?? null,
            sourceTimeUs,
            sourceTimeSec: sourceTimeUs / MICROSECONDS_PER_SECOND
          })
        }
      }
    }
  }

  return {
    timelineTimeUs,
    totalDurationUs,
    atEnd,
    activeVisual,
    activeAudioClips,
    isGap: totalDurationUs > 0 && !atEnd && activeVisual === null && activeAudioClips.length === 0,
    allActiveClipIds
  }
}

export function stepTimelineFrameUs(
  currentTimeUs: number,
  direction: -1 | 1,
  settings: Pick<ProjectSettings, 'fpsNumerator' | 'fpsDenominator'>,
  totalDurationUs: number
): number {
  const frameUs = getFrameDurationUs(settings)
  const target = currentTimeUs + direction * frameUs
  return clampTimelineTimeUs(target, totalDurationUs)
}

/**
 * Decides whether a playing/paused media element has drifted enough to warrant seeking.
 * Prevents audio restarts or video jitter during normal continuous playback.
 */
export function shouldResyncMediaElement(
  elementCurrentSec: number,
  targetSourceSec: number,
  isPlaying: boolean,
  thresholdSec = DEFAULT_RESYNC_THRESHOLD_SEC
): boolean {
  if (!Number.isFinite(elementCurrentSec) || !Number.isFinite(targetSourceSec)) return true
  const drift = Math.abs(elementCurrentSec - targetSourceSec)
  // Allow a slightly larger tolerance while actively playing to avoid choppy micro-seeks.
  const effectiveThreshold = isPlaying ? Math.max(thresholdSec, 0.14) : 0.02
  return drift > effectiveThreshold
}

export interface TimelineClockOptions {
  nowMs?: () => number
  totalDurationUs?: number
  initialTimeUs?: number
}

/**
 * Monotonic anchor clock for real-time timeline playback.
 * Uses `performance.now()` by default and accepts an injected clock for deterministic tests.
 */
export class TimelineClock {
  private readonly nowMs: () => number
  private totalDurationUs: number
  private anchorTimeUs: number
  private anchorPerfMs: number | null = null
  private playing = false

  constructor(options?: TimelineClockOptions) {
    this.nowMs = options?.nowMs ?? (() => performance.now())
    this.totalDurationUs = Math.max(0, Math.round(options?.totalDurationUs ?? 0))
    this.anchorTimeUs = clampTimelineTimeUs(options?.initialTimeUs ?? 0, this.totalDurationUs)
  }

  setDuration(totalDurationUs: number): void {
    this.totalDurationUs = Math.max(0, Math.round(totalDurationUs))
    const current = this.getTimeUs()
    if (current > this.totalDurationUs) {
      this.anchorTimeUs = this.totalDurationUs
      if (this.playing) {
        this.playing = false
        this.anchorPerfMs = null
      }
    }
  }

  getDurationUs(): number {
    return this.totalDurationUs
  }

  isPlaying(): boolean {
    return this.playing
  }

  play(): boolean {
    if (this.totalDurationUs <= 0) {
      this.playing = false
      this.anchorPerfMs = null
      return false
    }
    if (this.anchorTimeUs >= this.totalDurationUs) {
      this.anchorTimeUs = 0
    }
    this.anchorPerfMs = this.nowMs()
    this.playing = true
    return true
  }

  pause(): number {
    const current = this.getTimeUs()
    this.anchorTimeUs = current
    this.anchorPerfMs = null
    this.playing = false
    return current
  }

  stop(): number {
    this.playing = false
    this.anchorPerfMs = null
    this.anchorTimeUs = 0
    return 0
  }

  seek(targetTimeUs: number): number {
    const clamped = clampTimelineTimeUs(targetTimeUs, this.totalDurationUs)
    this.anchorTimeUs = clamped
    if (this.playing) {
      this.anchorPerfMs = this.nowMs()
    }
    return clamped
  }

  getTimeUs(): number {
    if (!this.playing || this.anchorPerfMs === null) {
      return this.anchorTimeUs
    }
    const elapsedMs = Math.max(0, this.nowMs() - this.anchorPerfMs)
    const elapsedUs = Math.round(elapsedMs * 1000)
    return clampTimelineTimeUs(this.anchorTimeUs + elapsedUs, this.totalDurationUs)
  }

  tick(options?: {
    loop?: boolean
    resetOnEnd?: boolean
  }): { timeUs: number; ended: boolean; looped?: boolean } {
    if (this.totalDurationUs <= 0) {
      this.anchorTimeUs = 0
      this.anchorPerfMs = null
      this.playing = false
      return { timeUs: 0, ended: true }
    }
    const timeUs = this.getTimeUs()
    if (this.playing && timeUs >= this.totalDurationUs) {
      if (options?.loop) {
        this.anchorTimeUs = 0
        this.anchorPerfMs = this.nowMs()
        return { timeUs: 0, ended: false, looped: true }
      }
      this.anchorTimeUs = options?.resetOnEnd ? 0 : this.totalDurationUs
      this.anchorPerfMs = null
      this.playing = false
      return { timeUs: this.anchorTimeUs, ended: true }
    }
    return { timeUs, ended: false }
  }
}
