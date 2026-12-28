import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  AI_SETTINGS_SCHEMA_VERSION,
  AiSettingsFileSchema,
  AiSettingsSchema,
  DEFAULT_AI_SETTINGS,
  type AiSettings
} from '@shared/ai'
import { atomicWriteJson, normalizeAbsolutePath } from '../fileUtils'
import { logger } from '../logger'

/**
 * Atomic persistence for non-secret AI provider preferences (`userData/ai-settings.json`).
 * API keys are strictly forbidden here — they live in `AiCredentialStore` encrypted via `safeStorage`.
 */
export class AiSettingsStore {
  private readonly storePath: string

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  async get(): Promise<AiSettings> {
    try {
      const content = await fs.readFile(this.storePath, 'utf8')
      const raw: unknown = JSON.parse(content)
      const parsed = AiSettingsFileSchema.safeParse(raw)
      if (!parsed.success) {
        logger.warn('ai-settings', 'Persisted AI settings failed validation; using defaults')
        return { ...DEFAULT_AI_SETTINGS }
      }
      return parsed.data.settings
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.warn('ai-settings', 'Unable to read AI settings; using defaults')
      }
      return { ...DEFAULT_AI_SETTINGS }
    }
  }

  async save(next: AiSettings): Promise<AiSettings> {
    const validated = AiSettingsSchema.parse(next)
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: AI_SETTINGS_SCHEMA_VERSION,
      settings: validated
    })
    return validated
  }
}
