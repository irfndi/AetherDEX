#!/usr/bin/env node
// Static-analysis gates for AetherDEX: import boundaries, illegal-state
// patterns, and unused-export (dead code) detection.
//
// Zero dependencies: runs under Bun or Node with the stdlib only. See
// docs/static-analysis.md for the rationale (why not knip / dependency-cruiser),
// the rule list, and how the baseline ratchet works.
//
// Usage:
//   node tooling/static-analysis/check.mjs [--mode all|boundaries|illegal|dead]
//       [--root DIR] [--baseline FILE] [--update-baseline] [--json]
//
// Exit code 1 when a finding is NEW relative to baseline.json (a new boundary
// violation, an increased per-file illegal-state count, or a new unused
// export). Stale baseline entries (findings that were fixed) warn but pass.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = dirname(fileURLToPath(import.meta.url))

const args = process.argv.slice(2)
const flagValue = (name, fallback) => {
  const idx = args.indexOf(name)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
}
const hasFlag = (name) => args.includes(name)

const mode = flagValue("--mode", "all")
const root = resolve(flagValue("--root", join(scriptDir, "..", "..")))
const baselinePath = resolve(flagValue("--baseline", join(root, "tooling", "static-analysis", "baseline.json")))
const updateBaseline = hasFlag("--update-baseline")
const jsonOut = hasFlag("--json")

if (!["all", "boundaries", "illegal", "dead"].includes(mode)) {
  console.error(`unknown --mode "${mode}" (expected all|boundaries|illegal|dead)`)
  process.exit(2)
}

const rel = (abs) => relative(root, abs).split(sep).join("/")

const SKIP_DIRS = new Set(["node_modules", "dist", ".wrangler", ".git", "coverage", "out", "cache"])
const GENERATED = new Set(["routeTree.gen.ts", "worker-configuration.d.ts"])

// Production source trees scanned by the illegal-state and boundary gates.
// Test files are excluded: mocks legitimately use casts (see baseline docs).
const PROD_ROOTS = ["apps/web/src", "apps/api/src", "packages/shared/src", "src"]

const isTestFile = (p) => /(^|\/)(__tests__|test|tests|e2e)(\/|$)/.test(p) || /\.(test|spec)\.[tj]sx?$/.test(p)

function walk(dirAbs, acc = []) {
  if (!existsSync(dirAbs)) return acc
  for (const entry of readdirSync(dirAbs)) {
    if (SKIP_DIRS.has(entry)) continue
    const abs = join(dirAbs, entry)
    if (statSync(abs).isDirectory()) walk(abs, acc)
    else acc.push(abs)
  }
  return acc
}

function listProdFiles() {
  const files = []
  for (const r of PROD_ROOTS) {
    for (const abs of walk(join(root, r))) {
      if (!/\.[tj]sx?$/.test(abs)) continue
      const p = rel(abs)
      if (GENERATED.has(abs.split(sep).pop())) continue
      if (isTestFile(p)) continue
      files.push({ abs, rel: p, text: readFileSync(abs, "utf8") })
    }
  }
  return files.sort((a, b) => (a.rel < b.rel ? -1 : 1))
}

// ---------------------------------------------------------------------------
// Import extraction
// ---------------------------------------------------------------------------

const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g

function importsOf(text) {
  const specs = []
  for (const m of text.matchAll(IMPORT_RE)) specs.push(m[1])
  return specs
}

// ---------------------------------------------------------------------------
// Boundary gate
// ---------------------------------------------------------------------------

// Workspace roots: a relative import that resolves outside its own workspace
// root is a cross-workspace import and must go through the package name.
const WORKSPACES = [
  { name: "web", root: "apps/web" },
  { name: "api", root: "apps/api" },
  { name: "shared", root: "packages/shared" },
  { name: "contracts", root: "packages/contracts" },
  { name: "root", root: "" },
]

