const DEFAULT_WATCHLIST = "SPY:etf,QQQ:etf,IWM:etf,TLT:etf,GLD:commodity,BTCUSD:crypto,ETHUSD:crypto";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/") return htmlResponse(renderHome());
      if (request.method === "GET" && url.pathname === "/health") {
        return jsonResponse({ ok: true, worker: "market-alert-cron", at: new Date().toISOString() });
      }
      if (request.method === "GET" && url.pathname === "/api/status") {
        const status = await getStatus(env);
        return jsonResponse(status || { ok: true, message: "No scan stored yet. Use POST /api/scan or wait for cron.", at: new Date().toISOString() });
      }
      if (request.method === "POST" && url.pathname === "/api/scan") {
        const result = await scanMarket(env, "manual");
        ctx.waitUntil(saveStatus(env, result));
        return jsonResponse(result);
      }
      if (request.method === "POST" && url.pathname === "/api/test-discord") {
        await sendDiscord(env, [
          "**Market Alert Worker test**",
          "ทดสอบ alert จาก Cloudflare Worker",
          `At: ${new Date().toISOString()}`,
          "_Information only, not investment advice._"
        ].join("\n"));
        return jsonResponse({ ok: true, dryRun: isDryRun(env), discordConfigured: Boolean(env.DISCORD_WEBHOOK_URL) });
      }
      return jsonResponse({ error: "Not found" }, 404);
    } catch (error) {
      return jsonResponse({ ok: false, error: error.message, at: new Date().toISOString() }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const result = await scanMarket(env, "cron");
      await saveStatus(env, result);
    })());
  }
};

async function scanMarket(env, reason) {
  const startedAt = new Date().toISOString();
  const assets = [];
  const errors = [];
  for (const asset of parseWatchlist(env.WATCHLIST || DEFAULT_WATCHLIST)) {
    try {
      const market = await getMarketData(env, asset);
      const scored = scoreAsset(env, market);
      assets.push(scored);
      await maybeSendAlert(env, scored);
    } catch (error) {
      const failed = {
        symbol: asset.symbol,
        type: asset.type,
        signal: "ERROR",
        score: 0,
        focus: "Provider error",
        error: error.message,
        updatedAt: new Date().toISOString()
      };
      assets.push(failed);
      errors.push(failed);
    }
  }

  assets.sort((a, b) => (b.score || 0) - (a.score || 0));
  await maybeSendDigest(env, assets);

  return {
    ok: errors.length === 0,
    reason,
    dryRun: isDryRun(env),
    provider: env.MARKET_PROVIDER || "webull",
    scannedAt: new Date().toISOString(),
    startedAt,
    watchlistCount: assets.length,
    alerts: assets.filter((a) => a.signal === "BUY" || a.signal === "STRONG_BUY").length,
    watch: assets.filter((a) => a.signal === "WATCH").length,
    hold: assets.filter((a) => a.signal === "HOLD").length,
    errors: errors.length,
    assets
  };
}

function parseWatchlist(raw) {
  return String(raw || DEFAULT_WATCHLIST)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [symbol, type = "stock"] = item.split(":");
      return { symbol: symbol.toUpperCase(), type: type.toLowerCase() };
    });
}

function isDryRun(env) {
  return String(env.DRY_RUN ?? "1") !== "0";
}

async function getMarketData(env, asset) {
  if ((env.MARKET_PROVIDER || "webull") === "demo") return demoMarketData(asset);

  const base = (env.WEBULL_HTTP_ENDPOINT || "https://api.webull.com").replace(/\/$/, "");
  if (asset.type === "crypto") {
    const snapshot = await fetchJson(env, `${base}/openapi/market-data/crypto/snapshot?symbols=${encodeURIComponent(asset.symbol)}`);
    return normalizeMarketData(asset, snapshot, []);
  }

  const qs = new URLSearchParams({
    symbol: asset.symbol,
    ticker: asset.symbol,
    includeExtended: "true"
  });
  const barsQs = new URLSearchParams({
    symbol: asset.symbol,
    ticker: asset.symbol,
    interval: "D",
    count: "260"
  });
  const [snapshot, bars] = await Promise.all([
    fetchJson(env, `${base}/openapi/market-data/stock/snapshot?${qs}`),
    fetchJson(env, `${base}/openapi/market-data/stock/bars?${barsQs}`)
  ]);
  return normalizeMarketData(asset, snapshot, bars);
}

