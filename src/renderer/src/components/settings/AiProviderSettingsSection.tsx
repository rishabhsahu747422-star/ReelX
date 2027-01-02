import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  DEFAULT_AI_SETTINGS,
  type AiCredentialStatus,
  type AiModelInfo,
  type AiProviderHealth,
  type AiProviderId,
  type AiSettings
} from '@shared/ai'
import { bridge } from '../../lib/bridge'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

function formatBytesShort(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return ''
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

export function AiProviderSettingsSection() {
  const [settings, setSettings] = useState<AiSettings>(DEFAULT_AI_SETTINGS)
  const [credential, setCredential] = useState<AiCredentialStatus | null>(null)
  const [groqKeyInput, setGroqKeyInput] = useState('')
  const [ollamaModels, setOllamaModels] = useState<AiModelInfo[]>([])
  const [groqModels, setGroqModels] = useState<AiModelInfo[]>([])
  const [ollamaHealth, setOllamaHealth] = useState<AiProviderHealth | null>(null)
  const [groqHealth, setGroqHealth] = useState<AiProviderHealth | null>(null)

  const [isLoading, setIsLoading] = useState(true)
  const [isSavingSettings, setIsSavingSettings] = useState(false)
  const [isSavingKey, setIsSavingKey] = useState(false)
  const [isCheckingOllama, setIsCheckingOllama] = useState(false)
  const [isCheckingGroq, setIsCheckingGroq] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadState = useCallback(async (): Promise<void> => {
    setIsLoading(true)
    setError(null)
    try {
      const res = await bridge.ai.getSettings()
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setSettings(res.data.settings)
      setCredential(res.data.groqCredential)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI provider settings.')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadState()
  }, [loadState])

  const handleSaveSettings = async (override?: AiSettings): Promise<void> => {
    const next = override ?? settings
    setIsSavingSettings(true)
    setError(null)
    setNotice(null)
    try {
      const res = await bridge.ai.updateSettings(next)
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setSettings(res.data.settings)
      setCredential(res.data.groqCredential)
      setNotice('AI provider settings saved locally.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save AI provider settings.')
    } finally {
      setIsSavingSettings(false)
    }
  }

  const handlePrimaryChange = (nextPrimary: AiProviderId): void => {
    setSettings((prev) => ({
      ...prev,
      primaryProvider: nextPrimary,
      fallbackProvider: prev.fallbackProvider === nextPrimary ? null : prev.fallbackProvider
    }))
  }

  const handleSaveGroqKey = async (): Promise<void> => {
    const trimmed = groqKeyInput.trim()
    if (!trimmed) {
      setError('Enter a Groq API key before saving.')
      return
    }
    setIsSavingKey(true)
    setError(null)
    setNotice(null)
    try {
      const res = await bridge.ai.setGroqApiKey({ apiKey: trimmed })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      // Clear key immediately from renderer memory after main-process encryption succeeds.
      setGroqKeyInput('')
      setCredential(res.data)
      setGroqHealth(null)
      setNotice('Groq API key encrypted and stored securely.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to store Groq API key.')
    } finally {
      setIsSavingKey(false)
    }
  }

  const handleRemoveGroqKey = async (): Promise<void> => {
    setIsSavingKey(true)
    setError(null)
    setNotice(null)
    try {
      const res = await bridge.ai.removeGroqApiKey()
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setCredential(res.data)
      setGroqHealth(null)
      setGroqModels([])
      setNotice('Saved Groq API key removed.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove Groq API key.')
    } finally {
      setIsSavingKey(false)
    }
  }

  const handleCheckOllama = async (): Promise<void> => {
    setIsCheckingOllama(true)
    setError(null)
    try {
      const res = await bridge.ai.checkHealth({
        provider: 'ollama',
        ollamaEndpoint: settings.ollamaEndpoint,
        model: settings.ollamaModel
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setOllamaHealth(res.data)
      setOllamaModels(res.data.availableModels)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check Ollama connectivity.')
    } finally {
      setIsCheckingOllama(false)
    }
  }

  const handleCheckGroq = async (): Promise<void> => {
    setIsCheckingGroq(true)
    setError(null)
    try {
      const res = await bridge.ai.checkHealth({
        provider: 'groq',
        model: settings.groqModel
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setGroqHealth(res.data)
      setGroqModels(res.data.availableModels)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check Groq connectivity.')
    } finally {
      setIsCheckingGroq(false)
    }
  }

  return (
    <section
      className="space-y-4 rounded-xl border border-white/[0.07] bg-[#17181C] p-5"
      aria-labelledby="ai-providers-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#C4F135]" />
          <div>
            <h2 id="ai-providers-heading" className="text-[13.5px] font-semibold text-[#eef1f6]">
              AI Providers (Phase 3 · M14)
            </h2>
            <p className="text-[11.5px] text-[#8c96a7]">
              Configure local Ollama and cloud Groq connectivity with explicit fallback and OS-encrypted keys.
            </p>
          </div>
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={() => void handleSaveSettings()}
          disabled={isLoading || isSavingSettings}
        >
          {isSavingSettings ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save Settings
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Primary & Fallback Selection */}
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-white/[0.06] bg-[#0d1016] p-3.5 sm:grid-cols-3">
        <label className="space-y-1 text-[11px] text-[#98a2b3]">
          <span>Primary Provider</span>
          <select
            aria-label="Primary AI provider"
            value={settings.primaryProvider}
            onChange={(e) => handlePrimaryChange(e.target.value as AiProviderId)}
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
          >
            <option value="ollama">Ollama (Local)</option>
            <option value="groq">Groq API (Cloud)</option>
          </select>
        </label>

        <label className="space-y-1 text-[11px] text-[#98a2b3]">
          <span>Fallback Provider (Optional)</span>
          <select
            aria-label="Fallback AI provider"
            value={settings.fallbackProvider ?? ''}
            onChange={(e) => {
              const raw = e.target.value
              setSettings((prev) => ({
                ...prev,
                fallbackProvider: raw === 'groq' || raw === 'ollama' ? raw : null
              }))
            }}
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
          >
            <option value="">None (disabled)</option>
            {settings.primaryProvider !== 'ollama' && <option value="ollama">Ollama (Local)</option>}
            {settings.primaryProvider !== 'groq' && <option value="groq">Groq API (Cloud)</option>}
          </select>
        </label>

        <label className="space-y-1 text-[11px] text-[#98a2b3]">
          <span>Request Timeout (ms)</span>
          <input
            type="number"
            min={3000}
            max={300000}
            step={1000}
            value={settings.requestTimeoutMs}
            onChange={(e) =>
              setSettings((prev) => ({
                ...prev,
                requestTimeoutMs: Math.max(3000, Math.min(300000, Number(e.target.value) || 45000))
              }))
            }
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
          />
        </label>
      </div>

      {/* Ollama (Local) */}
      <div className="space-y-3 rounded-lg border border-white/[0.06] bg-[#0d1016] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-[#C4F135]" />
            <span className="text-[12.5px] font-semibold text-[#eef1f6]">Ollama (Local)</span>
            {ollamaHealth ? (
              <Badge tone={ollamaHealth.ok ? 'success' : 'warning'}>
                {ollamaHealth.ok ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <XCircle className="h-3 w-3" />
                )}
                {ollamaHealth.ok
                  ? `Connected${ollamaHealth.version ? ` v${ollamaHealth.version}` : ''} · ${ollamaHealth.latencyMs}ms`
                  : ollamaHealth.error?.code ?? 'Unavailable'}
              </Badge>
            ) : (
              <Badge tone="neutral">Not checked</Badge>
            )}
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleCheckOllama()}
            disabled={isCheckingOllama}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isCheckingOllama ? 'animate-spin' : ''}`} />
            Check Ollama &amp; Models
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-[11px] text-[#98a2b3]">
            <span>Endpoint URL</span>
            <input
              type="text"
              value={settings.ollamaEndpoint}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, ollamaEndpoint: e.target.value }))
              }
              placeholder="http://127.0.0.1:11434"
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-[11px] text-[#98a2b3]">
            <span>Local Model</span>
            {ollamaModels.length > 0 ? (
              <select
                aria-label="Ollama local model"
                value={settings.ollamaModel}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, ollamaModel: e.target.value }))
                }
                className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
              >
                <option value="">Select an installed model…</option>
                {ollamaModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                    {m.sizeBytes ? ` (${formatBytesShort(m.sizeBytes)})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={settings.ollamaModel}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, ollamaModel: e.target.value }))
                }
                placeholder="Click Check Ollama & Models or type tag"
                className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none"
              />
            )}
          </label>
        </div>

        {ollamaHealth?.error && (
          <p className="font-mono text-[11px] text-amber-300">{ollamaHealth.error.message}</p>
        )}
        {ollamaModels.length > 0 && (
          <p className="text-[11px] text-[#7c8698]">
            Detected {ollamaModels.length} local model{ollamaModels.length === 1 ? '' : 's'}. Models are never pulled automatically.
          </p>
        )}
      </div>

      {/* Groq (Cloud) */}
      <div className="space-y-3 rounded-lg border border-white/[0.06] bg-[#0d1016] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-[#C4F135]" />
            <span className="text-[12.5px] font-semibold text-[#eef1f6]">Groq API (Cloud)</span>
            {groqHealth ? (
              <Badge tone={groqHealth.ok ? 'success' : 'warning'}>
                {groqHealth.ok ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <XCircle className="h-3 w-3" />
                )}
                {groqHealth.ok
                  ? `Connected · ${groqHealth.latencyMs}ms`
                  : groqHealth.error?.code ?? 'Error'}
              </Badge>
            ) : (
              <Badge tone={credential?.configured ? 'neutral' : 'neutral'}>
                {credential?.configured ? 'Key saved (unverified)' : 'No key saved'}
              </Badge>
            )}
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleCheckGroq()}
            disabled={isCheckingGroq}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isCheckingGroq ? 'animate-spin' : ''}`} />
            Check Groq Connection
          </Button>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[11px] text-[#98a2b3]">
            <KeyRound className="h-3.5 w-3.5 text-[#7c8698]" />
            <span>
              API Key (encrypted via OS secure storage; never returned to renderer or saved in projects)
            </span>
          </div>
          {credential && !credential.secureStorageAvailable && (
            <p className="text-[11px] text-amber-300">
              OS secure credential storage is unavailable on this system. Saving Groq API keys is disabled (no plaintext fallback).
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              aria-label="Groq API key"
              autoComplete="off"
              value={groqKeyInput}
              onChange={(e) => setGroqKeyInput(e.target.value)}
              placeholder={credential?.configured ? 'Enter new key to replace saved key' : 'gsk_…'}
              className="h-8 min-w-[220px] flex-1 rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleSaveGroqKey()}
              disabled={isSavingKey || !groqKeyInput.trim() || credential?.secureStorageAvailable === false}
            >
              {credential?.configured ? 'Update Key' : 'Save Key'}
            </Button>
            {credential?.configured && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleRemoveGroqKey()}
                disabled={isSavingKey}
                className="text-red-300 hover:bg-red-500/10 hover:text-red-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </Button>
            )}
          </div>
        </div>

        <label className="block space-y-1 text-[11px] text-[#98a2b3]">
          <span>Groq Model ID</span>
          {groqModels.length > 0 ? (
            <select
              aria-label="Groq model"
              value={settings.groqModel}
              onChange={(e) => setSettings((prev) => ({ ...prev, groqModel: e.target.value }))}
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] focus:border-[#C4F135] focus:outline-none"
            >
              <option value="">Select a model from your Groq account…</option>
              {groqModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={settings.groqModel}
              onChange={(e) => setSettings((prev) => ({ ...prev, groqModel: e.target.value }))}
              placeholder="e.g. enter model ID available to your Groq account"
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 font-mono text-[12px] text-[#eef1f6] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none"
            />
          )}
        </label>

        {groqHealth?.error && (
          <p className="font-mono text-[11px] text-amber-300">{groqHealth.error.message}</p>
        )}
      </div>
    </section>
  )
}
