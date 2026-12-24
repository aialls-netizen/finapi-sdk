# finapi-client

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

# Bought a credits pack? Redeem with an existing key (or pass api_key=None to mint a brand-new key)
res = api.redeem("FIN-XXXX-XXXX-XXXX")
print("new balance:", res["credits_balance"])
```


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

> Tool discovery (`initialize` / `tools/list`) is open for directory health checks and client previews; `tools/call` and REST data endpoints require `X-API-Key`.

## Open-source MCP Server (`server/`)

The production edge Worker behind our REST API and `/mcp` endpoint is open source under MIT in [`server/`](./server/README.md) — including D1 schema, KV order ledger, redeem-code billing, and self-hosting instructions.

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

Open a PR that passes CI and reference the issue number. Include your GitHub username in your PR so we can issue your credits key after review. API credits are non-transferable and one account per person applies.

## License

MIT — see [LICENSE](LICENSE).

## MCP Server (for Claude, Cursor, and AI Agents)

FinAPI is published on the **Official MCP Registry** as `io.github.aialls-netizen/finapi` (v0.5.2, Streamable HTTP remote server). The default endpoint `https://finapi-site.pages.dev` works both globally and from mainland China; overseas clients can also use the direct Worker mirror `https://finapi-edge-gateway.ltgjjt.workers.dev`. You do not need to run any local process — connect directly to the hosted endpoint with your `X-API-Key`.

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

