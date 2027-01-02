import type { ProjectSettings } from '@shared/project'
import type { CreateAutomaticProjectRequest, ProjectDocumentResult } from '@shared/schemas'
import type { IpcResult } from '@shared/ipc'
import { bridge } from './bridge'
import { editingToolsActions } from './editingToolsActions'
import { mediaActions } from './mediaActions'
import { useMediaStore } from '../store/mediaStore'
import { useProjectStore } from '../store/projectStore'
import { useTimelineStore } from '../store/timelineStore'

async function createAndLoadProject(
  create: () => Promise<IpcResult<ProjectDocumentResult>>
): Promise<{ ok: true } | { ok: false; error: string }> {
  const store = useProjectStore.getState()
  if (store.isLoadingProject) return { ok: false, error: 'A project is already being loaded.' }
  store.setLoadingProject(true)
  store.setError(null)
  try {
    const result = await create()
    if (!result.ok) {
      useProjectStore.getState().setError(result.error.message)
      return { ok: false, error: result.error.message }
    }
    useMediaStore.getState().resetForProject()
    useTimelineStore.getState().resetForProject()
    useProjectStore.getState().setLoadedProject(
      result.data.project, result.data.filePath, 'Project created and saved.'
    )
    await projectActions.refreshRecent()
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create project.'
    useProjectStore.getState().setError(message)
    return { ok: false, error: message }
  } finally {
    useProjectStore.getState().setLoadingProject(false)
  }
}

/**
 * Orchestrates validated IPC project operations and syncs the pure Zustand store.
 * Keeping IPC outside the store preserves clear separation of concerns.
 */
