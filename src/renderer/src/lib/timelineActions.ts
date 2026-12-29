import type { TimelineClip, Track } from '@shared/project'
import { splitEffectStackForClip } from '@shared/effectStack'
import {
  addClipToTrack,
  addTrack,
  duplicateClips,
  findClipLocation,
  getClipTimelineEndUs,
  getFrameDurationUs,
  getMinClipDurationUs,
  insertClipAtPosition,
  isAssetCompatibleWithTrack,
  liftDeleteClips,
  moveClip,
  moveClipsBatch,
  overwriteClipAtPosition,
  pasteClipsAtTime,
  removeTrack,
  renameTrack,
  reorderTracks,
  rippleDeleteClips,
  splitClipAtPlayhead,
  swapAdjacentClip,
  toggleTrackHidden,
  toggleTrackMuted,
  trimClipLeft,
  trimClipRight,
  updateClipProperties,
  type ClipboardClipEntry
} from '@shared/timeline'
import { useMediaStore } from '../store/mediaStore'
import { useProjectStore } from '../store/projectStore'
import { useTimelineStore } from '../store/timelineStore'

function generateTimelineId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16)
}

function syncSelectionWithTracks(tracks: readonly Track[]): void {
  const trackIds = tracks.map((t) => t.id)
  const clipIds = tracks.flatMap((t) => t.clips.map((c) => c.id))
  useTimelineStore.getState().pruneMissingSelection(trackIds, clipIds)
}

function ensureUnlocked(tracks: readonly Track[], trackId: string): boolean {
  const locked = useTimelineStore.getState().lockedTrackIds
  if (!locked.includes(trackId)) return true
  const name = tracks.find((t) => t.id === trackId)?.name ?? 'Track'
  useProjectStore.getState().setError(`Track "${name}" is locked. Unlock it before editing.`)
  return false
}

/**
 * Orchestrates pure timeline operations against the canonical project store
 * with bounded undo/redo, track-lock enforcement, and consistent selection state.
 */
