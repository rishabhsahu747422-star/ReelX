import Groq from 'groq-sdk'
import {
  DEFAULT_AI_TIMEOUT_MS,
  type AiGenerationRequest,
  type AiGenerationResponse,
  type AiModelInfo,
  type AiProviderHealth
} from '@shared/ai'
import {
  AiProviderError,
  createTimeoutAbort,
  redactSecrets,
  type AiProvider,
  type AiProviderExecutionOptions
} from './types'

export interface GroqChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface GroqClientLike {
  models: {
    list(options?: { signal?: AbortSignal }): Promise<{
      data?: Array<{ id?: string; owned_by?: string }>
    }>
  }
  chat: {
    completions: {
      create(
        body: {
          model: string
          messages: GroqChatMessage[]
          temperature?: number
          top_p?: number
          max_tokens?: number
          response_format?: { type: 'json_object' }
        },
        options?: { signal?: AbortSignal }
      ): Promise<{
        model?: string
        choices?: Array<{
          message?: { content?: string | null }
          finish_reason?: string | null
        }>
        usage?: {
          prompt_tokens?: number
          completion_tokens?: number
          total_tokens?: number
        }
      }>
    }
  }
}

export interface GroqProviderOptions {
  getApiKey: () => Promise<string | null>
  getDefaultModel: () => Promise<string>
  getDefaultTimeoutMs?: () => Promise<number>
  createClient?: (apiKey: string) => GroqClientLike
}

function defaultCreateClient(apiKey: string): GroqClientLike {
  return new Groq({
    apiKey,
    // Keep retries off inside the SDK so our explicit timeout, cancellation, and fallback policy govern behavior.
    maxRetries: 0
  }) as unknown as GroqClientLike
}

function mapGroqError(
  error: unknown,
  apiKey: string | null,
  didTimeout: boolean,
  externalAborted: boolean
): AiProviderError {
  if (error instanceof AiProviderError) {
    return error
  }
  if (externalAborted && !didTimeout) {
    return new AiProviderError({
      code: 'CANCELLED',
      provider: 'groq',
      message: 'Groq request was cancelled.',
      recoverable: false
    })
  }
  if (didTimeout) {
    return new AiProviderError({
      code: 'TIMEOUT',
      provider: 'groq',
      message: 'Groq request timed out.',
      recoverable: true
    })
  }

  const errObj = error as { status?: number; message?: string; name?: string; code?: string }
  const status = typeof errObj?.status === 'number' ? errObj.status : null
  const rawMessage = typeof errObj?.message === 'string' ? errObj.message : 'Groq API request failed.'
  const safeMessage = redactSecrets(rawMessage, [apiKey])
  const lower = safeMessage.toLowerCase()

  if (errObj?.name === 'AbortError') {
    return new AiProviderError({
      code: didTimeout ? 'TIMEOUT' : 'CANCELLED',
      provider: 'groq',
      message: didTimeout ? 'Groq request timed out.' : 'Groq request was cancelled.',
      recoverable: didTimeout
    })
  }

  if (status === 401 || status === 403 || lower.includes('invalid api key')) {
    return new AiProviderError({
      code: 'INVALID_CREDENTIALS',
      provider: 'groq',
      message: 'Groq API key was rejected. Verify or update your saved key in Settings.',
      statusCode: status,
      recoverable: false
    })
  }
  if (status === 429) {
    const isQuota =
      lower.includes('insufficient_quota') ||
      lower.includes('quota') ||
      lower.includes('billing') ||
      lower.includes('credit')
    return new AiProviderError({
      code: isQuota ? 'QUOTA_EXCEEDED' : 'RATE_LIMITED',
      provider: 'groq',
      message: isQuota
        ? 'Groq account quota exceeded. Check billing or wait for quota reset.'
        : 'Groq rate limit reached. Retry shortly or use fallback provider.',
      statusCode: status,
      recoverable: !isQuota
    })
  }
  if (status === 404 || lower.includes('model_not_found') || lower.includes('does not exist')) {
    return new AiProviderError({
      code: 'MODEL_NOT_FOUND',
      provider: 'groq',
      message: `Groq model not found or unavailable: ${safeMessage}`,
      statusCode: status,
      recoverable: false
    })
  }
  if (status === 400 || status === 422) {
    return new AiProviderError({
      code: 'INVALID_REQUEST',
      provider: 'groq',
      message: `Groq rejected the request: ${safeMessage}`,
      statusCode: status,
      recoverable: false
    })
  }
  if (status !== null && status >= 500) {
    return new AiProviderError({
      code: 'SERVER_ERROR',
      provider: 'groq',
      message: `Groq service error (${status}): ${safeMessage}`,
      statusCode: status,
      recoverable: true
    })
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('connection error') ||
    errObj?.code === 'ENOTFOUND' ||
    errObj?.code === 'ECONNRESET'
  ) {
    return new AiProviderError({
      code: 'NETWORK_ERROR',
      provider: 'groq',
      message: `Unable to reach Groq API: ${safeMessage}`,
      recoverable: true
    })
  }

  return new AiProviderError({
    code: 'UNKNOWN_ERROR',
    provider: 'groq',
    message: safeMessage,
    statusCode: status,
    recoverable: false
  })
}

