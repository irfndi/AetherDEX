#!/usr/bin/env node
// Mainnet launch guard for AetherDEX.
//
// Verifies that a wrangler.jsonc environment (production by default) is
// deployable beyond placeholder values: D1/KV/R2/Durable Object bindings,
// contract addresses, Robinhood Chain (4663) configuration, HTTPS/CSP
// assumptions, and a secrets checklist. The script is offline and
// read-only. It never prints secret values.
//
// Usage:
//   node tooling/scripts/check-mainnet-readiness.mjs [--env production|staging|all]
//       [--config PATH] [--root DIR] [--json] [--require-env-secrets]
//
// Exit codes: 0 = no failures (warnings allowed), 1 = failures found,
// 2 = usage or config parse error.
//
// How deploys should invoke it (see docs/runbooks/mainnet-launch.md):
//   - Locally and in CI, before `wrangler deploy --env production`, run
//     with the production env so placeholder bindings fail the deploy.
//   - In a deploy job that holds secrets as environment variables, add
//     --require-env-secrets. The script checks names only and fails when a
//     required secret variable is empty in the process environment.
//   - Secrets that live only in the Cloudflare account still need the
//     manual `wrangler secret list --env production` check listed in the
//     runbook. This script prints the checklist; it cannot read the
//     Cloudflare secret store.

import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultRoot = resolve(join(scriptDir, "..", ".."))

const args = process.argv.slice(2)
const flagValue = (name, fallback) => {
  const idx = args.indexOf(name)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
}
const hasFlag = (name) => args.includes(name)

if (hasFlag("--help") || hasFlag("-h")) {
  console.log("Usage: node tooling/scripts/check-mainnet-readiness.mjs [--env production|staging|all]")
  console.log("  [--config PATH] [--root DIR] [--json] [--require-env-secrets]")
  process.exit(0)
}

const envArg = flagValue("--env", "production")
if (!["production", "staging", "all"].includes(envArg)) {
  console.error(`unknown --env "${envArg}" (expected production, staging, or all)`)
  process.exit(2)
}
const envsToCheck = envArg === "all" ? ["production", "staging"] : [envArg]
const root = resolve(flagValue("--root", defaultRoot))
const configPath = resolve(flagValue("--config", join(root, "apps", "api", "wrangler.jsonc")))
const jsonOut = hasFlag("--json")
const requireEnvSecrets = hasFlag("--require-env-secrets")

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
const PUBLIC_ROBINHOOD_RPC = "https://rpc.mainnet.chain.robinhood.com"
const REQUIRED_DO_BINDINGS = ["ORDER_BOOK", "WEBSOCKET_HUB", "SIWE_NONCE", "VOLUME_ALERT_HUB", "COUNTER"]
const REQUIRED_QUEUE_PRODUCERS = ["PRICE_QUEUE", "SETTLE_QUEUE", "KEEPER_QUEUE"]
const REQUIRED_ADDRESSES = [
  "ROUTER_ADDRESS",
  "TREASURY_ADDRESS",
  "POOL_MANAGER_ADDRESS",
  "STATE_VIEW_ADDRESS",
  "FACTORY_ADDRESS",
  "AETHER_HOOK_ADDRESS",
]
const WARN_ADDRESSES = [
  "V3_EXECUTOR_ADDRESS",
  "POSITION_MANAGER_ADDRESS",
  "V3_FACTORY_ADDRESS",
  "V3_QUOTER_ADDRESS",
  "V3_POSITION_MANAGER_ADDRESS",
  "V4_POOL_MANAGER_ADDRESS",
]
const CORE_SECRETS = ["KEEPER_PRIVATE_KEY", "KEEPER_RPC_URL"]

function stripJsonComments(text) {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1] ?? ""
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1
      out += "\n"
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1
      i += 1
      out += " "
      continue
    }
    out += ch
  }
  return out
}

function stripTrailingCommas(text) {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    if (ch === ",") {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j += 1
      if (text[j] === "}" || text[j] === "]") continue
    }
    out += ch
  }
  return out
}

function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripJsonComments(text)))
}

