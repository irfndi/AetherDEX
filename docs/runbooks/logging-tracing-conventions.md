# Logging and tracing conventions

Grounded in what the API does today (`apps/api/src/index.ts` inline
structured request logger, `observability.enabled` at 100% sampling in
`wrangler.jsonc`) plus the additive helpers in
`apps/api/src/observability/`. New code follows this page; existing
call sites migrate opportunistically (wiring points below) — this page
does not claim un-wired call sites use it.

## Structured log lines

One JSON object per line, through `logEvent()` in
`src/observability/structured-log.ts`:

```json
{
  "timestamp": "2026-12-13T00:00:00.000Z",
  "level": "error",
  "event": "invariant_violation",
  "service": "api",
  "invariant": "chain_id_match",
  "actualChainId": 1,
  "expectedChainId": 11155111
}
```

- Required: `timestamp` (ISO), `level` (`debug|info|warn|error`),
  `event` (snake_case noun phrase), `service` (`"api"`).
- Fields are flat scalars only. `bigint` is stringified; `undefined`
  fields are dropped. Nested objects/arrays don't belong in fields —
  flatten or log a second line.
- **Never log secrets**: private keys, keeper signer material, auth
  headers, SIWE signatures, RPC URLs with credentials. On-chain
  addresses/pool ids/tx hashes are public and fine.
- Logging must never break the request/money path: `logEvent` swallows
  sink errors. Invariant helpers log first, then throw — the throw,
  not the log, is what fails closed.

## Events

| Event                         | Level                     | Meaning                                                                            |
| ----------------------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `invariant_violation`         | error                     | A runtime invariant on a money path broke; execution stopped at the assertion site |
| `invariant_blocked_request`   | error                     | `invariantGuard()` converted a violation into the generic 500 for a request        |
| (request lines in `index.ts`) | info/warn/error by status | method/path/status/durationMs — the pre-existing inline logger                     |

Grep patterns that matter operationally:

- `"event":"invariant_violation"` — money-path safety incident.
- `"level":"error"` without the above — unexpected 500s / thrown handlers.

## Runtime invariants (money paths)

`src/observability/invariants.ts` — fail-closed assertions:
`assertInvariant`, `assertAllInvariants` (logs every failure, throws
once naming all), `assertDefined`, and money-specific checks
(`assertAmountWithin`, `assertChainId`, `assertSlippageBps`,
`assertFutureDeadline`, `assertEvmAddress` with optional zero-address
rejection, `assertConfidence01`). Effect services use
`failInvariantEffect` for a typed failure instead of a throw.

Rules:

- An invariant break **stops execution**. Don't catch-and-continue on
  swap/liquidity/keeper-execution paths.
- Throwing with `InvariantViolationError` is the only sanctioned way
  invariant detail exists server-side; `src/middleware/invariant-guard.ts`
  turns it into the generic `{error:"Internal server error"}` 500 so
  detail never reaches clients. Mount it on money-path routers after
  rate limiting: `router.post("/build", rateLimit(), invariantGuard(), handler)`.

## Tracing

Workers observability is enabled (`wrangler.jsonc`, 100% head sampling)
— request traces, exceptions, and `console.*` structured lines land in
Workers Logs / `wrangler tail` together. There is no OpenTelemetry
instrumentation in the API today; the convention until then:

- Correlate by structured fields (`invariant`, ids, `path`, `method`),
  not by prose.
- Cron/queue (keeper) work has no request to attach to: log the tick
  result as one structured line (the keeper already logs its counts as
  JSON) and record keeper evaluations per
  `docs/runbooks/keeper-deterministic-replay.md`.

## Wiring points (owned by service workstreams, listed not done)

These call sites are where the helpers belong once their owning files
are touched; the helpers are additive and unused-by-default today:

1. `src/index.ts` — mount `invariantGuard()` globally or per money
   router; optionally replace the inline logger with `logEvent`.
2. `src/workers/queue-handler.ts` TP/SL execution — `assertChainId`,
   `assertFutureDeadline`, `assertEvmAddress(requireNonZero)` before
   signing (mirrors guards its tests already pin behaviourally).
3. `src/routes/swap.ts` / liquidity build — `assertAmountWithin`,
   `assertSlippageBps` on user-supplied amounts.
4. `src/services/keeper.service.ts` — `assertConfidence01` on
   `PolicyEvaluation.confidence`; Clock seam per the replay runbook.