function workspaceOf(relPath) {
  let best = null
  for (const ws of WORKSPACES) {
    if (ws.root === "" || relPath === ws.root || relPath.startsWith(`${ws.root}/`)) {
      if (!best || ws.root.length > best.root.length) best = ws
    }
  }
  return best
}

const SHARED_ALLOWED_EXACT = new Set(["effect"])
const SHARED_ALLOWED_PREFIXES = ["effect/", "@aetherdex/shared", "./", "../"]
// Server-only packages that must never be reachable from browser code.
const WEB_FORBIDDEN_PREFIXES = ["hono", "@effect/sql-d1", "@hono/", "wrangler", "server-only"]
const WEB_FORBIDDEN_NODE = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:net"])
const API_FORBIDDEN_PREFIXES = ["react", "react-dom", "wagmi", "@wagmi/", "@reown/", "framer-motion", "daisyui", "next"]

function checkBoundaries(files) {
  const findings = []
  for (const file of files) {
    const ws = workspaceOf(file.rel)
    const dirAbs = dirname(file.abs)
    for (const spec of importsOf(file.text)) {
      const hit = (rule) => findings.push({ file: file.rel, spec, rule })

      // Cross-app by absolute/path segment or unpublished app package name.
      if (/(^|\/)apps\/api(\/|$)/.test(spec) || spec === "@aetherdex/api" || spec.startsWith("@aetherdex/api/")) {
        hit("boundary/cross-app-import-api")
        continue
      }
      if (/(^|\/)apps\/web(\/|$)/.test(spec) || spec === "@aetherdex/web" || spec.startsWith("@aetherdex/web/")) {
        hit("boundary/cross-app-import-web")
        continue
      }

      if (spec.startsWith(".")) {
        const targetAbs = resolve(dirAbs, spec)
        const targetRel = rel(targetAbs)
        const targetWs = workspaceOf(targetRel)
        if (targetWs && ws && targetWs.name !== ws.name) {
          // Cross-workspace relative imports bypass the package boundary;
          // the only sanctioned cross-workspace edge is @aetherdex/shared.
          hit("boundary/cross-workspace-relative")
        }
        continue
      }

      if (spec.startsWith("@/")) continue // own-workspace alias (@ -> ./src in web/api)

      if (ws?.name === "shared") {
        const allowed =
          SHARED_ALLOWED_EXACT.has(spec) || SHARED_ALLOWED_PREFIXES.some((p) => spec === p || spec.startsWith(p))
        if (!allowed) hit("boundary/shared-imports-app-or-platform")
        continue
      }

      if (ws?.name === "web") {
        if (WEB_FORBIDDEN_NODE.has(spec) || WEB_FORBIDDEN_PREFIXES.some((p) => spec === p || spec.startsWith(p))) {
          hit("boundary/web-imports-server")
        }
        continue
      }

      if (ws?.name === "api") {
        if (API_FORBIDDEN_PREFIXES.some((p) => spec === p || spec.startsWith(p))) {
          hit("boundary/api-imports-web-ui")
        }
      }
    }
  }
  findings.sort((a, b) => `${a.file}:${a.rule}:${a.spec}`.localeCompare(`${b.file}:${b.rule}:${b.spec}`))
  return findings
}

// ---------------------------------------------------------------------------
// Illegal-state gate
// ---------------------------------------------------------------------------

const ANY_PATTERNS = [
  /\bas\s+any\b/g,
  /:\s*any\b/g,
  /<\s*any\s*>/g,
  /\bany\s*\[\s*\]/g,
  /Array\s*<\s*any\s*>/g,
  /Promise\s*<\s*any\s*>/g,
  /Record\s*<\s*string\s*,\s*any\s*>/g,
]

