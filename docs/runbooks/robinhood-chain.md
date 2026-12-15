# Robinhood Chain (4663) deployment note

Robinhood Chain is the beachhead network (locked scope: Robinhood-first, then
Ethereum + L2s). Values below are from Robinhood's official docs, accessed
2026-12-15 — https://docs.robinhood.com/chain/connecting — and cross-checked
live the same day (`eth_chainId` against both public RPCs returned `0x1237`
= 4663 and `0xb626` = 46630).

| Property     | Mainnet (4663)                                         | Testnet (46630)                                        |
| ------------ | ------------------------------------------------------ | ------------------------------------------------------ |
| Native token | ETH, 18 decimals                                       | ETH, 18 decimals                                       |
| Public RPC   | `https://rpc.mainnet.chain.robinhood.com`              | `https://rpc.testnet.chain.robinhood.com`              |
| Explorer     | `https://robinhoodchain.blockscout.com` (Blockscout)   | `https://explorer.testnet.chain.robinhood.com`         |
| Provider RPC | `https://robinhood-mainnet.g.alchemy.com/v2/{API_KEY}` | `https://robinhood-testnet.g.alchemy.com/v2/{API_KEY}` |

The public RPCs are rate-limited and explicitly not recommended for
production; use the Alchemy endpoint (set `ROBINHOOD_RPC_URL` /
`VITE_ROBINHOOD_RPC_URL`) for keeper, indexer, and quote reads.

## Wiring in this repo

- Web: `apps/web/src/lib/chains.ts` builds the wagmi chain list from viem's
  `robinhood` / `robinhoodTestnet` definitions (existing mainnet, Sepolia,
  Base, Base Sepolia unchanged), with optional RPC overrides via
  `VITE_ROBINHOOD_RPC_URL` / `VITE_ROBINHOOD_TESTNET_RPC_URL`.
  `apps/web/src/wagmi.tsx` registers both chains and transports.
- API: `apps/api/src/lib/chain-config.ts` is the allowlist/config layer.
  `SUPPORTED_CHAIN_IDS` (comma-separated, default
  `1,11155111,8453,84532,4663,46630` in `apps/api/wrangler.jsonc`) gates SIWE
  verification (`src/auth/siwe.ts`, `src/auth/routes.ts`) and session
  validation (`src/auth/middleware.ts`): a message/session on an unlisted or
  unknown chain is rejected. When `SUPPORTED_CHAIN_IDS` is unset, only the
  configured `CHAIN_ID` is accepted (previous single-chain behavior).
- Chain read/write clients resolve metadata via `toViemChain` /
  `resolveChainRpcUrl` (keeper signer in `src/lib/keeper-signer.ts`); other
  services keep working by setting `CHAIN_ID=4663` plus `RPC_URL` (or
  `ROBINHOOD_RPC_URL`) for the deployment.

## Deploy checklist for a Robinhood deployment

1. Set `CHAIN_ID=4663` (production) or `46630` (testnet/staging) and confirm
   `SUPPORTED_CHAIN_IDS` lists every chain whose wallets may sign in.
2. Set `ROBINHOOD_RPC_URL` to an Alchemy Robinhood endpoint (secret-backed
   where applicable); never rely on the public RPC for the keeper/indexer.
3. Fill the Uniswap v4 deployment addresses for 4663 from Uniswap's
   deployments page (PoolManager etc. — see `docs/research/market-competitors.md`
   §3.1) into `wrangler.jsonc` vars (`POOL_MANAGER_ADDRESS`, `STATE_VIEW_ADDRESS`,
   …) and the web's `VITE_*_ADDRESS` vars; `Deploy.s.sol` still carries the
   #314 TODO for these.
4. Smoke-test: wallet add-network (4663), quote + pool read against the
   Robinhood RPC, SIWE sign-in on 4663, and a session surviving
   `GET /auth/me`.
