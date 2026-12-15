import { API_URL, isRecord } from "./api"
import {
  type AutoRecenterPolicy,
  type IndexedPositionForPolicy,
  isAutoRecenterPolicy,
  isIndexedPositionForPolicy,
  isTpSlOrder,
  type TpSlOrder,
  type TpSlPoolContext,
  type TpSlRegistrationPayload,
} from "./tp-sl"

/**
 * HTTP client for the `/api/v1/tp-sl` endpoints (apps/api/src/routes/tp-sl.ts).
 *
 * Error bodies are `{ error: string }`; surface that message instead of a bare
 * HTTP status so the UI never renders transport codes as user copy.
 */

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && typeof body.error === "string" && body.error !== "") return body.error
  } catch {
    // Non-JSON error body: fall through to the status-based message.
  }
  return `${fallback}: HTTP ${response.status}`
}

export async function listTpSlOrdersByUser(address: string, signal?: AbortSignal): Promise<readonly TpSlOrder[]> {
  let response: Response
  try {
    response = await fetch(`${API_URL}/tp-sl/users/${encodeURIComponent(address)}`, { signal: signal ?? null })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`TP/SL orders fetch failed: ${String(cause)}`)
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "TP/SL orders fetch failed"))
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (cause) {
    throw new Error(`TP/SL orders parse failed: ${String(cause)}`)
  }
  if (!isRecord(body) || !Array.isArray(body.orders) || !body.orders.every(isTpSlOrder)) {
    throw new Error("Unexpected TP/SL orders response")
  }
  return body.orders as readonly TpSlOrder[]
}

export async function registerTpSlOrder(
  token: string,
  payload: TpSlRegistrationPayload,
  signal?: AbortSignal,
): Promise<{ readonly orderId: number }> {
  if (!token) {
    throw new Error("Sign in with SIWE before registering a TP/SL order.")
  }
  let response: Response
  try {
    response = await fetch(`${API_URL}/tp-sl/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: signal ?? null,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`TP/SL order registration failed: ${String(cause)}`)
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "TP/SL order registration failed"))
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (cause) {
    throw new Error(`TP/SL order registration parse failed: ${String(cause)}`)
  }
  if (!isRecord(body) || typeof body.orderId !== "number") {
    throw new Error("Unexpected TP/SL order registration response")
  }
  return { orderId: body.orderId }
}

export async function cancelTpSlOrderApi(token: string, orderId: number, signal?: AbortSignal): Promise<void> {
  if (!token) {
    throw new Error("Sign in with SIWE before cancelling a TP/SL order.")
  }
  let response: Response
  try {
    response = await fetch(`${API_URL}/tp-sl/orders/${orderId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: signal ?? null,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`TP/SL order cancellation failed: ${String(cause)}`)
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "TP/SL order cancellation failed"))
  }
}

function isTpSlPoolContext(value: unknown): value is TpSlPoolContext {
  if (!isRecord(value)) return false
  return (
    typeof value.poolId === "string" &&
    typeof value.token0Address === "string" &&
    typeof value.token1Address === "string" &&
    typeof value.fee === "number" &&
    typeof value.tickSpacing === "number" &&
    (typeof value.hookAddress === "string" || value.hookAddress === null) &&
    typeof value.sqrtPriceX96 === "string"
  )
}

/**
 * PoolKey context for one position's pool (`GET /pools/:poolId`). The
 * positions index only carries poolId/ticks, so the PoolKey needed for
 * `createOrder` must come from the pool record; a payload missing any PoolKey
 * field is rejected instead of building an order for the wrong pool.
 */
export async function fetchPoolForTpSl(poolId: string, signal?: AbortSignal): Promise<TpSlPoolContext | null> {
  let response: Response
  try {
    response = await fetch(`${API_URL}/pools/${encodeURIComponent(poolId)}`, { signal: signal ?? null })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`Pool fetch failed: ${String(cause)}`)
  }
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Pool fetch failed"))
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (cause) {
    throw new Error(`Pool parse failed: ${String(cause)}`)
  }
  const pool = isRecord(body) ? body.pool : undefined
  if (!isTpSlPoolContext(pool)) {
    throw new Error("Unexpected pool response: missing PoolKey fields")
  }
  return pool
}