const ILLEGAL_RULES = [
  {
    id: "illegal/explicit-any",
    count: (line) => ANY_PATTERNS.reduce((n, re) => n + [...line.matchAll(re)].length, 0),
  },
  {
    id: "illegal/double-cast",
    count: (line) => [...line.matchAll(/\bas\s+unknown\s+as\b/g)].length,
  },
  {
    id: "illegal/non-null-assertion",
    count: (line) => {
      let n = [...line.matchAll(/[\w$)\]]\s*!(?!=)\s*(?:\.|\[|\(|,|;|\?)/g)].length
      // `const x = foo!` at end of line (assertion with nothing after it)
      if (/[\w$)\]]\s*!(?!=)\s*(?:\/\/.*)?$/.test(line) && !/!(?!=)\s*(?:\.|\[|\(|,|;|\?)/.test(line)) n += 1
      return n
    },
  },
  {
    id: "illegal/stringly-chain-id",
    count: (line) => [...line.matchAll(/\bchainId\s*\??\s*:\s*string\b/g)].length,
  },
  {
    id: "illegal/stringly-id",
    count: (line) =>
      [...line.matchAll(/\b(?:tokenAddress|poolId|token0Address|token1Address|hookAddress)\s*\??\s*:\s*string\b/g)]
        .length,
  },
  {
    id: "illegal/zero-address-literal",
    count: (line) => {
      if (/(export\s+)?const\s+[A-Z0-9_]+\s*(?::[^=]+)?=/.test(line)) return 0
      return [...line.matchAll(/0x0{40}\b/g)].length
    },
  },
  {
    id: "illegal/suppression-without-reason",
    count: (line) => {
      let n = 0
      if (/biome-ignore\b(?![^\n]*:\s*\S)/.test(line)) n += 1
      if (/\/\*\s*@ts-(?:ignore|nocheck|expect-error)\s*(?:\*\/)?\s*$/.test(line)) n += 1
      if (/\/\/\s*@ts-(?:ignore|nocheck|expect-error)\s*$/.test(line)) n += 1
      return n
    },
  },
]

function checkIllegal(files) {
  // counts[file][rule] = n, plus locations for the report
  const counts = {}
  const locations = []
  for (const file of files) {
    const lines = file.text.split("\n")
    lines.forEach((line, i) => {
      for (const rule of ILLEGAL_RULES) {
        const n = rule.count(line)
        if (n > 0) {
          counts[file.rel] ??= {}
          counts[file.rel][rule.id] = (counts[file.rel][rule.id] ?? 0) + n
          locations.push({ file: file.rel, line: i + 1, rule: rule.id, text: line.trim().slice(0, 140) })
        }
      }
    })
  }
  return { counts, locations }
}

// ---------------------------------------------------------------------------
// Dead-code (unused export) gate
// ---------------------------------------------------------------------------

// Files whose exports are entry points by framework convention and are never
// "unused" even when no other source file names them.
const ENTRYPOINT_PATTERNS = [
  /(^|\/)routes\//, // TanStack file-based routes (Route export is consumed by routeTree.gen.ts)
  /(^|\/)main\.tsx$/,
  /^apps\/api\/src\/index\.ts$/, // Worker entry: DO classes named in wrangler.jsonc, default export
  /^apps\/api\/src\/workers\/index\.ts$/,
  /^packages\/shared\/src\/index\.ts$/, // barrel
  /^src\/index\.ts$/,
]

const CORPUS_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".jsonc", ".toml", ".yml", ".yaml"])

/**
 * Corpus of texts an export name may be referenced from: all workspace source,
 * tests, and config (wrangler.jsonc names Durable Object classes by string).
 * Docs and this tool's own baseline/fixtures are excluded so prose cannot
 * make dead code look used.
 */
