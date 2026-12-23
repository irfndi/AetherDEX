# AetherDEX Alchemy infrastructure

This Alchemy Stack is the source of truth for the AetherDEX Cloudflare runtime:
the API Worker, Pages projects, D1, KV, R2, Durable Objects, Queues, and queue consumers. It
uses explicit physical names matching the Wrangler environments so an existing
resource can be imported with Alchemy's adoption flow.

Install dependencies:

```bash
bun install
```

Validate the Stack locally:

```bash
bunx tsc --noEmit
```

Preview the development stage without changing Cloudflare:

```bash
bun run plan:dev
```

Adopt the existing development resources and deploy the Worker:

```bash
bun run deploy:dev
```

The same flow applies to staging:

```bash
bun run deploy:staging
```

Alchemy also provisions the Pages project and build configuration. The current
Alchemy Pages provider does not upload static assets, so upload the built SPA
after provisioning:

```bash
bun run web:deploy:dev
bun run web:deploy:staging
```

Set `VITE_API_URL` and `VITE_REOWN_PROJECT_ID` before the web upload. These are
Vite build-time values, so Pages deployment variables cannot repair a bundle
that was already built locally. `VITE_WS_URL` is optional and is derived from
the API URL when absent.

Use `AETHERDEX_HOOK`, `AETHERDEX_TREASURY`, `AETHERDEX_ROUTER`,
`AETHERDEX_FACTORY`, `AETHERDEX_POSITION_MANAGER`, and
`AETHERDEX_POOL_MANAGER` for contract addresses. The stack maps these names to
the Worker binding names while retaining legacy aliases for existing operators.

For the current account, the dev deployment uses the existing
`aetherdexcloudflare-tradehistory-dev-irfandi-nfwtu3epiocsqpii` bucket by
setting `STORAGE_BUCKET_NAME` in the shell or `.env`. Other AetherDEX resources
are created with environment-specific names because no matching D1, KV, Queue,
Durable Object, or Worker resources existed to adopt. Do not adopt unrelated
Cloudflare resources that happen to have similar binding types.

`--adopt` is intentional: it lets Alchemy take ownership of pre-existing
Cloudflare resources instead of failing on a name collision. Review the plan
before deploying. It does not discover unrelated resources by type; names must
match the desired AetherDEX resource.

Inspect the deployed resource:

```bash
bun alchemy state get \
  --stack AetherDEXCloudflare \
  --stage $(sh scripts/dev-stage.sh) \
  --fqn TradeHistory
```

The first deployment may require Alchemy authentication. Use `alchemy login` or
the configured profile before deploying. RPC endpoints and contract addresses
are supplied through an uncommitted `infra/alchemy/.env` file; Alchemy manages
Cloudflare, while the RPC provider remains a separate network dependency.

After deployment, Alchemy prints the Worker URL. A successful smoke test should
return JSON from `/health` and `/api/v1/ping`; a Cloudflare `404 Not Found`
without a corresponding Worker tail event means the request did not reach the
Worker and is a workers.dev routing/deployment problem, not an API route error.

## CI deployment flow

The `Deploy staging canary` workflow is manual-only (`workflow_dispatch`): it has
never completed a deploy, because the staging `CLOUDFLARE_API_TOKEN` is invalid
(`Invalid access token [code: 9109]`) and every run stops at `wrangler whoami`.
Dispatching it deploys the `staging` Alchemy stage, uploads the
`aetherdex-web-staging` Pages project, and checks both `/api/v1/ping` and
`/health`. It returns to running on every successful CI run on `main` once the
token is rotated and the `workflow_run` trigger is restored.

Production is released only by a tag such as `v0.2.0`. The release guard
requires the tag commit to be on `main` and requires `0.2.0` in the root,
API, web, and shared package manifests. The production GitHub environment
must approve the deployment and provide the Cloudflare, RPC, contract-address,
and Vite secrets used by the workflow.