export const projectActions = {
  async refreshRecent(): Promise<void> {
    const store = useProjectStore.getState()
    store.setLoadingRecent(true)
    try {
      const result = await bridge.project.listRecent()
      if (result.ok) {
        useProjectStore.getState().setRecentProjects(result.data)
      } else {
        useProjectStore.getState().setError(result.error.message)
      }
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to load recent projects.')
    } finally {
      useProjectStore.getState().setLoadingRecent(false)
    }
  },

  async removeRecent(filePath: string): Promise<void> {
    try {
      const result = await bridge.project.removeRecent({ filePath })
      if (result.ok) {
        useProjectStore.getState().setRecentProjects(result.data)
      } else {
        useProjectStore.getState().setError(result.error.message)
      }
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to update recent projects.')
    }
  },

  async createProject(params: {
    name: string
    directory: string
    settings: ProjectSettings
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    return createAndLoadProject(() => bridge.project.create(params))
  },

  async createAutomaticProject(params: CreateAutomaticProjectRequest): Promise<{ ok: true } | { ok: false; error: string }> {
    return createAndLoadProject(() => bridge.project.createAutomatic(params))
  },

  async openProjectByPath(filePath: string): Promise<boolean> {
    const store = useProjectStore.getState()
    store.setLoadingProject(true)
    store.setError(null)
    try {
      const result = await bridge.project.open({ filePath })
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        await this.refreshRecent()
        return false
      }
      const notice =
        result.data.migratedFromVersion !== null
          ? `Opened and migrated project from schema v${result.data.migratedFromVersion}.`
          : null
      useMediaStore.getState().resetForProject()
      useTimelineStore.getState().resetForProject()
      useProjectStore.getState().setLoadedProject(result.data.project, result.data.filePath, notice)
      void editingToolsActions.loadSidecarEffectsForProject(result.data.project.id)
      void mediaActions.syncAssetsHealth(result.data.project)
      await this.refreshRecent()
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to open project.')
      return false
    } finally {
      useProjectStore.getState().setLoadingProject(false)
    }
  },

  async openProjectWithDialog(): Promise<boolean> {
    const store = useProjectStore.getState()
    store.setLoadingProject(true)
    store.setError(null)
    try {
      const result = await bridge.project.openDialog()
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        return false
      }
      if (!result.data) {
        return false
      }
      const notice =
        result.data.migratedFromVersion !== null
          ? `Opened and migrated project from schema v${result.data.migratedFromVersion}.`
          : null
      useMediaStore.getState().resetForProject()
      useTimelineStore.getState().resetForProject()
      useProjectStore.getState().setLoadedProject(result.data.project, result.data.filePath, notice)
      void editingToolsActions.loadSidecarEffectsForProject(result.data.project.id)
      void mediaActions.syncAssetsHealth(result.data.project)
      await this.refreshRecent()
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to open project.')
      return false
    } finally {
      useProjectStore.getState().setLoadingProject(false)
    }
  },

  async saveActiveProject(): Promise<boolean> {
    const { activeProject, activeFilePath } = useProjectStore.getState()
    if (!activeProject) return false
    if (!activeFilePath) {
      return this.saveActiveProjectAs()
    }

    useProjectStore.getState().setSaving(true)
    useProjectStore.getState().setError(null)
    try {
      const result = await bridge.project.save({
        filePath: activeFilePath,
        project: activeProject
      })
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        return false
      }
      const { clipEffects, textOverlays } = useProjectStore.getState()
      const validClipIds = result.data.project.tracks.flatMap((t) => t.clips.map((c) => c.id))
      const fxResult = await bridge.editingTools.saveProjectEffects({
        projectId: result.data.project.id,
        clipEffects,
        validClipIds
      })
      if (fxResult.ok) {
        useProjectStore.getState().markEffectsSaved(fxResult.data)
      } else {
        useProjectStore.getState().setError(fxResult.error.message)
        return false
      }
      const ovResult = await bridge.editingTools.saveProjectTextOverlays({
        projectId: result.data.project.id,
        textOverlays
      })
      if (!ovResult.ok) {
        useProjectStore.getState().setError(ovResult.error.message)
        return false
      }
      useProjectStore.getState().markOverlaysSaved(ovResult.data)
      const timeLabel = new Date(result.data.project.updatedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      })
      useProjectStore
        .getState()
        .markSaved(result.data.project, result.data.filePath, `Saved at ${timeLabel}`)
      void bridge.autosave.discardSnapshot({ projectId: result.data.project.id }).catch(() => undefined)
      await this.refreshRecent()
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to save project.')
      return false
    } finally {
      useProjectStore.getState().setSaving(false)
    }
  },

  async saveActiveProjectAs(): Promise<boolean> {
    const { activeProject, activeFilePath } = useProjectStore.getState()
    if (!activeProject) return false

    useProjectStore.getState().setSaving(true)
    useProjectStore.getState().setError(null)
    try {
      const result = await bridge.project.saveAs({
        currentFilePath: activeFilePath,
        project: activeProject
      })
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        return false
      }
      if (!result.data) {
        return false
      }
      const { clipEffects, textOverlays } = useProjectStore.getState()
      const validClipIds = result.data.project.tracks.flatMap((t) => t.clips.map((c) => c.id))
      const fxResult = await bridge.editingTools.saveProjectEffects({
        projectId: result.data.project.id,
        clipEffects,
        validClipIds
      })
      if (fxResult.ok) {
        useProjectStore.getState().markEffectsSaved(fxResult.data)
      } else {
        useProjectStore.getState().setError(fxResult.error.message)
        return false
      }
      const ovResult = await bridge.editingTools.saveProjectTextOverlays({
        projectId: result.data.project.id,
        textOverlays
      })
      if (!ovResult.ok) {
        useProjectStore.getState().setError(ovResult.error.message)
        return false
      }
      useProjectStore.getState().markOverlaysSaved(ovResult.data)
      const timeLabel = new Date(result.data.project.updatedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      })
      useProjectStore
        .getState()
        .markSaved(result.data.project, result.data.filePath, `Saved copy at ${timeLabel}`)
      void bridge.autosave.discardSnapshot({ projectId: result.data.project.id }).catch(() => undefined)
      await this.refreshRecent()
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Failed to save project copy.')
      return false
    } finally {
      useProjectStore.getState().setSaving(false)
    }
  },

  async syncDirtyState(isDirty: boolean): Promise<void> {
    try {
      await bridge.project.setDirty({ isDirty })
    } catch {
      // Non-fatal during unmount/shutdown.
    }
  }
}
