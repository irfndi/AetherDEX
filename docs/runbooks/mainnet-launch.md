# Mainnet launch runbook

Ordered checklist for the first fee-charging mainnet launch on Robinhood Chain (chain id 4663). This replaces
guesswork with gates: do not skip ahead, and record evidence (command output, transaction hashes, addresses, and
the deployment manifest) for every gate. Counsel and audit items are tracking checkboxes in
[docs/legal-questions.md](../legal-questions.md); nothing here is legal advice.

Facts this runbook relies on: `docs/research/next-steps.md` §3 (deployment, treasury, audit, disclosures,
headers, monitoring) and §4.1 gates G1 to G8; `docs/research/revenue-trust.md` (fee and custody per path);
`docs/runbooks/robinhood-chain.md` (4663/46630 RPC and explorer values).

## 0. Launch guard (run this first, and before every deploy)

The guard script checks one wrangler environment at a time for placeholder or missing bindings and values:
D1/KV/R2/Durable Object/queue bindings, required contract addresses (non-zero, well-formed), `CHAIN_ID` (4663
for production, 46630 or 4663 for staging), provider RPC over TLS (public Robinhood RPC fails production), SIWE
https origin consistency, API security headers in source, and the web Pages `_headers` file. It exits non-zero
with one actionable FAIL line per problem and prints the secrets checklist (names only).

```bash
# Production readiness (expected to FAIL until every placeholder below is filled)
node tooling/scripts/check-mainnet-readiness.mjs --env production

# Staging readiness
node tooling/scripts/check-mainnet-readiness.mjs --env staging

# Machine-readable output for CI logs
node tooling/scripts/check-mainnet-readiness.mjs --env production --json

# In a deploy job that already holds secrets as environment variables:
# fails if KEEPER_PRIVATE_KEY or KEEPER_RPC_URL is empty in the environment.
KEEPER_PRIVATE_KEY=... KEEPER_RPC_URL=... \
  node tooling/scripts/check-mainnet-readiness.mjs --env production --require-env-secrets

# Guard self-test against throwaway fixtures (pass and fail cases)
node tooling/scripts/check-mainnet-readiness.selftest.mjs
```

How CI and deploys must invoke it:

- Add a step before any production deploy (manual `wrangler deploy --env production`, the release workflow in
  `.github/workflows/release.yml`, or an infra deploy) that runs
  `node tooling/scripts/check-mainnet-readiness.mjs --env production` and fails the job on a non-zero exit. Use
  `--require-env-secrets` only where the job environment actually carries those secret variables; otherwise run
  the Cloudflare secret check in step 2.
- Never bypass a guard failure by editing the script's expectations. Fill the config, create the resource, or
  record an owner decision to change the gate (for example the staging chain id rule).

Evidence at the time of writing (base `dd5bdaf6b`): the production run fails with 12 blocking failures
(placeholder D1 and KV ids, `CHAIN_ID` still `1`, empty router/treasury/PoolManager/StateView/factory/hook/TPSL
addresses, empty RPC URL, and the missing Pages `_headers` file) plus warnings for the disabled indexer, `auto`
quote mode, evaluation-only keeper, and unset keeper gas ceiling. That output is the correct pre-launch signal:
nothing is deployed yet.

## 1. Owner decisions before any immutable deploy (gate G1 inputs)

Record each decision in the deployment manifest before step 4. The charging contracts bake the fee rate (0.1%,
10 bps) and the treasury address in immutably, so changing them later means a redeploy and address migration.

- [ ] Fee coverage: confirm the 0.1% entry fee applies to deposits routed through `AetherRouter` (v4) and
      `AetherV3ZapExecutor` (v3 zap), with no AetherDEX protocol fee on swaps (pool fees accrue to LPs), pool
      creation, liquidity removal, or TP/SL execution. Decide whether `AetherPositionManager` deposits and rebalance
      re-mints also charge, and whether first liquidity on pool creation charges. The deployed code, the interface
      fee copy, and `/terms` must agree exactly.
