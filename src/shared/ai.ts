import { z } from 'zod'

/**
 * Shared provider-independent AI contracts for ReelX Phase 3 (M14).
 *
 * Scope & security invariants:
 * - M14 provides architecture, health checks, credential management, and text/JSON generation.
 * - No timeline editing, edit-plan generation, or automatic cuts are performed here.
 * - API keys MUST NEVER appear in any schema returned to or stored by the renderer.
 */

export const AI_PROVIDER_IDS = ['groq', 'ollama'] as const
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number]
export const AiProviderIdSchema = z.enum(AI_PROVIDER_IDS)

export const AI_SETTINGS_SCHEMA_VERSION = 1 as const
export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'
export const DEFAULT_AI_TIMEOUT_MS = 90_000

export const AI_ERROR_CODES = [
  'MISSING_CREDENTIALS',
  'INVALID_CREDENTIALS',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'NETWORK_ERROR',
  'SERVER_ERROR',
  'TIMEOUT',
  'CANCELLED',
  'PROVIDER_UNAVAILABLE',
  'MODEL_NOT_FOUND',
  'INVALID_REQUEST',
  'INVALID_RESPONSE',
  'SECURE_STORAGE_UNAVAILABLE',
  'UNKNOWN_ERROR'
] as const

export type AiErrorCode = (typeof AI_ERROR_CODES)[number]
export const AiErrorCodeSchema = z.enum(AI_ERROR_CODES)

/**
 * Strict list of transient/availability failures eligible for explicit fallback.
 * Non-recoverable errors (invalid credentials, missing credentials, malformed requests,
 * cancellation, missing model, quota exceeded) MUST NOT silently fall back.
 */
export const RECOVERABLE_AI_ERROR_CODES: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>([
  'NETWORK_ERROR',
  'PROVIDER_UNAVAILABLE',
  'SERVER_ERROR',
  'RATE_LIMITED',
  'TIMEOUT'
])

export function isRecoverableAiError(code: AiErrorCode): boolean {
  return RECOVERABLE_AI_ERROR_CODES.has(code)
}

export const AiNormalizedErrorSchema = z
  .object({
    code: AiErrorCodeSchema,
    provider: AiProviderIdSchema.nullable(),
    message: z.string().min(1),
    recoverable: z.boolean(),
    statusCode: z.number().int().positive().nullable().optional()
  })
  .strict()

export type AiNormalizedError = z.infer<typeof AiNormalizedErrorSchema>

export const AiCredentialStatusSchema = z
  .object({
    provider: z.literal('groq'),
    configured: z.boolean(),
    secureStorageAvailable: z.boolean(),
    updatedAt: z.string().datetime().nullable()
  })
  .strict()

export type AiCredentialStatus = z.infer<typeof AiCredentialStatusSchema>

export const OllamaEndpointSchema = z
  .string()
  .trim()
  .min(1, 'Ollama endpoint is required.')
  .max(512)
  .refine(
    (raw) => {
      try {
        const u = new URL(raw)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
        if (u.username || u.password) return false
        if (u.search || u.hash) return false
        return Boolean(u.hostname)
      } catch {
        return false
      }
    },
    { message: 'Ollama endpoint must be a valid http(s) URL without credentials or query strings.' }
  )

export const AiModelIdSchema = z
  .string()
  .trim()
  .max(256)
  .refine((value) => !value.includes('\0') && !/\s/.test(value), {
    message: 'Model name must not contain whitespace or control characters.'
  })

export const AiSettingsSchema = z
  .object({
    primaryProvider: AiProviderIdSchema.default('ollama'),
    fallbackProvider: AiProviderIdSchema.nullable().default(null),
    groqModel: AiModelIdSchema.default(''),
    ollamaEndpoint: OllamaEndpointSchema.default(DEFAULT_OLLAMA_ENDPOINT),
    ollamaModel: AiModelIdSchema.default(''),
    requestTimeoutMs: z.number().int().min(3_000).max(300_000).default(DEFAULT_AI_TIMEOUT_MS)
  })
  .strict()
  .superRefine((settings, ctx) => {
    if (settings.fallbackProvider !== null && settings.fallbackProvider === settings.primaryProvider) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Fallback provider must be different from the primary provider.',
        path: ['fallbackProvider']
      })
    }
  })

