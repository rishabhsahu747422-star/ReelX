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
  private loaded = false
  private results: SceneUnderstandingResult[] = []

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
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
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: SCENE_UNDERSTANDING_SCHEMA_VERSION,
      results: this.results.slice(0, MAX_STORED_RESULTS)
    })
  }

  async save(result: SceneUnderstandingResult): Promise<SceneUnderstandingResult> {
    await this.ensureLoaded()
    const validated = SceneUnderstandingResultSchema.parse(result)
    // Keep latest per (projectId, assetId) while preserving history for other assets.
    this.results = [
      validated,
      ...this.results.filter(
        (r) => !(r.projectId === validated.projectId && r.assetId === validated.assetId)
      )
    ].slice(0, MAX_STORED_RESULTS)
    await this.persist()
    return validated
  }

  async getLatest(projectId: string, assetId: string): Promise<SceneUnderstandingResult | null> {
    await this.ensureLoaded()
    return this.results.find((r) => r.projectId === projectId && r.assetId === assetId) ?? null
  }

  async deleteForAsset(projectId: string, assetId: string): Promise<boolean> {
    await this.ensureLoaded()
    const before = this.results.length
    this.results = this.results.filter((r) => !(r.projectId === projectId && r.assetId === assetId))
    if (this.results.length === before) return false
    await this.persist()
    return true
  }
}
