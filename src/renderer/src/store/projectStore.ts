import { create } from 'zustand'
import {
  computeProjectSnapshot,
  type MediaAsset,
  type Project,
  type ProjectSettings,
  type RecentProjectEntry,
  type Track
} from '@shared/project'
import { normalizeMediaPathKey } from '@shared/media'
import { areTracksReferentiallyValid } from '@shared/timeline'

export const MAX_TIMELINE_HISTORY = 60

export interface ProjectStoreState {
  // Active project state
  activeProject: Project | null
  activeFilePath: string | null
  lastSavedSnapshot: string | null
  isDirty: boolean

  // Bounded timeline undo/redo history (stores validated Track[] snapshots only)
  undoStack: Track[][]
  redoStack: Track[][]

  // Recent projects state
  recentProjects: RecentProjectEntry[]

  // Async operation states
  isLoadingProject: boolean
  isSaving: boolean
  isLoadingRecent: boolean
  error: string | null
  notice: string | null

  // Pure state transitions (no filesystem/IPC calls inside store)
  setLoadedProject: (project: Project, filePath: string, notice?: string | null) => void
  markSaved: (project: Project, filePath: string, notice?: string | null) => void
  clearActiveProject: () => void
  updateProjectName: (name: string) => void
  updateProjectSettings: (settings: ProjectSettings) => void
  addAssets: (newAssets: MediaAsset[]) => { added: MediaAsset[]; skippedDuplicates: number }
  relinkAsset: (updatedAsset: MediaAsset) => { ok: true } | { ok: false; reason: string }
  removeAsset: (assetId: string) => { ok: true } | { ok: false; reason: string }
  commitTracks: (nextTracks: Track[]) => { ok: true } | { ok: false; reason: string }
  undoTracks: () => boolean
  redoTracks: () => boolean
  setRecentProjects: (entries: RecentProjectEntry[]) => void
  setLoadingProject: (value: boolean) => void
  setSaving: (value: boolean) => void
  setLoadingRecent: (value: boolean) => void
  setError: (error: string | null) => void
  setNotice: (notice: string | null) => void
}

function serializeTracks(tracks: readonly Track[]): string {
  return JSON.stringify(tracks)
}

function cloneTracks(tracks: readonly Track[]): Track[] {
  return structuredClone(tracks) as Track[]
}

/**
 * Pure Zustand store for ReelX project state and bounded timeline undo/redo history.
 * All disk I/O and validation occur in the Electron main process via IPC.
 */
