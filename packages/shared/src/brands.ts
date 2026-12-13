/**
 * Branded (refinement) identifier types for the shared contract.
 *
 * Additive only: existing `Schema` fields (`address: Schema.String`,
 * `chainId: Schema.Int`, `poolId: Schema.String`) stay plain until the
 * owning workstreams migrate them. New code should take these types at
 * boundaries instead of bare `string`/`number`, so a token address can
 * never be passed where a pool id is expected (and a raw chain id can
 * never be passed where a validated one is required) — the illegal states
 * the static-analysis gate counts in `docs/static-analysis.md`.
 *
 * Constructors return `null` on invalid input (no throwing), mirroring
 * `parseChainId` in apps/api. They validate shape only: EVM addresses are
 * not checksum-normalized here (use viem `getAddress` at the edge that
 * needs EIP-55 form).
 */

/** Positive safe-integer EVM chain id (e.g. 1, 11155111). */
export type ChainId = number & { readonly __aetherdexBrand: "ChainId" }

/** Checksummed-or-lowercase `0x` + 40 hex chars, role unspecified. */
export type EvmAddress = string & { readonly __aetherdexBrand: "EvmAddress" }

/** An ERC-20 `Token.address` from the token list. Distinct from wallet addresses. */
export type TokenAddress = string & { readonly __aetherdexBrand: "TokenAddress" }

/** A connected wallet / account address. Distinct from token addresses. */
export type WalletAddress = string & { readonly __aetherdexBrand: "WalletAddress" }

/** Uniswap V4 pool id: `0x` + 64 hex chars (bytes32). */
export type PoolId = string & { readonly __aetherdexBrand: "PoolId" }

/** Transaction hash: `0x` + 64 hex chars (bytes32). Distinct from pool ids. */
export type TxHash = string & { readonly __aetherdexBrand: "TxHash" }

export const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/
export const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/

export function isChainId(value: unknown): value is ChainId {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

export function toChainId(value: number): ChainId | null {
  return isChainId(value) ? value : null
}

export function isEvmAddress(value: unknown): value is EvmAddress {
  return typeof value === "string" && EVM_ADDRESS_PATTERN.test(value)
}

export function toEvmAddress(value: string): EvmAddress | null {
  return isEvmAddress(value) ? value : null
}

export function toTokenAddress(value: string): TokenAddress | null {
  return EVM_ADDRESS_PATTERN.test(value) ? (value as TokenAddress) : null
}

export function toWalletAddress(value: string): WalletAddress | null {
  return EVM_ADDRESS_PATTERN.test(value) ? (value as WalletAddress) : null
}

export function isPoolId(value: unknown): value is PoolId {
  return typeof value === "string" && BYTES32_PATTERN.test(value)
}

export function toPoolId(value: string): PoolId | null {
  return isPoolId(value) ? value : null
}

export function toTxHash(value: string): TxHash | null {
  return typeof value === "string" && BYTES32_PATTERN.test(value) ? (value as TxHash) : null
}

/** The zero address. Prefer this over inline `"0x000…0"` literals. */
export const ZERO_ADDRESS: EvmAddress = "0x0000000000000000000000000000000000000000" as EvmAddress

export function isZeroAddress(value: string): boolean {
  return value.toLowerCase() === ZERO_ADDRESS
}
