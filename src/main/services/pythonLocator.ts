import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface PythonCandidate {
  command: string
  prefixArgs: string[]
  executable: string
  version: string
}

const PROBE_TIMEOUT_MS = 4000

function probePythonCandidate(
  command: string,
  prefixArgs: string[]
): Promise<PythonCandidate | null> {
  return new Promise((resolve) => {
    let stdout = ''
    let settled = false

    const finish = (value: PythonCandidate | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(
        command,
        [
          ...prefixArgs,
          '-c',
          'import json, sys; print(json.dumps({"exe": sys.executable, "major": sys.version_info[0], "minor": sys.version_info[1], "micro": sys.version_info[2]}))'
        ],
        {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore']
        }
      )
    } catch {
      finish(null)
      return
    }

    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, PROBE_TIMEOUT_MS)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < 2048) stdout += chunk
    })

    child.on('error', () => {
      clearTimeout(timer)
      finish(null)
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        finish(null)
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          exe?: unknown
          major?: unknown
          minor?: unknown
          micro?: unknown
        }
        if (
          typeof parsed.exe === 'string' &&
          typeof parsed.major === 'number' &&
          typeof parsed.minor === 'number' &&
          typeof parsed.micro === 'number' &&
          parsed.major === 3 &&
          parsed.minor >= 12
        ) {
          finish({
            command,
            prefixArgs,
            executable: parsed.exe,
            version: `${parsed.major}.${parsed.minor}.${parsed.micro}`
          })
          return
        }
      } catch {
        // Ignore unparseable probe output.
      }
      finish(null)
    })
  })
}

/**
 * Resolves a local Python 3.12+ interpreter safely without shell interpolation.
 * Prefers Python 3.12 explicitly on Windows when newer Python versions coexist (e.g., 3.14 via py launcher).
 */
export async function locatePython312(overrideCommand?: string): Promise<PythonCandidate | null> {
  const candidates: Array<{ command: string; prefixArgs: string[] }> = []

  if (overrideCommand?.trim()) {
    candidates.push({ command: overrideCommand.trim(), prefixArgs: [] })
  }

  if (process.platform === 'win32') {
    candidates.push({ command: 'py', prefixArgs: ['-3.12'] })
    candidates.push({ command: 'python', prefixArgs: [] })
    candidates.push({ command: 'py', prefixArgs: ['-3'] })
  } else {
    candidates.push({ command: 'python3.12', prefixArgs: [] })
    candidates.push({ command: 'python3', prefixArgs: [] })
    candidates.push({ command: 'python', prefixArgs: [] })
  }

  for (const candidate of candidates) {
    const found = await probePythonCandidate(candidate.command, candidate.prefixArgs)
    if (found) return found
  }
  return null
}

/**
 * Resolves the `python` root directory containing `reelx_worker/` in both dev and packaged builds.
 */
export function resolveWorkerPythonPath(options?: {
  isPackaged?: boolean
  resourcesPath?: string
  cwd?: string
}): string {
  const isPackaged = options?.isPackaged ?? false
  const cwd = options?.cwd ?? process.cwd()

  if (isPackaged && options?.resourcesPath) {
    const packagedDir = path.join(options.resourcesPath, 'python')
    if (existsSync(path.join(packagedDir, 'reelx_worker', 'main.py'))) {
      return packagedDir
    }
  }

  return path.join(cwd, 'python')
}