export type AiSettings = z.infer<typeof AiSettingsSchema>

export const DEFAULT_AI_SETTINGS: AiSettings = {
  primaryProvider: 'ollama',
  fallbackProvider: null,
  groqModel: '',
  ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
  ollamaModel: '',
  requestTimeoutMs: DEFAULT_AI_TIMEOUT_MS
}

export const AiSettingsFileSchema = z
  .object({
    schemaVersion: z.literal(AI_SETTINGS_SCHEMA_VERSION),
    settings: AiSettingsSchema
  })
  .strict()

export const AiModelInfoSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    provider: AiProviderIdSchema,
    sizeBytes: z.number().int().nonnegative().nullable().optional(),
    family: z.string().nullable().optional(),
    parameterSize: z.string().nullable().optional(),
    quantizationLevel: z.string().nullable().optional(),
    capabilities: z.array(z.string()).optional()
  })
  .strict()

export type AiModelInfo = z.infer<typeof AiModelInfoSchema>

export const AiProviderHealthSchema = z
  .object({
    provider: AiProviderIdSchema,
    ok: z.boolean(),
    configured: z.boolean(),
    endpoint: z.string().nullable(),
    version: z.string().nullable(),
    latencyMs: z.number().nonnegative(),
    availableModels: z.array(AiModelInfoSchema),
    selectedModelAvailable: z.boolean().nullable(),
    error: AiNormalizedErrorSchema.nullable(),
    checkedAt: z.string().datetime()
  })
  .strict()

export type AiProviderHealth = z.infer<typeof AiProviderHealthSchema>

export const AiMessageRoleSchema = z.enum(['system', 'user', 'assistant'])
export type AiMessageRole = z.infer<typeof AiMessageRoleSchema>

export const MAX_IMAGES_PER_AI_MESSAGE = 4 as const
export const MAX_IMAGE_BASE64_CHARS = 2_800_000 as const // ~2 MB decoded image safety cap

export const Base64ImagePayloadSchema = z
  .string()
  .min(16)
  .max(MAX_IMAGE_BASE64_CHARS)
  .regex(/^[A-Za-z0-9+/=]+$/, 'Image payload must be raw base64 without URLs, prefixes, or whitespace.')

export const AiMessageSchema = z
  .object({
    role: AiMessageRoleSchema,
    content: z.string().min(1).max(200_000),
    images: z.array(Base64ImagePayloadSchema).max(MAX_IMAGES_PER_AI_MESSAGE).optional()
  })
  .strict()

export type AiMessage = z.infer<typeof AiMessageSchema>

export const AiGenerationRequestSchema = z
  .object({
    requestId: z.string().min(1).max(128).optional(),
    provider: AiProviderIdSchema.optional(),
    model: AiModelIdSchema.optional(),
    systemPrompt: z.string().max(100_000).optional(),
    messages: z.array(AiMessageSchema).min(1).max(100),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    maxTokens: z.number().int().min(1).max(32_768).optional(),
    numCtx: z.number().int().min(512).max(32_768).optional(),
    keepAlive: z.union([z.number().int().min(0).max(3600), z.string().min(1).max(32)]).optional(),
    jsonMode: z.boolean().optional(),
    jsonSchema: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
    allowFallback: z.boolean().optional()
  })
  .strict()

export type AiGenerationRequest = z.infer<typeof AiGenerationRequestSchema>

export const AiUsageSchema = z
  .object({
    promptTokens: z.number().int().nonnegative().nullable(),
    completionTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable()
  })
  .strict()

export type AiUsage = z.infer<typeof AiUsageSchema>