async function fetchJson(env, url) {
  const headers = {
    accept: "application/json",
    "content-type": "application/json"
  };
  if (env.WEBULL_APP_KEY) headers["x-app-key"] = env.WEBULL_APP_KEY;
  if (env.WEBULL_REGION_ID) headers["x-region-id"] = env.WEBULL_REGION_ID;
  if (env.WEBULL_ACCESS_TOKEN) headers.authorization = `Bearer ${env.WEBULL_ACCESS_TOKEN}`;
  const response = await fetch(url, { headers });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  if (!response.ok) throw new Error(`Webull HTTP ${response.status}: ${JSON.stringify(body).slice(0, 240)}`);
  return body;
}

function firstObject(payload) {
  if (Array.isArray(payload)) return payload[0] || {};
  if (payload && Array.isArray(payload.data)) return payload.data[0] || {};
  if (payload && payload.data && typeof payload.data === "object") return payload.data;
  return payload || {};
}

function normalizeMarketData(asset, snapshotPayload, barsPayload) {
  const snap = firstObject(snapshotPayload);
  const bars = normalizeBars(barsPayload);
  const latestBar = bars.at(-1) || {};
  const price = numeric(snap.latestPrice, snap.lastPrice, snap.price, snap.close, snap.p, latestBar.close);
  const high52 = numeric(snap.high52Week, snap.fiftyTwoWeekHigh, snap.high52, maxOf(bars, "high"));
  const low52 = numeric(snap.low52Week, snap.fiftyTwoWeekLow, snap.low52, minOf(bars, "low"));
  return {
    symbol: asset.symbol,
    type: asset.type,
    price,
    high52,
    low52,
    volume: numeric(snap.volume, snap.v, latestBar.volume),
    returns: computeReturns(price, bars, snap),
    ma50: movingAverage(bars, 50),
    ma200: movingAverage(bars, 200),
    barsCount: bars.length,
    updatedAt: new Date().toISOString()
  };
}

function normalizeBars(payload) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  return rows
    .map((row) => ({
      time: row.t || row.time || row.timestamp || row.date,
      high: numeric(row.h, row.high),
      low: numeric(row.l, row.low),
      close: numeric(row.c, row.close, row.price),
      volume: numeric(row.v, row.volume)
    }))
    .filter((row) => Number.isFinite(row.close));
}