- [ ] Custody path: confirm which path the web flow uses per deposit (v4 router ledger claim, v3 zap canonical
      NFT, position-manager receipt) and that `/risk` describes it accurately. Random per-user salt for router
      positions is a G1 code prerequisite, not a launch-day fix.
- [ ] Canonical production origin: one https origin for the Pages site, the API CORS allowlist, and SIWE
      domain/URI. Reconcile the Pages custom domain against the API fallback origin before step 5.
- [ ] Testnet-first order: prove the full journey on a testnet deployment (Robinhood testnet 46630 or Sepolia)
      before mainnet, per step 6.

## 2. Environment, accounts, and secrets (gate G4 inputs)

Provision keys as secrets, never in the repo and never in client bundles beyond public identifiers (for example a
WalletConnect project id). Verify limits and pricing at signup; vendor pages change.

- [ ] RPC provider account for 4663 (and 46630 for testnet). Robinhood documents its public RPCs as
      rate-limited and not for production. Set provider endpoints for `RPC_URL` and `ROBINHOOD_RPC_URL`; keep keys
      out of `wrangler.jsonc` vars where the API reads them from secrets, and confirm `eth_getLogs` limits suit the
      indexer batch window.
- [ ] CoinGecko key if the deployed price path needs more than keyless limits. Confirm the 4663 mapping works
      end to end through the live cron/queue price path, not only in the price service.
- [ ] WalletConnect/Reown project id for mobile wallets: set `VITE_REOWN_PROJECT_ID` in Pages production and
      preview env, with an origin allowlist. Without it, only injected desktop wallets connect.
- [ ] Cloudflare account and API token for the production deploy identity, scoped to the resources deploys need.

Set Workers secrets per environment (values entered interactively, never echoed into logs or this repo):

```bash
cd apps/api
../../node_modules/.bin/wrangler whoami
../../node_modules/.bin/wrangler secret put KEEPER_PRIVATE_KEY --env production
../../node_modules/.bin/wrangler secret put KEEPER_RPC_URL --env production
# Only with an https PRIVATE_TX_RELAY_URL configured:
../../node_modules/.bin/wrangler secret put PRIVATE_TX_RELAY_SIGNING_KEY --env production
# Optional volume-alert pair; set both or neither:
../../node_modules/.bin/wrangler secret put TELEGRAM_BOT_TOKEN --env production
../../node_modules/.bin/wrangler secret put TELEGRAM_CHAT_ID --env production
../../node_modules/.bin/wrangler secret list --env production
```

The guard script cannot read the Cloudflare secret store. The `secret list` output (names only) goes into the
launch record. Keeper key policy (gate G2/G7): fund the keeper wallet only to a capped float covering a recorded
number of days of expected executions at measured gas, refill by multisig transaction, set
`KEEPER_MAX_GAS_PRICE_GWEI`, and record the rotation procedure for a suspected key exposure. Until submission is
deliberately enabled (https relay, or `KEEPER_ALLOW_PUBLIC_SUBMISSION=true`), the keeper is evaluation-only and
automation must be labelled unavailable.

## 3. Cloudflare resources and D1 migrations (gate G4)

Create production resources, paste the real ids into `apps/api/wrangler.jsonc` (`env.production`), then migrate
D1 remotely. The package scripts are the exact commands:

```bash
cd apps/api
bun run d1:create:production        # wrangler d1 create aetherdex-main-production
bun run kv:create:production        # wrangler kv namespace create aetherdex-cache-production
bun run r2:create:production        # wrangler r2 bucket create aetherdex-storage-production
bun run queues:create:production    # price/settlement queues + DLQs (keeper queue is created with the deploy config)
```

After pasting the D1 id and KV id into `env.production` in `wrangler.jsonc`:

```bash
cd apps/api
bun run d1:migrate:production       # wrangler d1 migrations apply aetherdex-main-production --env production --remote
```

