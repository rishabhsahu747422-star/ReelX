import { useEffect, useState } from 'react'
import {
  RefreshCw,
  ShieldCheck,
  Terminal,
  CheckCircle2,
  XCircle,
  Cpu,
  Radio,
  Lock,
  Activity
} from 'lucide-react'
import type { WorkerStatus } from '@shared/analysis'
import type { SystemDiagnostics, ToolStatus } from '@shared/schemas'
import { bridge } from '../lib/bridge'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { AiProviderSettingsSection } from '../components/settings/AiProviderSettingsSection'
import { ReferenceLibrarySettingsSection } from '../components/settings/ReferenceLibrarySettingsSection'
import { ProjectStorageSettingsSection } from '../components/settings/ProjectStorageSettingsSection'

interface SettingsViewProps {
  diagnostics: SystemDiagnostics | null
  diagnosticsError: string | null
  isLoading: boolean
  onRefresh: () => void
}

function ToolRow({ tool }: { tool: ToolStatus }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-white/[0.07] bg-[#0d1016] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[#8c96a7]" />
          <span className="font-mono text-[12.5px] font-medium text-[#eef1f6]">{tool.name}</span>
        </div>
        {tool.available ? (
          <Badge tone="success">
            <CheckCircle2 className="h-3 w-3" />
            Detected
          </Badge>
        ) : (
          <Badge tone="warning">
            <XCircle className="h-3 w-3" />
            Unavailable
          </Badge>
        )}
      </div>
      <p className="font-mono text-[11px] text-[#8c96a7] break-all">
        {tool.versionLine ?? tool.error ?? 'Not checked'}
      </p>
    </div>
  )
}

