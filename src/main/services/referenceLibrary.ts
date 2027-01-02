import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { median, REFERENCE_CATEGORIES, ReferenceMetricsSchema, type ReferenceCategory, type ReferenceMetrics, type ReferenceStatus } from '@shared/editorialKnowledge'
import { atomicWriteJson, IpcAppError } from './fileUtils'

const MAX_PER_CATEGORY = 8
const MAX_SECONDS = 120
const videoExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi'])
const RecordSchema = z.object({ relative: z.string().max(1024), size: z.number().nonnegative(), mtimeMs: z.number(), metrics: ReferenceMetricsSchema }).strict()
const IndexSchema = z.object({ version: z.literal(1), directory: z.string(), updatedAt: z.string(), records: z.array(RecordSchema).max(64) }).strict()
type IndexRecord = z.infer<typeof RecordSchema>
type Index = z.infer<typeof IndexSchema>
const progressDefaults = { running: false, processed: 0, total: 0, failed: 0, skipped: 0 }

export function defaultReferenceDirectory(platform: NodeJS.Platform, documents: string): string {
  return platform === 'win32' ? path.win32.join('E:\\', 'ReelX', 'AI-Knowledge') : path.join(documents, 'ReelX', 'AI-Knowledge')
}

function runTool(exe: string, args: string[], signal: AbortSignal, timeout: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Reference analysis cancelled.'))
    const child = spawn(exe, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal })
    let stdout = '', stderr = '', tooLarge = false
    const timer = setTimeout(() => { child.kill(); reject(new Error('Reference analysis timed out.')) }, timeout)
    child.stdout.on('data', b => { stdout += b.toString(); if (stdout.length > 1_000_000) { tooLarge = true; child.kill() } })
    child.stderr.on('data', b => { stderr += b.toString(); if (stderr.length > 1_000_000) { tooLarge = true; child.kill() } })
    child.once('error', e => { clearTimeout(timer); reject(e) })
    child.once('close', code => { clearTimeout(timer); if (code === 0 && !tooLarge) resolve({ stdout, stderr }); else reject(new Error('Could not analyze reference video.')) })
  })
}

/** Sparse scene-change detection, not a semantic or effects reconstruction. */
export async function analyzeReference(file: string, category: ReferenceCategory, signal: AbortSignal, executables = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }): Promise<ReferenceMetrics> {
  const { stdout } = await runTool(executables.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], signal, 20_000)
  const probe = z.object({ format: z.object({ duration: z.coerce.number().positive() }), streams: z.array(z.object({ codec_type: z.string(), width: z.number().optional(), height: z.number().optional() })) }).parse(JSON.parse(stdout))
  const video = probe.streams.find(s => s.codec_type === 'video')
  if (!video?.width || !video.height) throw new Error('No valid video stream.')
  const durationSec = Math.min(MAX_SECONDS, probe.format.duration)
  const { stderr } = await runTool(executables.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'info', '-threads', '2', '-filter_threads', '1', '-protocol_whitelist', 'file,pipe', '-t', String(durationSec), '-i', file, '-map', '0:v:0', '-an', '-vf', "fps=6,scale=320:-2,select='gt(scene,0.25)',showinfo", '-f', 'null', '-'], signal, 90_000)
  const cuts: number[] = []
  for (const match of stderr.matchAll(/pts_time:\s*(-?\d+(?:\.\d+)?)/g)) {
    const sec = Number(match[1])
    if (sec >= 0.25 && sec <= durationSec - 0.25 && sec - (cuts.at(-1) ?? 0) >= 0.25) cuts.push(sec)
  }
  const boundaries = [0, ...cuts, durationSec]
  const intervals = boundaries.slice(1).map((end, i) => end - boundaries[i]!)
  return ReferenceMetricsSchema.parse({ category, durationSec, cutCount: cuts.length, medianShotSec: Math.max(0.1, median(intervals)), width: video.width, height: video.height, hasAudio: probe.streams.some(s => s.codec_type === 'audio') })
}

