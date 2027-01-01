import type { ButtonHTMLAttributes, ReactNode } from 'react'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type ButtonSize = 'xs' | 'sm' | 'md'

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#C4F135] text-[#0D0E10] border-[#D2F75B]/40 shadow-[0_1px_2px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.18)] hover:bg-[#D2F75B] disabled:bg-[#1e2432] disabled:text-[#5d677a] disabled:border-white/[0.05] disabled:shadow-none',
  secondary:
    'bg-[#1E2025] text-[#e7ecf5] border-white/[0.1] hover:bg-[#1d2432] hover:border-white/[0.16] disabled:bg-[#11141c] disabled:text-[#555e70] disabled:border-white/[0.04]',
  ghost:
    'bg-transparent text-[#A3A8B3] border-transparent hover:bg-white/[0.065] hover:text-[#F4F5F6] disabled:text-[#495264] disabled:hover:bg-transparent',
  danger:
    'bg-red-500/12 text-red-300 border-red-500/25 hover:bg-red-500/20 hover:border-red-400/40 hover:text-red-200 disabled:opacity-40'
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-[11px] gap-1 rounded-[5px]',
  sm: 'h-7 px-2.5 text-[11.5px] gap-1.5 rounded-md',
  md: 'h-8.5 px-3.5 text-[12.5px] gap-2 rounded-lg'
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  children: ReactNode
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center whitespace-nowrap border font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C4F135]/70 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0a0c10] disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
}
