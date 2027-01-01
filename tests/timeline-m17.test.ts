import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PROJECT_SETTINGS,
  PROJECT_SCHEMA_VERSION,
  ProjectSchema,
  type MediaAsset,
  type Project,
  type Track
} from '../src/shared/project'
import {
  areTracksReferentiallyValid,
  collectSnapTargetsUs,
  computeCursorZoom,
  computeFitSelectionViewport,
  duplicateClips,
  findTrackReferentialIntegrityError,
  getClipTimelineEndUs,
  getTrimHandleWidthPx,
  insertClipAtPosition,
  liftDeleteClips,
  moveClipsBatch,
  overwriteClipAtPosition,
  pasteClipsAtTime,
  reorderTracks,
  rippleDeleteClips,
  snapTimeUs,
  swapAdjacentClip
} from '../src/shared/timeline'
import { evaluateTimelineAtTime, projectForAudioSolo } from '../src/shared/timelinePlayback'
import { ProjectService } from '../src/main/services/projectService'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { timelineActions } from '../src/renderer/src/lib/timelineActions'
import { useMediaStore } from '../src/renderer/src/store/mediaStore'
import { useProjectStore } from '../src/renderer/src/store/projectStore'
import { useTimelineStore } from '../src/renderer/src/store/timelineStore'

function makeAssets(): { v1: MediaAsset; v2: MediaAsset; a1: MediaAsset } {
  return {
    v1: {
      id: 'asset_v1',
      path: 'C:\\media\\main.mp4',
      mediaType: 'video',
      durationUs: 10_000_000,
      width: 1920,
      height: 1080,
      fpsNumerator: 30,
      fpsDenominator: 1
    },
    v2: {
      id: 'asset_v2',
      path: 'C:\\media\\broll.mp4',
      mediaType: 'video',
      durationUs: 3_000_000,
      width: 1920,
      height: 1080,
      fpsNumerator: 30,
      fpsDenominator: 1
    },
    a1: {
      id: 'asset_a1',
      path: 'C:\\media\\music.wav',
      mediaType: 'audio',
      durationUs: 8_000_000,
      audioChannels: 2,
      audioSampleRate: 48000
    }
  }
}

function makeProject(): Project {
  const { v1, v2, a1 } = makeAssets()
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'proj_m17_test',
    name: 'M17 Timeline Test',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    settings: {
      ...DEFAULT_PROJECT_SETTINGS,
      fpsNumerator: 30000,
      fpsDenominator: 1001
    },
    assets: [v1, v2, a1],
    tracks: [
      {
        id: 'trk_v1',
        name: 'Video 1',
        type: 'video',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          { id: 'c1', assetId: v1.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 2_000_000, playbackRate: 1 },
          { id: 'c2', assetId: v1.id, timelineStartUs: 2_000_000, sourceStartUs: 2_000_000, sourceEndUs: 5_000_000, playbackRate: 1 },
          { id: 'c3', assetId: v1.id, timelineStartUs: 5_000_000, sourceStartUs: 5_000_000, sourceEndUs: 8_000_000, playbackRate: 1 }
        ]
      },
      {
        id: 'trk_v2',
        name: 'Video 2',
        type: 'video',
        order: 1,
        muted: false,
        hidden: false,
        clips: []
      },
      {
        id: 'trk_a1',
        name: 'Audio 1',
        type: 'audio',
        order: 2,
        muted: false,
        hidden: false,
        clips: [
          { id: 'ca1', assetId: a1.id, timelineStartUs: 0, sourceStartUs: 0, sourceEndUs: 4_000_000, playbackRate: 1 }
        ]
      },
      {
        id: 'trk_a2',
        name: 'Audio 2',
        type: 'audio',
        order: 3,
        muted: true,
        hidden: false,
        clips: [
          { id: 'ca2', assetId: a1.id, timelineStartUs: 1_000_000, sourceStartUs: 0, sourceEndUs: 4_000_000, playbackRate: 1 }
        ]
      }
    ]
  }
}

function makeSeqIdGen(prefix = 'id'): () => string {
  let n = 0
  return () => `${prefix}_${++n}`
}

