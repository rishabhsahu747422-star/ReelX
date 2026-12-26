import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  MAX_RECENT_PROJECTS,
  RecentProjectsFileSchema,
  type RecentProjectEntry,
  type StoredRecentProject
} from '@shared/project'
import { atomicWriteJson, fileExists, normalizeAbsolutePath, pathKey } from './fileUtils'
import { logger } from './logger'

export class RecentProjectsStore {
  private readonly storePath: string

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  private async readEntries(): Promise<StoredRecentProject[]> {
    try {
      const content = await fs.readFile(this.storePath, 'utf8')
      const raw: unknown = JSON.parse(content)
      const parsed = RecentProjectsFileSchema.safeParse(raw)
      if (!parsed.success) {
        logger.warn('recent-projects', 'Recent projects store failed validation; starting fresh')
        return []
      }
      return parsed.data.entries
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException
      if (nodeError?.code !== 'ENOENT') {
        logger.warn('recent-projects', 'Could not read recent projects store', {
          message: error instanceof Error ? error.message : String(error)
        })
      }
      return []
    }
  }

  private async writeEntries(entries: StoredRecentProject[]): Promise<void> {
    const dir = path.dirname(this.storePath)
    await fs.mkdir(dir, { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: 1,
      entries: entries.slice(0, MAX_RECENT_PROJECTS)
    })
  }

  async list(): Promise<RecentProjectEntry[]> {
    const entries = await this.readEntries()
    return Promise.all(
      entries.map(async (entry) => ({
        ...entry,
        exists: await fileExists(entry.filePath)
      }))
    )
  }

  async upsert(entry: {
    id: string
    name: string
    filePath: string
    updatedAt: string
    lastOpenedAt?: string
  }): Promise<RecentProjectEntry[]> {
    const normalizedPath = normalizeAbsolutePath(entry.filePath)
    const key = pathKey(normalizedPath)
    const nowIso = entry.lastOpenedAt ?? new Date().toISOString()

    const current = await this.readEntries()
    const filtered = current.filter((item) => pathKey(item.filePath) !== key)
    const next: StoredRecentProject[] = [
      {
        id: entry.id,
        name: entry.name,
        filePath: normalizedPath,
        updatedAt: entry.updatedAt,
        lastOpenedAt: nowIso
      },
      ...filtered
    ].slice(0, MAX_RECENT_PROJECTS)

    await this.writeEntries(next)
    return this.list()
  }

  /**
   * Removes an entry from the recent projects list WITHOUT deleting the project file.
   */
  async remove(filePath: string): Promise<RecentProjectEntry[]> {
    const key = pathKey(filePath)
    const current = await this.readEntries()
    const next = current.filter((item) => pathKey(item.filePath) !== key)
    await this.writeEntries(next)
    return this.list()
  }
}
