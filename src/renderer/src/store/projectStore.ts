import { create } from 'zustand'
import {
  computeProjectSnapshot,
  type MediaAsset,
  type Project,
  type ProjectSettings,
  type RecentProjectEntry,
  type Track
} from '@shared/project'
import { ClipEffectsMapSchema, type ClipEffectsMap } from '@shared/editingTools'
import { pruneClipEffectsMap } from '@shared/effectStack'
import type { TextOverlay } from '@shared/textOverlays'
import { normalizeMediaPathKey } from '@shared/media'
import { areTracksReferentiallyValid } from '@shared/timeline'

export const MAX_TIMELINE_HISTORY = 60

export interface ProjectStoreState {
  // Active project state
  activeProject: Project | null
  activeFilePath: string | null
  lastSavedSnapshot: string | null
  lastSavedEffectsSnapshot: string | null
  lastSavedOverlaysSnapshot: string | null
  isDirty: boolean

  // Sidecar-persisted editing tool effect stacks (M18, keeps `.reelx.json` at schemaVersion: 1)
  clipEffects: ClipEffectsMap

  // Sidecar-persisted UTF-8 text overlays (M19.5, keeps `.reelx.json` at schemaVersion: 1)
  textOverlays: TextOverlay[]

  // Active transient slider-drag gesture snapshot for undo coalescing (M18.1)
  activeEffectsGesture: {
    tracks: Track[]
    effects: ClipEffectsMap
  } | null

  // Single unified bounded undo/redo history:
  // `undoStack[i]`, `effectUndoStack[i]`, and `textOverlayUndoStack[i]` stay 1:1 lockstep.
  undoStack: Track[][]
  redoStack: Track[][]
  effectUndoStack: ClipEffectsMap[]
  effectRedoStack: ClipEffectsMap[]
  textOverlayUndoStack: TextOverlay[][]
  textOverlayRedoStack: TextOverlay[][]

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
  setLoadedEffects: (effects: ClipEffectsMap, markClean?: boolean) => void
  setTextOverlays: (overlays: TextOverlay[], markClean?: boolean) => void
  markEffectsSaved: (effects: ClipEffectsMap) => void
  markOverlaysSaved: (overlays: TextOverlay[]) => void
  markSaved: (project: Project, filePath: string, notice?: string | null) => void
  clearActiveProject: () => void
  updateProjectName: (name: string) => void
  updateProjectSettings: (settings: ProjectSettings) => void
  addAssets: (newAssets: MediaAsset[]) => { added: MediaAsset[]; skippedDuplicates: number }
  relinkAsset: (updatedAsset: MediaAsset) => { ok: true } | { ok: false; reason: string }
  removeAsset: (assetId: string) => { ok: true } | { ok: false; reason: string }
  commitTracks: (nextTracks: Track[]) => { ok: true } | { ok: false; reason: string }
  commitClipEffects: (nextEffects: ClipEffectsMap) => { ok: true } | { ok: false; reason: string }
  beginEffectsGesture: () => void
  previewClipEffects: (nextEffects: ClipEffectsMap) => { ok: true } | { ok: false; reason: string }
  commitEffectsGesture: () => boolean
  cancelEffectsGesture: () => void
  commitTracksAndEffects: (
    nextTracks: Track[],
    nextEffects: ClipEffectsMap,
    nextTextOverlays?: TextOverlay[]
  ) => { ok: true } | { ok: false; reason: string }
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

function collectValidClipIds(tracks: readonly Track[]): Set<string> {
  const ids = new Set<string>()
  for (const track of tracks) {
    for (const clip of track.clips) {
      ids.add(clip.id)
    }
  }
  return ids
}

function cloneEffects(effects: Readonly<ClipEffectsMap>): ClipEffectsMap {
  return structuredClone(effects) as ClipEffectsMap
}

function serializeEffects(effects: Readonly<ClipEffectsMap>): string {
  const keys = Object.keys(effects)
    .filter((k) => (effects[k]?.length ?? 0) > 0)
    .sort()
  const canonical: ClipEffectsMap = {}
  for (const key of keys) {
    canonical[key] = effects[key]!
  }
  return JSON.stringify(canonical)
}

function serializeOverlays(overlays: readonly TextOverlay[]): string {
  return JSON.stringify(overlays)
}

function computeIsDirty(
  project: Project,
  effects: Readonly<ClipEffectsMap>,
  savedProjectSnapshot: string | null,
  savedEffectsSnapshot: string | null,
  overlays: readonly TextOverlay[],
  savedOverlaysSnapshot: string | null
): boolean {
  const projectDirty = savedProjectSnapshot !== computeProjectSnapshot(project)
  const effectsDirty = (savedEffectsSnapshot ?? '{}') !== serializeEffects(effects)
  const overlaysDirty = (savedOverlaysSnapshot ?? '[]') !== serializeOverlays(overlays)
  return projectDirty || effectsDirty || overlaysDirty
}

/**
 * Pure Zustand store for ReelX project state and bounded timeline undo/redo history.
 * All disk I/O and validation occur in the Electron main process via IPC.
 */
export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  activeProject: null,
  activeFilePath: null,
  lastSavedSnapshot: null,
  lastSavedEffectsSnapshot: null,
  lastSavedOverlaysSnapshot: null,
  isDirty: false,