export class GroqProvider implements AiProvider {
  readonly id = 'groq' as const
  private readonly getApiKey: () => Promise<string | null>
  private readonly getDefaultModel: () => Promise<string>
  private readonly getDefaultTimeoutMs: () => Promise<number>
  private readonly createClient: (apiKey: string) => GroqClientLike

  constructor(options: GroqProviderOptions) {
    this.getApiKey = options.getApiKey
    this.getDefaultModel = options.getDefaultModel
    this.getDefaultTimeoutMs = options.getDefaultTimeoutMs ?? (async () => DEFAULT_AI_TIMEOUT_MS)
    this.createClient = options.createClient ?? defaultCreateClient
  }

  private async requireClient(): Promise<{ client: GroqClientLike; apiKey: string }> {
    const apiKey = await this.getApiKey()
    if (!apiKey) {
      throw new AiProviderError({
        code: 'MISSING_CREDENTIALS',
        provider: 'groq',
        message: 'No Groq API key is configured. Add one in Settings → AI Providers.',
        recoverable: false
      })
    }
    return { client: this.createClient(apiKey), apiKey }
  }

  async listModels(options?: AiProviderExecutionOptions): Promise<AiModelInfo[]> {
    const timeoutMs = options?.timeoutMs ?? (await this.getDefaultTimeoutMs())
    let apiKey: string | null = null
    const abort = createTimeoutAbort(timeoutMs, options?.signal)
    try {
      const pair = await this.requireClient()
      apiKey = pair.apiKey
      const res = await pair.client.models.list({ signal: abort.signal })
      const rawModels = Array.isArray(res?.data) ? res.data : []
      return rawModels
        .filter((m): m is { id: string; owned_by?: string } => typeof m?.id === 'string' && m.id.length > 0)
        .map((m) => ({
          id: m.id,
          label: m.id,
          provider: 'groq' as const,
          family: m.owned_by ?? null
        }))
        .sort((a, b) => a.id.localeCompare(b.id))
    } catch (error) {
      throw mapGroqError(error, apiKey, abort.didTimeout(), Boolean(options?.signal?.aborted))
    } finally {
      abort.cleanup()
    }
  }