function numeric(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const n = Number(String(value).replace(/[%,$]/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function maxOf(rows, key) {
  const vals = rows.map((row) => row[key]).filter(Number.isFinite);
  return vals.length ? Math.max(...vals) : null;
}

function minOf(rows, key) {
  const vals = rows.map((row) => row[key]).filter(Number.isFinite);
  return vals.length ? Math.min(...vals) : null;
}

function movingAverage(bars, count) {
  const slice = bars.slice(-count).map((row) => row.close).filter(Number.isFinite);
  return slice.length ? slice.reduce((sum, val) => sum + val, 0) / slice.length : null;
}

function pct(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

function computeReturns(price, bars, snap) {
  const closeAt = (days) => bars.length > days ? bars[bars.length - 1 - days].close : null;
  return {
    d1: numeric(snap.changeRatio, snap.changePercent, snap.pctChange, pct(price, closeAt(1))),
    d5: pct(price, closeAt(5)),
    m1: pct(price, closeAt(21)),
    m3: pct(price, closeAt(63)),
    ytd: ytdReturn(price, bars),
    y1: pct(price, closeAt(252))
  };
}

function ytdReturn(price, bars) {
  const year = new Date().getUTCFullYear();
  const first = bars.find((bar) => String(bar.time || "").startsWith(String(year)));
  return first ? pct(price, first.close) : null;
}

function demoMarketData(asset) {
  const seed = [...asset.symbol].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const base = asset.type === "crypto" ? 1000 + seed * 90 : 40 + (seed % 220);
  const now = Date.now();
  const bars = Array.from({ length: 260 }, (_, i) => {
    const drift = 1 + (i - 130) * 0.0009;
    const wave = Math.sin((i + seed) / 9) * 0.06;
    const close = base * drift * (1 + wave);
    return {
      time: new Date(now - (259 - i) * 86400000).toISOString().slice(0, 10),
      high: close * 1.02,
      low: close * 0.98,
      close,
      volume: 1000000 + seed * 1000
    };
  });
  return normalizeMarketData(asset, {
    latestPrice: bars.at(-1).close,
    high52Week: maxOf(bars, "high"),
    low52Week: minOf(bars, "low"),
    volume: bars.at(-1).volume
  }, bars);
}

function scoreAsset(env, data) {
  if (data.type === "crypto" || data.type === "commodity") return scoreLayer2(env, data);
  return scoreLayer1(env, data);
}

function scoreLayer1(env, data) {
  const r = data.returns || {};
  const price = data.price || 0;
  const upside = Number(env.DEFAULT_ANALYST_UPSIDE || 12);
  const target = price * (1 + upside / 100);
  const mos = target ? ((target - price) / target) * 100 : 0;
  const pos52 = data.high52 && data.low52 && data.high52 !== data.low52 ? ((price - data.low52) / (data.high52 - data.low52)) * 100 : 50;
  const above200 = data.ma200 ? price >= data.ma200 : pos52 > 45;
  const above50 = data.ma50 ? price >= data.ma50 : pos52 > 55;
  const recovering = !above200 && data.ma200 && price >= data.ma200 * 0.9 && (r.m1 || 0) > 4;
  const panic = ((r.ytd || 0) < 0 || pos52 < 40) && (r.m1 || 0) > 0;
  const checks = [
    check("Basket/fundamental quality", 12, "Default diversified-basket score until fundamentals are connected."),
    check("Below estimated target", price < target ? 20 : 0, `Target uses default upside ${upside}%.`),
    check("Margin of safety", mos > 20 ? 15 : mos > 15 ? 13 : mos > 8 ? 7 : 0, `MoS ${formatPct(mos)}.`),
    check("Financial risk acceptable", 5, "Needs fundamentals feed for full risk scoring."),
    check("Long-term outlook positive", 6, "Needs analyst EPS growth feed for full outlook scoring."),
    check("Panic/weakness with recovery", panic ? 10 : (r.ytd || 0) < -8 && (r.m1 || 0) > 3 ? 8 : 0, `52W position ${formatPct(pos52)}.`),
    check("Above/recovering EMA200", above200 ? 5 : recovering ? 4 : (r.m1 || 0) > 5 ? 3 : 1, data.ma200 ? `MA200 ${formatMoney(data.ma200)}.` : "Using 52W proxy."),
    check("Above EMA50", above50 ? 5 : (r.m1 || 0) > 6 ? 3 : Math.abs(pos52 - 50) < 4 ? 2 : 0, data.ma50 ? `MA50 ${formatMoney(data.ma50)}.` : "Using 52W proxy."),
    check("RSI proxy bounce", (r.m1 || 0) > 2 && (r.m1 || 0) < 25 ? 3 : (r.m1 || 0) > 0 ? 2 : 0, `1M ${formatPct(r.m1)}.`),
    check("MACD proxy positive", (r.m1 || 0) > 0 && (r.d5 || 0) > 0 ? 2 : (r.m1 || 0) > 0 || (r.d5 || 0) > 0 ? 1 : 0, `5D ${formatPct(r.d5)}.`)
  ];
  return finalizeScore(env, data, 1, checks, { target, mos, pos52 });
}

function scoreLayer2(env, data) {
  const r = data.returns || {};
  const price = data.price || 0;
  const discount = data.high52 ? ((data.high52 - price) / data.high52) * 100 : 0;
  const checks = [
    check("Discount vs 52W/cycle high", discount > 40 ? 30 : discount > 30 ? 25 : discount > 20 ? 18 : discount > 10 ? 10 : 0, `Discount ${formatPct(discount)}.`),
    check("Positive 1-month recovery", (r.m1 || 0) > 8 ? 25 : (r.m1 || 0) > 3 ? 18 : (r.m1 || 0) > 0 ? 10 : 0, `1M ${formatPct(r.m1)}.`),
    check("Not extended YTD", (r.ytd || 0) < -10 ? 15 : (r.ytd || 0) < 0 ? 10 : (r.ytd || 0) < 10 ? 3 : 0, `YTD ${formatPct(r.ytd)}.`),
    check("5-day momentum positive", (r.d5 || 0) > 3 ? 15 : (r.d5 || 0) > 0 ? 10 : 0, `5D ${formatPct(r.d5)}.`),
    check("RSI proxy not overbought", (r.m1 || 0) > 0 && (r.m1 || 0) < 20 ? 15 : (r.m1 || 0) >= 20 && (r.m1 || 0) < 30 ? 7 : 0, `1M ${formatPct(r.m1)}.`)
  ];
  return finalizeScore(env, data, 2, checks, { discount, risk: "High" });
}

function check(name, points, note) {
  return { name, points, passed: points > 0, note };
}

function finalizeScore(env, data, layer, checks, extras) {
  const score = Math.min(100, checks.reduce((sum, item) => sum + item.points, 0));
  const alertMin = Number(env.ALERT_MIN_SCORE || 65);
  const strongMin = Number(env.STRONG_ALERT_MIN_SCORE || 85);
  const signal = score >= strongMin ? "STRONG_BUY" : score >= alertMin ? "BUY" : score >= 45 ? "WATCH" : "HOLD";
  return {
    ...data,
    layer,
    score,
    signal,
    focus: focusLabel(env, score, signal, layer),
    checks,
    passed: checks.filter((item) => item.passed).length,
    extras
  };
}

function focusLabel(env, score, signal, layer) {
  const watchMin = Number(env.WATCH_MIN_SCORE || 45);
  if (signal === "STRONG_BUY") return layer === 2 ? "Strong tactical setup" : "Strong buy alert";
  if (signal === "BUY") return layer === 2 ? "Tactical setup" : "Buy alert";
  if (score >= watchMin) return "Watch closely";
  return "Monitor only";
}

async function maybeSendAlert(env, asset) {
  if (!["BUY", "STRONG_BUY"].includes(asset.signal)) return;
  const cooldownMinutes = Number(env.ALERT_COOLDOWN_MINUTES || 60);
  const key = `alert:${asset.symbol}:${asset.signal}`;
  if (await isWithinCooldown(env, key, cooldownMinutes)) return;
  await putCooldown(env, key, cooldownMinutes);
  const title = asset.layer === 2 ? "TACTICAL SIGNAL" : asset.signal === "STRONG_BUY" ? "STRONG BUY ALERT" : "BUY ALERT";
  await sendDiscord(env, [
    `**${title} - ${asset.symbol}**`,
    `Score: **${asset.score}/100** | Layer ${asset.layer} | ${asset.passed}/${asset.checks.length} checks | ${asset.type}`,
    `Price: ${formatMoney(asset.price)} | 5D: ${formatPct(asset.returns?.d5)} | 1M: ${formatPct(asset.returns?.m1)} | YTD: ${formatPct(asset.returns?.ytd)}`,
    `Updated: ${asset.updatedAt}`,
    "",
    ...asset.checks.filter((c) => c.passed).slice(0, 5).map((c) => `- ${c.name} (+${c.points}) ${c.note}`),
    "",
    "_Information only, not personal investment advice._"
  ].join("\n"));
}

async function maybeSendDigest(env, assets) {
  const digestMinutes = Number(env.DIGEST_INTERVAL_MINUTES || 60);
  const key = "digest:last";
  if (await isWithinCooldown(env, key, digestMinutes)) return;
  await putCooldown(env, key, digestMinutes);
  const rows = assets.map((asset) => {
    if (asset.signal === "ERROR") return `- **${asset.symbol}** ERROR - ${asset.error || "provider error"}`;
    const headline = asset.signal === "WATCH" ? "WATCH น่าจับตา" : asset.signal;
    return `- **${asset.symbol}** ${headline} ${asset.score}/100 | ${asset.focus} | ${formatMoney(asset.price)} | 5D ${formatPct(asset.returns?.d5)} | 1M ${formatPct(asset.returns?.m1)}`;
  });
  await sendDiscord(env, [
    "**Market Sync Update**",
    `Updated: ${new Date().toISOString()} | Provider: ${env.MARKET_PROVIDER || "webull"} | Dry run: ${isDryRun(env) ? "on" : "off"}`,
    "",
    ...rows,
    "",
    "_WATCH = น่าจับตาแต่ยังไม่ใช่สัญญาณซื้อเต็มตามเกณฑ์._"
  ].join("\n").slice(0, 1900));
}

async function sendDiscord(env, content) {
  if (isDryRun(env) || !env.DISCORD_WEBHOOK_URL) return;
  const response = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: content.slice(0, 1900) })
  });
  if (!response.ok) throw new Error(`Discord HTTP ${response.status}: ${await response.text()}`);
}

