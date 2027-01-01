import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS, buildNewProjectDocument } from '../src/shared/project'
import { addClipToTrack, addTrack, splitClipAtPlayhead } from '../src/shared/timeline'
import { MAX_TIMELINE_HISTORY, useProjectStore } from '../src/renderer/src/store/projectStore'

describe('useProjectStore unsaved-changes and asset state management', () => {
  beforeEach(() => {
    useProjectStore.getState().clearActiveProject()
    useProjectStore.getState().setRecentProjects([])
  })

  it('tracks dirty state accurately across edits and reverts', () => {
    const project = buildNewProjectDocument({
      name: 'Original Name',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: (() => {
        let i = 0
        return () => `s_${++i}`
      })()
    })

    useProjectStore.getState().setLoadedProject(project, 'C:\\Projects\\orig.reelx.json')
    expect(useProjectStore.getState().isDirty).toBe(false)

    // Editing name marks project dirty.
    useProjectStore.getState().updateProjectName('Edited Name')
    expect(useProjectStore.getState().isDirty).toBe(true)

    // Reverting name clears dirty flag automatically via snapshot comparison.
    useProjectStore.getState().updateProjectName('Original Name')
    expect(useProjectStore.getState().isDirty).toBe(false)

    // Updating settings marks dirty; markSaved clears dirty.
    useProjectStore.getState().updateProjectSettings({
      ...DEFAULT_PROJECT_SETTINGS,
      width: 1280,
      height: 720
    })
    expect(useProjectStore.getState().isDirty).toBe(true)

    const updated = useProjectStore.getState().activeProject!
    useProjectStore.getState().markSaved(updated, 'C:\\Projects\\orig.reelx.json', 'Saved')
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(useProjectStore.getState().notice).toBe('Saved')
  })

  it('keeps unsaved caption changes dirty even after unrelated edits are reverted', () => {
    const project = buildNewProjectDocument({
      name: 'Caption project', settings: DEFAULT_PROJECT_SETTINGS,
      generateId: (() => { let i = 0; return () => `caption_${++i}` })()
    })
    const store = useProjectStore.getState()
    store.setLoadedProject(project, 'captions.reelx.json')
    store.setTextOverlays([{
      id: 'caption_1', clipId: null, kind: 'caption', text: 'Hello',
      startUs: 0, endUs: 1_000_000, fontFamily: 'Arial', fontSize: 42,
      positionX: 0.5, positionY: 0.8, alignment: 'center', colorHex: '#FFFFFF',
      backgroundHex: '#000000', backgroundOpacity: 0.4, fadeInUs: 0, fadeOutUs: 0, enabled: true
    }], false)
    expect(useProjectStore.getState().isDirty).toBe(true)
    store.updateProjectName('Changed')
    store.updateProjectName(project.name)
    expect(useProjectStore.getState().isDirty).toBe(true)
    store.markOverlaysSaved(useProjectStore.getState().textOverlays)
    expect(useProjectStore.getState().isDirty).toBe(false)
  })

  it('prevents duplicate imports and protects referenced assets during removal', () => {
    const project = buildNewProjectDocument({
      name: 'Media Project',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: (() => {
        let i = 0
        return () => `m_${++i}`
      })()
    })

    useProjectStore.getState().setLoadedProject(project, 'C:\\Projects\\media.reelx.json')

    const firstImport = useProjectStore.getState().addAssets([
      {
        id: 'asset_1',
        path: 'C:\\Clips\\Intro.mp4',
        mediaType: 'video',
        durationUs: 2_500_000,
        width: 1920,
        height: 1080
      }
    ])
    expect(firstImport.added).toHaveLength(1)
    expect(firstImport.skippedDuplicates).toBe(0)
    expect(useProjectStore.getState().isDirty).toBe(true)

    // Duplicate import differing only in slash/case on Windows must be skipped.
    const dupImport = useProjectStore.getState().addAssets([
      {
        id: 'asset_2',
        path: 'c:/clips/intro.mp4',
        mediaType: 'video',
        durationUs: 2_500_000
      }
    ])
    expect(dupImport.added).toHaveLength(0)
    expect(dupImport.skippedDuplicates).toBe(1)

    // Removal succeeds when asset is unreferenced.
    const removed = useProjectStore.getState().removeAsset('asset_1')
    expect(removed.ok).toBe(true)
    expect(useProjectStore.getState().activeProject?.assets).toHaveLength(0)
    expect(useProjectStore.getState().isDirty).toBe(false)

    // Removal must fail if referenced by a timeline clip.
    const withRef = {
      ...project,
      assets: [
        {
          id: 'asset_ref',
          path: 'C:\\Clips\\Used.mp4',
          mediaType: 'video' as const,
          durationUs: 5_000_000
        }
      ],
      tracks: [
        {
          ...project.tracks[0]!,
          clips: [
            {
              id: 'clip_1',
              assetId: 'asset_ref',
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 2_000_000,
              playbackRate: 1
            }
          ]
        }
      ]
    }
    useProjectStore.getState().setLoadedProject(withRef, 'C:\\Projects\\ref.reelx.json')
    const blocked = useProjectStore.getState().removeAsset('asset_ref')
    expect(blocked.ok).toBe(false)
  })

  it('supports bounded timeline undo/redo, deduplicates no-ops, and tracks dirty state', () => {
    let idCounter = 0
    const gen = () => `h_${++idCounter}`

    const project = buildNewProjectDocument({
      name: 'History Test',
      settings: {
        ...DEFAULT_PROJECT_SETTINGS,
        fpsNumerator: 24000,
        fpsDenominator: 1001
      },
      generateId: gen
    })

    const withAsset = {
      ...project,
      assets: [
        {
          id: 'asset_v1',
          path: 'C:\\Clips\\scene1.mp4',
          mediaType: 'video' as const,
          durationUs: 10_000_000,
          width: 1920,
          height: 1080
        }
      ]
    }

    useProjectStore.getState().setLoadedProject(withAsset, 'C:\\Projects\\hist.reelx.json')
    expect(useProjectStore.getState().isDirty).toBe(false)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    // No-op commit must not add history.
    useProjectStore.getState().commitTracks(withAsset.tracks)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)

    const added = addClipToTrack({
      tracks: withAsset.tracks,
      asset: withAsset.assets[0]!,
      trackId: withAsset.tracks[0]!.id,
      timelineStartUs: 0,
      generateId: gen
    })
    expect(added.ok).toBe(true)
    if (!added.ok || !added.createdClipId) return

    useProjectStore.getState().commitTracks(added.tracks)
    expect(useProjectStore.getState().isDirty).toBe(true)
    expect(useProjectStore.getState().undoStack).toHaveLength(1)

    const split = splitClipAtPlayhead({
      tracks: useProjectStore.getState().activeProject!.tracks,
      clipId: added.createdClipId,
      splitTimeUs: 4_000_000,
      generateId: gen
    })
    expect(split.ok).toBe(true)
    if (!split.ok) return
    useProjectStore.getState().commitTracks(split.tracks)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(2)

    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(1)

    // Undo back to saved snapshot clears dirty state automatically.
    expect(useProjectStore.getState().undoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(0)
    expect(useProjectStore.getState().isDirty).toBe(false)

    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().redoTracks()).toBe(true)
    expect(useProjectStore.getState().activeProject?.tracks[0]?.clips).toHaveLength(2)
    expect(useProjectStore.getState().isDirty).toBe(true)

    for (let i = 0; i < MAX_TIMELINE_HISTORY + 15; i += 1) {
      const next = addTrack(useProjectStore.getState().activeProject!.tracks, {
        id: `extra_${i}`,
        type: 'video',
        name: `Track ${i}`
      })
      useProjectStore.getState().commitTracks(next)
    }
    expect(useProjectStore.getState().undoStack.length).toBeLessThanOrEqual(MAX_TIMELINE_HISTORY)
  })

  it('relinks missing media in place without breaking timeline clip references', () => {
    const project = buildNewProjectDocument({
      name: 'Relink Test',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: (() => {
        let i = 0
        return () => `r_${++i}`
      })()
    })

    const withClips = {
      ...project,
      assets: [
        {
          id: 'asset_missing',
          path: 'C:\\Old\\clip.mp4',
          mediaType: 'video' as const,
          durationUs: 5_000_000,
          width: 1920,
          height: 1080
        },
        {
          id: 'asset_other',
          path: 'C:\\Existing\\other.mp4',
          mediaType: 'video' as const,
          durationUs: 3_000_000,
          width: 1280,
          height: 720
        }
      ],
      tracks: [
        {
          ...project.tracks[0]!,
          clips: [
            {
              id: 'clip_keep',
              assetId: 'asset_missing',
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 2_000_000,
              playbackRate: 1
            }
          ]
        }
      ]
    }

    useProjectStore.getState().setLoadedProject(withClips, 'C:\\Projects\\relink.reelx.json')
    expect(useProjectStore.getState().isDirty).toBe(false)

    // Reject media type mismatch
    const mismatch = useProjectStore.getState().relinkAsset({
      id: 'asset_missing',
      path: 'C:\\New\\sound.wav',
      mediaType: 'audio',
      durationUs: 5_000_000
    })
    expect(mismatch.ok).toBe(false)

    // Reject duplicate path owned by another asset (case-insensitive on Windows)
    const duplicate = useProjectStore.getState().relinkAsset({
      id: 'asset_missing',
      path: 'c:/existing/other.mp4',
      mediaType: 'video',
      durationUs: 3_000_000
    })
    expect(duplicate.ok).toBe(false)

    // Accept valid replacement preserving asset.id and clip reference
    const ok = useProjectStore.getState().relinkAsset({
      id: 'asset_missing',
      path: 'D:\\Relocated\\clip.mp4',
      mediaType: 'video',
      durationUs: 6_000_000,
      width: 1920,
      height: 1080
    })
    expect(ok.ok).toBe(true)
    const updated = useProjectStore.getState().activeProject!
    expect(updated.assets[0]?.path).toBe('D:\\Relocated\\clip.mp4')
    expect(updated.tracks[0]?.clips[0]?.assetId).toBe('asset_missing')
    expect(useProjectStore.getState().isDirty).toBe(true)
  })
})
