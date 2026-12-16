/**
 * Wire-level Content-Encoding regression check (the double-gzip bug).
 *
 * Why this exists: when the app pre-gzipped responses (hono `compress`,
 * whose Response lacked encodeBody:"manual"), workerd's automatic encoding
 * encoded the body a SECOND time. The wire carried gzip-twice under a
 * single `Content-Encoding: gzip` header, so browser fetch()/curl text was
 * binary garbage and every page parsing pools/positions/profitability
 * failed on the real API. In-process unit tests (app.request / SELF.fetch
 * body reads) never cross HTTP serialization, so they stayed green — this
 * script is the guard that actually crosses it: raw HTTP in, decode-once
 * per the Content-Encoding label (exactly what a browser/fetch client
 * does), then JSON.parse.
 *
 * Prerequisites (real local stack, seeded so routes return 200):
 *   cd apps/api
 *   bunx wrangler d1 migrations apply aetherdex-main --local
 *   bun scripts/demo-seed.ts            # or: bun run demo:seed
 *   bunx wrangler dev --local --port 8080
 *
 * Run (separate terminal):
 *   bun apps/api/scripts/check-content-encoding.ts
 *   bun apps/api/scripts/check-content-encoding.ts --base http://127.0.0.1:8099
 *   API_BASE_URL=http://127.0.0.1:8099 bun apps/api/scripts/check-content-encoding.ts
 *
 * Exits 1 if any (path × Accept-Encoding) case fails: wrong/missing/extra
 * encoding layers, unparseable JSON after one decode, non-200, or missing
 * security headers (x-content-type-options).
 */
import { request } from "node:http"
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib"

const DEMO_USER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const PATHS = [
  "/api/v1/ping",
  "/api/v1/pools?compact=1",
  `/api/v1/users/${DEMO_USER}/positions`,
  `/api/v1/users/${DEMO_USER}/profitability`,
]
const ACCEPT_ENCODINGS: readonly (string | null)[] = ["gzip", "br, gzip", "identity", null]

function parseBase(argv: string[]): URL {
  const flagIndex = argv.indexOf("--base")
  const fromFlag = flagIndex >= 0 ? argv[flagIndex + 1] : undefined
  return new URL(fromFlag ?? process.env.API_BASE_URL ?? "http://127.0.0.1:8080")
}

interface RawResponse {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly body: Buffer
}

function rawGet(base: URL, path: string, acceptEncoding: string | null): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {}
    if (acceptEncoding !== null) headers["Accept-Encoding"] = acceptEncoding
    const req = request({ host: base.hostname, port: base.port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end()
  })
}

function headerValue(headers: RawResponse["headers"], name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value.join(", ") : value
}

/** Decode exactly once, per the Content-Encoding label — what fetch()/browsers do. */
function decodeOnce(body: Buffer, contentEncoding: string | undefined): Buffer {
  switch ((contentEncoding ?? "identity").toLowerCase()) {
    case "identity":
      return body
    case "gzip":
      return gunzipSync(body)
    case "br":
      return brotliDecompressSync(body)
    case "deflate":
      return inflateSync(body)
    default:
      throw new Error(`unsupported Content-Encoding: ${contentEncoding}`)
  }
}

const isGzip = (buf: Buffer): boolean => buf[0] === 0x1f && buf[1] === 0x8b

async function main(): Promise<number> {
  const base = parseBase(process.argv.slice(2))
  let failures = 0
  for (const path of PATHS) {
    for (const acceptEncoding of ACCEPT_ENCODINGS) {
      const label = `GET ${path} Accept-Encoding=${acceptEncoding ?? "(none)"}`
      try {
        const res = await rawGet(base, path, acceptEncoding)
        const encoding = headerValue(res.headers, "content-encoding")
        const problems: string[] = []
        if (res.status !== 200) problems.push(`status=${res.status}`)
        if (!headerValue(res.headers, "x-content-type-options")) problems.push("missing x-content-type-options")
        if (!encoding && isGzip(res.body)) problems.push("unlabeled gzip body (no Content-Encoding)")
        let decoded: Buffer | null = null
        try {
          decoded = decodeOnce(res.body, encoding)
        } catch (err) {
          problems.push(`decode-once failed: ${err instanceof Error ? err.message : String(err)}`)
        }
        if (decoded) {
          if (isGzip(decoded)) problems.push("DOUBLE-GZIP: body still gzip after one decode")
          try {
            JSON.parse(decoded.toString("utf8"))
          } catch {
            problems.push("JSON.parse failed after one decode")
          }
        }
        if (problems.length > 0) {
          failures++
          console.log(`FAIL ${label} CE=${encoding ?? "(none)"} wire=${res.body.length}B :: ${problems.join("; ")}`)
        } else {
          console.log(
            `pass ${label} CE=${encoding ?? "(none)"} wire=${res.body.length}B decoded=${decoded?.length ?? 0}B`,
          )
        }
      } catch (err) {
        failures++
        console.log(`FAIL ${label} :: request error: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  console.log(failures === 0 ? "OK: all responses single-decode to JSON" : `FAILED: ${failures} case(s)`)
  return failures === 0 ? 0 : 1
}

process.exit(await main())
