# XBot Guide

XBot is a unified Telegram bot running with **Cloudflare Workers** as the Master and **Vercel Functions** as the Slave.

## Architecture

- **Master (`src/master/worker.js`)**: Lightweight Cloudflare Worker handling Telegram webhooks (non-blocking via `ctx.waitUntil`), cron schedules, rate limiting, KV config + D1 state (`state`, `track_seen`, `track_liked`, `price_history`), commands (`src/commands/`), and offloading heavy work to the Slave when online.
- **Slave (`api/work.js`, `api/card.js`, `src/slave/`)**: Stateless Vercel engine using Node/Skia (`@napi-rs/canvas`, lazy script/CJK font registration, LRU image cache) for X card PNGs, bulk feed scanning, video silence probing, and streaming (`<=50 MB`) Telegram uploads — with per-job circuit breaker and automatic local fallback on Cloudflare.
- **Separated Platforms (`src/platforms/`)**:
  - `x/`, `instagram/`, `reddit/`, `common/` — pure platform resolution with zero Telegram or storage dependencies.
  - `telegram/` — unified `MessageSpec` formatting, strict Classic/Rich routing, Telegraph Instant View for articles & long threads, and `/top` expandable quote replies.

## Tiered Price Schedule (`src/features/prices/schedule.js`)

- **Crypto**: 24/7 — 1-minute alert tick (`isig`, skipped when no crypto alerts exist) + 5-minute full update.
- **Iran Free FX / Gold / Coins**: Sat–Thu `10:00–20:00 IRST` (5 min).
- **Iran Official FX (`nimausd`, `sanadusd`)**: Sat–Wed `08:30–17:30 IRST` (15 min).
- **Iran Stock Exchange (`tedpix`)**: Sat–Wed `08:45–13:00 IRST` (5 min).
- **Global Metals & Energy Futures**: Sun `18:00 ET` – Fri `17:00 ET` excluding daily `17:00–18:00 ET` break (5 min, DST-aware).
- **US Stock Indices (`spx`, `ndx`, `dji`)**: Mon–Fri `09:20–16:20 ET` (5 min, DST-aware).
- **US Gas (AAA)**: Refreshed every 6 hours.
- **Stock Market Caps**: Refreshed every 60 minutes while the corresponding market is open.
- **Yahoo Charts**: `range=1y` once/day, `range=5d` intraday.
- Closed markets preserve their last closing snapshot in `price:last`; 6h routines (`00:00`, `06:00`, `12:00`, `18:00 IRST`) and manual `/price` / `/exc` always return fresh or last-known prices.

## Commands

- **`/help`** — Categorized command guide (supports `/<cmd> help` and `/help <cmd>`).
- **`/up <link>`** — Fetch post along with its parent context.
- **`/top <link>`** — Fetch post with top replies embedded inside collapsed `<blockquote expandable>` blocks.
- **`/img [dark|dim|light] [up|top] <link>`** — Render X post as a hi-DPI card PNG via Vercel `/api/card`.
- **`/del [last|<count>|links]`** — Delete replied message, links, or recent bot messages silently.
- **`/list [add|del|fav|mode|msg|img|here|off]`** — Manage auto-posting of X accounts (`txt`, `img`, `vid`, `trd`, `art`, `rep`, `qot`; `med`, `all`; `msg` vs `img [dark|dim|light]`).
- **`/cfg [x|ig|reddit|words|lang|src|routine]`** — Configure enabled platforms, price keywords, language (`fa`|`en`), price source, and routine schedule.
- **`/price [cat|item|src|cmp|tab|diff]`** — Market prices as compact tables (no diff columns by default; add `diff` for `1h`, `24h`, `7d`, `1M`, `1Y` deltas and stock market-cap changes). Sources: `tgju`, `isig`, `alch`, `yh`, `aaa`.
- **`/exc`** — Fast currency, crypto, gold & coin converter (`/exc 1000t`, `/exc 100$`, `/exc 100d`, `/exc usd 100`, `/exc 10mt 18g`).
- **`/alert [add|del|every|off]`** — Price threshold, percentage, and market-cap step alerts.
- **`/date`, `/cvd`, `/time`, `/cvt`, `/cvtt`, `/cvdt`, `/cvdti`** — Jalali/Gregorian date & world timezone converters.
- **`/ch`** — Owner-only channel list manager (`dest`, `add`, `del`, `fav`, `mode`, `stats`, `review`, `sig`, `check`, `latest`, `post`, `drop`).
- **`/perm`** — Owner-only group guard & per-user/command grants.
- **`/status`** — Owner-only system status showing Master (CF), D1/KV, and Slave (Vercel) health with ASCII progress bars.
- **`/health`** — Owner-only source & mirror health check.

## Deploying

1. Deploy Slave on Vercel (`xbot`): `bun run slave:deploy`
2. Deploy Master on Cloudflare (`xbot`): `bun run deploy`
3. Push secrets: `bun run secrets:push`
4. Set webhook: `bun run webhook:set`
5. Register Telegram commands menu: `bun run commands:set`
