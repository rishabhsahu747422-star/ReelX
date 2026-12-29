import {
  ProjectSettingsSchema,
  type MediaAsset,
  type ProjectSettings,
  type TimelineClip,
  type Track
} from './project'

/**
 * Pure non-destructive timeline model helpers and editing operations (SRS §4.4, §7.3).
 *
 * Conventions:
 * - All positions and durations are integer microseconds (`Us` suffix).
 * - Frame snapping uses the project's rational frame rate (`fpsNumerator / fpsDenominator`).
 * - Zoom and pixel coordinates are view-only concerns, never stored in project data.
 */

export const MICROSECONDS_PER_SECOND = 1_000_000
export const DEFAULT_IMAGE_DURATION_US = 5_000_000 // 5 seconds
export const MIN_CLIP_DURATION_US = 50_000 // 0.05s fallback minimum
export const MIN_PX_PER_SECOND = 4
export const MAX_PX_PER_SECOND = 400
export const DEFAULT_PX_PER_SECOND = 60
export const SNAP_THRESHOLD_PX = 10
export const MAX_PLAYBACK_RATE = 16
export const MIN_PLAYBACK_RATE = 0.1

export type TimelineOpResult =
  | {
      ok: true
      tracks: Track[]
      createdClipId?: string
      createdClipIds?: string[]
      splitRightClipId?: string
    }
  | {
      ok: false
      code:
        | 'INCOMPATIBLE_TRACK'
        | 'INVALID_TARGET'
        | 'INVALID_RANGE'
        | 'TRACK_NOT_EMPTY'
        | 'LAST_TRACK'
        | 'TRACK_LOCKED'
      message: string
    }

export function isAssetCompatibleWithTrack(
  mediaType: MediaAsset['mediaType'],
  trackType: Track['type']
): boolean {
  if (mediaType === 'video' || mediaType === 'image') {
    return trackType === 'video'
  }
  return trackType === 'audio'
}

export function getClipSourceDurationUs(clip: Pick<TimelineClip, 'sourceStartUs' | 'sourceEndUs'>): number {
  return Math.max(0, clip.sourceEndUs - clip.sourceStartUs)
}

export function getClipTimelineDurationUs(
  clip: Pick<TimelineClip, 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>
): number {
  const rate = clip.playbackRate > 0 ? clip.playbackRate : 1
  return Math.max(1, Math.round(getClipSourceDurationUs(clip) / rate))
}

export function getClipTimelineEndUs(
  clip: Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>
): number {
  return clip.timelineStartUs + getClipTimelineDurationUs(clip)
}

export function getProjectTimelineDurationUs(tracks: readonly Track[]): number {
  let maxEnd = 0
  for (const track of tracks) {
    for (const clip of track.clips) {
      const end = getClipTimelineEndUs(clip)
      if (end > maxEnd) maxEnd = end
    }
  }
  return maxEnd
}

export function getFrameDurationUs(settings: Pick<ProjectSettings, 'fpsNumerator' | 'fpsDenominator'>): number {
  const parsed = ProjectSettingsSchema.shape.fpsNumerator.safeParse(settings.fpsNumerator)
  const denParsed = ProjectSettingsSchema.shape.fpsDenominator.safeParse(settings.fpsDenominator)
  if (!parsed.success || !denParsed.success) {
    return Math.round(MICROSECONDS_PER_SECOND / 30)
  }
  return Math.max(1, Math.round((MICROSECONDS_PER_SECOND * settings.fpsDenominator) / settings.fpsNumerator))
}

export function getMinClipDurationUs(settings?: Pick<ProjectSettings, 'fpsNumerator' | 'fpsDenominator'>): number {
  if (!settings) return MIN_CLIP_DURATION_US
  return Math.max(1_000, getFrameDurationUs(settings))
}

export function snapToFrameUs(
  timeUs: number,
  settings: Pick<ProjectSettings, 'fpsNumerator' | 'fpsDenominator'>
): number {
  if (!Number.isFinite(timeUs) || timeUs <= 0) return 0
  const frameUs = getFrameDurationUs(settings)
  return Math.max(0, Math.round(timeUs / frameUs) * frameUs)
}

export function timeUsToPixels(timeUs: number, pxPerSecond: number): number {
  if (!Number.isFinite(timeUs) || !Number.isFinite(pxPerSecond) || pxPerSecond <= 0) return 0
  return (timeUs / MICROSECONDS_PER_SECOND) * pxPerSecond
}

export function pixelsToTimeUs(px: number, pxPerSecond: number): number {
  if (!Number.isFinite(px) || !Number.isFinite(pxPerSecond) || pxPerSecond <= 0) return 0
  return Math.max(0, Math.round((px / pxPerSecond) * MICROSECONDS_PER_SECOND))
}

export function clampZoom(pxPerSecond: number): number {
  if (!Number.isFinite(pxPerSecond)) return DEFAULT_PX_PER_SECOND
  return Math.max(MIN_PX_PER_SECOND, Math.min(MAX_PX_PER_SECOND, pxPerSecond))
}

/**
 * Responsive trim-handle width so short clips remain clickable/draggable at low zoom.
 * - `< 28px`: hidden (0px) — use keyboard trim (`[`/`]`) or zoom in.
 * - `28..47px`: compact (4px) handles preserving center body target.
 * - `>= 48px`: standard (8px) handles.
 */
export function getTrimHandleWidthPx(clipWidthPx: number): 0 | 4 | 8 {
  if (!Number.isFinite(clipWidthPx) || clipWidthPx < 28) return 0
  if (clipWidthPx < 48) return 4
  return 8
}

export function computeFitPxPerSecond(contentDurationUs: number, viewportWidthPx: number): number {
  const usableWidth = Math.max(200, viewportWidthPx - 48)
  const durationSec = Math.max(5, contentDurationUs / MICROSECONDS_PER_SECOND)
  return clampZoom(usableWidth / durationSec)
}

/**
 * Computes zoom and horizontal scroll offset so the selected clips fill the visible timeline viewport.
 */
