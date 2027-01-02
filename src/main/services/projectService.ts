import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  MAX_PROJECT_FILE_BYTES,
  DEFAULT_PROJECT_SETTINGS,
  ProjectSchema,
  buildNewProjectDocument,
  type Project,
  type ProjectSettings,
  type RecentProjectEntry
} from '@shared/project'
import { migrateAndValidateProject } from '@shared/projectMigrations'
import type { CreateAutomaticProjectRequest, ProjectDocumentResult, ProjectStorageSettings } from '@shared/schemas'
import { MODE_DETAILS } from '@shared/studioModes'
import type { ProjectStorageStore } from './projectStorageStore'
import {
  IpcAppError,
  atomicWriteJson,
  ensureProjectExtension,
  fileExists,
  hasSupportedProjectExtension,
  mapNodeFsError,
  normalizeAbsolutePath,
  sanitizeProjectFileName
} from './fileUtils'
import { RecentProjectsStore } from './recentProjectsStore'
import { logger } from './logger'

export class ProjectService {
  private readonly recentStore: RecentProjectsStore
  private readonly onAuthorizeMediaPaths?: (paths: readonly string[]) => void
  private readonly storageStore?: ProjectStorageStore
  private automaticCreationInProgress = false
  private dirty = false
  private activeSaves = 0

  constructor(
    recentStore: RecentProjectsStore,
    options?: { onAuthorizeMediaPaths?: (paths: readonly string[]) => void; storageStore?: ProjectStorageStore }
  ) {
    this.recentStore = recentStore
    this.onAuthorizeMediaPaths = options?.onAuthorizeMediaPaths
    this.storageStore = options?.storageStore
  }

  setDirty(isDirty: boolean): void {
    this.dirty = isDirty
  }

  isDirty(): boolean {
    return this.dirty
  }

  isSaving(): boolean {
    return this.activeSaves > 0 || this.automaticCreationInProgress
  }

  async listRecent(): Promise<RecentProjectEntry[]> {
    return this.recentStore.list()
  }

  async removeRecent(filePath: string): Promise<RecentProjectEntry[]> {
    return this.recentStore.remove(filePath)
  }

  private requireStorage(): ProjectStorageStore {
    if (!this.storageStore) throw new IpcAppError('INTERNAL_ERROR', 'Project storage is not configured.')
    return this.storageStore
  }

  async getStorageSettings(): Promise<ProjectStorageSettings> {
    return this.requireStorage().get()
  }

  async chooseStorageDirectory(directory: string): Promise<ProjectStorageSettings> {
    return this.requireStorage().choose(directory)
  }

  async resetStorageDirectory(): Promise<ProjectStorageSettings> {
    return this.requireStorage().reset()
  }

  /** Creates a complete saved project without asking for name, directory or video profile. */
  async createAutomaticProject(params: CreateAutomaticProjectRequest): Promise<ProjectDocumentResult> {
    if (this.automaticCreationInProgress) {
      throw new IpcAppError('INTERNAL_ERROR', 'A new project is already being created. Please wait.')
    }
    this.automaticCreationInProgress = true
    let projectDirectory: string | null = null
    try {
      const { directory } = await this.requireStorage().get()
      const namePrefix = params.mode ? MODE_DETAILS[params.mode].title : 'Project'
      const now = new Date()
      const pad = (value: number) => String(value).padStart(2, '0')
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
      try {
        await fs.mkdir(directory, { recursive: true })
        // mkdtemp reserves a unique empty folder even if creations occur in the same second.
        projectDirectory = await fs.mkdtemp(path.join(directory, `${namePrefix} ${stamp}-`))
      } catch (error) {
        const mapped = mapNodeFsError(error, 'Cannot create the project folder.')
        throw new IpcAppError(mapped.code, `Project storage cannot be used at "${directory}". ${mapped.message} Open Settings → Project storage to choose an available drive or folder.`)
      }
      return await this.createProject({
        name: path.basename(projectDirectory),
        directory: projectDirectory,
        settings: { ...DEFAULT_PROJECT_SETTINGS }
      })
    } catch (error) {
      // Never delete a project that was already written; remove only the empty reserved folder.
      if (projectDirectory) await fs.rmdir(projectDirectory).catch(() => undefined)
      throw error
    } finally {
      this.automaticCreationInProgress = false
    }
  }

  async createProject(params: {
    name: string
    directory: string
    settings: ProjectSettings
  }): Promise<ProjectDocumentResult> {
    const dirPath = normalizeAbsolutePath(params.directory)

    const dirStat = await fs.stat(dirPath).catch((error) => {
      throw mapNodeFsError(error, 'Selected project folder does not exist or cannot be accessed.')
    })
    if (!dirStat.isDirectory()) {
      throw new IpcAppError('INVALID_PATH', 'Selected project save location must be a folder.')
    }

    const fileName = sanitizeProjectFileName(params.name)
    const targetPath = path.join(dirPath, fileName)

    if (await fileExists(targetPath)) {
      throw new IpcAppError(
        'FILE_EXISTS',
        `A project file named "${fileName}" already exists in this folder. Choose a different name or location.`
      )
    }

    const project = buildNewProjectDocument({
      name: params.name,
      settings: params.settings,
      generateId: () => nanoid(16)
    })

    await atomicWriteJson(targetPath, project)
    await this.recentStore.upsert({
      id: project.id,
      name: project.name,
      filePath: targetPath,
      updatedAt: project.updatedAt
    })

    this.dirty = false
    logger.info('project', 'Created new project', {
      projectId: project.id,
      schemaVersion: project.schemaVersion
    })

    return {
      project,
      filePath: targetPath,
      migratedFromVersion: null
    }
  }

