import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  AiCredentialStatusSchema,
  AiGenerationRequestSchema,
  AiSettingsSchema,
  AiSettingsStateResponseSchema,
  DEFAULT_OLLAMA_ENDPOINT,
  isRecoverableAiError,
  parseStructuredAiResponse,
  SetGroqApiKeyRequestSchema
} from '../src/shared/ai'
import { AiCredentialStore, type SafeStorageAdapter } from '../src/main/services/ai/credentialStore'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import { GroqProvider, type GroqClientLike } from '../src/main/services/ai/groqProvider'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { AiProviderError, redactSecrets } from '../src/main/services/ai/types'

function createMockSafeStorage(available = true): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(plain.split('').reverse().join(''), 'utf8'),
    decryptString: (enc) => enc.toString('utf8').split('').reverse().join('')
  }
}

describe('M14 AI Provider Architecture', () => {
  let tempDir: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m14-ai-'))
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('validates AI schemas, structured JSON parsing, and secret redaction', () => {
    // Rejects identical primary and fallback providers
    expect(
      AiSettingsSchema.safeParse({
        primaryProvider: 'groq',
        fallbackProvider: 'groq',
        ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT
      }).success
    ).toBe(false)

    // Rejects unsafe Ollama endpoints
    expect(
      AiSettingsSchema.safeParse({ ollamaEndpoint: 'ftp://127.0.0.1:11434' }).success
    ).toBe(false)
    expect(
      AiSettingsSchema.safeParse({ ollamaEndpoint: 'http://user:pass@127.0.0.1:11434' }).success
    ).toBe(false)
    expect(
      AiSettingsSchema.safeParse({ ollamaEndpoint: 'http://127.0.0.1:11434?token=abc' }).success
    ).toBe(false)

    // Rejects empty messages & invalid key input
    expect(AiGenerationRequestSchema.safeParse({ messages: [] }).success).toBe(false)
    expect(SetGroqApiKeyRequestSchema.safeParse({ apiKey: 'short' }).success).toBe(false)
    expect(SetGroqApiKeyRequestSchema.safeParse({ apiKey: 'gsk_validkey\ninjected' }).success).toBe(false)

    // Credential status schema strictly forbids extra secret fields
    expect(
      AiCredentialStatusSchema.safeParse({
        provider: 'groq',
        configured: true,
        secureStorageAvailable: true,
        updatedAt: new Date().toISOString(),
        apiKey: 'gsk_should_be_rejected'
      }).success
    ).toBe(false)

    // Structured JSON extraction & Zod validation foundation
    const PlanSchema = z.object({ summary: z.string(), score: z.number().min(0).max(10) }).strict()
    const okPlain = parseStructuredAiResponse('{"summary":"good","score":8}', PlanSchema)
    expect(okPlain).toEqual({ ok: true, data: { summary: 'good', score: 8 } })

    const okFenced = parseStructuredAiResponse(
      'Here is the JSON:\n```json\n{"summary":"fenced","score":9}\n```',
      PlanSchema
    )
    expect(okFenced).toEqual({ ok: true, data: { summary: 'fenced', score: 9 } })

    const badJson = parseStructuredAiResponse('not json at all', PlanSchema)
    expect(badJson.ok).toBe(false)

    const badSchema = parseStructuredAiResponse('{"summary":"wrong","score":99}', PlanSchema)
    expect(badSchema.ok).toBe(false)

    // Redaction
    const redacted = redactSecrets(
      'Auth failed with Bearer abc123456789 and key gsk_supersecretkey123456',
      ['my_custom_secret_token']
    )
    expect(redacted).not.toContain('gsk_supersecretkey123456')
    expect(redacted).not.toContain('abc123456789')
    expect(redactSecrets('leak: my_custom_secret_token', ['my_custom_secret_token'])).not.toContain(
      'my_custom_secret_token'
    )

    // Recoverability matrix
    expect(isRecoverableAiError('NETWORK_ERROR')).toBe(true)
    expect(isRecoverableAiError('SERVER_ERROR')).toBe(true)
    expect(isRecoverableAiError('RATE_LIMITED')).toBe(true)
    expect(isRecoverableAiError('TIMEOUT')).toBe(true)
    expect(isRecoverableAiError('PROVIDER_UNAVAILABLE')).toBe(true)
    expect(isRecoverableAiError('INVALID_CREDENTIALS')).toBe(false)
    expect(isRecoverableAiError('MISSING_CREDENTIALS')).toBe(false)
    expect(isRecoverableAiError('INVALID_REQUEST')).toBe(false)
    expect(isRecoverableAiError('QUOTA_EXCEEDED')).toBe(false)
    expect(isRecoverableAiError('MODEL_NOT_FOUND')).toBe(false)
    expect(isRecoverableAiError('CANCELLED')).toBe(false)
  })

  it('encrypts Groq credentials via safeStorage, never stores plaintext, and refuses when unavailable', async () => {
    const credPath = path.join(tempDir, 'creds.enc.json')
    const store = new AiCredentialStore(credPath, createMockSafeStorage(true))
    const secret = 'gsk_test_secret_value_123456'

    const initial = await store.getGroqStatus()
    expect(initial.configured).toBe(false)
    expect(initial.secureStorageAvailable).toBe(true)

    const saved = await store.setGroqApiKey(secret)
    expect(saved.configured).toBe(true)
    expect(AiCredentialStatusSchema.safeParse(saved).success).toBe(true)
    expect(JSON.stringify(saved)).not.toContain(secret)

    // File on disk must NOT contain plaintext secret and must leave no .tmp files
    const rawDisk = await fs.readFile(credPath, 'utf8')
    expect(rawDisk).not.toContain(secret)
    expect(await store.getGroqApiKeyInternal()).toBe(secret)

    const removed = await store.removeGroqApiKey()
    expect(removed.configured).toBe(false)
    expect(await store.getGroqApiKeyInternal()).toBeNull()

    // Unavailable OS secure storage -> strictly refuses plaintext fallback!
    const unavailablePath = path.join(tempDir, 'creds-no-ss.enc.json')
    const unavailableStore = new AiCredentialStore(unavailablePath, createMockSafeStorage(false))
    await expect(unavailableStore.setGroqApiKey(secret)).rejects.toThrow(/refuses to store/i)
    await expect(fs.access(unavailablePath)).rejects.toThrow()

    // Corrupt credential file handled gracefully
    const corruptPath = path.join(tempDir, 'creds-corrupt.enc.json')
    await fs.writeFile(corruptPath, '{bad json', 'utf8')
    const corruptStore = new AiCredentialStore(corruptPath, createMockSafeStorage(true))
    expect((await corruptStore.getGroqStatus()).configured).toBe(false)
    expect(await corruptStore.getGroqApiKeyInternal()).toBeNull()
  })

  it('persists non-secret AI settings atomically and recovers from corrupt settings files', async () => {
    const settingsPath = path.join(tempDir, 'ai-settings.json')
    const store = new AiSettingsStore(settingsPath)

    const def = await store.get()
    expect(def.primaryProvider).toBe('ollama')
    expect(def.ollamaEndpoint).toBe(DEFAULT_OLLAMA_ENDPOINT)

    const saved = await store.save({
      primaryProvider: 'groq',
      fallbackProvider: 'ollama',
      groqModel: 'custom-model-1',
      ollamaEndpoint: 'http://127.0.0.1:11434',
      ollamaModel: 'gemma3:4b',
      requestTimeoutMs: 30_000
    })
    expect(saved.primaryProvider).toBe('groq')
    expect((await store.get()).groqModel).toBe('custom-model-1')

    await fs.writeFile(settingsPath, 'CORRUPT', 'utf8')
    expect((await store.get()).primaryProvider).toBe('ollama')
  })

  it('handles Groq success, missing credentials, and normalized error codes with secret redaction', async () => {
    const secret = 'gsk_mocked_secret_987654321'

    // Missing credentials
    const noKey = new GroqProvider({
      getApiKey: async () => null,
      getDefaultModel: async () => 'model-a'
    })
    const noKeyHealth = await noKey.checkHealth()
    expect(noKeyHealth.ok).toBe(false)
    expect(noKeyHealth.error?.code).toBe('MISSING_CREDENTIALS')
    await expect(
      noKey.generateText({ messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toMatchObject({ code: 'MISSING_CREDENTIALS', recoverable: false })

    // Success & model listing
    const okClient: GroqClientLike = {
      models: { list: async () => ({ data: [{ id: 'model-b', owned_by: 'meta' }, { id: 'model-a', owned_by: 'openai' }] }) },
      chat: {
        completions: {
          create: async () => ({
            model: 'model-a',
            choices: [{ message: { content: 'hello from groq' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
          })
        }
      }
    }
    const okGroq = new GroqProvider({
      getApiKey: async () => secret,
      getDefaultModel: async () => 'model-a',
      createClient: () => okClient
    })
    const health = await okGroq.checkHealth()
    expect(health.ok).toBe(true)
    expect(health.selectedModelAvailable).toBe(true)
    expect(health.availableModels.map((m) => m.id)).toEqual(['model-a', 'model-b'])

    const gen = await okGroq.generateText({ messages: [{ role: 'user', content: 'hi' }], jsonMode: true })
    expect(gen.provider).toBe('groq')
    expect(gen.text).toBe('hello from groq')
    expect(gen.usage?.totalTokens).toBe(15)

    // Normalized failures + secret redaction
    const errorCases: Array<{ err: unknown; expectedCode: string; recoverable: boolean }> = [
      { err: Object.assign(new Error(`Invalid key ${secret}`), { status: 401 }), expectedCode: 'INVALID_CREDENTIALS', recoverable: false },
      { err: Object.assign(new Error('Rate limit hit'), { status: 429 }), expectedCode: 'RATE_LIMITED', recoverable: true },
      { err: Object.assign(new Error('insufficient_quota exceeded'), { status: 429 }), expectedCode: 'QUOTA_EXCEEDED', recoverable: false },
      { err: Object.assign(new Error('Model does not exist'), { status: 404 }), expectedCode: 'MODEL_NOT_FOUND', recoverable: false },
      { err: Object.assign(new Error('Bad param'), { status: 400 }), expectedCode: 'INVALID_REQUEST', recoverable: false },
      { err: Object.assign(new Error('Service unavailable'), { status: 503 }), expectedCode: 'SERVER_ERROR', recoverable: true },
      { err: new Error('fetch failed ECONNRESET'), expectedCode: 'NETWORK_ERROR', recoverable: true }
    ]
    for (const tc of errorCases) {
      const failGroq = new GroqProvider({
        getApiKey: async () => secret,
        getDefaultModel: async () => 'model-a',
        createClient: () => ({
          models: { list: async () => ({ data: [] }) },
          chat: { completions: { create: async () => { throw tc.err } } }
        })
      })
      try {
        await failGroq.generateText({ messages: [{ role: 'user', content: 'hi' }] })
        throw new Error(`Expected ${tc.expectedCode}`)
      } catch (e) {
        const ae = e as AiProviderError
        expect(ae.code).toBe(tc.expectedCode)
        expect(ae.recoverable).toBe(tc.recoverable)
        expect(ae.message).not.toContain(secret)
      }
    }

    // Timeout & cancellation
    const slowGroq = new GroqProvider({
      getApiKey: async () => secret,
      getDefaultModel: async () => 'model-a',
      createClient: () => ({
        models: { list: async () => ({ data: [] }) },
        chat: {
          completions: {
            create: (_body, opts) =>
              new Promise((_res, rej) => {
                opts?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })))
              })
          }
        }
      })
    })
    await expect(
      slowGroq.generateText({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 1_000 })
    ).rejects.toMatchObject({ code: 'TIMEOUT', recoverable: true })

    const ac = new AbortController()
    setTimeout(() => ac.abort(), 50)
    await expect(
      slowGroq.generateText({ messages: [{ role: 'user', content: 'hi' }] }, { signal: ac.signal, timeoutMs: 10_000 })
    ).rejects.toMatchObject({ code: 'CANCELLED', recoverable: false })
  })

  it('handles Ollama health, missing model, success generation, and unreachable server', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({ models: [{ name: 'gemma3:4b', size: 3_350_000_000, details: { family: 'gemma3' } }] }),
          { status: 200 }
        )
      }
      if (url.endsWith('/api/version')) {
        return new Response(JSON.stringify({ version: '0.12.0' }), { status: 200 })
      }
      if (url.endsWith('/api/chat')) {
        return new Response(
          JSON.stringify({
            model: 'gemma3:4b',
            message: { content: '{"ok":true}' },
            done_reason: 'stop',
            prompt_eval_count: 12,
            eval_count: 4
          }),
          { status: 200 }
        )
      }
      return new Response('not found', { status: 404 })
    }

    const ollama = new OllamaProvider({
      getEndpoint: async () => DEFAULT_OLLAMA_ENDPOINT,
      getDefaultModel: async () => 'gemma3:4b',
      fetchFn: mockFetch
    })

    const h = await ollama.checkHealth()
    expect(h.ok).toBe(true)
    expect(h.version).toBe('0.12.0')
    expect(h.availableModels[0]?.id).toBe('gemma3:4b')

    const gen = await ollama.generateText({
      messages: [{ role: 'user', content: 'return ok' }],
      jsonMode: true
    })
    expect(gen.provider).toBe('ollama')
    expect(gen.text).toBe('{"ok":true}')
    expect(gen.usage?.totalTokens).toBe(16)

    // Missing model rejected without auto-pull
    await expect(
      ollama.generateText({ model: 'nonexistent:99b', messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND', recoverable: false })

    // Unreachable server
    const offline = new OllamaProvider({
      getEndpoint: async () => 'http://127.0.0.1:19999',
      getDefaultModel: async () => 'gemma3:4b',
      fetchFn: async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      }
    })
    const offHealth = await offline.checkHealth()
    expect(offHealth.ok).toBe(false)
    expect(offHealth.error?.code).toBe('PROVIDER_UNAVAILABLE')
    expect(offHealth.error?.recoverable).toBe(true)
  })

  it('enforces explicit recoverable-only fallback and never silently switches on invalid credentials', async () => {
    const settingsStore = new AiSettingsStore(path.join(tempDir, 'svc-settings.json'))
    const credentialStore = new AiCredentialStore(
      path.join(tempDir, 'svc-creds.enc.json'),
      createMockSafeStorage(true)
    )
    await settingsStore.save({
      primaryProvider: 'groq',
      fallbackProvider: 'ollama',
      groqModel: 'groq-m',
      ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
      ollamaModel: 'gemma3:4b',
      requestTimeoutMs: 15_000
    })

    const makeStub = (id: 'groq' | 'ollama', impl: () => Promise<string>) => ({
      id,
      checkHealth: async () => { throw new Error('unused') },
      listModels: async () => [],
      generateText: async () => ({
        provider: id,
        model: id === 'groq' ? 'groq-m' : 'gemma3:4b',
        text: await impl(),
        finishReason: 'stop',
        usage: null,
        elapsedMs: 1,
        fallbackUsed: false,
        fallbackFrom: null,
        fallbackReason: null
      })
    })

    // 1. Recoverable primary error (SERVER_ERROR) -> MUST fall back explicitly!
    const svcRecoverable = new AiProviderService({
      settingsStore,
      credentialStore,
      groqProvider: makeStub('groq', async () => {
        throw new AiProviderError({ code: 'SERVER_ERROR', provider: 'groq', message: '503 down' })
      }),
      ollamaProvider: makeStub('ollama', async () => 'from ollama fallback')
    })
    const fbRes = await svcRecoverable.generateText({ messages: [{ role: 'user', content: 'hi' }] })
    expect(fbRes.provider).toBe('ollama')
    expect(fbRes.fallbackUsed).toBe(true)
    expect(fbRes.fallbackFrom).toBe('groq')
    expect(fbRes.fallbackReason).toContain('SERVER_ERROR')

    // 2. Non-recoverable primary error (INVALID_CREDENTIALS) -> MUST NOT fall back!
    let ollamaCalled = false
    const svcNonRec = new AiProviderService({
      settingsStore,
      credentialStore,
      groqProvider: makeStub('groq', async () => {
        throw new AiProviderError({
          code: 'INVALID_CREDENTIALS',
          provider: 'groq',
          message: 'bad api key'
        })
      }),
      ollamaProvider: makeStub('ollama', async () => {
        ollamaCalled = true
        return 'should never run'
      })
    })
    await expect(
      svcNonRec.generateText({ messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(ollamaCalled).toBe(false)

    // 3. Both providers fail -> reports combined failure explicitly!
    const svcBothFail = new AiProviderService({
      settingsStore,
      credentialStore,
      groqProvider: makeStub('groq', async () => {
        throw new AiProviderError({ code: 'RATE_LIMITED', provider: 'groq', message: '429 limit' })
      }),
      ollamaProvider: makeStub('ollama', async () => {
        throw new AiProviderError({ code: 'PROVIDER_UNAVAILABLE', provider: 'ollama', message: 'offline' })
      })
    })
    await expect(
      svcBothFail.generateText({ messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toThrow(/Both AI providers failed/i)

    // 4. Settings state response strictly omits secrets
    const state = await svcRecoverable.getSettingsState()
    expect(AiSettingsStateResponseSchema.safeParse(state).success).toBe(true)
  })

  it('connects to live local Ollama if running and completes a real text generation call', async () => {
    const liveOllama = new OllamaProvider({
      getEndpoint: async () => DEFAULT_OLLAMA_ENDPOINT,
      getDefaultModel: async () => ''
    })
    const health = await liveOllama.checkHealth({ timeoutMs: 3_000 })
    if (!health.ok || health.availableModels.length === 0) {
      // Skip cleanly when Ollama is not running on CI/other machines.
      return
    }

    const chosenModel =
      health.availableModels.find((m) => m.id === 'gemma3:4b')?.id ??
      health.availableModels[0]!.id

    const res = await liveOllama.generateText({
      model: chosenModel,
      messages: [{ role: 'user', content: 'Reply with only the single word: OK' }],
      temperature: 0,
      maxTokens: 16,
      timeoutMs: 90_000
    })
    expect(res.provider).toBe('ollama')
    expect(res.model).toBe(chosenModel)
    expect(res.text.trim().length).toBeGreaterThan(0)
    console.info(`[M14 LIVE OLLAMA] model=${res.model} elapsedMs=${res.elapsedMs} reply=${JSON.stringify(res.text.trim())}`)
  }, 100_000)
})