export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  activeProject: null,
  activeFilePath: null,
  lastSavedSnapshot: null,
  isDirty: false,

  undoStack: [],
  redoStack: [],

  recentProjects: [],

  isLoadingProject: false,
  isSaving: false,
  isLoadingRecent: false,
  error: null,
  notice: null,

  setLoadedProject: (project, filePath, notice = null) => {
    const snapshot = computeProjectSnapshot(project)
    set({
      activeProject: project,
      activeFilePath: filePath,
      lastSavedSnapshot: snapshot,
      isDirty: false,
      undoStack: [],
      redoStack: [],
      error: null,
      notice
    })
  },

  markSaved: (project, filePath, notice = null) => {
    const snapshot = computeProjectSnapshot(project)
    set({
      activeProject: project,
      activeFilePath: filePath,
      lastSavedSnapshot: snapshot,
      isDirty: false,
      error: null,
      notice
    })
  },

  clearActiveProject: () =>
    set({
      activeProject: null,
      activeFilePath: null,
      lastSavedSnapshot: null,
      isDirty: false,
      undoStack: [],
      redoStack: [],
      error: null,
      notice: null
    }),

  updateProjectName: (name) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current) return

    const next: Project = { ...current, name }
    const nextSnapshot = computeProjectSnapshot(next)
    set({
      activeProject: next,
      isDirty: savedSnapshot !== nextSnapshot,
      notice: null
    })
  },

  updateProjectSettings: (settings) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current) return

    const next: Project = { ...current, settings }
    const nextSnapshot = computeProjectSnapshot(next)
    set({
      activeProject: next,
      isDirty: savedSnapshot !== nextSnapshot,
      notice: null
    })
  },

  addAssets: (newAssets) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current || newAssets.length === 0) {
      return { added: [], skippedDuplicates: 0 }
    }

    const existingPaths = new Set(current.assets.map((asset) => normalizeMediaPathKey(asset.path)))
    const existingIds = new Set(current.assets.map((asset) => asset.id))
    const added: MediaAsset[] = []
    let skippedDuplicates = 0

    for (const candidate of newAssets) {
      const key = normalizeMediaPathKey(candidate.path)
      if (existingPaths.has(key) || existingIds.has(candidate.id)) {
        skippedDuplicates += 1
        continue
      }
      existingPaths.add(key)
      existingIds.add(candidate.id)
      added.push(candidate)
    }

    if (added.length === 0) {
      return { added: [], skippedDuplicates }
    }

    const next: Project = {
      ...current,
      assets: [...current.assets, ...added]
    }
    const nextSnapshot = computeProjectSnapshot(next)
    set({
      activeProject: next,
      isDirty: savedSnapshot !== nextSnapshot,
      notice: null
    })
    return { added, skippedDuplicates }
  },

  relinkAsset: (updatedAsset) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }

    const index = current.assets.findIndex((asset) => asset.id === updatedAsset.id)
    if (index === -1) {
      return { ok: false, reason: 'Asset was not found in the active project.' }
    }

    const existing = current.assets[index]!
    if (existing.mediaType !== updatedAsset.mediaType) {
      return {
        ok: false,
        reason: `Cannot relink a ${existing.mediaType} asset to a ${updatedAsset.mediaType} file.`
      }
    }

    const newKey = normalizeMediaPathKey(updatedAsset.path)
    const duplicate = current.assets.some(
      (asset) => asset.id !== updatedAsset.id && normalizeMediaPathKey(asset.path) === newKey
    )
    if (duplicate) {
      return {
        ok: false,
        reason: 'Another asset in this project already references the selected file.'
      }
    }

    const nextAssets = current.assets.slice()
    nextAssets[index] = updatedAsset
    const next: Project = {
      ...current,
      assets: nextAssets
    }
    const nextSnapshot = computeProjectSnapshot(next)
    set({
      activeProject: next,
      isDirty: savedSnapshot !== nextSnapshot,
      error: null,
      notice: null
    })
    return { ok: true }
  },

  removeAsset: (assetId) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }

    const exists = current.assets.some((asset) => asset.id === assetId)
    if (!exists) {
      return { ok: false, reason: 'Asset was not found in the active project.' }
    }

    const isReferenced = current.tracks.some((track) =>
      track.clips.some((clip) => clip.assetId === assetId)
    )
    if (isReferenced) {
      return {
        ok: false,
        reason: 'This asset is referenced by one or more timeline clips and cannot be removed.'
      }
    }

    const next: Project = {
      ...current,
      assets: current.assets.filter((asset) => asset.id !== assetId)
    }
    const nextSnapshot = computeProjectSnapshot(next)
    set({
      activeProject: next,
      isDirty: savedSnapshot !== nextSnapshot,
      notice: null
    })
    return { ok: true }
  },

  commitTracks: (nextTracks) => {
    const current = get().activeProject
    const savedSnapshot = get().lastSavedSnapshot
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }

    if (!areTracksReferentiallyValid(nextTracks, current.assets)) {
      return {
        ok: false,
        reason: 'Timeline operation produced invalid clip or track references.'
      }
    }

    // Avoid duplicate history entries when state did not actually change.
    if (serializeTracks(current.tracks) === serializeTracks(nextTracks)) {
      return { ok: true }
    }

    const prevUndo = get().undoStack
    const nextUndo = [...prevUndo, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)

    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(nextTracks)
    }
    const nextSnapshot = computeProjectSnapshot(nextProject)

    set({
      activeProject: nextProject,
      undoStack: nextUndo,
      redoStack: [],
      isDirty: savedSnapshot !== nextSnapshot,
      notice: null
    })
    return { ok: true }
  },

  undoTracks: () => {
    const current = get().activeProject
    const undoStack = get().undoStack
    const savedSnapshot = get().lastSavedSnapshot
    if (!current || undoStack.length === 0) return false

    const previousTracks = undoStack[undoStack.length - 1]
    if (!previousTracks) return false

    // Prevent undo from ever restoring orphan clip references.
    if (!areTracksReferentiallyValid(previousTracks, current.assets)) {
      set({ error: 'Cannot undo: timeline snapshot references missing media assets.' })
      return false
    }

    const nextUndo = undoStack.slice(0, -1)
    const nextRedo = [...get().redoStack, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(previousTracks)
    }

    set({
      activeProject: nextProject,
      undoStack: nextUndo,
      redoStack: nextRedo,
      isDirty: savedSnapshot !== computeProjectSnapshot(nextProject),
      error: null,
      notice: null
    })
    return true
  },

  redoTracks: () => {
    const current = get().activeProject
    const redoStack = get().redoStack
    const savedSnapshot = get().lastSavedSnapshot
    if (!current || redoStack.length === 0) return false

    const restoredTracks = redoStack[redoStack.length - 1]
    if (!restoredTracks) return false

    if (!areTracksReferentiallyValid(restoredTracks, current.assets)) {
      set({ error: 'Cannot redo: timeline snapshot references missing media assets.' })
      return false
    }

    const nextRedo = redoStack.slice(0, -1)
    const nextUndo = [...get().undoStack, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(restoredTracks)
    }

    set({
      activeProject: nextProject,
      undoStack: nextUndo,
      redoStack: nextRedo,
      isDirty: savedSnapshot !== computeProjectSnapshot(nextProject),
      error: null,
      notice: null
    })
    return true
  },

  setRecentProjects: (entries) => set({ recentProjects: entries }),
  setLoadingProject: (value) => set({ isLoadingProject: value }),
  setSaving: (value) => set({ isSaving: value }),
  setLoadingRecent: (value) => set({ isLoadingRecent: value }),
  setError: (error) => set({ error }),
  setNotice: (notice) => set({ notice })
}))
