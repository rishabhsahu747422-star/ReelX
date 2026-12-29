import {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_OLLAMA_ENDPOINT,
  type AiGenerationRequest,
  type AiGenerationResponse,
  type AiModelInfo,
  type AiProviderHealth
} from '@shared/ai'
import {
  AiProviderError,
  createTimeoutAbort,
  normalizeEndpointUrl,
  redactSecrets,
  type AiProvider,
  type AiProviderExecutionOptions
} from './types'

export interface OllamaProviderOptions {
  getEndpoint: () => Promise<string>
  getDefaultModel: () => Promise<string>
  getDefaultTimeoutMs?: () => Promise<number>
  fetchFn?: typeof fetch
}

interface OllamaTagsResponse {
  models?: Array<{
    name?: string
    model?: string
    size?: number
    details?: {
      family?: string
      parameter_size?: string
      quantization_level?: string
    }
    capabilities?: string[]
  }>
}

function modelMatches(candidate: string, target: string): boolean {
  const c = candidate.trim().toLowerCase()
  const t = target.trim().toLowerCase()
  if (!c || !t) return false
  if (c === t) return true
  if (!t.includes(':') && c === `${t}:latest`) return true
  return false
}

function mapOllamaError(
  error: unknown,
  endpoint: string,
  didTimeout: boolean,
  externalAborted: boolean
): AiProviderError {
  if (error instanceof AiProviderError) {
    return error
  }
  if (externalAborted && !didTimeout) {
    return new AiProviderError({
      code: 'CANCELLED',
      provider: 'ollama',
      message: 'Ollama request was cancelled.',
      recoverable: false
    })
  }
  if (didTimeout) {
    return new AiProviderError({
      code: 'TIMEOUT',
      provider: 'ollama',
      message: `Ollama request timed out (${endpoint}).`,
      recoverable: true
    })
  }

  const errObj = error as { name?: string; message?: string; cause?: { code?: string } }
  const msg = redactSecrets(typeof errObj?.message === 'string' ? errObj.message : 'Ollama request failed.')
  const lower = msg.toLowerCase()
  const causeCode = errObj?.cause?.code

  if (errObj?.name === 'AbortError') {
    return new AiProviderError({
      code: didTimeout ? 'TIMEOUT' : 'CANCELLED',
      provider: 'ollama',
      message: didTimeout ? `Ollama request timed out (${endpoint}).` : 'Ollama request was cancelled.',
      recoverable: didTimeout
    })
  }
  if (
    causeCode === 'ECONNREFUSED' ||
    causeCode === 'ENOTFOUND' ||
    causeCode === 'ECONNRESET' ||
    lower.includes('fetch failed') ||
    lower.includes('econnrefused')
  ) {
    return new AiProviderError({
      code: 'PROVIDER_UNAVAILABLE',
      provider: 'ollama',
      message: `Ollama is not reachable at ${endpoint}. Start Ollama and try again.`,
      recoverable: true
    })
  }

  return new AiProviderError({
    code: 'UNKNOWN_ERROR',
    provider: 'ollama',
    message: msg,
    recoverable: false
  })
}

export class OllamaProvider implements AiProvider {
  readonly id = 'ollama' as const
  private readonly getEndpoint: () => Promise<string>
  private readonly getDefaultModel: () => Promise<string>
  private readonly getDefaultTimeoutMs: () => Promise<number>
  private readonly fetchFn: typeof fetch

  constructor(options: OllamaProviderOptions) {
    this.getEndpoint = options.getEndpoint
    this.getDefaultModel = options.getDefaultModel
    this.getDefaultTimeoutMs = options.getDefaultTimeoutMs ?? (async () => DEFAULT_AI_TIMEOUT_MS)
    this.fetchFn = options.fetchFn ?? fetch
  }

