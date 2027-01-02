import { useEffect, useState } from 'react'
import { BookOpen, FolderOpen, ScanLine } from 'lucide-react'
import { EDITORIAL_SKILLS, REFERENCE_CATEGORIES, type ReferenceStatus } from '@shared/editorialKnowledge'
import { bridge } from '../../lib/bridge'
import { Button } from '../ui/Button'

export function ReferenceLibrarySettingsSection() {
  const [status, setStatus] = useState<ReferenceStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    async function poll() {
      try {
        const r = await bridge.references.status()
        if (active && r.ok) setStatus(r.data)
        else if (active && !r.ok) setError(r.error.message)
      } catch (e) { if (active) setError(String(e)) }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 1500)
    return () => { active = false; window.clearInterval(timer) }
  }, [])
  async function run(action: 'choose' | 'initialize' | 'refresh') {
    setBusy(true)
    setError('')
    try {
      const r = await bridge.references[action]()
      if (r.ok && r.data) setStatus(r.data)
      else if (!r.ok) setError(r.error.message)
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  const running = !!status?.running
  return <section className="space-y-3 rounded-xl border border-white/[0.07] bg-[#17181C] p-5">
    <div className="flex items-center gap-2"><BookOpen className="h-4 w-4 text-[#C4F135]" /><h2 className="text-[13.5px] font-semibold text-[#eef1f6]">Editing intelligence</h2><span className="ml-auto text-[11px] text-[#C4F135]">8 built-in skills</span></div>
    <p className="text-[12px] text-[#98a2b3]">Optional local reference library. ReelX measures scene-change pacing from finished examples, then guides the matching editing format. Reference footage and audio are never inserted into your edit.</p>
    <div className="rounded-lg border border-white/[0.08] bg-[#0d1016] px-3 py-2 font-mono text-[12px] text-[#eef1f6] break-all">{status?.directory ?? 'Loading location…'}</div>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || running} onClick={() => void run('choose')}><FolderOpen size={14} /> Change folder</Button>
      <Button disabled={busy || running || !!status?.initialized} onClick={() => void run('initialize')}>Create folders</Button>
      <Button disabled={busy || running || !status?.initialized} onClick={() => void run('refresh')}><ScanLine size={14} /> Analyze references</Button>
      {running && <Button variant="ghost" onClick={() => void bridge.references.cancel().then(r => { if (!r.ok) setError(r.error.message) }).catch(e => setError(String(e)))}>Cancel</Button>}
    </div>
    <p className="text-[12px] text-[#98a2b3]">Add up to 8 finished videos you own or have permission to use in each matching folder, then analyze. The first 120 seconds of each are sampled; unchanged files are cached.</p>
    <div className="grid grid-cols-2 gap-2">{REFERENCE_CATEGORIES.map(category => <div key={category} className="rounded-lg bg-[#0d1016] px-3 py-2 border border-white/[0.06]"><div className="flex justify-between gap-1 text-[12px] text-[#eef1f6]"><span>{EDITORIAL_SKILLS[category].label}</span><span className="text-[#C4F135]">{status?.counts[category] ?? 0}</span></div><div className="font-mono text-[10px] text-[#98a2b3] break-all">{category}</div></div>)}</div>
    {running && <div className="space-y-1" aria-live="polite"><progress className="w-full accent-[#C4F135]" value={status?.processed ?? 0} max={Math.max(status?.total ?? 0, 1)} /><p className="text-[12px] text-[#98a2b3]">Analyzing {status?.processed ?? 0} / {status?.total ?? 0} · {status?.failed ?? 0} failed</p></div>}
    {!running && status && <p className="text-[12px] text-[#98a2b3]">{status.indexed} indexed · {status.failed} failed · {status.skipped} over the category limit{status.updatedAt ? ' · Analysis saved' : ' · Not analyzed yet'}. Built-in skills work without references.</p>}
    {!running && !!status?.failed && <p className="text-[12px] text-amber-300">Some files could not be sampled. Check FFmpeg/FFprobe in Settings and use readable video files.</p>}
    {error && <p role="alert" className="text-[12px] text-amber-300">{error}</p>}
  </section>
}
