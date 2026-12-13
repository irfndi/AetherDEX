/**
 * Summarize a Vitest JSON report into a per-file runtime top-N table.
 *
 * Input is the `--reporter=json` output: testResults[] carries per-file
 * startTime/endTime (wall-clock incl. module load inside the worker) and
 * per-assertion durations. Ranking uses file wall time (endTime - startTime);
 * the summed assertion time is shown alongside so import/setup cost is visible.
 * Files run in parallel workers, so wall times overlap — treat this as a
 * relative hotspot ranking, not additive CPU time.
 *
 * Usage: bun tooling/perf/summarize-vitest.ts <vitest.json> [--top=10] [--strip=<abs-prefix>]
 */

import { readFile } from "node:fs/promises"
import process from "node:process"

interface AssertionResult {
  readonly duration?: number
}

interface FileResult {
  readonly name: string
  readonly startTime?: number
  readonly endTime?: number
  readonly status?: string
  readonly assertionResults?: readonly AssertionResult[]
}

interface VitestJson {
  readonly testResults?: readonly FileResult[]
  readonly startTime?: number
}

const jsonPath = process.argv[2]
if (jsonPath === undefined) {
  console.error("usage: summarize-vitest.ts <vitest.json> [--top=N] [--strip=<prefix>]")
  process.exit(2)
}

let top = 10
let strip = ""
for (const arg of process.argv.slice(3)) {
  if (arg.startsWith("--top=")) top = Number.parseInt(arg.slice("--top=".length), 10)
  else if (arg.startsWith("--strip=")) strip = arg.slice("--strip=".length)
}
if (!Number.isFinite(top) || top <= 0) top = 10

const report = JSON.parse(await readFile(jsonPath, "utf8")) as VitestJson
const files = report.testResults ?? []

interface Row {
  readonly file: string
  readonly wallMs: number
  readonly testMs: number
  readonly tests: number
  readonly status: string
}

const rows: Row[] = files.map((file) => {
  const testMs = (file.assertionResults ?? []).reduce((sum, a) => sum + (a.duration ?? 0), 0)
  const wallMs = file.startTime !== undefined && file.endTime !== undefined ? file.endTime - file.startTime : testMs
  const name = strip.length > 0 && file.name.startsWith(strip) ? file.name.slice(strip.length) : file.name
  return { file: name, wallMs, testMs, tests: file.assertionResults?.length ?? 0, status: file.status ?? "?" }
})

rows.sort((a, b) => b.wallMs - a.wallMs)
const shown = rows.slice(0, top)

console.log(`| # | file | wall ms | test ms | tests | status |`)
console.log(`|---|------|---------|---------|-------|--------|`)
shown.forEach((row, i) => {
  console.log(
    `| ${i + 1} | ${row.file} | ${row.wallMs.toFixed(1)} | ${row.testMs.toFixed(1)} | ${row.tests} | ${row.status} |`,
  )
})
console.log(
  `\n${files.length} files total; top ${shown.length} shown by file wall time (endTime-startTime from Vitest JSON reporter).`,
)