  private async resolveEndpoint(override?: string): Promise<string> {
    const raw = (override ?? (await this.getEndpoint()) ?? DEFAULT_OLLAMA_ENDPOINT).trim()
    try {
      return normalizeEndpointUrl(raw)
    } catch (error) {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider: 'ollama',
        message: error instanceof Error ? error.message : 'Invalid Ollama endpoint URL.',
        recoverable: false
      })
    }
  }

  async listModels(
    options?: AiProviderExecutionOptions & { endpoint?: string }
  ): Promise<AiModelInfo[]> {
    const endpoint = await this.resolveEndpoint(options?.endpoint)
    const timeoutMs = options?.timeoutMs ?? Math.min(await this.getDefaultTimeoutMs(), 15_000)
    const abort = createTimeoutAbort(timeoutMs, options?.signal)
    try {
      const response = await this.fetchFn(`${endpoint}/api/tags`, {
        method: 'GET',
        signal: abort.signal
      })
      if (!response.ok) {
        const status = response.status
        throw new AiProviderError({
          code: status >= 500 ? 'SERVER_ERROR' : 'INVALID_REQUEST',
          provider: 'ollama',
          message: `Ollama returned HTTP ${status} while listing local models.`,
          statusCode: status,
          recoverable: status >= 500
        })
      }
      const payload = (await response.json()) as OllamaTagsResponse
      const rawModels = Array.isArray(payload?.models) ? payload.models : []
      return rawModels
        .map((m) => {
          const id = (m.name ?? m.model ?? '').trim()
          if (!id) return null
          return {
            id,
            label: id,
            provider: 'ollama' as const,
            sizeBytes: typeof m.size === 'number' ? m.size : null,
            family: m.details?.family ?? null,
            parameterSize: m.details?.parameter_size ?? null,
            quantizationLevel: m.details?.quantization_level ?? null,
            capabilities: Array.isArray(m.capabilities) ? m.capabilities : undefined
          }
        })
        .filter((m): m is NonNullable<typeof m> => m !== null)
        .sort((a, b) => a.id.localeCompare(b.id))
    } catch (error) {
      throw mapOllamaError(error, endpoint, abort.didTimeout(), Boolean(options?.signal?.aborted))
    } finally {
      abort.cleanup()
    }
  }

  async checkHealth(
    options?: AiProviderExecutionOptions & { model?: string; endpoint?: string }
  ): Promise<AiProviderHealth> {
    const started = Date.now()
    const checkedAt = new Date().toISOString()
    let endpoint = DEFAULT_OLLAMA_ENDPOINT
    try {
      endpoint = await this.resolveEndpoint(options?.endpoint)
      const availableModels = await this.listModels({ ...options, endpoint })

      // Best-effort version probe — failure does not mark a reachable server unhealthy.
      let version: string | null = null
      const vAbort = createTimeoutAbort(3_000, options?.signal)
      try {
        const vRes = await this.fetchFn(`${endpoint}/api/version`, {
          method: 'GET',
          signal: vAbort.signal
        })
        if (vRes.ok) {
          const vJson = (await vRes.json()) as { version?: unknown }
          if (typeof vJson?.version === 'string') version = vJson.version
        }
      } catch {
        // Optional metadata.
      } finally {
        vAbort.cleanup()
      }

      const selectedModel = (options?.model ?? (await this.getDefaultModel())).trim()
      const selectedModelAvailable = selectedModel
        ? availableModels.some((m) => modelMatches(m.id, selectedModel))
        : null

      return {
        provider: 'ollama',
        ok: selectedModelAvailable === false ? false : true,
        configured: Boolean(selectedModel || availableModels.length > 0),
        endpoint,
        version,
        latencyMs: Date.now() - started,
        availableModels,
        selectedModelAvailable,
        error:
          selectedModelAvailable === false
            ? new AiProviderError({
                code: 'MODEL_NOT_FOUND',
                provider: 'ollama',
                message: `Ollama model "${selectedModel}" is not installed locally. Pull it manually or select an available model.`,
                recoverable: false
              }).toNormalized()
            : null,
        checkedAt
      }
    } catch (error) {
      const normalized = mapOllamaError(error, endpoint, false, Boolean(options?.signal?.aborted))
      return {
        provider: 'ollama',
        ok: false,
        configured: true,
        endpoint,
        version: null,
        latencyMs: Date.now() - started,
        availableModels: [],
        selectedModelAvailable: null,
        error: normalized.toNormalized(),
        checkedAt
      }
    }
  }

  async generateText(
    request: AiGenerationRequest,
    options?: AiProviderExecutionOptions
  ): Promise<AiGenerationResponse> {
    const started = Date.now()
    const endpoint = await this.resolveEndpoint()
    const model = (request.model ?? (await this.getDefaultModel())).trim()
    if (!model) {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider: 'ollama',
        message: 'No Ollama model is selected. Choose an installed local model in Settings.',
        recoverable: false
      })
    }

    const timeoutMs = options?.timeoutMs ?? request.timeoutMs ?? (await this.getDefaultTimeoutMs())

    // Explicit pre-flight availability check (never auto-pulls models).
    const availableModels = await this.listModels({
      endpoint,
      timeoutMs: Math.min(timeoutMs, 10_000),
      signal: options?.signal
    })
    const matchedModel = availableModels.find((m) => modelMatches(m.id, model))
    if (!matchedModel) {
      throw new AiProviderError({
        code: 'MODEL_NOT_FOUND',
        provider: 'ollama',
        message: `Ollama model "${model}" is not installed locally. Available: ${
          availableModels.length > 0 ? availableModels.map((m) => m.id).join(', ') : 'none'
        }.`,
        recoverable: false
      })
    }

    const hasImages = request.messages.some((m) => Array.isArray(m.images) && m.images.length > 0)
    if (hasImages && Array.isArray(matchedModel.capabilities) && !matchedModel.capabilities.includes('vision')) {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider: 'ollama',
        message: `Ollama model "${model}" does not advertise vision capability (capabilities: ${matchedModel.capabilities.join(', ') || 'none'}). Select a vision-capable model.`,
        recoverable: false
      })
    }

    const messages: Array<{
      role: 'system' | 'user' | 'assistant'
      content: string
      images?: string[]
    }> = []
    if (request.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: request.systemPrompt.trim() })
    }
    for (const msg of request.messages) {
      messages.push({
        role: msg.role,
        content: msg.content,
        ...(msg.images && msg.images.length > 0 ? { images: msg.images } : {})
      })
    }

    const body: Record<string, unknown> = {
      model,
      messages,
      stream: false
    }
    if (request.keepAlive !== undefined) {
      body['keep_alive'] = request.keepAlive
    }
    if (request.jsonMode) {
      // Use Ollama native JSON Schema structured outputs when a schema is provided.
      body['format'] = request.jsonSchema ?? 'json'
      // Disable chain-of-thought thinking on thinking-capable models (e.g., Qwen3, Ornith)
      // so structured JSON output does not exhaust num_predict inside message.thinking.
      if (matchedModel.capabilities?.includes('thinking')) {
        body['think'] = false
      }
    }
    const opts: Record<string, unknown> = {}
    if (request.temperature !== undefined) opts['temperature'] = request.temperature
    if (request.topP !== undefined) opts['top_p'] = request.topP
    if (request.maxTokens !== undefined) opts['num_predict'] = request.maxTokens
    if (request.numCtx !== undefined) opts['num_ctx'] = request.numCtx
    if (Object.keys(opts).length > 0) {
      body['options'] = opts
    }

    const abort = createTimeoutAbort(timeoutMs, options?.signal)
    try {
      const response = await this.fetchFn(`${endpoint}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: abort.signal
      })

      if (!response.ok) {
        const status = response.status
        let errText = `HTTP ${status}`
        try {
          const j = (await response.json()) as { error?: string }
          if (typeof j?.error === 'string') errText = j.error
        } catch {
          // Use status fallback.
        }
        const safeText = redactSecrets(errText)
        if (status === 404 || safeText.toLowerCase().includes('not found')) {
          throw new AiProviderError({
            code: 'MODEL_NOT_FOUND',
            provider: 'ollama',
            message: `Ollama model "${model}" was not found: ${safeText}`,
            statusCode: status,
            recoverable: false
          })
        }
        if (status === 400 || status === 422) {
          throw new AiProviderError({
            code: 'INVALID_REQUEST',
            provider: 'ollama',
            message: `Ollama rejected the request: ${safeText}`,
            statusCode: status,
            recoverable: false
          })
        }
        throw new AiProviderError({
          code: status >= 500 ? 'SERVER_ERROR' : 'UNKNOWN_ERROR',
          provider: 'ollama',
          message: `Ollama error (${status}): ${safeText}`,
          statusCode: status,
          recoverable: status >= 500
        })
      }

      const payload = (await response.json()) as {
        model?: string
        message?: { content?: string }
        done_reason?: string
        prompt_eval_count?: number
        eval_count?: number
      }
      const text = payload?.message?.content
      if (typeof text !== 'string') {
        throw new AiProviderError({
          code: 'INVALID_RESPONSE',
          provider: 'ollama',
          message: 'Ollama returned an empty or malformed response.',
          recoverable: false
        })
      }

      const promptTokens =
        typeof payload.prompt_eval_count === 'number' ? payload.prompt_eval_count : null
      const completionTokens = typeof payload.eval_count === 'number' ? payload.eval_count : null
      const totalTokens =
        promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null

      return {
        provider: 'ollama',
        model: payload.model || model,
        text,
        finishReason: payload.done_reason ?? null,
        usage:
          promptTokens !== null || completionTokens !== null
            ? { promptTokens, completionTokens, totalTokens }
            : null,
        elapsedMs: Date.now() - started,
        fallbackUsed: false,
        fallbackFrom: null,
        fallbackReason: null
      }
    } catch (error) {
      throw mapOllamaError(error, endpoint, abort.didTimeout(), Boolean(options?.signal?.aborted))
    } finally {
      abort.cleanup()
    }
  }
}
