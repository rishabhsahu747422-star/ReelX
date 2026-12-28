import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_OLLAMA_ENDPOINT,
  extractJsonObjectText,
  parseStructuredAiResponse,
  type AiGenerationRequest,
  type AiGenerationResponse
} from '../src/shared/ai'
import type {
  AssetIntelligenceOverview,
  SceneDetectionResult
} from '../src/shared/analysis'
import {
  AI_MODEL_EDIT_PLAN_JSON_SCHEMA,
  AiEditPlanSchema,
  AiModelEditPlanOutputSchema,
  validateEditPlanSemantics
} from '../src/shared/editPlan'
import { AiCredentialStore } from '../src/main/services/ai/credentialStore'
import { AiProviderService } from '../src/main/services/ai/aiProviderService'
import { AiEditPlanService } from '../src/main/services/ai/editPlanService'
import { AiEditPlanStore } from '../src/main/services/ai/editPlanStore'
import { GroqProvider, type GroqClientLike } from '../src/main/services/ai/groqProvider'
import { OllamaProvider } from '../src/main/services/ai/ollamaProvider'
import { AiSettingsStore } from '../src/main/services/ai/settingsStore'
import type { AiProvider } from '../src/main/services/ai/types'
import type { AnalysisJobQueue } from '../src/main/services/analysisJobQueue'

function makeValidPlanPayload(assetId = 'asset_1') {
  return {
    planTitle: 'Tight Gameplay Cut',
    creativeDirection: 'Fast-paced action highlight edit.',
    editorialSummary: 'Opens with action and closes cleanly.',
    estimatedOutputDurationUs: 10_000_000,
    decisions: [
      {
        decisionId: 'd_01',
        operation: 'OPENING',
        assetId,
        startUs: 0,
        endUs: 5_000_000,
        sceneIds: ['sc_0001'],
        priority: 'high',
        confidence: 0.92,
        explanation: 'Strong opening action beat.',
        evidence: ['sc_0001'],
        optional: false
      },
      {
        decisionId: 'd_02',
        operation: 'ENDING',
        assetId,
        startUs: 10_000_000,
        endUs: 15_000_000,
        sceneIds: ['sc_0003'],
        priority: 'high',
        confidence: 0.89,
        explanation: 'Clean closing beat.',
        evidence: ['sc_0003'],
        optional: false
      }
    ],
    suggestedOrder: ['d_01', 'd_02'],
    warnings: [],
    uncertainDecisions: []
  }
}

function makeSceneResult(durationUs = 20_000_000): SceneDetectionResult {
  const step = durationUs / 4
  return {
    analyzerId: 'reelx.scene_detection',
    analyzerVersion: '1.0.0',
    keyframeExtractorVersion: '1.0.0',
    algorithm: 'content',
    sourceDurationUs: durationUs,
    fpsNumerator: 30,
    fpsDenominator: 1,
    totalFramesProcessed: 600,
    keyframeDirKey: null,
    elapsedMs: 100,
    scenes: [0, 1, 2, 3].map((i) => ({
      sceneId: `sc_${String(i + 1).padStart(4, '0')}`,
      index: i,
      startUs: i * step,
      endUs: (i + 1) * step,
      durationUs: step,
      startFrame: i * 150,
      endFrame: (i + 1) * 150,
      keyframeTimestampUs: i * step + 100_000,
      keyframeFileName: null,
      keyframeWidth: null,
      keyframeHeight: null
    }))
  }
}

function makeQueue(assetId = 'asset_1', durationUs = 20_000_000): AnalysisJobQueue {
  const now = new Date().toISOString()
  const overview: AssetIntelligenceOverview = {
    projectId: 'p_ollama_fix',
    assetId,
    sourceAvailable: true,
    checkedAt: now,
    visual: {
      analysisType: 'scene_detection',
      status: 'completed',
      statusReason: null,
      fromCache: true,
      analyzerVersion: '1.0.0',
      progress: 100,
      updatedAt: now,
      job: {
        jobId: 'j_vis',
        projectId: 'p_ollama_fix',
        assetId,
        fileName: 'clip.mp4',
        mediaType: 'video',
        analysisType: 'scene_detection',
        analyzerId: 'reelx.scene_detection',
        analyzerVersion: '1.0.0',
        settings: {},
        status: 'completed',
        progress: 100,
        stage: 'completed',
        message: 'ok',
        cacheKey: 'a'.repeat(64),
        fromCache: true,
        createdAt: now,
        updatedAt: now,
        startedAt: now,
        completedAt: now,
        error: null,
        result: makeSceneResult(durationUs)
      }
    },
    speech: {
      analysisType: 'transcription',
      status: 'not_started',
      statusReason: null,
      fromCache: false,
      analyzerVersion: '1.0.0',
      progress: 0,
      updatedAt: now,
      job: null
    },
    audio: {
      analysisType: 'audio_analysis',
      status: 'not_started',
      statusReason: null,
      fromCache: false,
      analyzerVersion: '1.0.0',
      progress: 0,
      updatedAt: now,
      job: null
    }
  }
  return {
    getAssetIntelligenceOverview: async () => overview
  } as unknown as AnalysisJobQueue
}

