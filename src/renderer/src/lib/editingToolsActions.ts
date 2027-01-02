import type {
  ClipEffectInstance,
  ClipEffectsMap,
  Keyframe,
  RegisteredToolId,
  ToolPreset
} from '@shared/editingTools'
import {
  addEffect,
  addOrUpdateKeyframe,
  applyPreset,
  removeEffect,
  removeKeyframe,
  reorderEffects,
  resetEffectParams,
  toggleEffectEnabled,
  updateEffectParams,
  type EffectStackOpResult
} from '@shared/effectStack'
import { useProjectStore } from '../store/projectStore'
import { bridge } from './bridge'

function generateEffectId(): string {
  return `fx_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

function commitStackResult(clipId: string, res: EffectStackOpResult): boolean {
  if (!res.ok) {
    useProjectStore.getState().setError(res.message)
    return false
  }
  const currentEffects = useProjectStore.getState().clipEffects
  const nextEffects: ClipEffectsMap = { ...currentEffects }
  if (res.stack.length === 0) {
    delete nextEffects[clipId]
  } else {
    nextEffects[clipId] = res.stack
  }
  const commit = useProjectStore.getState().commitClipEffects(nextEffects)
  if (!commit.ok) {
    useProjectStore.getState().setError(commit.reason)
    return false
  }
  useProjectStore.getState().setError(null)
  return true
}

function getClipStack(clipId: string): readonly ClipEffectInstance[] {
  return useProjectStore.getState().clipEffects[clipId] ?? []
}

/**
 * Orchestrates Editing Tool & Effect Stack mutations through the unified `useProjectStore`
 * undo/redo history and handles sidecar persistence (`userData/editing-tools.json`).
 */
export const editingToolsActions = {
  addEffectToClip(
    clipId: string,
    toolId: RegisteredToolId,
    params?: Record<string, number>
  ): boolean {
    const res = addEffect(getClipStack(clipId), {
      id: generateEffectId(),
      toolId,
      params
    })
    return commitStackResult(clipId, res)
  },

  removeEffectFromClip(clipId: string, instanceId: string): boolean {
    return commitStackResult(clipId, removeEffect(getClipStack(clipId), instanceId))
  },

  reorderClipEffects(clipId: string, fromIndex: number, toIndex: number): boolean {
    return commitStackResult(clipId, reorderEffects(getClipStack(clipId), fromIndex, toIndex))
  },

  updateClipEffectParams(
    clipId: string,
    instanceId: string,
    patch: Record<string, number>
  ): boolean {
    return commitStackResult(clipId, updateEffectParams(getClipStack(clipId), instanceId, patch))
  },

  beginEffectSliderGesture(): void {
    useProjectStore.getState().beginEffectsGesture()
  },

  previewClipEffectParams(
    clipId: string,
    instanceId: string,
    patch: Record<string, number>
  ): boolean {
    const res = updateEffectParams(getClipStack(clipId), instanceId, patch)
    if (!res.ok) {
      useProjectStore.getState().setError(res.message)
      return false
    }
    const currentEffects = useProjectStore.getState().clipEffects
    const nextEffects: ClipEffectsMap = { ...currentEffects }
    if (res.stack.length === 0) {
      delete nextEffects[clipId]
    } else {
      nextEffects[clipId] = res.stack
    }
    const commit = useProjectStore.getState().previewClipEffects(nextEffects)
    if (!commit.ok) {
      useProjectStore.getState().setError(commit.reason)
      return false
    }
    useProjectStore.getState().setError(null)
    return true
  },

  commitEffectSliderGesture(): boolean {
    return useProjectStore.getState().commitEffectsGesture()
  },

  cancelEffectSliderGesture(): void {
    useProjectStore.getState().cancelEffectsGesture()
  },

  toggleClipEffectEnabled(clipId: string, instanceId: string, enabled?: boolean): boolean {
    return commitStackResult(clipId, toggleEffectEnabled(getClipStack(clipId), instanceId, enabled))
  },

  resetClipEffect(clipId: string, instanceId: string): boolean {
    return commitStackResult(clipId, resetEffectParams(getClipStack(clipId), instanceId))
  },

  addOrUpdateClipKeyframe(
    clipId: string,
    instanceId: string,
    paramKey: string,
    keyframe: Keyframe
  ): boolean {
    return commitStackResult(
      clipId,
      addOrUpdateKeyframe(getClipStack(clipId), instanceId, paramKey, keyframe)
    )
  },

  removeClipKeyframe(
    clipId: string,
    instanceId: string,
    paramKey: string,
    timeUs: number
  ): boolean {
    return commitStackResult(
      clipId,
      removeKeyframe(getClipStack(clipId), instanceId, paramKey, timeUs)
    )
  },

  applyPresetToClipEffect(clipId: string, instanceId: string, preset: ToolPreset): boolean {
    return commitStackResult(clipId, applyPreset(getClipStack(clipId), instanceId, preset))
  },

  async loadSidecarEffectsForProject(projectId: string): Promise<void> {
    try {
      const [fxRes, ovRes] = await Promise.all([
        bridge.editingTools.getProjectEffects({ projectId }),
        bridge.editingTools.getProjectTextOverlays({ projectId })
      ])
      if (useProjectStore.getState().activeProject?.id !== projectId) return
      if (fxRes.ok) {
        useProjectStore.getState().setLoadedEffects(fxRes.data, true)
      }
      if (ovRes.ok) {
        useProjectStore.getState().setTextOverlays(ovRes.data)
        useProjectStore.getState().markOverlaysSaved(ovRes.data)
      }
    } catch {
      // Non-fatal: missing/unavailable sidecar leaves `.reelx.json` usable with empty effects/overlays.
    }
  },

  async saveSidecarOverlaysForActiveProject(): Promise<boolean> {
    const { activeProject, textOverlays } = useProjectStore.getState()
    if (!activeProject) return false
    try {
      const res = await bridge.editingTools.saveProjectTextOverlays({
        projectId: activeProject.id,
        textOverlays
      })
      if (!res.ok) {
        useProjectStore.getState().setError(res.error.message)
        return false
      }
      useProjectStore.getState().markOverlaysSaved(res.data)
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(
          error instanceof Error ? error.message : 'Failed to save text overlays.'
        )
      return false
    }
  },

  async saveSidecarEffectsForActiveProject(): Promise<boolean> {
    const { activeProject, clipEffects } = useProjectStore.getState()
    if (!activeProject) return false
    const validClipIds = activeProject.tracks.flatMap((t) => t.clips.map((c) => c.id))
    try {
      const res = await bridge.editingTools.saveProjectEffects({
        projectId: activeProject.id,
        clipEffects,
        validClipIds
      })
      if (!res.ok) {
        useProjectStore.getState().setError(res.error.message)
        return false
      }
      useProjectStore.getState().markEffectsSaved(res.data)
      return true
    } catch (error) {
      useProjectStore
        .getState()
        .setError(
          error instanceof Error ? error.message : 'Failed to save editing tool effects.'
        )
      return false
    }
  }
}