export function computeFitSelectionViewport(
  tracks: readonly Track[],
  selectedClipIds: readonly string[],
  viewportWidthPx: number
): { pxPerSecond: number; scrollLeftPx: number } | null {
  if (selectedClipIds.length === 0) return null
  const selSet = new Set(selectedClipIds)
  let minStart = Number.POSITIVE_INFINITY
  let maxEnd = 0
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (!selSet.has(clip.id)) continue
      if (clip.timelineStartUs < minStart) minStart = clip.timelineStartUs
      const end = getClipTimelineEndUs(clip)
      if (end > maxEnd) maxEnd = end
    }
  }
  if (!Number.isFinite(minStart) || maxEnd <= minStart) return null
  const spanUs = maxEnd - minStart
  const paddingUs = Math.max(250_000, Math.round(spanUs * 0.12))
  const usableWidth = Math.max(200, viewportWidthPx - 48)
  const pxPerSecond = clampZoom(
    usableWidth / Math.max(0.5, (spanUs + paddingUs * 2) / MICROSECONDS_PER_SECOND)
  )
  const scrollStartUs = Math.max(0, minStart - paddingUs)
  return {
    pxPerSecond,
    scrollLeftPx: Math.max(0, Math.floor(timeUsToPixels(scrollStartUs, pxPerSecond)))
  }
}

/**
 * Computes cursor-anchored zoom so the exact timeline microsecond under `cursorOffsetPx`
 * stays pinned at the same screen X position after zooming.
 */
export function computeCursorZoom(params: {
  currentPxPerSecond: number
  nextPxPerSecond: number
  scrollLeftPx: number
  cursorOffsetPx: number
}): { pxPerSecond: number; scrollLeftPx: number } {
  const clampedNext = clampZoom(params.nextPxPerSecond)
  const safeCurrent = Math.max(MIN_PX_PER_SECOND, params.currentPxPerSecond)
  const contentX = Math.max(0, params.scrollLeftPx + params.cursorOffsetPx)
  const timeUsAtCursor = pixelsToTimeUs(contentX, safeCurrent)
  const nextContentX = timeUsToPixels(timeUsAtCursor, clampedNext)
  return {
    pxPerSecond: clampedNext,
    scrollLeftPx: Math.max(0, Math.round(nextContentX - params.cursorOffsetPx))
  }
}

const RULER_STEPS_SECONDS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600] as const

export function computeRulerStepSeconds(pxPerSecond: number): number {
  const minLabelSpacingPx = 76
  for (const step of RULER_STEPS_SECONDS) {
    if (step * pxPerSecond >= minLabelSpacingPx) {
      return step
    }
  }
  return RULER_STEPS_SECONDS[RULER_STEPS_SECONDS.length - 1] ?? 600
}

export function formatRulerTime(timeUs: number): string {
  if (!Number.isFinite(timeUs) || timeUs <= 0) return '0:00'
  const totalSec = timeUs / MICROSECONDS_PER_SECOND
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = Math.floor(totalSec % 60)
  const tenths = Math.floor((totalSec - Math.floor(totalSec)) * 10 + 1e-6)

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  const base = `${minutes}:${String(seconds).padStart(2, '0')}`
  return tenths > 0 ? `${base}.${tenths}` : base
}