Then fill every `env.production` var the guard checks: `CHAIN_ID=4663`, `SUPPORTED_CHAIN_IDS` including 4663,
provider `RPC_URL`, production `SIWE_DOMAIN`/`SIWE_URI` over https, `ENVIRONMENT=production`, and the contract
addresses from step 4. Re-run the guard from step 0. It must pass production with zero FAIL lines before any
production deploy command runs.

## 4. Treasury multisig and contract deployment (gates G1, G2, G3)

Treasury first, because it is baked into the charging contracts at deployment and cannot be corrected afterwards
without a redeploy.

- [ ] Deploy a multisig on 4663 with at least 3 signers and threshold at least 2 (Safe guidance: threshold above
      1 so one compromised key cannot move funds, below signer count so one lost signer cannot lock funds). Record
      signers, threshold, and the rotation/recovery procedure. Prove a threshold execution on testnet first.
- [ ] Confirm the multisig address is the value used for `AETHERDEX_TREASURY` in every deploy below and for
      `TREASURY_ADDRESS` in `wrangler.jsonc`. A single EOA passing the deploy script's non-zero check is a launch
      failure, not a shortcut.
- [ ] Transfer contract ownership to the multisig at genesis where contracts expose `Ownable` surfaces
      (router, factory, TPSL, v3 zap executor including its token-rescue function). Record owner addresses beside
      contract addresses in the manifest.

Deploy and verify contracts (Foundry, from `packages/contracts`). Fill Robinhood Uniswap v4 addresses from
Uniswap's official deployments page at deploy time; do not copy them from research notes alone (PoolManager,
StateView, PositionManager, Quoter). `Deploy.s.sol` defaults to Sepolia, so `POOL_MANAGER` must be set
explicitly for 4663.

```bash
cd packages/contracts
forge build
forge test

# Core suite (router, factory, position manager, hook). POOL_MANAGER is the 4663 Uniswap v4 PoolManager.
DEPLOYER_PRIVATE_KEY=0x... AETHERDEX_TREASURY=0x... POOL_MANAGER=0x... NETWORK_NAME=RobinhoodChain \
  forge script script/Deploy.s.sol --rpc-url "$ROBINHOOD_RPC_URL" --broadcast --verify

# V3 zap executor (needs the 4663 v3 SwapRouter and PositionManager addresses).
DEPLOYER_PRIVATE_KEY=0x... AETHERDEX_TREASURY=0x... \
  AETHERDEX_V3_SWAP_ROUTER=0x... AETHERDEX_V3_POSITION_MANAGER=0x... \
  forge script script/DeployV3.s.sol --rpc-url "$ROBINHOOD_RPC_URL" --broadcast

# Post-deploy gate: immutable fee rate, treasury wiring, hook code hash.
AETHERDEX_ROUTER=0x... AETHERDEX_HOOK=0x... AETHERDEX_TREASURY=0x... AETHERDEX_HOOK_CODE_HASH=0x... \
  forge script script/Verify.s.sol --rpc-url "$ROBINHOOD_RPC_URL"
```

Blocker to clear before mainnet: there is currently no `AetherTPSL` deploy script under
`packages/contracts/script/` (research row K7). Do not broadcast a mainnet set that claims TP/SL support until a
TPSL deploy and verify path exists, is tested on testnet, and its address is recorded in `TPSL_ADDRESS`. If
TP/SL ships later, launch copy must say so.

Record every deployed address (router, factory, hook, position manager, v3 executor, TPSL when deployed,
treasury multisig, owners) in the manifest, wire the same values into `apps/api/wrangler.jsonc`
`env.production` vars and the web `VITE_*` build env, then re-run the guard. Verify contracts on the Blockscout
explorer for 4663 and link the verified pages in the manifest.

## 5. Web and API deployment, headers (gates G3, G5)

