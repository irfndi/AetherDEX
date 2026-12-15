import { resolve } from "node:path"
import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig } from "vitest/config"

// workerd cannot load `ethers@5` / `@ethersproject/*` (extensionless relative
// imports + circular named exports break ESM linking; their CJS builds trip
// the cjs-shim on nested bare requires). Alias the exact bare specifiers the
// Uniswap SDK barrels import to a viem-backed shim — this pipeline only:
// production bundles the real packages via esbuild, and tsc still
// type-checks against the real packages. Pre-bundle the remaining pure-JS
// math deps (workerd known-issue: #module-resolution).
const ETHERS_SHIM = resolve(__dirname, "./test/shims/ethers-worker-shim.ts")

const ethersShimAliases = [
  "ethers",
  "ethers/lib/utils",
  "@ethersproject/abi",
  "@ethersproject/address",
  "@ethersproject/solidity",
  "@ethersproject/abstract-signer",
].map((spec) => ({
  find: new RegExp(`^${spec.replace(/[/\\]/g, "\\/")}$`),
  replacement: ETHERS_SHIM,
}))

const DEPS_TO_PREBUNDLE = [
  "@uniswap/v4-sdk",
  "@uniswap/v3-sdk",
  "@uniswap/sdk-core",
  "jsbi",
  "tiny-invariant",
  "tiny-warning",
  "decimal.js-light",
  "big.js",
  "toformat",
]

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: resolve(__dirname, "./wrangler.jsonc") },
      miniflare: {
        compatibilityFlags: ["nodejs_compat"],
      },
    }),
  ],
  resolve: {
    alias: ethersShimAliases,
  },
  test: {
    // Reuse pool workers across files instead of spawning a fresh
    // workerd/miniflare per file. Per-file spawns leak on this setup: after
    // ~30 files, workers start exiting unexpectedly mid-run (each file
    // passes alone), which fails full-suite local runs nondeterministically.
    // test/setup.ts wipes D1/KV/R2/DO state before each file to restore the
    // per-file storage isolation the suite relies on.
    isolate: false,
    setupFiles: ["./test/setup.ts"],
    server: {
      deps: {
        inline: ["siwe", "@reown/appkit", "@reown/appkit-adapter-wagmi"],
      },
    },
    deps: {
      // `siwe` must stay prebundled (its ESM-in-CJS barrel breaks workerd's
      // loader unbundled), but siwe -> @spruceid/siwe-parser -> apg-js does
      // `require("buffer")`, which Rolldown's optimizer cannot load as a
      // browser-target dependency on a cold cache. Externalize Node builtins
      // here; workerd resolves them at runtime via nodejs_compat.
      optimizer: {
        web: {
          enabled: true,
          include: [...DEPS_TO_PREBUNDLE, "siwe"],
          rolldownOptions: { external: ["buffer", /^node:/] },
        },
        ssr: {
          enabled: true,
          include: [...DEPS_TO_PREBUNDLE, "siwe"],
          rolldownOptions: { external: ["buffer", /^node:/] },
        },
      },
    },
    coverage: {
      provider: "istanbul",
      reporter: ["text", "html", "lcov"],
      include: [
        "src/auth/middleware.ts",
        "src/auth/routes.ts",
        "src/auth/siwe.ts",
        "src/durable-objects/siwe-nonce-do.ts",
        "src/lib/protocol-fee.ts",
        "src/lib/token-list.ts",
        "src/routes/liquidity.ts",
        "src/routes/pools.ts",
        "src/routes/positions.ts",
        "src/routes/price-guard.ts",
        "src/routes/swap.ts",
        "src/routes/tokens.ts",
        "src/routes/tp-sl.ts",
        "src/routes/v3-quote.ts",
        "src/services/chain-state-reader.ts",
        "src/services/position.service.ts",
        "src/services/quote-engine.ts",
        "src/services/token-list.service.ts",
        "src/services/v3-liquidity-events.ts",
        "src/services/v3-position-reducer.ts",
      ],
      exclude: ["src/**/*.d.ts", "src/**/*.test.ts"],
    },
  },
})
