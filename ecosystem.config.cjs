module.exports = {
  apps: [
    {
      name: "webull-market-discord-alerts",
      script: "server.js",
      env: {
        NODE_ENV: "production",
        PORT: process.env.PORT || 8787,
        DRY_RUN: process.env.DRY_RUN || "1",
        MARKET_PROVIDER: process.env.MARKET_PROVIDER || "webull"
      },
      watch: false,
      max_restarts: 10,
      restart_delay: 5000
    }
  ]
};