function makeMockCredStore(dir: string): AiCredentialStore {
  return new AiCredentialStore(path.join(dir, 'creds.enc.json'), {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString('utf8')
  })
}

describe('M15 Ollama structured output & Qwen3 thinking-mode regression suite', () => {
  let tempDir: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m15-ollama-fix-'))
  })

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('parses valid JSON, reasoning text before JSON, and markdown-fenced JSON while rejecting malformed/missing/truncated outputs', () => {
    const valid = makeValidPlanPayload()
    const validJson = JSON.stringify(valid)

    // 1. Valid structured JSON response
    const okPlain = parseStructuredAiResponse(validJson, AiModelEditPlanOutputSchema)
    expect(okPlain.ok).toBe(true)

    // 2. Reasoning text (<think> with braces inside + plain prose) before JSON
    const withThinking = `<think>Let's consider { "draft": 1 } before deciding.</think>\nHere is the plan:\n${validJson}\nHope this helps!`
    const okThinking = parseStructuredAiResponse(withThinking, AiModelEditPlanOutputSchema)
    expect(okThinking.ok).toBe(true)

    // Unclosed <think> truncated mid-reasoning MUST be rejected cleanly
    const unclosedThink = `<think>Considering {"planTitle":"partial"`
    const badUnclosed = parseStructuredAiResponse(unclosedThink, AiModelEditPlanOutputSchema)
    expect(badUnclosed.ok).toBe(false)
    if (!badUnclosed.ok) expect(badUnclosed.message).toContain('empty content')

    // 3. Markdown-fenced JSON (standalone and after reasoning text)
    const okFenceStandalone = parseStructuredAiResponse(
      `\`\`\`json\n${validJson}\n\`\`\``,
      AiModelEditPlanOutputSchema
    )
    expect(okFenceStandalone.ok).toBe(true)

    const okFenceAfterProse = parseStructuredAiResponse(
      `<think>Analyzing scenes...</think>\nSure, here is the JSON:\n\`\`\`json\n${validJson}\n\`\`\``,
      AiModelEditPlanOutputSchema
    )
    expect(okFenceAfterProse.ok).toBe(true)

    // 4. Malformed JSON (must NEVER be silently repaired)
    const badMalformed = parseStructuredAiResponse('{"planTitle": "oops", "decisions": [}', AiModelEditPlanOutputSchema)
    expect(badMalformed.ok).toBe(false)
    if (!badMalformed.ok) expect(badMalformed.message).toContain('valid JSON')

    // Empty response
    const badEmpty = parseStructuredAiResponse('', AiModelEditPlanOutputSchema)
    expect(badEmpty.ok).toBe(false)
    if (!badEmpty.ok) expect(badEmpty.message).toContain('empty content')

    // 5. Missing required fields (strict Zod rejection)
    const missingField = { ...valid }
    delete (missingField as Record<string, unknown>)['warnings']
    const badMissing = parseStructuredAiResponse(JSON.stringify(missingField), AiModelEditPlanOutputSchema)
    expect(badMissing.ok).toBe(false)
    if (!badMissing.ok) expect(badMissing.message).toContain('warnings')

    // Escaped quotes/braces inside string values stay intact during balanced extraction
    expect(extractJsonObjectText('Note: {"a":"val with } brace"} trailing }')).toBe(
      '{"a":"val with } brace"}'
    )
  })

  it('sends think:false + JSON Schema format to thinking-capable Ollama models, omits think on non-thinking models, and preserves Groq json_object behavior', async () => {
    const capturedBodies: Array<Record<string, unknown>> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'qwen3:4b', capabilities: ['completion', 'tools', 'thinking'] },
              { name: 'gemma3:4b', capabilities: ['completion', 'vision'] }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/api/chat')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        capturedBodies.push(parsedBody)
        return new Response(
          JSON.stringify({
            model: parsedBody['model'],
            message: { content: JSON.stringify(makeValidPlanPayload()) },
            done_reason: 'stop',
            prompt_eval_count: 100,
            eval_count: 150
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const ollama = new OllamaProvider({
      getEndpoint: async () => DEFAULT_OLLAMA_ENDPOINT,
      getDefaultModel: async () => 'qwen3:4b',
      fetchFn: mockFetch
    })

    // Thinking model + jsonMode + jsonSchema => think: false AND format: schema
    const qwenRes = await ollama.generateText({
      model: 'qwen3:4b',
      messages: [{ role: 'user', content: 'Plan edit' }],
      jsonMode: true,
      jsonSchema: { ...AI_MODEL_EDIT_PLAN_JSON_SCHEMA }
    })
    expect(qwenRes.provider).toBe('ollama')
    expect(capturedBodies[0]?.['think']).toBe(false)
    expect(capturedBodies[0]?.['format']).toEqual(AI_MODEL_EDIT_PLAN_JSON_SCHEMA)

    // Non-thinking model + jsonMode + jsonSchema => NO think field, format: schema
    await ollama.generateText({
      model: 'gemma3:4b',
      messages: [{ role: 'user', content: 'Plan edit' }],
      jsonMode: true,
      jsonSchema: { ...AI_MODEL_EDIT_PLAN_JSON_SCHEMA }
    })
    expect('think' in (capturedBodies[1] ?? {})).toBe(false)
    expect(capturedBodies[1]?.['format']).toEqual(AI_MODEL_EDIT_PLAN_JSON_SCHEMA)

    // jsonMode without jsonSchema => format: 'json'
    await ollama.generateText({
      model: 'gemma3:4b',
      messages: [{ role: 'user', content: 'Simple JSON' }],
      jsonMode: true
    })
    expect(capturedBodies[2]?.['format']).toBe('json')

    // Groq provider preserves response_format: { type: 'json_object' } unchanged
    let groqPayload: Record<string, unknown> | null = null
    const groq = new GroqProvider({
      getApiKey: async () => 'gsk_test_key_1234567890',
      getDefaultModel: async () => 'llama-3.3-70b-versatile',
      createClient: () =>
        ({
          models: { list: async () => ({ data: [{ id: 'llama-3.3-70b-versatile' }] }) },
          chat: {
            completions: {
              create: async (body) => {
                groqPayload = body as unknown as Record<string, unknown>
                return {
                  model: 'llama-3.3-70b-versatile',
                  choices: [{ message: { content: JSON.stringify(makeValidPlanPayload()) }, finish_reason: 'stop' }]
                }
              }
            }
          }
        }) satisfies GroqClientLike
    })
    await groq.generateText({
      messages: [{ role: 'user', content: 'Plan edit' }],
      jsonMode: true,
      jsonSchema: { ...AI_MODEL_EDIT_PLAN_JSON_SCHEMA }
    })
    expect(groqPayload).not.toBeNull()
    expect(groqPayload?.['response_format']).toEqual({ type: 'json_object' })
    expect('think' in (groqPayload ?? {})).toBe(false)
    expect('format' in (groqPayload ?? {})).toBe(false)

    // JSON schema required keys stay strictly synced with Zod output schema
    expect(new Set(AI_MODEL_EDIT_PLAN_JSON_SCHEMA['required'] as string[])).toEqual(
      new Set(Object.keys(AiModelEditPlanOutputSchema.shape))
    )
  })

  it('reports actionable length/empty diagnostics across retries without inserting synthetic empty assistant turns', async () => {
    const subDir = await fs.mkdtemp(path.join(tempDir, 'retry-diag-'))
    const calls: AiGenerationRequest[] = []
    const fakeProvider: AiProvider = {
      id: 'ollama',
      checkHealth: async () => ({
        provider: 'ollama',
        ok: true,
        configured: true,
        endpoint: DEFAULT_OLLAMA_ENDPOINT,
        version: '0.40.26',
        latencyMs: 1,
        availableModels: [],
        selectedModelAvailable: true,
        error: null,
        checkedAt: new Date().toISOString()
      }),
      listModels: async () => [],
      generateText: async (req): Promise<AiGenerationResponse> => {
        calls.push(req)
        return {
          provider: 'ollama',
          model: 'qwen3:4b',
          text: '',
          finishReason: 'length',
          usage: { promptTokens: 200, completionTokens: 2048, totalTokens: 2248 },
          elapsedMs: 10,
          fallbackUsed: false,
          fallbackFrom: null,
          fallbackReason: null
        }
      }
    }

    const settingsStore = new AiSettingsStore(path.join(subDir, 'settings.json'))
    await settingsStore.save({
      primaryProvider: 'ollama',
      fallbackProvider: null,
      groqModel: '',
      ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
      ollamaModel: 'qwen3:4b',
      requestTimeoutMs: 30_000
    })
    const service = new AiEditPlanService({
      aiProviderService: new AiProviderService({
        settingsStore,
        credentialStore: makeMockCredStore(subDir),
        groqProvider: fakeProvider,
        ollamaProvider: fakeProvider
      }),
      analysisJobQueue: makeQueue('asset_1', 20_000_000),
      editPlanStore: new AiEditPlanStore(path.join(subDir, 'plans.json')),
      maxCorrectionRetries: 2
    })

    await expect(
      service.generatePlan({
        projectId: 'p_ollama_fix',
        assetId: 'asset_1',
        filePath: 'C:\\clip.mp4',
        objective: 'gameplay_highlight',
        customInstructions: ''
      })
    ).rejects.toThrow(/empty content.*token limit/i)

    expect(calls).toHaveLength(3)
    // Every call passed jsonMode + native JSON Schema
    for (const c of calls) {
      expect(c.jsonMode).toBe(true)
      expect(c.jsonSchema).toEqual(AI_MODEL_EDIT_PLAN_JSON_SCHEMA)
    }
    // Retry messages must NOT contain a synthetic '{}' assistant turn
    expect(calls[1]?.messages.some((m) => m.role === 'assistant')).toBe(false)
    expect(calls[2]?.messages.some((m) => m.role === 'assistant')).toBe(false)
  })

  it('live Ollama qwen3:4b generates a strictly valid M15 edit plan using think:false and native JSON Schema', async () => {
    const liveOllama = new OllamaProvider({
      getEndpoint: async () => DEFAULT_OLLAMA_ENDPOINT,
      getDefaultModel: async () => 'qwen3:4b'
    })
    const health = await liveOllama.checkHealth({ timeoutMs: 3_000 })
    if (!health.ok || !health.availableModels.some((m) => m.id === 'qwen3:4b')) {
      return
    }

    const subDir = await fs.mkdtemp(path.join(tempDir, 'live-qwen3-'))
    const settingsStore = new AiSettingsStore(path.join(subDir, 'settings.json'))
    await settingsStore.save({
      primaryProvider: 'ollama',
      fallbackProvider: null,
      groqModel: '',
      ollamaEndpoint: DEFAULT_OLLAMA_ENDPOINT,
      ollamaModel: 'qwen3:4b',
      requestTimeoutMs: 180_000
    })

    const sceneData = makeSceneResult(20_000_000)
    const service = new AiEditPlanService({
      aiProviderService: new AiProviderService({
        settingsStore,
        credentialStore: makeMockCredStore(subDir),
        groqProvider: liveOllama,
        ollamaProvider: liveOllama
      }),
      analysisJobQueue: makeQueue('asset_1', 20_000_000),
      editPlanStore: new AiEditPlanStore(path.join(subDir, 'plans.json')),
      maxCorrectionRetries: 2
    })

    const started = Date.now()
    const plan = await service.generatePlan({
      projectId: 'p_ollama_fix',
      assetId: 'asset_1',
      filePath: 'C:\\clip.mp4',
      objective: 'gameplay_highlight',
      customInstructions: 'Create a tight highlight edit plan using the provided scenes.'
    })

    expect(AiEditPlanSchema.safeParse(plan).success).toBe(true)
    expect(plan.provider).toBe('ollama')
    expect(plan.model).toBe('qwen3:4b')
    expect(plan.decisions.length).toBeGreaterThanOrEqual(1)
    expect(
      validateEditPlanSemantics(
        {
          planTitle: plan.planTitle,
          creativeDirection: plan.creativeDirection,
          editorialSummary: plan.editorialSummary,
          estimatedOutputDurationUs: plan.estimatedOutputDurationUs,
          decisions: plan.decisions,
          suggestedOrder: plan.suggestedOrder,
          warnings: plan.warnings,
          uncertainDecisions: plan.uncertainDecisions
        },
        {
          assetId: 'asset_1',
          sourceDurationUs: sceneData.sourceDurationUs,
          knownSceneIds: new Set(sceneData.scenes.map((s) => s.sceneId))
        }
      ).valid
    ).toBe(true)

    console.info(
      `[LIVE QWEN3:4B PLAN] elapsedMs=${Date.now() - started} title=${JSON.stringify(plan.planTitle)} decisions=${plan.decisions.length} ops=${plan.decisions.map((d) => d.operation).join(',')}`
    )
  }, 240_000)
})
