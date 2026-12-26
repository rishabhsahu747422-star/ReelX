import type { TimelineClip, Track } from '@shared/project'
import {
  addClipToTrack,
  addTrack,
  deleteClips,
  findClipLocation,
  getClipTimelineEndUs,
  getMinClipDurationUs,
  isAssetCompatibleWithTrack,
  moveClip,
  removeTrack,
  renameTrack,
  reorderTracks,
  splitClipAtPlayhead,
  toggleTrackHidden,
  toggleTrackMuted,
  trimClipLeft,
  trimClipRight,
  updateClipProperties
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

/**
 * Orchestrates pure timeline operations against the canonical project store
 * with bounded undo/redo and consistent selection state.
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

  toggleTrackMuted(trackId: string): void {
    const project = useProjectStore.getState().activeProject
    if (!project) return
    const next = toggleTrackMuted(project.tracks, trackId)
    useProjectStore.getState().commitTracks(next)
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

  removeTrack(trackId: string, force = false): { ok: true } | { ok: false; needsConfirm: boolean; message: string } {
    const project = useProjectStore.getState().activeProject
    if (!project) return { ok: false, needsConfirm: false, message: 'No active project.' }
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

  addAssetAtTime(assetId: string, trackId: string, timelineStartUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const asset = project.assets.find((a) => a.id === assetId)
    if (!asset) {
      useProjectStore.getState().setError('Source asset was not found in the project.')
      return false
    }

    const res = addClipToTrack({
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
   * (or the first compatible track) at the playhead position.
   */
  addAssetToDefaultTrack(assetId: string): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
    const asset = project.assets.find((a) => a.id === assetId)
    if (!asset) return false

    const timelineState = useTimelineStore.getState()
    const selectedTrack = project.tracks.find((t) => t.id === timelineState.selectedTrackId)
    const targetTrack =
      selectedTrack && isAssetCompatibleWithTrack(asset.mediaType, selectedTrack.type)
        ? selectedTrack
        : project.tracks.find((t) => isAssetCompatibleWithTrack(asset.mediaType, t.type))

    if (!targetTrack) {
      useProjectStore
        .getState()
        .setError(`No compatible ${asset.mediaType === 'audio' ? 'audio' : 'video'} track available.`)
      return false
    }

    return this.addAssetAtTime(assetId, targetTrack.id, timelineState.playheadUs)
  },

  moveClip(clipId: string, targetTrackId: string, newTimelineStartUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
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

  trimClipLeft(clipId: string, newTimelineStartUs: number): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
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

  splitAtPlayhead(): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false

    const { playheadUs, selectedClipIds } = useTimelineStore.getState()
    const minDurationUs = getMinClipDurationUs(project.settings)

    // Prefer splitting the selected clip if playhead lies inside it; otherwise split the first clip spanning playhead.
    let targetClipId: string | null = null
    for (const selectedId of selectedClipIds) {
      const loc = findClipLocation(project.tracks, selectedId)
      if (loc && playheadUs > loc.clip.timelineStartUs + minDurationUs && playheadUs < getClipTimelineEndUs(loc.clip) - minDurationUs) {
        targetClipId = selectedId
        break
      }
    }

    if (!targetClipId) {
      for (const track of project.tracks) {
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
        .setError('Place the playhead inside a clip to split it.')
      return false
    }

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

    const commit = useProjectStore.getState().commitTracks(res.tracks)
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
    const project = useProjectStore.getState().activeProject
    const selectedClipIds = useTimelineStore.getState().selectedClipIds
    if (!project || selectedClipIds.length === 0) return false

    const nextTracks = deleteClips(project.tracks, selectedClipIds)
    const commit = useProjectStore.getState().commitTracks(nextTracks)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }

    useTimelineStore.getState().clearClipSelection()
    useProjectStore.getState().setError(null)
    return true
  },

  updateClip(
    clipId: string,
    patch: Partial<Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>>
  ): boolean {
    const project = useProjectStore.getState().activeProject
    if (!project) return false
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

  selectClipAndPreviewSource(clipId: string, additive = false): void {
    const project = useProjectStore.getState().activeProject
    useTimelineStore.getState().selectClip(clipId, additive)
    if (!project) return
    const loc = findClipLocation(project.tracks, clipId)
    if (loc) {
      useTimelineStore.getState().selectTrack(loc.track.id)
      // M5 -> M4 integration boundary: expose clip's source asset to preview.
      useMediaStore.getState().selectAsset(loc.clip.assetId)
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
