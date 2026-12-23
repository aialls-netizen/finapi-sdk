# finapi-client

Official Python client for **FinAPI** — unified foreign exchange, cryptocurrency, and China A-share market data behind one clean REST API.

## Quickstart (30 seconds)

```bash
pip install git+https://github.com/aialls-netizen/finapi-sdk.git
```

```python
from finapi_sdk import FinAPIClient

with FinAPIClient("https://finapi-edge-gateway.ltgjjt.workers.dev", api_key="YOUR_API_KEY") as api:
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

FinAPI is published on the **Official MCP Registry** as `io.github.aialls-netizen/finapi` (v0.5.0, Streamable HTTP remote server). You do not need to run any local process — connect directly to the hosted endpoint with your `X-API-Key`.

- **Endpoint:** `https://finapi-edge-gateway.ltgjjt.workers.dev/mcp`
- **Tools:** `get_quote(symbol)` and `get_history(symbol, interval, limit)`
- **Registry entry:** https://registry.modelcontextprotocol.io/v0.1/servers/io.github.aialls-netizen%2Ffinapi/versions/latest
- **API docs & OpenAPI 3.0 spec:** https://finapi-site.pages.dev/docs · https://finapi-site.pages.dev/openapi.json
- **Pricing & redeem codes:** https://finapi-site.pages.dev/ · https://finapi-site.pages.dev/redeem (free tier: 500 requests/day)

### Claude Code CLI

```bash
claude mcp add --transport http finapi https://finapi-edge-gateway.ltgjjt.workers.dev/mcp --header "X-API-Key: YOUR_FINAPI_KEY"
```

### Cursor / Claude Desktop (`mcpServers` config)

```json
{
  "mcpServers": {
    "finapi": {
      "url": "https://finapi-edge-gateway.ltgjjt.workers.dev/mcp",
      "headers": { "X-API-Key": "YOUR_FINAPI_KEY" }
    }
  }
}
```

Get an API key: email `16666181244@163.com` for a free key (500 requests/day), or buy a one-time credits pack ($9 / $19 / $49) on the [pricing page](https://finapi-site.pages.dev/) and redeem it on the [Redeem page](https://finapi-site.pages.dev/redeem).

