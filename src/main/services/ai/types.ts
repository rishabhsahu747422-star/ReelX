import {
  isRecoverableAiError,
  type AiErrorCode,
  type AiGenerationRequest,
  type AiGenerationResponse,
  type AiModelInfo,
  type AiNormalizedError,
  type AiProviderHealth,
  type AiProviderId
} from '@shared/ai'

export class AiProviderError extends Error {
  readonly code: AiErrorCode
  readonly provider: AiProviderId | null
  readonly recoverable: boolean
  readonly statusCode: number | null

  constructor(params: {
    code: AiErrorCode
    provider: AiProviderId | null
    message: string
    statusCode?: number | null
    recoverable?: boolean
  }) {
    super(params.message)
    this.name = 'AiProviderError'
    this.code = params.code
    this.provider = params.provider
    this.statusCode = params.statusCode ?? null
    this.recoverable = params.recoverable ?? isRecoverableAiError(params.code)
  }

  toNormalized(): AiNormalizedError {
    return {
      code: this.code,
      provider: this.provider,
      message: this.message,
      recoverable: this.recoverable,
      statusCode: this.statusCode
    }
  }
}

export interface AiProviderExecutionOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * Common provider-independent interface implemented by Groq and Ollama.
 * All SDK/HTTP details stay strictly behind this boundary inside Electron's main process.
 */
export interface AiProvider {
  readonly id: AiProviderId
  checkHealth(
    options?: AiProviderExecutionOptions & { model?: string; endpoint?: string }
  ): Promise<AiProviderHealth>
  listModels(options?: AiProviderExecutionOptions & { endpoint?: string }): Promise<AiModelInfo[]>
  generateText(
    request: AiGenerationRequest,
    options?: AiProviderExecutionOptions
  ): Promise<AiGenerationResponse>
}

/**
 * Removes any secret key or bearer token pattern from error strings before returning or logging.
 */
export function redactSecrets(input: string, knownSecrets: readonly (string | null | undefined)[] = []): string {
  let out = input
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  out = out.replace(/gsk_[A-Za-z0-9_-]{8,}/g, '[REDACTED_GROQ_KEY]')
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
  return out
}

/**
 * Creates a combined AbortSignal that fires when either the caller cancels
 * or the configured timeout elapses. Always call `cleanup()` in a `finally` block.
 */
export function createTimeoutAbort(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController()
  let timedOut = false

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason)
  }

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('Request timed out'))
  }, Math.max(1_000, timeoutMs))

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort)
      }
    }
  }
}

export function normalizeEndpointUrl(rawEndpoint: string): string {
  const parsed = new URL(rawEndpoint.trim())
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// endpoints are allowed.')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Endpoint must not contain credentials, query strings, or fragments.')
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}
