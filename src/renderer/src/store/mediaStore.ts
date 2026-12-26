import { create } from 'zustand'
import type { MediaImportFailure } from '@shared/schemas'

export type ThumbnailViewState = {
  status: 'loading' | 'ready' | 'audio' | 'missing' | 'failed'
  dataUrl: string | null
  error: string | null
}

export type MediaBinViewMode = 'grid' | 'list'

export interface MediaStoreState {
  selectedAssetId: string | null
  viewMode: MediaBinViewMode
  isImporting: boolean
  importFailures: MediaImportFailure[]
  importNotice: string | null
  thumbnails: Record<string, ThumbnailViewState>
  availability: Record<string, boolean>

  selectAsset: (assetId: string | null) => void
  setViewMode: (mode: MediaBinViewMode) => void
  setImporting: (value: boolean) => void
  setImportFeedback: (payload: {
    failures: MediaImportFailure[]
    notice: string | null
  }) => void
  clearImportFeedback: () => void
  setThumbnailState: (assetId: string, state: ThumbnailViewState) => void
  setAvailabilityMap: (availability: Record<string, boolean>) => void
  removeAssetState: (assetId: string) => void
  resetForProject: () => void
}

/**
 * Transient UI state for the Media Bin (selection, view mode, thumbnails, availability).
 * Persistent MediaAsset records live strictly inside the canonical Project document.
 */
export const useMediaStore = create<MediaStoreState>((set) => ({
  selectedAssetId: null,
  viewMode: 'grid',
  isImporting: false,
  importFailures: [],
  importNotice: null,
  thumbnails: {},
  availability: {},

  selectAsset: (assetId) => set({ selectedAssetId: assetId }),
  setViewMode: (mode) => set({ viewMode: mode }),
  setImporting: (value) => set({ isImporting: value }),
  setImportFeedback: ({ failures, notice }) =>
    set({ importFailures: failures, importNotice: notice }),
  clearImportFeedback: () => set({ importFailures: [], importNotice: null }),
  setThumbnailState: (assetId, state) =>
    set((prev) => ({
      thumbnails: {
        ...prev.thumbnails,
        [assetId]: state
      }
    })),
  setAvailabilityMap: (availability) =>
    set((prev) => ({
      availability: {
        ...prev.availability,
        ...availability
      }
    })),
  removeAssetState: (assetId) =>
    set((prev) => {
      const nextThumbs = { ...prev.thumbnails }
      delete nextThumbs[assetId]
      const nextAvailability = { ...prev.availability }
      delete nextAvailability[assetId]
      return {
        selectedAssetId: prev.selectedAssetId === assetId ? null : prev.selectedAssetId,
        thumbnails: nextThumbs,
        availability: nextAvailability
      }
    }),
  resetForProject: () =>
    set({
      selectedAssetId: null,
      isImporting: false,
      importFailures: [],
      importNotice: null,
      thumbnails: {},
      availability: {}
    })
}))
