import { useEffect, useState } from "react"
import { fetchProfitability, type UserProfitability } from "../lib/profitability"

export interface UseProfitabilityResult {
  data: UserProfitability | null
  isPending: boolean
  isError: boolean
  errorMessage: string | null
  reload: () => void
}

export function useProfitability(address: string | undefined, isConnected: boolean): UseProfitabilityResult {
  const [data, setData] = useState<UserProfitability | null>(null)
  const [isPending, setIsPending] = useState(false)
  const [isError, setIsError] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    // reloadKey is the manual-refresh trigger: changing it reruns this effect.
    void reloadKey
    if (!isConnected || !address) {
      setData(null)
      setIsPending(false)
      setIsError(false)
      setErrorMessage(null)
      return
    }

    const controller = new AbortController()
    let active = true
    setIsPending(true)
    setIsError(false)
    setErrorMessage(null)
    setData(null)

    fetchProfitability(address, controller.signal)
      .then((response) => {
        if (!active) return
        setData(response)
      })
      .catch((error: unknown) => {
        if (!active) return
        if (error instanceof DOMException && error.name === "AbortError") return
        setData(null)
        setIsError(true)
        setErrorMessage(error instanceof Error ? error.message : "Unknown request error")
      })
      .finally(() => {
        if (active) setIsPending(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [address, isConnected, reloadKey])

  return {
    data,
    isPending,
    isError,
    errorMessage,
    reload: () => setReloadKey((key) => key + 1),
  }
}
