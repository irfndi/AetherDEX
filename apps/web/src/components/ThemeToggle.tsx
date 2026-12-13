import { Moon, Sun } from "lucide-react"
import { useLayoutEffect, useState } from "react"
import { getStoredTheme, persistTheme, type Theme } from "../lib/theme"

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => getStoredTheme() ?? "aetherdex")

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
  }, [theme])

  const toggle = () => {
    const next = theme === "aetherdex" ? "light" : "aetherdex"
    setTheme(next)
    persistTheme(next)
  }

  return (
    <button
      type="button"
      onClick={toggle}
      className="btn btn-ghost btn-sm btn-circle"
      aria-label="Toggle theme"
      title="Toggle theme"
    >
      {theme === "aetherdex" ? (
        <Sun className="size-5" role="img" aria-label="Switch to light theme" />
      ) : (
        <Moon className="size-5" role="img" aria-label="Switch to dark theme" />
      )}
    </button>
  )
}
