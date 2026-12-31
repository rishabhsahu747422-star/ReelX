import { spawn, type ChildProcess } from 'node:child_process'
import { nanoid } from 'nanoid'
import {
  ANALYSIS_PROTOCOL_VERSION,
  MAX_ANALYSIS_JSONL_LINE_BYTES,
  WorkerCapabilitiesSchema,
  WorkerIncomingMessageSchema,
  type AnalysisMediaType,
  type AnalysisType,
  type WorkerCapabilities,
  type WorkerDeviceInfo,
  type WorkerLifecycleState,
  type WorkerStatus
} from '@shared/analysis'
import { IpcAppError } from './fileUtils'
import { logger } from './logger'
import { locatePython312, resolveWorkerPythonPath } from './pythonLocator'

const DEFAULT_STARTUP_TIMEOUT_MS = 8_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000 // 10 min safety bound for real media jobs
const SHUTDOWN_GRACE_MS = 1_500
const RESTART_COOLDOWN_MS = 1_000

export interface WorkerProgressEvent {
  requestId: string
  stage: string
  percent: number
  message?: string
  processedUnits?: number
  totalUnits?: number
  currentTimeUs?: number
  keyframesExtracted?: number
}

interface PendingRequest {
  id: string
  op: string
  timer: ReturnType<typeof setTimeout> | null
  idleTimer: ReturnType<typeof setTimeout> | null
  idleTimeoutMs: number | null
  onProgress?: (event: WorkerProgressEvent) => void
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export class WorkerProtocolError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(code: string, message: string, retryable = false) {
    super(message)
    this.name = 'WorkerProtocolError'
    this.code = code
    this.retryable = retryable
  }
}

function forceKillTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => undefined)
    } else {
      process.kill(pid, 'SIGKILL')
    }
  } catch {
    // Process already exited.
  }
}

export interface WorkerServiceOptions {
  pythonCommand?: string
  pythonArgs?: string[]
  workerPythonPath?: string
  isPackaged?: boolean
  resourcesPath?: string
  startupTimeoutMs?: number
  onStatusChanged?: (status: WorkerStatus) => void
}

/**
 * Controls the lifecycle of ReelX's dedicated local Python analysis worker.
 *
 * Design guarantees:
 * - Lazy start: never spawned until explicitly probed or an analysis job executes.
 * - Strict JSONL v1 protocol over stdin/stdout (no local HTTP server).
 * - spawn() with argument arrays and shell: false.
 * - Graceful shutdown, crash detection, restart cooldown, and full child cleanup.
 */
export class WorkerService {
  private readonly options: WorkerServiceOptions
  private child: ChildProcess | null = null
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private startPromise: Promise<void> | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private pending = new Map<string, PendingRequest>()
  private stopping = false
  private lastCrashAtMs = 0

  private state: WorkerLifecycleState = 'stopped'
  private pythonExecutable: string | null = null
  private pythonVersion: string | null = null
  private protocolVersion: number | null = null
  private pid: number | null = null
  private restartCount = 0
  private lastError: string | null = null
  private deviceInfo: WorkerDeviceInfo | null = null
  private capabilities: WorkerCapabilities | null = null
  private updatedAt = new Date().toISOString()

  constructor(options: WorkerServiceOptions = {}) {
    this.options = options
  }

  getStatus(): WorkerStatus {
    return {
      state: this.state,
      pythonExecutable: this.pythonExecutable,
      pythonVersion: this.pythonVersion,
      protocolVersion: this.protocolVersion,
      pid: this.pid,
      restartCount: this.restartCount,
      lastError: this.lastError,
      deviceInfo: this.deviceInfo,
      capabilities: this.capabilities,
      activeOperations: this.pending.size,
      updatedAt: this.updatedAt
    }
  }

  private setState(next: WorkerLifecycleState, error: string | null = this.lastError): void {
    this.state = next
    this.lastError = error
    this.updatedAt = new Date().toISOString()
    this.options.onStatusChanged?.(this.getStatus())
  }

  private emitStatus(): void {
    this.updatedAt = new Date().toISOString()
    this.options.onStatusChanged?.(this.getStatus())
  }

  private clearPendingTimers(req: PendingRequest): void {
    if (req.timer) {
      clearTimeout(req.timer)
      req.timer = null
    }
    if (req.idleTimer) {
      clearTimeout(req.idleTimer)
      req.idleTimer = null
    }
  }

  private rejectAllPending(code: string, message: string): void {
    const entries = Array.from(this.pending.values())
    this.pending.clear()
    for (const req of entries) {
      this.clearPendingTimers(req)
      req.reject(new WorkerProtocolError(code, message, true))
    }
  }

