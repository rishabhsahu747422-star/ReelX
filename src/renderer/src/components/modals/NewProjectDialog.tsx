import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { FolderOpen, X, ChevronDown, ChevronUp, AlertCircle } from 'lucide-react'
import {
  ALLOWED_AUDIO_SAMPLE_RATES,
  DEFAULT_PROJECT_SETTINGS,
  PROJECT_FILE_EXTENSION,
  PROJECT_PRESETS,
  ProjectNameSchema,
  ProjectSettingsSchema,
  formatFrameRate,
  type ProjectSettings
} from '@shared/project'
import { bridge } from '../../lib/bridge'
import { Button } from '../ui/Button'

interface NewProjectDialogProps {
  isOpen: boolean
  isSubmitting: boolean
  onClose: () => void
  onCreate: (params: {
    name: string
    directory: string
    settings: ProjectSettings
  }) => Promise<{ ok: true } | { ok: false; error: string }>
}

function previewFileName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)
  return `${cleaned || 'Untitled Project'}${PROJECT_FILE_EXTENSION}`
}

export function NewProjectDialog({
  isOpen,
  isSubmitting,
  onClose,
  onCreate
}: NewProjectDialogProps) {
  const [name, setName] = useState('')
  const [directory, setDirectory] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState<string>(PROJECT_PRESETS[0]?.id ?? 'custom')
  const [settings, setSettings] = useState<ProjectSettings>(DEFAULT_PROJECT_SETTINGS)
  const [showCustom, setShowCustom] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setFormError(null)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, isSubmitting, onClose])

  const filePreview = useMemo(() => previewFileName(name), [name])

  if (!isOpen) return null

  const handleBrowseFolder = async (): Promise<void> => {
    setFormError(null)
    try {
      const result = await bridge.project.pickFolder()
      if (!result.ok) {
        setFormError(result.error.message)
        return
      }
      if (result.data.path) {
        setDirectory(result.data.path)
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to open folder picker.')
    }
  }

  const handleSelectPreset = (presetId: string): void => {
    setSelectedPresetId(presetId)
    const preset = PROJECT_PRESETS.find((item) => item.id === presetId)
    if (preset) {
      setSettings(preset.settings)
      setShowCustom(false)
    }
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setFormError(null)

    const parsedName = ProjectNameSchema.safeParse(name)
    if (!parsedName.success) {
      setFormError(parsedName.error.issues[0]?.message ?? 'Enter a valid project name.')
      return
    }

    if (!directory.trim()) {
      setFormError('Choose a folder where the project file should be saved.')
      return
    }

    const parsedSettings = ProjectSettingsSchema.safeParse(settings)
    if (!parsedSettings.success) {
      setFormError(parsedSettings.error.issues[0]?.message ?? 'Invalid project settings.')
      return
    }

    const result = await onCreate({
      name: parsedName.data,
      directory: directory.trim(),
      settings: parsedSettings.data
    })

    if (result.ok) {
      setName('')
      setFormError(null)
    } else {
      setFormError(result.error)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-project-title"
    >
      <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#17181C] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
          <div>
            <h2 id="new-project-title" className="text-[15px] font-semibold text-[#f4f6fa]">
              New Project
            </h2>
            <p className="mt-0.5 text-[12px] text-[#8c96a7]">
              Creates a versioned local ReelX JSON document ({PROJECT_FILE_EXTENSION}).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#8c96a7] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C4F135]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4 p-5">
          {formError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[12px] text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{formError}</span>
            </div>
          )}

          {/* Project Name */}
          <div className="space-y-1.5">
            <label htmlFor="project-name-input" className="block text-[12px] font-medium text-[#cfd6e3]">
              Project Name
            </label>
            <input
              id="project-name-input"
              type="text"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Product Launch Edit"
              maxLength={100}
              disabled={isSubmitting}
              className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-3 text-[13px] text-[#f4f6fa] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none focus:ring-1 focus:ring-[#C4F135]"
            />
          </div>

          {/* Save Location */}
          <div className="space-y-1.5">
            <label
              htmlFor="project-location-input"
              className="block text-[12px] font-medium text-[#cfd6e3]"
            >
              Save Location
            </label>
            <div className="flex gap-2">
              <input
                id="project-location-input"
                type="text"
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
                placeholder="Choose a folder on disk…"
                disabled={isSubmitting}
                className="h-9 min-w-0 flex-1 rounded-lg border border-white/[0.1] bg-[#111214] px-3 font-mono text-[12px] text-[#e6eaf2] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none focus:ring-1 focus:ring-[#C4F135]"
              />
              <Button
                variant="secondary"
                size="md"
                onClick={() => void handleBrowseFolder()}
                disabled={isSubmitting}
              >
                <FolderOpen className="h-4 w-4" />
                Browse
              </Button>
            </div>
            <p className="truncate font-mono text-[11px] text-[#6e788a]" title={filePreview}>
              File: {filePreview}
            </p>
          </div>

          {/* Video Profile Preset */}
          <div className="space-y-1.5">
            <label
              htmlFor="project-preset-select"
              className="block text-[12px] font-medium text-[#cfd6e3]"
            >
              Video Profile
            </label>
            <select
              id="project-preset-select"
              value={selectedPresetId}
              onChange={(event) => handleSelectPreset(event.target.value)}
              disabled={isSubmitting}
              className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#111214] px-3 text-[12.5px] text-[#f4f6fa] focus:border-[#C4F135] focus:outline-none focus:ring-1 focus:ring-[#C4F135]"
            >
              {PROJECT_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label} — {preset.description}
                </option>
              ))}
              <option value="custom">Custom settings</option>
            </select>
          </div>

          {/* Expandable Custom Settings */}
          <div className="rounded-lg border border-white/[0.07] bg-[#0c0e13]">
            <button
              type="button"
              onClick={() => setShowCustom((value) => !value)}
              className="flex w-full items-center justify-between px-3 py-2 text-[12px] text-[#98a2b3] hover:text-[#eef1f6]"
            >
              <span>
                Advanced: {settings.width}×{settings.height} ·{' '}
                {formatFrameRate(settings.fpsNumerator, settings.fpsDenominator)} (
                {settings.fpsNumerator}/{settings.fpsDenominator}) · {settings.audioSampleRate} Hz
              </span>
              {showCustom ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {showCustom && (
              <div className="grid grid-cols-2 gap-3 border-t border-white/[0.06] p-3">
                <label className="space-y-1 text-[11px] text-[#8c96a7]">
                  <span>Width (px)</span>
                  <input
                    type="number"
                    min={16}
                    max={7680}
                    step={2}
                    value={settings.width}
                    onChange={(event) => {
                      setSelectedPresetId('custom')
                      setSettings((prev) => ({
                        ...prev,
                        width: Number(event.target.value) || 0
                      }))
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#17181C] px-2 font-mono text-[12px] text-[#eef1f6]"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-[#8c96a7]">
                  <span>Height (px)</span>
                  <input
                    type="number"
                    min={16}
                    max={4320}
                    step={2}
                    value={settings.height}
                    onChange={(event) => {
                      setSelectedPresetId('custom')
                      setSettings((prev) => ({
                        ...prev,
                        height: Number(event.target.value) || 0
                      }))
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#17181C] px-2 font-mono text-[12px] text-[#eef1f6]"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-[#8c96a7]">
                  <span>FPS Numerator</span>
                  <input
                    type="number"
                    min={1}
                    max={240000}
                    value={settings.fpsNumerator}
                    onChange={(event) => {
                      setSelectedPresetId('custom')
                      setSettings((prev) => ({
                        ...prev,
                        fpsNumerator: Number(event.target.value) || 0
                      }))
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#17181C] px-2 font-mono text-[12px] text-[#eef1f6]"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-[#8c96a7]">
                  <span>FPS Denominator</span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={settings.fpsDenominator}
                    onChange={(event) => {
                      setSelectedPresetId('custom')
                      setSettings((prev) => ({
                        ...prev,
                        fpsDenominator: Number(event.target.value) || 0
                      }))
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#17181C] px-2 font-mono text-[12px] text-[#eef1f6]"
                  />
                </label>
                <label className="col-span-2 space-y-1 text-[11px] text-[#8c96a7]">
                  <span>Audio Sample Rate (Hz)</span>
                  <select
                    value={settings.audioSampleRate}
                    onChange={(event) => {
                      setSelectedPresetId('custom')
                      setSettings((prev) => ({
                        ...prev,
                        audioSampleRate: Number(event.target.value)
                      }))
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#17181C] px-2 font-mono text-[12px] text-[#eef1f6]"
                  >
                    {ALLOWED_AUDIO_SAMPLE_RATES.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate} Hz
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="mt-1 flex items-center justify-end gap-2 border-t border-white/[0.07] pt-4">
            <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isSubmitting}>
              {isSubmitting ? 'Creating…' : 'Create Project'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