function isPlaceholder(value) {
  if (typeof value !== "string") return true
  const trimmed = value.trim()
  if (trimmed === "") return true
  return /REPLACE_WITH|YOUR_|example\.com|placeholder/i.test(trimmed)
}

function isValidAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value.trim())
}

function isZeroAddress(value) {
  return typeof value === "string" && value.trim().toLowerCase() === ZERO_ADDRESS
}

function checkAddress(vars, name, targetEnv, failures, warnings, required) {
  const sink = required ? failures : warnings
  const label = `${targetEnv} vars.${name}`
  const value = vars[name]
  if (isPlaceholder(value)) {
    sink.push(
      `${label} is empty or a placeholder. Fill it from the deployment record (Deploy.s.sol output for the target network) before deploying ${targetEnv}.`,
    )
    return
  }
  if (!isValidAddress(value)) {
    sink.push(`${label} "${value}" is not an Ethereum address. Paste the full 0x address from the deployment record.`)
    return
  }
  if (isZeroAddress(value)) {
    sink.push(
      `${label} is the zero address. A zero address deploys nothing and silently disables the feature. Set the deployed contract address.`,
    )
  }
}

function validateBindings(block, targetEnv, failures) {
  const d1 = Array.isArray(block.d1_databases) ? block.d1_databases.find((db) => db?.binding === "DB") : undefined
  if (!d1) {
    failures.push(
      `${targetEnv} has no D1 database binding "DB". Run the production D1 create command in docs/runbooks/mainnet-launch.md and add the binding.`,
    )
  } else if (
    isPlaceholder(d1.database_id) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(d1.database_id).trim())
  ) {
    failures.push(
      `${targetEnv} D1 database_id "${d1.database_id ?? ""}" is a placeholder or not a D1 UUID. Create the database and paste the real database_id from the wrangler output.`,
    )
  }

  const kv = Array.isArray(block.kv_namespaces) ? block.kv_namespaces.find((ns) => ns?.binding === "CACHE") : undefined
  if (!kv) {
    failures.push(
      `${targetEnv} has no KV namespace binding "CACHE". Run the production KV create command in the runbook and add the binding.`,
    )
  } else if (isPlaceholder(kv.id) || !/^[0-9a-f]{32}$/i.test(String(kv.id).trim())) {
    failures.push(
      `${targetEnv} KV id "${kv.id ?? ""}" is a placeholder or not a 32 character hex KV namespace id. Create the namespace and paste the real id.`,
    )
  }

  const r2 = Array.isArray(block.r2_buckets)
    ? block.r2_buckets.find((bucket) => bucket?.binding === "STORAGE")
    : undefined
  if (!r2) {
    failures.push(
      `${targetEnv} has no R2 bucket binding "STORAGE". Run the production R2 create command in the runbook and add the binding.`,
    )
  } else if (isPlaceholder(r2.bucket_name)) {
    failures.push(`${targetEnv} R2 bucket_name is empty or a placeholder. Create the bucket and set its real name.`)
  }

  const doBindings = block.durable_objects?.bindings
  const doNames = new Set(Array.isArray(doBindings) ? doBindings.map((binding) => binding?.name) : [])
  for (const required of REQUIRED_DO_BINDINGS) {
    if (!doNames.has(required)) {
      failures.push(
        `${targetEnv} is missing the Durable Object binding "${required}". Add it to durable_objects.bindings with its class_name, or the Worker will fail at startup for features that need it.`,
      )
    }
  }

  const queueProducers = block.queues?.producers
  const queueNames = new Set(Array.isArray(queueProducers) ? queueProducers.map((queue) => queue?.binding) : [])
  for (const required of REQUIRED_QUEUE_PRODUCERS) {
    if (!queueNames.has(required)) {
      failures.push(
        `${targetEnv} is missing the queue producer binding "${required}". Create the env queues per the runbook and add the producer binding.`,
      )
    }
  }
}