  private writeJsonLine(payload: Record<string, unknown>): void {
    const stdin = this.child?.stdin
    if (!stdin || stdin.destroyed || stdin.writableEnded || !stdin.writable) {
      throw new WorkerProtocolError('WORKER_NOT_RUNNING', 'Python worker stdin is unavailable.')
    }
    const line = `${JSON.stringify({ v: ANALYSIS_PROTOCOL_VERSION, ...payload })}\n`
    try {
      stdin.write(line, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') {
        throw new WorkerProtocolError('WORKER_NOT_RUNNING', 'Python worker stdin closed.', true)
      }
      throw error
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk

    if (this.stdoutBuffer.length > MAX_ANALYSIS_JSONL_LINE_BYTES) {
      logger.error('worker', 'Worker stdout line exceeded maximum buffer size; restarting')
      this.stdoutBuffer = ''
      const pid = this.child?.pid
      if (pid) forceKillTree(pid)
      return
    }

    let newlineIdx = this.stdoutBuffer.indexOf('\n')
    while (newlineIdx !== -1) {
      const rawLine = this.stdoutBuffer.slice(0, newlineIdx).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1)
      if (rawLine.length > 0) {
        this.handleIncomingLine(rawLine)
      }
      newlineIdx = this.stdoutBuffer.indexOf('\n')
    }
  }

