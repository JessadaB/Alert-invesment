const fmtMoney = (value) => Number.isFinite(value) ? `$${value.toFixed(value >= 1000 ? 0 : 2)}` : "n/a";
const fmtPct = (value) => Number.isFinite(value) ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}%` : "n/a";
const fmtTime = (value) => value ? new Date(value).toLocaleString() : "-";

async function getJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function setText(id, value) {
  document.getElementById(id).textContent = value;
}

function render(state) {
  const assets = state.assets || [];
  const alerts = assets.filter((a) => a.signal === "BUY" || a.signal === "STRONG_BUY").length;
  const watch = assets.filter((a) => a.signal === "WATCH").length;
  const hold = assets.filter((a) => a.signal === "HOLD").length;
  const errors = assets.filter((a) => a.signal === "ERROR").length;

  setText("alerts", alerts);
  setText("watch", watch);
  setText("hold", hold);
  setText("errors", errors);
  setText("provider", `${state.provider}${state.dryRun ? " / dry-run" : ""}`);
  setText("lastScan", fmtTime(state.lastScanAt));
  setText("nextScan", fmtTime(state.nextScanAt));
  setText("scanState", state.scanning ? "Scanning" : "Idle");
  setText("updatedAt", new Date().toLocaleString());

  getJson("/api/config").then((cfg) => {
    setText("discord", cfg.discordConfigured ? "Configured" : "Not configured");
  }).catch(() => setText("discord", "-"));

  const cards = document.getElementById("cards");
  cards.innerHTML = assets.slice(0, 6).map((asset) => `
    <article class="card">
      <div class="card-head">
        <div>
          <div class="symbol">${asset.symbol}</div>
          <div class="label">${asset.type || "-"}</div>
          <p class="focus">${asset.focus || "-"}</p>
        </div>
        <span class="pill ${(asset.signal || "").toLowerCase()}">${asset.signal || "-"}</span>
      </div>
      <div class="scorebar" aria-label="score"><span style="--w:${Math.max(0, Math.min(100, asset.score || 0))}%"></span></div>
      <div class="meta">
        <div>Score<br><strong>${asset.score || 0}/100</strong></div>
        <div>Price<br><strong>${fmtMoney(asset.price)}</strong></div>
        <div>5D<br><strong>${fmtPct(asset.returns?.d5)}</strong></div>
        <div>1M<br><strong>${fmtPct(asset.returns?.m1)}</strong></div>
      </div>
      ${asset.error ? `<p class="event"><strong>Error:</strong> ${asset.error}</p>` : ""}
    </article>
  `).join("");

  const rows = document.getElementById("rows");
  rows.innerHTML = assets.map((asset) => `
    <tr>
      <td>${asset.symbol}</td>
      <td>${asset.type || "-"}</td>
      <td><span class="pill ${(asset.signal || "").toLowerCase()}">${asset.signal || "-"}</span></td>
      <td>${asset.focus || "-"}</td>
      <td>${asset.score || 0}</td>
      <td>${fmtMoney(asset.price)}</td>
      <td>${fmtPct(asset.returns?.d5)}</td>
      <td>${fmtPct(asset.returns?.m1)}</td>
      <td>${fmtPct(asset.returns?.ytd)}</td>
    </tr>
  `).join("");

  const events = document.getElementById("events");
  events.innerHTML = (state.events || []).slice(0, 20).map((event) => `
    <div class="event">
      <strong>${event.type}</strong> ${event.message}
      <span>${fmtTime(event.at)}</span>
    </div>
  `).join("");
}

async function refresh() {
  try {
    render(await getJson("/api/status"));
  } catch (error) {
    console.error(error);
  }
}

document.getElementById("scanBtn").addEventListener("click", async () => {
  const btn = document.getElementById("scanBtn");
  btn.disabled = true;
  btn.textContent = "Scanning";
  try {
    await getJson("/api/scan", { method: "POST" });
    await refresh();
  } finally {
    btn.disabled = false;
    btn.textContent = "Scan Now";
  }
});

refresh();
setInterval(refresh, 5000);
