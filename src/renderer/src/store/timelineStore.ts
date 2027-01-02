import { create } from 'zustand'
import {
  DEFAULT_PX_PER_SECOND,
  clampZoom,
  type ClipboardClipEntry
} from '@shared/timeline'

export const REELX_ASSET_DRAG_MIME = 'application/x-reelx-asset-id'

export type PreviewMode = 'source' | 'timeline'
export type EditPlacementMode = 'normal' | 'insert' | 'overwrite'

export interface TimelineMarker {
  id: string
  timeUs: number
  label: string
}

export interface TimelineFocusRangeRequest {
  startUs: number
  endUs: number
  seq: number
}

export interface TimelineStoreState {
  selectedClipIds: string[]
  lastSelectedClipId: string | null
  selectedTrackId: string | null
  playheadUs: number
  isPlaying: boolean
  activeClipIds: string[]
  previewMode: PreviewMode
  editPlacementMode: EditPlacementMode
  pxPerSecond: number
  snapEnabled: boolean
  loopEnabled: boolean
  activeSnapTargetUs: number | null
  focusRangeRequest: TimelineFocusRangeRequest | null

  // M17 session-scoped timeline controls (keeps canonical `.reelx.json` at schemaVersion: 1)
  lockedTrackIds: string[]
  soloTrackIds: string[]
  preSoloMutedByTrackId: Record<string, boolean>
  markers: TimelineMarker[]
  clipboardEntries: ClipboardClipEntry[]
  draggingAssetMediaType: 'video' | 'audio' | 'image' | null

  selectClip: (clipId: string, additive?: boolean) => void
  setSelectedClipIds: (clipIds: string[]) => void
  clearClipSelection: () => void
  selectTrack: (trackId: string | null) => void
  setPlayheadUs: (timeUs: number) => void
  setIsPlaying: (playing: boolean) => void
  setActiveClipIds: (clipIds: string[]) => void
  setPreviewMode: (mode: PreviewMode) => void
  setEditPlacementMode: (mode: EditPlacementMode) => void
  setPxPerSecond: (pxPerSecond: number) => void
  zoomIn: () => void
  zoomOut: () => void
  toggleSnap: () => void
  setSnapEnabled: (enabled: boolean) => void
  toggleLoop: () => void
  setLoopEnabled: (enabled: boolean) => void
  setActiveSnapTargetUs: (timeUs: number | null) => void
  requestFocusRange: (startUs: number, endUs: number) => void
  clearFocusRangeRequest: () => void
  toggleTrackLocked: (trackId: string) => void
  setSoloState: (soloTrackIds: string[], preSoloMutedByTrackId: Record<string, boolean>) => void
  addMarker: (marker: TimelineMarker) => void
  removeMarker: (markerId: string) => void
  setClipboardEntries: (entries: ClipboardClipEntry[]) => void
  setDraggingAssetMediaType: (mediaType: 'video' | 'audio' | 'image' | null) => void
  pruneMissingSelection: (validTrackIds: readonly string[], validClipIds: readonly string[]) => void
  resetForProject: () => void
}

/**
 * Pure transient UI state for the timeline viewport (selection, playhead, playback mode, zoom, snapping,
 * track locks, solo pre-mute snapshot, session markers, and clipboard).
 * Canonical Track/TimelineClip data persists strictly in `useProjectStore.activeProject`.
 */