  async checkHealth(
    options?: AiProviderExecutionOptions & { model?: string }
  ): Promise<AiProviderHealth> {
    const started = Date.now()
    const checkedAt = new Date().toISOString()
    const apiKey = await this.getApiKey()
    if (!apiKey) {
      return {
        provider: 'groq',
        ok: false,
        configured: false,
        endpoint: 'https://api.groq.com/openai/v1',
        version: null,
        latencyMs: Date.now() - started,
        availableModels: [],
        selectedModelAvailable: null,
        error: new AiProviderError({
          code: 'MISSING_CREDENTIALS',
          provider: 'groq',
          message: 'No Groq API key is configured. Add one in Settings → AI Providers.',
          recoverable: false
        }).toNormalized(),
        checkedAt
      }
    }

    try {
      const availableModels = await this.listModels(options)
      const selectedModel = (options?.model ?? (await this.getDefaultModel())).trim()
      const selectedModelAvailable = selectedModel
        ? availableModels.some((m) => m.id === selectedModel)
        : null

      return {
        provider: 'groq',
        ok: selectedModelAvailable === false ? false : true,
        configured: true,
        endpoint: 'https://api.groq.com/openai/v1',
        version: null,
        latencyMs: Date.now() - started,
        availableModels,
        selectedModelAvailable,
        error:
          selectedModelAvailable === false
            ? new AiProviderError({
                code: 'MODEL_NOT_FOUND',
                provider: 'groq',
                message: `Configured Groq model "${selectedModel}" was not returned by your Groq account.`,
                recoverable: false
              }).toNormalized()
            : null,
        checkedAt
      }
    } catch (error) {
      const normalized = mapGroqError(error, apiKey, false, Boolean(options?.signal?.aborted))
      return {
        provider: 'groq',
        ok: false,
        configured: true,
        endpoint: 'https://api.groq.com/openai/v1',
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
    const timeoutMs = options?.timeoutMs ?? request.timeoutMs ?? (await this.getDefaultTimeoutMs())
    const model = (request.model ?? (await this.getDefaultModel())).trim()
    if (!model) {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider: 'groq',
        message: 'No Groq model is configured. Select or enter a model name in Settings.',
        recoverable: false
      })
    }

    let apiKey: string | null = null
    const abort = createTimeoutAbort(timeoutMs, options?.signal)
    try {
      const pair = await this.requireClient()
      apiKey = pair.apiKey

      const hasImages = request.messages.some((m) => Array.isArray(m.images) && m.images.length > 0)
      if (hasImages) {
        throw new AiProviderError({
          code: 'INVALID_REQUEST',
          provider: 'groq',
          message:
            'Groq text provider does not accept image frames directly. Use a local vision-capable Ollama model for frame understanding.',
          recoverable: false
        })
      }

      const messages: GroqChatMessage[] = []
      if (request.systemPrompt?.trim()) {
        messages.push({ role: 'system', content: request.systemPrompt.trim() })
      }
      for (const msg of request.messages) {
        messages.push({ role: msg.role, content: msg.content })
      }

      const completion = await pair.client.chat.completions.create(
        {
          model,
          messages,
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.topP !== undefined ? { top_p: request.topP } : {}),
          ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
          ...(request.jsonMode ? { response_format: { type: 'json_object' } } : {})
        },
        { signal: abort.signal }
      )

      const choice = completion.choices?.[0]
      const text = choice?.message?.content
      if (typeof text !== 'string') {
        throw new AiProviderError({
          code: 'INVALID_RESPONSE',
          provider: 'groq',
          message: 'Groq returned an empty or malformed completion payload.',
          recoverable: false
        })
      }

      return {
        provider: 'groq',
        model: completion.model || model,
        text,
        finishReason: choice?.finish_reason ?? null,
        usage: completion.usage
          ? {
              promptTokens: completion.usage.prompt_tokens ?? null,
              completionTokens: completion.usage.completion_tokens ?? null,
              totalTokens: completion.usage.total_tokens ?? null
            }
          : null,
        elapsedMs: Date.now() - started,
        fallbackUsed: false,
        fallbackFrom: null,
        fallbackReason: null
      }
    } catch (error) {
      throw mapGroqError(error, apiKey, abort.didTimeout(), Boolean(options?.signal?.aborted))
    } finally {
      abort.cleanup()
    }
  }
}
