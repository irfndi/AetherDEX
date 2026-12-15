import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ThemeToggle } from "../../src/components/ThemeToggle"

const store = new Map<string, string>()

const mockStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value)
  },
  removeItem: (key: string) => {
    store.delete(key)
  },
  clear: () => {
    store.clear()
  },
  get length() {
    return store.size
  },
  key: (index: number) => [...store.keys()][index] ?? null,
}

function stubPrefersLight(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches,
      media: "(prefers-color-scheme: light)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  )
}

describe("ThemeToggle", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", mockStorage)
    // The toggle follows the OS preference when nothing is stored, so
    // pin it to dark unless a test says otherwise.
    stubPrefersLight(false)
    mockStorage.clear()
    document.documentElement.setAttribute("data-theme", "aetherdex")
  })

  afterEach(() => {
    mockStorage.clear()
    vi.unstubAllGlobals()
  })

  it("toggles from aetherdex to light", async () => {
    const user = userEvent.setup()
    render(<ThemeToggle />)
    await user.click(screen.getByRole("button", { name: /switch to (light|dark) theme/i }))
    expect(document.documentElement.getAttribute("data-theme")).toBe("light")
  })

  it("toggles back to aetherdex", async () => {
    const user = userEvent.setup()
    mockStorage.setItem("aetherdex-theme", "light")
    render(<ThemeToggle />)
    await user.click(screen.getByRole("button", { name: /switch to (light|dark) theme/i }))
    expect(document.documentElement.getAttribute("data-theme")).toBe("aetherdex")
  })

  it("persists theme to localStorage", async () => {
    const user = userEvent.setup()
    render(<ThemeToggle />)
    await user.click(screen.getByRole("button", { name: /switch to (light|dark) theme/i }))
    expect(mockStorage.getItem("aetherdex-theme")).toBe("light")
  })

  it("reads initial theme from localStorage", () => {
    mockStorage.setItem("aetherdex-theme", "light")
    render(<ThemeToggle />)
    expect(document.documentElement.getAttribute("data-theme")).toBe("light")
  })

  it("follows the OS light preference when nothing is stored", () => {
    stubPrefersLight(true)
    render(<ThemeToggle />)
    expect(document.documentElement.getAttribute("data-theme")).toBe("light")
  })

  it("falls back to aetherdex for an invalid stored theme", () => {
    mockStorage.setItem("aetherdex-theme", "dark")
    render(<ThemeToggle />)
    expect(document.documentElement.getAttribute("data-theme")).toBe("aetherdex")
  })

  it("renders with the default theme when storage reads throw", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked")
      },
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      get length() {
        return 0
      },
    })
    render(<ThemeToggle />)
    expect(document.documentElement.getAttribute("data-theme")).toBe("aetherdex")
  })

  it("still toggles the theme when storage writes throw", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded")
      },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      get length() {
        return 0
      },
    })
    const user = userEvent.setup()
    render(<ThemeToggle />)
    await user.click(screen.getByRole("button", { name: /switch to (light|dark) theme/i }))
    expect(document.documentElement.getAttribute("data-theme")).toBe("light")
  })
})
