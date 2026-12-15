import { Moon, Sun } from "lucide-react"
import { useLayoutEffect, useState } from "react"
import { persistTheme, resolveTheme, type Theme } from "../lib/theme"

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => resolveTheme())

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
  }, [theme])

  const toggle = () => {
    const next = theme === "aetherdex" ? "light" : "aetherdex"
    setTheme(next)
    persistTheme(next)
  }

  const label = theme === "aetherdex" ? "Switch to light theme" : "Switch to dark theme"

  return (
    <button
      type="button"
      onClick={toggle}
      className="btn btn-ghost btn-sm min-h-11 min-w-11"
      aria-label={label}
      title={label}
    >
      {theme === "aetherdex" ? (
        <Sun className="size-5" aria-hidden="true" />
      ) : (
        <Moon className="size-5" aria-hidden="true" />
      )}
    </button>
  )
}
