import { spawn } from 'node:child_process'
import os from 'node:os'
import { app } from 'electron'
import type { SystemDiagnostics, ToolStatus } from '@shared/schemas'
import { APP_INFO } from '@shared/constants'
import { ELECTRON_SECURITY_PREFERENCES } from './security'
import { logger } from './logger'

const PROBE_TIMEOUT_MS = 4000

/**
 * Safely checks an external media CLI binary using spawn with an argument array
 * and no shell interpolation (SRS §8.2, NFR-007).
 */
export function probeMediaTool(name: 'ffmpeg' | 'ffprobe'): Promise<ToolStatus> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (result: ToolStatus): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(name, ['-version'], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.warn('diagnostics', `Failed to spawn ${name}`, { message })
      finish({ name, available: false, versionLine: null, error: message })
      return
    }

    const timer = setTimeout(() => {
      child.kill()
      finish({
        name,
        available: false,
        versionLine: null,
        error: `Timed out after ${PROBE_TIMEOUT_MS}ms while checking ${name}.`
      })
    }, PROBE_TIMEOUT_MS)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')

    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < 4096) stdout += chunk
    })

    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk
    })

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      const message =
        error.code === 'ENOENT'
          ? `${name} was not found on PATH.`
          : error.message
      finish({ name, available: false, versionLine: null, error: message })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const firstLine = `${stdout}\n${stderr}`
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0)

      if (code === 0 && firstLine) {
        finish({
          name,
          available: true,
          versionLine: firstLine,
          error: null
        })
      } else {
        finish({
          name,
          available: false,
          versionLine: null,
          error: firstLine || `${name} exited with code ${code ?? 'unknown'}.`
        })
      }
    })
  })
}

export async function collectSystemDiagnostics(): Promise<SystemDiagnostics> {
  const [ffmpeg, ffprobe] = await Promise.all([
    probeMediaTool('ffmpeg'),
    probeMediaTool('ffprobe')
  ])

  const diagnostics: SystemDiagnostics = {
    appName: APP_INFO.name,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    ffmpeg,
    ffprobe,
    security: {
      contextIsolation: ELECTRON_SECURITY_PREFERENCES.contextIsolation,
      nodeIntegration: ELECTRON_SECURITY_PREFERENCES.nodeIntegration,
      sandbox: ELECTRON_SECURITY_PREFERENCES.sandbox,
      cspEnabled: true
    },
    checkedAt: new Date().toISOString()
  }

  logger.info('diagnostics', 'Collected local diagnostics', {
    ffmpegAvailable: ffmpeg.available,
    ffprobeAvailable: ffprobe.available
  })

  return diagnostics
}
