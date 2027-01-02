import { useEffect, useState } from 'react'
import { FolderOpen, HardDrive, RotateCcw } from 'lucide-react'
import type { ProjectStorageSettings } from '@shared/schemas'
import { bridge } from '../../lib/bridge'
import { Button } from '../ui/Button'

export function ProjectStorageSettingsSection() {
  const [storage, setStorage] = useState<ProjectStorageSettings | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void bridge.project.getStorageSettings().then(result => {
      if (cancelled) return
      if (result.ok) setStorage(result.data)
      else setError(result.error.message)
    }).catch(e => {
      if (!cancelled) setError(e instanceof Error ? e.message : 'Unable to load project storage.')
    }).finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [])

  async function changeFolder(reset = false) {
    setBusy(true)
    setError(null)
    try {
      const result = reset
        ? await bridge.project.resetStorageDirectory()
        : await bridge.project.chooseStorageDirectory()
      if (result.ok) {
        if (result.data) setStorage(result.data)
      } else setError(result.error.message)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update project storage.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
      <div className="flex items-center gap-2">
        <HardDrive className="h-4 w-4 text-[#C4F135]" />
        <h2 className="text-[13.5px] font-semibold text-[#eef1f6]">Project storage</h2>
      </div>
      <p className="text-[12px] text-[#98a2b3]">Default location for new projects</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0d1016] px-3 py-2 font-mono text-[12px] text-[#eef1f6] break-all">
          {storage?.directory ?? (busy ? 'Loading…' : 'Location unavailable')}
        </div>
        <Button disabled={busy} onClick={() => void changeFolder()}>
          <FolderOpen size={14} /> Change folder
        </Button>
        <Button variant="ghost" disabled={busy || (!!storage && storage.directory === storage.defaultDirectory)} onClick={() => void changeFolder(true)}>
          <RotateCcw size={14} /> Reset
        </Button>
      </div>
      <p className="text-[12px] text-[#98a2b3]">New projects are created automatically here with a unique name and 1080p · 30 fps defaults. Changing the folder only affects future projects.</p>
      {error && <p role="alert" className="text-[12px] text-amber-300">{error}</p>}
    </section>
  )
}
