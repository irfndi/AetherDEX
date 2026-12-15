#!/usr/bin/env node
// Self-test for check-mainnet-readiness.mjs: proves the guard passes a
// fully configured production fixture and fails placeholder fixtures with
// actionable messages. Runs against throwaway temp roots, never the real
// wrangler config. Run:
//   node tooling/scripts/check-mainnet-readiness.selftest.mjs

import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const guardPath = join(dirname(fileURLToPath(import.meta.url)), "check-mainnet-readiness.mjs")

const ADDRESS = {
  router: "0x1111111111111111111111111111111111111111",
  treasury: "0x2222222222222222222222222222222222222222",
  poolManager: "0x3333333333333333333333333333333333333333",
  stateView: "0x4444444444444444444444444444444444444444",
  factory: "0x5555555555555555555555555555555555555555",
  hook: "0x6666666666666666666666666666666666666666",
  tpsl: "0x7777777777777777777777777777777777777777",
}

function productionVars(overrides = {}) {
  return {
    CHAIN_ID: "4663",
    SUPPORTED_CHAIN_IDS: "4663,46630",
    ENVIRONMENT: "production",
    SIWE_DOMAIN: "aetherdex.io",
    SIWE_URI: "https://aetherdex.io",
    TOKEN_LIST_URL: "https://tokens.uniswap.org",
    RPC_URL: "https://rpc.chain-provider.net/v2/test-key",
    ROBINHOOD_RPC_URL: "",
    ROUTER_ADDRESS: ADDRESS.router,
    TREASURY_ADDRESS: ADDRESS.treasury,
    POOL_MANAGER_ADDRESS: ADDRESS.poolManager,
    STATE_VIEW_ADDRESS: ADDRESS.stateView,
    FACTORY_ADDRESS: ADDRESS.factory,
    AETHER_HOOK_ADDRESS: ADDRESS.hook,
    TPSL_ADDRESS: ADDRESS.tpsl,
    V3_EXECUTOR_ADDRESS: "0x8888888888888888888888888888888888888888",
    INDEXER_ENABLED: "true",
    QUOTE_ENGINE_MODE: "v4",
    KEEPER_ALLOW_PUBLIC_SUBMISSION: "false",
    KEEPER_MAX_GAS_PRICE_GWEI: "50",
    PRIVATE_TX_RELAY_URL: "https://relay.chain-provider.net",
    MEV_PROTECTION_MODE: "private",
    ...overrides,
  }
}

