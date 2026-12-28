import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { AiCredentialStatus } from '@shared/ai'
import { atomicWriteJson, IpcAppError, normalizeAbsolutePath } from '../fileUtils'
import { logger } from '../logger'

const CREDENTIAL_FILE_SCHEMA_VERSION = 1 as const

const EncryptedCredentialFileSchema = z
  .object({
    schemaVersion: z.literal(CREDENTIAL_FILE_SCHEMA_VERSION),
    provider: z.literal('groq'),
    encryptedBase64: z.string().min(1),
    updatedAt: z.string().datetime()
  })
  .strict()

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

/**
 * Encrypted credential storage backed by OS-level Electron `safeStorage` (DPAPI on Windows).
 *
 * Security guarantees:
 * - Strictly refuses to save credentials if OS secure storage is unavailable (NO plaintext fallback).
 * - Never logs, returns over IPC, or writes unencrypted API keys to disk.
 * - Uses atomic write to prevent corrupting stored credentials.
 */
export class AiCredentialStore {
  private readonly storePath: string
  private readonly safeStorage: SafeStorageAdapter

  constructor(storeFilePath: string, safeStorageAdapter: SafeStorageAdapter) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
    this.safeStorage = safeStorageAdapter
  }

  private async readRecord(): Promise<z.infer<typeof EncryptedCredentialFileSchema> | null> {
    try {
      const rawText = await fs.readFile(this.storePath, 'utf8')
      const rawJson: unknown = JSON.parse(rawText)
      const parsed = EncryptedCredentialFileSchema.safeParse(rawJson)
      if (!parsed.success) {
        logger.warn('ai-credentials', 'Stored encrypted credential file failed validation')
        return null
      }
      return parsed.data
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.warn('ai-credentials', 'Unable to read credential store file')
      }
      return null
    }
  }

  async getGroqStatus(): Promise<AiCredentialStatus> {
    const secureStorageAvailable = this.safeStorage.isEncryptionAvailable()
    const record = await this.readRecord()
    return {
      provider: 'groq',
      configured: Boolean(record),
      secureStorageAvailable,
      updatedAt: record?.updatedAt ?? null
    }
  }

  async setGroqApiKey(rawKey: string): Promise<AiCredentialStatus> {
    const key = rawKey.trim()
    if (key.length < 8 || /[\r\n\0]/.test(key)) {
      throw new IpcAppError('INVALID_PAYLOAD', 'The provided Groq API key format is invalid.')
    }

    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        'OS secure credential storage is unavailable. ReelX refuses to store API keys in plaintext.'
      )
    }

    const encrypted = this.safeStorage.encryptString(key)
    const updatedAt = new Date().toISOString()
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: CREDENTIAL_FILE_SCHEMA_VERSION,
      provider: 'groq',
      encryptedBase64: encrypted.toString('base64'),
      updatedAt
    })

    logger.info('ai-credentials', 'Saved encrypted Groq API key')
    return {
      provider: 'groq',
      configured: true,
      secureStorageAvailable: true,
      updatedAt
    }
  }

  async removeGroqApiKey(): Promise<AiCredentialStatus> {
    try {
      await fs.unlink(this.storePath)
      logger.info('ai-credentials', 'Removed saved Groq API key')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.warn('ai-credentials', 'Failed to remove credential store file')
      }
    }
    return {
      provider: 'groq',
      configured: false,
      secureStorageAvailable: this.safeStorage.isEncryptionAvailable(),
      updatedAt: null
    }
  }

  /**
   * Main-process-only helper returning the decrypted key for outbound provider requests.
   * NEVER expose the return value through IPC, logs, or renderer responses.
   */
  async getGroqApiKeyInternal(): Promise<string | null> {
    const record = await this.readRecord()
    if (!record) return null
    if (!this.safeStorage.isEncryptionAvailable()) {
      return null
    }
    try {
      const buffer = Buffer.from(record.encryptedBase64, 'base64')
      const decrypted = this.safeStorage.decryptString(buffer).trim()
      return decrypted.length > 0 ? decrypted : null
    } catch {
      logger.warn('ai-credentials', 'Failed to decrypt stored Groq API key')
      return null
    }
  }
}
