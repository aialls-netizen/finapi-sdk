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

## Python SDK 0.2.0

- Added `AsyncFinAPIClient` (`async with`) sharing the same retry and error semantics as the sync client.
- Added automatic retries with exponential backoff and `Retry-After` support on HTTP `429`, `502`, `503`, and `504` (configurable via `max_retries`).
- Added `to_dataframe()` history conversion with UTC timestamps via the optional `[pandas]` extra (pandas imported lazily).
- Added zero-dependency `finapi` CLI (`quote`, `history`, `usage`) supporting `--base-url` and `FINAPI_BASE_URL`.
- Added `FinAPIClient.issue_free_key()` and `redeem()` for self-serve key issuance and one-time credit pack redemption.
- Corrected the 0.1.1 note on caching: caching (`X-Cached`) happens on the API gateway, not inside the Python client.
- Added examples: multi-market watchlist, browser multi-asset dashboard (key kept in memory only), and a Backtrader daily feed.

## TypeScript SDK 0.1.0 (`sdk-ts/`)

- Added `FinAPIClient` with native `fetch` and zero runtime dependencies (`quote`, `history`, `usage`, `redeem`), covered by Node 20/22 CI.

## Edge server and repository tooling

- Open-source edge Worker in `server/` now has offline unit tests running in CI on Node 20 and 22.
- Global latency benchmark probes public production endpoints on `https://finapi-site.pages.dev`.

## Python SDK 0.1.1

- Unified `httpx`-based client for FX, cryptocurrency, and China A-share quotes and historical candles.
- API key authentication (`X-API-Key`); responses may be cached at the API gateway (`X-Cached`).
- Unit test suite in `tests/test_sdk.py`.
