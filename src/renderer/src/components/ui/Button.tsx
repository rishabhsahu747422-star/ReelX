import type { ButtonHTMLAttributes, ReactNode } from 'react'

type ButtonVariant = 'primary' | 'secondary' | 'ghost'
type ButtonSize = 'sm' | 'md'

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#6384f5] text-white border-[#7593f7]/60 hover:bg-[#7593f7] disabled:bg-[#222938] disabled:text-[#667085] disabled:border-white/[0.06]',
  secondary:
    'bg-[#151922] text-[#e6eaf2] border-white/[0.09] hover:bg-[#1b212d] hover:border-white/[0.15] disabled:bg-[#12151c] disabled:text-[#5d6676] disabled:border-white/[0.05]',
  ghost:
    'bg-transparent text-[#98a2b3] border-transparent hover:bg-white/[0.06] hover:text-[#eef1f6] disabled:text-[#4f5868] disabled:hover:bg-transparent'
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[12px] gap-1.5 rounded-md',
  md: 'h-9 px-3.5 text-[13px] gap-2 rounded-lg'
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
      className={`inline-flex items-center justify-center border font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0b0d11] disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
}