async function isWithinCooldown(env, key, minutes) {
  if (!env.ALERT_STATE) return false;
  const value = await env.ALERT_STATE.get(key);
  if (!value) return false;
  const last = Number(value);
  return Number.isFinite(last) && Date.now() - last < minutes * 60 * 1000;
}

async function putCooldown(env, key, minutes) {
  if (!env.ALERT_STATE) return;
  await env.ALERT_STATE.put(key, String(Date.now()), { expirationTtl: Math.max(60, Math.round(minutes * 60 * 2)) });
}

async function saveStatus(env, result) {
  if (!env.ALERT_STATE) return;
  await env.ALERT_STATE.put("status:last", JSON.stringify(result), { expirationTtl: 7 * 24 * 60 * 60 });
}

async function getStatus(env) {
  if (!env.ALERT_STATE) return null;
  const value = await env.ALERT_STATE.get("status:last");
  return value ? JSON.parse(value) : null;
}

function formatMoney(value) {
  return Number.isFinite(value) ? `$${value.toFixed(value >= 1000 ? 0 : 2)}` : "n/a";
}

function formatPct(value) {
  return Number.isFinite(value) ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}%` : "n/a";
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function htmlResponse(html) {
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

function renderHome() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Market Alert Cron</title>
  <style>
    body{margin:0;background:#101316;color:#eef3f5;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
    main{width:min(860px,calc(100% - 32px));margin:48px auto}
    h1{font-size:34px;margin:0 0 12px}
    p{color:#9daab1;line-height:1.55}
    button{border:1px solid #5d727c;background:#223139;color:#eef3f5;padding:12px 16px;border-radius:6px;font-weight:700;cursor:pointer}
    pre{white-space:pre-wrap;background:#181d21;border:1px solid #2c353b;border-radius:8px;padding:16px;overflow:auto}
  </style>
</head>
<body>
  <main>
    <h1>Market Alert Cron</h1>
    <p>Cloudflare Worker cron scanner. Use POST /api/scan for manual scan, GET /api/status for latest KV snapshot.</p>
    <button id="scan">Run Scan</button>
    <pre id="out">Loading status...</pre>
  </main>
  <script>
    async function status(){out.textContent=JSON.stringify(await (await fetch('/api/status')).json(), null, 2)}
    scan.onclick=async()=>{out.textContent='Scanning...';out.textContent=JSON.stringify(await (await fetch('/api/scan',{method:'POST'})).json(), null, 2)}
    status()
  </script>
</body>
</html>`;
}