  async openProject(filePath: string): Promise<ProjectDocumentResult> {
    const normalizedPath = normalizeAbsolutePath(filePath)

    if (!hasSupportedProjectExtension(normalizedPath)) {
      throw new IpcAppError(
        'INVALID_PROJECT',
        'Only ReelX project JSON files (.reelx.json or .json) can be opened.'
      )
    }

    const stat = await fs.stat(normalizedPath).catch((error) => {
      throw mapNodeFsError(error, 'Could not access project file.')
    })

    if (!stat.isFile()) {
      throw new IpcAppError('INVALID_PATH', 'Selected project path is not a file.')
    }

    if (stat.size > MAX_PROJECT_FILE_BYTES) {
      throw new IpcAppError(
        'FILE_TOO_LARGE',
        'Selected file exceeds the maximum supported project size (50 MB).'
      )
    }

    let rawText: string
    try {
      rawText = await fs.readFile(normalizedPath, 'utf8')
    } catch (error) {
      throw mapNodeFsError(error, 'Failed to read project file.')
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch {
      throw new IpcAppError(
        'INVALID_PROJECT',
        'Project file is corrupted or does not contain valid JSON.'
      )
    }

    const migrated = migrateAndValidateProject(parsedJson)
    if (!migrated.ok) {
      throw new IpcAppError(migrated.code, migrated.message)
    }

    await this.recentStore.upsert({
      id: migrated.project.id,
      name: migrated.project.name,
      filePath: normalizedPath,
      updatedAt: migrated.project.updatedAt
    })

    // Authorize project asset paths for token-gated preview streaming.
    this.onAuthorizeMediaPaths?.(migrated.project.assets.map((asset) => asset.path))

    this.dirty = false
    logger.info('project', 'Opened project', {
      projectId: migrated.project.id,
      schemaVersion: migrated.project.schemaVersion,
      migratedFromVersion: migrated.migratedFromVersion
    })

    return {
      project: migrated.project,
      filePath: normalizedPath,
      migratedFromVersion: migrated.migratedFromVersion
    }
  }

  /**
   * Saves a validated ReelX project document atomically.
   * Refuses to overwrite existing non-ReelX files to protect unrelated user data.
   */
  async saveProject(params: {
    project: Project
    filePath: string
    enforceReelXExtension?: boolean
    assignNewProjectId?: boolean
  }): Promise<ProjectDocumentResult> {
    const validatedInput = ProjectSchema.safeParse(params.project)
    if (!validatedInput.success) {
      throw new IpcAppError('INVALID_PROJECT', 'Project data failed validation before saving.')
    }

    const targetPath = params.enforceReelXExtension
      ? ensureProjectExtension(params.filePath)
      : normalizeAbsolutePath(params.filePath)

    if (!hasSupportedProjectExtension(targetPath)) {
      throw new IpcAppError(
        'INVALID_PATH',
        'Projects can only be saved to .reelx.json or .json files.'
      )
    }

    // Guard against accidentally overwriting an unrelated existing JSON file.
    if (await fileExists(targetPath)) {
      const existingStat = await fs.stat(targetPath).catch((error) => {
        throw mapNodeFsError(error, 'Could not inspect target file before saving.')
      })
      if (!existingStat.isFile()) {
        throw new IpcAppError('INVALID_PATH', 'Save target must be a file path, not a folder.')
      }
      if (existingStat.size > MAX_PROJECT_FILE_BYTES) {
        throw new IpcAppError(
          'INVALID_PROJECT',
          'Refusing to overwrite an existing file that is not a valid ReelX project.'
        )
      }
      try {
        const existingText = await fs.readFile(targetPath, 'utf8')
        const existingJson: unknown = JSON.parse(existingText)
        const existingCheck = migrateAndValidateProject(existingJson)
        if (!existingCheck.ok) {
          throw new IpcAppError(
            'INVALID_PROJECT',
            'Refusing to overwrite an existing file that is not a valid ReelX project.'
          )
        }
      } catch (error) {
        if (error instanceof IpcAppError) throw error
        throw new IpcAppError(
          'INVALID_PROJECT',
          'Refusing to overwrite an existing file that is not a valid ReelX project.'
        )
      }
    }

    const updatedProject: Project = ProjectSchema.parse({
      ...validatedInput.data,
      id: params.assignNewProjectId ? nanoid(16) : validatedInput.data.id,
      updatedAt: new Date().toISOString()
    })

    this.activeSaves += 1
    try {
      await atomicWriteJson(targetPath, updatedProject)
      await this.recentStore.upsert({
        id: updatedProject.id,
        name: updatedProject.name,
        filePath: targetPath,
        updatedAt: updatedProject.updatedAt
      })
    } finally {
      this.activeSaves = Math.max(0, this.activeSaves - 1)
    }

    this.onAuthorizeMediaPaths?.(updatedProject.assets.map((asset) => asset.path))

    this.dirty = false
    logger.info('project', 'Saved project', {
      projectId: updatedProject.id,
      schemaVersion: updatedProject.schemaVersion
    })

    return {
      project: updatedProject,
      filePath: targetPath,
      migratedFromVersion: null
    }
  }
}
