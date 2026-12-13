#!/usr/bin/env node
// BR: measure dist/ sizes (raw / gzip / brotli) per file, plus the initial
// payload implied by dist/index.html (entry script + modulepreloads + css).
// Usage: node scripts/measure-bundle.mjs [distDir]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

const distDir = process.argv[2] ?? join(process.cwd(), "dist")
if (!existsSync(distDir)) {
  console.error(`No dist at ${distDir} — run vite build first`)
  process.exit(1)
}
function walk(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}
const files = walk(distDir)
  .map((p) => {
    const buf = readFileSync(p)
    return {
      file: relative(distDir, p),
      raw: buf.length,
      gzip: gzipSync(buf, { level: 9 }).length,
      brotli: p.endsWith(".map") ? 0 : brotliCompressSync(buf, { quality: 5 }).length,
    }
  })
  .sort((a, b) => b.raw - a.raw)

const fmt = (n) => `${(n / 1024).toFixed(1)} KiB`
console.log(`${"file".padEnd(62)} ${"raw".padStart(11)} ${"gzip".padStart(11)} ${"brotli".padStart(11)}`)
for (const f of files)
  console.log(
    `${f.file.padEnd(62)} ${fmt(f.raw).padStart(11)} ${fmt(f.gzip).padStart(11)} ${fmt(f.brotli).padStart(11)}`,
  )

const sum = (pred, k) => files.filter(pred).reduce((s, f) => s + f[k], 0)
const isJs = (f) => /\.(js|mjs)$/.test(f.file)
const isMap = (f) => f.file.endsWith(".map")
const isCss = (f) => f.file.endsWith(".css")
const jsFiles = files.filter((f) => isJs(f) && !isMap(f))
const totals = {
  all: { raw: sum(() => true, "raw"), gzip: sum(() => true, "gzip"), brotli: sum(() => true, "brotli") },
  js: {
    raw: sum((f) => isJs(f) && !isMap(f), "raw"),
    gzip: sum((f) => isJs(f) && !isMap(f), "gzip"),
    brotli: sum((f) => isJs(f) && !isMap(f), "brotli"),
  },
  jsMaps: { raw: sum(isMap, "raw"), gzip: sum(isMap, "gzip") },
  css: { raw: sum(isCss, "raw"), gzip: sum(isCss, "gzip"), brotli: sum(isCss, "brotli") },
}

// Initial payload: assets referenced from index.html (script src + modulepreload + stylesheet)
const byName = new Map(files.map((f) => [f.file, f]))
const initial = { raw: 0, gzip: 0, brotli: 0 }
const initialFiles = []
const indexHtml = join(distDir, "index.html")
if (existsSync(indexHtml)) {
  const html = readFileSync(indexHtml, "utf8")
  for (const m of html.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))"/g)) {
    const f = byName.get(m[1])
    if (f) {
      initialFiles.push(m[1])
      initial.raw += f.raw
      initial.gzip += f.gzip
      initial.brotli += f.brotli
    }
  }
}
console.log("\nTOTALS")
for (const [k, v] of Object.entries(totals))
  console.log(`${k}: raw=${fmt(v.raw)} gzip=${fmt(v.gzip)}${v.brotli ? ` brotli=${fmt(v.brotli)}` : ""}`)
console.log(`jsChunks=${jsFiles.length}`)
console.log(`initial (index.html refs): ${initialFiles.join(", ") || "(none)"}`)
console.log(`initial: raw=${fmt(initial.raw)} gzip=${fmt(initial.gzip)} brotli=${fmt(initial.brotli)}`)
console.log("JSON " + JSON.stringify({ totals, initial, initialFiles, files }))