export const useTimelineStore = create<TimelineStoreState>((set) => ({
  selectedClipIds: [],
  lastSelectedClipId: null,
  selectedTrackId: null,
  playheadUs: 0,
  isPlaying: false,
  activeClipIds: [],
  previewMode: 'timeline',
  editPlacementMode: 'normal',
  pxPerSecond: DEFAULT_PX_PER_SECOND,
  snapEnabled: true,
  loopEnabled: false,
  activeSnapTargetUs: null,
  focusRangeRequest: null,

  lockedTrackIds: [],
  soloTrackIds: [],
  preSoloMutedByTrackId: {},
  markers: [],
  clipboardEntries: [],
  draggingAssetMediaType: null,

  selectClip: (clipId, additive = false) =>
    set((prev) => {
      if (!additive) {
        return { selectedClipIds: [clipId], lastSelectedClipId: clipId }
      }
      const exists = prev.selectedClipIds.includes(clipId)
      return {
        selectedClipIds: exists
          ? prev.selectedClipIds.filter((id) => id !== clipId)
          : [...prev.selectedClipIds, clipId],
        lastSelectedClipId: clipId
      }
    }),

  setSelectedClipIds: (clipIds) =>
    set({
      selectedClipIds: Array.from(new Set(clipIds)),
      lastSelectedClipId: clipIds[clipIds.length - 1] ?? null
    }),
  clearClipSelection: () => set({ selectedClipIds: [], lastSelectedClipId: null }),
  selectTrack: (trackId) => set({ selectedTrackId: trackId }),
  setPlayheadUs: (timeUs) =>
    set({ playheadUs: Math.max(0, Math.round(Number.isFinite(timeUs) ? timeUs : 0)) }),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setActiveClipIds: (clipIds) => set({ activeClipIds: clipIds }),
  setPreviewMode: (mode) => set({ previewMode: mode }),
  setEditPlacementMode: (mode) => set({ editPlacementMode: mode }),
  setPxPerSecond: (pxPerSecond) => set({ pxPerSecond: clampZoom(pxPerSecond) }),
  zoomIn: () => set((prev) => ({ pxPerSecond: clampZoom(prev.pxPerSecond * 1.35) })),
  zoomOut: () => set((prev) => ({ pxPerSecond: clampZoom(prev.pxPerSecond / 1.35) })),
  toggleSnap: () => set((prev) => ({ snapEnabled: !prev.snapEnabled })),
  setSnapEnabled: (enabled) => set({ snapEnabled: enabled }),
  toggleLoop: () => set((prev) => ({ loopEnabled: !prev.loopEnabled })),
  setLoopEnabled: (enabled) => set({ loopEnabled: enabled }),
  setActiveSnapTargetUs: (timeUs) => set({ activeSnapTargetUs: timeUs }),
  requestFocusRange: (startUs, endUs) =>
    set((prev) => ({
      focusRangeRequest: {
        startUs: Math.max(0, Math.round(startUs)),
        endUs: Math.max(Math.max(0, Math.round(startUs)) + 1, Math.round(endUs)),
        seq: (prev.focusRangeRequest?.seq ?? 0) + 1
      }
    })),
  clearFocusRangeRequest: () => set({ focusRangeRequest: null }),

  toggleTrackLocked: (trackId) =>
    set((prev) => ({
      lockedTrackIds: prev.lockedTrackIds.includes(trackId)
        ? prev.lockedTrackIds.filter((id) => id !== trackId)
        : [...prev.lockedTrackIds, trackId]
    })),

  setSoloState: (soloTrackIds, preSoloMutedByTrackId) =>
    set({ soloTrackIds, preSoloMutedByTrackId }),

  addMarker: (marker) =>
    set((prev) => ({
      markers: [...prev.markers, { ...marker, timeUs: Math.max(0, Math.round(marker.timeUs)) }].sort(
        (a, b) => a.timeUs - b.timeUs
      )
    })),

  removeMarker: (markerId) =>
    set((prev) => ({
      markers: prev.markers.filter((m) => m.id !== markerId)
    })),

  setClipboardEntries: (entries) => set({ clipboardEntries: entries }),
  setDraggingAssetMediaType: (mediaType) => set({ draggingAssetMediaType: mediaType }),

  pruneMissingSelection: (validTrackIds, validClipIds) =>
    set((prev) => {
      const trackSet = new Set(validTrackIds)
      const clipSet = new Set(validClipIds)
      const nextSelected = prev.selectedClipIds.filter((id) => clipSet.has(id))
      return {
        selectedTrackId:
          prev.selectedTrackId && trackSet.has(prev.selectedTrackId) ? prev.selectedTrackId : null,
        selectedClipIds: nextSelected,
        lastSelectedClipId:
          prev.lastSelectedClipId && clipSet.has(prev.lastSelectedClipId)
            ? prev.lastSelectedClipId
            : (nextSelected[nextSelected.length - 1] ?? null),
        activeClipIds: prev.activeClipIds.filter((id) => clipSet.has(id)),
        lockedTrackIds: prev.lockedTrackIds.filter((id) => trackSet.has(id)),
        soloTrackIds: prev.soloTrackIds.filter((id) => trackSet.has(id))
      }
    }),

  resetForProject: () =>
    set({
      selectedClipIds: [],
      lastSelectedClipId: null,
      selectedTrackId: null,
      playheadUs: 0,
      isPlaying: false,
      activeClipIds: [],
      previewMode: 'timeline',
      editPlacementMode: 'normal',
      pxPerSecond: DEFAULT_PX_PER_SECOND,
      activeSnapTargetUs: null,
      focusRangeRequest: null,
      lockedTrackIds: [],
      soloTrackIds: [],
      preSoloMutedByTrackId: {},
      markers: []
    })
}))
