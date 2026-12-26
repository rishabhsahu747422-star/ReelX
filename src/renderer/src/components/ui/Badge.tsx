import type { ReactNode } from 'react'

type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'planned'

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-white/[0.06] text-[#c2cad6] border-white/[0.08]',
  accent: 'bg-[#6384f5]/15 text-[#9fb3ff] border-[#6384f5]/30',
  success: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25',
  warning: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
  planned: 'bg-white/[0.04] text-[#8c96a7] border-white/[0.08]'
}

interface BadgeProps {
  tone?: BadgeTone
  children: ReactNode
  className?: string
}

export function Badge({ tone = 'neutral', children, className = '' }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium tracking-wide whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  )
}
