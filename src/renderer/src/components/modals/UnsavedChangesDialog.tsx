import { AlertTriangle } from 'lucide-react'
import { Button } from '../ui/Button'

interface UnsavedChangesDialogProps {
  isOpen: boolean
  projectName: string
  actionLabel: string
  isSaving: boolean
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}

export function UnsavedChangesDialog({
  isOpen,
  projectName,
  actionLabel,
  isSaving,
  onSave,
  onDiscard,
  onCancel
}: UnsavedChangesDialogProps) {
  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="unsaved-dialog-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-white/[0.1] bg-[#17181C] shadow-2xl">
        <div className="flex items-start gap-3 p-5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-500/30 bg-amber-500/12 text-amber-300">
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="space-y-1.5">
            <h2 id="unsaved-dialog-title" className="text-[14.5px] font-semibold text-[#f4f6fa]">
              Unsaved changes
            </h2>
            <p className="text-[12.5px] text-[#98a2b3] leading-relaxed">
              <span className="font-medium text-[#eef1f6]">{projectName}</span> has unsaved changes.
              Save before {actionLabel}?
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-[#0d1015] px-5 py-3.5">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={isSaving}>
            Cancel
          </Button>
          <Button variant="secondary" size="sm" onClick={onDiscard} disabled={isSaving}>
            Don&apos;t Save
          </Button>
          <Button variant="primary" size="sm" onClick={onSave} disabled={isSaving}>
            {isSaving ? 'Saving…' : 'Save & Continue'}
          </Button>
        </div>
      </div>
    </div>
  )
}