function validateVars(block, targetEnv, failures, warnings) {
  const vars = block.vars ?? {}
  const isProduction = targetEnv === "production"

  if (isProduction && vars.CHAIN_ID !== "4663") {
    failures.push(
      `production vars.CHAIN_ID is "${vars.CHAIN_ID ?? ""}", expected "4663" (Robinhood Chain mainnet). Set CHAIN_ID to 4663 for the mainnet launch, or deploy staging/testnet instead.`,
    )
  }
  if (!isProduction && vars.CHAIN_ID !== "46630" && vars.CHAIN_ID !== "4663") {
    failures.push(
      `staging vars.CHAIN_ID is "${vars.CHAIN_ID ?? ""}", expected "46630" (Robinhood testnet) or "4663". Point staging at the Robinhood testnet unless you are deliberately staging mainnet.`,
    )
  }
  const supported = String(vars.SUPPORTED_CHAIN_IDS ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  if (vars.CHAIN_ID && !supported.includes(String(vars.CHAIN_ID))) {
    failures.push(
      `vars.SUPPORTED_CHAIN_IDS "${vars.SUPPORTED_CHAIN_IDS ?? ""}" does not include CHAIN_ID ${vars.CHAIN_ID}. Add the chain id or sign-in will reject wallets on the deployment chain.`,
    )
  }
  if (isProduction && !supported.includes("4663")) {
    failures.push("production vars.SUPPORTED_CHAIN_IDS must include 4663. Add 4663 so Robinhood wallets can sign in.")
  }

  if (vars.ENVIRONMENT !== targetEnv) {
    failures.push(
      `${targetEnv} vars.ENVIRONMENT is "${vars.ENVIRONMENT ?? ""}", expected "${targetEnv}". Set ENVIRONMENT to the env name so production fallbacks (CORS, logging) cannot leak into the wrong deployment.`,
    )
  }

  for (const name of REQUIRED_ADDRESSES) {
    checkAddress(vars, name, targetEnv, failures, warnings, true)
  }
  for (const name of WARN_ADDRESSES) {
    checkAddress(vars, name, targetEnv, failures, warnings, false)
  }
  const tpsl = vars.TPSL_ADDRESS || vars.AETHER_TPSL_ADDRESS
  if (isPlaceholder(tpsl) || !isValidAddress(tpsl) || isZeroAddress(tpsl)) {
    failures.push(
      `${targetEnv} vars.TPSL_ADDRESS (or AETHER_TPSL_ADDRESS) is empty, the zero address, or invalid. Deploy or record the AetherTPSL address; TP/SL cannot run without it.`,
    )
  }

  const rpcUrl = String(vars.RPC_URL ?? "").trim()
  if (isPlaceholder(rpcUrl)) {
    failures.push(
      `${targetEnv} vars.RPC_URL is empty or a placeholder. Set a provider RPC endpoint with a secret API key (never the public RPC for production).`,
    )
  } else if (!/^https:\/\//.test(rpcUrl) && !/^wss:\/\//.test(rpcUrl)) {
    failures.push(`${targetEnv} vars.RPC_URL must use https or wss. Set the provider endpoint over TLS.`)
  } else if (isProduction && rpcUrl === PUBLIC_ROBINHOOD_RPC) {
    failures.push(
      "production vars.RPC_URL is the public Robinhood RPC, which Robinhood documents as rate-limited and not for production. Set a provider RPC URL with a secret key.",
    )
  }
  const robinhoodRpc = String(vars.ROBINHOOD_RPC_URL ?? "").trim()
  if (robinhoodRpc.length > 0 && isProduction && robinhoodRpc === PUBLIC_ROBINHOOD_RPC) {
    failures.push(
      "production vars.ROBINHOOD_RPC_URL is the public Robinhood RPC. Use the provider endpoint for keeper, indexer, and quote reads.",
    )
  }

  if (isProduction) {
    const siweUri = String(vars.SIWE_URI ?? "").trim()
    if (!siweUri.startsWith("https://")) {
      failures.push(
        `production vars.SIWE_URI is "${siweUri}", expected an https URL. Sign-in messages must bind to the production https origin.`,
      )
    } else {
      let host = ""
      try {
        host = new URL(siweUri).hostname
      } catch {
        host = ""
      }
      if (host === "localhost" || host === "127.0.0.1") {
        failures.push("production vars.SIWE_URI points at localhost. Set it to the production https origin.")
      } else if (vars.SIWE_DOMAIN && host && vars.SIWE_DOMAIN !== host) {
        failures.push(
          `production vars.SIWE_DOMAIN "${vars.SIWE_DOMAIN}" does not match the SIWE_URI host "${host}". Set SIWE_DOMAIN to the deployed origin host.`,
        )
      }
    }
    const tokenListUrl = String(vars.TOKEN_LIST_URL ?? "").trim()
    if (!tokenListUrl.startsWith("https://")) {
      failures.push("production vars.TOKEN_LIST_URL must be an https URL. Set it to the canonical token list over TLS.")
    }
    const corsOrigins = String(vars.CORS_ORIGINS ?? "")
    if (corsOrigins.length > 0 && (corsOrigins.includes("http://localhost") || /(^|,)http:\/\//.test(corsOrigins))) {
      failures.push(
        "production vars.CORS_ORIGINS contains a non-https or localhost origin. Remove dev origins before charging real fees.",
      )
    }
  }

  const relayUrl = String(vars.PRIVATE_TX_RELAY_URL ?? "").trim()
  if (relayUrl.length > 0 && !relayUrl.startsWith("https://")) {
    failures.push(
      `${targetEnv} vars.PRIVATE_TX_RELAY_URL must be https. The keeper rejects non-TLS relays; set an https relay or leave it empty for evaluation-only mode.`,
    )
  }
  if (vars.MEV_PROTECTION_MODE === "private" && relayUrl.length === 0) {
    warnings.push(
      `${targetEnv} vars.MEV_PROTECTION_MODE is "private" but PRIVATE_TX_RELAY_URL is empty, so private submission degrades to client mode. Set an https relay or change the mode; never label transactions private until a relay is wired.`,
    )
  }

  if (vars.INDEXER_ENABLED !== "true") {
    warnings.push(
      `${targetEnv} vars.INDEXER_ENABLED is not "true". Pools, positions, and PnL indexing stay off; runbooks and product copy must not claim indexed data until this is enabled with source addresses set.`,
    )
  }
  if (vars.QUOTE_ENGINE_MODE === "auto") {
    warnings.push(
      `${targetEnv} vars.QUOTE_ENGINE_MODE is "auto", which can silently fall back to legacy approximations when RPC or StateView config is missing. Prefer "v4" with fail-closed behaviour for a fee-charging launch.`,
    )
  }
  if (String(vars.KEEPER_ALLOW_PUBLIC_SUBMISSION ?? "") !== "true" && relayUrl.length === 0) {
    warnings.push(
      `${targetEnv} keeper submission is evaluation-only (no relay URL and KEEPER_ALLOW_PUBLIC_SUBMISSION is not "true"). TP/SL automation must be marketed as unavailable until submission is enabled deliberately.`,
    )
  }
  if (isPlaceholder(vars.KEEPER_MAX_GAS_PRICE_GWEI)) {
    warnings.push(
      `${targetEnv} vars.KEEPER_MAX_GAS_PRICE_GWEI is unset, so the keeper has no gas price ceiling. Set a ceiling before funding the keeper wallet.`,
    )
  }
}

function validateTransport(rootDir, targetEnv, failures, warnings) {
  const isProduction = targetEnv === "production"
  const apiIndexPath = join(rootDir, "apps", "api", "src", "index.ts")
  if (!existsSync(apiIndexPath)) {
    failures.push(
      `cannot verify API security headers: ${apiIndexPath} does not exist. Restore the API entrypoint that mounts secure headers.`,
    )
  } else {
    const apiIndex = readFileSync(apiIndexPath, "utf8")
    for (const marker of ["secureHeaders", "strictTransportSecurity", "frameAncestors"]) {
      if (!apiIndex.includes(marker)) {
        failures.push(
          `API entrypoint is missing "${marker}" from its security header configuration. Mount secureHeaders with CSP default-src 'none', frame-ancestors 'none', and HSTS on every API response.`,
        )
      }
    }
  }

  const headersPath = join(rootDir, "apps", "web", "public", "_headers")
  const sink = isProduction ? failures : warnings
  if (!existsSync(headersPath)) {
    sink.push(
      `web Pages security headers file is missing (${join("apps", "web", "public", "_headers")}). API headers do not protect the Pages HTML/JS that signs transactions. Add a tested Pages _headers file with CSP, HSTS, X-Frame-Options or frame-ancestors, and X-Content-Type-Options (start with Content-Security-Policy-Report-Only, then enforce).`,
    )
    return
  }
  const headers = readFileSync(headersPath, "utf8")
  for (const required of ["Content-Security-Policy", "Strict-Transport-Security", "X-Content-Type-Options"]) {
    if (!headers.includes(required)) {
      sink.push(
        `web Pages _headers is missing ${required}. Add it and verify with curl -I against the deployed apex before launch.`,
      )
    }
  }
  if (!headers.includes("X-Frame-Options") && !headers.includes("frame-ancestors")) {
    sink.push(
      "web Pages _headers sets neither X-Frame-Options nor CSP frame-ancestors. Add one of them so the app cannot be framed.",
    )
  }
}

function validateEnvSecrets(targetEnv, failures) {
  if (!requireEnvSecrets) return
  for (const name of CORE_SECRETS) {
    if (!process.env[name]?.trim()) {
      failures.push(
        `required secret ${name} is not set in the environment. Set it as a platform secret (wrangler secret put ${name} --env ${targetEnv}); never commit its value.`,
      )
    }
  }
}

function secretsChecklist(targetEnv) {
  return [
    ...CORE_SECRETS.map((name) => `${name}: wrangler secret put ${name} --env ${targetEnv}`),
    `PRIVATE_TX_RELAY_SIGNING_KEY: required only with an https PRIVATE_TX_RELAY_URL (wrangler secret put PRIVATE_TX_RELAY_SIGNING_KEY --env ${targetEnv})`,
    `TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID: optional pair for volume alerts; set both or neither (wrangler secret put <name> --env ${targetEnv})`,
  ]
}

function validateEnvironment(config, targetEnv, rootDir) {
  const failures = []
  const warnings = []
  const block = targetEnv === "production" || targetEnv === "staging" ? config.env?.[targetEnv] : undefined
  if (!block || typeof block !== "object") {
    failures.push(
      `wrangler config has no env.${targetEnv} block. Add the ${targetEnv} environment (name, vars, bindings) before deploying it.`,
    )
    return { env: targetEnv, ok: false, failures, warnings }
  }
  if (isPlaceholder(block.name)) {
    failures.push(`env.${targetEnv}.name is empty or a placeholder. Set the Worker name for ${targetEnv}.`)
  }
  validateBindings(block, targetEnv, failures)
  validateVars(block, targetEnv, failures, warnings)
  validateTransport(rootDir, targetEnv, failures, warnings)
  validateEnvSecrets(targetEnv, failures)
  return { env: targetEnv, ok: failures.length === 0, failures, warnings }
}

function main() {
  if (!existsSync(configPath)) {
    console.error(`config not found: ${configPath}. Pass --config PATH or run from the repository root.`)
    return 2
  }
  let config
  try {
    config = parseJsonc(readFileSync(configPath, "utf8"))
  } catch (err) {
    console.error(`failed to parse ${configPath} as JSONC: ${err instanceof Error ? err.message : String(err)}`)
    return 2
  }

  const results = envsToCheck.map((targetEnv) => validateEnvironment(config, targetEnv, root))
  const ok = results.every((result) => result.ok)

  if (jsonOut) {
    console.log(
      JSON.stringify(
        {
          ok,
          config: configPath,
          envs: results,
          secretsChecklist: envsToCheck.flatMap((targetEnv) => secretsChecklist(targetEnv)),
        },
        null,
        2,
      ),
    )
    return ok ? 0 : 1
  }

  for (const result of results) {
    console.log(`mainnet readiness guard: ${result.env} (${configPath})`)
    for (const failure of result.failures) console.log(`FAIL ${failure}`)
    for (const warning of result.warnings) console.log(`WARN ${warning}`)
    console.log(
      result.ok
        ? `PASS ${result.env} has no blocking failures (${result.warnings.length} warning(s))`
        : `FAIL ${result.env} has ${result.failures.length} blocking failure(s)`,
    )
    console.log(`Secrets checklist for ${result.env} (names only, set values with wrangler secret put):`)
    for (const item of secretsChecklist(result.env)) console.log(`  - ${item}`)
  }
  return ok ? 0 : 1
}

process.exit(main())
