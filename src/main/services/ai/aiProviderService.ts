import { nanoid } from 'nanoid'
import {
  AiGenerationRequestSchema,
  AiSettingsSchema,
  type AiCredentialStatus,
  type AiGenerationRequest,
  type AiGenerationResponse,
  type AiModelInfo,
  type AiProviderHealth,
  type AiProviderId,
  type AiSettings,
  type AiSettingsStateResponse
} from '@shared/ai'
import { IpcAppError } from '../fileUtils'
import { logger } from '../logger'
import type { AiCredentialStore } from './credentialStore'
import type { AiSettingsStore } from './settingsStore'
import { AiProviderError, redactSecrets, type AiProvider } from './types'

export interface AiProviderServiceOptions {
  settingsStore: AiSettingsStore
  credentialStore: AiCredentialStore
  groqProvider: AiProvider
  ollamaProvider: AiProvider
}

/**
 * Unified main-process orchestrator for ReelX AI providers (M14).
 *
 * Guarantees:
 * - Honors the user's configured primary provider.
 * - Falls back ONLY on explicit recoverable errors (network, unavailable, 5xx, rate-limit, timeout)
 *   and ONLY when a distinct secondary fallback provider is configured and allowed.
 * - NEVER falls back on invalid credentials, missing credentials, malformed requests, missing models,
 *   quota exhaustion, or user cancellation.
 * - Always reports which provider actually generated the response and whether fallback occurred.
 * - Supports safe request cancellation by requestId via AbortController.
 */
export class AiProviderService {
  private readonly settingsStore: AiSettingsStore
  private readonly credentialStore: AiCredentialStore
  private readonly providers: Readonly<Record<AiProviderId, AiProvider>>
  private readonly activeControllers = new Map<string, AbortController>()

  constructor(options: AiProviderServiceOptions) {
    this.settingsStore = options.settingsStore
    this.credentialStore = options.credentialStore
    this.providers = {
      groq: options.groqProvider,
      ollama: options.ollamaProvider
    }
  }

  getProvider(id: AiProviderId): AiProvider {
    return this.providers[id]
  }

  async getSettingsState(): Promise<AiSettingsStateResponse> {
    const [settings, groqCredential] = await Promise.all([
      this.settingsStore.get(),
      this.credentialStore.getGroqStatus()
    ])
    return { settings, groqCredential }
  }

  async updateSettings(next: AiSettings): Promise<AiSettingsStateResponse> {
    const validated = AiSettingsSchema.safeParse(next)
    if (!validated.success) {
      throw new IpcAppError(
        'INVALID_PAYLOAD',
        validated.error.issues[0]?.message ?? 'AI settings failed validation.'
      )
    }
    const saved = await this.settingsStore.save(validated.data)
    const groqCredential = await this.credentialStore.getGroqStatus()
    logger.info('ai', 'Updated AI provider settings', {
      primaryProvider: saved.primaryProvider,
      fallbackProvider: saved.fallbackProvider,
      hasGroqModel: Boolean(saved.groqModel),
      hasOllamaModel: Boolean(saved.ollamaModel)
    })
    return { settings: saved, groqCredential }
  }

  async getGroqCredentialStatus(): Promise<AiCredentialStatus> {
    return this.credentialStore.getGroqStatus()
  }

  async setGroqApiKey(apiKey: string): Promise<AiCredentialStatus> {
    return this.credentialStore.setGroqApiKey(apiKey)
  }

  async removeGroqApiKey(): Promise<AiCredentialStatus> {
    return this.credentialStore.removeGroqApiKey()
  }

  async checkHealth(params: {
    provider: AiProviderId
    ollamaEndpoint?: string
    model?: string
  }): Promise<AiProviderHealth> {
    const settings = await this.settingsStore.get()
    const provider = this.providers[params.provider]
    return provider.checkHealth({
      timeoutMs: Math.min(settings.requestTimeoutMs, 15_000),
      ...(params.provider === 'ollama' && params.ollamaEndpoint
        ? { endpoint: params.ollamaEndpoint }
        : {}),
      ...(params.model !== undefined ? { model: params.model } : {})
    })
  }

  async listModels(params: {
    provider: AiProviderId
    ollamaEndpoint?: string
  }): Promise<AiModelInfo[]> {
    const settings = await this.settingsStore.get()
    const provider = this.providers[params.provider]
    return provider.listModels({
      timeoutMs: Math.min(settings.requestTimeoutMs, 15_000),
      ...(params.provider === 'ollama' && params.ollamaEndpoint
        ? { endpoint: params.ollamaEndpoint }
        : {})
    })
  }

