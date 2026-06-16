# Webull Market Sync + Discord Alerts

This service runs a market scanner, scores each asset with the learned Buy Alert Monitor rules, shows a local web dashboard, and sends qualifying alerts to Discord.

## Quick Start

```bash
cp .env.example .env
npm run dev
```

Open:

```text
http://127.0.0.1:8787
```

Run one dry scan:

```bash
npm run scan
```

## Environment

- `DISCORD_WEBHOOK_URL`: Discord webhook URL.
- If `DISCORD_WEBHOOK_URL` is empty locally, the server can read a webhook from `Alertbot.rtf` or `URLBot.txt`.
- `DRY_RUN=1`: does not post to Discord. Set `DRY_RUN=0` when ready.
- `WATCHLIST`: comma-separated symbols like `SPY:etf,QQQ:etf,BTCUSD:crypto`.
- `ALERT_MIN_SCORE`: default `65`.
- `WATCH_MIN_SCORE`: default `45`; included in dashboard/digest as watch ideas.
- `DIGEST_INTERVAL_MINUTES`: sends a Discord watchlist summary at this interval.
- `ALERT_COOLDOWN_MINUTES`: prevents repeated alerts for the same symbol.
- `WEBULL_ACCESS_TOKEN`: bearer token if your Webull OpenAPI setup provides one.
- `WEBULL_HTTP_ENDPOINT`: defaults to `https://api.webull.com`.

## Webull Notes

Webull OpenAPI market data requires API credentials and, for US stocks/ETFs, a separate OpenAPI market-data subscription. The service uses these official endpoints:

- `/openapi/market-data/stock/snapshot`
- `/openapi/market-data/stock/bars`
- `/openapi/market-data/crypto/snapshot`

If authentication is not ready, keep `DRY_RUN=1`; the server will show provider errors on the dashboard instead of crashing.

## Endpoints

- `GET /` dashboard
- `GET /health`
- `GET /api/status`
- `GET /api/config`
- `POST /api/scan`
- `POST /api/test-discord`

## Recommended Free Hosts

For a simple Node web service, Render is the easiest free test host, but free web services spin down after 15 minutes without inbound traffic. Koyeb also has a free web service instance, but it scales down to zero after 1 hour without traffic. Both are fine for a hobby market monitor if you add an external uptime ping to `/health`.

Cloud settings:

```text
Build Command: npm install
Start Command: npm start
Health Check Path: /health
Environment:
  HOST=0.0.0.0
  DRY_RUN=0
  DISCORD_WEBHOOK_URL=your Discord webhook
  MARKET_PROVIDER=webull
  WEBULL_APP_KEY=...
  WEBULL_APP_SECRET=...
  WEBULL_ACCESS_TOKEN=...
```

## Deploy

Set the same environment variables on your host. For read-only monitoring, never expose trading permissions. Use market-data only credentials and keep the Discord webhook private.

PM2 example:

```bash
pm2 start ecosystem.config.cjs
pm2 logs webull-market-discord-alerts
```

## Cloudflare Worker Cron Version

The serverless cron scanner lives in `cf-worker/`.

Use this when you want Cloudflare to wake the bot every 5-15 minutes instead of running an always-on Node server.

```bash
npm run cf:dev
npm run cf:deploy
```

Current cron schedule:

```toml
crons = ["*/5 * * * *"]
```

Change `cf-worker/wrangler.toml` to `*/15 * * * *` for a 15-minute scan.
