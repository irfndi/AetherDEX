import { describe, expect, it } from "vitest"
import { filterSortIndexedPositions, type IndexedPosition, selectIndexedPosition } from "../../src/routes/positions"

const positions: IndexedPosition[] = [
  { id: 1, poolId: "pool-1", tickSpacing: 10, tickLower: -100, tickUpper: 100, liquidity: "10", poolCurrentTick: -500 },
  { id: 2, poolId: "pool-2", tickSpacing: 60, tickLower: -600, tickUpper: 600, liquidity: "2000", poolCurrentTick: 0 },
  { id: 3, poolId: "pool-3", tickSpacing: 60, tickLower: -60, tickUpper: 60, liquidity: "300" },
]

describe("position selection", () => {
  it("returns the requested indexed position", () => {
    expect(selectIndexedPosition(positions, 2)?.poolId).toBe("pool-2")
  })

  it("falls back to the first position when selection is unavailable", () => {
    expect(selectIndexedPosition(positions, null)?.id).toBe(1)
    expect(selectIndexedPosition(positions, 99)?.id).toBe(1)
  })
})

describe("filterSortIndexedPositions", () => {
  it("searches by pool id and position id", () => {
    expect(
      filterSortIndexedPositions(positions, { query: "pool-2", status: "all", sort: "index" }).map((p) => p.id),
    ).toEqual([2])
    expect(
      filterSortIndexedPositions(positions, { query: "#3", status: "all", sort: "index" }).map((p) => p.id),
    ).toEqual([3])
  })

  it("groups by indexed range status and never guesses unknown positions", () => {
    expect(
      filterSortIndexedPositions(positions, { query: "", status: "in_range", sort: "index" }).map((p) => p.id),
    ).toEqual([2])
    expect(
      filterSortIndexedPositions(positions, { query: "", status: "below_range", sort: "index" }).map((p) => p.id),
    ).toEqual([1])
    expect(
      filterSortIndexedPositions(positions, { query: "", status: "unknown", sort: "index" }).map((p) => p.id),
    ).toEqual([3])
  })

  it("sorts by liquidity and width while preserving input order by default", () => {
    expect(
      filterSortIndexedPositions(positions, { query: "", status: "all", sort: "liquidity_desc" }).map((p) => p.id),
    ).toEqual([2, 3, 1])
    expect(
      filterSortIndexedPositions(positions, { query: "", status: "all", sort: "width_desc" }).map((p) => p.id),
    ).toEqual([2, 1, 3])
    expect(filterSortIndexedPositions(positions, { query: "", status: "all", sort: "index" })).toEqual(positions)
  })
})
