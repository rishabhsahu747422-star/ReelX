import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS, ProjectSchema } from '@shared/project'
import { CreateAutomaticProjectRequestSchema } from '@shared/schemas'
import { MODE_DETAILS, STUDIO_MODES } from '@shared/studioModes'
import { ProjectService } from '../src/main/services/projectService'
import { ProjectStorageStore, defaultProjectDirectory } from '../src/main/services/projectStorageStore'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'

describe('Automatic project creation and persistent storage preferences', () => {
  let temp: string
  let defaultDir: string
  let preferencePath: string
  let recentPath: string
  let store: ProjectStorageStore
  let service: ProjectService

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-auto-project-'))
    defaultDir = path.join(temp, 'E Drive', 'ReelX', 'Projects')
    preferencePath = path.join(temp, 'userData', 'project-storage.json')
    recentPath = path.join(temp, 'userData', 'recent-projects.json')
    store = new ProjectStorageStore(preferencePath, defaultDir)
    service = new ProjectService(new RecentProjectsStore(recentPath), { storageStore: store })
  })

  afterEach(async () => fs.rm(temp, { recursive: true, force: true }))

  it('uses the requested E drive on Windows and Documents on other platforms', () => {
    expect(defaultProjectDirectory('win32', 'C:\\Users\\Rishabh\\Documents')).toBe('E:\\ReelX\\Projects')
    expect(defaultProjectDirectory('linux', '/home/test/Documents')).toBe(path.join('/home/test/Documents', 'ReelX', 'Projects'))
  })

  it('does not ask for a name or location and creates all four modes and plain new project', async () => {
    expect(await store.get()).toEqual({ directory: defaultDir, defaultDirectory: defaultDir })
    const created = []
    for (const mode of STUDIO_MODES) {
      const result = await service.createAutomaticProject({ mode })
      expect(result.project.name.startsWith(MODE_DETAILS[mode].title)).toBe(true)
      expect(result.project.settings).toEqual(DEFAULT_PROJECT_SETTINGS)
      expect(path.dirname(path.dirname(result.filePath))).toBe(defaultDir)
      expect(ProjectSchema.parse(JSON.parse(await fs.readFile(result.filePath, 'utf8'))).id).toBe(result.project.id)
      created.push(result)
    }
    const blank = await service.createAutomaticProject({})
    expect(blank.project.name.startsWith('Project ')).toBe(true)
    created.push(blank)
    expect(new Set(created.map(p => p.filePath)).size).toBe(5)
    expect(new Set(created.map(p => p.project.id)).size).toBe(5)
    expect((await service.listRecent()).filter(p => p.exists)).toHaveLength(5)
    expect(service.isDirty()).toBe(false)
    expect(service.isSaving()).toBe(false)
  })

  it('persists chosen folder across restarts, applies only to future projects, and resets', async () => {
    const existing = await service.createAutomaticProject({ mode: 'quick' })
    const previousContents = await fs.readFile(existing.filePath, 'utf8')
    const customDir = path.join(temp, 'My custom projects 編集')
    await fs.mkdir(customDir)
    await store.choose(customDir)
    const restartedStorage = new ProjectStorageStore(preferencePath, defaultDir)
    const restarted = new ProjectService(new RecentProjectsStore(recentPath), { storageStore: restartedStorage })
    expect((await restarted.getStorageSettings()).directory).toBe(customDir)
    const next = await restarted.createAutomaticProject({ mode: 'creative' })
    expect(path.dirname(path.dirname(next.filePath))).toBe(customDir)
    expect(await fs.readFile(existing.filePath, 'utf8')).toBe(previousContents)
    await restarted.resetStorageDirectory()
    const resetStore = new ProjectStorageStore(preferencePath, defaultDir)
    expect((await resetStore.get()).directory).toBe(defaultDir)
  })

  it('fails visibly without falling back to another drive or touching existing files', async () => {
    const blocked = path.join(temp, 'not-a-directory')
    await fs.writeFile(blocked, 'preserve me')
    const broken = new ProjectStorageStore(preferencePath, path.join(blocked, 'Projects'))
    const svc = new ProjectService(new RecentProjectsStore(recentPath), { storageStore: broken })
    await expect(svc.createAutomaticProject({ mode: 'auto' })).rejects.toThrow('Settings → Project storage')
    expect(await fs.readFile(blocked, 'utf8')).toBe('preserve me')
    expect(await svc.listRecent()).toEqual([])
    expect(svc.isSaving()).toBe(false)
  })

  it('rejects double clicks while a project is being created', async () => {
    const first = service.createAutomaticProject({ mode: 'auto' })
    expect(service.isSaving()).toBe(true)
    await expect(service.createAutomaticProject({ mode: 'auto' })).rejects.toThrow('already being created')
    await first
    const second = await service.createAutomaticProject({ mode: 'auto' })
    expect(second.project.name.startsWith('Auto Detect')).toBe(true)
    expect((await service.listRecent())).toHaveLength(2)
  })

  it('allows only valid workflow modes and no arbitrary storage overrides through creation IPC', () => {
    expect(CreateAutomaticProjectRequestSchema.safeParse({}).success).toBe(true)
    for (const mode of STUDIO_MODES) expect(CreateAutomaticProjectRequestSchema.safeParse({ mode }).success).toBe(true)
    expect(CreateAutomaticProjectRequestSchema.safeParse({ mode: 'invalid' }).success).toBe(false)
    expect(CreateAutomaticProjectRequestSchema.safeParse({ directory: 'arbitrary' }).success).toBe(false)
  })

  it('can recover corrupt persisted preferences only through an explicit reset or folder change', async () => {
    await fs.mkdir(path.dirname(preferencePath), { recursive: true })
    await fs.writeFile(preferencePath, '{broken')
    await expect(store.get()).rejects.toThrow('Settings → Project storage')
    await store.reset()
    expect((await store.get()).directory).toBe(defaultDir)
  })
})
