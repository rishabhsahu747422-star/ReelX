import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addClipToTrack, addTrack, splitClipAtPlayhead, trimClipRight } from '../src/shared/timeline'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { ProjectService } from '../src/main/services/projectService'

describe('Multi-track timeline persistence round-trip', () => {
  it('persists and reopens edited multi-track timelines faithfully on disk', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m5-persist-'))
    try {
      const recentPath = path.join(tempDir, 'recent.json')
      const service = new ProjectService(new RecentProjectsStore(recentPath))

      const created = await service.createProject({
        name: 'Timeline Save Test',
        directory: tempDir,
        settings: {
          width: 1920,
          height: 1080,
          fpsNumerator: 30000,
          fpsDenominator: 1001,
          audioSampleRate: 48000
        }
      })

      const asset = {
        id: 'asset_1',
        path: 'C:\\Media\\real-video.mp4',
        mediaType: 'video' as const,
        durationUs: 15_000_000,
        width: 1920,
        height: 1080,
        fpsNumerator: 30000,
        fpsDenominator: 1001
      }

      let id = 0
      const gen = () => `p_${++id}`
      const withV2 = addTrack(created.project.tracks, { id: 'v2_custom', type: 'video', name: 'Overlay' })
      const added = addClipToTrack({
        tracks: withV2,
        asset,
        trackId: 'v2_custom',
        timelineStartUs: 2_000_000,
        generateId: gen
      })
      expect(added.ok).toBe(true)
      if (!added.ok || !added.createdClipId) return

      const trimmed = trimClipRight({
        tracks: added.tracks,
        assets: [asset],
        clipId: added.createdClipId,
        newTimelineEndUs: 10_000_000
      })
      expect(trimmed.ok).toBe(true)
      if (!trimmed.ok) return

      const split = splitClipAtPlayhead({
        tracks: trimmed.tracks,
        clipId: added.createdClipId,
        splitTimeUs: 5_000_000,
        generateId: gen
      })
      expect(split.ok).toBe(true)
      if (!split.ok) return

      await service.saveProject({
        filePath: created.filePath,
        project: {
          ...created.project,
          assets: [asset],
          tracks: split.tracks
        }
      })

      const reopenedService = new ProjectService(new RecentProjectsStore(recentPath))
      const reopened = await reopenedService.openProject(created.filePath)
      expect(reopened.project.tracks).toHaveLength(3)
      const overlayTrack = reopened.project.tracks.find((t) => t.id === 'v2_custom')
      expect(overlayTrack?.name).toBe('Overlay')
      expect(overlayTrack?.clips).toHaveLength(2)
      expect(overlayTrack?.clips[0]?.sourceEndUs).toBe(3_000_000)
      expect(overlayTrack?.clips[1]?.sourceStartUs).toBe(3_000_000)
      expect(overlayTrack?.clips[1]?.sourceEndUs).toBe(8_000_000)
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })
})
