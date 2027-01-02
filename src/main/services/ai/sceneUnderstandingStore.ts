import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  SCENE_UNDERSTANDING_SCHEMA_VERSION,
  SceneUnderstandingResultSchema,
  type SceneUnderstandingResult
} from '@shared/sceneUnderstanding'
import { atomicWriteJson, normalizeAbsolutePath } from '../fileUtils'
import { logger } from '../logger'

const MAX_STORED_RESULTS = 100

const SceneUnderstandingFileSchema = z
  .object({
    schemaVersion: z.literal(SCENE_UNDERSTANDING_SCHEMA_VERSION),
    results: z.array(SceneUnderstandingResultSchema)
  })
  .strict()

/**
 * Atomic versioned sidecar store (`userData/scene-understanding.json`).
 * Keeps canonical `.reelx.json` strictly at `schemaVersion: 1`.
 */
export class SceneUnderstandingStore {
  private readonly storePath: string
  private initPromise: Promise<void> | null = null
  private opChain: Promise<void> = Promise.resolve()
  private results: SceneUnderstandingResult[] = []

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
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
          const parsed = SceneUnderstandingFileSchema.safeParse(raw)
          if (!parsed.success) {
            logger.warn(
              'scene-understanding',
              'Persisted scene-understanding store failed schema validation; recovering empty'
            )
            this.results = []
            return
          }
          this.results = parsed.data.results.slice(0, MAX_STORED_RESULTS)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn('scene-understanding', 'Unable to read persisted scene-understanding store')
          }
          this.results = []
        }
      })()
    }
    return this.initPromise
  }

  private async persistSnapshot(results: SceneUnderstandingResult[]): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: SCENE_UNDERSTANDING_SCHEMA_VERSION,
      results: results.slice(0, MAX_STORED_RESULTS)
    })
  }

  async save(result: SceneUnderstandingResult): Promise<SceneUnderstandingResult> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const validated = SceneUnderstandingResultSchema.parse(result)
      const nextResults = [
        validated,
        ...this.results.filter(
          (r) => !(r.projectId === validated.projectId && r.assetId === validated.assetId)
        )
      ].slice(0, MAX_STORED_RESULTS)
      await this.persistSnapshot(nextResults)
      this.results = nextResults
      return validated
    })
  }

  async getLatest(projectId: string, assetId: string): Promise<SceneUnderstandingResult | null> {
    await this.ensureLoaded()
    return this.results.find((r) => r.projectId === projectId && r.assetId === assetId) ?? null
  }

  async deleteForAsset(projectId: string, assetId: string): Promise<boolean> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const before = this.results.length
      const nextResults = this.results.filter(
        (r) => !(r.projectId === projectId && r.assetId === assetId)
      )
      if (nextResults.length === before) return false
      await this.persistSnapshot(nextResults)
      this.results = nextResults
      return true
    })
  }
}
