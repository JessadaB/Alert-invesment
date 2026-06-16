# Cloudflare Worker Cron Scanner

This is the serverless version of the market alert bot. Cloudflare calls the Worker on a cron schedule, the Worker scans the watchlist, sends Discord alerts/digests, and stores the latest status in KV when `ALERT_STATE` is configured.

## Why This Version

- No always-on Node server required.
- Cron schedule can run every 5, 10, or 15 minutes.
- Secrets live in Cloudflare, not in Git.
- Good fit for Cloudflare Workers Free limits.

## Files To Commit

```text
cf-worker/README.md
cf-worker/wrangler.toml
cf-worker/src/worker.js
```

Do not commit Discord webhooks, Webull tokens, `.dev.vars`, or local `.env` files.

## Setup

Install/deploy with Wrangler:

```bash
npm run cf:dev
npm run cf:deploy
```

Create KV for alert cooldowns and latest status:

```bash
npx wrangler kv namespace create ALERT_STATE --config cf-worker/wrangler.toml
```

Copy the returned namespace id into `cf-worker/wrangler.toml` under `[[kv_namespaces]]`.

Set secrets:

```bash
npx wrangler secret put DISCORD_WEBHOOK_URL --config cf-worker/wrangler.toml
npx wrangler secret put WEBULL_APP_KEY --config cf-worker/wrangler.toml
npx wrangler secret put WEBULL_APP_SECRET --config cf-worker/wrangler.toml
npx wrangler secret put WEBULL_ACCESS_TOKEN --config cf-worker/wrangler.toml
```

For local testing, create `cf-worker/.dev.vars`:

```text
DISCORD_WEBHOOK_URL=...
WEBULL_APP_KEY=...
WEBULL_APP_SECRET=...
WEBULL_ACCESS_TOKEN=...
DRY_RUN=1
MARKET_PROVIDER=demo
```

## Cron Frequency

Current cron in `wrangler.toml`:

```toml
crons = ["*/5 * * * *"]
```

Change to every 15 minutes:

```toml
crons = ["*/15 * * * *"]
```

## Endpoints

- `GET /` small status page
- `GET /health`
- `GET /api/status`
- `POST /api/scan`
- `POST /api/test-discord`

`/api/status` returns the latest KV snapshot. `/api/scan` runs a manual scan immediately.
