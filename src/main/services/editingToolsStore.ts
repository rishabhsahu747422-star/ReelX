import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  ClipEffectsMapSchema,
  EDITING_TOOLS_SCHEMA_VERSION,
  MAX_TOOL_PRESETS,
  ToolPresetSchema,
  type ClipEffectsMap,
  type ToolPreset
} from '@shared/editingTools'
import { pruneClipEffectsMap } from '@shared/effectStack'
import { TextOverlaySchema, type TextOverlay } from '@shared/textOverlays'
import { atomicWriteJson, normalizeAbsolutePath } from './fileUtils'
import { logger } from './logger'

export const MAX_TEXT_OVERLAYS_PER_PROJECT = 200

const ProjectEditingToolsEntrySchema = z
  .object({
    clipEffects: ClipEffectsMapSchema,
    textOverlays: z.array(TextOverlaySchema).max(MAX_TEXT_OVERLAYS_PER_PROJECT).optional()
  })
  .strict()

const EditingToolsFileSchema = z
  .object({
    schemaVersion: z.literal(EDITING_TOOLS_SCHEMA_VERSION),
    projects: z.record(z.string().min(1).max(128), ProjectEditingToolsEntrySchema),
    presets: z.array(ToolPresetSchema).max(MAX_TOOL_PRESETS)
  })
  .strict()

type EditingToolsFile = z.infer<typeof EditingToolsFileSchema>

function createEmptyStoreData(): EditingToolsFile {
  return {
    schemaVersion: EDITING_TOOLS_SCHEMA_VERSION,
    projects: {},
    presets: []
  }
}

/**
 * Atomic versioned sidecar persistence store (`userData/editing-tools.json`).
 *
 * Keeps `.reelx.json` strictly at `schemaVersion: 1` while providing:
 * - Strict Zod validation of all effect instances, keyframes, and presets.
 * - Per-project isolation and orphaned clip-reference pruning on save.
 * - Safe recovery when the sidecar file is missing or corrupt.
 */
export class EditingToolsStore {
  private readonly storePath: string
  private loaded = false
  private data: EditingToolsFile = createEmptyStoreData()

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const content = await fs.readFile(this.storePath, 'utf8')
      const raw: unknown = JSON.parse(content)
      const parsed = EditingToolsFileSchema.safeParse(raw)
      if (!parsed.success) {
        logger.warn(
          'editing-tools',
          'Persisted editing-tools sidecar failed schema validation; recovering with empty store',
          {
            issues: parsed.error.issues.slice(0, 5).map((i) => ({
              path: i.path.join('.'),
              message: i.message
            }))
          }
        )
        this.data = createEmptyStoreData()
        return
      }
      this.data = parsed.data
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.warn(
          'editing-tools',
          'Unable to read persisted editing-tools sidecar; recovering with empty store'
        )
      }
      this.data = createEmptyStoreData()
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, this.data)
  }

  async getProjectEffects(projectId: string): Promise<ClipEffectsMap> {
    await this.ensureLoaded()
    const entry = this.data.projects[projectId]
    if (!entry) return {}
    return structuredClone(entry.clipEffects) as ClipEffectsMap
  }

  async saveProjectEffects(params: {
    projectId: string
    clipEffects: ClipEffectsMap
    validClipIds?: readonly string[]
  }): Promise<ClipEffectsMap> {
    await this.ensureLoaded()
    const validated = ClipEffectsMapSchema.parse(params.clipEffects)
    const normalized = params.validClipIds
      ? pruneClipEffectsMap(validated, new Set(params.validClipIds))
      : pruneClipEffectsMap(validated, new Set(Object.keys(validated)))

    const existingOverlays = this.data.projects[params.projectId]?.textOverlays
    if (Object.keys(normalized).length === 0 && (!existingOverlays || existingOverlays.length === 0)) {
      delete this.data.projects[params.projectId]
    } else {
      this.data.projects[params.projectId] = {
        clipEffects: normalized,
        ...(existingOverlays && existingOverlays.length > 0 ? { textOverlays: existingOverlays } : {})
      }
    }

    await this.persist()
    return structuredClone(normalized) as ClipEffectsMap
  }

  async getProjectTextOverlays(projectId: string): Promise<TextOverlay[]> {
    await this.ensureLoaded()
    const overlays = this.data.projects[projectId]?.textOverlays
    if (!overlays) return []
    return structuredClone(overlays) as TextOverlay[]
  }

  async saveProjectTextOverlays(params: {
    projectId: string
    textOverlays: TextOverlay[]
  }): Promise<TextOverlay[]> {
    await this.ensureLoaded()
    const validated = z
      .array(TextOverlaySchema)
      .max(MAX_TEXT_OVERLAYS_PER_PROJECT)
      .parse(params.textOverlays)
    const existingEffects = this.data.projects[params.projectId]?.clipEffects ?? {}
    if (validated.length === 0 && Object.keys(existingEffects).length === 0) {
      delete this.data.projects[params.projectId]
    } else {
      this.data.projects[params.projectId] = {
        clipEffects: existingEffects,
        ...(validated.length > 0 ? { textOverlays: validated } : {})
      }
    }
    await this.persist()
    return structuredClone(validated) as TextOverlay[]
  }

  async deleteProjectEffects(projectId: string): Promise<boolean> {
    await this.ensureLoaded()
    if (!(projectId in this.data.projects)) return false
    delete this.data.projects[projectId]
    await this.persist()
    return true
  }

  async listPresets(): Promise<ToolPreset[]> {
    await this.ensureLoaded()
    return structuredClone(this.data.presets) as ToolPreset[]
  }

  async savePreset(preset: ToolPreset): Promise<ToolPreset> {
    await this.ensureLoaded()
    const validated = ToolPresetSchema.parse(preset)
    const filtered = this.data.presets.filter((p) => p.id !== validated.id)
    this.data.presets = [validated, ...filtered].slice(0, MAX_TOOL_PRESETS)
    await this.persist()
    return structuredClone(validated) as ToolPreset
  }

  async deletePreset(presetId: string): Promise<boolean> {
    await this.ensureLoaded()
    const before = this.data.presets.length
    this.data.presets = this.data.presets.filter((p) => p.id !== presetId)
    if (this.data.presets.length === before) return false
    await this.persist()
    return true
  }
}
