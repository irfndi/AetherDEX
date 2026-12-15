import { API_URL, isRecord } from "./api"
import { isTpSlOrder, type TpSlOrder, type TpSlPoolContext, type TpSlRegistrationPayload } from "./tp-sl"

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
