import { describe, expect, it } from 'vitest'
import type { MediaAsset, Project } from '../src/shared/project'
import {
  TimelineClock,
  clampTimelineTimeUs,
  evaluateTimelineAtTime,
  mapTimelineToSourceTimeUs,
  shouldResyncMediaElement,
  stepTimelineFrameUs
} from '../src/shared/timelinePlayback'

const videoA: MediaAsset = {
  id: 'vid_a',
  path: 'C:\\Media\\a.mp4',
  mediaType: 'video',
  durationUs: 10_000_000,
  width: 1920,
  height: 1080,
  fpsNumerator: 30000,
  fpsDenominator: 1001
}

const videoB: MediaAsset = {
  id: 'vid_b',
  path: 'C:\\Media\\b.mp4',
  mediaType: 'video',
  durationUs: 8_000_000,
  width: 1920,
  height: 1080
}

const audioA: MediaAsset = {
  id: 'aud_a',
  path: 'C:\\Media\\bed.wav',
  mediaType: 'audio',
  durationUs: 15_000_000
}

const audioB: MediaAsset = {
  id: 'aud_b',
  path: 'C:\\Media\\vo.mp3',
  mediaType: 'audio',
  durationUs: 6_000_000
}

function makeProject(): Project {
  return {
    id: 'proj_1',
    name: 'Playback Test',
    schemaVersion: 1,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    settings: {
      width: 1920,
      height: 1080,
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      audioSampleRate: 48000
    },
    assets: [videoA, videoB, audioA, audioB],
    tracks: [
      {
        id: 'v_top',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'c_top',
            assetId: 'vid_b',
            timelineStartUs: 3_000_000,
            sourceStartUs: 1_000_000,
            sourceEndUs: 5_000_000,
            playbackRate: 2 // 2s timeline duration: [3s, 5s)
          }
        ]
      },
      {
        id: 'v_base',
        type: 'video',
        name: 'Video 2',
        order: 1,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'c_base_1',
            assetId: 'vid_a',
            timelineStartUs: 0,
            sourceStartUs: 2_000_000,
            sourceEndUs: 6_000_000,
            playbackRate: 1 // [0s, 4s)
          },
          {
            id: 'c_base_2',
            assetId: 'vid_a',
            timelineStartUs: 7_000_000,
            sourceStartUs: 0,
            sourceEndUs: 3_000_000,
            playbackRate: 1 // [7s, 10s) -> gap at [5s, 7s)
          }
        ]
      },
      {
        id: 'a_1',
        type: 'audio',
        name: 'Audio 1',
        order: 2,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'ca_1',
            assetId: 'aud_a',
            timelineStartUs: 0,
            sourceStartUs: 0,
            sourceEndUs: 10_000_000,
            playbackRate: 1
          }
        ]
      },
      {
        id: 'a_2',
        type: 'audio',
        name: 'Audio 2',
        order: 3,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'ca_2',
            assetId: 'aud_b',
            timelineStartUs: 1_000_000,
            sourceStartUs: 500_000,
            sourceEndUs: 4_500_000,
            playbackRate: 1 // [1s, 5s) overlaps Audio 1
          }
        ]
      }
    ]
  }
}

