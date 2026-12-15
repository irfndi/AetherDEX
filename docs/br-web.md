# BR: web bundle / wire byte reduction — measurement

Measurement script: `apps/web/scripts/measure-bundle.mjs` (Node stdlib only;
walks `dist/`, reports raw/gzip/brotli per file and the initial payload
implied by `dist/index.html` script/modulepreload/stylesheet refs).

Reproduce:

```bash
cd apps/web
VITE_API_URL=https://api.example.test/v1 ./node_modules/.bin/tsr generate
VITE_API_URL=https://api.example.test/v1 ./node_modules/.bin/vite build
node scripts/measure-bundle.mjs
```

## Baseline (main 8b1299f94, before changes)

Vite build output (largest chunks, gzip as reported by Vite):

| chunk                                                               |      raw |     gzip |
| ------------------------------------------------------------------- | -------: | -------: |
| `react-*.js` (mostly `@reown/appkit`, 342 sources in its sourcemap) | 818.3 kB | 214.6 kB |
| `index-*.js` (router/query/wagmi entry)                             | 249.2 kB |  80.3 kB |
| `swap-*.js` (mostly framer-motion/motion-dom, 261 sources)          | 141.7 kB |  46.5 kB |
| `_esm-*.js` (viem via AppKit adapter)                               | 122.3 kB |  36.9 kB |
| `index-*.css` (Tailwind 4 + DaisyUI default themes)                 | 117.2 kB |  19.3 kB |
| `ccip-*.js` (viem CCIP via adapter transports)                      | 111.0 kB |  31.7 kB |
| `api-*.js` (Effect runtime + shared schemas)                        |  73.8 kB |  24.1 kB |

Totals from `measure-bundle.mjs`:

- dist (all files incl. sourcemaps): **10,690.6 KiB raw** (sourcemaps alone 8,713.0 KiB)
- JS (84 chunks): **1,861.0 KiB raw / 563.2 KiB gzip / 472.4 KiB brotli**
- Initial payload (index.html refs, 16 files incl. CSS): **1,501.8 KiB raw / 411.3 KiB gzip / 338.2 KiB brotli**

Largest-dep findings (from sourcemap source lists):

- `@reown/appkit` + `@walletconnect/*` + `qrcode` + Phosphor icons eagerly
  initialized in `src/wagmi.tsx` (`createAppKit`) and pulled into the initial
  `react` chunk via `useAppKit` imports in the root header.
- `effect` runtime imported by `src/lib/api.ts` only to decode three shared
  response schemas; `api-*.js` is 58 Effect sources.
- `framer-motion` used only for `MotionConfig` (main) and a tap/rotate/fade in
  the swap route; drags in motion-dom/motion-utils.
- `sourcemap: true` in production `vite.config.ts` ships 8.7 MiB of maps.
- `@tanstack/react-router-devtools` statically imported in `__root.tsx`
  (gated at runtime, but a static import).
- DaisyUI `@plugin "daisyui"` with default options emits built-in
  `light --default` + `dark --prefersdark` themes on top of the two custom
  themes actually used (`aetherdex`, `light`).
