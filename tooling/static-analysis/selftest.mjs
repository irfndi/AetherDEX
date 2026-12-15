#!/usr/bin/env node
// Self-test for check.mjs: proves each gate mode catches a planted violation
// and passes on a clean tree. Runs against a throwaway fixture root, never
// the real repo. Wired as `bun run check:static:selftest`.

import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const checkPath = join(dirname(fileURLToPath(import.meta.url)), "check.mjs")

function write(rootDir, relPath, content) {
  const abs = join(rootDir, relPath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

function runGate(rootDir) {
  const result = spawnSync(process.execPath, [checkPath, "--root", rootDir, "--mode", "all"], {
    encoding: "utf8",
  })
  return { status: result.status, stdout: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

function makeFixture(mutate) {
  const rootDir = mkdtempSync(join(tmpdir(), "aetherdex-static-"))
  const emptyBaseline = JSON.stringify({ boundaries: [], illegal: {}, deadExports: [] }, null, 2)
  write(rootDir, "tooling/static-analysis/baseline.json", emptyBaseline)
  // Clean baseline tree: web may import @aetherdex/shared; shared imports only effect.
  write(rootDir, "packages/shared/src/index.ts", 'export * from "./brands"\n')
  write(
    rootDir,
    "packages/shared/src/brands.ts",
    'import { Schema } from "effect"\nexport const brandCheck = Schema.String\n',
  )
  write(
    rootDir,
    "apps/web/src/lib/ok.ts",
    'import { brandCheck } from "@aetherdex/shared"\nexport const usedValue = brandCheck\nexport function useIt() { return usedValue }\n',
  )
  write(
    rootDir,
    "apps/web/src/main.tsx",
    'import { usedValue, useIt } from "./lib/ok"\nuseIt()\nconsole.log(usedValue)\n',
  )
  write(rootDir, "apps/api/src/index.ts", "export const app = {}\n")
  if (mutate) mutate(rootDir)
  return rootDir
}

const cases = [
  {
    name: "clean tree passes",
    mutate: null,
    expectStatus: 0,
    expectIncludes: ["PASS no new findings"],
  },
  {
    name: "boundary: web importing api internals is caught",
    mutate: (rootDir) =>
      write(rootDir, "apps/web/src/lib/bad.ts", 'import { app } from "../../../api/src/index"\nexport const x = app\n'),
    expectStatus: 1,
    expectIncludes: ["boundary/cross-workspace-relative"],
  },
  {
    name: "boundary: shared importing react is caught",
    mutate: (rootDir) =>
      write(rootDir, "packages/shared/src/bad.ts", 'import React from "react"\nexport const el = React\n'),
    expectStatus: 1,
    expectIncludes: ["boundary/shared-imports-app-or-platform"],
  },
  {
    name: "illegal: explicit any + stringly chain id + double cast are caught",
    mutate: (rootDir) =>
      write(
        rootDir,
        "apps/api/src/services/bad.ts",
        "export function bad(chainId: string, input: any) { return input as unknown as string }\n",
      ),
    expectStatus: 1,
    expectIncludes: ["illegal/explicit-any", "illegal/stringly-chain-id", "illegal/double-cast"],
  },
  {
    name: "illegal: non-null assertion is caught",
    mutate: (rootDir) =>
      write(
        rootDir,
        "apps/api/src/services/bad2.ts",
        "declare const maybe: string | null\nexport const v = maybe!.length\n",
      ),
    expectStatus: 1,
    expectIncludes: ["illegal/non-null-assertion"],
  },
  {
    name: "dead: unused export is caught, used export is not",
    mutate: (rootDir) =>
      write(rootDir, "apps/web/src/lib/dead.ts", "export const neverUsedAnywhere = 1\nexport const alsoUsed = 2\n"),
    expectStatus: 1,
    expectIncludes: ["dead NEW unused export apps/web/src/lib/dead.ts:neverUsedAnywhere"],
  },
]

let failed = 0
for (const c of cases) {
  const rootDir = makeFixture(c.mutate)
  try {
    const { status, stdout } = runGate(rootDir)
    const missing = c.expectIncludes.filter((s) => !stdout.includes(s))
    const ok = status === c.expectStatus && missing.length === 0
    console.log(`${ok ? "PASS" : "FAIL"} ${c.name} (exit=${status})`)
    if (!ok) {
      failed += 1
      if (missing.length > 0) console.log(`  missing expected output: ${missing.join(", ")}`)
      console.log(stdout)
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.log(`selftest FAILED (${failed}/${cases.length})`)
  process.exit(1)
}
console.log(`selftest PASS (${cases.length}/${cases.length})`)
