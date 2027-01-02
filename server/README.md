# FinAPI Edge MCP & Billing Server (MIT)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-aialls-netizen-finapi-sdk-9ba01efa/badge.svg)](https://www.tensorblock.co/mcp/servers/github-aialls-netizen-finapi-sdk-9ba01efa)

This is the exact Cloudflare Worker code running FinAPI's production REST API and remote MCP server.

## What it does
- **Unauthenticated guest trial**: `initialize`, `ping`, `tools/list` are public. Without a key, `tools/call` for `get_quote` works as a per-IP guest trial (12 spot quotes/day, 3 req/min) with built-in self-serve upgrade hints; `get_history` and higher volume require `X-API-Key`.
- **MCP (Streamable HTTP)** at `POST /mcp`: `initialize`, `ping`, `tools/list`, `tools/call` with two tools:
  - `get_quote(symbol)` — spot quote for FX (`EURUSD`), crypto (`BTCUSDT`), or China A-share (`600519.SH`).
  - `get_history(symbol, interval, limit)` — historical OHLCV bars.
- **REST API**: `GET /api/quote`, `GET /api/history`, `POST /v1/keys/free`, `POST /v1/billing/redeem`, `GET /v1/billing/me`.
- **Built-in monetization**: free tier (500 req/day, 5 rpm) + prepaid credits packs ($9/$19/$49, 60 rpm, 180-day expiry) with SHA-256 hashed keys and codes in D1. One-click free key provisioning and atomic code redemption (code claim + relative credit increment run in a single D1 `batch()` so concurrent codes never overwrite each other and a failed write never burns a code; auto-creates a new key when redeeming without an existing key).
- **Payment order ledger**: buyers can report a PayPal Transaction ID via `POST /v1/orders/submit` (deduplicated by `txid` in KV). Admin endpoints live only under `/internal/*` behind a Bearer token (`safeEqual` comparison); `/v1/admin/*` is hard-blocked with 404.

## Upstream data sources (no API keys required for feeds)
- FX: Frankfurter (ECB daily reference rates) with open.er-api.com fallback.
- Crypto: Coinbase spot/candles with Kraken and Binance.US fallbacks.
- China A-shares: Tencent quote/kline endpoints (`qt.gtimg.cn` / `ifzq.gtimg.cn`).

## Self-host on your own Cloudflare account (free tier works)

1. Create D1 and KV resources:
   ```bash
   npx wrangler d1 create finapi-billing
   npx wrangler kv namespace create FINAPI_ORDERS
   ```
2. Copy `wrangler.example.toml` to `wrangler.toml` and fill in the two resource IDs.
3. Apply `schema.sql` and set secrets:
   ```bash
   npx wrangler d1 execute finapi-billing --remote --file=schema.sql
   npx wrangler secret put ORDER_ADMIN_TOKEN
   npx wrangler secret put ORIGIN_SECRET
   ```
4. Deploy:
   ```bash
   npx wrangler deploy
   ```
5. Point your MCP client at `https://<your-worker>.workers.dev/mcp` with header `X-API-Key` (obtain a key via `POST https://<your-worker>.workers.dev/v1/keys/free`).

## Offline unit tests

Run `npm test` inside `server/` (Node.js 20+). The tests exercise the Worker `fetch` handler directly with in-memory mocks for routing, admin hard-blocks, MCP guest rules, order validation/deduplication, origin-proxy header forwarding, and redeem-code atomicity/rollback under concurrency and injected D1 failures — no Cloudflare account or network access required.

## Security notes
- API keys and redeem codes are stored as SHA-256 hashes; plaintext keys are shown once at creation.
- Admin endpoints require `Authorization: Bearer <ORDER_ADMIN_TOKEN>` under `/internal/*` and return 401 otherwise.
- Public `/v1/admin/*` always returns 404.
