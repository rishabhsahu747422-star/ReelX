import { describe, expect, it } from 'vitest'
import type { MediaAsset, Track } from '../src/shared/project'
import {
  DEFAULT_IMAGE_DURATION_US,
  addClipToTrack,
  addTrack,
  areTracksReferentiallyValid,
  collectSnapTargetsUs,
  computeFitPxPerSecond,
  computeRulerStepSeconds,
  deleteClips,
  formatRulerTime,
  formatTimelineTimecode,
  getClipTimelineDurationUs,
  getClipTimelineEndUs,
  getFrameDurationUs,
  isAssetCompatibleWithTrack,
  moveClip,
  pixelsToTimeUs,
  removeTrack,
  renameTrack,
  reorderTracks,
  snapTimeUs,
  snapToFrameUs,
  splitClipAtPlayhead,
  timeUsToPixels,
  toggleTrackHidden,
  toggleTrackMuted,
  trimClipLeft,
  trimClipRight,
  updateClipProperties
} from '../src/shared/timeline'

function makeIdGen() {
  let i = 0
  return () => `t_${++i}`
}

const videoAsset: MediaAsset = {
  id: 'vid_1',
  path: 'C:\\Media\\clip.mp4',
  mediaType: 'video',
  durationUs: 10_000_000,
  width: 1920,
  height: 1080,
  fpsNumerator: 30000,
  fpsDenominator: 1001
}

const audioAsset: MediaAsset = {
  id: 'aud_1',
  path: 'C:\\Media\\music.wav',
  mediaType: 'audio',
  durationUs: 20_000_000,
  audioCodec: 'pcm_s16le',
  audioSampleRate: 48000,
  audioChannels: 2
}

const imageAsset: MediaAsset = {
  id: 'img_1',
  path: 'C:\\Media\\title.png',
  mediaType: 'image',
  durationUs: 0,
  width: 1920,
  height: 1080
}

const baseTracks: Track[] = [
  { id: 'v1', type: 'video', name: 'Video 1', order: 0, muted: false, hidden: false, clips: [] },
  { id: 'a1', type: 'audio', name: 'Audio 1', order: 1, muted: false, hidden: false, clips: [] }
]

