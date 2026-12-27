import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  WHISPER_MODEL_CATALOG,
  WHISPER_MODEL_SIZES,
  type ModelDownloadProgress,
  type ModelStatus,
  type WhisperModelSize
} from '@shared/analysis'
import { IpcAppError, normalizeAbsolutePath } from './fileUtils'
import { logger } from './logger'
import { WorkerProtocolError, type WorkerService } from './workerService'

const REQUIRED_FILES = ['config.json', 'model.bin', 'tokenizer.json'] as const
const VOCAB_FILES = ['vocabulary.txt', 'vocabulary.json'] as const

async function validateLocalModelDir(
  modelDir: string
): Promise<{ installed: boolean; valid: boolean; diskSizeBytes: number | null; error: string | null }> {
  try {
    const stat = await fs.stat(modelDir)
    if (!stat.isDirectory()) {
      return { installed: false, valid: false, diskSizeBytes: null, error: null }
    }
  } catch {
    return { installed: false, valid: false, diskSizeBytes: null, error: null }
  }

  let totalBytes = 0
  for (const name of REQUIRED_FILES) {
    try {
      const s = await fs.stat(path.join(modelDir, name))
      if (!s.isFile() || s.size === 0) {
        return {
          installed: true,
          valid: false,
          diskSizeBytes: totalBytes,
          error: `Required file "${name}" is empty or invalid.`
        }
      }
      totalBytes += s.size
    } catch {
      return {
        installed: true,
        valid: false,
        diskSizeBytes: totalBytes,
        error: `Missing required model file "${name}".`
      }
    }
  }

  let hasVocab = false
  for (const name of VOCAB_FILES) {
    try {
      const s = await fs.stat(path.join(modelDir, name))
      if (s.isFile() && s.size > 0) {
        totalBytes += s.size
        hasVocab = true
      }
    } catch {
      // Optional candidate.
    }
  }

  if (!hasVocab) {
    return {
      installed: true,
      valid: false,
      diskSizeBytes: totalBytes,
      error: 'Missing vocabulary file (vocabulary.txt or vocabulary.json).'
    }
  }

  return { installed: true, valid: true, diskSizeBytes: totalBytes, error: null }
}

/**
 * Manages user-controlled local faster-whisper model storage under `userData/models/whisper/`.
 * Zero automatic downloads on startup; delegates explicit downloads to the existing WorkerService.
 */
export class WhisperModelService {
  private readonly modelsDir: string
  private readonly workerService: WorkerService
  private activeDownloadRequestId: string | null = null
  private activeDownloadModelSize: WhisperModelSize | null = null

  constructor(modelsDir: string, workerService: WorkerService) {
    this.modelsDir = normalizeAbsolutePath(modelsDir)
    this.workerService = workerService
  }

  getModelsDir(): string {
    return this.modelsDir
  }

  getModelDir(modelSize: WhisperModelSize): string {
    return path.join(this.modelsDir, modelSize)
  }

  async getModelStatus(modelSize: WhisperModelSize): Promise<ModelStatus> {
    const spec = WHISPER_MODEL_CATALOG[modelSize]
    const dir = this.getModelDir(modelSize)
    const validation = await validateLocalModelDir(dir)

    return {
      modelSize,
      repoId: spec.repoId,
      label: spec.label,
      approxSizeMb: spec.approxSizeMb,
      approxRamGb: spec.approxRamGb,
      approxVramGb: spec.approxVramGb,
      note: spec.note,
      installed: validation.installed,
      localPath: validation.installed ? dir : null,
      diskSizeBytes: validation.diskSizeBytes,
      valid: validation.valid,
      validationError: validation.error
    }
  }

  async listModels(): Promise<{ modelsDir: string; models: ModelStatus[] }> {
    const models = await Promise.all(
      WHISPER_MODEL_SIZES.map((size) => this.getModelStatus(size))
    )
    return { modelsDir: this.modelsDir, models }
  }