```bash
# API (after the guard passes production)
cd apps/api
bun run deploy:production           # wrangler deploy --env production

# Web (Pages). VITE_API_URL, VITE_ROBINHOOD_RPC_URL, VITE_ROUTER_ADDRESS,
# VITE_STATE_VIEW_ADDRESS, VITE_TPSL_ADDRESS (when deployed), and
# VITE_REOWN_PROJECT_ID are build-time env; confirm no zero addresses.
cd ../..
bun run web:build
bun run web:deploy
```

The release workflow (`.github/workflows/release.yml`) performs the production equivalent after a version tag:
validate inputs, deploy infrastructure, deploy Pages, then smoke test. Wire the step 0 guard into that workflow
before its deploy steps.

Headers pass criterion (gate G5): the API already mounts `secureHeaders()` (CSP `default-src 'none'`, HSTS,
frame deny). The Pages app needs its own tested policy in `apps/web/public/_headers` (CSP allowing only the real
API/RPC/websocket/WalletConnect/price origins and any chart iframe, `frame-ancestors 'none'`, `object-src
'none'`, HSTS once https is certain). Ship Content-Security-Policy-Report-Only first, bake violations, then
enforce. Prove it live:

```bash
curl -I https://<production-origin>/
curl -I https://<production-api-origin>/health
# plus one cached/304 API path; record the transcripts in the launch record
```

## 6. Smoke checks (gate G3 evidence)

Run the release workflow smoke shape against the deployed origins, then exercise the money journeys on testnet
first and record gas used per operation:

```bash
curl --fail --connect-timeout 10 --max-time 30 "$VITE_API_URL/ping"
curl --fail --connect-timeout 10 --max-time 30 "${VITE_API_URL%/api/v1}/health"   # adjust if the base differs
```

- [ ] Testnet (46630) end to end: connect wallet on 46630, SIWE sign-in, quote, swap, v4 zap, v3 zap (if
      enabled), TP/SL create and execute (if deployed), positions and portfolio views. Record tx hashes and
      `gasUsed` per operation; replace modelled gas assumptions with measured values.
- [ ] Mainnet repeat of the same journeys with small amounts first. Confirm the 0.1% entry fee lands at the
      treasury multisig on charged deposits, swaps show no AetherDEX protocol fee, and custody matches the path the
      confirmation screen named.
- [ ] Disclosure pages live: `/terms`, `/privacy`, `/risk` return 200, footer links resolve, and no placeholder
      except counsel-approved text remains. The template banner must be gone only when counsel has approved final
      text (see docs/legal-questions.md).
- [ ] Guard script passes production and staging (or staging failures are recorded owner decisions). Attach
      `--json` output to the launch record.

## 7. Monitoring, backup, incident response (gates G4, G8)

- [ ] Wire at least four monitors with named destinations and an on-call owner: API 5xx rate; keeper failures
      and stale-TWAP log events (`twap_stale` and window-invalid events from the queue handler, structured per
      docs/runbooks/logging-tracing-conventions.md); indexer lag (cursor versus chain head); keeper wallet balance
      and RPC error rate. An alert with no destination and no owner is not an alert. Lower observability sampling
      from 1.0 to a recorded launch value (0.05 to 0.25) in the same change.
- [ ] Add an uptime probe on the API `/health` endpoint and record its destination.
- [ ] D1 backup: schedule exports to R2 and complete one restore drill on staging (Time Travel restore or
      export/import), proving positions can be reconciled from chain state. Record RPO/RTO decisions.
- [ ] Incident runbook with named owner and backup: severity matrix; keeper-key compromise steps (disable
      submission config, rotate the secret, multisig actions on owner surfaces; note there is no global contract
      pause by design); RPC/provider outage fallback; bad-deploy rollback (step 8); user communication templates.
      Tabletop it once before fees launch.
- [ ] Security contact live for vulnerability reports, with scope and response expectations (see
      docs/legal-questions.md). Internal Slither/Echidna gates still run in CI, but they are not an external audit.