  private handleIncomingLine(rawLine: string): void {
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawLine)
    } catch {
      logger.warn('worker', 'Ignored malformed non-JSON line from Python worker')
      return
    }

    const parsed = WorkerIncomingMessageSchema.safeParse(parsedJson)
    if (!parsed.success) {
      logger.warn('worker', 'Ignored invalid protocol message from Python worker', {
        issues: parsed.error.issues.slice(0, 3).map((i) => i.message)
      })
      return
    }

    const msg = parsed.data

    if (msg.type === 'log') {
      if (msg.level === 'error') {
        logger.error(`py:${msg.scope}`, msg.message)
      } else if (msg.level === 'warn') {
        logger.warn(`py:${msg.scope}`, msg.message)
      } else {
        logger.info(`py:${msg.scope}`, msg.message)
      }
      return
    }

    if (msg.type === 'ready') {
      if (msg.protocolVersion !== ANALYSIS_PROTOCOL_VERSION) {
        const err = new WorkerProtocolError(
          'PROTOCOL_MISMATCH',
          `Worker protocol mismatch: expected v${ANALYSIS_PROTOCOL_VERSION}, got v${msg.protocolVersion}.`
        )
        this.setState('error', err.message)
        if (this.readyTimer) {
          clearTimeout(this.readyTimer)
          this.readyTimer = null
        }
        const reject = this.readyReject
        this.readyResolve = null
        this.readyReject = null
        const pid = this.child?.pid
        this.stopping = true
        if (pid) forceKillTree(pid)
        reject?.(err)
        return
      }

      this.protocolVersion = msg.protocolVersion
      this.pythonVersion = msg.pythonVersion
      this.pid = msg.pid
      this.deviceInfo = msg.deviceInfo
      this.setState('ready', null)

      if (this.readyTimer) {
        clearTimeout(this.readyTimer)
        this.readyTimer = null
      }
      const resolve = this.readyResolve
      this.readyResolve = null
      this.readyReject = null
      resolve?.()
      return
    }

    if (msg.type === 'progress') {
      const pending = this.pending.get(msg.id)
      if (pending) {
        this.resetIdleTimer(pending)
        pending.onProgress?.({
          requestId: msg.id,
          stage: msg.stage,
          percent: msg.percent,
          message: msg.message,
          processedUnits: msg.processedUnits,
          totalUnits: msg.totalUnits,
          currentTimeUs: msg.currentTimeUs,
          keyframesExtracted: msg.keyframesExtracted
        })
      }
      return
    }

    if (msg.type === 'result') {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      this.pending.delete(msg.id)
      this.clearPendingTimers(pending)
      this.emitStatus()
      pending.resolve(msg.data)
      return
    }

    if (msg.type === 'error') {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      this.pending.delete(msg.id)
      this.clearPendingTimers(pending)
      this.emitStatus()
      pending.reject(
        new WorkerProtocolError(msg.code, msg.message, Boolean(msg.retryable))
      )
    }
  }

  async ensureStarted(): Promise<void> {
    if (this.state === 'ready' && this.child) {
      return
    }
    if (this.startPromise) {
      return this.startPromise
    }

    // Small cooldown after unexpected crash to prevent tight crash-restart loops.
    if (this.state === 'crashed' && this.lastCrashAtMs > 0) {
      const since = Date.now() - this.lastCrashAtMs
      if (since < RESTART_COOLDOWN_MS) {
        await new Promise((resolve) => setTimeout(resolve, RESTART_COOLDOWN_MS - since))
      }
      this.restartCount += 1
    }

    this.startPromise = this.spawnAndWaitReady().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async spawnAndWaitReady(): Promise<void> {
    this.stopping = false
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.setState('starting', null)

    const located = await locatePython312(this.options.pythonCommand)
    if (!located) {
      const message =
        'Python 3.12+ was not found on PATH. Install Python 3.12 to enable local media analysis.'
      this.pythonExecutable = null
      this.pythonVersion = null
      this.pid = null
      this.setState('unavailable', message)
      throw new WorkerProtocolError('PYTHON_UNAVAILABLE', message)
    }

    this.pythonExecutable = located.executable
    this.pythonVersion = located.version

    const workerPythonPath =
      this.options.workerPythonPath ??
      resolveWorkerPythonPath({
        isPackaged: this.options.isPackaged,
        resourcesPath: this.options.resourcesPath
      })

    const spawnArgs = this.options.pythonArgs
      ? [...located.prefixArgs, ...this.options.pythonArgs]
      : [...located.prefixArgs, '-u', '-m', 'reelx_worker.main']

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONPATH: process.env['PYTHONPATH']
        ? `${workerPythonPath}${process.platform === 'win32' ? ';' : ':'}${process.env['PYTHONPATH']}`
        : workerPythonPath,
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1'
    }

    let child: ChildProcess
    try {
      child = spawn(located.command, spawnArgs, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to spawn Python worker.'
      this.setState('error', message)
      throw new WorkerProtocolError('WORKER_SPAWN_FAILED', message)
    }

    this.child = child
    this.pid = child.pid ?? null

    await new Promise<void>((resolve, reject) => {
      const timeoutMs = this.options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
      this.readyResolve = resolve
      this.readyReject = reject

      this.readyTimer = setTimeout(() => {
        this.readyTimer = null
        const err = new WorkerProtocolError(
          'STARTUP_TIMEOUT',
          `Python worker did not report ready within ${timeoutMs}ms.`
        )
        this.readyResolve = null
        this.readyReject = null
        this.stopping = true
        if (child.pid) forceKillTree(child.pid)
        this.setState('error', err.message)
        reject(err)
      }, timeoutMs)

      child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
        if (this.stopping || error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') {
          if (!this.stopping) {
            logger.warn('worker', 'Python worker stdin closed during write', { code: error.code })
          }
          return
        }
        logger.error('worker', 'Python worker stdin error', { message: error.message })
      })

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => this.handleStdoutChunk(chunk))

      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        if (this.stderrBuffer.length < 16_384) {
          this.stderrBuffer += chunk
        }
      })

      child.on('error', (error) => {
        if (this.readyTimer) {
          clearTimeout(this.readyTimer)
          this.readyTimer = null
        }
        const message = `Python worker process error: ${error.message}`
        this.child = null
        this.pid = null
        this.setState('error', message)
        this.rejectAllPending('WORKER_ERROR', message)
        if (this.readyReject) {
          const r = this.readyReject
          this.readyResolve = null
          this.readyReject = null
          r(new WorkerProtocolError('WORKER_ERROR', message))
        }
      })

      child.on('close', (code, signal) => {
        if (this.readyTimer) {
          clearTimeout(this.readyTimer)
          this.readyTimer = null
        }
        const wasUnexpected = !this.stopping
        this.child = null
        this.pid = null
        this.stdoutBuffer = ''

        if (wasUnexpected) {
          const detail = this.stderrBuffer.trim().split(/\r?\n/).slice(-2).join(' | ')
          const message = `Python worker exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})${detail ? `: ${detail}` : ''}.`
          this.lastCrashAtMs = Date.now()
          logger.error('worker', 'Python analysis worker crashed', { code, signal })
          this.setState('crashed', message)
          this.rejectAllPending('WORKER_CRASHED', message)
          if (this.readyReject) {
            const r = this.readyReject
            this.readyResolve = null
            this.readyReject = null
            r(new WorkerProtocolError('WORKER_CRASHED', message))
          }
        } else {
          this.rejectAllPending('WORKER_STOPPED', 'Python worker was stopped.')
          if (this.state !== 'error') {
            this.setState('stopped', null)
          }
          if (this.readyReject) {
            const r = this.readyReject
            this.readyResolve = null
            this.readyReject = null
            r(new WorkerProtocolError('WORKER_STOPPED', 'Python worker stopped before ready.'))
          }
        }
      })
    })

    // Confirm protocol version handshake explicitly.
    await this.sendRequest(
      'handshake',
      { expectedProtocolVersion: ANALYSIS_PROTOCOL_VERSION },
      { timeoutMs: 5000 }
    )
    logger.info('worker', 'Python analysis worker ready', {
      pythonVersion: this.pythonVersion,
      protocolVersion: this.protocolVersion,
      pid: this.pid
    })
  }

  private resetIdleTimer(pending: PendingRequest): void {
    if (!pending.idleTimeoutMs || pending.idleTimeoutMs <= 0) return
    if (pending.idleTimer) clearTimeout(pending.idleTimer)
    const idleMs = pending.idleTimeoutMs
    pending.idleTimer = setTimeout(() => {
      this.handleRequestTimeout(
        pending.id,
        pending.op,
        `Worker operation "${pending.op}" stalled with no progress for ${idleMs}ms.`
      )
    }, idleMs)
  }

  private handleRequestTimeout(id: string, _op: string, message: string): void {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    this.clearPendingTimers(pending)
    this.emitStatus()

    // Send graceful cancellation first, then verify worker stays responsive.
    // If the worker is truly wedged inside a blocking call, force-kill its process tree
    // so zero orphan Python/FFmpeg subprocesses survive and subsequent retries recover cleanly.
    const timedOutPid = this.child?.pid ?? null
    try {
      this.writeJsonLine({ type: 'cancel', id: `can_${nanoid(8)}`, targetId: id })
    } catch {
      // Ignore write failure on dead worker.
    }

    if (timedOutPid && this.child) {
      const healthReqId = `hlth_${nanoid(8)}`
      let healthSettled = false
      const healthGrace = setTimeout(() => {
        if (healthSettled) return
        healthSettled = true
        this.pending.delete(healthReqId)
        if (this.child?.pid === timedOutPid) {
          logger.warn('worker', 'Worker unresponsive after timeout cancel; terminating process tree', {
            pid: timedOutPid
          })
          this.lastCrashAtMs = Date.now()
          forceKillTree(timedOutPid)
        }
      }, 2_500)
      healthGrace.unref?.()

      this.pending.set(healthReqId, {
        id: healthReqId,
        op: 'health',
        timer: null,
        idleTimer: null,
        idleTimeoutMs: null,
        resolve: () => {
          healthSettled = true
          clearTimeout(healthGrace)
        },
        reject: () => {
          healthSettled = true
          clearTimeout(healthGrace)
        }
      })
      try {
        this.writeJsonLine({ type: 'request', id: healthReqId, op: 'health', args: {} })
      } catch {
        clearTimeout(healthGrace)
        this.pending.delete(healthReqId)
      }
    }

    pending.reject(new WorkerProtocolError('TIMEOUT', message, true))
  }

  async sendRequest<TResult = unknown>(
    op: string,
    args: Record<string, unknown>,
    options?: {
      requestId?: string
      timeoutMs?: number
      idleTimeoutMs?: number
      onProgress?: (event: WorkerProgressEvent) => void
    }
  ): Promise<TResult> {
    await this.ensureStarted()

    const id = options?.requestId ?? `req_${nanoid(12)}`
    const timeoutMs = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    const idleTimeoutMs = options?.idleTimeoutMs ?? null

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.handleRequestTimeout(
          id,
          op,
          `Worker operation "${op}" timed out after ${timeoutMs}ms.`
        )
      }, timeoutMs)

      const entry: PendingRequest = {
        id,
        op,
        timer,
        idleTimer: null,
        idleTimeoutMs,
        onProgress: options?.onProgress,
        resolve: resolve as (value: unknown) => void,
        reject
      }
      this.pending.set(id, entry)
      this.resetIdleTimer(entry)
      this.emitStatus()

      try {
        this.writeJsonLine({ type: 'request', id, op, args })
      } catch (error) {
        this.clearPendingTimers(entry)
        this.pending.delete(id)
        this.emitStatus()
        reject(
          error instanceof Error ? error : new WorkerProtocolError('WRITE_FAILED', String(error))
        )
      }
    })
  }

  async checkHealth(): Promise<{
    alive: boolean
    protocolVersion: number
    workerVersion: string
    pythonVersion: string
    uptimeSeconds: number
    activeJobs: number
  }> {
    return this.sendRequest('health', {}, { timeoutMs: 5000 })
  }

  async fetchCapabilities(): Promise<WorkerCapabilities> {
    const raw = await this.sendRequest('capabilities', {}, { timeoutMs: 8000 })
    const parsed = WorkerCapabilitiesSchema.safeParse(raw)
    if (!parsed.success) {
      throw new WorkerProtocolError('INVALID_RESPONSE', 'Worker returned invalid capabilities.')
    }
    this.capabilities = parsed.data
    this.deviceInfo = parsed.data.deviceInfo
    this.emitStatus()
    return parsed.data
  }

  async runAnalysisJob(params: {
    requestId: string
    jobId: string
    analysisType: AnalysisType
    filePath: string
    mediaType: AnalysisMediaType
    durationUs: number
    fpsNumerator?: number
    fpsDenominator?: number
    keyframeOutputDir?: string
    keyframeDirKey?: string
    sceneBoundaries?: Array<{ sceneId: string; startUs: number; endUs: number }>
    modelPath?: string
    audioSampleRate?: number | null
    audioChannels?: number | null
    audioCodecName?: string | null
    settings: Record<string, unknown>
    ffmpegPath?: string
    ffprobePath?: string
    timeoutMs?: number
    idleTimeoutMs?: number
    onProgress?: (event: WorkerProgressEvent) => void
  }): Promise<unknown> {
    return this.sendRequest(
      'run_job',
      {
        jobId: params.jobId,
        analysisType: params.analysisType,
        filePath: params.filePath,
        mediaType: params.mediaType,
        durationUs: params.durationUs,
        ...(params.fpsNumerator ? { fpsNumerator: params.fpsNumerator } : {}),
        ...(params.fpsDenominator ? { fpsDenominator: params.fpsDenominator } : {}),
        ...(params.keyframeOutputDir ? { keyframeOutputDir: params.keyframeOutputDir } : {}),
        ...(params.keyframeDirKey ? { keyframeDirKey: params.keyframeDirKey } : {}),
        ...(params.sceneBoundaries && params.sceneBoundaries.length > 0
          ? { sceneBoundaries: params.sceneBoundaries }
          : {}),
        ...(params.modelPath ? { modelPath: params.modelPath } : {}),
        ...(params.ffmpegPath ? { ffmpegPath: params.ffmpegPath } : {}),
        ...(params.ffprobePath ? { ffprobePath: params.ffprobePath } : {}),
        ...(params.audioSampleRate ? { audioSampleRate: params.audioSampleRate } : {}),
        ...(params.audioChannels ? { audioChannels: params.audioChannels } : {}),
        ...(params.audioCodecName ? { audioCodecName: params.audioCodecName } : {}),
        settings: params.settings
      },
      {
        requestId: params.requestId,
        timeoutMs: params.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS,
        idleTimeoutMs: params.idleTimeoutMs,
        onProgress: params.onProgress
      }
    )
  }

  cancelRequest(targetId: string): boolean {
    if (!this.child || this.state !== 'ready') return false
    return this.sendCancelFrame(targetId)
  }

  sendCancelFrame(targetId: string): boolean {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
      return false
    }
    try {
      this.writeJsonLine({
        type: 'cancel',
        id: `can_${nanoid(8)}`,
        targetId
      })
      return true
    } catch {
      return false
    }
  }

  async shutdown(): Promise<void> {
    const child = this.child
    if (!child) {
      this.setState('stopped', null)
      return
    }

    this.stopping = true
    try {
      this.writeJsonLine({ type: 'shutdown', id: `sd_${nanoid(8)}` })
    } catch {
      // Ignore if stdin already closed.
    }

    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve()
      }

      const timer = setTimeout(() => {
        if (child.pid) forceKillTree(child.pid)
        finish()
      }, SHUTDOWN_GRACE_MS)

      child.once('close', () => {
        clearTimeout(timer)
        finish()
      })
    })

    this.child = null
    this.pid = null
    this.rejectAllPending('WORKER_STOPPED', 'Python worker shut down.')
    this.setState('stopped', null)
  }

  dispose(): void {
    const child = this.child
    this.stopping = true
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
    if (child?.pid) {
      forceKillTree(child.pid)
    }
    this.child = null
    this.pid = null
    this.rejectAllPending('WORKER_STOPPED', 'Application shutting down.')
  }

  /** Helper converting worker errors into domain IpcAppError where appropriate. */
  toAppError(error: unknown): IpcAppError {
    if (error instanceof IpcAppError) return error
    if (error instanceof WorkerProtocolError) {
      if (error.code === 'PYTHON_UNAVAILABLE') {
        return new IpcAppError('TOOL_UNAVAILABLE', error.message)
      }
      return new IpcAppError('INTERNAL_ERROR', error.message)
    }
    return new IpcAppError(
      'INTERNAL_ERROR',
      error instanceof Error ? error.message : 'Python worker error.'
    )
  }
}
