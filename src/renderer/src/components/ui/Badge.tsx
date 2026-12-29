import type { ReactNode } from 'react'

type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'planned' | 'violet'

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-white/[0.055] text-[#c3cbd8] border-white/[0.08]',
  accent: 'bg-[#5b7fff]/14 text-[#a9bfff] border-[#5b7fff]/28',
  success: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/24',
  warning: 'bg-amber-500/12 text-amber-300 border-amber-500/24',
  planned: 'bg-white/[0.035] text-[#838da0] border-white/[0.07]',
  violet: 'bg-violet-500/14 text-violet-300 border-violet-500/28'
}

interface BadgeProps {
  tone?: BadgeTone
  children: ReactNode
  className?: string
  title?: string
}

export function Badge({ tone = 'neutral', children, className = '', title }: BadgeProps) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.5 text-[10.5px] font-medium leading-none tracking-[0.01em] whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  )
}
