# XBot Guide

XBot is a unified Telegram bot running with **Cloudflare Workers** as the Master (`xbot`) and **Vercel Functions** as the Slave (`xbot`).

## Architecture

- **Master (`src/master/worker.js`)**: Lightweight Cloudflare Worker handling Telegram webhooks, cron schedules, rate limiting, D1/KV persistence (`src/data/`), consolidated commands (`src/commands/`), and dispatching heavy work to the Slave when online.
- **Slave (`api/work.js`, `api/card.js`, `src/slave/`)**: Stateless Vercel heavy-lifting engine using Node/Skia (`@napi-rs/canvas`) for X card images, financial dashboard PNGs, bulk feed scanning, video silence probing, and large (`<=50 MB`) Telegram uploads — with automatic local fallback on Cloudflare if Vercel is unavailable or unconfigured.
- **Separated Platforms (`src/platforms/`)**:
  - `x/`, `instagram/`, `reddit/`, `common/` — pure platform resolution with zero Telegram or storage dependencies.
  - `telegram/` — unified `MessageSpec` formatting, strict Classic/Rich routing, Telegraph Instant View for articles & long threads, and `/top` expandable quote replies.

## Commands (13 Consolidated)

- **`/help`** — Clean categorized guide (no HTML tables).
- **`/up <link>`** — Fetch post along with its parent context.
- **`/top <link>`** — Fetch post with top replies embedded inside collapsed `<blockquote expandable>` blocks.
- **`/img [dark|dim|light] [up|top] <link>`** — Render X post as a hi-DPI card PNG via Vercel `/api/card`.
- **`/del [last|links]`** — Delete replied message, links, or all messages from the last response.
- **`/list [add|del|fav|mode|here|off]`** — Manage auto-posting of X accounts (`msg`, `img`, `vid` [incl. GIFs], `trd`, `art`, `rep`, `qot`; `med`, `all`; `txt` vs `img [dark|dim|light]`). Matrix view displays `-` / `txt` / `img`.
- **`/cfg [x|ig|reddit|words|lang|routine]`** — Configure enabled platforms, price keywords, language (`fa`|`en`), and daily routine schedule.
- **`/price [cat|item|tab|diff|dark|dim|light]`** — Financial Dashboard PNG by default; `/price tab` for compact tables (no diff columns by default; add `diff` for `1h`, `24h`, `7d`, `1M`, `1Y` unit + `%` deltas and stock market-cap changes). Sources: `tgju`, `isig`, `alch`, `yh`.
- **`/exc`** — Fast currency, crypto, gold & coin converter:
  - `/exc 1000t` → USDT
  - `/exc 100$` or `/exc 100d` → Toman
  - `/exc usd 100` → Convert across fiat, crypto, gold weights, and coins
  - `/exc 10mt 18g` → Convert with `k`/`m`/`b` suffixes across `18g`, `24g`, `oz`, `emami`, `bahar`, `nim`, `rob`, `gerami`
- **`/alert [add|del|off]`** — Price threshold alerts (`/alert add usd > 105000`).
- **`/ch`** — Owner-only channel list manager (`dest`, `add`, `del`, `fav`, `mode`, `stats`, `check`, `latest`, `post`, `drop`).
- **`/perm`** — Owner-only group guard & per-user/command grants.
- **`/status`** — Owner-only system status showing Master (CF), D1/KV, and Slave (Vercel) health with ASCII progress bars.

## Deploying

1. Deploy Slave on Vercel (`xbot`): `bun run slave:deploy`
2. Deploy Master on Cloudflare (`xbot`): `bun run deploy`
3. Push secrets: `bun run secrets:push`
4. Set webhook: `bun run webhook:set`
5. Register Telegram commands menu: `bun run commands:set`
