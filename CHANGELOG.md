# Changelog

All notable changes to the FinAPI open-source SDK and edge MCP server are documented here.

## Edge server 0.5.4 (2026-12-24)

- `X-API-Key` is now optional in the published MCP Registry manifest so clients can discover and try the 12 guest spot quotes/day trial without a key.
- Added self-serve BTC checkout: exact satoshi amount per order, on-chain verification via public Esplora APIs, automatic redemption code delivery after 1 confirmation, and one-click activation in the web UI (`POST /v1/btc/orders`, `GET /v1/btc/orders/{order_id}`).
- `serverInfo.version` bumped to `0.5.4`.

## Edge server 0.5.3 (2026-12-24)

- Open MCP `initialize` / `tools/list` discovery and unauthenticated `get_quote` guest trial (12 quotes/day per IP, 3 req/min).
- Guest trial responses include a self-serve free-key command for AI agents.
- Free tier: 500 requests/day and 5 req/min; one-time credit packs (`starter_9`, `pro_19`, `team_49`).

## Python SDK 0.1.1

- Unified `httpx`-based client for FX, cryptocurrency, and China A-share quotes and historical candles.
- API key authentication and lightweight in-memory caching.
- Unit test suite in `tests/test_sdk.py`.