// ─── Auto-recenter policies (`/api/v1/tp-sl/policies`, SIWE-authenticated) ──

export interface CreateAutoRecenterPolicyPayload {
  /** liquidity_positions row id as text (the keeper cron join key). */
  readonly positionId: string
  readonly poolId: string
  readonly minDriftBps: number
  readonly cooldownSeconds: number
}

export interface UpdateAutoRecenterPolicyPatch {
  readonly minDriftBps?: number
  readonly cooldownSeconds?: number
  readonly isActive?: boolean
}

async function policyRequest(
  token: string,
  path: string,
  init: { readonly method: string; readonly body?: unknown },
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!token) {
    throw new Error("Sign in with SIWE before managing auto-recenter policies.")
  }
  let response: Response
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: signal ?? null,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`${label} failed: ${String(cause)}`)
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `${label} failed`))
  }
  if (init.method === "DELETE") return null
  try {
    return await response.json()
  } catch (cause) {
    throw new Error(`${label} parse failed: ${String(cause)}`)
  }
}

function decodePolicyResponse(body: unknown, label: string): AutoRecenterPolicy {
  if (!isRecord(body) || !isAutoRecenterPolicy(body.policy)) {
    throw new Error(`Unexpected ${label} response`)
  }
  return body.policy
}

export async function listAutoRecenterPolicies(
  token: string,
  positionId?: string,
  signal?: AbortSignal,
): Promise<readonly AutoRecenterPolicy[]> {
  const query = positionId ? `?positionId=${encodeURIComponent(positionId)}` : ""
  const body = await policyRequest(
    token,
    `/tp-sl/policies${query}`,
    { method: "GET" },
    "Auto-recenter policies fetch",
    signal,
  )
  if (!isRecord(body) || !Array.isArray(body.policies) || !body.policies.every(isAutoRecenterPolicy)) {
    throw new Error("Unexpected auto-recenter policies response")
  }
  return body.policies as readonly AutoRecenterPolicy[]
}

export async function createAutoRecenterPolicy(
  token: string,
  payload: CreateAutoRecenterPolicyPayload,
  signal?: AbortSignal,
): Promise<AutoRecenterPolicy> {
  const body = await policyRequest(
    token,
    "/tp-sl/policies",
    { method: "POST", body: payload },
    "Auto-recenter policy creation",
    signal,
  )
  return decodePolicyResponse(body, "auto-recenter policy creation")
}

export async function updateAutoRecenterPolicy(
  token: string,
  policyId: number,
  patch: UpdateAutoRecenterPolicyPatch,
  signal?: AbortSignal,
): Promise<AutoRecenterPolicy> {
  const body = await policyRequest(
    token,
    `/tp-sl/policies/${policyId}`,
    { method: "PATCH", body: patch },
    "Auto-recenter policy update",
    signal,
  )
  return decodePolicyResponse(body, "auto-recenter policy update")
}

export async function deleteAutoRecenterPolicy(token: string, policyId: number, signal?: AbortSignal): Promise<void> {
  await policyRequest(
    token,
    `/tp-sl/policies/${policyId}`,
    { method: "DELETE" },
    "Auto-recenter policy deletion",
    signal,
  )
}

/**
 * The wallet's indexed positions (`GET /users/:address/positions`, public).
 * Policies attach to the liquidity_positions row id, which the positions page
 * already loads; the panel resolves the selected position from this list.
 */
export async function fetchUserPositionsForPolicy(
  address: string,
  signal?: AbortSignal,
): Promise<readonly IndexedPositionForPolicy[]> {
  let response: Response
  try {
    response = await fetch(`${API_URL}/users/${encodeURIComponent(address)}/positions`, { signal: signal ?? null })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`Positions fetch failed: ${String(cause)}`)
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Positions fetch failed"))
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (cause) {
    throw new Error(`Positions parse failed: ${String(cause)}`)
  }
  if (!isRecord(body) || !Array.isArray(body.positions) || !body.positions.every(isIndexedPositionForPolicy)) {
    throw new Error("Unexpected positions response")
  }
  return body.positions as readonly IndexedPositionForPolicy[]
}
