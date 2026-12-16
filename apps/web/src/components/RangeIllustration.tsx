/**
 * Illustrative price range. The bars are decorative, and the labels plus
 * caption carry the meaning. Each label sits in its own grid cell with its
 * tick, so at narrow widths the text wraps inside its column instead of
 * colliding with its neighbours in a single row.
 */
const RANGE_BARS = [18, 38, 62, 84, 100, 92, 74, 58, 40, 24]
const PEAK_INDEX = 4

const LABELS = [
  {
    text: "Lower price",
    tickClassName: "h-2.5 w-px bg-base-content/50",
    itemClassName: "text-left text-base-content/80",
    tickPositionClassName: "",
  },
  {
    text: "Current price",
    tickClassName: "h-3.5 w-0.5 bg-accent",
    itemClassName: "text-center font-medium text-base-content",
    tickPositionClassName: "mx-auto",
  },
  {
    text: "Upper price",
    tickClassName: "h-2.5 w-px bg-base-content/50",
    itemClassName: "text-right text-base-content/80",
    tickPositionClassName: "ml-auto",
  },
] as const

export function RangeIllustration() {
  // daisyUI styles `.card figure` as a centered flex row for cover images.
  // The full-width wrapper is the single flex item, so the diagram keeps the
  // card width and stacks vertically instead of shrinking into one row.
  return (
    <figure className="min-w-0">
      <div className="w-full min-w-0">
        <div className="flex h-36 items-end gap-1.5 sm:gap-2" aria-hidden="true">
          {RANGE_BARS.map((height, index) => (
            <div
              key={index}
              style={{ height: `${height}%` }}
              className={`flex-1 rounded-t-sm ${index === PEAK_INDEX ? "bg-accent" : "bg-primary/70"}`}
            />
          ))}
        </div>
        <ul className="mt-2 grid grid-cols-3 gap-3 border-t border-base-content/15">
          {LABELS.map((label) => (
            <li key={label.text} className={`min-w-0 text-xs leading-snug ${label.itemClassName}`}>
              <span
                aria-hidden="true"
                className={`mb-1.5 block ${label.tickPositionClassName} ${label.tickClassName}`}
              />
              {label.text}
            </li>
          ))}
        </ul>
        <figcaption className="mt-3 text-sm leading-relaxed text-base-content/70">
          You choose the lower and upper price. Your liquidity earns pool fees only while the market price stays inside
          that range. Illustration of a range, not live data.
        </figcaption>
      </div>
    </figure>
  )
}
