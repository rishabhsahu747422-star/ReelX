import path from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import {
  CreateProjectRequestSchema,
  CreateAutomaticProjectRequestSchema,
  EmptyPayloadSchema,
  OpenProjectRequestSchema,
  RemoveRecentProjectRequestSchema,
  SaveProjectAsRequestSchema,
  SaveProjectRequestSchema,
  SetDirtyStateRequestSchema,
  type PickFolderResponse,
  type ProjectStorageSettings,
  type ProjectDocumentResult
} from '@shared/schemas'
import type { RecentProjectEntry } from '@shared/project'
import type { ProjectService } from '../services/projectService'
import { sanitizeProjectFileName } from '../services/fileUtils'
import { registerValidatedIpcHandler } from './validation'

function resolveTargetWindow(sender: Electron.WebContents): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(sender) ?? undefined
}

export function registerProjectHandlers(projectService: ProjectService): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.pickFolder,
    schema: EmptyPayloadSchema,
    handler: async (event): Promise<PickFolderResponse> => {
      const win = resolveTargetWindow(event.sender)
      const options: Electron.OpenDialogOptions = {
        title: 'Choose Project Save Folder',
        properties: ['openDirectory', 'createDirectory']
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)

      if (result.canceled || result.filePaths.length === 0) {
        return { path: null }
      }
      return { path: result.filePaths[0] ?? null }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.create,
    schema: CreateProjectRequestSchema,
    handler: async (_event, payload): Promise<ProjectDocumentResult> =>
      projectService.createProject(payload)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.createAutomatic,
    schema: CreateAutomaticProjectRequestSchema,
    handler: (_event, payload): Promise<ProjectDocumentResult> =>
      projectService.createAutomaticProject(payload)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.getStorageSettings,
    schema: EmptyPayloadSchema,
    handler: (): Promise<ProjectStorageSettings> => projectService.getStorageSettings()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.chooseStorageDirectory,
    schema: EmptyPayloadSchema,
    handler: async (event): Promise<ProjectStorageSettings | null> => {
      const win = resolveTargetWindow(event.sender)
      const current = await projectService.getStorageSettings().catch(() => null)
      const options: Electron.OpenDialogOptions = {
        title: 'Choose Default Project Storage',
        defaultPath: current?.directory,
        properties: ['openDirectory', 'createDirectory']
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || !result.filePaths[0]) return null
      return projectService.chooseStorageDirectory(result.filePaths[0])
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.resetStorageDirectory,
    schema: EmptyPayloadSchema,
    handler: (): Promise<ProjectStorageSettings> => projectService.resetStorageDirectory()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.open,
    schema: OpenProjectRequestSchema,
    handler: async (_event, payload): Promise<ProjectDocumentResult> =>
      projectService.openProject(payload.filePath)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.openDialog,
    schema: EmptyPayloadSchema,
    handler: async (event): Promise<ProjectDocumentResult | null> => {
      const win = resolveTargetWindow(event.sender)
      const options: Electron.OpenDialogOptions = {
        title: 'Open ReelX Project',
        properties: ['openFile'],
        filters: [{ name: 'ReelX Project (*.reelx.json, *.json)', extensions: ['json'] }]
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)

      if (result.canceled || !result.filePaths[0]) {
        return null
      }
      return projectService.openProject(result.filePaths[0])
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.save,
    schema: SaveProjectRequestSchema,
    handler: async (_event, payload): Promise<ProjectDocumentResult> =>
      projectService.saveProject({
        project: payload.project,
        filePath: payload.filePath
      })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.saveAs,
    schema: SaveProjectAsRequestSchema,
    handler: async (event, payload): Promise<ProjectDocumentResult | null> => {
      const win = resolveTargetWindow(event.sender)
      const defaultFileName = sanitizeProjectFileName(payload.project.name)
      const defaultPath = payload.currentFilePath
        ? path.join(path.dirname(payload.currentFilePath), defaultFileName)
        : defaultFileName

      const options: Electron.SaveDialogOptions = {
        title: 'Save ReelX Project As',
        defaultPath,
        filters: [{ name: 'ReelX Project (*.reelx.json)', extensions: ['json'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory']
      }
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)

      if (result.canceled || !result.filePath) {
        return null
      }

      return projectService.saveProject({
        project: payload.project,
        filePath: result.filePath,
        enforceReelXExtension: true,
        assignNewProjectId: true
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.listRecent,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<RecentProjectEntry[]> => projectService.listRecent()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.removeRecent,
    schema: RemoveRecentProjectRequestSchema,
    handler: async (_event, payload): Promise<RecentProjectEntry[]> =>
      projectService.removeRecent(payload.filePath)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.project.setDirty,
    schema: SetDirtyStateRequestSchema,
    handler: (_event, payload): { isDirty: boolean } => {
      projectService.setDirty(payload.isDirty)
      return { isDirty: projectService.isDirty() }
    }
  })
}