- Routes already use TanStack `autoCodeSplitting`; no lodash/moment/full-icon-set
  imports found (`lucide-react` named imports tree-shake; the many `Ph*`
  chunks are AppKit's Phosphor icons).

## After (BR changes, with `VITE_REOWN_PROJECT_ID` set as in production)

| metric                                               |      baseline |         after |     change |
| ---------------------------------------------------- | ------------: | ------------: | ---------: |
| dist total (raw, incl. maps)                         |  10,690.6 KiB |     843.2 KiB | **−92.1%** |
| JS total (37 chunks) gzip                            |     563.2 KiB |     236.3 KiB | **−58.0%** |
| JS total brotli                                      |     472.4 KiB |     207.8 KiB |     −56.0% |
| **Initial payload gzip** (index.html refs incl. CSS) | **411.3 KiB** | **178.4 KiB** | **−56.6%** |
| Initial payload brotli                               |     338.2 KiB |     156.1 KiB |     −53.8% |
| CSS raw                                              |     117.2 KiB |     111.3 KiB |      −5.0% |

Largest chunks after: `index-*.js` 278.4 KiB raw (88.7 gzip; router/query/
wagmi/react-dom entry), `useWalletClient-*.js` 114.4 (33.5; viem via wagmi
hooks, loaded by wallet-interacting routes), `call-*.js` 92.7 (25.3; viem
call utils). The AppKit `react-*.js` (818 KiB), Effect `api-*.js` (73.8 KiB),
framer-motion `swap-*.js` overhead (141.7→16.9 KiB chunk), and all `Ph*`
icon chunks are gone.

### Changes made

1. **Wallet: Reown AppKit → plain wagmi config** (`src/wagmi.tsx`,
   `src/components/WalletConnect.tsx`). `createConfig` with `injected()`
   (EIP-6963 discovery: MetaMask/Rabby/Coinbase Extension/…) plus the
   `walletConnect()` connector when `VITE_REOWN_PROJECT_ID` is set, explicit
   `http()` transports per chain, cookie storage. The header menu lists
   connectors via `useConnect`; other call sites (positions, portfolio,
   liquidity form) dispatch a `aether:connect-wallet` window event
   (`requestWalletConnect()`) instead of AppKit `open()`. Removed
   `@reown/appkit` + `@reown/appkit-adapter-wagmi` from web deps. Behavior
   note: injected wallets now work even without a Reown project id (before,
   the app hard-failed); the AppKit wallet-list modal/QR picker is replaced
   by the connector menu + WalletConnect connector's own QR modal.
2. **Web API client: Effect → typed Promises** (`src/lib/api.ts`,
   `pools-query.ts`, `TokenSearch.tsx`). Types still come from
   `@aetherdex/shared` (type-only); runtime validators mirror
   `packages/shared/src/schema.ts` field-for-field and reject the same
   malformed payloads. `effect` removed from web deps (the shared package
   and API keep their own Effect dependency untouched).
3. **framer-motion removed**: `MotionConfig` dropped; swap route uses CSS
   (`active:scale-90`, rotate transition, `.animate-fade-in` keyframes with
   `prefers-reduced-motion` guard). Exit animation of the quote card is gone;
   enter fade retained. `framer-motion` removed from web deps.
4. **No production sourcemaps** (`vite.config.ts`: `sourcemap: false`;
   also switched `__dirname` → `import.meta.dirname`).
5. **Router devtools lazily imported** in `__root.tsx` (dev-only dynamic
   import; never in the production graph).
6. **DaisyUI themes restricted** to `aetherdex --default --prefersdark, light`
   (+ `logs: false`), dropping the built-in light/dark theme variables.

Routes were already code-split (`autoCodeSplitting: true`); no further
route splitting was needed. No pre-compressed `.gz`/`.br` sidecars were
added: Cloudflare compresses text assets at the edge, and the wire figures
above are the gzip/brotli sizes measured locally. Fonts are loaded from
Google Fonts (not bundled); icon imports were already named/tree-shaken
except AppKit's Phosphor set, which disappeared with AppKit.

### Verification (apps/web)

- `bun run typecheck` — pass
- `bun run test` — 298 passed (33 files)
- `bun run lint` (Biome) — clean
- `VITE_REOWN_PROJECT_ID=test-project-id VITE_API_URL=https://api.example.test/v1 bun run build` — pass
- `node scripts/measure-bundle.mjs` — totals above

### Integration rebase note (post-#338 deps)

Rebased onto `origin/main` after #338 (AppKit v2, framer-motion 15,
vitest 5, Effect held at beta.100) and stacked on #336: the web dep
removals (`@reown/appkit`, `@reown/appkit-adapter-wagmi`, `framer-motion`,
`effect`) were redone on the post-#338 manifests via `bun install`
(lockfile regenerated, not hand-merged). #336's cookie-storage removal,
cookie-migration `initialState`, query-client defaults, abort-identity
fetch errors, and SIWE hydration guards survive on top of the plain
wagmi `createConfig`.

Re-measured 2026-12-13 (`VITE_REOWN_PROJECT_ID=test-project-id
VITE_API_URL=https://api.example.test/v1 bun run build`, then
`node scripts/measure-bundle.mjs dist`): initial (index.html refs)
raw=620.4 KiB, gzip=179.0 KiB, brotli=151.7 KiB; all assets gzip=266.6 KiB.
Essentially unchanged from the pre-rebase 178 KiB initial gzip.