export function formatTimelineTimecode(timeUs: number): string {
  if (!Number.isFinite(timeUs) || timeUs <= 0) return '00:00.00'
  const totalCs = Math.floor((timeUs / 10_000) + 1e-6)
  const cs = totalCs % 100
  const totalSec = Math.floor(totalCs / 100)
  const sec = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const min = totalMin % 60
  const hours = Math.floor(totalMin / 60)
  const base = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${base}` : base
}

export function collectSnapTargetsUs(params: {
  tracks: readonly Track[]
  playheadUs: number
  excludeClipIds?: readonly string[]
  markerTimesUs?: readonly number[]
}): number[] {
  const excluded = new Set(params.excludeClipIds ?? [])
  const targets = new Set<number>([0, Math.max(0, Math.round(params.playheadUs))])
  if (params.markerTimesUs) {
    for (const markerUs of params.markerTimesUs) {
      if (Number.isFinite(markerUs) && markerUs >= 0) {
        targets.add(Math.round(markerUs))
      }
    }
  }
  for (const track of params.tracks) {
    for (const clip of track.clips) {
      if (excluded.has(clip.id)) continue
      targets.add(clip.timelineStartUs)
      targets.add(getClipTimelineEndUs(clip))
    }
  }
  return Array.from(targets).sort((a, b) => a - b)
}

export function snapTimeUs(params: {
  rawTimeUs: number
  targetsUs: readonly number[]
  pxPerSecond: number
  thresholdPx?: number
  enabled: boolean
}): { timeUs: number; snappedToUs: number | null } {
  const clamped = Math.max(0, Math.round(params.rawTimeUs))
  if (!params.enabled || params.targetsUs.length === 0 || params.pxPerSecond <= 0) {
    return { timeUs: clamped, snappedToUs: null }
  }

  const thresholdUs = ((params.thresholdPx ?? SNAP_THRESHOLD_PX) / params.pxPerSecond) * MICROSECONDS_PER_SECOND
  let bestTarget: number | null = null
  let bestDist = thresholdUs + 1

  for (const target of params.targetsUs) {
    const dist = Math.abs(target - clamped)
    if (dist <= thresholdUs && dist < bestDist) {
      bestDist = dist
      bestTarget = target
    }
  }

  return bestTarget !== null
    ? { timeUs: Math.max(0, Math.round(bestTarget)), snappedToUs: bestTarget }
    : { timeUs: clamped, snappedToUs: null }
}

function sortClips(clips: readonly TimelineClip[]): TimelineClip[] {
  return [...clips].sort((a, b) => a.timelineStartUs - b.timelineStartUs || a.id.localeCompare(b.id))
}

function reindexTracks(tracks: readonly Track[]): Track[] {
  return tracks.map((track, order) => ({
    ...track,
    order
  }))
}

export function findClipLocation(
  tracks: readonly Track[],
  clipId: string
): { track: Track; clip: TimelineClip; trackIndex: number; clipIndex: number } | null {
  for (let t = 0; t < tracks.length; t += 1) {
    const track = tracks[t]
    if (!track) continue
    for (let c = 0; c < track.clips.length; c += 1) {
      const clip = track.clips[c]
      if (clip && clip.id === clipId) {
        return { track, clip, trackIndex: t, clipIndex: c }
      }
    }
  }
  return null
}

// --- Track Operations ---

export function addTrack(
  tracks: readonly Track[],
  params: { id: string; type: Track['type']; name?: string }
): Track[] {
  const sameTypeCount = tracks.filter((t) => t.type === params.type).length
  const defaultName = `${params.type === 'video' ? 'Video' : 'Audio'} ${sameTypeCount + 1}`
  const newTrack: Track = {
    id: params.id,
    type: params.type,
    name: params.name?.trim() || defaultName,
    order: tracks.length,
    muted: false,
    hidden: false,
    clips: []
  }
  // Place new video tracks above existing audio tracks (with Video tracks grouped on top).
  if (params.type === 'video') {
    const firstAudioIdx = tracks.findIndex((t) => t.type === 'audio')
    if (firstAudioIdx >= 0) {
      const next = [...tracks]
      next.splice(firstAudioIdx, 0, newTrack)
      return reindexTracks(next)
    }
  }
  return reindexTracks([...tracks, newTrack])
}

export function renameTrack(tracks: readonly Track[], trackId: string, name: string): TimelineOpResult {
  const trimmed = name.trim().slice(0, 120)
  if (!trimmed) {
    return { ok: false, code: 'INVALID_RANGE', message: 'Track name cannot be empty.' }
  }
  if (!tracks.some((t) => t.id === trackId)) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Track not found.' }
  }
  return {
    ok: true,
    tracks: tracks.map((track) => (track.id === trackId ? { ...track, name: trimmed } : track))
  }
}

export function toggleTrackMuted(tracks: readonly Track[], trackId: string): Track[] {
  return tracks.map((track) =>
    track.id === trackId && track.type === 'audio' ? { ...track, muted: !track.muted } : track
  )
}

export function toggleTrackHidden(tracks: readonly Track[], trackId: string): Track[] {
  return tracks.map((track) =>
    track.id === trackId && track.type === 'video' ? { ...track, hidden: !track.hidden } : track
  )
}

export function reorderTracks(
  tracks: readonly Track[],
  trackId: string,
  direction: 'up' | 'down'
): Track[] {
  const index = tracks.findIndex((t) => t.id === trackId)
  if (index < 0) return [...tracks]
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= tracks.length) return [...tracks]

  const next = [...tracks]
  const [moved] = next.splice(index, 1)
  if (!moved) return [...tracks]
  next.splice(targetIndex, 0, moved)
  return reindexTracks(next)
}

export function removeTrack(
  tracks: readonly Track[],
  trackId: string,
  options?: { force?: boolean }
): TimelineOpResult {
  if (tracks.length <= 1) {
    return {
      ok: false,
      code: 'LAST_TRACK',
      message: 'A project must keep at least one track.'
    }
  }
  const target = tracks.find((t) => t.id === trackId)
  if (!target) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Track not found.' }
  }
  if (target.clips.length > 0 && !options?.force) {
    return {
      ok: false,
      code: 'TRACK_NOT_EMPTY',
      message: `Track "${target.name}" contains ${target.clips.length} clip(s). Confirm removal to delete them from the timeline.`
    }
  }
  return {
    ok: true,
    tracks: reindexTracks(tracks.filter((t) => t.id !== trackId))
  }
}

// --- Clip Operations ---

export function addClipToTrack(params: {
  tracks: readonly Track[]
  asset: MediaAsset
  trackId: string
  timelineStartUs: number
  generateId: () => string
}): TimelineOpResult {
  const targetTrack = params.tracks.find((t) => t.id === params.trackId)
  if (!targetTrack) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Target track not found.' }
  }

  if (!isAssetCompatibleWithTrack(params.asset.mediaType, targetTrack.type)) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRACK',
      message: `Cannot place ${params.asset.mediaType} media on a ${targetTrack.type} track.`
    }
  }

  const durationUs =
    params.asset.mediaType === 'image'
      ? DEFAULT_IMAGE_DURATION_US
      : Math.max(0, Math.round(params.asset.durationUs))

  if (durationUs <= 0) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Cannot place an asset with zero duration on the timeline.'
    }
  }

  const clip: TimelineClip = {
    id: params.generateId(),
    assetId: params.asset.id,
    timelineStartUs: Math.max(0, Math.round(params.timelineStartUs)),
    sourceStartUs: 0,
    sourceEndUs: durationUs,
    playbackRate: 1
  }

  return {
    ok: true,
    createdClipId: clip.id,
    tracks: params.tracks.map((track) =>
      track.id === targetTrack.id ? { ...track, clips: sortClips([...track.clips, clip]) } : track
    )
  }
}

export function moveClip(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  clipId: string
  targetTrackId: string
  newTimelineStartUs: number
}): TimelineOpResult {
  const location = findClipLocation(params.tracks, params.clipId)
  if (!location) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }

  const targetTrack = params.tracks.find((t) => t.id === params.targetTrackId)
  if (!targetTrack) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Target track not found.' }
  }

  const asset = params.assets.find((a) => a.id === location.clip.assetId)
  if (!asset) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Source asset not found.' }
  }

  if (!isAssetCompatibleWithTrack(asset.mediaType, targetTrack.type)) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRACK',
      message: `Cannot move ${asset.mediaType} clip onto a ${targetTrack.type} track.`
    }
  }

  const updatedClip: TimelineClip = {
    ...location.clip,
    timelineStartUs: Math.max(0, Math.round(params.newTimelineStartUs))
  }

  return {
    ok: true,
    tracks: params.tracks.map((track) => {
      if (track.id === location.track.id && track.id === targetTrack.id) {
        return {
          ...track,
          clips: sortClips(track.clips.map((c) => (c.id === updatedClip.id ? updatedClip : c)))
        }
      }
      if (track.id === location.track.id) {
        return { ...track, clips: track.clips.filter((c) => c.id !== updatedClip.id) }
      }
      if (track.id === targetTrack.id) {
        return { ...track, clips: sortClips([...track.clips, updatedClip]) }
      }
      return track
    })
  }
}

export function trimClipLeft(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  clipId: string
  newTimelineStartUs: number
  minDurationUs?: number
}): TimelineOpResult {
  const location = findClipLocation(params.tracks, params.clipId)
  if (!location) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }

  const asset = params.assets.find((a) => a.id === location.clip.assetId)
  if (!asset) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Source asset not found.' }
  }

  const { clip } = location
  const rate = clip.playbackRate > 0 ? clip.playbackRate : 1
  const minTimelineUs = params.minDurationUs ?? MIN_CLIP_DURATION_US
  const minSourceUs = Math.max(1, Math.round(minTimelineUs * rate))
  const origEndUs = getClipTimelineEndUs(clip)

  const requestedStartUs = Math.max(0, Math.round(params.newTimelineStartUs))
  const maxStartUs = Math.max(0, origEndUs - minTimelineUs)
  let nextTimelineStartUs = Math.min(requestedStartUs, maxStartUs)
  const deltaTimelineUs = nextTimelineStartUs - clip.timelineStartUs
  let nextSourceStartUs = Math.round(clip.sourceStartUs + deltaTimelineUs * rate)

  // Cannot trim left before source start 0.
  if (nextSourceStartUs < 0) {
    nextSourceStartUs = 0
    const clampedTimelineDelta = Math.round((0 - clip.sourceStartUs) / rate)
    nextTimelineStartUs = Math.max(0, clip.timelineStartUs + clampedTimelineDelta)
  }

  if (clip.sourceEndUs - nextSourceStartUs < minSourceUs) {
    nextSourceStartUs = Math.max(0, clip.sourceEndUs - minSourceUs)
    const remainingTimelineDur = Math.max(1, Math.round((clip.sourceEndUs - nextSourceStartUs) / rate))
    nextTimelineStartUs = Math.max(0, origEndUs - remainingTimelineDur)
  }

  if (clip.sourceEndUs <= nextSourceStartUs) {
    return { ok: false, code: 'INVALID_RANGE', message: 'Clip duration must be positive.' }
  }

  const updatedClip: TimelineClip = {
    ...clip,
    timelineStartUs: nextTimelineStartUs,
    sourceStartUs: nextSourceStartUs
  }

  return {
    ok: true,
    tracks: params.tracks.map((track) =>
      track.id === location.track.id
        ? {
            ...track,
            clips: sortClips(track.clips.map((c) => (c.id === updatedClip.id ? updatedClip : c)))
          }
        : track
    )
  }
}

export function trimClipRight(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  clipId: string
  newTimelineEndUs: number
  minDurationUs?: number
}): TimelineOpResult {
  const location = findClipLocation(params.tracks, params.clipId)
  if (!location) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }

  const asset = params.assets.find((a) => a.id === location.clip.assetId)
  if (!asset) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Source asset not found.' }
  }

  const { clip } = location
  const rate = clip.playbackRate > 0 ? clip.playbackRate : 1
  const minTimelineUs = params.minDurationUs ?? MIN_CLIP_DURATION_US
  const minSourceUs = Math.max(1, Math.round(minTimelineUs * rate))

  const requestedTimelineDurUs = Math.max(minTimelineUs, Math.round(params.newTimelineEndUs) - clip.timelineStartUs)
  let nextSourceEndUs = Math.round(clip.sourceStartUs + requestedTimelineDurUs * rate)

  // Bound video/audio trimming to actual source media length; images can extend freely.
  if (asset.mediaType !== 'image' && asset.durationUs > 0) {
    nextSourceEndUs = Math.min(nextSourceEndUs, asset.durationUs)
  }

  if (nextSourceEndUs - clip.sourceStartUs < minSourceUs) {
    nextSourceEndUs = clip.sourceStartUs + minSourceUs
    if (asset.mediaType !== 'image' && asset.durationUs > 0) {
      nextSourceEndUs = Math.min(nextSourceEndUs, asset.durationUs)
    }
  }

  if (nextSourceEndUs <= clip.sourceStartUs) {
    return { ok: false, code: 'INVALID_RANGE', message: 'Clip duration must be positive.' }
  }

  const updatedClip: TimelineClip = {
    ...clip,
    sourceEndUs: nextSourceEndUs
  }

  return {
    ok: true,
    tracks: params.tracks.map((track) =>
      track.id === location.track.id
        ? {
            ...track,
            clips: sortClips(track.clips.map((c) => (c.id === updatedClip.id ? updatedClip : c)))
          }
        : track
    )
  }
}

export function splitClipAtPlayhead(params: {
  tracks: readonly Track[]
  clipId: string
  splitTimeUs: number
  generateId: () => string
  minDurationUs?: number
}): TimelineOpResult {
  const location = findClipLocation(params.tracks, params.clipId)
  if (!location) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }

  const { clip } = location
  const rate = clip.playbackRate > 0 ? clip.playbackRate : 1
  const minTimelineUs = params.minDurationUs ?? MIN_CLIP_DURATION_US
  const startUs = clip.timelineStartUs
  const endUs = getClipTimelineEndUs(clip)
  const splitUs = Math.round(params.splitTimeUs)

  if (splitUs <= startUs + minTimelineUs || splitUs >= endUs - minTimelineUs) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Move the playhead inside the clip before splitting.'
    }
  }

  const leftTimelineOffsetUs = splitUs - startUs
  const splitSourceUs = Math.round(clip.sourceStartUs + leftTimelineOffsetUs * rate)

  if (splitSourceUs <= clip.sourceStartUs || splitSourceUs >= clip.sourceEndUs) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Split point does not produce two valid source ranges.'
    }
  }

  const leftClip: TimelineClip = {
    ...clip,
    sourceEndUs: splitSourceUs
  }

  // Exact contiguous start computed from left clip duration to prevent gaps/overlaps.
  const rightClip: TimelineClip = {
    id: params.generateId(),
    assetId: clip.assetId,
    timelineStartUs: leftClip.timelineStartUs + getClipTimelineDurationUs(leftClip),
    sourceStartUs: splitSourceUs,
    sourceEndUs: clip.sourceEndUs,
    playbackRate: clip.playbackRate
  }

  return {
    ok: true,
    splitRightClipId: rightClip.id,
    tracks: params.tracks.map((track) =>
      track.id === location.track.id
        ? {
            ...track,
            clips: sortClips([
              ...track.clips.filter((c) => c.id !== clip.id),
              leftClip,
              rightClip
            ])
          }
        : track
    )
  }
}

export function deleteClips(tracks: readonly Track[], clipIds: readonly string[]): Track[] {
  const removeSet = new Set(clipIds)
  if (removeSet.size === 0) return [...tracks]
  return tracks.map((track) => ({
    ...track,
    clips: track.clips.filter((clip) => !removeSet.has(clip.id))
  }))
}

export function updateClipProperties(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  clipId: string
  patch: Partial<Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>>
}): TimelineOpResult {
  const location = findClipLocation(params.tracks, params.clipId)
  if (!location) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }

  const asset = params.assets.find((a) => a.id === location.clip.assetId)
  if (!asset) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Source asset not found.' }
  }

  const nextStart =
    params.patch.timelineStartUs !== undefined
      ? Math.max(0, Math.round(params.patch.timelineStartUs))
      : location.clip.timelineStartUs
  const nextSourceStart =
    params.patch.sourceStartUs !== undefined
      ? Math.max(0, Math.round(params.patch.sourceStartUs))
      : location.clip.sourceStartUs
  let nextSourceEnd =
    params.patch.sourceEndUs !== undefined
      ? Math.round(params.patch.sourceEndUs)
      : location.clip.sourceEndUs
  const nextRate =
    params.patch.playbackRate !== undefined
      ? Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, params.patch.playbackRate))
      : location.clip.playbackRate

  if (asset.mediaType !== 'image' && asset.durationUs > 0) {
    nextSourceEnd = Math.min(nextSourceEnd, asset.durationUs)
  }

  if (nextSourceEnd <= nextSourceStart) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Source end must be greater than source start.'
    }
  }

  const updatedClip: TimelineClip = {
    ...location.clip,
    timelineStartUs: nextStart,
    sourceStartUs: nextSourceStart,
    sourceEndUs: nextSourceEnd,
    playbackRate: Number(nextRate.toFixed(3))
  }

  return {
    ok: true,
    tracks: params.tracks.map((track) =>
      track.id === location.track.id
        ? {
            ...track,
            clips: sortClips(track.clips.map((c) => (c.id === updatedClip.id ? updatedClip : c)))
          }
        : track
    )
  }
}

/**
 * Returns a specific human-readable referential integrity error, or `null` if every
 * track and clip satisfies canonical ReelX invariants.
 */
export function findTrackReferentialIntegrityError(
  tracks: readonly Track[],
  assets: readonly MediaAsset[]
): string | null {
  const assetIds = new Set(assets.map((asset) => asset.id))
  const trackIds = new Set<string>()
  const clipIds = new Set<string>()

  for (const track of tracks) {
    if (trackIds.has(track.id)) {
      return `Duplicate track id "${track.id}".`
    }
    trackIds.add(track.id)

    for (const clip of track.clips) {
      if (clipIds.has(clip.id)) {
        return `Duplicate clip id "${clip.id}" on track "${track.id}".`
      }
      clipIds.add(clip.id)
      if (!assetIds.has(clip.assetId)) {
        return `Clip "${clip.id}" on track "${track.id}" references missing asset "${clip.assetId}".`
      }
      if (clip.timelineStartUs < 0 || clip.sourceStartUs < 0 || clip.sourceEndUs <= clip.sourceStartUs) {
        return `Clip "${clip.id}" on track "${track.id}" has invalid timing bounds (timelineStartUs=${clip.timelineStartUs}, sourceStartUs=${clip.sourceStartUs}, sourceEndUs=${clip.sourceEndUs}).`
      }
      if (!Number.isFinite(clip.playbackRate) || clip.playbackRate <= 0) {
        return `Clip "${clip.id}" on track "${track.id}" has invalid playbackRate (${clip.playbackRate}).`
      }
    }
  }
  return null
}

/**
 * Validates that every clip in a tracks array references an existing asset in `assets`.
 */
export function areTracksReferentiallyValid(
  tracks: readonly Track[],
  assets: readonly MediaAsset[]
): boolean {
  return findTrackReferentialIntegrityError(tracks, assets) === null
}

// --- M17 Professional Editing Operations (pure, atomic, deterministic, integer-microsecond) ---

export interface ClipboardClipEntry {
  clip: TimelineClip
  trackType: Track['type']
  sourceTrackId: string
  relativeStartUs: number
}

function isTrackLocked(trackId: string, lockedTrackIds?: readonly string[]): boolean {
  if (!lockedTrackIds || lockedTrackIds.length === 0) return false
  return lockedTrackIds.includes(trackId)
}

function lockedTrackError(tracks: readonly Track[], trackId: string): TimelineOpResult {
  const name = tracks.find((t) => t.id === trackId)?.name ?? trackId
  return {
    ok: false,
    code: 'TRACK_LOCKED',
    message: `Track "${name}" is locked. Unlock it before editing.`
  }
}

/**
 * Moves multiple clips together as one atomic batch, preserving exact relative timing offsets
 * and validating target track compatibility & lock state before returning any updated tracks.
 */
export function moveClipsBatch(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  moves: readonly { clipId: string; targetTrackId: string; newTimelineStartUs: number }[]
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  if (params.moves.length === 0) {
    return { ok: true, tracks: [...params.tracks] }
  }

  const assetMap = new Map(params.assets.map((a) => [a.id, a]))
  const trackMap = new Map(params.tracks.map((t) => [t.id, t]))
  const resolved: Array<{
    clip: TimelineClip
    originTrackId: string
    targetTrackId: string
    newStartUs: number
  }> = []
  const seenClipIds = new Set<string>()

  for (const move of params.moves) {
    if (seenClipIds.has(move.clipId)) continue
    seenClipIds.add(move.clipId)

    const loc = findClipLocation(params.tracks, move.clipId)
    if (!loc) {
      return { ok: false, code: 'INVALID_TARGET', message: `Clip "${move.clipId}" not found.` }
    }
    if (isTrackLocked(loc.track.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, loc.track.id)
    }
    const targetTrack = trackMap.get(move.targetTrackId)
    if (!targetTrack) {
      return { ok: false, code: 'INVALID_TARGET', message: 'Target track not found.' }
    }
    if (isTrackLocked(targetTrack.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, targetTrack.id)
    }
    const asset = assetMap.get(loc.clip.assetId)
    if (!asset) {
      return { ok: false, code: 'INVALID_TARGET', message: 'Source asset not found.' }
    }
    if (!isAssetCompatibleWithTrack(asset.mediaType, targetTrack.type)) {
      return {
        ok: false,
        code: 'INCOMPATIBLE_TRACK',
        message: `Cannot move ${asset.mediaType} clip onto a ${targetTrack.type} track.`
      }
    }
    resolved.push({
      clip: loc.clip,
      originTrackId: loc.track.id,
      targetTrackId: targetTrack.id,
      newStartUs: Math.max(0, Math.round(move.newTimelineStartUs))
    })
  }

  const movingIds = new Set(resolved.map((r) => r.clip.id))
  const additions = new Map<string, TimelineClip[]>()
  for (const item of resolved) {
    const updated: TimelineClip = {
      ...item.clip,
      timelineStartUs: item.newStartUs
    }
    const list = additions.get(item.targetTrackId) ?? []
    list.push(updated)
    additions.set(item.targetTrackId, list)
  }

  const nextTracks = params.tracks.map((track) => {
    const remaining = track.clips.filter((c) => !movingIds.has(c.id))
    const added = additions.get(track.id)
    if (!added && remaining.length === track.clips.length) {
      return track
    }
    return {
      ...track,
      clips: sortClips([...remaining, ...(added ?? [])])
    }
  })

  const integrityErr = findTrackReferentialIntegrityError(nextTracks, params.assets)
  if (integrityErr) {
    return { ok: false, code: 'INVALID_TARGET', message: integrityErr }
  }
  return { ok: true, tracks: nextTracks }
}

/**
 * Insert edit: places a new clip at `insertTimeUs` on `trackId` and ripples all clips
 * starting at or after `insertTimeUs` forward by the inserted clip's duration.
 * If `insertTimeUs` falls inside an existing clip, that clip is split cleanly at `insertTimeUs`.
 */
export function insertClipAtPosition(params: {
  tracks: readonly Track[]
  asset: MediaAsset
  trackId: string
  insertTimeUs: number
  generateId: () => string
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  if (isTrackLocked(params.trackId, params.lockedTrackIds)) {
    return lockedTrackError(params.tracks, params.trackId)
  }
  const targetTrack = params.tracks.find((t) => t.id === params.trackId)
  if (!targetTrack) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Target track not found.' }
  }
  if (!isAssetCompatibleWithTrack(params.asset.mediaType, targetTrack.type)) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRACK',
      message: `Cannot insert ${params.asset.mediaType} media on a ${targetTrack.type} track.`
    }
  }
  const durationUs =
    params.asset.mediaType === 'image'
      ? DEFAULT_IMAGE_DURATION_US
      : Math.max(0, Math.round(params.asset.durationUs))
  if (durationUs <= 0) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Cannot insert an asset with zero duration.'
    }
  }

  const insertUs = Math.max(0, Math.round(params.insertTimeUs))
  const insertedClip: TimelineClip = {
    id: params.generateId(),
    assetId: params.asset.id,
    timelineStartUs: insertUs,
    sourceStartUs: 0,
    sourceEndUs: durationUs,
    playbackRate: 1
  }

  const nextClips: TimelineClip[] = []
  for (const clip of targetTrack.clips) {
    const endUs = getClipTimelineEndUs(clip)
    if (endUs <= insertUs) {
      nextClips.push(clip)
    } else if (clip.timelineStartUs >= insertUs) {
      nextClips.push({ ...clip, timelineStartUs: clip.timelineStartUs + durationUs })
    } else {
      // Insert point splits this clip cleanly so nothing is lost.
      const rate = clip.playbackRate > 0 ? clip.playbackRate : 1
      const splitSourceUs = Math.round(clip.sourceStartUs + (insertUs - clip.timelineStartUs) * rate)
      if (splitSourceUs > clip.sourceStartUs && splitSourceUs < clip.sourceEndUs) {
        const left: TimelineClip = { ...clip, sourceEndUs: splitSourceUs }
        const right: TimelineClip = {
          id: params.generateId(),
          assetId: clip.assetId,
          timelineStartUs: insertUs + durationUs,
          sourceStartUs: splitSourceUs,
          sourceEndUs: clip.sourceEndUs,
          playbackRate: clip.playbackRate
        }
        nextClips.push(left, right)
      } else {
        nextClips.push({ ...clip, timelineStartUs: clip.timelineStartUs + durationUs })
      }
    }
  }
  nextClips.push(insertedClip)

  return {
    ok: true,
    createdClipId: insertedClip.id,
    createdClipIds: [insertedClip.id],
    tracks: params.tracks.map((track) =>
      track.id === targetTrack.id ? { ...track, clips: sortClips(nextClips) } : track
    )
  }
}

/**
 * Overwrite edit: places a new clip at `[targetTimeUs, targetTimeUs + durationUs)` on `trackId`
 * and deterministically trims, splits, or removes any overlapping portion of existing clips.
 */
export function overwriteClipAtPosition(params: {
  tracks: readonly Track[]
  asset: MediaAsset
  trackId: string
  targetTimeUs: number
  generateId: () => string
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  if (isTrackLocked(params.trackId, params.lockedTrackIds)) {
    return lockedTrackError(params.tracks, params.trackId)
  }
  const targetTrack = params.tracks.find((t) => t.id === params.trackId)
  if (!targetTrack) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Target track not found.' }
  }
  if (!isAssetCompatibleWithTrack(params.asset.mediaType, targetTrack.type)) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRACK',
      message: `Cannot overwrite with ${params.asset.mediaType} media on a ${targetTrack.type} track.`
    }
  }
  const durationUs =
    params.asset.mediaType === 'image'
      ? DEFAULT_IMAGE_DURATION_US
      : Math.max(0, Math.round(params.asset.durationUs))
  if (durationUs <= 0) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: 'Cannot place an asset with zero duration.'
    }
  }

  const ovStart = Math.max(0, Math.round(params.targetTimeUs))
  const ovEnd = ovStart + durationUs
  const newClip: TimelineClip = {
    id: params.generateId(),
    assetId: params.asset.id,
    timelineStartUs: ovStart,
    sourceStartUs: 0,
    sourceEndUs: durationUs,
    playbackRate: 1
  }

  const nextClips: TimelineClip[] = []
  for (const clip of targetTrack.clips) {
    const clipStart = clip.timelineStartUs
    const clipEnd = getClipTimelineEndUs(clip)
    const rate = clip.playbackRate > 0 ? clip.playbackRate : 1

    // Disjoint — keep untouched
    if (clipEnd <= ovStart || clipStart >= ovEnd) {
      nextClips.push(clip)
      continue
    }
    // Completely covered — remove
    if (clipStart >= ovStart && clipEnd <= ovEnd) {
      continue
    }
    // Keep left remnant if any
    if (clipStart < ovStart) {
      const leftSourceEnd = Math.round(clip.sourceStartUs + (ovStart - clipStart) * rate)
      if (leftSourceEnd > clip.sourceStartUs) {
        nextClips.push({ ...clip, sourceEndUs: leftSourceEnd })
      }
    }
    // Keep right remnant if any
    if (clipEnd > ovEnd) {
      const rightSourceStart = Math.round(clip.sourceStartUs + (ovEnd - clipStart) * rate)
      if (clip.sourceEndUs > rightSourceStart) {
        const rightId = clipStart < ovStart ? params.generateId() : clip.id
        nextClips.push({
          id: rightId,
          assetId: clip.assetId,
          timelineStartUs: ovEnd,
          sourceStartUs: rightSourceStart,
          sourceEndUs: clip.sourceEndUs,
          playbackRate: clip.playbackRate
        })
      }
    }
  }
  nextClips.push(newClip)

  return {
    ok: true,
    createdClipId: newClip.id,
    createdClipIds: [newClip.id],
    tracks: params.tracks.map((track) =>
      track.id === targetTrack.id ? { ...track, clips: sortClips(nextClips) } : track
    )
  }
}

/**
 * Lift delete: removes selected clips while leaving their timeline gap intact.
 * Enforces track lock rules atomically.
 */
export function liftDeleteClips(params: {
  tracks: readonly Track[]
  clipIds: readonly string[]
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  if (params.clipIds.length === 0) {
    return { ok: true, tracks: [...params.tracks] }
  }
  for (const clipId of params.clipIds) {
    const loc = findClipLocation(params.tracks, clipId)
    if (loc && isTrackLocked(loc.track.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, loc.track.id)
    }
  }
  return {
    ok: true,
    tracks: deleteClips(params.tracks, params.clipIds)
  }
}

/**
 * Ripple delete: removes selected clips and shifts subsequent clips on each affected track
 * leftward by the exact merged duration of removed intervals ahead of them (zero double-shift).
 */
export function rippleDeleteClips(params: {
  tracks: readonly Track[]
  clipIds: readonly string[]
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  const removeSet = new Set(params.clipIds)
  if (removeSet.size === 0) {
    return { ok: true, tracks: [...params.tracks] }
  }

  for (const clipId of removeSet) {
    const loc = findClipLocation(params.tracks, clipId)
    if (loc && isTrackLocked(loc.track.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, loc.track.id)
    }
  }

  const nextTracks = params.tracks.map((track) => {
    const removed = track.clips.filter((c) => removeSet.has(c.id))
    if (removed.length === 0) return track

    // Merge removed timeline ranges [start, end) so overlapping removed clips never double-shift.
    const rawRanges = removed
      .map((c) => ({ start: c.timelineStartUs, end: getClipTimelineEndUs(c) }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
    const merged: Array<{ start: number; end: number }> = []
    for (const r of rawRanges) {
      const prev = merged[merged.length - 1]
      if (!prev || r.start > prev.end) {
        merged.push({ ...r })
      } else if (r.end > prev.end) {
        prev.end = r.end
      }
    }

    const kept = track.clips
      .filter((c) => !removeSet.has(c.id))
      .map((clip) => {
        let shiftUs = 0
        for (const hole of merged) {
          if (hole.end <= clip.timelineStartUs) {
            shiftUs += hole.end - hole.start
          } else if (hole.start < clip.timelineStartUs) {
            shiftUs += clip.timelineStartUs - hole.start
          }
        }
        if (shiftUs <= 0) return clip
        return {
          ...clip,
          timelineStartUs: Math.max(0, clip.timelineStartUs - shiftUs)
        }
      })

    return {
      ...track,
      clips: sortClips(kept)
    }
  })

  return { ok: true, tracks: nextTracks }
}

/**
 * Duplicates selected clips cleanly immediately after each track's selected span.
 */
export function duplicateClips(params: {
  tracks: readonly Track[]
  clipIds: readonly string[]
  generateId: () => string
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  const targetSet = new Set(params.clipIds)
  if (targetSet.size === 0) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Select at least one clip to duplicate.' }
  }

  for (const clipId of targetSet) {
    const loc = findClipLocation(params.tracks, clipId)
    if (loc && isTrackLocked(loc.track.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, loc.track.id)
    }
  }

  const createdClipIds: string[] = []
  const nextTracks = params.tracks.map((track) => {
    const selected = track.clips.filter((c) => targetSet.has(c.id))
    if (selected.length === 0) return track

    const minStart = Math.min(...selected.map((c) => c.timelineStartUs))
    const maxEnd = Math.max(...selected.map((c) => getClipTimelineEndUs(c)))
    const spanUs = Math.max(1, maxEnd - minStart)
    const copies: TimelineClip[] = selected.map((c) => {
      const id = params.generateId()
      createdClipIds.push(id)
      return {
        ...c,
        id,
        timelineStartUs: c.timelineStartUs + spanUs
      }
    })
    return {
      ...track,
      clips: sortClips([...track.clips, ...copies])
    }
  })

  if (createdClipIds.length === 0) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Selected clips were not found.' }
  }
  return {
    ok: true,
    createdClipIds,
    createdClipId: createdClipIds[0],
    tracks: nextTracks
  }
}

/**
 * Pastes copied/cut clipboard clips starting at `targetTimeUs`, preserving exact relative offsets,
 * source in/out ranges, playback rates, and track-type compatibility.
 */
export function pasteClipsAtTime(params: {
  tracks: readonly Track[]
  assets: readonly MediaAsset[]
  entries: readonly ClipboardClipEntry[]
  targetTimeUs: number
  preferredTrackId?: string | null
  generateId: () => string
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  if (params.entries.length === 0) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clipboard is empty.' }
  }

  const assetIds = new Set(params.assets.map((a) => a.id))
  const trackMap = new Map(params.tracks.map((t) => [t.id, t]))
  const baseStartUs = Math.max(0, Math.round(params.targetTimeUs))
  const additions = new Map<string, TimelineClip[]>()
  const createdClipIds: string[] = []

  const preferredTrack = params.preferredTrackId ? trackMap.get(params.preferredTrackId) : undefined

  for (const entry of params.entries) {
    if (!assetIds.has(entry.clip.assetId)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        message: 'A copied clip references a media asset that is no longer in the project.'
      }
    }
    const origTrack = trackMap.get(entry.sourceTrackId)
    let destTrack: Track | undefined
    if (preferredTrack && preferredTrack.type === entry.trackType && params.entries.every((e) => e.trackType === entry.trackType)) {
      destTrack = preferredTrack
    } else if (origTrack && origTrack.type === entry.trackType) {
      destTrack = origTrack
    } else {
      destTrack = params.tracks.find((t) => t.type === entry.trackType)
    }

    if (!destTrack) {
      return {
        ok: false,
        code: 'INCOMPATIBLE_TRACK',
        message: `No compatible ${entry.trackType} track is available to paste.`
      }
    }
    if (isTrackLocked(destTrack.id, params.lockedTrackIds)) {
      return lockedTrackError(params.tracks, destTrack.id)
    }

    const id = params.generateId()
    createdClipIds.push(id)
    const list = additions.get(destTrack.id) ?? []
    list.push({
      ...entry.clip,
      id,
      timelineStartUs: baseStartUs + Math.max(0, Math.round(entry.relativeStartUs))
    })
    additions.set(destTrack.id, list)
  }

  const nextTracks = params.tracks.map((track) => {
    const added = additions.get(track.id)
    if (!added) return track
    return {
      ...track,
      clips: sortClips([...track.clips, ...added])
    }
  })

  return {
    ok: true,
    createdClipIds,
    createdClipId: createdClipIds[0],
    tracks: nextTracks
  }
}

/**
 * Swaps a clip cleanly with its immediate adjacent neighbor on the same track.
 * Preserves exact source in/out, playbackRate, assetId, and stable clip IDs (including AI clip IDs).
 */
export function swapAdjacentClip(params: {
  tracks: readonly Track[]
  clipId: string
  direction: 'left' | 'right'
  lockedTrackIds?: readonly string[]
}): TimelineOpResult {
  const loc = findClipLocation(params.tracks, params.clipId)
  if (!loc) {
    return { ok: false, code: 'INVALID_TARGET', message: 'Clip not found.' }
  }
  if (isTrackLocked(loc.track.id, params.lockedTrackIds)) {
    return lockedTrackError(params.tracks, loc.track.id)
  }

  const sorted = sortClips(loc.track.clips)
  const idx = sorted.findIndex((c) => c.id === params.clipId)
  const neighborIdx = params.direction === 'left' ? idx - 1 : idx + 1
  if (idx < 0 || neighborIdx < 0 || neighborIdx >= sorted.length) {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      message: `No adjacent clip to the ${params.direction} to swap with.`
    }
  }

  const a = params.direction === 'left' ? sorted[neighborIdx]! : sorted[idx]!
  const b = params.direction === 'left' ? sorted[idx]! : sorted[neighborIdx]!
  const gapUs = Math.max(0, b.timelineStartUs - getClipTimelineEndUs(a))
  const slotStartUs = a.timelineStartUs
  const bDurUs = getClipTimelineDurationUs(b)

  const newB: TimelineClip = { ...b, timelineStartUs: slotStartUs }
  const newA: TimelineClip = { ...a, timelineStartUs: slotStartUs + bDurUs + gapUs }

  return {
    ok: true,
    tracks: params.tracks.map((track) => {
      if (track.id !== loc.track.id) return track
      const replaced = track.clips.map((c) => {
        if (c.id === a.id) return newA
        if (c.id === b.id) return newB
        return c
      })
      return { ...track, clips: sortClips(replaced) }
    })
  }
}