export class ReferenceLibrary {
  private progress = { ...progressDefaults }
  private controller: AbortController | null = null
  constructor(private readonly dataDir: string, private readonly defaultDirectory: string, private readonly analyze = analyzeReference) {}
  private get settingsFile() { return path.join(this.dataDir, 'reference-settings.json') }
  private get indexFile() { return path.join(this.dataDir, 'reference-index.json') }
  private async directory(): Promise<string> {
    try {
      const s = z.object({ directory: z.string() }).parse(JSON.parse(await fs.readFile(this.settingsFile, 'utf8')))
      if (!path.isAbsolute(s.directory)) throw new Error('Invalid reference directory.')
      return path.normalize(s.directory)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return this.defaultDirectory
      throw e
    }
  }
  private async index(directory: string): Promise<Index | null> {
    try {
      if ((await fs.stat(this.indexFile)).size > 256_000) return null
      const parsed = IndexSchema.parse(JSON.parse(await fs.readFile(this.indexFile, 'utf8')))
      return parsed.directory === directory ? parsed : null
    } catch { return null }
  }
  private assertIdle() {
    if (this.controller) throw new IpcAppError('INVALID_PAYLOAD', 'Reference analysis is running. Cancel it before changing the library.')
  }
  async choose(directory: string) {
    this.assertIdle()
    if (!path.isAbsolute(directory) || !(await fs.stat(directory)).isDirectory()) throw new IpcAppError('INVALID_PATH', 'Choose a reference folder.')
    const real = await fs.realpath(directory)
    await fs.mkdir(this.dataDir, { recursive: true })
    await atomicWriteJson(this.settingsFile, { directory: real })
    this.progress = { ...progressDefaults }
    return this.status()
  }
  async initialize() {
    this.assertIdle()
    const directory = await this.directory()
    await fs.mkdir(directory, { recursive: true })
    // Only create our fixed category names; never follow category symlinks.
    for (const category of REFERENCE_CATEGORIES) {
      const folder = path.join(directory, category)
      await fs.mkdir(folder, { recursive: true })
      const st = await fs.lstat(folder)
      if (!st.isDirectory() || st.isSymbolicLink()) throw new IpcAppError('INVALID_PATH', 'Reference categories must be ordinary folders.')
    }
    return this.status()
  }
  private async currentRecords(directory: string, index: Index | null): Promise<IndexRecord[]> {
    const records: IndexRecord[] = []
    for (const record of index?.records ?? []) {
      const parts = record.relative.split('/')
      if (parts.length !== 2 || parts[0] !== record.metrics.category || !parts[1] || parts[1] === '.' || parts[1] === '..' || /[\\:]/.test(parts[1])) continue
      try {
        const folder = path.join(directory, parts[0])
        const folderStat = await fs.lstat(folder)
        const st = await fs.lstat(path.join(folder, parts[1]))
        if (folderStat.isDirectory() && !folderStat.isSymbolicLink() && st.isFile() && !st.isSymbolicLink() && st.size === record.size && st.mtimeMs === record.mtimeMs) records.push(record)
      } catch { /* removed or inaccessible */ }
    }
    return records
  }
  async metrics(): Promise<ReferenceMetrics[]> {
    try {
      const root = await this.directory()
      return (await this.currentRecords(root, await this.index(root))).map(r => r.metrics)
    } catch { return [] }
  }
  async status(): Promise<ReferenceStatus> {
    const directory = await this.directory()
    const index = await this.index(directory)
    const records = await this.currentRecords(directory, index)
    const counts = Object.fromEntries(REFERENCE_CATEGORIES.map(c => [c, records.filter(r => r.metrics.category === c).length])) as ReferenceStatus['counts']
    const initialized = (await Promise.all(REFERENCE_CATEGORIES.map(c => fs.lstat(path.join(directory, c)).then(s => s.isDirectory() && !s.isSymbolicLink()).catch(() => false)))).every(Boolean)
    return { directory, initialized, counts, indexed: records.length, updatedAt: index?.updatedAt ?? null, ...this.progress }
  }
  cancel(): boolean { if (!this.controller) return false; this.controller.abort(); return true }
  async refresh(): Promise<ReferenceStatus> {
    this.assertIdle()
    const controller = new AbortController()
    this.controller = controller
    this.progress = { ...progressDefaults, running: true }
    try {
      const directory = await this.directory()
      if (!(await this.status()).initialized) throw new IpcAppError('INVALID_PATH', 'Initialize the reference library first.')
      const previous = await this.currentRecords(directory, await this.index(directory))
      const cached = new Map(previous.map(r => [r.relative, r]))
      const inputs: { file: string; relative: string; category: ReferenceCategory }[] = []
      for (const category of REFERENCE_CATEGORIES) {
        const folder = path.join(directory, category)
        const entries = (await fs.readdir(folder, { withFileTypes: true })).filter(ent => ent.isFile() && !ent.isSymbolicLink() && videoExtensions.has(path.extname(ent.name).toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))
        this.progress.skipped += Math.max(0, entries.length - MAX_PER_CATEGORY)
        for (const ent of entries.slice(0, MAX_PER_CATEGORY)) inputs.push({ file: path.join(folder, ent.name), relative: category + '/' + ent.name, category })
      }
      this.progress.total = inputs.length
      const records: IndexRecord[] = []
      for (const input of inputs) {
        if (controller.signal.aborted) break
        try {
          const st = await fs.lstat(input.file)
          if (!st.isFile() || st.isSymbolicLink()) throw new Error('Invalid reference file.')
          const old = cached.get(input.relative)
          if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) records.push(old)
          else {
            const metrics = await this.analyze(input.file, input.category, controller.signal)
            const after = await fs.lstat(input.file)
            if (st.size !== after.size || st.mtimeMs !== after.mtimeMs || !after.isFile() || after.isSymbolicLink()) throw new Error('Reference changed during analysis.')
            records.push({ relative: input.relative, size: st.size, mtimeMs: st.mtimeMs, metrics })
          }
        } catch { if (!controller.signal.aborted) this.progress.failed++ }
        this.progress.processed++
      }
      if (!controller.signal.aborted) {
        await fs.mkdir(this.dataDir, { recursive: true })
        await atomicWriteJson(this.indexFile, IndexSchema.parse({ version: 1, directory, updatedAt: new Date().toISOString(), records }))
      }
    } finally {
      this.controller = null
      this.progress.running = false
    }
    return this.status()
  }
}
