import { createHash } from 'node:crypto'
import type {
  AssetIntelligenceOverview,
  AudioAnalysisResult,
  SceneDetectionResult,
  TranscriptionResult
} from '@shared/analysis'
import type { EditPlanAnalysisReadiness } from '@shared/editPlan'
import type { MediaAsset } from '@shared/project'
import { formatTimelineTimecode } from '@shared/timeline'
import type { AnalysisJobQueue } from '../analysisJobQueue'

export interface BuiltEditPlanContext {
  readiness: EditPlanAnalysisReadiness
  sourceDurationUs: number
  knownSceneIds: Set<string>
  promptText: string
  analysisUsed: {
    visual: 'used' | 'missing' | 'stale' | 'truncated'
    speech: 'used' | 'missing' | 'stale' | 'truncated'
    audio: 'used' | 'missing' | 'stale' | 'truncated'
  }
}

const DEFAULT_MAX_CONTEXT_CHARS = 5_500

/**
 * Samples an ordered array deterministically while ALWAYS preserving the first `head`
 * and last `tail` items so the opening and ending of long videos are never silently dropped.
 */
export function samplePreservingEnds<T>(
  items: readonly T[],
  maxItems: number,
  headKeep = 6,
  tailKeep = 6
): { sampled: T[]; truncated: boolean } {
  if (items.length <= maxItems) {
    return { sampled: [...items], truncated: false }
  }
  const safeMax = Math.max(4, maxItems)
  const head = Math.min(headKeep, Math.floor(safeMax / 3))
  const tail = Math.min(tailKeep, Math.floor(safeMax / 3))
  const midBudget = safeMax - head - tail
  const middlePool = items.slice(head, items.length - tail)

  const midPicked: T[] = []
  if (midBudget > 0 && middlePool.length > 0) {
    const step = middlePool.length / midBudget
    for (let i = 0; i < midBudget; i += 1) {
      const idx = Math.min(middlePool.length - 1, Math.floor(i * step))
      midPicked.push(middlePool[idx]!)
    }
  }

  return {
    sampled: [...items.slice(0, head), ...midPicked, ...items.slice(items.length - tail)],
    truncated: true
  }
}

/**
 * Computes a deterministic SHA-256 fingerprint tying a generated Edit Plan to the exact
 * source media & Media Intelligence analysis cache keys/versions it was derived from.
 */
export function computeAnalysisContextFingerprint(overview: AssetIntelligenceOverview): string {
  const parts = [
    'edit-plan-ctx-v1',
    overview.projectId,
    overview.assetId,
    String(overview.sourceAvailable),
    `v:${overview.visual.status}:${overview.visual.analyzerVersion ?? ''}:${overview.visual.job?.cacheKey ?? ''}`,
    `s:${overview.speech.status}:${overview.speech.analyzerVersion ?? ''}:${overview.speech.job?.cacheKey ?? ''}`,
    `a:${overview.audio.status}:${overview.audio.analyzerVersion ?? ''}:${overview.audio.job?.cacheKey ?? ''}`
  ]
  return createHash('sha256').update(parts.join('|')).digest('hex')
}

