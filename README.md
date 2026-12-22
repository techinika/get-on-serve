# Serve

An OpenAI-compatible API gateway over Amazon Bedrock. Customers get one API key
and one base URL; we handle AWS credentials, model routing, metering and
billing.

```
Customer code ──► Cloudflare Worker ──► Amazon Bedrock
  (OpenAI SDK)      auth · rate limit      Converse API
                    meter · cache
                           │
                    Supabase Postgres
                    keys · ledger · usage
```

## Why these choices

| Decision | Reason |
|---|---|
| **OpenAI-compatible API** | Every existing tool (OpenAI SDKs, LangChain, Vercel AI SDK, Cursor) works by changing one line. A bespoke API would mean nobody integrates. |
| **Bedrock `Converse` API** | Normalises request/response shape across Anthropic, Amazon, Meta and Mistral. `InvokeModel` would need a hand-written adapter per model family. |
| **Prepaid credits** | Pesapal has no saved-card auto-charge for metered usage. Postpaid would mean eating Bedrock costs on unpaid invoices. |
| **USD end to end** | Credits, Bedrock cost and the Pesapal charge are all USD. No FX conversion means no rate drift, no mis-quoted top-ups, and a DB CHECK can enforce that $10 paid grants exactly $10. |
| **Hand-rolled SigV4 + eventstream** | The AWS JS SDK needs Node builtins and is ~500KB — unusable on Workers. |
| **All money math in Postgres** | `calc_request_cost()` is the only thing that may decide a price. The worker reports observed tokens; the database owns the rate card, markup, balance and ledger. |
| **Integer micro-USD, USD-only** | Token costs land around $0.000004. Floats drift over millions of requests. Local currency exists only at the Pesapal boundary. |
| **No cached balances** | Authorisation reads live state every request. A cached balance meant solvency was judged on data up to 60s stale. |

## Repository layout

```
apps/
  gateway/          Cloudflare Worker — the public API (computes no prices)
    src/bedrock/    SigV4 client + AWS eventstream parser
    src/translate/  OpenAI <-> Bedrock Converse translation
    src/routes/     chat completions, embeddings, models, recommend
    test/           parser, pricing and translation tests
  web/              Next.js 15 dashboard, playground, billing
packages/
  shared/           model catalog, pricing engine, recommender, OpenAI types
supabase/
  migrations/       schema, pricing authority, RLS, cron + queues
  test/             SQL test suite (run against real Postgres)
```

## Where money lives

Everything financial is computed and stored in Postgres. The worker is not
trusted with arithmetic.

| Concern | Owner |
|---|---|
| Credit balance | `accounts.balance_micro_usd` (BIGINT micro-USD) |
| Audit trail | `ledger_entries` — every movement, with running balance |
| Rate card | `models.input_per_1m` / `output_per_1m` |
| Markup & floor | `pricing_config` (singleton row) |
| Cost calculation | `calc_request_cost()` — the single source of truth |
| Charge + debit + ledger | `gw_record_usage()` — one transaction |
| Pre-flight solvency | `gw_authorize_request()` — live, uncached |
| Retail prices | `model_pricing` view (markup applied in SQL, multiplier never exposed) |
| USD invariant | `payments_usd_credit_matches_amount` CHECK — a USD payment cannot credit an amount different from what it charged |

The worker sends only what it observed — model slug, token counts, latency,
status. It cannot influence what it is charged.

Changing your margin is one statement, with no deploy:

```sql
update pricing_config set markup = 1.25, min_billable_micro_usd = 1500;
```

`packages/shared/src/pricing.ts` mirrors the same arithmetic for display and
estimation only. Both test suites assert identical reference figures (1,000 in /
500 out on Sonnet = 10,500 micro-USD upstream, 12,600 billed at 1.20x), so
divergence fails the build.

## Scheduled work (pg_cron + pgmq + pg_net)