function SecurityRow({ label, value, expected }: { label: string; value: boolean; expected: boolean }) {
  const ok = value === expected
  return (
    <div className="flex items-center justify-between border-b border-white/[0.05] py-2.5 last:border-b-0">
      <span className="font-mono text-[12px] text-[#c8cfdc]">{label}</span>
      <Badge tone={ok ? 'success' : 'warning'}>
        {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
        {String(value)}
      </Badge>
    </div>
  )
}

export function SettingsView({
  diagnostics,
  diagnosticsError,
  isLoading,
  onRefresh
}: SettingsViewProps) {
  const [pingResult, setPingResult] = useState<string | null>(null)
  const [isPinging, setIsPinging] = useState(false)
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null)
  const [isProbingWorker, setIsProbingWorker] = useState(false)

  // Read-only lazy worker status query — does NOT start the Python worker.
  useEffect(() => {
    void bridge.analysis.getStatus().then((res) => {
      if (res.ok) setWorkerStatus(res.data.worker)
    })
  }, [])

  const handleProbeWorker = async (): Promise<void> => {
    setIsProbingWorker(true)
    try {
      const res = await bridge.analysis.probeWorker()
      if (res.ok) setWorkerStatus(res.data)
    } finally {
      setIsProbingWorker(false)
    }
  }

  const handlePing = async (): Promise<void> => {
    setIsPinging(true)
    const nonce = `ping_${Date.now().toString(36)}`
    try {
      const res = await bridge.ping(nonce)
      if (res.ok) {
        setPingResult(`Verified IPC round-trip (${res.data.nonce}) at ${res.data.timestamp}`)
      } else {
        setPingResult(`Rejected (${res.error.code}): ${res.error.message}`)
      }
    } catch (error) {
      setPingResult(error instanceof Error ? error.message : 'Ping failed.')
    } finally {
      setIsPinging(false)
    }
  }

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8 lg:px-12">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-7">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.07] pb-5">
          <div className="space-y-1">
            <h1 className="text-[22px] font-semibold tracking-tight text-[#f4f6fa]">
              Settings &amp; Diagnostics
            </h1>
            <p className="text-[12.5px] text-[#98a2b3]">
              Live local runtime checks executed safely in the Electron main process via validated
              IPC.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={onRefresh} disabled={isLoading}>
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>

        {diagnosticsError && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-[12.5px] text-amber-200">
            {diagnosticsError}
          </div>
        )}

        <ProjectStorageSettingsSection />
        <ReferenceLibrarySettingsSection />

        {/* Media Toolchain */}
        <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[#C4F135]" />
              <h2 className="text-[13.5px] font-semibold text-[#eef1f6]">Media Toolchain</h2>
            </div>
            <span className="text-[11px] text-[#667085]">spawn() with argument arrays only</span>
          </div>

          {diagnostics ? (
            <div className="grid grid-cols-1 gap-3">
              <ToolRow tool={diagnostics.ffmpeg} />
              <ToolRow tool={diagnostics.ffprobe} />
            </div>
          ) : (
            <p className="text-[12px] text-[#7c8698]">
              {isLoading ? 'Probing local FFmpeg and FFprobe…' : 'No diagnostic data loaded.'}
            </p>
          )}
        </section>

        {/* Runtime & Electron Security */}
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[#C4F135]" />
              <h2 className="text-[13.5px] font-semibold text-[#eef1f6]">Runtime Environment</h2>
            </div>
            {diagnostics ? (
              <dl className="divide-y divide-white/[0.05] text-[12px]">
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">Application</dt>
                  <dd className="font-mono text-[#eef1f6]">
                    {diagnostics.appName} v{diagnostics.appVersion}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">Platform</dt>
                  <dd className="font-mono text-[#eef1f6]">
                    {diagnostics.platform} ({diagnostics.arch})
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">OS Release</dt>
                  <dd className="font-mono text-[#eef1f6]">{diagnostics.osRelease}</dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">Electron</dt>
                  <dd className="font-mono text-[#eef1f6]">{diagnostics.electronVersion}</dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">Chromium</dt>
                  <dd className="font-mono text-[#eef1f6]">{diagnostics.chromeVersion}</dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#8c96a7]">Node.js</dt>
                  <dd className="font-mono text-[#eef1f6]">{diagnostics.nodeVersion}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-[12px] text-[#7c8698]">Loading runtime details…</p>
            )}
          </section>

          <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <h2 className="text-[13.5px] font-semibold text-[#eef1f6]">Security Configuration</h2>
            </div>
            {diagnostics ? (
              <div>
                <SecurityRow
                  label="contextIsolation"
                  value={diagnostics.security.contextIsolation}
                  expected={true}
                />
                <SecurityRow
                  label="nodeIntegration"
                  value={diagnostics.security.nodeIntegration}
                  expected={false}
                />
                <SecurityRow
                  label="sandbox"
                  value={diagnostics.security.sandbox}
                  expected={true}
                />
                <SecurityRow
                  label="cspEnabled"
                  value={diagnostics.security.cspEnabled}
                  expected={true}
                />
              </div>
            ) : (
              <p className="text-[12px] text-[#7c8698]">Loading security status…</p>
            )}

            <div className="pt-2 border-t border-white/[0.06]">
              <Button variant="secondary" size="sm" onClick={() => void handlePing()} disabled={isPinging}>
                <Radio className="h-3.5 w-3.5" />
                Verify Typed IPC Ping
              </Button>
              {pingResult && (
                <p className="mt-2 font-mono text-[11px] text-[#D9FA7A] break-all">{pingResult}</p>
              )}
            </div>
          </section>
        </div>

        {/* Local Python Analysis Worker (M9) */}
        <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#C4F135]" />
              <h2 className="text-[13.5px] font-semibold text-[#eef1f6]">
                Local Python Media-Intelligence Worker
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                tone={
                  workerStatus?.state === 'ready'
                    ? 'success'
                    : workerStatus?.state === 'crashed' ||
                        workerStatus?.state === 'error' ||
                        workerStatus?.state === 'unavailable'
                      ? 'warning'
                      : 'neutral'
                }
                className="capitalize"
              >
                {workerStatus?.state ?? 'stopped'}
              </Badge>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleProbeWorker()}
                disabled={isProbingWorker}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isProbingWorker ? 'animate-spin' : ''}`} />
                {workerStatus?.state === 'ready' ? 'Check Health' : 'Start & Probe'}
              </Button>
            </div>
          </div>
          <p className="font-mono text-[11px] text-[#8c96a7]">
            {workerStatus?.pythonVersion
              ? `Python ${workerStatus.pythonVersion} · Protocol v${workerStatus.protocolVersion ?? 1} · Default device: ${workerStatus.deviceInfo?.defaultDevice ?? 'cpu'}${workerStatus.deviceInfo?.cudaAvailable ? ` (CUDA ×${workerStatus.deviceInfo.cudaDeviceCount} detected)` : ''}`
              : 'Lazy startup enabled — worker process starts only when analysis or health probe is requested.'}
          </p>
          {workerStatus?.lastError && (
            <p className="font-mono text-[11px] text-amber-300">{workerStatus.lastError}</p>
          )}
        </section>

        {/* AI Providers (Phase 3 · M14) */}
        <AiProviderSettingsSection />

        {/* Phase 3 Scope Notice */}
        <section className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-[#0e1116] p-4">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#667085]" />
          <div className="space-y-1">
            <h3 className="text-[12.5px] font-medium text-[#cfd6e3]">
              Model Weights &amp; AI Editing Scope
            </h3>
            <p className="text-[12px] text-[#7c8698] leading-relaxed">
              No Whisper or Ollama model weights are downloaded automatically. M14 provides AI
              provider architecture, connectivity, and encrypted credential storage only — AI edit
              plans and automatic timeline editing are not implemented yet (planned for M15+).
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}
