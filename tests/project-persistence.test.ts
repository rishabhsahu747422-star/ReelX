import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS, PROJECT_FILE_EXTENSION } from '../src/shared/project'
import { atomicWriteJson, sanitizeProjectFileName } from '../src/main/services/fileUtils'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { ProjectService } from '../src/main/services/projectService'

describe('Project persistence, atomic writes, and recent projects', () => {
  let tempDir: string
  let projectDir: string
  let recentStorePath: string

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m2-test-'))
    // Include spaces and Unicode characters to test Windows path robustness (SRS §10.1).
    projectDir = path.join(tempDir, 'My Videos — 編集')
    await fs.mkdir(projectDir, { recursive: true })
    recentStorePath = path.join(tempDir, 'app-data', 'recent-projects.json')
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('sanitizes unsafe Windows filenames and reserved device names', () => {
    expect(sanitizeProjectFileName('My:Video*Test?')).toBe(`My-Video-Test-${PROJECT_FILE_EXTENSION}`)
    expect(sanitizeProjectFileName('CON')).toBe(`CON-project${PROJECT_FILE_EXTENSION}`)
    expect(sanitizeProjectFileName('   ')).toBe(`Untitled Project${PROJECT_FILE_EXTENSION}`)
  })

  it('creates, saves, and reopens a real project document cleanly', async () => {
    const recentStore = new RecentProjectsStore(recentStorePath)
    const service = new ProjectService(recentStore)

    const created = await service.createProject({
      name: 'Demo Edit 2026',
      directory: projectDir,
      settings: {
        ...DEFAULT_PROJECT_SETTINGS,
        fpsNumerator: 30000,
        fpsDenominator: 1001
      }
    })

    expect(created.filePath.endsWith(PROJECT_FILE_EXTENSION)).toBe(true)
    const filesAfterCreate = await fs.readdir(projectDir)
    // No lingering atomic .tmp files.
    expect(filesAfterCreate.filter((name) => name.endsWith('.tmp'))).toHaveLength(0)

    const renamed = await service.saveProject({
      filePath: created.filePath,
      project: {
        ...created.project,
        name: 'Demo Edit Final'
      }
    })
    expect(renamed.project.name).toBe('Demo Edit Final')

    // Reopen using a brand-new service and store instance to simulate restart.
    const restartedStore = new RecentProjectsStore(recentStorePath)
    const restartedService = new ProjectService(restartedStore)

    const reopened = await restartedService.openProject(created.filePath)
    expect(reopened.project.id).toBe(created.project.id)
    expect(reopened.project.name).toBe('Demo Edit Final')
    expect(reopened.project.settings.fpsNumerator).toBe(30000)
    expect(reopened.project.settings.fpsDenominator).toBe(1001)

    const recent = await restartedService.listRecent()
    expect(recent).toHaveLength(1)
    expect(recent[0]?.name).toBe('Demo Edit Final')
    expect(recent[0]?.exists).toBe(true)
  })

  it('prevents overwriting an existing project file on create', async () => {
    const service = new ProjectService(new RecentProjectsStore(recentStorePath))
    await service.createProject({
      name: 'Unique Cut',
      directory: projectDir,
      settings: DEFAULT_PROJECT_SETTINGS
    })

    await expect(
      service.createProject({
        name: 'Unique Cut',
        directory: projectDir,
        settings: DEFAULT_PROJECT_SETTINGS
      })
    ).rejects.toMatchObject({ code: 'FILE_EXISTS' })
  })

  it('refuses to overwrite unrelated non-ReelX JSON files', async () => {
    const service = new ProjectService(new RecentProjectsStore(recentStorePath))
    const created = await service.createProject({
      name: 'Safe Save',
      directory: projectDir,
      settings: DEFAULT_PROJECT_SETTINGS
    })

    const unrelatedFile = path.join(projectDir, 'package.json')
    const originalContent = '{"name": "unrelated-app"}'
    await fs.writeFile(unrelatedFile, originalContent, 'utf8')

    await expect(
      service.saveProject({
        filePath: unrelatedFile,
        project: created.project
      })
    ).rejects.toMatchObject({ code: 'INVALID_PROJECT' })

    expect(await fs.readFile(unrelatedFile, 'utf8')).toBe(originalContent)
  })

  it('handles corrupted JSON, missing files, and future schema versions gracefully', async () => {
    const service = new ProjectService(new RecentProjectsStore(recentStorePath))

    const corruptPath = path.join(projectDir, `corrupt${PROJECT_FILE_EXTENSION}`)
    await fs.writeFile(corruptPath, '{ broken json', 'utf8')
    await expect(service.openProject(corruptPath)).rejects.toMatchObject({ code: 'INVALID_PROJECT' })

    const futurePath = path.join(projectDir, `future${PROJECT_FILE_EXTENSION}`)
    await fs.writeFile(futurePath, JSON.stringify({ schemaVersion: 42 }), 'utf8')
    await expect(service.openProject(futurePath)).rejects.toMatchObject({
      code: 'UNSUPPORTED_SCHEMA_VERSION'
    })

    await expect(
      service.openProject(path.join(projectDir, `missing${PROJECT_FILE_EXTENSION}`))
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' })
  })

  it('removes recent project entry without deleting the project file on disk', async () => {
    const service = new ProjectService(new RecentProjectsStore(recentStorePath))
    const created = await service.createProject({
      name: 'Keep On Disk',
      directory: projectDir,
      settings: DEFAULT_PROJECT_SETTINGS
    })

    const afterRemove = await service.removeRecent(created.filePath)
    expect(afterRemove).toHaveLength(0)

    // File must still exist on disk.
    const stat = await fs.stat(created.filePath)
    expect(stat.isFile()).toBe(true)
  })

  it('marks missing recent projects accurately after file removal', async () => {
    const service = new ProjectService(new RecentProjectsStore(recentStorePath))
    const created = await service.createProject({
      name: 'Moved Later',
      directory: projectDir,
      settings: DEFAULT_PROJECT_SETTINGS
    })

    await fs.unlink(created.filePath)
    const recent = await service.listRecent()
    expect(recent).toHaveLength(1)
    expect(recent[0]?.exists).toBe(false)
  })

  it('atomicWriteJson writes valid JSON without leaving temp files', async () => {
    const target = path.join(projectDir, 'atomic-check.json')
    await atomicWriteJson(target, { ok: true, count: 3 })
    const raw = await fs.readFile(target, 'utf8')
    expect(JSON.parse(raw)).toEqual({ ok: true, count: 3 })
    const files = await fs.readdir(projectDir)
    expect(files.filter((name) => name.endsWith('.tmp'))).toHaveLength(0)
  })
})
