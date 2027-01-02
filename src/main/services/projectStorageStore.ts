import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { ProjectStoragePreferenceSchema, type ProjectStorageSettings } from '@shared/schemas'
import { atomicWriteJson, IpcAppError, mapNodeFsError, normalizeAbsolutePath } from './fileUtils'

/** Local project documents live on the requested E: drive on Windows. */
export function defaultProjectDirectory(platform: NodeJS.Platform, documentsDirectory: string): string {
  return platform === 'win32'
    ? path.win32.join('E:\\', 'ReelX', 'Projects')
    : path.join(documentsDirectory, 'ReelX', 'Projects')
}

export class ProjectStorageStore {
  readonly defaultDirectory: string
  private readonly storePath: string

  constructor(storePath: string, defaultDirectory: string) {
    this.storePath = normalizeAbsolutePath(storePath)
    this.defaultDirectory = normalizeAbsolutePath(defaultDirectory)
  }

  async get(): Promise<ProjectStorageSettings> {
    try {
      const content = await fs.readFile(this.storePath, 'utf8')
      const parsed = ProjectStoragePreferenceSchema.parse(JSON.parse(content))
      if (!path.isAbsolute(parsed.directory)) throw new Error('Invalid storage preference.')
      return { directory: normalizeAbsolutePath(parsed.directory), defaultDirectory: this.defaultDirectory }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { directory: this.defaultDirectory, defaultDirectory: this.defaultDirectory }
      }
      throw new IpcAppError('INVALID_PATH', 'Project storage preference is unavailable. Choose a folder or reset the default in Settings → Project storage.')
    }
  }

  /** Called only with a folder selected using the native folder picker. */
  async choose(directory: string): Promise<ProjectStorageSettings> {
    if (!path.isAbsolute(directory)) throw new IpcAppError('INVALID_PATH', 'Choose an absolute project folder.')
    const normalized = normalizeAbsolutePath(directory)
    try {
      const stat = await fs.stat(normalized)
      if (!stat.isDirectory()) throw new IpcAppError('INVALID_PATH', 'Choose a folder, not a file.')
      await fs.access(normalized, constants.W_OK)
    } catch (error) {
      throw mapNodeFsError(error, 'The selected project folder cannot be accessed.')
    }
    return this.persist(normalized)
  }

  async reset(): Promise<ProjectStorageSettings> {
    return this.persist(this.defaultDirectory)
  }

  private async persist(directory: string): Promise<ProjectStorageSettings> {
    const preference = ProjectStoragePreferenceSchema.parse({ schemaVersion: 1, directory })
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, preference)
    return { directory, defaultDirectory: this.defaultDirectory }
  }
}
