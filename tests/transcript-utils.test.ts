import { describe, expect, it } from 'vitest'
import {
  TranscriptionConfigSchema,
  WHISPER_MODEL_CATALOG,
  type TranscriptSegment
} from '../src/shared/analysis'
import {
  DeleteWhisperModelRequestSchema,
  DownloadWhisperModelRequestSchema,
  ListAudioStreamsRequestSchema
} from '../src/shared/schemas'
import {
  formatTranscriptTimestamp,
  mergeChunkSegments,
  searchTranscriptSegments,
  validateTranscriptSegments
} from '../src/shared/transcript'

describe('M11 transcript search, timestamp formatting, chunk merging, and IPC validation', () => {
  const sampleSegments: TranscriptSegment[] = [
    {
      segmentId: 'seg_00001',
      index: 0,
      startUs: 0,
      endUs: 2_500_000,
      text: 'Welcome to ReelX local video editor.',
      language: 'en'
    },
    {
      segmentId: 'seg_00002',
      index: 1,
      startUs: 2_600_000,
      endUs: 5_000_000,
      text: 'Namaste, aaj hum video editing seekhenge.',
      language: 'hi'
    },
    {
      segmentId: 'seg_00003',
      index: 2,
      startUs: 5_100_000,
      endUs: 8_000_000,
      text: 'ReelX processes full duration without arbitrary caps.',
      language: 'en'
    }
  ]

  it('searches words and phrases case-insensitively and returns exact hit ranges', () => {
    const res = searchTranscriptSegments(sampleSegments, 'reelx')
    expect(res.totalHits).toBe(2)
    expect(Array.from(res.matchedIds)).toEqual(['seg_00001', 'seg_00003'])
    expect(res.matches[0]?.ranges[0]).toEqual({ start: 11, end: 16 })

    const phrase = searchTranscriptSegments(sampleSegments, 'video editing')
    expect(phrase.totalHits).toBe(1)
    expect(Array.from(phrase.matchedIds)).toEqual(['seg_00002'])

    const empty = searchTranscriptSegments(sampleSegments, '   ')
    expect(empty.totalHits).toBe(0)
  })

  it('formats microsecond timestamps cleanly for sub-hour and multi-hour durations', () => {
    expect(formatTranscriptTimestamp(0)).toBe('00:00.000')
    expect(formatTranscriptTimestamp(65_432_000)).toBe('01:05.432')
    expect(formatTranscriptTimestamp(3_661_005_000)).toBe('01:01:01.005')
  })

  it('deduplicates overlapping boundary segments without dropping distinct dialogue', () => {
    const existing: TranscriptSegment[] = [
      {
        segmentId: 'a',
        index: 0,
        startUs: 595_000_000,
        endUs: 601_000_000,
        text: 'This is the boundary sentence.',
        language: 'en'
      }
    ]
    const incoming: TranscriptSegment[] = [
      {
        segmentId: 'b',
        index: 0,
        startUs: 599_500_000,
        endUs: 601_200_000,
        text: 'this is the boundary sentence',
        language: 'en'
      },
      {
        segmentId: 'c',
        index: 1,
        startUs: 601_500_000,
        endUs: 604_000_000,
        text: 'Next unique sentence continues here.',
        language: 'en'
      }
    ]

    const merged = mergeChunkSegments(existing, incoming, 600_000_000)
    expect(merged).toHaveLength(2)
    expect(merged[1]?.text).toBe('Next unique sentence continues here.')
  })

  it('validates transcript segment ordering, bounds, and M11 schemas strictly', () => {
    expect(validateTranscriptSegments(sampleSegments, 8_000_000).valid).toBe(true)
    expect(
      validateTranscriptSegments(
        [sampleSegments[1]!, sampleSegments[0]!],
        8_000_000
      ).valid
    ).toBe(false)
    expect(
      validateTranscriptSegments(
        [
          {
            segmentId: 'bad',
            index: 0,
            startUs: 3_000_000,
            endUs: 3_000_000,
            text: 'zero length',
            language: 'en'
          }
        ],
        8_000_000
      ).valid
    ).toBe(false)

    expect(Object.keys(WHISPER_MODEL_CATALOG)).toEqual(['tiny', 'base', 'small', 'medium'])
    expect(TranscriptionConfigSchema.safeParse({}).success).toBe(true)
    expect(TranscriptionConfigSchema.safeParse({ modelSize: 'xlarge' }).success).toBe(false)
    expect(DownloadWhisperModelRequestSchema.safeParse({ modelSize: 'tiny' }).success).toBe(true)
    expect(DeleteWhisperModelRequestSchema.safeParse({ modelSize: 'small' }).success).toBe(true)
    expect(ListAudioStreamsRequestSchema.safeParse({ filePath: 'C:\\bad\0.mp4' }).success).toBe(false)
  })
})
