import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { ClipEffectsMapSchema, type ClipEffectsMap } from '@shared/editingTools'
import { ProjectSchema, type Project } from '@shared/project'
import { TextOverlaySchema, type TextOverlay } from '@shared/textOverlays'
import { atomicWriteJson, fileExists } from './fileUtils'
import { logger } from './logger'

/**
 * Non-destructive crash-recovery autosave store (`userData/recovery/`).
 *
 * Design guarantees:
 * - NEVER overwrites the user's saved `.reelx.json` file.
 * - Writes atomically via `atomicWriteJson` (with Windows retry + per-file lock).
 * - Cleared cleanly on explicit Save or Discard; offered for Restore on next launch.
 */

export const RecoverySnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    projectName: z.string().min(1).max(200),
    originalFilePath: z.string().nullable(),
    savedAt: z.string().datetime(),
    project: ProjectSchema,
    clipEffects: ClipEffectsMapSchema,
    textOverlays: z.array(TextOverlaySchema).max(200)
  })
  .strict()

export type RecoverySnapshot = z.infer<typeof RecoverySnapshotSchema>

export interface RecoverySummary {
  projectId: string
  projectName: string
  originalFilePath: string | null
  savedAt: string
  clipCount: number
  overlayCount: number
}

export class AutosaveService {
  private readonly recoveryDir: string

  constructor(recoveryDir: string) {
    this.recoveryDir = recoveryDir
  }

  private getSnapshotPath(projectId: string): string {
    const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '')
    if (!safeId) throw new Error('Invalid projectId for recovery snapshot.')
    return path.join(this.recoveryDir, `${safeId}.recovery.json`)
  }

  async saveSnapshot(params: {
    project: Project
    originalFilePath: string | null
    clipEffects: ClipEffectsMap
    textOverlays: TextOverlay[]
  }): Promise<RecoverySummary> {
    await fs.mkdir(this.recoveryDir, { recursive: true })
    const snapshot = RecoverySnapshotSchema.parse({
      schemaVersion: 1,
      projectId: params.project.id,
      projectName: params.project.name,
      originalFilePath: params.originalFilePath,
      savedAt: new Date().toISOString(),
      project: params.project,
      clipEffects: params.clipEffects,
      textOverlays: params.textOverlays
    })
    const targetPath = this.getSnapshotPath(snapshot.projectId)
    await atomicWriteJson(targetPath, snapshot)
    return {
      projectId: snapshot.projectId,
      projectName: snapshot.projectName,
      originalFilePath: snapshot.originalFilePath,
      savedAt: snapshot.savedAt,
      clipCount: snapshot.project.tracks.reduce((sum, t) => sum + t.clips.length, 0),
      overlayCount: snapshot.textOverlays.length
    }
  }

  async listSnapshots(): Promise<RecoverySummary[]> {
    if (!(await fileExists(this.recoveryDir))) return []
    const entries = await fs.readdir(this.recoveryDir).catch(() => [])
    const summaries: RecoverySummary[] = []
    for (const fileName of entries) {
      if (!fileName.endsWith('.recovery.json')) continue
      try {
        const raw = JSON.parse(
          await fs.readFile(path.join(this.recoveryDir, fileName), 'utf8')
        ) as unknown
        const parsed = RecoverySnapshotSchema.safeParse(raw)
        if (!parsed.success) continue
        summaries.push({
          projectId: parsed.data.projectId,
          projectName: parsed.data.projectName,
          originalFilePath: parsed.data.originalFilePath,
          savedAt: parsed.data.savedAt,
          clipCount: parsed.data.project.tracks.reduce((sum, t) => sum + t.clips.length, 0),
          overlayCount: parsed.data.textOverlays.length
        })
      } catch (error) {
        logger.warn('autosave', 'Skipping unreadable recovery snapshot', {
          fileName,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return summaries.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  }

  async loadSnapshot(projectId: string): Promise<RecoverySnapshot | null> {
    const filePath = this.getSnapshotPath(projectId)
    if (!(await fileExists(filePath))) return null
    try {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown
      const parsed = RecoverySnapshotSchema.safeParse(raw)
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  async discardSnapshot(projectId: string): Promise<boolean> {
    const filePath = this.getSnapshotPath(projectId)
    try {
      await fs.unlink(filePath)
      return true
    } catch {
      return false
    }
  }
}
