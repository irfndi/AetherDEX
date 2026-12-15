import type { ReactNode } from "react"

interface EmptyStateProps {
  title: string
  description?: string
  action?: ReactNode
}

/**
 * Empty and error placeholder for data views. Says why the view is
 * empty and offers the one action that fills it, instead of a bare
 * "no data" line. Rendered without its own box so whitespace and type
 * do the grouping inside whatever surface the caller provides.
 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="mx-auto max-w-md px-4 py-10 text-center">
      <p className="font-medium text-base-content">{title}</p>
      {description ? <p className="mt-2 text-sm leading-relaxed text-base-content/70">{description}</p> : null}
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  )
}
