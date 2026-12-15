import { useCallback, useEffect, useRef, useState } from "react"
import { useAccount, useDisconnect, useSignMessage } from "wagmi"

const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1").replace(/\/$/, "")

const TOKEN_KEY = "aetherdex-auth-token"
const TOKEN_EXPIRES_KEY = "aetherdex-auth-expires-at"

/**
 * The session token lives in sessionStorage (dies with the tab) with an
 * expiry mirroring the server session; an expired stored token is treated
 * as unauthenticated instead of being sent to the API.
 */
function readStoredToken(): string | null {
  const token = sessionStorage.getItem(TOKEN_KEY)
  if (!token) return null
  const expiresAt = Number(sessionStorage.getItem(TOKEN_EXPIRES_KEY) ?? 0)
  if (expiresAt > 0 && expiresAt <= Date.now()) {
    sessionStorage.removeItem(TOKEN_KEY)
    sessionStorage.removeItem(TOKEN_EXPIRES_KEY)
    return null
  }
  return token
}

function clearStoredToken() {
  sessionStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(TOKEN_EXPIRES_KEY)
}

/** Best-effort `{ error }` extraction from a failed API response body. */
async function readServerError(res: Response): Promise<string | null> {
  try {
    const body = (await res.clone().json()) as { error?: unknown }
    return typeof body.error === "string" && body.error.length > 0 ? body.error : null
  } catch {
    return null
  }
}

/**
 * Turn any sign-in failure into the message the user sees. Wallet rejections
 * (EIP-1193 code 4001) get plain copy instead of a raw viem dump; everything
 * else surfaces its own message (never `String(err)`, which prefixes Error
 * instances with "Error: " and renders plain objects as "[object Object]").
 */
function describeSignInError(err: unknown): string {
  const record = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : null
  const message = typeof record?.message === "string" ? record.message : undefined
  if (record?.code === 4001 || (message !== undefined && /rejected|denied/i.test(message))) {
    return "Signature rejected in wallet — sign-in cancelled"
  }
  if (typeof record?.shortMessage === "string" && record.shortMessage.length > 0) {
    return record.shortMessage
  }
  if (message !== undefined && message.length > 0) return message
  if (err instanceof Error && err.message.length > 0) return err.message
  return "Sign-in failed — please try again"
}

export interface AuthState {
  isAuthenticated: boolean
  userAddress?: string
  token?: string
  loading: boolean
  error?: string | undefined
}

export function useSiweAuth() {
  const { address, chainId, isConnected } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const { disconnect } = useDisconnect()
  // Hydrate from the stored session so a reload does not force a fresh
  // signature while the server session is still valid.
  const [state, setState] = useState<AuthState>(() => {
    const token = readStoredToken()
    return token ? { isAuthenticated: true, token, loading: false } : { isAuthenticated: false, loading: false }
  })

  // signIn is async wallet I/O: if the account changes (or the hook unmounts)
  // while the user is signing, the resolved signature belongs to the old
  // account and must not be stored as the new account's session.
  const addressRef = useRef(address)
  const mountedRef = useRef(true)
  useEffect(() => {
    addressRef.current = address
  }, [address])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const signIn = useCallback(async () => {
    if (!address || !chainId) {
      setState((s) => ({ ...s, error: "Wallet not connected", loading: false }))
      return
    }

    setState((s) => ({ ...s, loading: true, error: undefined }))

    try {
      // 1. Get nonce from server
      const nonceRes = await fetch(`${API_URL}/auth/nonce`, { method: "POST" })
      if (!nonceRes.ok) {
        const serverError = await readServerError(nonceRes)
        throw new Error(`Failed to fetch nonce (HTTP ${nonceRes.status})${serverError ? `: ${serverError}` : ""}`)
      }
      const { nonce, issuedAt } = (await nonceRes.json()) as { nonce: string; issuedAt: string }

      // 2. Build SIWE message
      const message = [
        `${window.location.host} wants you to sign in with your Ethereum account:`,
        address,
        "",
        "Sign in to AetherDEX",
        "",
        `URI: ${window.location.origin}`,
        "Version: 1",
        `Chain ID: ${chainId}`,
        `Nonce: ${nonce}`,
        `Issued At: ${issuedAt}`,
      ].join("\n")

      // 3. Sign with wallet
      const signature = await signMessageAsync({ message })

      // 4. Send to server for verification
      const verifyRes = await fetch(`${API_URL}/auth/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, signature }),
      })

      const responseText = await verifyRes.text()
      if (!verifyRes.ok) {
        // Parse-then-throw must not let a catch swallow the server's own
        // message (the previous shape replaced every verify error with a
        // bare status, hiding rate-limits and auth failures alike).
        let serverError: string | null = null
        try {
          const parsed = JSON.parse(responseText) as { error?: unknown }
          serverError = typeof parsed.error === "string" && parsed.error.length > 0 ? parsed.error : null
        } catch {
          serverError = null
        }
        if (serverError) throw new Error(serverError)
        throw new Error(
          verifyRes.status === 429
            ? "Too many sign-in attempts — try again shortly (HTTP 429)"
            : `Verification failed (HTTP ${verifyRes.status})`,
        )
      }

      const { token, userAddress, expiresAt } = JSON.parse(responseText) as {
        token: string
        userAddress: string
        expiresAt: number
      }

      // The account may have switched while the user was signing; a token
      // minted for the previous address must not become this session.
      if (!mountedRef.current) return
      if (addressRef.current !== address) {
        setState((s) => ({ ...s, loading: false, error: "Account changed during sign-in" }))
        return
      }

      // 5. Store token with its server-side expiry; sessionStorage so it does
      // not survive the tab (localStorage was script-readable forever).
      sessionStorage.setItem(TOKEN_KEY, token)
      sessionStorage.setItem(TOKEN_EXPIRES_KEY, String(expiresAt))

      setState({ isAuthenticated: true, userAddress, token, loading: false })
    } catch (err) {
      if (!mountedRef.current) return
      setState((s) => ({ ...s, loading: false, error: describeSignInError(err) }))
    }
  }, [address, chainId, signMessageAsync])

  const signOut = useCallback(async () => {
    const token = readStoredToken()
    if (token) {
      try {
        await fetch(`${API_URL}/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      } catch {
        // Ignore errors on logout
      }
    }
    clearStoredToken()
    disconnect()
    setState({ isAuthenticated: false, loading: false })
  }, [disconnect])

  return { ...state, signIn, signOut, isConnected }
}