  cancelRequest(requestId: string): boolean {
    const controller = this.activeControllers.get(requestId)
    if (!controller) return false
    controller.abort(new Error('Cancelled by user'))
    this.activeControllers.delete(requestId)
    return true
  }

  dispose(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort(new Error('Application shutting down'))
    }
    this.activeControllers.clear()
  }

  async generateText(rawRequest: AiGenerationRequest): Promise<AiGenerationResponse> {
    const parsed = AiGenerationRequestSchema.safeParse(rawRequest)
    if (!parsed.success) {
      throw new AiProviderError({
        code: 'INVALID_REQUEST',
        provider: null,
        message: parsed.error.issues[0]?.message ?? 'Invalid AI generation request.',
        recoverable: false
      })
    }

    const request = parsed.data
    const settings = await this.settingsStore.get()
    const primaryId = request.provider ?? settings.primaryProvider
    const allowFallback = request.allowFallback !== false
    const fallbackId =
      allowFallback &&
      settings.fallbackProvider !== null &&
      settings.fallbackProvider !== primaryId
        ? settings.fallbackProvider
        : null

    const requestId = request.requestId ?? `ai_${nanoid(12)}`
    const controller = new AbortController()
    this.activeControllers.set(requestId, controller)
    const timeoutMs = request.timeoutMs ?? settings.requestTimeoutMs

    try {
      const primaryProvider = this.providers[primaryId]
      try {
        const res = await primaryProvider.generateText(
          {
            ...request,
            provider: primaryId,
            model: request.model || (primaryId === 'groq' ? settings.groqModel : settings.ollamaModel)
          },
          { signal: controller.signal, timeoutMs }
        )
        logger.info('ai', 'AI generation completed', {
          provider: res.provider,
          model: res.model,
          fallbackUsed: false,
          elapsedMs: res.elapsedMs
        })
        return res
      } catch (primaryError) {
        const normalizedPrimary =
          primaryError instanceof AiProviderError
            ? primaryError
            : new AiProviderError({
                code: 'UNKNOWN_ERROR',
                provider: primaryId,
                message: redactSecrets(
                  primaryError instanceof Error ? primaryError.message : 'Primary AI provider failed.'
                ),
                recoverable: false
              })

        // Do NOT fall back on non-recoverable errors or user cancellation.
        if (
          !fallbackId ||
          controller.signal.aborted ||
          !normalizedPrimary.recoverable
        ) {
          logger.warn('ai', 'AI generation failed (no fallback)', {
            provider: primaryId,
            code: normalizedPrimary.code,
            recoverable: normalizedPrimary.recoverable
          })
          throw normalizedPrimary
        }

        const fallbackReason = `${primaryId} failed (${normalizedPrimary.code}): ${normalizedPrimary.message}`
        logger.warn('ai', 'Primary AI provider failed; attempting explicit fallback', {
          primaryProvider: primaryId,
          fallbackProvider: fallbackId,
          code: normalizedPrimary.code
        })

        const fallbackProvider = this.providers[fallbackId]
        const fallbackModel = fallbackId === 'groq' ? settings.groqModel : settings.ollamaModel
        try {
          const fallbackRes = await fallbackProvider.generateText(
            {
              ...request,
              provider: fallbackId,
              model: fallbackModel || undefined
            },
            { signal: controller.signal, timeoutMs }
          )
          logger.info('ai', 'AI generation completed via fallback', {
            provider: fallbackRes.provider,
            fallbackFrom: primaryId,
            model: fallbackRes.model,
            elapsedMs: fallbackRes.elapsedMs
          })
          return {
            ...fallbackRes,
            fallbackUsed: true,
            fallbackFrom: primaryId,
            fallbackReason
          }
        } catch (fallbackError) {
          const normalizedFallback =
            fallbackError instanceof AiProviderError
              ? fallbackError
              : new AiProviderError({
                  code: 'UNKNOWN_ERROR',
                  provider: fallbackId,
                  message: redactSecrets(
                    fallbackError instanceof Error
                      ? fallbackError.message
                      : 'Fallback AI provider failed.'
                  ),
                  recoverable: false
                })

          logger.error('ai', 'Both primary and fallback AI providers failed', {
            primaryProvider: primaryId,
            primaryCode: normalizedPrimary.code,
            fallbackProvider: fallbackId,
            fallbackCode: normalizedFallback.code
          })
          throw new AiProviderError({
            code: normalizedFallback.code,
            provider: fallbackId,
            message: `Both AI providers failed. Primary (${primaryId}): ${normalizedPrimary.message} | Fallback (${fallbackId}): ${normalizedFallback.message}`,
            recoverable: normalizedPrimary.recoverable && normalizedFallback.recoverable
          })
        }
      }
    } finally {
      this.activeControllers.delete(requestId)
    }
  }
}
