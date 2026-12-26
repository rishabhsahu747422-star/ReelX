import type { MediaAsset, Project } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import { bridge } from './bridge'
import { useMediaStore } from '../store/mediaStore'
import { useProjectStore } from '../store/projectStore'

/**
 * Orchestrates validated IPC media operations outside Zustand stores.
 */
export const mediaActions = {
  async requestThumbnail(asset: MediaAsset, options?: { force?: boolean }): Promise<void> {
    const mediaStore = useMediaStore.getState()
    if (asset.mediaType === 'audio') {
      mediaStore.setThumbnailState(asset.id, {
        status: 'audio',
        dataUrl: null,
        error: null
      })
      return
    }

    const existing = mediaStore.thumbnails[asset.id]
    if (!options?.force && (existing?.status === 'loading' || existing?.status === 'ready')) {
      return
    }

    mediaStore.setThumbnailState(asset.id, {
      status: 'loading',
      dataUrl: null,
      error: null
    })

    try {
      const result = await bridge.media.getThumbnail({
        assetId: asset.id,
        filePath: asset.path,
        mediaType: asset.mediaType,
        durationUs: asset.durationUs
      })
      if (!result.ok) {
        useMediaStore.getState().setThumbnailState(asset.id, {
          status: 'failed',
          dataUrl: null,
          error: result.error.message
        })
        return
      }
      useMediaStore.getState().setThumbnailState(asset.id, {
        status: result.data.status,
        dataUrl: result.data.dataUrl,
        error: result.data.error
      })
    } catch (error) {
      useMediaStore.getState().setThumbnailState(asset.id, {
        status: 'failed',
        dataUrl: null,
        error: error instanceof Error ? error.message : 'Unable to load thumbnail.'
      })
    }
  },

  async syncAssetsHealth(project: Project): Promise<void> {
    if (project.assets.length === 0) return

    try {
      const response = await bridge.media.checkAssets({
        assets: project.assets.map((asset) => ({ id: asset.id, path: asset.path }))
      })
      if (response.ok) {
        useMediaStore.getState().setAvailabilityMap(response.data.availability)
        for (const asset of project.assets) {
          const isAvailable = response.data.availability[asset.id] ?? true
          if (!isAvailable) {
            useMediaStore.getState().setThumbnailState(asset.id, {
              status: 'missing',
              dataUrl: null,
              error: 'Source media file is missing or inaccessible.'
            })
          } else {
            void this.requestThumbnail(asset)
          }
        }
      }
    } catch {
      // Keep UI usable even if availability check fails transiently.
    }
  },

  async importMediaWithDialog(): Promise<void> {
    const projectStore = useProjectStore.getState()
    if (!projectStore.activeProject) {
      projectStore.setError('Create or open a project before importing media.')
      return
    }

    const mediaStore = useMediaStore.getState()
    mediaStore.setImporting(true)
    mediaStore.clearImportFeedback()
    projectStore.setError(null)

    try {
      const result = await bridge.media.importDialog()
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        return
      }

      if (result.data.canceled) {
        return
      }

      const { added, skippedDuplicates } = useProjectStore
        .getState()
        .addAssets(result.data.imported)

      const availability: Record<string, boolean> = {}
      for (const asset of added) {
        availability[asset.id] = true
      }
      if (added.length > 0) {
        useMediaStore.getState().setAvailabilityMap(availability)
        useMediaStore.getState().selectAsset(added[0]?.id ?? null)
        // Kick off thumbnail generation asynchronously without blocking import completion.
        for (const asset of added) {
          void this.requestThumbnail(asset)
        }
      }

      const parts: string[] = []
      if (added.length > 0) {
        parts.push(`Imported ${added.length} file${added.length === 1 ? '' : 's'}`)
      }
      if (skippedDuplicates > 0) {
        parts.push(
          `Skipped ${skippedDuplicates} duplicate${skippedDuplicates === 1 ? '' : 's'}`
        )
      }
      if (result.data.failed.length > 0) {
        parts.push(
          `${result.data.failed.length} failed`
        )
      }

      useMediaStore.getState().setImportFeedback({
        failures: result.data.failed,
        notice: parts.length > 0 ? parts.join(' · ') : null
      })
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Media import failed.')
    } finally {
      useMediaStore.getState().setImporting(false)
    }
  },

  async relinkAssetWithDialog(asset: MediaAsset): Promise<boolean> {
    const projectStore = useProjectStore.getState()
    if (!projectStore.activeProject) {
      projectStore.setError('No active project.')
      return false
    }

    projectStore.setError(null)
    try {
      const result = await bridge.media.relinkDialog({
        assetId: asset.id,
        expectedMediaType: asset.mediaType
      })
      if (!result.ok) {
        useProjectStore.getState().setError(result.error.message)
        return false
      }
      if (result.data.canceled || !result.data.asset) {
        return false
      }

      const relinked = result.data.asset
      const updateResult = useProjectStore.getState().relinkAsset(relinked)
      if (!updateResult.ok) {
        useProjectStore.getState().setError(updateResult.reason)
        return false
      }

      useMediaStore.getState().setAvailabilityMap({ [relinked.id]: true })
      void this.requestThumbnail(relinked, { force: true })
      useProjectStore
        .getState()
        .setNotice(`Relinked "${getMediaFileName(relinked.path)}". Save project to persist.`)
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(error instanceof Error ? error.message : 'Unable to relink media asset.')
      return false
    }
  },

  removeAssetFromProject(assetId: string): void {
    const result = useProjectStore.getState().removeAsset(assetId)
    if (!result.ok) {
      useProjectStore.getState().setError(result.reason)
      return
    }
    useMediaStore.getState().removeAssetState(assetId)
    useProjectStore.getState().setError(null)
  },

  async refreshAssetsStatus(): Promise<void> {
    const activeProject = useProjectStore.getState().activeProject
    if (!activeProject) return
    await this.syncAssetsHealth(activeProject)
  }
}