export const timelineActions = {
  addTrack(type: Track['type'], name?: string): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const nextId = generateTimelineId()
    const nextTracks = addTrack(project.tracks, { id: nextId, type, name })
    const res = useProjectStore.getState().commitTracks(nextTracks)
    if (res.ok) {
      useTimelineStore.getState().selectTrack(nextId)
      useProjectStore.getState().setError(null)
    } else {
      useProjectStore.getState().setError(res.reason)
    }
  },

  renameTrack(trackId: string, name: string): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    if (!ensureUnlocked(project.tracks, trackId)) return false
    const res = renameTrack(project.tracks, trackId, name)
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  toggleTrackLocked(trackId: string): void {
    useTimelineStore.getState().toggleTrackLocked(trackId)
    useProjectStore.getState().setError(null)
  },

  toggleTrackMuted(trackId: string): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const next = toggleTrackMuted(project.tracks, trackId)
    useProjectStore.getState().commitTracks(next)
  },

  /**
   * Audio track Solo: stores pre-solo mute state on first solo so un-soloing the last track
   * restores every audio track's prior mute state while keeping `.reelx.json` at schemaVersion 1.
   */
  toggleTrackSolo(trackId: string): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const target = project.tracks.find((t) => t.id === trackId && t.type === 'audio')
    if (!target) return

    const ts = useTimelineStore.getState()
    const isCurrentlySolo = ts.soloTrackIds.includes(trackId)
    const nextSoloIds = isCurrentlySolo
      ? ts.soloTrackIds.filter((id) => id !== trackId)
      : [...ts.soloTrackIds, trackId]

    let savedMuted = ts.preSoloMutedByTrackId
    if (ts.soloTrackIds.length === 0 && !isCurrentlySolo) {
      savedMuted = {}
      for (const t of project.tracks) {
        if (t.type === 'audio') savedMuted[t.id] = t.muted
      }
    }

    const nextTracks =
      nextSoloIds.length === 0
        ? project.tracks.map((t) =>
            t.type === 'audio' ? { ...t, muted: savedMuted[t.id] ?? false } : t
          )
        : project.tracks.map((t) =>
            t.type === 'audio' ? { ...t, muted: !nextSoloIds.includes(t.id) } : t
          )

    const commit = useProjectStore.getState().commitTracks(nextTracks)
    if (commit.ok) {
      ts.setSoloState(nextSoloIds, nextSoloIds.length === 0 ? {} : savedMuted)
      useProjectStore.getState().setError(null)
    } else {
      useProjectStore.getState().setError(commit.reason)
    }
  },

  toggleTrackHidden(trackId: string): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const next = toggleTrackHidden(project.tracks, trackId)
    useProjectStore.getState().commitTracks(next)
  },

  reorderTrack(trackId: string, direction: 'up' | 'down'): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const next = reorderTracks(project.tracks, trackId, direction)
    useProjectStore.getState().commitTracks(next)
  },

  removeTrack(
    trackId: string,
    force = false
  ): { ok: true } | { ok: false; needsConfirm: boolean; message: string } {
    const project = useProjectStore.getState().activeProject
    if (!project) return { ok: false, needsConfirm: false, message: 'No active project.' }
    if (!ensureUnlocked(project.tracks, trackId)) {
      return { ok: false, needsConfirm: false, message: 'Unlock the track before removing it.' }
    }
    const res = removeTrack(project.tracks, trackId, { force })
    if (!res.ok) {
      if (res.code === 'TRACK_NOT_EMPTY') {
        return { ok: false, needsConfirm: true, message: res.message }
      }
      useProjectStore.getState().setError(res.message)
      return { ok: false, needsConfirm: false, message: res.message }
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return { ok: false, needsConfirm: false, message: commit.reason }
    }
    syncSelectionWithTracks(res.tracks)
    useProjectStore.getState().setError(null)
    return { ok: true }
  },

  addAssetAtTime(
    assetId: string,
    trackId: string,
    timelineStartUs: number,
    modeOverride?: 'normal' | 'insert' | 'overwrite'
  ): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    if (!ensureUnlocked(project.tracks, trackId)) return false
    const asset = project.assets.find((a) => a.id === assetId)
    if (!asset) {
      useProjectStore.getState().setError('Source asset was not found in the project.')
      return false
    }

    const mode = modeOverride ?? useTimelineStore.getState().editPlacementMode
    const lockedTrackIds = useTimelineStore.getState().lockedTrackIds
    const res =
      mode === 'insert'
        ? insertClipAtPosition({
            tracks: project.tracks,
            asset,
            trackId,
            insertTimeUs: timelineStartUs,
            generateId: generateTimelineId,
            lockedTrackIds
          })
        : mode === 'overwrite'
          ? overwriteClipAtPosition({
              tracks: project.tracks,
              asset,
              trackId,
              targetTimeUs: timelineStartUs,
              generateId: generateTimelineId,
              lockedTrackIds
            })
          : addClipToTrack({
              tracks: project.tracks,
              asset,
              trackId,
              timelineStartUs,
              generateId: generateTimelineId
            })

    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }

    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }

    if (res.createdClipId) {
      useTimelineStore.getState().selectClip(res.createdClipId, false)
      useTimelineStore.getState().selectTrack(trackId)
    }
    useProjectStore.getState().setError(null)
    return true
  },

  /**
   * Accessible non-drag alternative: adds the asset onto the selected compatible track
   * (or the first unlocked compatible track) at the playhead position.
   */
  addAssetToDefaultTrack(assetId: string): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const asset = project.assets.find((a) => a.id === assetId)
    if (!asset) return false

    const timelineState = useTimelineStore.getState()
    const locked = new Set(timelineState.lockedTrackIds)
    const selectedTrack = project.tracks.find((t) => t.id === timelineState.selectedTrackId)
    const targetTrack =
      selectedTrack &&
      !locked.has(selectedTrack.id) &&
      isAssetCompatibleWithTrack(asset.mediaType, selectedTrack.type)
        ? selectedTrack
        : project.tracks.find(
            (t) => !locked.has(t.id) && isAssetCompatibleWithTrack(asset.mediaType, t.type)
          )

    if (!targetTrack) {
      useProjectStore
        .getState()
        .setError(
          `No unlocked compatible ${asset.mediaType === 'audio' ? 'audio' : 'video'} track available.`
        )
      return false
    }

    return this.addAssetAtTime(assetId, targetTrack.id, timelineState.playheadUs)
  },

  moveClip(clipId: string, targetTrackId: string, newTimelineStartUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const loc = findClipLocation(project.tracks, clipId)
    if (loc && !ensureUnlocked(project.tracks, loc.track.id)) return false
    if (!ensureUnlocked(project.tracks, targetTrackId)) return false
    const res = moveClip({
      tracks: project.tracks,
      assets: project.assets,
      clipId,
      targetTrackId,
      newTimelineStartUs
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  moveClipsBatch(
    moves: readonly { clipId: string; targetTrackId: string; newTimelineStartUs: number }[]
  ): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project || moves.length === 0) return false
    const res = moveClipsBatch({
      tracks: project.tracks,
      assets: project.assets,
      moves,
      lockedTrackIds: useTimelineStore.getState().lockedTrackIds
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  trimClipLeft(clipId: string, newTimelineStartUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const loc = findClipLocation(project.tracks, clipId)
    if (loc && !ensureUnlocked(project.tracks, loc.track.id)) return false
    const res = trimClipLeft({
      tracks: project.tracks,
      assets: project.assets,
      clipId,
      newTimelineStartUs,
      minDurationUs: getMinClipDurationUs(project.settings)
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  trimClipRight(clipId: string, newTimelineEndUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const loc = findClipLocation(project.tracks, clipId)
    if (loc && !ensureUnlocked(project.tracks, loc.track.id)) return false
    const res = trimClipRight({
      tracks: project.tracks,
      assets: project.assets,
      clipId,
      newTimelineEndUs,
      minDurationUs: getMinClipDurationUs(project.settings)
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  trimSelectedClipByFrames(edge: 'left' | 'right', frameDelta: number): boolean {
    const project = useProjectStore.getState().activeProject
    const selectedClipIds = useTimelineStore.getState().selectedClipIds
    if (!project || selectedClipIds.length === 0) return false
    const clipId = selectedClipIds[0]!
    const loc = findClipLocation(project.tracks, clipId)
    if (!loc) return false
    const frameUs = getFrameDurationUs(project.settings)
    if (edge === 'left') {
      return this.trimClipLeft(clipId, loc.clip.timelineStartUs + frameDelta * frameUs)
    }
    return this.trimClipRight(clipId, getClipTimelineEndUs(loc.clip) + frameDelta * frameUs)
  },

  splitAtPlayhead(): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false

    const { playheadUs, selectedClipIds, lockedTrackIds } = useTimelineStore.getState()
    const lockedSet = new Set(lockedTrackIds)
    const minDurationUs = getMinClipDurationUs(project.settings)

    let targetClipId: string | null = null
    for (const selectedId of selectedClipIds) {
      const loc = findClipLocation(project.tracks, selectedId)
      if (
        loc &&
        !lockedSet.has(loc.track.id) &&
        playheadUs > loc.clip.timelineStartUs + minDurationUs &&
        playheadUs < getClipTimelineEndUs(loc.clip) - minDurationUs
      ) {
        targetClipId = selectedId
        break
      }
    }

    if (!targetClipId) {
      for (const track of project.tracks) {
        if (lockedSet.has(track.id)) continue
        const hit = track.clips.find(
          (clip) =>
            playheadUs > clip.timelineStartUs + minDurationUs &&
            playheadUs < getClipTimelineEndUs(clip) - minDurationUs
        )
        if (hit) {
          targetClipId = hit.id
          break
        }
      }
    }

    if (!targetClipId) {
      useProjectStore
        .getState()
        .setError('Place the playhead inside an unlocked clip to split it.')
      return false
    }

    const origLoc = findClipLocation(project.tracks, targetClipId)
    const res = splitClipAtPlayhead({
      tracks: project.tracks,
      clipId: targetClipId,
      splitTimeUs: playheadUs,
      generateId: generateTimelineId,
      minDurationUs
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }

    const currentEffects = useProjectStore.getState().clipEffects
    const sourceStack = currentEffects[targetClipId]
    let commit: { ok: true } | { ok: false; reason: string }

    if (origLoc && res.splitRightClipId && sourceStack && sourceStack.length > 0) {
      const splitLocalTimeUs = playheadUs - origLoc.clip.timelineStartUs
      const rightClipDurUs = getClipTimelineEndUs(origLoc.clip) - playheadUs
      const { leftStack, rightStack } = splitEffectStackForClip(sourceStack, {
        splitLocalTimeUs,
        leftClipDurationUs: splitLocalTimeUs,
        rightClipDurationUs: rightClipDurUs,
        generateEffectId: () => `fx_${generateTimelineId().slice(0, 12)}`
      })
      const nextEffects = {
        ...currentEffects,
        [targetClipId]: leftStack,
        [res.splitRightClipId]: rightStack
      }
      commit = useProjectStore.getState().commitTracksAndEffects(res.tracks, nextEffects)
    } else {
      commit = useProjectStore.getState().commitTracks(res.tracks)
    }

    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }

    if (res.splitRightClipId) {
      useTimelineStore.getState().selectClip(res.splitRightClipId, false)
    }
    useProjectStore.getState().setError(null)
    return true
  },

  deleteSelectedClips(): boolean {
    return this.liftDeleteSelectedClips()
  },

  liftDeleteSelectedClips(): boolean {
    const project = useProjectStore.getState().activeProject
    const { selectedClipIds, lockedTrackIds } = useTimelineStore.getState()
    if (!project || selectedClipIds.length === 0) return false

    const res = liftDeleteClips({ tracks: project.tracks, clipIds: selectedClipIds, lockedTrackIds })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }

    useTimelineStore.getState().clearClipSelection()
    useProjectStore.getState().setError(null)
    return true
  },

  rippleDeleteSelectedClips(): boolean {
    const project = useProjectStore.getState().activeProject
    const { selectedClipIds, lockedTrackIds } = useTimelineStore.getState()
    if (!project || selectedClipIds.length === 0) return false

    const res = rippleDeleteClips({
      tracks: project.tracks,
      clipIds: selectedClipIds,
      lockedTrackIds
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }

    useTimelineStore.getState().clearClipSelection()
    useProjectStore.getState().setError(null)
    return true
  },

  copySelectedClips(): boolean {
    const project = useProjectStore.getState().activeProject
    const { selectedClipIds } = useTimelineStore.getState()
    if (!project || selectedClipIds.length === 0) return false

    const selSet = new Set(selectedClipIds)
    const found: Array<{ clip: TimelineClip; track: Track }> = []
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        if (selSet.has(clip.id)) found.push({ clip, track })
      }
    }
    if (found.length === 0) return false
    const minStart = Math.min(...found.map((f) => f.clip.timelineStartUs))
    const entries: ClipboardClipEntry[] = found.map(({ clip, track }) => ({
      clip: structuredClone(clip) as TimelineClip,
      trackType: track.type,
      sourceTrackId: track.id,
      relativeStartUs: clip.timelineStartUs - minStart
    }))
    useTimelineStore.getState().setClipboardEntries(entries)
    useProjectStore.getState().setNotice(`Copied ${entries.length} clip${entries.length === 1 ? '' : 's'}.`)
    return true
  },

  cutSelectedClips(): boolean {
    if (!this.copySelectedClips()) return false
    return this.liftDeleteSelectedClips()
  },

  pasteClipsAtTime(targetTimeUs?: number, preferredTrackId?: string | null): boolean {
    const project = useProjectStore.getState().activeProject
    const ts = useTimelineStore.getState()
    if (!project || ts.clipboardEntries.length === 0) return false

    const res = pasteClipsAtTime({
      tracks: project.tracks,
      assets: project.assets,
      entries: ts.clipboardEntries,
      targetTimeUs: targetTimeUs ?? ts.playheadUs,
      preferredTrackId: preferredTrackId ?? ts.selectedTrackId,
      generateId: generateTimelineId,
      lockedTrackIds: ts.lockedTrackIds
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    if (res.createdClipIds?.length) {
      ts.setSelectedClipIds(res.createdClipIds)
    }
    useProjectStore.getState().setError(null)
    return true
  },

  duplicateSelectedClips(): boolean {
    const project = useProjectStore.getState().activeProject
    const ts = useTimelineStore.getState()
    if (!project || ts.selectedClipIds.length === 0) return false

    const res = duplicateClips({
      tracks: project.tracks,
      clipIds: ts.selectedClipIds,
      generateId: generateTimelineId,
      lockedTrackIds: ts.lockedTrackIds
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    if (res.createdClipIds?.length) {
      ts.setSelectedClipIds(res.createdClipIds)
    }
    useProjectStore.getState().setError(null)
    return true
  },

  swapSelectedClip(direction: 'left' | 'right', clipIdOverride?: string): boolean {
    const project = useProjectStore.getState().activeProject
    const ts = useTimelineStore.getState()
    const clipId = clipIdOverride ?? ts.selectedClipIds[0]
    if (!project || !clipId) return false

    const res = swapAdjacentClip({
      tracks: project.tracks,
      clipId,
      direction,
      lockedTrackIds: ts.lockedTrackIds
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  selectAllClips(): number {
    const project = useProjectStore.getState().activeProject
    if (!project) return 0
    const ts = useTimelineStore.getState()
    const selectedTrack = project.tracks.find((t) => t.id === ts.selectedTrackId)
    const ids =
      selectedTrack && selectedTrack.clips.length > 0
        ? selectedTrack.clips.map((c) => c.id)
        : project.tracks.flatMap((t) => t.clips.map((c) => c.id))
    ts.setSelectedClipIds(ids)
    return ids.length
  },

  selectClipRange(clipId: string): void {
    const project = useProjectStore.getState().activeProject
    const ts = useTimelineStore.getState()
    if (!project) return
    const targetLoc = findClipLocation(project.tracks, clipId)
    if (!targetLoc) return

    const anchorId = ts.lastSelectedClipId
    const anchorLoc = anchorId ? findClipLocation(project.tracks, anchorId) : null
    if (!anchorLoc || anchorLoc.track.id !== targetLoc.track.id) {
      ts.selectClip(clipId, true)
      return
    }
    const sorted = [...targetLoc.track.clips].sort(
      (a, b) => a.timelineStartUs - b.timelineStartUs || a.id.localeCompare(b.id)
    )
    const aIdx = sorted.findIndex((c) => c.id === anchorLoc.clip.id)
    const bIdx = sorted.findIndex((c) => c.id === targetLoc.clip.id)
    const lo = Math.min(aIdx, bIdx)
    const hi = Math.max(aIdx, bIdx)
    ts.setSelectedClipIds(sorted.slice(lo, hi + 1).map((c) => c.id))
  },

  addMarkerAtPlayhead(label?: string): void {
    const ts = useTimelineStore.getState()
    const count = ts.markers.length + 1
    ts.addMarker({
      id: `mk_${generateTimelineId()}`,
      timeUs: ts.playheadUs,
      label: label?.trim() || `M${count}`
    })
  },

  removeMarker(markerId: string): void {
    useTimelineStore.getState().removeMarker(markerId)
  },

  updateClip(
    clipId: string,
    patch: Partial<Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>>
  ): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const loc = findClipLocation(project.tracks, clipId)
    if (loc && !ensureUnlocked(project.tracks, loc.track.id)) return false
    const res = updateClipProperties({
      tracks: project.tracks,
      assets: project.assets,
      clipId,
      patch
    })
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const commit = useProjectStore.getState().commitTracks(res.tracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  selectClipAndPreviewSource(
    clipId: string,
    additive = false,
    options?: { seekPreview?: boolean }
  ): void {
    const project = useProjectStore.getState().activeProject
    useTimelineStore.getState().selectClip(clipId, additive)
    if (!project) return
    const loc = findClipLocation(project.tracks, clipId)
    if (!loc) return

    const timelineState = useTimelineStore.getState()
    timelineState.selectTrack(loc.track.id)
    useMediaStore.getState().selectAsset(loc.clip.assetId)

    const shouldSeek = options?.seekPreview ?? !additive
    if (!shouldSeek || additive) return

    // Pure viewport seek only — never auto-plays, mutates project data, marks dirty, or pushes undo history.
    if (timelineState.previewMode === 'timeline') {
      timelineState.setPlayheadUs(loc.clip.timelineStartUs)
    } else {
      useMediaStore.getState().requestPreviewSeek(loc.clip.assetId, loc.clip.sourceStartUs)
    }
  },

  undo(): boolean {
    const ok = useProjectStore.getState().undoTracks()
    if (ok) {
      const tracks = useProjectStore.getState().activeProject?.tracks ?? []
      syncSelectionWithTracks(tracks)
    }
    return ok
  },

  redo(): boolean {
    const ok = useProjectStore.getState().redoTracks()
    if (ok) {
      const tracks = useProjectStore.getState().activeProject?.tracks ?? []
      syncSelectionWithTracks(tracks)
    }
    return ok
  }
}