describe('Timeline core pure logic and operations', () => {
  it('enforces media/track compatibility', () => {
    expect(isAssetCompatibleWithTrack('video', 'video')).toBe(true)
    expect(isAssetCompatibleWithTrack('image', 'video')).toBe(true)
    expect(isAssetCompatibleWithTrack('audio', 'audio')).toBe(true)
    expect(isAssetCompatibleWithTrack('audio', 'video')).toBe(false)
    expect(isAssetCompatibleWithTrack('video', 'audio')).toBe(false)
    expect(isAssetCompatibleWithTrack('image', 'audio')).toBe(false)
  })

  it('adds, renames, toggles, reorders, and safely removes tracks', () => {
    let tracks = addTrack(baseTracks, { id: 'v2', type: 'video' })
    expect(tracks.map((t) => t.id)).toEqual(['v1', 'v2', 'a1'])
    expect(tracks.map((t) => t.order)).toEqual([0, 1, 2])
    expect(tracks[1]?.name).toBe('Video 2')

    const renamed = renameTrack(tracks, 'v2', 'B-Roll')
    expect(renamed.ok).toBe(true)
    if (renamed.ok) tracks = renamed.tracks
    expect(tracks[1]?.name).toBe('B-Roll')
    expect(renameTrack(tracks, 'v2', '   ').ok).toBe(false)

    tracks = toggleTrackHidden(tracks, 'v2')
    expect(tracks[1]?.hidden).toBe(true)
    tracks = toggleTrackMuted(tracks, 'a1')
    expect(tracks[2]?.muted).toBe(true)

    tracks = reorderTracks(tracks, 'v2', 'up')
    expect(tracks.map((t) => t.id)).toEqual(['v2', 'v1', 'a1'])
    expect(tracks.map((t) => t.order)).toEqual([0, 1, 2])

    // Empty track removes cleanly; last track cannot be removed.
    const removedV2 = removeTrack(tracks, 'v2')
    expect(removedV2.ok).toBe(true)
    const onlyOne = [baseTracks[0]!]
    expect(removeTrack(onlyOne, 'v1')).toMatchObject({ ok: false, code: 'LAST_TRACK' })

    // Non-empty track requires force confirmation.
    const withClip = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 0,
      generateId: makeIdGen()
    })
    expect(withClip.ok).toBe(true)
    if (withClip.ok) {
      expect(removeTrack(withClip.tracks, 'v1')).toMatchObject({
        ok: false,
        code: 'TRACK_NOT_EMPTY'
      })
      expect(removeTrack(withClip.tracks, 'v1', { force: true }).ok).toBe(true)
    }
  })

  it('adds video, audio, and image clips with accurate durations and rejects mismatches', () => {
    const gen = makeIdGen()
    const vRes = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 1_000_000,
      generateId: gen
    })
    expect(vRes.ok).toBe(true)
    if (!vRes.ok) return

    const iRes = addClipToTrack({
      tracks: vRes.tracks,
      asset: imageAsset,
      trackId: 'v1',
      timelineStartUs: 12_000_000,
      generateId: gen
    })
    expect(iRes.ok).toBe(true)
    if (!iRes.ok) return
    expect(iRes.tracks[0]?.clips[1]?.sourceEndUs).toBe(DEFAULT_IMAGE_DURATION_US)

    // Incompatible drops fail cleanly.
    expect(
      addClipToTrack({
        tracks: iRes.tracks,
        asset: audioAsset,
        trackId: 'v1',
        timelineStartUs: 0,
        generateId: gen
      })
    ).toMatchObject({ ok: false, code: 'INCOMPATIBLE_TRACK' })

    // Negative drop time clamps to 0.
    const negRes = addClipToTrack({
      tracks: iRes.tracks,
      asset: audioAsset,
      trackId: 'a1',
      timelineStartUs: -500_000,
      generateId: gen
    })
    expect(negRes.ok).toBe(true)
    if (negRes.ok) {
      expect(negRes.tracks[1]?.clips[0]?.timelineStartUs).toBe(0)
    }
  })

  it('moves clips horizontally and across compatible tracks while preserving source ranges', () => {
    const gen = makeIdGen()
    const tracksWithV2 = addTrack(baseTracks, { id: 'v2', type: 'video' })
    const added = addClipToTrack({
      tracks: tracksWithV2,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 2_000_000,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok || !added.createdClipId) return

    const moved = moveClip({
      tracks: added.tracks,
      assets: [videoAsset, audioAsset],
      clipId: added.createdClipId,
      targetTrackId: 'v2',
      newTimelineStartUs: 5_000_000
    })
    expect(moved.ok).toBe(true)
    if (moved.ok) {
      expect(moved.tracks[0]?.clips).toHaveLength(0)
      expect(moved.tracks[1]?.clips[0]).toMatchObject({
        timelineStartUs: 5_000_000,
        sourceStartUs: 0,
        sourceEndUs: 10_000_000
      })
    }

    // Moving video clip onto audio track fails.
    expect(
      moveClip({
        tracks: added.tracks,
        assets: [videoAsset, audioAsset],
        clipId: added.createdClipId,
        targetTrackId: 'a1',
        newTimelineStartUs: 0
      })
    ).toMatchObject({ ok: false, code: 'INCOMPATIBLE_TRACK' })
  })

  it('trims left and right boundaries accurately and prevents zero/negative durations', () => {
    const gen = makeIdGen()
    const added = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 2_000_000,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok || !added.createdClipId) return

    const trimmedLeft = trimClipLeft({
      tracks: added.tracks,
      assets: [videoAsset],
      clipId: added.createdClipId,
      newTimelineStartUs: 4_000_000,
      minDurationUs: 100_000
    })
    expect(trimmedLeft.ok).toBe(true)
    if (!trimmedLeft.ok) return
    const leftClip = trimmedLeft.tracks[0]!.clips[0]!
    expect(leftClip.timelineStartUs).toBe(4_000_000)
    expect(leftClip.sourceStartUs).toBe(2_000_000)
    expect(getClipTimelineEndUs(leftClip)).toBe(12_000_000)

    // Cannot trim left past source start 0.
    const clampedLeft = trimClipLeft({
      tracks: trimmedLeft.tracks,
      assets: [videoAsset],
      clipId: added.createdClipId,
      newTimelineStartUs: 0,
      minDurationUs: 100_000
    })
    expect(clampedLeft.ok).toBe(true)
    if (clampedLeft.ok) {
      expect(clampedLeft.tracks[0]!.clips[0]!.sourceStartUs).toBe(0)
      expect(clampedLeft.tracks[0]!.clips[0]!.timelineStartUs).toBe(2_000_000)
    }

    // Cannot trim right past actual media duration.
    const clampedRight = trimClipRight({
      tracks: trimmedLeft.tracks,
      assets: [videoAsset],
      clipId: added.createdClipId,
      newTimelineEndUs: 99_000_000,
      minDurationUs: 100_000
    })
    expect(clampedRight.ok).toBe(true)
    if (clampedRight.ok) {
      expect(clampedRight.tracks[0]!.clips[0]!.sourceEndUs).toBe(10_000_000)
    }

    // Trimming right inside bounds works cleanly.
    const trimmedRight = trimClipRight({
      tracks: trimmedLeft.tracks,
      assets: [videoAsset],
      clipId: added.createdClipId,
      newTimelineEndUs: 8_000_000,
      minDurationUs: 100_000
    })
    expect(trimmedRight.ok).toBe(true)
    if (trimmedRight.ok) {
      expect(trimmedRight.tracks[0]!.clips[0]!.sourceEndUs).toBe(6_000_000)
      expect(getClipTimelineDurationUs(trimmedRight.tracks[0]!.clips[0]!)).toBe(4_000_000)
    }

    // Images can extend beyond default 5s.
    const addedImg = addClipToTrack({
      tracks: baseTracks,
      asset: imageAsset,
      trackId: 'v1',
      timelineStartUs: 0,
      generateId: gen
    })
    expect(addedImg.ok).toBe(true)
    if (addedImg.ok && addedImg.createdClipId) {
      const extendedImg = trimClipRight({
        tracks: addedImg.tracks,
        assets: [imageAsset],
        clipId: addedImg.createdClipId,
        newTimelineEndUs: 12_000_000
      })
      expect(extendedImg.ok).toBe(true)
      if (extendedImg.ok) {
        expect(extendedImg.tracks[0]!.clips[0]!.sourceEndUs).toBe(12_000_000)
      }
    }
  })

  it('splits a clip cleanly into two contiguous clips and deletes without modifying assets', () => {
    const gen = makeIdGen()
    const added = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 1_000_000,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok || !added.createdClipId) return

    // Splitting outside clip range fails.
    expect(
      splitClipAtPlayhead({
        tracks: added.tracks,
        clipId: added.createdClipId,
        splitTimeUs: 500_000,
        generateId: gen
      })
    ).toMatchObject({ ok: false, code: 'INVALID_RANGE' })

    const split = splitClipAtPlayhead({
      tracks: added.tracks,
      clipId: added.createdClipId,
      splitTimeUs: 4_500_000,
      generateId: gen
    })
    expect(split.ok).toBe(true)
    if (!split.ok) return

    const [left, right] = split.tracks[0]!.clips
    expect(left).toBeDefined()
    expect(right).toBeDefined()
    expect(left!.assetId).toBe(right!.assetId)
    expect(left!.sourceEndUs).toBe(right!.sourceStartUs)
    expect(getClipTimelineEndUs(left!)).toBe(right!.timelineStartUs)
    expect(right!.sourceEndUs).toBe(10_000_000)

    const afterDelete = deleteClips(split.tracks, [left!.id])
    expect(afterDelete[0]?.clips).toHaveLength(1)
    expect(afterDelete[0]?.clips[0]?.id).toBe(right!.id)
  })

  it('updates clip properties safely via inspector patches and checks referential validity', () => {
    const gen = makeIdGen()
    const added = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 0,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok || !added.createdClipId) return

    const updated = updateClipProperties({
      tracks: added.tracks,
      assets: [videoAsset],
      clipId: added.createdClipId,
      patch: { sourceStartUs: 1_000_000, sourceEndUs: 5_000_000, playbackRate: 2 }
    })
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(getClipTimelineDurationUs(updated.tracks[0]!.clips[0]!)).toBe(2_000_000)
      expect(areTracksReferentiallyValid(updated.tracks, [videoAsset])).toBe(true)
      expect(areTracksReferentiallyValid(updated.tracks, [])).toBe(false)
    }

    expect(
      updateClipProperties({
        tracks: added.tracks,
        assets: [videoAsset],
        clipId: added.createdClipId,
        patch: { sourceStartUs: 6_000_000, sourceEndUs: 2_000_000 }
      }).ok
    ).toBe(false)
  })

  it('computes zoom, rational FPS snapping, ruler ticks, and clip boundary snaps accurately', () => {
    const ntscFrameUs = getFrameDurationUs({ fpsNumerator: 30000, fpsDenominator: 1001 })
    expect(ntscFrameUs).toBe(33367)
    expect(snapToFrameUs(100_000, { fpsNumerator: 30000, fpsDenominator: 1001 })).toBe(100101)

    expect(timeUsToPixels(2_000_000, 60)).toBe(120)
    expect(pixelsToTimeUs(120, 60)).toBe(2_000_000)
    expect(computeFitPxPerSecond(20_000_000, 1048)).toBe(50)
    expect(computeRulerStepSeconds(60)).toBe(2)
    expect(formatRulerTime(65_500_000)).toBe('1:05.5')
    expect(formatTimelineTimecode(65_430_000)).toBe('01:05.43')

    const gen = makeIdGen()
    const added = addClipToTrack({
      tracks: baseTracks,
      asset: videoAsset,
      trackId: 'v1',
      timelineStartUs: 5_000_000,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return

    const targets = collectSnapTargetsUs({ tracks: added.tracks, playheadUs: 2_000_000 })
    const snapped = snapTimeUs({
      rawTimeUs: 5_080_000,
      targetsUs: targets,
      pxPerSecond: 60,
      thresholdPx: 10,
      enabled: true
    })
    expect(snapped).toEqual({ timeUs: 5_000_000, snappedToUs: 5_000_000 })

    const bypassed = snapTimeUs({
      rawTimeUs: 5_080_000,
      targetsUs: targets,
      pxPerSecond: 60,
      thresholdPx: 10,
      enabled: false
    })
    expect(bypassed).toEqual({ timeUs: 5_080_000, snappedToUs: null })
  })
})