function buildCorpus() {
  const corpus = []
  const roots = ["apps", "packages/shared", "src", "infra"]
  for (const r of roots) {
    for (const abs of walk(join(root, r))) {
      const ext = abs.slice(abs.lastIndexOf("."))
      if (!CORPUS_EXTS.has(ext)) continue
      const p = rel(abs)
      if (GENERATED.has(abs.split(sep).pop())) continue
      if (p === "tooling/static-analysis/baseline.json") continue
      if (abs.endsWith("bun.lock")) continue
      corpus.push({ rel: p, text: readFileSync(abs, "utf8") })
    }
  }
  // Workers/CI config at the repo root can reference entrypoint symbols.
  for (const abs of walk(root)) {
    const p = rel(abs)
    if (p.split("/").length > 3) continue
    if (p.startsWith("tooling/static-analysis/")) continue
    if (!CORPUS_EXTS.has(abs.slice(abs.lastIndexOf(".")))) continue
    if (corpus.some((c) => c.rel === p)) continue
    corpus.push({ rel: p, text: readFileSync(abs, "utf8") })
  }
  return corpus
}

function definedExports(file) {
  const names = new Set()
  const text = file.text
  for (const m of text.matchAll(
    /^export\s+(?:declare\s+)?(?:const|let|var|function|class|type|interface|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    names.add(m[1])
  }
  for (const m of text.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "")
      if (!cleaned) continue
      const bits = cleaned.split(/\s+as\s+/)
      names.add(bits[bits.length - 1].trim())
    }
  }
  return [...names]
}

