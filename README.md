# finapi-client

[![CI](https://github.com/aialls-netizen/finapi-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/aialls-netizen/finapi-sdk/actions/workflows/ci.yml)

Official Python client for **FinAPI** — unified foreign exchange, cryptocurrency, and China A-share market data behind one clean REST API.

## Quickstart (live production — real data now)

Get a free API key instantly (no signup, 500 requests/day):

```bash
curl -X POST https://finapi-site.pages.dev/v1/keys/free
```

Or with the Python SDK:

```python
from finapi_sdk import FinAPIClient

# Issue a free key (or paste an existing fin_... key directly into FinAPIClient(api_key=...))
info = FinAPIClient.issue_free_key()
key = info["api_key"]

with FinAPIClient(api_key=key) as api:  # default base URL is reachable worldwide (including mainland China)
    print(api.quote("EURUSD"))      # ECB reference FX rate
    print(api.quote("BTCUSDT"))     # live BTC spot price
    print(api.quote("600519.SH"))   # China A-share quote
    print(api.history("BTCUSDT", interval="1d", limit=30))

    # Bought a credits pack? Redeem inside the context manager while the connection is open.
    # (Or call FinAPIClient().redeem(code) without a key: it mints a new key and returns it in "api_key".)
    # res = api.redeem("FIN-XXXX-XXXX-XXXX")
    # print("new balance:", res["credits_balance"])
```


## Multi-market watchlist

From a checkout, install the SDK with `python -m pip install -e .` and set
`FINAPI_API_KEY` to the key from the quickstart. Run the
[watchlist example](examples/watchlist.py) from the repository root.

```bash
python examples/watchlist.py
```

The table shows the price and currency for EURUSD, BTCUSDT and SH600519.
Each run requests one quote per symbol. For a trusted self-hosted server,
set `FINAPI_BASE_URL` to its URL. The script sends your key there.
A failed quote is reported on standard error and the script exits with
a nonzero status if the watchlist is incomplete.

In Python, `api.quotes(symbols)` fetches several symbols into a dict keyed by symbol
(deduplicated, in first-seen order). It makes **one API request per unique symbol**, so
every unique symbol counts against your quota and rate limits. Sync calls run sequentially;
async calls accept `concurrency` (default 3). Failed symbols map to their exception instance
unless you pass `raise_on_error=True`:

```python
with FinAPIClient(api_key=key) as api:
    quotes = api.quotes(["EURUSD", "BTCUSDT", "EURUSD"])  # 2 requests
    for symbol, value in quotes.items():
        print(symbol, value if isinstance(value, Exception) else value["price"])
```

Async counterpart: `await api.quotes(["EURUSD", "BTCUSDT"], concurrency=3)`.

## Quickstart (30 seconds)

```bash
pip install git+https://github.com/aialls-netizen/finapi-sdk.git
```

```python
from finapi_sdk import FinAPIClient

with FinAPIClient("https://finapi-site.pages.dev", api_key="YOUR_API_KEY") as api:
    # 1. Quote across markets
    print(api.quote("EURUSD"))
    print(api.quote("BTCUSDT"))
    print(api.quote("SH600519"))

    # 2. Historical bars
    bars = api.history("BTCUSDT", interval="1d", limit=30)

    # 3. Check credits balance / daily free quota
    print(api.usage())

    # 4. Redeem a purchased credits pack code
    # print(api.redeem("FIN-XXXX-XXXX-XXXX"))
```

> Tool discovery (`initialize` / `tools/list`) is open. Without a key, `tools/call` (`get_quote` only) allows a guest trial of 12 spot quotes/day per IP (3 req/min); `get_history`, higher quotas and REST endpoints require `X-API-Key`.

## Async Python client

Use one client for multiple requests inside an async function. The context manager closes
the HTTP connection pool on exit, including when a request fails.

```python
import os
from finapi_sdk import AsyncFinAPIClient

async def get_prices():
    async with AsyncFinAPIClient(api_key=os.environ["FINAPI_API_KEY"]) as api:
        return await api.history("EURUSD", interval="1d", limit=10)
```

## Open-source MCP Server (`server/`)

The production edge Worker behind our REST API and `/mcp` endpoint is open source under MIT in [`server/`](./server/README.md) — including D1 schema, KV order ledger, redeem-code billing, and self-hosting instructions.

## One-Click Install & Instant Guest Trial

- [**Add to Cursor (1-click)**](cursor://anysphere.cursor-deeplink/mcp/install?name=finapi&config=eyJ1cmwiOiAiaHR0cHM6Ly9maW5hcGktc2l0ZS5wYWdlcy5kZXYvbWNwIiwgImhlYWRlcnMiOiB7IlgtQVBJLUtleSI6ICJZT1VSX0FQSV9LRVkifX0=) — opens Cursor with the FinAPI MCP server preconfigured (replace `YOUR_API_KEY`, or omit headers for guest trial). Get a free key instantly via `POST https://finapi-site.pages.dev/v1/keys/free` or click the button on the [homepage](https://finapi-site.pages.dev/) (auto-fills Cursor / VS Code buttons with your key).
- [**Add to VS Code (1-click)**](vscode:mcp/install?%7B%22name%22%3A%20%22finapi%22%2C%20%22type%22%3A%20%22http%22%2C%20%22url%22%3A%20%22https%3A%2F%2Ffinapi-site.pages.dev%2Fmcp%22%2C%20%22headers%22%3A%20%7B%22X-API-Key%22%3A%20%22YOUR_API_KEY%22%7D%7D)
- **Try without a key first**: connect to `https://finapi-site.pages.dev/mcp` and ask your AI to call `get_quote` — guest access allows **12 spot quotes/day per IP (3 req/min), no signup**. Key unlocks `get_history` and 500 req/day.
- **Markets & intervals**: FX (`EURUSD`, `GBPUSD`, `USDJPY` — ECB reference), Crypto (`BTCUSDT`, `ETHUSDT`, `SOLUSDT` — Coinbase/Kraken, candles `1m`/`5m`/`15m`/`1h`/`6h`/`1d`), China A-shares (`600519.SH`, `000001.SZ`, `300750.SZ` — any SH/SZ code with Chinese name, adjusted daily bars).

## Command line

After installation, set `FINAPI_API_KEY` in your environment and run any of these commands.

```bash
finapi quote EURUSD
finapi quote EURUSD BTCUSDT 600519.SH
finapi history BTCUSDT --interval 1d --limit 10
finapi usage
```

You can also run `python -m finapi_sdk.cli quote EURUSD`. The CLI writes JSON to
standard output: a single quote prints one JSON object (unchanged), while multiple
symbols print a JSON array of successful quotes in argument order. Errors go to
standard error and return a nonzero exit status (with partial failures, the failed
symbols and reasons go to stderr and the successful quotes still go to stdout).
For a trusted self-hosted endpoint, set `FINAPI_BASE_URL` or pass
`--base-url https://api.example.com` to override it for one request. The client
sends your API key to the selected endpoint.

## pandas DataFrames (optional)

Install the optional extra, then convert a history response directly into a
DataFrame indexed by UTC timestamps:

`finapi-client` is not yet on PyPI, so install the extra from GitHub (or run
`python -m pip install -e ".[pandas]"` from a checkout):

```bash
python -m pip install "finapi-client[pandas] @ git+https://github.com/aialls-netizen/finapi-sdk.git"
```

```python
from finapi_sdk import to_dataframe

frame = to_dataframe(api.history("BTCUSDT", interval="1d", limit=100))
print(frame.tail())
```

`pandas` is imported lazily, so normal SDK installations stay lightweight.
If timestamps are absent, the DataFrame keeps a positional index.

## Browser multi-asset dashboard

Open [`examples/dashboard/index.html`](./examples/dashboard/index.html) directly
in a modern browser (or serve it with `python -m http.server` from that folder).
It shows EURUSD, BTCUSDT and SH600519 side by side using `lightweight-charts`,
with symbol and interval selectors and the `X-Cached` header/data timestamp
displayed prominently. Enter a custom API base URL and API key above the charts;
the key stays in page memory only and is sent only in the `X-API-Key` header.
Requests must be permitted by the endpoint's CORS policy.

## Features

- Minimal dependency footprint (`httpx` only)
- Automatic retry with exponential backoff on `429` and `5xx` responses
- Structured `FinAPIError` exposing `status_code` and API `code`
- Works with self-hosted / self-serve FinAPI endpoints

## Contributor Rewards (Contribute for Credits!)

We maintain a list of [`good first issue`](../../issues?q=label%3A%22good+first+issue%22) tasks — from TypeScript SDKs and adapters to documentation and tests.

- **S-sized task (docs, small bugfix, ~1h):** merged PR earns **30 days of doubled free-tier quota** (1,000 req/day).
- **M-sized task (new language SDK, adapter, test suite, 4–8h):** merged PR earns **90 days of Pro-equivalent API credits**.
- **Bring-a-customer referral:** email us for a simple affiliate code — earn **15–20% of net collected revenue** for 12 months (paid monthly, minimum $50 threshold).

Open a PR that passes CI and reference the issue number. Include your GitHub username in your PR so we can issue your reward after review.

Rewards are delivered as one-time redeem codes (`FIN-...`) that you apply privately to your own free API key with `api.redeem(code)`. Codes are never posted in public PR or issue comments — after merging, we will confirm a contact email with you in the PR thread. Never post your API key in an issue or PR. API credits are non-transferable and one account per person applies.

## License

MIT — see [LICENSE](LICENSE).

## MCP Server (for Claude, Cursor, and AI Agents)

FinAPI is published on the **Official MCP Registry** as `io.github.aialls-netizen/finapi` (v0.5.4, Streamable HTTP remote server). The default endpoint `https://finapi-site.pages.dev` works both globally and from mainland China; overseas clients can also use the direct Worker mirror `https://finapi-edge-gateway.ltgjjt.workers.dev`. You do not need to run any local process — connect directly to the hosted endpoint with your `X-API-Key`.

- **Endpoint:** `https://finapi-site.pages.dev/mcp`
- **Tools:** `get_quote(symbol)` and `get_history(symbol, interval, limit)`
- **Registry entry:** https://registry.modelcontextprotocol.io/v0.1/servers/io.github.aialls-netizen%2Ffinapi/versions/latest
- **API docs & OpenAPI 3.0 spec:** https://finapi-site.pages.dev/docs · https://finapi-site.pages.dev/openapi.json
- **Pricing & redeem codes:** https://finapi-site.pages.dev/ · https://finapi-site.pages.dev/redeem (free tier: 500 requests/day)

### Claude Code CLI

```bash
claude mcp add --transport http finapi https://finapi-site.pages.dev/mcp --header "X-API-Key: YOUR_FINAPI_KEY"
```

### Cursor / Claude Desktop (`mcpServers` config)

```json
{
  "mcpServers": {
    "finapi": {
      "url": "https://finapi-site.pages.dev/mcp",
      "headers": { "X-API-Key": "YOUR_FINAPI_KEY" }
    }
  }
}
```

Get an API key instantly: run `curl -X POST https://finapi-site.pages.dev/v1/keys/free` or click **Get Instant Free API Key** on the [homepage](https://finapi-site.pages.dev/) (500 requests/day, no signup), or buy a one-time credits pack ($9 / $19 / $49) on the [pricing page](https://finapi-site.pages.dev/) and redeem it on the [Redeem page](https://finapi-site.pages.dev/redeem).


## TypeScript / JavaScript SDK

From `sdk-ts/`, run `npm install`, `npm run build` and `npm test`. The SDK uses
native fetch (Node.js 18+ or a modern browser) with no runtime dependencies.

```js
// Run as an ES module from sdk-ts/ on Node.js.
import { FinAPIClient } from "./dist/index.js";

const api = new FinAPIClient({ apiKey: process.env.FINAPI_API_KEY });
console.log(await api.quote("EURUSD"));
console.log(await api.history("EURUSD", { interval: "1d", limit: 10 }));
console.log(await api.usage());
// To apply a code once, use await api.redeem(code).
```

Keep keys and redemption codes on the server. Browser bundles and network
requests are visible to users. For browser access, use a trusted backend
or keyless requests to an endpoint that permits your origin via CORS.
Cross-origin requests with custom headers or JSON may require a preflight.