## 8. Rollback

- [ ] API Worker: `wrangler rollback --env production` (add a version id and `-m` message to keep the record).
      Confirm rollback targets only Worker code/config, never D1 data.
- [ ] Web Pages: redeploy the previous known-good build (previous git sha through `bun run web:build` and
      `bun run web:deploy`, or the previous Pages deployment from the dashboard). Keep the previous `dist` artifact
      or sha recorded before each production deploy.
- [ ] Configuration: revert `wrangler.jsonc` and Pages env changes in git, then redeploy. Address changes are
      config changes; communicate old versus new addresses to users before they sign anything.
- [ ] Contracts are immutable: there is no rollback. A bad deploy means deploying fixed contracts to new
      addresses, migrating config and interface addresses, and announcing the change. Treasury and fee-rate mistakes
      specifically require a full redeploy because both are baked in at deployment. This is why step 4 runs on
      testnet first.
- [ ] Keeper: disable submission first (clear the relay URL or set `KEEPER_ALLOW_PUBLIC_SUBMISSION=false`,
      rotate `KEEPER_PRIVATE_KEY`), then roll back the Worker. Evaluation-only mode is the safe state.

## 9. Gate checklist (all must pass before charging real fees)

From `docs/research/next-steps.md` §4.1. Fee-charging launch requires G1 to G6 plus G8. G7 may pass in its
honest form (keeper evaluation-only, marketed as such); marketing live automation before G7 passes is a no-go.

- [ ] **G1 Contracts frozen:** audited bytecode equals deployed bytecode; fee-coverage and custody decisions from
      step 1 implemented; per-user random salt; TPSL deploy path exists if TP/SL is claimed; v3 interface copy
      matches the v3 contract.
- [ ] **G2 Treasury/ownership:** multisig (3+ signers, threshold 2+) deployed on 4663, owns the owner surfaces,
      keeper float cap and refill procedure recorded, threshold execution proven on testnet.
- [ ] **G3 Deployment proven:** testnet 46630 then mainnet 4663 end-to-end journeys pass; gas measured;
      contracts verified on Blockscout; addresses wired and non-zero (guard PASS).
- [ ] **G4 Infra ready:** provider RPC keys in secrets; indexer keeps up on 4663 or lag alerting live; price
      path verified on 4663; observability sampling lowered; monitors wired with destinations.
- [ ] **G5 Headers/transport:** API and Pages header sets live and curl-verified (apex, API, 304 path); CORS
      apex reconciled; HSTS confirmed over https.
- [ ] **G6 Trust/legal surface:** Terms, Privacy, and Risk disclosures live as counsel-approved final text (no
      template banner, no bracketed placeholders); counsel sign-off recorded for launch jurisdictions; sanctions
      screening posture decided, implemented or explicitly waived by counsel.
- [ ] **G7 Automation honesty:** keeper price-units adoption complete; TP/SL execution proven on testnet with a
      funded keeper, or held evaluation-only and labelled as such everywhere; auto-recenter executes or is labelled
      unavailable.
- [ ] **G8 Ops ready:** D1 export schedule plus restore drill done; incident runbook with named owners and a
      completed tabletop; bug bounty or security contact live.
- [ ] **Audit:** external audit engaged on the frozen scope, findings remediated and re-tested, report and
      commit hash published. Any contract change after the fee-coverage decision re-opens this item.
- [ ] **Counsel items:** every launch-blocking question in docs/legal-questions.md answered for each launch
      jurisdiction, with answers recorded in the deployment manifest.

## 10. Launch record

Attach to the release: guard `--json` output for production (and staging), `wrangler secret list` names per env,
D1 migration output, deploy and verify script output, explorer verification links, smoke-check transcripts
including header curls, monitor list with destinations, tabletops and drill notes, and the signed gate checklist
above. If any item cannot be evidenced, the launch does not happen; fix the item or narrow the launch claims.
