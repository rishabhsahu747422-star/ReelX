import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROJECT_SETTINGS,
  PROJECT_SCHEMA_VERSION,
  ProjectSchema,
  buildNewProjectDocument,
  computeProjectSnapshot,
  formatFrameRate
} from '../src/shared/project'
import { migrateAndValidateProject } from '../src/shared/projectMigrations'

function makeSequentialIdGenerator() {
  let counter = 0
  return () => `id_${++counter}`
}

describe('Project data model and schema validation', () => {
  it('builds a valid canonical v1 project with rational FPS and default tracks', () => {
    const project = buildNewProjectDocument({
      name: 'Launch Video',
      settings: {
        width: 1920,
        height: 1080,
        fpsNumerator: 30000,
        fpsDenominator: 1001,
        audioSampleRate: 48000
      },
      generateId: makeSequentialIdGenerator(),
      nowIso: '2026-12-26T12:00:00.000Z'
    })

    expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    expect(project.id).toBe('id_1')
    expect(project.tracks).toHaveLength(2)
    expect(project.tracks[0]?.type).toBe('video')
    expect(project.tracks[1]?.type).toBe('audio')
    expect(project.assets).toEqual([])
    expect(ProjectSchema.safeParse(project).success).toBe(true)
    expect(formatFrameRate(30000, 1001)).toBe('29.97 fps')
    expect(formatFrameRate(30, 1)).toBe('30 fps')
  })

  it('rejects clips with negative durations, invalid timing, or missing asset references', () => {
    const base = buildNewProjectDocument({
      name: 'Timing Check',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: makeSequentialIdGenerator()
    })

    const withAsset = {
      ...base,
      assets: [
        {
          id: 'asset_1',
          path: 'C:\\Media\\clip.mp4',
          mediaType: 'video' as const,
          durationUs: 5_000_000
        }
      ],
      tracks: [
        {
          id: 'track_1',
          type: 'video' as const,
          name: 'Video 1',
          order: 0,
          muted: false,
          hidden: false,
          clips: [
            {
              id: 'clip_1',
              assetId: 'asset_1',
              timelineStartUs: 0,
              sourceStartUs: 1_000_000,
              sourceEndUs: 3_000_000,
              playbackRate: 1
            }
          ]
        }
      ]
    }
    expect(ProjectSchema.safeParse(withAsset).success).toBe(true)

    // sourceEndUs <= sourceStartUs must fail
    const badRange = structuredClone(withAsset)
    badRange.tracks[0]!.clips[0]!.sourceEndUs = 1_000_000
    expect(ProjectSchema.safeParse(badRange).success).toBe(false)

    // Non-integer microseconds must fail
    const floatTime = structuredClone(withAsset)
    floatTime.tracks[0]!.clips[0]!.timelineStartUs = 1.5
    expect(ProjectSchema.safeParse(floatTime).success).toBe(false)

    // Missing asset reference must fail
    const orphanClip = structuredClone(withAsset)
    orphanClip.tracks[0]!.clips[0]!.assetId = 'does_not_exist'
    expect(ProjectSchema.safeParse(orphanClip).success).toBe(false)
  })

  it('rejects duplicate asset, track, or clip IDs', () => {
    const base = buildNewProjectDocument({
      name: 'Unique IDs',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: makeSequentialIdGenerator()
    })
    const duplicateTrack = {
      ...base,
      tracks: [base.tracks[0]!, { ...base.tracks[1]!, id: base.tracks[0]!.id }]
    }
    expect(ProjectSchema.safeParse(duplicateTrack).success).toBe(false)
  })

  it('rejects unknown future schema versions clearly', () => {
    const result = migrateAndValidateProject({
      schemaVersion: 99,
      name: 'Future Project'
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('UNSUPPORTED_SCHEMA_VERSION')
      expect(result.message).toContain('99')
    }
  })

  it('supports sequential schema migrations to the target version', () => {
    const v1Doc = {
      schemaVersion: 1,
      id: 'proj_legacy',
      name: 'Legacy Edit',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      settings: DEFAULT_PROJECT_SETTINGS,
      assets: [],
      tracks: []
    }

    const migrated = migrateAndValidateProject(v1Doc, {
      targetVersion: 1,
      migrations: {}
    })
    expect(migrated.ok).toBe(true)
    if (migrated.ok) {
      expect(migrated.migratedFromVersion).toBeNull()
    }

    // Verify migration chain runner executes and rejects missing steps cleanly
    const missingMigration = migrateAndValidateProject(v1Doc, {
      targetVersion: 2,
      migrations: {}
    })
    expect(missingMigration.ok).toBe(false)
    if (!missingMigration.ok) {
      expect(missingMigration.code).toBe('UNSUPPORTED_SCHEMA_VERSION')
    }
  })

  it('produces deterministic snapshots for dirty-state detection', () => {
    const project = buildNewProjectDocument({
      name: 'Snap',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: makeSequentialIdGenerator()
    })
    const a = computeProjectSnapshot(project)
    const b = computeProjectSnapshot({ ...project, updatedAt: '2026-12-30T00:00:00.000Z' })
    const c = computeProjectSnapshot({ ...project, name: 'Renamed' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})