  clipEffects: {},
  textOverlays: [],
  activeEffectsGesture: null,

  undoStack: [],
  redoStack: [],
  effectUndoStack: [],
  effectRedoStack: [],
  textOverlayUndoStack: [],
  textOverlayRedoStack: [],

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
      lastSavedEffectsSnapshot: '{}',
      lastSavedOverlaysSnapshot: '[]',
      clipEffects: {},
      textOverlays: [],
      activeEffectsGesture: null,
      isDirty: false,
      undoStack: [],
      redoStack: [],
      effectUndoStack: [],
      effectRedoStack: [],
      textOverlayUndoStack: [],
      textOverlayRedoStack: [],
      error: null,
      notice
    })
  },

  setTextOverlays: (overlays, markClean = true) => {
    const cloned = structuredClone(overlays) as TextOverlay[]
    const nextSnap = serializeOverlays(cloned)
    const nextSavedSnap = markClean ? nextSnap : get().lastSavedOverlaysSnapshot
    const current = get().activeProject
    set({
      textOverlays: cloned,
      lastSavedOverlaysSnapshot: nextSavedSnap,
      isDirty: current
        ? computeIsDirty(
            current,
            get().clipEffects,
            get().lastSavedSnapshot,
            get().lastSavedEffectsSnapshot,
            cloned,
            nextSavedSnap
          )
        : false
    })
  },

  setLoadedEffects: (effects, markClean = true) => {
    const current = get().activeProject
    if (!current) return
    const validIds = collectValidClipIds(current.tracks)
    const pruned = pruneClipEffectsMap(effects, validIds)
    const nextEffectsSnap = serializeEffects(pruned)
    const nextSavedEffectsSnap = markClean ? nextEffectsSnap : get().lastSavedEffectsSnapshot
    set({
      clipEffects: pruned,
      lastSavedEffectsSnapshot: nextSavedEffectsSnap,
      isDirty: computeIsDirty(
        current,
        pruned,
        get().lastSavedSnapshot,
        nextSavedEffectsSnap,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      )
    })
  },

  markEffectsSaved: (effects) => {
    const current = get().activeProject
    if (!current) return
    const validIds = collectValidClipIds(current.tracks)
    const pruned = pruneClipEffectsMap(effects, validIds)
    const nextSavedEffectsSnap = serializeEffects(pruned)
    set({
      lastSavedEffectsSnapshot: nextSavedEffectsSnap,
      isDirty: computeIsDirty(
        current,
        get().clipEffects,
        get().lastSavedSnapshot,
        nextSavedEffectsSnap,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      )
    })
  },

  markOverlaysSaved: (overlays) => {
    const current = get().activeProject
    const nextSavedOverlaysSnap = serializeOverlays(overlays)
    if (!current) {
      set({ lastSavedOverlaysSnapshot: nextSavedOverlaysSnap })
      return
    }
    set({
      lastSavedOverlaysSnapshot: nextSavedOverlaysSnap,
      isDirty: computeIsDirty(
        current,
        get().clipEffects,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        nextSavedOverlaysSnap
      )
    })
  },

  markSaved: (project, filePath, notice = null) => {
    const snapshot = computeProjectSnapshot(project)
    set({
      activeProject: project,
      activeFilePath: filePath,
      lastSavedSnapshot: snapshot,
      isDirty: computeIsDirty(
        project,
        get().clipEffects,
        snapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      error: null,
      notice
    })
  },

  clearActiveProject: () =>
    set({
      activeProject: null,
      activeFilePath: null,
      lastSavedSnapshot: null,
      lastSavedEffectsSnapshot: null,
      lastSavedOverlaysSnapshot: null,
      clipEffects: {},
      textOverlays: [],
      activeEffectsGesture: null,
      isDirty: false,
      undoStack: [],
      redoStack: [],
      effectUndoStack: [],
      effectRedoStack: [],
      textOverlayUndoStack: [],
      textOverlayRedoStack: [],
      error: null,
      notice: null
    }),

  updateProjectName: (name) => {
    const current = get().activeProject
    if (!current) return

    const next: Project = { ...current, name }
    set({
      activeProject: next,
      isDirty: computeIsDirty(
        next,
        get().clipEffects,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      notice: null
    })
  },

  updateProjectSettings: (settings) => {
    const current = get().activeProject
    if (!current) return

    const next: Project = { ...current, settings }
    set({
      activeProject: next,
      isDirty: computeIsDirty(
        next,
        get().clipEffects,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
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
    set({
      activeProject: next,
      isDirty: computeIsDirty(
        next,
        get().clipEffects,
        savedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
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
    set({
      activeProject: next,
      isDirty: computeIsDirty(
        next,
        get().clipEffects,
        savedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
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
    set({
      activeProject: next,
      isDirty: computeIsDirty(
        next,
        get().clipEffects,
        savedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      notice: null
    })
    return { ok: true }
  },

  commitTracks: (nextTracks) => {
    const current = get().activeProject
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }
    const currentEffects = get().clipEffects
    const prunedEffects = pruneClipEffectsMap(currentEffects, collectValidClipIds(nextTracks))
    return get().commitTracksAndEffects(nextTracks, prunedEffects)
  },

  commitClipEffects: (nextEffects) => {
    const current = get().activeProject
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }
    if (get().activeEffectsGesture) {
      get().commitEffectsGesture()
    }
    return get().commitTracksAndEffects(current.tracks, nextEffects)
  },

  beginEffectsGesture: () => {
    const current = get().activeProject
    if (!current || get().activeEffectsGesture) return
    set({
      activeEffectsGesture: {
        tracks: cloneTracks(current.tracks),
        effects: cloneEffects(get().clipEffects)
      }
    })
  },

  previewClipEffects: (nextEffects) => {
    const current = get().activeProject
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }
    const prunedNextEffects = pruneClipEffectsMap(nextEffects, collectValidClipIds(current.tracks))
    const parsedEffects = ClipEffectsMapSchema.safeParse(prunedNextEffects)
    if (!parsedEffects.success) {
      return {
        ok: false,
        reason: parsedEffects.error.issues[0]?.message ?? 'Invalid effect stack state.'
      }
    }
    // If no gesture is active (e.g. direct/synthetic edit), commit immediately so edits never get lost.
    if (!get().activeEffectsGesture) {
      return get().commitTracksAndEffects(current.tracks, parsedEffects.data)
    }
    set({
      clipEffects: cloneEffects(parsedEffects.data),
      isDirty: computeIsDirty(
        current,
        parsedEffects.data,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      notice: null
    })
    return { ok: true }
  },

  commitEffectsGesture: () => {
    const gesture = get().activeEffectsGesture
    const current = get().activeProject
    if (!gesture || !current) {
      if (gesture) set({ activeEffectsGesture: null })
      return false
    }

    const currentEffects = get().clipEffects
    const changed = serializeEffects(gesture.effects) !== serializeEffects(currentEffects)
    if (!changed) {
      set({
        activeEffectsGesture: null,
        isDirty: computeIsDirty(
          current,
          currentEffects,
          get().lastSavedSnapshot,
          get().lastSavedEffectsSnapshot,
          get().textOverlays,
          get().lastSavedOverlaysSnapshot
        )
      })
      return false
    }

    const nextUndo = [...get().undoStack, cloneTracks(gesture.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextEffectUndo = [...get().effectUndoStack, cloneEffects(gesture.effects)].slice(
      -MAX_TIMELINE_HISTORY
    )
    const nextOverlayUndo = [
      ...get().textOverlayUndoStack,
      structuredClone(get().textOverlays) as TextOverlay[]
    ].slice(-MAX_TIMELINE_HISTORY)
    set({
      activeEffectsGesture: null,
      undoStack: nextUndo,
      redoStack: [],
      effectUndoStack: nextEffectUndo,
      effectRedoStack: [],
      textOverlayUndoStack: nextOverlayUndo,
      textOverlayRedoStack: [],
      isDirty: computeIsDirty(
        current,
        currentEffects,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      notice: null
    })
    return true
  },

  cancelEffectsGesture: () => {
    const gesture = get().activeEffectsGesture
    const current = get().activeProject
    if (!gesture) return
    if (!current) {
      set({ activeEffectsGesture: null })
      return
    }
    set({
      activeEffectsGesture: null,
      clipEffects: cloneEffects(gesture.effects),
      isDirty: computeIsDirty(
        current,
        gesture.effects,
        get().lastSavedSnapshot,
        get().lastSavedEffectsSnapshot,
        get().textOverlays,
        get().lastSavedOverlaysSnapshot
      )
    })
  },

  commitTracksAndEffects: (nextTracks, nextEffects, nextTextOverlays) => {
    const current = get().activeProject
    if (!current) {
      return { ok: false, reason: 'No active project.' }
    }
    if (nextTextOverlays && nextTextOverlays.length > 200) {
      return { ok: false, reason: 'The project supports up to 200 text overlays. Remove unused overlays or replace the previous edit.' }
    }
    if (get().activeEffectsGesture) {
      get().commitEffectsGesture()
    }
    const savedSnapshot = get().lastSavedSnapshot
    const savedEffectsSnapshot = get().lastSavedEffectsSnapshot

    if (!areTracksReferentiallyValid(nextTracks, current.assets)) {
      return {
        ok: false,
        reason: 'Timeline operation produced invalid clip or track references.'
      }
    }

    const prunedNextEffects = pruneClipEffectsMap(nextEffects, collectValidClipIds(nextTracks))
    const parsedEffects = ClipEffectsMapSchema.safeParse(prunedNextEffects)
    if (!parsedEffects.success) {
      return {
        ok: false,
        reason: parsedEffects.error.issues[0]?.message ?? 'Invalid effect stack state.'
      }
    }

    const currentEffects = get().clipEffects
    const currentOverlays = get().textOverlays
    const resolvedOverlays =
      nextTextOverlays !== undefined
        ? (structuredClone(nextTextOverlays) as TextOverlay[])
        : currentOverlays
    const tracksUnchanged = serializeTracks(current.tracks) === serializeTracks(nextTracks)
    const effectsUnchanged = serializeEffects(currentEffects) === serializeEffects(parsedEffects.data)
    const overlaysUnchanged =
      nextTextOverlays === undefined ||
      JSON.stringify(currentOverlays) === JSON.stringify(resolvedOverlays)

    // Avoid duplicate history entries when state did not actually change.
    if (tracksUnchanged && effectsUnchanged && overlaysUnchanged) {
      return { ok: true }
    }

    const nextUndo = [...get().undoStack, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextEffectUndo = [...get().effectUndoStack, cloneEffects(currentEffects)].slice(
      -MAX_TIMELINE_HISTORY
    )
    const nextOverlayUndo = [
      ...get().textOverlayUndoStack,
      structuredClone(currentOverlays) as TextOverlay[]
    ].slice(-MAX_TIMELINE_HISTORY)

    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(nextTracks)
    }

    set({
      activeProject: nextProject,
      clipEffects: cloneEffects(parsedEffects.data),
      textOverlays: resolvedOverlays,
      undoStack: nextUndo,
      redoStack: [],
      effectUndoStack: nextEffectUndo,
      effectRedoStack: [],
      textOverlayUndoStack: nextOverlayUndo,
      textOverlayRedoStack: [],
      isDirty: computeIsDirty(
        nextProject,
        parsedEffects.data,
        savedSnapshot,
        savedEffectsSnapshot,
        resolvedOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      notice: null
    })
    return { ok: true }
  },

  undoTracks: () => {
    if (get().activeEffectsGesture) {
      get().commitEffectsGesture()
    }
    const current = get().activeProject
    const undoStack = get().undoStack
    const effectUndoStack = get().effectUndoStack
    const textOverlayUndoStack = get().textOverlayUndoStack
    const savedSnapshot = get().lastSavedSnapshot
    const savedEffectsSnapshot = get().lastSavedEffectsSnapshot
    if (!current || undoStack.length === 0) return false

    const previousTracks = undoStack[undoStack.length - 1]
    if (!previousTracks) return false

    // Prevent undo from ever restoring orphan clip references.
    if (!areTracksReferentiallyValid(previousTracks, current.assets)) {
      set({ error: 'Cannot undo: timeline snapshot references missing media assets.' })
      return false
    }

    const previousEffects = effectUndoStack[effectUndoStack.length - 1] ?? {}
    const previousOverlays = textOverlayUndoStack[textOverlayUndoStack.length - 1] ?? []
    const nextUndo = undoStack.slice(0, -1)
    const nextEffectUndo = effectUndoStack.slice(0, -1)
    const nextOverlayUndo = textOverlayUndoStack.slice(0, -1)
    const nextRedo = [...get().redoStack, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextEffectRedo = [...get().effectRedoStack, cloneEffects(get().clipEffects)].slice(
      -MAX_TIMELINE_HISTORY
    )
    const nextOverlayRedo = [
      ...get().textOverlayRedoStack,
      structuredClone(get().textOverlays) as TextOverlay[]
    ].slice(-MAX_TIMELINE_HISTORY)
    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(previousTracks)
    }
    const restoredEffects = pruneClipEffectsMap(
      previousEffects,
      collectValidClipIds(previousTracks)
    )

    set({
      activeProject: nextProject,
      clipEffects: restoredEffects,
      textOverlays: structuredClone(previousOverlays) as TextOverlay[],
      undoStack: nextUndo,
      redoStack: nextRedo,
      effectUndoStack: nextEffectUndo,
      effectRedoStack: nextEffectRedo,
      textOverlayUndoStack: nextOverlayUndo,
      textOverlayRedoStack: nextOverlayRedo,
      isDirty: computeIsDirty(
        nextProject,
        restoredEffects,
        savedSnapshot,
        savedEffectsSnapshot,
        previousOverlays,
        get().lastSavedOverlaysSnapshot
      ),
      error: null,
      notice: null
    })
    return true
  },

  redoTracks: () => {
    if (get().activeEffectsGesture) {
      get().commitEffectsGesture()
    }
    const current = get().activeProject
    const redoStack = get().redoStack
    const effectRedoStack = get().effectRedoStack
    const textOverlayRedoStack = get().textOverlayRedoStack
    const savedSnapshot = get().lastSavedSnapshot
    const savedEffectsSnapshot = get().lastSavedEffectsSnapshot
    if (!current || redoStack.length === 0) return false

    const restoredTracks = redoStack[redoStack.length - 1]
    if (!restoredTracks) return false

    if (!areTracksReferentiallyValid(restoredTracks, current.assets)) {
      set({ error: 'Cannot redo: timeline snapshot references missing media assets.' })
      return false
    }

    const restoredRawEffects = effectRedoStack[effectRedoStack.length - 1] ?? {}
    const restoredOverlays = textOverlayRedoStack[textOverlayRedoStack.length - 1] ?? []
    const nextRedo = redoStack.slice(0, -1)
    const nextEffectRedo = effectRedoStack.slice(0, -1)
    const nextOverlayRedo = textOverlayRedoStack.slice(0, -1)
    const nextUndo = [...get().undoStack, cloneTracks(current.tracks)].slice(-MAX_TIMELINE_HISTORY)
    const nextEffectUndo = [...get().effectUndoStack, cloneEffects(get().clipEffects)].slice(
      -MAX_TIMELINE_HISTORY
    )
    const nextOverlayUndo = [
      ...get().textOverlayUndoStack,
      structuredClone(get().textOverlays) as TextOverlay[]
    ].slice(-MAX_TIMELINE_HISTORY)
    const nextProject: Project = {
      ...current,
      tracks: cloneTracks(restoredTracks)
    }
    const restoredEffects = pruneClipEffectsMap(
      restoredRawEffects,
      collectValidClipIds(restoredTracks)
    )

    set({
      activeProject: nextProject,
      clipEffects: restoredEffects,
      textOverlays: structuredClone(restoredOverlays) as TextOverlay[],
      undoStack: nextUndo,
      redoStack: nextRedo,
      effectUndoStack: nextEffectUndo,
      effectRedoStack: nextEffectRedo,
      textOverlayUndoStack: nextOverlayUndo,
      textOverlayRedoStack: nextOverlayRedo,
      isDirty: computeIsDirty(
        nextProject,
        restoredEffects,
        savedSnapshot,
        savedEffectsSnapshot,
        restoredOverlays,
        get().lastSavedOverlaysSnapshot
      ),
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