export const AiGenerationResponseSchema = z
  .object({
    provider: AiProviderIdSchema,
    model: z.string().min(1),
    text: z.string(),
    finishReason: z.string().nullable(),
    usage: AiUsageSchema.nullable(),
    elapsedMs: z.number().nonnegative(),
    fallbackUsed: z.boolean(),
    fallbackFrom: AiProviderIdSchema.nullable(),
    fallbackReason: z.string().nullable()
  })
  .strict()

export type AiGenerationResponse = z.infer<typeof AiGenerationResponseSchema>

// --- Structured JSON Extraction & Validation Foundation (M14) ---

/**
 * Strips model reasoning tags (e.g., Qwen3 `<think>...</think>`) before JSON extraction.
 * If an opening `<think>` tag is unclosed (truncated mid-thought), removes from `<think>` onward
 * so partial reasoning fragments are never mistaken for structured output.
 */
function stripThinkingBlocks(rawText: string): string {
  let cleaned = rawText.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
  const unclosedIdx = cleaned.search(/<think\b[^>]*>/i)
  if (unclosedIdx !== -1) {
    cleaned = cleaned.slice(0, unclosedIdx)
  }
  return cleaned.trim()
}

/**
 * Extracts the first balanced top-level JSON object `{ ... }` while respecting JSON string literals
 * and escape sequences, ignoring surrounding prose or braces inside reasoning text.
 */
function extractBalancedJsonObject(text: string): string | null {
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      if (depth > 0) inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth += 1
    } else if (ch === '}' && depth > 0) {
      depth -= 1
      if (depth === 0 && start !== -1) {
        return text.slice(start, i + 1)
      }
    }
  }
  return null
}

export function extractJsonObjectText(rawText: string): string {
  const cleaned = stripThinkingBlocks(rawText)
  if (!cleaned) return ''

  // Check for a fenced JSON/code block anywhere in the response (not only at index 0).
  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fencedMatch?.[1]) {
    const inner = fencedMatch[1].trim()
    const balancedInner = extractBalancedJsonObject(inner)
    return balancedInner ?? inner
  }

  const balanced = extractBalancedJsonObject(cleaned)
  if (balanced) {
    return balanced
  }

  return cleaned
}

export function parseStructuredAiResponse<TSchema extends z.ZodTypeAny>(
  rawText: string,
  schema: TSchema
):
  | { ok: true; data: z.infer<TSchema> }
  | { ok: false; code: 'INVALID_RESPONSE'; message: string } {
  const extracted = extractJsonObjectText(rawText)
  if (!extracted) {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      message: 'AI provider returned empty content with no JSON object.'
    }
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(extracted)
  } catch {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      message: 'AI provider response did not contain valid JSON.'
    }
  }

  const validated = schema.safeParse(parsedJson)
  if (!validated.success) {
    const issue = validated.error.issues[0]
    const where = issue?.path.join('.') || 'root'
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      message: `Structured AI response failed schema validation at "${where}": ${issue?.message ?? 'invalid value'}`
    }
  }

  return { ok: true, data: validated.data }
}

// --- AI IPC Request/Response Schemas ---

export const SetGroqApiKeyRequestSchema = z
  .object({
    apiKey: z
      .string()
      .trim()
      .min(8, 'API key appears too short.')
      .max(512, 'API key is too long.')
      .refine((v) => !/[\r\n\0]/.test(v), {
        message: 'API key must not contain newlines or control characters.'
      })
  })
  .strict()

export const CheckAiHealthRequestSchema = z
  .object({
    provider: AiProviderIdSchema,
    ollamaEndpoint: OllamaEndpointSchema.optional(),
    model: AiModelIdSchema.optional()
  })
  .strict()

export const ListAiModelsRequestSchema = z
  .object({
    provider: AiProviderIdSchema,
    ollamaEndpoint: OllamaEndpointSchema.optional()
  })
  .strict()

export const CancelAiRequestSchema = z
  .object({
    requestId: z.string().min(1).max(128)
  })
  .strict()

export const AiSettingsStateResponseSchema = z
  .object({
    settings: AiSettingsSchema,
    groqCredential: AiCredentialStatusSchema
  })
  .strict()

export type AiSettingsStateResponse = z.infer<typeof AiSettingsStateResponseSchema>