function checkDead(files, corpus) {
  const dead = []
  for (const file of files) {
    if (ENTRYPOINT_PATTERNS.some((re) => re.test(file.rel))) continue
    for (const name of definedExports(file)) {
      if (name === "Route") continue
      // Export names are identifiers ([A-Za-z0-9_$]); only "$" needs escaping.
      const word = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`)
      const usedElsewhere = corpus.some((c) => c.rel !== file.rel && c.text.includes(name) && word.test(c.text))
      if (!usedElsewhere) dead.push(`${file.rel}:${name}`)
    }
  }
  dead.sort()
  return dead
}

// ---------------------------------------------------------------------------
// Baseline ratchet
// ---------------------------------------------------------------------------

function loadBaseline() {
  if (!existsSync(baselinePath)) return { boundaries: [], illegal: {}, deadExports: [] }
  const parsed = JSON.parse(readFileSync(baselinePath, "utf8"))
  return {
    boundaries: parsed.boundaries ?? [],
    illegal: parsed.illegal ?? {},
    deadExports: parsed.deadExports ?? [],
  }
}

const boundaryKey = (f) => `${f.file} -> ${f.spec} [${f.rule}]`

function evaluate(current, baseline, activeMode) {
  const failures = []
  const warnings = []
  const runBoundaries = activeMode === "all" || activeMode === "boundaries"
  const runIllegal = activeMode === "all" || activeMode === "illegal"
  const runDead = activeMode === "all" || activeMode === "dead"

  if (runBoundaries) {
    const curB = new Set(current.boundaries.map(boundaryKey))
    const baseB = new Set(baseline.boundaries)
    for (const k of curB) if (!baseB.has(k)) failures.push(`boundary NEW ${k}`)
    for (const k of baseB) if (!curB.has(k)) warnings.push(`boundary STALE (fixed?) ${k} — run --update-baseline`)
  }

  if (runIllegal) {
    for (const [file, rules] of Object.entries(current.illegal.counts)) {
      for (const [rule, n] of Object.entries(rules)) {
        const allowed = baseline.illegal[file]?.[rule] ?? 0
        if (n > allowed) failures.push(`illegal NEW ${file} ${rule}: ${n} > baseline ${allowed}`)
      }
    }
    for (const [file, rules] of Object.entries(baseline.illegal)) {
      for (const [rule, n] of Object.entries(rules)) {
        const now = current.illegal.counts[file]?.[rule] ?? 0
        if (now < n) warnings.push(`illegal STALE ${file} ${rule}: ${now} < baseline ${n} — run --update-baseline`)
      }
    }
  }

  if (runDead) {
    const curD = new Set(current.deadExports)
    const baseD = new Set(baseline.deadExports)
    for (const k of curD) if (!baseD.has(k)) failures.push(`dead NEW unused export ${k}`)
    for (const k of baseD) if (!curD.has(k)) warnings.push(`dead STALE (fixed?) ${k} — run --update-baseline`)
  }

  return { failures, warnings }
}

function sortedIllegalCounts(counts) {
  const illegal = {}
  for (const file of Object.keys(counts).sort()) {
    illegal[file] = {}
    for (const rule of Object.keys(counts[file]).sort()) {
      illegal[file][rule] = counts[file][rule]
    }
  }
  return illegal
}

function writeBaseline(current, activeMode, existing) {
  // Single-mode updates preserve the sections that were not run, so a
  // `--mode dead --update-baseline` cannot wipe the illegal-state baseline.
  const runBoundaries = activeMode === "all" || activeMode === "boundaries"
  const runIllegal = activeMode === "all" || activeMode === "illegal"
  const runDead = activeMode === "all" || activeMode === "dead"
  const body = {
    $comment:
      "Generated by tooling/static-analysis/check.mjs --update-baseline. Ratchet baseline: the gate fails on NEW findings or count increases beyond this file. Shrink it by fixing findings, then re-run --update-baseline. See docs/static-analysis.md.",
    boundaries: runBoundaries ? current.boundaries.map(boundaryKey).sort() : existing.boundaries,
    illegal: runIllegal ? sortedIllegalCounts(current.illegal.counts) : existing.illegal,
    deadExports: runDead ? [...current.deadExports].sort() : existing.deadExports,
  }
  writeFileSync(baselinePath, `${JSON.stringify(body, null, 2)}\n`)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const files = listProdFiles()
  const current = { boundaries: [], illegal: { counts: {}, locations: [] }, deadExports: [] }

  if (mode === "all" || mode === "boundaries") current.boundaries = checkBoundaries(files)
  if (mode === "all" || mode === "illegal") current.illegal = checkIllegal(files)
  if (mode === "all" || mode === "dead") current.deadExports = checkDead(files, buildCorpus())

  if (updateBaseline) {
    writeBaseline(current, mode, loadBaseline())
    console.log(`baseline updated: ${baselinePath}`)
    console.log(
      `  boundaries=${current.boundaries.length} illegalFiles=${Object.keys(current.illegal.counts).length} deadExports=${current.deadExports.length}`,
    )
    return 0
  }

  const baseline = loadBaseline()
  const { failures, warnings } = evaluate(current, baseline, mode)

  const illegalTotal = Object.values(current.illegal.counts).reduce(
    (sum, rules) => sum + Object.values(rules).reduce((a, b) => a + b, 0),
    0,
  )
  const summary = {
    mode,
    filesScanned: files.length,
    boundaries: current.boundaries.length,
    illegalFindings: mode === "dead" ? 0 : illegalTotal,
    deadExports: current.deadExports.length,
    newFindings: failures.length,
    staleBaselineEntries: warnings.length,
  }

  if (jsonOut) {
    console.log(JSON.stringify({ summary, failures, warnings, illegalLocations: current.illegal.locations }, null, 2))
  } else {
    console.log("static-analysis gate")
    console.log(`  mode=${mode} files=${files.length}`)
    console.log(
      `  boundaries=${summary.boundaries} illegal=${summary.illegalFindings} deadExports=${summary.deadExports}`,
    )
    console.log(`  baseline=${rel(baselinePath)}`)
    for (const f of failures) console.log(`FAIL ${f}`)
    for (const w of warnings) console.log(`WARN ${w}`)
    if (failures.length === 0) console.log("PASS no new findings beyond baseline")
    else console.log(`FAIL ${failures.length} new finding(s) beyond baseline`)
  }
  return failures.length > 0 ? 1 : 0
}

process.exit(main())