| Job | Schedule | Why |
|---|---|---|
| `reconcile-stale-payments` | every 5 min | Pesapal IPNs get lost. Without this a customer who paid never gets credit. |
| `rollup-usage` | hourly | Dashboard reads `usage_daily` instead of scanning raw events. |
| `low-balance-alerts` | hourly | Customers should learn they are out of credit by email, not by 402. |
| `prune-usage-events` | daily 03:30 | Request logs are capped at 90 days. The ledger is kept forever. |
| `purge-queue-archives` | daily 03:45 | Archived pgmq messages otherwise grow without bound. |

Queues are drained by `/api/cron/*` routes, authenticated with the
`app_settings.cron_secret` shared secret. Work that needs an external API call
(confirming a payment with Pesapal, sending email) goes through those routes
rather than being attempted in plpgsql.

After deploying, point the database at your site:

```sql
update app_settings set site_url = 'https://serve.get-on.tech';
select cron_secret from app_settings;  -- for debugging only
```

## Setup

### 1. Supabase

Create a project, then run the migrations in order:

```bash
supabase link --project-ref <ref>
supabase db push
```

Or paste `supabase/migrations/000{1..5}_*.sql` into the SQL editor in order.

This creates the schema, the gateway RPCs, row-level security, and seeds the
model catalog. A trigger gives every new signup $0.25 of free credit.

### 2. Enable Bedrock models

In the AWS console, **Bedrock → Model access**, request access for every model
in the catalog. Requests will fail with `AccessDeniedException` until this is
done. Create an IAM user with only:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:Converse", "bedrock:ConverseStream"],
    "Resource": "*"
  }]
}
```

### 3. Gateway

```bash
cd apps/gateway
cp .dev.vars.example .dev.vars    # fill in secrets

# Create the KV namespace and paste the id into wrangler.toml
pnpm exec wrangler kv namespace create CACHE

pnpm dev          # http://localhost:8787
pnpm test         # parser + pricing + translation
pnpm deploy
```

Production secrets:

```bash
wrangler secret put SUPABASE_URL
wrangler secret put SUPABASE_SERVICE_ROLE_KEY
wrangler secret put AWS_ACCESS_KEY_ID
wrangler secret put AWS_SECRET_ACCESS_KEY
wrangler secret put INTERNAL_SECRET
```

### 4. Web app

```bash
cp .env.example apps/web/.env.local   # fill in
pnpm dev:web                          # http://localhost:3000
```

### 5. Pesapal

Register the IPN URL **once** and store the returned id as `PESAPAL_IPN_ID`:

```bash
pnpm register:ipn
```

Start on the sandbox base URL (`https://cybqa.pesapal.com/pesapalv3`) and switch
to `https://pay.pesapal.com/v3` for live.

All charges are in USD, so there is no currency or FX configuration. **Confirm
your Pesapal merchant account is enabled for USD** — accounts provisioned for
M-Pesa only may be restricted to KES, in which case `SubmitOrderRequest` will
reject a USD order. If you do need local-currency charging, the `currency` and
`fx_rate` columns on `payments` are still there; only the defaults changed.

### 6. Email (optional)

Low-balance notifications drain through `/api/cron/notifications`. Set
`RESEND_API_KEY` and `EMAIL_FROM` to enable delivery; without them the queue
still drains and logs, so nothing backs up.

### 7. CI

The workflow at `.github/workflows/deploy-gateway.yml` typechecks, tests and
deploys the worker on push to `main` when `apps/gateway/**` or
`packages/shared/**` change. Set these repository secrets:

`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
`GATEWAY_INTERNAL_SECRET`, and the `GATEWAY_URL` variable for the smoke test.

## Mail: SMTP submission

SMTP is a second transport for Mail, alongside REST. The relay holds no AWS
or database credentials. It authenticates and submits to the Worker over HTTPS.
The Worker checks the login on every submission and sends via SES. There is no
local spool: SMTP 250 after DATA means SES accepted the message, not delivery.
Both transports reserve credit per recipient plus content bytes. Failed sends
are refunded. Investigate stale `usage_events` rows with `product='mail'` and
`status_code=202` against provider records before settling via `mail_finish`;
do not blindly resend after an ambiguous timeout.

### Deployment order

1. Apply `0015_smtp_integration.sql` with `pnpm db:push:psql` **before**
   deploying the web and gateway changes. Both REST and SMTP require the new RPCs.
2. Generate a dedicated random secret (`openssl rand -hex 32`). Set the same
   value on the relay and the Worker with
   `pnpm --filter @serve/gateway exec wrangler secret put SMTP_RELAY_SECRET --env=""`.
   Deploy the gateway. Keep this distinct from the dashboard internal secret.
3. Give the relay a DNS-only hostname pointing at a TCP-capable host. Allow
   inbound TCP 587 and 465. Mount a matching full-chain TLS certificate and
   private key readable by container UID 1000. Restart after certificate renewal.
4. Create `/etc/serve/smtp.env` outside the repository with restricted permissions:

   ```dotenv
   SMTP_HOST=smtp.example.com
   GATEWAY_URL=https://serve-gateway.getonlinetechapp.workers.dev
   SMTP_RELAY_SECRET=replace-with-the-worker-secret
   TLS_CERT=/tls/fullchain.pem
   TLS_KEY=/tls/privkey.pem
   ```

5. From the repo root, build and start the relay. Alternatively, the SMTP
   workflow publishes `ghcr.io/techinika/get-on-serve-smtp:<commit-sha>`.

   ```bash
   docker build -f apps/smtp/Dockerfile -t serve-smtp .
   docker run -d --restart unless-stopped --name serve-smtp \
     --env-file /etc/serve/smtp.env -v /etc/serve/tls:/tls:ro \
     -p 587:2587 -p 465:2465 serve-smtp
   ```

6. Set `SMTP_HOST` on the web host, deploy Next.js and open **Mail → Integrations → SMTP**.
   Test with a verified sender and an inbox you control. See `/docs/mail#smtp`
   for supported content and limits. REST credentials cannot authenticate via SMTP.

`pnpm --filter @serve/smtp test` exercises both TLS modes using Python 3,
OpenSSL and a mock gateway, without contacting SES.

## Gateway configuration

Three distinct places, and conflating them is the usual cause of a Worker that
deploys fine then 500s on first request.

### 1. Cloudflare Worker secrets — encrypted, set once

```bash
pnpm secrets:push            # pushes all of these from your .env
# or individually:
pnpm --filter @serve/gateway exec wrangler secret put SUPABASE_URL
```

| Secret | Required | Value | Breaks if missing |
|---|---|---|---|
| `SUPABASE_URL` | yes | `https://<ref>.supabase.co` | Every authenticated request |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Settings → API → `service_role` | Every authenticated request |
| `AWS_ACCESS_KEY_ID` | yes | IAM user with Bedrock invoke | All inference |
| `AWS_SECRET_ACCESS_KEY` | yes | — | All inference |
| `INTERNAL_SECRET` | optional | `openssl rand -hex 32`, must equal `GATEWAY_INTERNAL_SECRET` in the web app | Dashboard playground only |

`SUPABASE_URL` is the **project** URL, not the Postgres connection string. The
worker talks to PostgREST over HTTPS, not to Postgres directly.

### 2. Non-secret vars — committed in `wrangler.toml`

| Var | Value | Notes |
|---|---|---|
| `AWS_REGION` | `eu-west-1` | Must match `.env`. Every catalog model is prefix-free, so any region offering them works — verify with `pnpm check:models`. |
| `ENVIRONMENT` | `production` | Echoed by `/health` |

Also in `wrangler.toml`: the `CACHE` KV namespace id (create with
`wrangler kv namespace create CACHE`), the `RATE_LIMITER` binding, and the
`ANALYTICS` dataset. The KV id ships as a placeholder and must be replaced.

Deliberately **not** here: markup and the minimum charge. Those live in
`pricing_config` so the worker, the web app and the ledger cannot disagree.

### 3. GitHub repository secrets — for CI deploys

`.github/workflows/deploy-gateway.yml` pushes the Worker secrets at deploy time,
so they live in GitHub Environments rather than in any file.

