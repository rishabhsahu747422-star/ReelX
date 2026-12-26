import { create } from 'zustand'
import { DEFAULT_PX_PER_SECOND, clampZoom } from '@shared/timeline'

export const REELX_ASSET_DRAG_MIME = 'application/x-reelx-asset-id'

export type PreviewMode = 'source' | 'timeline'

export interface TimelineStoreState {
  selectedClipIds: string[]
  selectedTrackId: string | null
  playheadUs: number
  isPlaying: boolean
  activeClipIds: string[]
  previewMode: PreviewMode
  pxPerSecond: number
  snapEnabled: boolean
  activeSnapTargetUs: number | null

  selectClip: (clipId: string, additive?: boolean) => void
  setSelectedClipIds: (clipIds: string[]) => void
  clearClipSelection: () => void
  selectTrack: (trackId: string | null) => void
  setPlayheadUs: (timeUs: number) => void
  setIsPlaying: (playing: boolean) => void
  setActiveClipIds: (clipIds: string[]) => void
  setPreviewMode: (mode: PreviewMode) => void
  setPxPerSecond: (pxPerSecond: number) => void
  zoomIn: () => void
  zoomOut: () => void
  toggleSnap: () => void
  setSnapEnabled: (enabled: boolean) => void
  setActiveSnapTargetUs: (timeUs: number | null) => void
  pruneMissingSelection: (validTrackIds: readonly string[], validClipIds: readonly string[]) => void
  resetForProject: () => void
}

/**
 * Pure transient UI state for the timeline viewport (selection, playhead, playback mode, zoom, snapping).
 * Canonical Track/TimelineClip data persists strictly in `useProjectStore.activeProject`.
 */
export const useTimelineStore = create<TimelineStoreState>((set) => ({
  selectedClipIds: [],
  selectedTrackId: null,
  playheadUs: 0,
  isPlaying: false,
  activeClipIds: [],
  previewMode: 'timeline',
  pxPerSecond: DEFAULT_PX_PER_SECOND,
  snapEnabled: true,
  activeSnapTargetUs: null,

  selectClip: (clipId, additive = false) =>
    set((prev) => {
      if (!additive) {
        return { selectedClipIds: [clipId] }
      }
      const exists = prev.selectedClipIds.includes(clipId)
      return {
        selectedClipIds: exists
          ? prev.selectedClipIds.filter((id) => id !== clipId)
          : [...prev.selectedClipIds, clipId]
      }
    }),

  setSelectedClipIds: (clipIds) => set({ selectedClipIds: Array.from(new Set(clipIds)) }),
  clearClipSelection: () => set({ selectedClipIds: [] }),
  selectTrack: (trackId) => set({ selectedTrackId: trackId }),
  setPlayheadUs: (timeUs) =>
    set({ playheadUs: Math.max(0, Math.round(Number.isFinite(timeUs) ? timeUs : 0)) }),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setActiveClipIds: (clipIds) => set({ activeClipIds: clipIds }),
  setPreviewMode: (mode) => set({ previewMode: mode }),
  setPxPerSecond: (pxPerSecond) => set({ pxPerSecond: clampZoom(pxPerSecond) }),
  zoomIn: () => set((prev) => ({ pxPerSecond: clampZoom(prev.pxPerSecond * 1.35) })),
  zoomOut: () => set((prev) => ({ pxPerSecond: clampZoom(prev.pxPerSecond / 1.35) })),
  toggleSnap: () => set((prev) => ({ snapEnabled: !prev.snapEnabled })),
  setSnapEnabled: (enabled) => set({ snapEnabled: enabled }),
  setActiveSnapTargetUs: (timeUs) => set({ activeSnapTargetUs: timeUs }),

  pruneMissingSelection: (validTrackIds, validClipIds) =>
    set((prev) => {
      const trackSet = new Set(validTrackIds)
      const clipSet = new Set(validClipIds)
      return {
        selectedTrackId:
          prev.selectedTrackId && trackSet.has(prev.selectedTrackId) ? prev.selectedTrackId : null,
        selectedClipIds: prev.selectedClipIds.filter((id) => clipSet.has(id)),
        activeClipIds: prev.activeClipIds.filter((id) => clipSet.has(id))
      }
    }),

  resetForProject: () =>
    set({
      selectedClipIds: [],
      selectedTrackId: null,
      playheadUs: 0,
      isPlaying: false,
      activeClipIds: [],
      previewMode: 'timeline',
      pxPerSecond: DEFAULT_PX_PER_SECOND,
      activeSnapTargetUs: null
    })
}))
