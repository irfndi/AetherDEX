import type { ButtonHTMLAttributes, ReactNode } from "react"

type Variant = "primary" | "secondary" | "accent" | "ghost" | "outline" | "error" | "success"
type Size = "xs" | "sm" | "md" | "lg"

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode
  variant?: Variant
  size?: Size
  fullWidth?: boolean
  loading?: boolean
}

const SIZE_CLASS: Record<Size, string> = {
  xs: "btn-xs",
  sm: "btn-sm min-h-10",
  md: "btn-md min-h-11",
  lg: "btn-lg min-h-12",
}

export function Button({
  children,
  className = "",
  variant = "primary",
  size = "md",
  fullWidth = false,
  loading = false,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const widthClass = fullWidth ? "w-full" : ""
  const loadingClass = loading ? "loading" : ""

  return (
    <button
      type={type}
      className={`btn btn-${variant} ${SIZE_CLASS[size]} ${widthClass} ${loadingClass} ${className}`.trim()}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {children}
    </button>
  )
}