describe('Timeline playback evaluation and deterministic clock', () => {
  it('maps timeline time to source time accurately including playbackRate and bounds', () => {
    const clip = {
      timelineStartUs: 3_000_000,
      sourceStartUs: 1_000_000,
      sourceEndUs: 5_000_000,
      playbackRate: 2
    }
    expect(mapTimelineToSourceTimeUs(clip, 3_000_000)).toBe(1_000_000)
    expect(mapTimelineToSourceTimeUs(clip, 4_000_000)).toBe(3_000_000)
    expect(mapTimelineToSourceTimeUs(clip, 5_000_000)).toBe(5_000_000)
    // Clamped beyond end
    expect(mapTimelineToSourceTimeUs(clip, 9_000_000)).toBe(5_000_000)
  })

  it('evaluates track priority, overlaps, source in/out, gaps, and end of timeline', () => {
    const project = makeProject()

    // At 1.5s: only v_base active, plus both audio tracks overlap.
    const t1 = evaluateTimelineAtTime(project, 1_500_000)
    expect(t1.totalDurationUs).toBe(10_000_000)
    expect(t1.activeVisual?.clip.id).toBe('c_base_1')
    expect(t1.activeVisual?.sourceTimeUs).toBe(3_500_000)
    expect(t1.activeAudioClips.map((a) => a.clip.id)).toEqual(['ca_1', 'ca_2'])

    // At 3.5s: v_top (order 0) overlaps v_base (order 1) -> top-most visible track wins!
    const tOverlap = evaluateTimelineAtTime(project, 3_500_000)
    expect(tOverlap.activeVisual?.clip.id).toBe('c_top')
    expect(tOverlap.activeVisual?.sourceTimeUs).toBe(2_000_000) // 1s + 0.5s * 2x

    // At 6s: no video clip, only audio ca_1 remains active.
    const tAudioOnly = evaluateTimelineAtTime(project, 6_000_000)
    expect(tAudioOnly.activeVisual).toBeNull()
    expect(tAudioOnly.activeAudioClips.map((a) => a.clip.id)).toEqual(['ca_1'])
    expect(tAudioOnly.isGap).toBe(false)

    // At end of timeline (10s): stops cleanly with no active media.
    const tEnd = evaluateTimelineAtTime(project, 10_000_000)
    expect(tEnd.atEnd).toBe(true)
    expect(tEnd.activeVisual).toBeNull()
    expect(tEnd.activeAudioClips).toHaveLength(0)
  })

  it('skips hidden video tracks, silences muted audio tracks, and detects gaps', () => {
    const project = makeProject()
    project.tracks[0]!.hidden = true
    project.tracks[2]!.muted = true
    project.tracks[3]!.muted = true

    // With v_top hidden, v_base shows through at 3.5s!
    const hiddenEval = evaluateTimelineAtTime(project, 3_500_000)
    expect(hiddenEval.activeVisual?.clip.id).toBe('c_base_1')
    expect(hiddenEval.activeAudioClips).toHaveLength(0)

    // With audio muted and no video clip at 6s -> true gap.
    const gapEval = evaluateTimelineAtTime(project, 6_000_000)
    expect(gapEval.isGap).toBe(true)
  })

  it('handles missing asset references gracefully without throwing', () => {
    const project = makeProject()
    project.assets = [] // remove all assets while keeping clip references
    const ev = evaluateTimelineAtTime(project, 1_000_000)
    expect(ev.activeVisual?.clip.id).toBe('c_base_1')
    expect(ev.activeVisual?.asset).toBeNull()
  })

  it('uses deterministic fake clock for play, pause, seek, frame step, and end-stop', () => {
    let fakeMs = 1000
    const clock = new TimelineClock({
      nowMs: () => fakeMs,
      totalDurationUs: 5_000_000,
      initialTimeUs: 0
    })

    expect(clock.play()).toBe(true)
    expect(clock.isPlaying()).toBe(true)

    fakeMs += 1500
    expect(clock.tick()).toEqual({ timeUs: 1_500_000, ended: false })

    expect(clock.pause()).toBe(1_500_000)
    fakeMs += 2000 // time passes while paused -> playhead must not advance
    expect(clock.getTimeUs()).toBe(1_500_000)

    expect(clock.seek(4_000_000)).toBe(4_000_000)
    expect(clock.play()).toBe(true)
    fakeMs += 2000 // exceeds 5s duration -> clamps and stops cleanly
    expect(clock.tick()).toEqual({ timeUs: 5_000_000, ended: true })
    expect(clock.isPlaying()).toBe(false)

    // Pressing play at end restarts cleanly from 0.
    expect(clock.play()).toBe(true)
    expect(clock.getTimeUs()).toBe(0)
    expect(clock.stop()).toBe(0)
    expect(clock.isPlaying()).toBe(false)

    // Clamping & rational frame stepping
    expect(clampTimelineTimeUs(-10, 5_000_000)).toBe(0)
    expect(clampTimelineTimeUs(9_000_000, 5_000_000)).toBe(5_000_000)
    expect(
      stepTimelineFrameUs(100_000, 1, { fpsNumerator: 30000, fpsDenominator: 1001 }, 5_000_000)
    ).toBe(133_367)

    // Resync threshold helper avoids jitter while playing
    expect(shouldResyncMediaElement(2.0, 2.05, true)).toBe(false)
    expect(shouldResyncMediaElement(2.0, 2.25, true)).toBe(true)
    expect(shouldResyncMediaElement(2.0, 2.05, false)).toBe(true)
  })
})
