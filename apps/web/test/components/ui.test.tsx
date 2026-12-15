import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { Button } from "../../src/components/ui/Button"
import { Input } from "../../src/components/ui/Input"
import { Stat } from "../../src/components/ui/Stat"

describe("Button", () => {
  it("renders a single loading indicator and marks the button busy", () => {
    const { container } = render(<Button loading>Loading</Button>)
    const btn = screen.getByRole("button")
    expect(container.querySelectorAll(".loading")).toHaveLength(1)
    expect(btn).toHaveAttribute("aria-busy", "true")
    expect(btn).toBeDisabled()
  })

  it("is disabled when disabled prop is true", () => {
    render(<Button disabled>Disabled</Button>)
    expect(screen.getByRole("button")).toBeDisabled()
  })

  it("defaults to type=button and honors an explicit type", () => {
    const { rerender } = render(<Button>Click</Button>)
    expect(screen.getByRole("button")).toHaveAttribute("type", "button")
    rerender(<Button type="submit">Submit</Button>)
    expect(screen.getByRole("button")).toHaveAttribute("type", "submit")
  })

  it("does not fire onClick while loading", () => {
    const onClick = vi.fn()
    render(
      <Button loading onClick={onClick}>
        Loading
      </Button>,
    )
    screen.getByRole("button").click()
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe("Input", () => {
  it("renders label when provided", () => {
    render(<Input label="Email" placeholder="email" />)
    expect(screen.getByLabelText("Email")).toBeDefined()
  })

  it("shows error message when provided", () => {
    render(<Input error="Required" placeholder="field" />)
    expect(screen.getByText("Required")).toBeDefined()
    const input = screen.getByPlaceholderText("field")
    expect(input.className).toContain("input-error")
  })

  it("keeps the generated id stable across re-renders", () => {
    const { rerender } = render(<Input placeholder="field" />)
    const firstId = screen.getByPlaceholderText("field").id
    rerender(<Input placeholder="other" />)
    expect(screen.getByPlaceholderText("other").id).toBe(firstId)
  })

  it("generates distinct ids for id-less inputs", () => {
    render(
      <div>
        <Input placeholder="a" />
        <Input placeholder="b" />
      </div>,
    )
    expect(screen.getByPlaceholderText("a").id).not.toBe(screen.getByPlaceholderText("b").id)
  })

  it("passes an explicit id through", () => {
    render(<Input id="my-input" placeholder="field" />)
    expect(screen.getByPlaceholderText("field").id).toBe("my-input")
  })

  it("exposes error state to assistive technology", () => {
    render(<Input error="Required" placeholder="field" />)
    const input = screen.getByPlaceholderText("field")
    expect(input).toHaveAttribute("aria-invalid", "true")
    const errorId = input.getAttribute("aria-describedby")
    expect(errorId).toBeDefined()
    expect(document.getElementById(errorId ?? "")?.textContent).toBe("Required")
  })

  it("wires hint text through aria-describedby alongside the label", () => {
    render(<Input label="Pool fee" hint="3000 means 0.30%." placeholder="field" />)
    const input = screen.getByLabelText("Pool fee")
    const hintId = input.getAttribute("aria-describedby")
    expect(hintId).toBeDefined()
    expect(document.getElementById(hintId ?? "")?.textContent).toBe("3000 means 0.30%.")
  })

  it("forwards native input props", () => {
    const onChange = vi.fn()
    render(<Input type="number" placeholder="field" onChange={onChange} />)
    const input = screen.getByPlaceholderText("field")
    expect(input).toHaveAttribute("type", "number")
    fireEvent.change(input, { target: { value: "1.5" } })
    expect(onChange).toHaveBeenCalled()
  })
})

describe("Stat", () => {
  it("groups label and value with an accessible name", () => {
    render(<Stat label="TVL" value="$1.2M" />)
    expect(screen.getByRole("group", { name: "TVL" })).toBeDefined()
  })

  it("announces trend with non-color text", () => {
    const { container } = render(<Stat label="TVL" value="$1.2M" trend="down" />)
    expect(container.querySelector(".sr-only")?.textContent).toBe("Trending down")
  })
})