describe('M17 Professional Timeline Editing & Controls', () => {
  let tempDir: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m17-'))
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    useProjectStore.getState().clearActiveProject()
    useTimelineStore.getState().resetForProject()
    useMediaStore.getState().resetForProject()
  })

  it('moves multiple selected clips together preserving relative offsets and rejects invalid/locked batches atomically', () => {
    const project = makeProject()
    const origJson = JSON.stringify(project.tracks)

    const okRes = moveClipsBatch({
      tracks: project.tracks,
      assets: project.assets,
      moves: [
        { clipId: 'c1', targetTrackId: 'trk_v2', newTimelineStartUs: 1_000_000 },
        { clipId: 'c2', targetTrackId: 'trk_v2', newTimelineStartUs: 3_000_000 }
      ]
    })
    expect(okRes.ok).toBe(true)
    if (!okRes.ok) return
    expect(areTracksReferentiallyValid(okRes.tracks, project.assets)).toBe(true)
    const v2 = okRes.tracks.find((t) => t.id === 'trk_v2')!
    expect(v2.clips.map((c) => [c.id, c.timelineStartUs])).toEqual([
      ['c1', 1_000_000],
      ['c2', 3_000_000]
    ])
    // Original project untouched
    expect(JSON.stringify(project.tracks)).toBe(origJson)

    // Atomic rejection: moving video onto audio track fails with zero mutation
    const badCompat = moveClipsBatch({
      tracks: project.tracks,
      assets: project.assets,
      moves: [
        { clipId: 'c1', targetTrackId: 'trk_v2', newTimelineStartUs: 500_000 },
        { clipId: 'c2', targetTrackId: 'trk_a1', newTimelineStartUs: 2_500_000 }
      ]
    })
    expect(badCompat.ok).toBe(false)
    if (!badCompat.ok) expect(badCompat.code).toBe('INCOMPATIBLE_TRACK')

    // Atomic rejection: locked track blocks entire batch
    const badLock = moveClipsBatch({
      tracks: project.tracks,
      assets: project.assets,
      moves: [
        { clipId: 'c1', targetTrackId: 'trk_v2', newTimelineStartUs: 500_000 },
        { clipId: 'ca1', targetTrackId: 'trk_a2', newTimelineStartUs: 500_000 }
      ],
      lockedTrackIds: ['trk_a2']
    })
    expect(badLock.ok).toBe(false)
    if (!badLock.ok) expect(badLock.code).toBe('TRACK_LOCKED')
  })

  it('supports Insert mode (split + ripple forward) and Overwrite mode (trim/split/replace overlap deterministically)', () => {
    const project = makeProject()
    const broll = project.assets.find((a) => a.id === 'asset_v2')!

    // Insert 3s clip at 3.5s (inside c2 [2s, 5s]) => splits c2 into [2s,3.5s] and [6.5s,8s], shifts c3 to 8s
    const ins = insertClipAtPosition({
      tracks: project.tracks,
      asset: broll,
      trackId: 'trk_v1',
      insertTimeUs: 3_500_000,
      generateId: makeSeqIdGen('ins')
    })
    expect(ins.ok).toBe(true)
    if (!ins.ok) return
    expect(areTracksReferentiallyValid(ins.tracks, project.assets)).toBe(true)
    const v1Ins = ins.tracks[0]!.clips
    expect(v1Ins).toHaveLength(5)
    expect(v1Ins.map((c) => [c.timelineStartUs, getClipTimelineEndUs(c)])).toEqual([
      [0, 2_000_000],
      [2_000_000, 3_500_000],
      [3_500_000, 6_500_000], // inserted broll
      [6_500_000, 8_000_000], // right half of c2
      [8_000_000, 11_000_000] // c3 rippled forward by 3s
    ])

    // Overwrite 3s clip at [1s, 4s] => trims c1 to [0,1s], inserts broll [1s,4s], trims c2 to [4s,5s] (sourceStart 4s), c3 untouched [5s,8s]
    const ov = overwriteClipAtPosition({
      tracks: project.tracks,
      asset: broll,
      trackId: 'trk_v1',
      targetTimeUs: 1_000_000,
      generateId: makeSeqIdGen('ov')
    })
    expect(ov.ok).toBe(true)
    if (!ov.ok) return
    expect(areTracksReferentiallyValid(ov.tracks, project.assets)).toBe(true)
    const v1Ov = ov.tracks[0]!.clips
    expect(v1Ov.map((c) => [c.timelineStartUs, getClipTimelineEndUs(c)])).toEqual([
      [0, 1_000_000],
      [1_000_000, 4_000_000],
      [4_000_000, 5_000_000],
      [5_000_000, 8_000_000]
    ])
    // Verify trimmed source boundaries stayed exact
    expect(v1Ov[0]!.sourceEndUs).toBe(1_000_000)
    expect(v1Ov[2]!.sourceStartUs).toBe(4_000_000)
    expect(v1Ov[2]!.sourceEndUs).toBe(5_000_000)
  })

  it('distinguishes Ripple delete (closes gap without double-shift) from Lift delete (preserves gap)', () => {
    const project = makeProject()

    const lifted = liftDeleteClips({ tracks: project.tracks, clipIds: ['c2'] })
    expect(lifted.ok).toBe(true)
    if (!lifted.ok) return
    expect(lifted.tracks[0]!.clips.map((c) => [c.id, c.timelineStartUs])).toEqual([
      ['c1', 0],
      ['c3', 5_000_000] // gap preserved
    ])

    const rippled = rippleDeleteClips({ tracks: project.tracks, clipIds: ['c2'] })
    expect(rippled.ok).toBe(true)
    if (!rippled.ok) return
    expect(rippled.tracks[0]!.clips.map((c) => [c.id, c.timelineStartUs])).toEqual([
      ['c1', 0],
      ['c3', 2_000_000] // gap closed
    ])

    // Multi-clip ripple delete merges adjacent deleted ranges cleanly
    const multiRipple = rippleDeleteClips({ tracks: project.tracks, clipIds: ['c1', 'c2'] })
    expect(multiRipple.ok).toBe(true)
    if (!multiRipple.ok) return
    expect(multiRipple.tracks[0]!.clips.map((c) => [c.id, c.timelineStartUs])).toEqual([
      ['c3', 0]
    ])

    // Locked track prevents both delete modes
    expect(liftDeleteClips({ tracks: project.tracks, clipIds: ['c2'], lockedTrackIds: ['trk_v1'] }).ok).toBe(false)
    expect(rippleDeleteClips({ tracks: project.tracks, clipIds: ['c2'], lockedTrackIds: ['trk_v1'] }).ok).toBe(false)
  })

  it('snaps magnetically to clip boundaries, playhead, and markers; computes cursor-centered zoom and fit-selection viewport', () => {
    const project = makeProject()
    const targets = collectSnapTargetsUs({
      tracks: project.tracks,
      playheadUs: 1_250_000,
      markerTimesUs: [4_400_000]
    })
    expect(targets).toContain(1_250_000)
    expect(targets).toContain(4_400_000)
    expect(targets).toContain(5_000_000)

    const snappedMarker = snapTimeUs({
      rawTimeUs: 4_420_000,
      targetsUs: targets,
      pxPerSecond: 60,
      enabled: true
    })
    expect(snappedMarker.timeUs).toBe(4_400_000)
    expect(snappedMarker.snappedToUs).toBe(4_400_000)

    // Cursor zoom keeps the timestamp under cursor pinned
    const cz = computeCursorZoom({
      currentPxPerSecond: 60,
      nextPxPerSecond: 120,
      scrollLeftPx: 100,
      cursorOffsetPx: 200
    })
    expect(cz.pxPerSecond).toBe(120)
    // Prior cursor content X = 300px (5.0s); at 120px/s => 600px => scrollLeft = 600 - 200 = 400px
    expect(cz.scrollLeftPx).toBe(400)

    const fitSel = computeFitSelectionViewport(project.tracks, ['c2'], 800)
    expect(fitSel).not.toBeNull()
    expect(fitSel!.scrollLeftPx).toBeGreaterThanOrEqual(0)
    expect(fitSel!.pxPerSecond).toBeGreaterThan(60)
  })

  it('supports copy/cut/paste, duplicate, adjacent swap, and preserves M16 AI clip IDs', () => {
    const project = makeProject()
    // Give c1 an M16 AI clip ID to verify ID stability across manual rearrangement!
    project.tracks[0]!.clips[0]!.id = 'aic_1840e6cfb83d72e6'

    const swapped = swapAdjacentClip({
      tracks: project.tracks,
      clipId: 'aic_1840e6cfb83d72e6',
      direction: 'right'
    })
    expect(swapped.ok).toBe(true)
    if (!swapped.ok) return
    expect(swapped.tracks[0]!.clips.map((c) => c.id)).toEqual([
      'c2',
      'aic_1840e6cfb83d72e6',
      'c3'
    ])
    // Exact source bounds and AI clip ID preserved!
    const movedAi = swapped.tracks[0]!.clips.find((c) => c.id === 'aic_1840e6cfb83d72e6')!
    expect(movedAi.sourceStartUs).toBe(0)
    expect(movedAi.sourceEndUs).toBe(2_000_000)
    expect(movedAi.timelineStartUs).toBe(3_000_000)

    const dup = duplicateClips({
      tracks: project.tracks,
      clipIds: ['aic_1840e6cfb83d72e6', 'c2'],
      generateId: makeSeqIdGen('dup')
    })
    expect(dup.ok).toBe(true)
    if (!dup.ok) return
    expect(dup.createdClipIds).toHaveLength(2)
    expect(areTracksReferentiallyValid(dup.tracks, project.assets)).toBe(true)

    const pasted = pasteClipsAtTime({
      tracks: project.tracks,
      assets: project.assets,
      entries: [
        {
          clip: project.tracks[0]!.clips[0]!,
          trackType: 'video',
          sourceTrackId: 'trk_v1',
          relativeStartUs: 0
        },
        {
          clip: project.tracks[0]!.clips[1]!,
          trackType: 'video',
          sourceTrackId: 'trk_v1',
          relativeStartUs: 2_000_000
        }
      ],
      targetTimeUs: 12_000_000,
      preferredTrackId: 'trk_v2',
      generateId: makeSeqIdGen('pst')
    })
    expect(pasted.ok).toBe(true)
    if (!pasted.ok) return
    expect(pasted.tracks[1]!.clips.map((c) => c.timelineStartUs)).toEqual([12_000_000, 14_000_000])
  })

  it('enforces track lock, audio solo mute/restore, track reordering, single-step undo/redo, and schemaVersion 1 persistence', async () => {
    const recentStore = new RecentProjectsStore(path.join(tempDir, 'recent.json'))
    const service = new ProjectService(recentStore)
    const created = await service.createProject({
      name: 'M17 Persist',
      directory: tempDir,
      settings: DEFAULT_PROJECT_SETTINGS
    })

    const baseProject: Project = { ...makeProject(), id: created.project.id }
    useProjectStore.getState().setLoadedProject(baseProject, created.filePath)

    // Solo is temporary preview-only state; canonical mute flags and dirty state stay unchanged.
    timelineActions.toggleTrackSolo('trk_a2')
    let tracks = useProjectStore.getState().activeProject!.tracks
    expect(tracks.find((t) => t.id === 'trk_a1')?.muted).toBe(false)
    expect(tracks.find((t) => t.id === 'trk_a2')?.muted).toBe(true)
    expect(useProjectStore.getState().isDirty).toBe(false)
    const preview = projectForAudioSolo(useProjectStore.getState().activeProject!, useTimelineStore.getState().soloTrackIds)
    expect(preview.tracks.find((t) => t.id === 'trk_a1')?.muted).toBe(true)
    expect(preview.tracks.find((t) => t.id === 'trk_a2')?.muted).toBe(false)
    timelineActions.toggleTrackSolo('trk_a2')
    tracks = useProjectStore.getState().activeProject!.tracks
    expect(tracks).toEqual(baseProject.tracks)

    // Track lock blocks edits via timelineActions
    timelineActions.toggleTrackLocked('trk_v1')
    useTimelineStore.getState().setSelectedClipIds(['c2'])
    expect(timelineActions.rippleDeleteSelectedClips()).toBe(false)
    expect(timelineActions.renameTrack('trk_v1', 'Blocked')).toBe(false)
    expect(useProjectStore.getState().activeProject!.tracks[0]!.clips).toHaveLength(3)
    timelineActions.toggleTrackLocked('trk_v1')

    // Track reordering preserves IDs & updates order indices cleanly
    const reordered = reorderTracks(baseProject.tracks, 'trk_v2', 'up')
    expect(reordered.map((t) => [t.id, t.order])).toEqual([
      ['trk_v2', 0],
      ['trk_v1', 1],
      ['trk_a1', 2],
      ['trk_a2', 3]
    ])

    // Multi-clip batch move is ONE single undo step
    const undoBefore = useProjectStore.getState().undoStack.length
    expect(
      timelineActions.moveClipsBatch([
        { clipId: 'c1', targetTrackId: 'trk_v2', newTimelineStartUs: 1_000_000 },
        { clipId: 'c2', targetTrackId: 'trk_v2', newTimelineStartUs: 3_000_000 }
      ])
    ).toBe(true)
    expect(useProjectStore.getState().undoStack.length).toBe(undoBefore + 1)

    // Undo restores cleanly; Redo reapplies cleanly
    expect(timelineActions.undo()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[1]!.clips).toHaveLength(0)
    expect(timelineActions.redo()).toBe(true)
    expect(useProjectStore.getState().activeProject!.tracks[1]!.clips).toHaveLength(2)

    // Copy/Cut/Paste via actions
    useTimelineStore.getState().setSelectedClipIds(['c1', 'c2'])
    expect(timelineActions.copySelectedClips()).toBe(true)
    useTimelineStore.getState().setPlayheadUs(10_000_000)
    expect(timelineActions.pasteClipsAtTime()).toBe(true)

    // Save & reopen preserves schemaVersion 1 and valid references
    const saved = await service.saveProject({
      filePath: created.filePath,
      project: useProjectStore.getState().activeProject!
    })
    const reopened = await service.openProject(saved.filePath)
    expect(reopened.project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    expect(ProjectSchema.safeParse(reopened.project).success).toBe(true)
    expect(findTrackReferentialIntegrityError(reopened.project.tracks, reopened.project.assets)).toBeNull()
  })

  it('handles 300-clip timelines efficiently with strict referential integrity', () => {
    const { v1 } = makeAssets()
    const manyClips: Track['clips'] = Array.from({ length: 300 }, (_, i) => ({
      id: `bulk_${i}`,
      assetId: v1.id,
      timelineStartUs: i * 1_000_000,
      sourceStartUs: 0,
      sourceEndUs: 900_000,
      playbackRate: 1
    }))
    const tracks: Track[] = [
      { id: 'trk_bulk', name: 'Video 1', type: 'video', order: 0, muted: false, hidden: false, clips: manyClips }
    ]

    const started = performance.now()
    const moved = moveClipsBatch({
      tracks,
      assets: [v1],
      moves: manyClips.slice(100, 150).map((c) => ({
        clipId: c.id,
        targetTrackId: 'trk_bulk',
        newTimelineStartUs: c.timelineStartUs + 500_000
      }))
    })
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    const rippled = rippleDeleteClips({
      tracks: moved.tracks,
      clipIds: ['bulk_10', 'bulk_11', 'bulk_12']
    })
    expect(rippled.ok).toBe(true)
    if (!rippled.ok) return
    const elapsedMs = performance.now() - started

    expect(rippled.tracks[0]!.clips).toHaveLength(297)
    expect(areTracksReferentiallyValid(rippled.tracks, [v1])).toBe(true)
    expect(elapsedMs).toBeLessThan(250)
  })

  it('seeks playhead/source on single clip selection (normal & AI), skips seek on multi-select/trim, keeps project clean, and sizes short-clip trim handles responsively', () => {
    const project = makeProject()
    // Add an AI-generated clip appended far past t=0 (mirrors GTA 6 real timeline)
    const aiClip = {
      id: 'aic_424e1ae550ab27da',
      assetId: 'asset_v1',
      timelineStartUs: 923_254_000,
      sourceStartUs: 15_500_000,
      sourceEndUs: 17_800_000,
      playbackRate: 1
    }
    project.tracks[0]!.clips.push(aiClip)
    project.assets[0]!.durationUs = 923_254_000

    useProjectStore.getState().setLoadedProject(project, 'C:\\projects\\m17.reelx.json')
    useTimelineStore.getState().setPreviewMode('timeline')
    useTimelineStore.getState().setPlayheadUs(0)
    useTimelineStore.getState().setIsPlaying(false)

    // 1. Normal clip selection moves playhead to timelineStartUs without dirtying or pushing undo
    timelineActions.selectClipAndPreviewSource('c2', false)
    expect(useTimelineStore.getState().playheadUs).toBe(2_000_000)
    expect(useTimelineStore.getState().isPlaying).toBe(false)
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    // 2. AI clip selection moves playhead to timelineStartUs and playback evaluates that exact AI clip
    timelineActions.selectClipAndPreviewSource(aiClip.id, false)
    expect(useTimelineStore.getState().playheadUs).toBe(923_254_000)
    const evalAi = evaluateTimelineAtTime(
      useProjectStore.getState().activeProject!,
      useTimelineStore.getState().playheadUs
    )
    expect(evalAi.activeVisual?.clip.id).toBe(aiClip.id)
    expect(evalAi.activeVisual?.sourceTimeUs).toBe(15_500_000)
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    // 3. Source preview selection requests exact assetId and sourceStartUs without moving timeline playhead
    useTimelineStore.getState().setPreviewMode('source')
    useTimelineStore.getState().setPlayheadUs(1_000_000)
    useMediaStore.getState().clearPendingPreviewSeek()
    timelineActions.selectClipAndPreviewSource(aiClip.id, false)
    expect(useMediaStore.getState().pendingPreviewSeek?.assetId).toBe(aiClip.assetId)
    expect(useMediaStore.getState().pendingPreviewSeek?.timeUs).toBe(15_500_000)
    expect(useTimelineStore.getState().playheadUs).toBe(1_000_000)

    // 4. Ctrl/Cmd additive multi-selection and Shift range selection do NOT seek
    useTimelineStore.getState().setPreviewMode('timeline')
    useTimelineStore.getState().setPlayheadUs(4_500_000)
    timelineActions.selectClipAndPreviewSource('c1', true)
    expect(useTimelineStore.getState().playheadUs).toBe(4_500_000)
    timelineActions.selectClipRange('c3')
    expect(useTimelineStore.getState().playheadUs).toBe(4_500_000)

    // 5. Trim-handle selection ({ seekPreview: false }) does NOT seek playhead
    useTimelineStore.getState().setPlayheadUs(3_333_000)
    timelineActions.selectClipAndPreviewSource('c2', false, { seekPreview: false })
    expect(useTimelineStore.getState().selectedClipIds).toEqual(['c2'])
    expect(useTimelineStore.getState().playheadUs).toBe(3_333_000)

    // 6. Still clean project state & zero undo entries after all selections
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    // 7. Short clips at minimum zoom hide trim handles so full body remains clickable/draggable
    expect(getTrimHandleWidthPx(18)).toBe(0)
    expect(getTrimHandleWidthPx(27.9)).toBe(0)
    expect(getTrimHandleWidthPx(28)).toBe(4)
    expect(getTrimHandleWidthPx(47)).toBe(4)
    expect(getTrimHandleWidthPx(48)).toBe(8)
    expect(getTrimHandleWidthPx(160)).toBe(8)

    // 8. Loop toggle state + selection never restricts full-timeline evaluation
    expect(useTimelineStore.getState().loopEnabled).toBe(false)
    useTimelineStore.getState().toggleLoop()
    expect(useTimelineStore.getState().loopEnabled).toBe(true)
    useTimelineStore.getState().toggleLoop()
    expect(useTimelineStore.getState().loopEnabled).toBe(false)

    // Selecting c1 must not stop playback evaluation from advancing into c2 and c3
    useTimelineStore.getState().selectClip('c1', false)
    expect(evaluateTimelineAtTime(project, 2_500_000).activeVisual?.clip.id).toBe('c2')
    expect(evaluateTimelineAtTime(project, 6_000_000).activeVisual?.clip.id).toBe('c3')
  })
})
