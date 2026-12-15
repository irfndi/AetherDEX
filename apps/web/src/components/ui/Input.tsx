import { type InputHTMLAttributes, useId } from "react"

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  hint?: string | undefined
  error?: string | undefined
}

export function Input({ label, hint, error, className = "", id, ...rest }: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const hintId = hint ? `${inputId}-hint` : undefined
  const errorId = error ? `${inputId}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined
  const errorClass = error ? "input-error" : ""
  return (
    <div className="w-full min-w-0">
      {label ? (
        <label className="mb-1.5 block text-sm font-medium text-base-content/90" htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`input w-full min-w-0 max-w-full min-h-11 ${errorClass} ${className}`.trim()}
        {...rest}
      />
      {hint ? (
        <p id={hintId} className="mt-1 text-sm text-base-content/70">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="mt-1 text-sm text-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}