function bindings(overrides = {}) {
  return {
    d1_databases: [
      {
        binding: "DB",
        database_name: "aetherdex-main-production",
        database_id: "11111111-2222-4333-8444-555555555555",
      },
    ],
    kv_namespaces: [{ binding: "CACHE", id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
    r2_buckets: [{ binding: "STORAGE", bucket_name: "aetherdex-storage-production" }],
    durable_objects: {
      bindings: [
        { name: "ORDER_BOOK", class_name: "OrderBookDO" },
        { name: "WEBSOCKET_HUB", class_name: "WebSocketHubDO" },
        { name: "SIWE_NONCE", class_name: "SiweNonceDO" },
        { name: "VOLUME_ALERT_HUB", class_name: "VolumeAlertHubDO" },
        { name: "COUNTER", class_name: "AtomicCounterDO" },
      ],
    },
    queues: {
      producers: [
        { queue: "price-refresh-production", binding: "PRICE_QUEUE" },
        { queue: "trade-settlement-production", binding: "SETTLE_QUEUE" },
        { queue: "keeper-jobs-production", binding: "KEEPER_QUEUE" },
      ],
    },
    ...overrides,
  }
}

function write(rootDir, relPath, content) {
  const abs = join(rootDir, relPath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

function makeFixture(mutate) {
  const rootDir = mkdtempSync(join(tmpdir(), "aetherdex-mainnet-guard-"))
  const config = {
    name: "aetherdex-api",
    env: {
      production: {
        name: "aetherdex-api-prod",
        vars: productionVars(),
        ...bindings(),
      },
    },
  }
  // Raw JSONC text with a comment and a trailing comma proves the parser
  // handles wrangler.jsonc syntax, not just strict JSON.
  const rawConfig = `{
  // fixture production config
  "name": "aetherdex-api",
  "env": ${JSON.stringify(config.env, null, 2)},
}
`
  write(rootDir, "apps/api/wrangler.jsonc", rawConfig)
  write(
    rootDir,
    "apps/api/src/index.ts",
    "export const headers = { secureHeaders: true, strictTransportSecurity: 'max-age=31536000', frameAncestors: [\"'none'\"] }\n",
  )
  write(
    rootDir,
    "apps/web/public/_headers",
    [
      "/*",
      "  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'",
      "  Strict-Transport-Security: max-age=31536000; includeSubDomains",
      "  X-Content-Type-Options: nosniff",
      "  X-Frame-Options: DENY",
      "",
    ].join("\n"),
  )
  if (mutate) mutate(rootDir)
  return rootDir
}

function rewriteConfig(rootDir, mutateConfig) {
  const path = join(rootDir, "apps/api/wrangler.jsonc")
  const config = JSON.parse(
    readFileSync(path, "utf8")
      .replace(/\/\/ fixture production config\n/, "")
      .replace(/,\s*}\s$/, "}"),
  )
  mutateConfig(config)
  writeFileSync(path, JSON.stringify(config, null, 2))
}

function runGuard(rootDir, extraArgs = [], envOverrides = {}) {
  const env = { ...process.env, ...envOverrides }
  for (const key of ["KEEPER_PRIVATE_KEY", "KEEPER_RPC_URL"]) {
    if (!(key in envOverrides)) delete env[key]
  }
  const result = spawnSync(process.execPath, [guardPath, "--root", rootDir, ...extraArgs], {
    encoding: "utf8",
    env,
  })
  return { status: result.status, stdout: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

const cases = [
  {
    name: "fully configured production fixture passes",
    run: (rootDir) => runGuard(rootDir),
    expectStatus: 0,
    expectIncludes: ["PASS production has no blocking failures"],
  },
  {
    name: "json output reports ok for the passing fixture",
    run: (rootDir) => runGuard(rootDir, ["--json"]),
    expectStatus: 0,
    expectIncludes: ['"ok": true'],
  },
  {
    name: "placeholder bindings and empty addresses fail with fixes",
    mutate: (rootDir) =>
      rewriteConfig(rootDir, (config) => {
        config.env.production.d1_databases[0].database_id = "REPLACE_WITH_OUTPUT_FROM_d1:create_production"
        config.env.production.kv_namespaces[0].id = "REPLACE_WITH_OUTPUT_FROM_kv:create_production"
        config.env.production.vars.ROUTER_ADDRESS = ""
        config.env.production.vars.TREASURY_ADDRESS = "0x0000000000000000000000000000000000000000"
      }),
    expectStatus: 1,
    expectIncludes: ["database_id", "KV id", "ROUTER_ADDRESS", "zero address"],
  },
  {
    name: "wrong production chain id fails",
    mutate: (rootDir) =>
      rewriteConfig(rootDir, (config) => {
        config.env.production.vars.CHAIN_ID = "1"
      }),
    expectStatus: 1,
    expectIncludes: ['CHAIN_ID is "1"', "4663"],
  },
  {
    name: "public RPC and localhost SIWE fail production",
    mutate: (rootDir) =>
      rewriteConfig(rootDir, (config) => {
        config.env.production.vars.RPC_URL = "https://rpc.mainnet.chain.robinhood.com"
        config.env.production.vars.SIWE_URI = "http://localhost:3000"
        config.env.production.vars.SIWE_DOMAIN = "localhost"
      }),
    expectStatus: 1,
    expectIncludes: ["public Robinhood RPC", "SIWE_URI"],
  },
  {
    name: "missing Pages _headers fails production CSP check",
    mutate: (rootDir) => rmSync(join(rootDir, "apps/web/public/_headers")),
    expectStatus: 1,
    expectIncludes: ["_headers", "Content-Security-Policy-Report-Only"],
  },
  {
    name: "required env secrets are enforced only when requested",
    run: (rootDir) => runGuard(rootDir, ["--require-env-secrets"]),
    expectStatus: 1,
    expectIncludes: ["required secret KEEPER_PRIVATE_KEY is not set"],
  },
  {
    name: "required env secrets pass when present in the environment",
    run: (rootDir) =>
      runGuard(rootDir, ["--require-env-secrets"], {
        KEEPER_PRIVATE_KEY: "test-only-value-not-printed",
        KEEPER_RPC_URL: "https://rpc.chain-provider.net/v2/test-key",
      }),
    expectStatus: 0,
    expectIncludes: ["PASS production has no blocking failures"],
  },
]

let failed = 0
for (const testCase of cases) {
  const rootDir = makeFixture(testCase.mutate)
  try {
    const result = testCase.run ? testCase.run(rootDir) : runGuard(rootDir)
    const missing = (testCase.expectIncludes ?? []).filter((needle) => !result.stdout.includes(needle))
    const statusOk = result.status === testCase.expectStatus
    if (statusOk && missing.length === 0) {
      console.log(`ok - ${testCase.name}`)
    } else {
      failed += 1
      console.log(`FAIL - ${testCase.name} (status ${result.status}, expected ${testCase.expectStatus})`)
      if (missing.length > 0) console.log(`  missing output: ${missing.join(", ")}`)
      console.log(result.stdout)
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.log(`FAIL ${failed} of ${cases.length} guard selftest cases failed`)
  process.exit(1)
}
console.log(`PASS all ${cases.length} guard selftest cases passed`)