| Repository secret | Purpose |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Deploy permission (Workers Scripts: Edit) |
| `CLOUDFLARE_ACCOUNT_ID` | Target account |
| `SUPABASE_URL` | Forwarded to the Worker |
| `SUPABASE_SERVICE_ROLE_KEY` | Forwarded to the Worker |
| `AWS_ACCESS_KEY_ID` | Forwarded to the Worker |
| `AWS_SECRET_ACCESS_KEY` | Forwarded to the Worker |
| `GATEWAY_INTERNAL_SECRET` | Forwarded as `INTERNAL_SECRET` |

Plus the repository **variable** `GATEWAY_URL` for the post-deploy smoke test.

Check what actually landed:

```bash
pnpm gateway:status
```


## API

Base URL: `https://api.serve.get-on.tech/v1`

| Endpoint | Auth | Notes |
|---|---|---|
| `POST /v1/chat/completions` | key | Streaming, tools, vision |
| `POST /v1/embeddings` | key | Titan and Cohere |
| `GET /v1/models` | public | Catalog with retail pricing |
| `GET /v1/key` | key | Balance and limits; costs nothing |
| `POST /v1/recommend` | public | Task description → ranked models |

### Extensions beyond the OpenAI spec

Both are additive, so standard clients are unaffected.

```jsonc
{
  "model": "claude-haiku-4-5",
  "messages": [...],
  "fallbacks": ["nova-pro", "llama-3-3-70b"],  // reroute on throttle/5xx
  "cache": true                                 // exact-match cache, free hits
}
```

## Pricing model

Set by `PRICE_MARKUP` (default `1.20`, i.e. +20% over AWS list) and
`MIN_BILLABLE_MICRO_USD` (default `1000` = $0.001).

The floor matters: at 20% markup a Nova Micro call earns fractions of a cent
while still consuming a worker invocation, a KV read and a Postgres write. The
minimum keeps high-volume cheap-model traffic from running at a loss.

Cache hits are billed at **zero** — they never reach Bedrock, so the entire
saving goes to the customer.

## Things to address before launch

1. **Verify all prices** in `supabase/migrations/0004_seed_models.sql` against
   the [Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/). The
   seeded values are representative, not authoritative.
2. **Review AWS terms on reselling Bedrock inference.** Operating this as a paid
   multi-tenant proxy on your own AWS account has real contractual exposure. The
   `byo_aws_*` columns on `accounts` support a BYO-key mode where customers
   supply their own credentials and you charge a flat platform fee — no resale
   risk on that path.
3. **Unbilled requests if Supabase is unreachable.** Metering runs after the
   response via `waitUntil`; if that write fails the request goes unbilled and is
   logged as `METERING_FAILED`. A Supabase-hosted queue cannot fix this, because
   Supabase is the thing that is down — closing it needs a Cloudflare Queue or a
   KV spool drained by the reconciliation cron.
4. **Confirm Pesapal accepts USD** on your merchant account. Everything now
   charges in USD; a KES-only account will reject orders at checkout.
5. **Set a Bedrock spend alarm** in AWS Budgets. Prepaid credits bound customer
   spend, but a bug in metering would not bound yours.
6. **Add abuse controls.** Prepaid credit limits financial damage but not
   reputational damage from content generated through your AWS account.

## Tests

```bash
# Worker: 62 assertions
pnpm test

# Database: 85 assertions (needs Docker)
docker run -d --name serve-sb -e POSTGRES_PASSWORD=test \
  -p 55434:5432 supabase/postgres:15.8.1.060
pnpm db:test
```

The worker suite covers the AWS eventstream binary parser (including frames
split across chunk boundaries and byte-at-a-time delivery), the recommender, and
OpenAI↔Converse translation in both directions including tool calls and
streaming.

The database suite covers what TypeScript cannot reach: cost arithmetic and
rounding, the minimum-charge floor, free cache hits, balance debiting, ledger
reconciliation (`sum(ledger) == balance`), request idempotency, allowlist and
spend-cap enforcement, payment double-credit prevention, the cron jobs, and the
queue wrappers, and the USD billing invariants. Both run in CI; a deploy is
blocked if either fails.

## Licence

Not affiliated with or endorsed by Amazon Web Services, Anthropic, Meta or
Mistral AI.
