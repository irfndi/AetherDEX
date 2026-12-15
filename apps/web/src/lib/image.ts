const SAFE_IMAGE_PROTOCOLS: Record<string, true> = {
  "https:": true,
}

/**
 * Allow only https: (no mixed-content breakage, no cleartext) and data:image
 * URLs as <img> sources. Anything else: http:, ipfs:, javascript:, other
 * data: types such as text/html, relative paths, is rejected so untrusted
 * token-list logoURI values cannot leak referrers/IPs to arbitrary hosts or
 * silently break on https pages.
 */
const safeImageUrlCache = new Map<string, boolean>()

export function isSafeImageUrl(url: string): boolean {
  const cached = safeImageUrlCache.get(url)
  if (cached !== undefined) return cached
  let result: boolean
  try {
    const parsed = new URL(url)
    result =
      SAFE_IMAGE_PROTOCOLS[parsed.protocol] === true ||
      (parsed.protocol === "data:" && parsed.pathname.startsWith("image/"))
  } catch {
    result = false
  }
  // Bounded: logo URLs are a small, stable set; clear rather than grow.
  if (safeImageUrlCache.size >= 512) safeImageUrlCache.clear()
  safeImageUrlCache.set(url, result)
  return result
}
