import { createHash } from 'node:crypto'
import type { AudioAnalysisResult, TranscriptionResult } from '@shared/analysis'
import {
  FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
  aggregateAssetFootageUnderstanding,
  buildProjectFootageUnderstanding,
  type AnalyzerState,
  type AssetFootageUnderstanding,
  type ProjectFootageUnderstanding
} from '@shared/footageUnderstanding'
import { getMediaFileName } from '@shared/media'
import type { Project } from '@shared/project'
import type { AnalysisJobQueue } from './analysisJobQueue'
import type { SceneUnderstandingService } from './ai/sceneUnderstandingService'
import type { FootageUnderstandingStore } from './footageUnderstandingStore'

export interface FootageUnderstandingServiceOptions {
  analysisJobQueue: AnalysisJobQueue
  sceneUnderstandingService: SceneUnderstandingService
  store: FootageUnderstandingStore
}

function sha256(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex')
}

/**
 * Orchestrates deterministic M19.3 Unified Gym Footage Understanding across one or more
 * source assets in a project, with per-asset cached partial re-analysis.
 *
 * Does NOT generate edit plans, call LLMs, or mutate `.reelx.json`.
 */
export class FootageUnderstandingService {
  private readonly analysisJobQueue: AnalysisJobQueue
  private readonly sceneUnderstandingService: SceneUnderstandingService
  private readonly store: FootageUnderstandingStore

  constructor(options: FootageUnderstandingServiceOptions) {
    this.analysisJobQueue = options.analysisJobQueue
    this.sceneUnderstandingService = options.sceneUnderstandingService
    this.store = options.store
  }

  async getProjectUnderstanding(projectId: string): Promise<ProjectFootageUnderstanding | null> {
    return this.store.getProject(projectId)
  }

  async buildProjectUnderstanding(params: {
    project: Project
    assetIds?: readonly string[]
    forceRecompute?: boolean
  }): Promise<ProjectFootageUnderstanding> {
    const targetAssets = params.assetIds?.length
      ? params.project.assets.filter((a) => params.assetIds!.includes(a.id))
      : params.project.assets

    const assetResults: AssetFootageUnderstanding[] = []
    const reusedAssetIds: string[] = []
    const recomputedAssetIds: string[] = []

    for (const asset of targetAssets) {
      const [dataset, overview, suResp] = await Promise.all([
        this.analysisJobQueue.buildMediaIntelligenceDataset({
          projectId: params.project.id,
          assetId: asset.id,
          filePath: asset.path
        }),
        this.analysisJobQueue.getAssetIntelligenceOverview(
          params.project.id,
          asset.id,
          asset.path
        ),
        this.sceneUnderstandingService.getLatest({
          projectId: params.project.id,
          assetId: asset.id,
          filePath: asset.path
        })
      ])

      const suStatus: AnalyzerState = !suResp.result
        ? 'not_started'
        : suResp.stale
          ? 'stale'
          : 'completed'

      const assetFingerprint = sha256([
        'asset-fu-v1',
        FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
        params.project.id,
        asset.id,
        dataset.datasetFingerprint,
        `su:${suStatus}:${suResp.result?.understandingId ?? ''}:${suResp.result?.promptVersion ?? ''}`
      ])

      if (!params.forceRecompute) {
        const cached = await this.store.getAsset(params.project.id, asset.id)
        if (cached && cached.assetFingerprint === assetFingerprint) {
          assetResults.push({ ...cached, fromCache: true })
          reusedAssetIds.push(asset.id)
          continue
        }
      }

      const txRes =
        dataset.status.speech === 'completed'
          ? ((overview.speech.job?.result as TranscriptionResult | null) ?? null)
          : null
      const audioRes =
        dataset.status.audio === 'completed'
          ? ((overview.audio.job?.result as AudioAnalysisResult | null) ?? null)
          : null

      const built = aggregateAssetFootageUnderstanding({
        projectId: params.project.id,
        assetId: asset.id,
        assetFileName: getMediaFileName(asset.path),
        assetFingerprint,
        dataset,
        sceneUnderstanding: suStatus === 'completed' ? suResp.result : null,
        sceneUnderstandingStatus: suStatus,
        transcription: txRes,
        audioAnalysis: audioRes
      })
      assetResults.push(built)
      recomputedAssetIds.push(asset.id)
    }

    const projectFingerprint = sha256([
      'project-fu-v1',
      FOOTAGE_UNDERSTANDING_AGGREGATOR_VERSION,
      params.project.id,
      ...assetResults.map((a) => `${a.assetId}:${a.assetFingerprint}`).sort()
    ])

    const projectUnderstanding = buildProjectFootageUnderstanding({
      projectId: params.project.id,
      projectFingerprint,
      assets: assetResults,
      reusedAssetIds,
      recomputedAssetIds
    })

    await this.store.saveProjectAndAssets(
      projectUnderstanding,
      assetResults.filter((a) => !a.fromCache)
    )
    return projectUnderstanding
  }
}
