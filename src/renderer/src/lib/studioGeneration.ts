import type { CreativeTimelineDraft } from '@shared/creativeTimelineDraft'
import type { StartExportRequest } from '@shared/schemas'
import type { Project } from '@shared/project'
import type { ClipEffectsMap } from '@shared/editingTools'
import type { TextOverlay } from '@shared/textOverlays'
import { applyCreativeTimelineDraft, type ApplyCreativeDraftResult, type ApplyCreativeTimelineDraftOptions } from './autoEditActions'
import { useTimelineStore } from '../store/timelineStore'

/** The same validated, undoable commit is used by both Automatic and Guided generation.
 * Export is requested only after a successful commit, never against a draft or cancelled job.
 */
export async function finalizeStudioEdit(
  draft: CreativeTimelineDraft,
  options: {
    signal?: AbortSignal
    outputPath?: string
    onRender?: (path: string) => void
    validation?: ApplyCreativeTimelineDraftOptions['validateFn']
  } = {}
): Promise<ApplyCreativeDraftResult> {
  const cancelled = { ok: false, code: 'COMMIT_FAILED', message: 'Generation cancelled before applying the timeline.', errors: ['Generation cancelled.'] } as const
  if (options.signal?.aborted) return { ...cancelled, errors: [...cancelled.errors] }
  const result = await applyCreativeTimelineDraft(draft, {
    validateFn: options.validation,
    beforeCommitHook: () => {
      if (options.signal?.aborted) throw new Error(cancelled.message)
    }
  })
  if (!result.ok) return result
  const timeline = useTimelineStore.getState()
  timeline.setPreviewMode('timeline')
  const first = draft.proposedClips[0]
  const last = draft.proposedClips.at(-1)
  if (first && last) {
    timeline.setPlayheadUs(first.timelineStartUs)
    timeline.requestFocusRange(first.timelineStartUs, last.timelineStartUs + last.durationUs)
  }
  if (!options.signal?.aborted && options.outputPath) options.onRender?.(options.outputPath)
  return result
}

/** Auto-export deliberately renders the whole canonical timeline at project
 * settings; selecting an output path is not permission to overwrite it later.
 */
export function makeStudioExportRequest(
  project: Project, outputPath: string, clipEffects: ClipEffectsMap, textOverlays: TextOverlay[],
  nvencAvailable: boolean
): StartExportRequest {
  return {
    project,
    settings: {
      outputPath,
      width: project.settings.width,
      height: project.settings.height,
      fpsNumerator: project.settings.fpsNumerator,
      fpsDenominator: project.settings.fpsDenominator,
      quality: 'balanced',
      audioSampleRate: project.settings.audioSampleRate,
      audioBitrateKbps: 192,
      normalizeLoudness: true,
      overwriteConfirmed: false
    },
    ...(Object.keys(clipEffects).length ? {clipEffectsByClipId: clipEffects} : {}),
    ...(textOverlays.length ? {textOverlays} : {}),
    preferNvenc: nvencAvailable
  }
}
