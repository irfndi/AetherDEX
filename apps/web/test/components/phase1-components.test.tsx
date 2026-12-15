import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { RangeSelector } from "../../src/components/RangeSelector"

describe("RangeSelector", () => {
  it("snaps handles to spacing and reports a lower-range change", () => {
    const onChange = vi.fn()
    render(
      <RangeSelector
        currentTick={100}
        tickSpacing={10}
        lowerTick={83}
        upperTick={127}
        liquidityDistribution={[25, 50, 75]}
        onChange={onChange}
      />,
    )

    expect(screen.getByText("Lower 80")).toBeDefined()
    expect(screen.getByText("Upper 130")).toBeDefined()
    expect(screen.getByRole("img", { name: "Pool liquidity depth" })).toBeDefined()

    fireEvent.change(screen.getByLabelText("Lower tick range handle"), { target: { value: "90" } })
    expect(onChange).toHaveBeenCalledWith({ lowerTick: 90, upperTick: 130 })
  })

  it("renders the missing-depth state and preserves the minimum range width", () => {
    const onChange = vi.fn()
    render(<RangeSelector currentTick={0} tickSpacing={0} lowerTick={0} upperTick={0} onChange={onChange} />)

    expect(screen.getByText("Pool depth data unavailable")).toBeDefined()
    fireEvent.change(screen.getByLabelText("Upper tick range handle"), { target: { value: "10" } })
    expect(onChange).toHaveBeenCalledWith({ lowerTick: 0, upperTick: 10 })
  })
})
