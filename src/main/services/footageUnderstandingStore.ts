import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  AssetFootageUnderstandingSchema,
  FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
  ProjectFootageUnderstandingSchema,
  type AssetFootageUnderstanding,
  type ProjectFootageUnderstanding
} from '@shared/footageUnderstanding'
import { atomicWriteJson, normalizeAbsolutePath } from './fileUtils'
import { logger } from './logger'

const FootageUnderstandingFileSchema = z
  .object({
    schemaVersion: z.literal(FOOTAGE_UNDERSTANDING_SCHEMA_VERSION),
    projects: z.record(z.string().min(1).max(128), ProjectFootageUnderstandingSchema),
    assets: z.record(z.string().min(1).max(260), AssetFootageUnderstandingSchema)
  })
  .strict()

type StoreData = z.infer<typeof FootageUnderstandingFileSchema>

function emptyData(): StoreData {
  return {
    schemaVersion: FOOTAGE_UNDERSTANDING_SCHEMA_VERSION,
    projects: {},
    assets: {}
  }
}

/**
 * Atomic versioned sidecar store (`userData/footage-understanding.json`) supporting
 * per-asset cached partial re-analysis without modifying `.reelx.json` (`schemaVersion: 1`).
 */
export class FootageUnderstandingStore {
  private readonly storePath: string
  private initPromise: Promise<void> | null = null
  private opChain: Promise<void> = Promise.resolve()
  private data: StoreData = emptyData()

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  private assetKey(projectId: string, assetId: string): string {
    return `${projectId}::${assetId}`
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(task, task)
    this.opChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private ensureLoaded(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        try {
          const text = await fs.readFile(this.storePath, 'utf8')
          const raw: unknown = JSON.parse(text)
          const parsed = FootageUnderstandingFileSchema.safeParse(raw)
          if (!parsed.success) {
            logger.warn('footage-understanding', 'Invalid sidecar schema; recovering empty')
            this.data = emptyData()
            return
          }
          this.data = parsed.data
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn('footage-understanding', 'Failed reading sidecar; recovering empty')
          }
          this.data = emptyData()
        }
      })()
    }
    return this.initPromise
  }

  private async persistSnapshot(snapshot: StoreData): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, snapshot)
  }

  async getAsset(projectId: string, assetId: string): Promise<AssetFootageUnderstanding | null> {
    await this.ensureLoaded()
    const entry = this.data.assets[this.assetKey(projectId, assetId)]
    return entry ? (structuredClone(entry) as AssetFootageUnderstanding) : null
  }

  async saveProjectAndAssets(
    project: ProjectFootageUnderstanding,
    assets: readonly AssetFootageUnderstanding[]
  ): Promise<void> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const validatedProj = ProjectFootageUnderstandingSchema.parse(project)
      const nextData = structuredClone(this.data) as StoreData
      nextData.projects[validatedProj.projectId] = validatedProj
      for (const a of assets) {
        const validated = AssetFootageUnderstandingSchema.parse(a)
        nextData.assets[this.assetKey(validated.projectId, validated.assetId)] = {
          ...validated,
          fromCache: false
        }
      }
      await this.persistSnapshot(nextData)
      this.data = nextData
    })
  }

  async getProject(projectId: string): Promise<ProjectFootageUnderstanding | null> {
    await this.ensureLoaded()
    const entry = this.data.projects[projectId]
    return entry ? (structuredClone(entry) as ProjectFootageUnderstanding) : null
  }
}
