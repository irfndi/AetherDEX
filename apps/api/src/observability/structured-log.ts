/**
 * Structured logging convention for the Workers API.
 *
 * Every line emitted through `logEvent` is a single JSON object on one line:
 * Workers Logs / `wrangler tail` ingest it directly, and the invariant helpers
 * in `./invariants` build on it so a money-path invariant break is greppable
 * (`"event":"invariant_violation"`) instead of buried in prose.
 *
 * Required fields on every line: `timestamp` (ISO), `level`, `event`,
 * `service` ("api"). Callers add flat scalar fields (ids, amounts-as-strings,
 * durations). Never pass secrets (private keys, auth headers, SIWE signatures)
 * in `fields` — see docs/runbooks/logging-tracing-conventions.md.
 *
 * Logging must never break the request path: `logEvent` swallows sink errors.
 */

export type LogLevel = "debug" | "info" | "warn" | "error"

export type LogFieldValue = string | number | boolean | bigint | null | undefined

export interface LogFields {
  readonly [key: string]: LogFieldValue
}

export interface LogRecord {
  readonly timestamp: string
  readonly level: LogLevel
  readonly event: string
  readonly service: "api"
  readonly [key: string]: string | number | boolean | null
}

/** bigint -> decimal string (JSON has no bigint); undefined fields are dropped. */
export function sanitizeLogFields(fields: LogFields): Record<string, string | number | boolean | null> {
  const sanitized: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    sanitized[key] = typeof value === "bigint" ? value.toString() : value
  }
  return sanitized
}

function write(level: LogLevel, line: string): void {
  if (level === "error") {
    console.error(line)
  } else if (level === "warn") {
    console.warn(line)
  } else {
    console.log(line)
  }
}

/**
 * Emit one structured log line and return the record (handy for tests).
 * `now` is injectable so replay/deterministic contexts control the clock.
 */
export function logEvent(
  level: LogLevel,
  event: string,
  fields: LogFields = {},
  now: () => number = Date.now,
): LogRecord {
  const record: LogRecord = {
    timestamp: new Date(now()).toISOString(),
    level,
    event,
    service: "api",
    ...sanitizeLogFields(fields),
  }
  try {
    write(level, JSON.stringify(record))
  } catch {
    // A broken sink must not fail a money path; the invariant throw that
    // follows a violation log is what stops execution.
  }
  return record
}
