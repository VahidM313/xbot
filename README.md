# XBot

Telegram bot for resolving X, Instagram, and Reddit links, rendering X cards and market price dashboards, tracking X accounts, and converting currencies/gold/crypto. Runs on **Cloudflare Workers** (Master) with optional **Vercel Functions** (Slave) for image rendering and heavy media work.

See [GUIDE.md](./GUIDE.md) for architecture and command details.

## Setup

1. Install dependencies (also downloads rendering fonts into `assets/fonts/` via `bun run fonts:fetch`):
   ```bash
   bun install
   ```
2. Copy the example env files and fill in your credentials:
   - `.env.example` → `.env` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`)
   - `.dev.vars.example` → `.dev.vars` (`BOT_TOKEN`, `WEBHOOK_SECRET` via `bun run secret:new`, etc.)
3. Create the KV namespace (`bun run kv:create`) and set its `id` in `wrangler.toml`.

## Deploy

```bash
bun run slave:deploy   # optional: deploy Vercel card/work slave and fill RENDER_* in .dev.vars
bun run deploy         # deploy Cloudflare Worker (also creates D1 on first deploy)
bun run secrets:push   # upload filled values from .dev.vars as Worker secrets
bun run webhook:set    # register Telegram webhook using WEBHOOK_URL & WEBHOOK_SECRET
bun run commands:set   # register Telegram slash command menu
```

## Local Development & Tests

```bash
bun test               # run test suite
bun run dev:test       # start local worker with .dev.vars.test and scheduled triggers
bun run bot:local      # poll a test bot via getUpdates and forward to LOCAL_URL
```