  async requireValidModelPath(modelSize: WhisperModelSize): Promise<string> {
    const status = await this.getModelStatus(modelSize)
    if (!status.installed) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        `Whisper model "${modelSize}" is not installed. Download it explicitly from the Transcript tab first.`
      )
    }
    if (!status.valid || !status.localPath) {
      throw new IpcAppError(
        'TOOL_UNAVAILABLE',
        `Whisper model "${modelSize}" is incomplete or corrupt (${status.validationError ?? 'invalid'}). Re-download it from the Transcript tab.`
      )
    }
    return status.localPath
  }

  async downloadModel(
    modelSize: WhisperModelSize,
    onProgress: (event: ModelDownloadProgress) => void
  ): Promise<ModelStatus> {
    if (this.activeDownloadRequestId) {
      throw new IpcAppError(
        'EXPORT_IN_PROGRESS',
        `Model "${this.activeDownloadModelSize}" is already downloading. Wait or cancel first.`
      )
    }

    const requestId = `dl_${nanoid(12)}`
    const targetDir = this.getModelDir(modelSize)
    this.activeDownloadRequestId = requestId
    this.activeDownloadModelSize = modelSize

    onProgress({
      modelSize,
      status: 'downloading',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      message: `Preparing download for Whisper ${modelSize}…`,
      error: null
    })

    try {
      await this.workerService.sendRequest(
        'download_model',
        { modelSize, targetDir },
        {
          requestId,
          timeoutMs: 30 * 60 * 1000,
          onProgress: (evt) => {
            onProgress({
              modelSize,
              status: evt.stage === 'validating' ? 'validating' : 'downloading',
              percent: evt.percent,
              downloadedBytes: evt.processedUnits ?? 0,
              totalBytes: evt.totalUnits ?? null,
              message: evt.message ?? `Downloading ${modelSize}…`,
              error: null
            })
          }
        }
      )

      const updated = await this.getModelStatus(modelSize)
      if (!updated.valid) {
        throw new IpcAppError(
          'INTERNAL_ERROR',
          `Model validation failed after download: ${updated.validationError ?? 'unknown'}`
        )
      }

      onProgress({
        modelSize,
        status: 'completed',
        percent: 100,
        downloadedBytes: updated.diskSizeBytes ?? 0,
        totalBytes: updated.diskSizeBytes ?? null,
        message: `Whisper ${modelSize} installed and verified.`,
        error: null
      })

      logger.info('whisper-models', 'Downloaded and validated Whisper model', {
        modelSize,
        diskSizeBytes: updated.diskSizeBytes
      })
      return updated
    } catch (error) {
      const isCancelled = error instanceof WorkerProtocolError && error.code === 'CANCELLED'
      const message =
        error instanceof Error ? error.message : 'Failed to download Whisper model.'
      onProgress({
        modelSize,
        status: isCancelled ? 'cancelled' : 'failed',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: null,
        message: isCancelled ? 'Download cancelled.' : message,
        error: isCancelled ? null : message
      })
      throw new IpcAppError('INTERNAL_ERROR', message)
    } finally {
      this.activeDownloadRequestId = null
      this.activeDownloadModelSize = null
    }
  }

  cancelDownload(): boolean {
    if (!this.activeDownloadRequestId) return false
    return this.workerService.sendCancelFrame(this.activeDownloadRequestId)
  }

  async deleteModel(modelSize: WhisperModelSize): Promise<boolean> {
    if (this.activeDownloadModelSize === modelSize) {
      throw new IpcAppError('EXPORT_IN_PROGRESS', 'Cannot delete a model while it is downloading.')
    }
    const dir = this.getModelDir(modelSize)
    try {
      await fs.rm(dir, { recursive: true, force: true })
      logger.info('whisper-models', 'Deleted local Whisper model', { modelSize })
      return true
    } catch {
      return false
    }
  }
}