export async function buildEditPlanContext(params: {
  analysisJobQueue: AnalysisJobQueue
  projectId: string
  assetId: string
  filePath: string
  assetMeta?: Partial<Pick<MediaAsset, 'durationUs' | 'width' | 'height' | 'fpsNumerator' | 'fpsDenominator' | 'videoCodec' | 'audioCodec' | 'audioChannels' | 'audioSampleRate'>>
  maxChars?: number
}): Promise<BuiltEditPlanContext> {
  const overview = await params.analysisJobQueue.getAssetIntelligenceOverview(
    params.projectId,
    params.assetId,
    params.filePath
  )

  const analysisFingerprint = computeAnalysisContextFingerprint(overview)
  const maxChars = Math.max(4_000, params.maxChars ?? DEFAULT_MAX_CONTEXT_CHARS)

  const visualStatus =
    overview.visual.status === 'completed'
      ? 'ready'
      : overview.visual.status === 'stale'
        ? 'stale'
        : 'missing'
  const speechStatus =
    overview.speech.status === 'completed'
      ? 'ready'
      : overview.speech.status === 'stale'
        ? 'stale'
        : 'missing'
  const audioStatus =
    overview.audio.status === 'completed'
      ? 'ready'
      : overview.audio.status === 'stale'
        ? 'stale'
        : 'missing'

  const sceneRes =
    visualStatus === 'ready'
      ? ((overview.visual.job?.result as SceneDetectionResult | null) ?? null)
      : null
  const txRes =
    speechStatus === 'ready'
      ? ((overview.speech.job?.result as TranscriptionResult | null) ?? null)
      : null
  const audioRes =
    audioStatus === 'ready'
      ? ((overview.audio.job?.result as AudioAnalysisResult | null) ?? null)
      : null

  const sourceDurationUs = Math.max(
    params.assetMeta?.durationUs ?? 0,
    sceneRes?.sourceDurationUs ?? 0,
    txRes?.sourceDurationUs ?? 0,
    audioRes?.durationUs ?? 0
  )

  const knownSceneIds = new Set<string>(sceneRes ? sceneRes.scenes.map((s) => s.sceneId) : [])
  const notes: string[] = []
  if (visualStatus === 'missing') notes.push('Scene detection has not been completed; sceneIds must remain [].')
  if (visualStatus === 'stale') notes.push('Scene detection is stale and excluded from planning context.')
  if (speechStatus === 'missing') notes.push('Speech transcription has not been completed; do not invent dialogue.')
  if (speechStatus === 'stale') notes.push('Speech transcription is stale and excluded from planning context.')
  if (audioStatus === 'missing') notes.push('Audio intelligence has not been completed; no loudness/silence data available.')
  if (audioStatus === 'stale') notes.push('Audio intelligence is stale and excluded from planning context.')

  const analysisUsed: BuiltEditPlanContext['analysisUsed'] = {
    visual: visualStatus === 'ready' ? 'used' : visualStatus,
    speech: speechStatus === 'ready' ? 'used' : speechStatus,
    audio: audioStatus === 'ready' ? 'used' : audioStatus
  }

  const lines: string[] = []
  lines.push('=== SOURCE MEDIA ===')
  lines.push(`assetId: ${params.assetId}`)
  lines.push(`sourceDurationUs: ${sourceDurationUs} (${formatTimelineTimecode(sourceDurationUs)})`)
  if (params.assetMeta?.width && params.assetMeta?.height) {
    lines.push(`resolution: ${params.assetMeta.width}x${params.assetMeta.height}`)
  }
  const fpsNum = sceneRes?.fpsNumerator ?? params.assetMeta?.fpsNumerator
  const fpsDen = sceneRes?.fpsDenominator ?? params.assetMeta?.fpsDenominator
  if (fpsNum && fpsDen) {
    lines.push(`frameRate: ${fpsNum}/${fpsDen} (${(fpsNum / fpsDen).toFixed(3)} fps)`)
  }
  if (params.assetMeta?.videoCodec) lines.push(`videoCodec: ${params.assetMeta.videoCodec}`)
  if (params.assetMeta?.audioCodec) lines.push(`audioCodec: ${params.assetMeta.audioCodec}`)
  if (params.assetMeta?.audioChannels) lines.push(`audioChannels: ${params.assetMeta.audioChannels}`)
  if (params.assetMeta?.audioSampleRate) lines.push(`audioSampleRate: ${params.assetMeta.audioSampleRate}`)
  lines.push('')

  // Budget allocations keeping total prompt safely bounded while preserving head + tail ends.
  const sceneBudget = Math.floor(maxChars * 0.35)
  const speechBudget = Math.floor(maxChars * 0.42)
  const audioBudget = Math.floor(maxChars * 0.18)

  // --- Visual Intelligence ---
  lines.push('=== SCENES (integer us) ===')
  if (!sceneRes) {
    lines.push(`status: ${visualStatus.toUpperCase()} — No scene data available. You MUST set sceneIds: [] on every decision.`)
  } else {
    lines.push(`algorithm:${sceneRes.algorithm} totalScenes:${sceneRes.scenes.length}`)
    const maxSceneItems = Math.max(6, Math.floor(sceneBudget / 55))
    const { sampled, truncated } = samplePreservingEnds(sceneRes.scenes, maxSceneItems, 5, 5)
    if (truncated) {
      analysisUsed.visual = 'truncated'
      lines.push(
        `Sampled ${sampled.length}/${sceneRes.scenes.length} scenes (opening, middle, ending preserved).`
      )
      notes.push(`Visual context sampled ${sampled.length}/${sceneRes.scenes.length} scenes (ends preserved).`)
    }
    for (const s of sampled) {
      lines.push(`${s.sceneId}:${s.startUs}-${s.endUs}${s.isBlackFallback ? ' (dark)' : ''}`)
    }
  }
  lines.push('')

  // --- Speech Intelligence ---
  lines.push('=== TRANSCRIPT (integer us) ===')
  if (!txRes) {
    lines.push(`status: ${speechStatus.toUpperCase()} — No transcript available. Do NOT fabricate spoken dialogue.`)
  } else {
    lines.push(`lang:${txRes.detectedLanguage ?? 'unknown'} totalSegs:${txRes.segments.length}`)
    if (txRes.segments.length === 0) {
      lines.push('(No intelligible speech detected.)')
    } else {
      const avgChars = Math.max(
        48,
        txRes.segments.reduce((acc, s) => acc + Math.min(s.text.length, 140) + 28, 0) /
          txRes.segments.length
      )
      const maxSegItems = Math.max(6, Math.floor(speechBudget / avgChars))
      const { sampled, truncated } = samplePreservingEnds(txRes.segments, maxSegItems, 5, 5)
      if (truncated) {
        analysisUsed.speech = 'truncated'
        lines.push(
          `Sampled ${sampled.length}/${txRes.segments.length} segments (opening, middle, ending preserved).`
        )
        notes.push(`Transcript context sampled ${sampled.length}/${txRes.segments.length} segments (ends preserved).`)
      }
      for (const seg of sampled) {
        const cleanText = seg.text.replace(/\s+/g, ' ').trim().slice(0, 140)
        lines.push(`[${seg.startUs}-${seg.endUs}] "${cleanText}"`)
      }
    }
  }
  lines.push('')

  // --- Audio Intelligence ---
  lines.push('=== AUDIO (integer us) ===')
  if (!audioRes) {
    lines.push(`status: ${audioStatus.toUpperCase()} — No audio analysis available.`)
  } else {
    lines.push(
      `stream:#${audioRes.audioStreamIndex} LUFS:${audioRes.metrics.integratedLufs ?? 'n/a'} peak:${audioRes.metrics.truePeakDb ?? 'n/a'} clip:${audioRes.metrics.clippingDetected} silences:${audioRes.silenceIntervals.length}`
    )
    const maxSilItems = Math.max(4, Math.floor(audioBudget / 45))
    const { sampled: silSample, truncated: silTrunc } = samplePreservingEnds(
      audioRes.silenceIntervals,
      maxSilItems,
      3,
      3
    )
    if (silTrunc) {
      analysisUsed.audio = 'truncated'
      lines.push(`Sampled ${silSample.length}/${audioRes.silenceIntervals.length} silences.`)
    }
    for (const iv of silSample) {
      lines.push(`${iv.intervalId}:${iv.startUs}-${iv.endUs}`)
    }
  }

  let promptText = lines.join('\n')
  if (promptText.length > maxChars) {
    const half = Math.floor((maxChars - 80) / 2)
    promptText =
      promptText.slice(0, half) +
      '\n...[middle condensed to stay within model context budget]...\n' +
      promptText.slice(promptText.length - half)
  }

  return {
    readiness: {
      assetId: params.assetId,
      sourceAvailable: overview.sourceAvailable,
      analysisFingerprint,
      visual: visualStatus,
      speech: speechStatus,
      audio: audioStatus,
      sceneCount: sceneRes?.scenes.length ?? 0,
      transcriptSegmentCount: txRes?.segments.length ?? 0,
      silenceIntervalCount: audioRes?.silenceIntervals.length ?? 0,
      notes
    },
    sourceDurationUs,
    knownSceneIds,
    promptText,
    analysisUsed
  }
}
