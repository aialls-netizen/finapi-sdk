"""Show one FX rate, one crypto price and one China A-share quote."""

import os
import sys

import httpx

from finapi_sdk import FinAPIClient, FinAPIError
from finapi_sdk.client import DEFAULT_BASE_URL


def main() -> int:
    base_url = os.getenv("FINAPI_BASE_URL") or DEFAULT_BASE_URL
    api_key = os.getenv("FINAPI_API_KEY")
    key_hint = f"Set FINAPI_API_KEY. Get a free key with POST {base_url.rstrip('/')}/v1/keys/free."
    if not api_key:
        print(key_hint, file=sys.stderr)
        return 1

    failed = False
    with FinAPIClient(base_url=base_url, api_key=api_key) as api:
        print(f"{'Symbol':<10} {'Price':>14}  Currency")
        for symbol in ("EURUSD", "BTCUSDT", "SH600519"):
            try:
                quote = api.quote(symbol)
            except FinAPIError as exc:
                print(f"{symbol}: {exc}", file=sys.stderr)
                if exc.status_code in (401, 403):
                    print(key_hint, file=sys.stderr)
                    return 1
                failed = True
                continue
            except httpx.RequestError as exc:
                print(f"{symbol}: {exc}", file=sys.stderr)
                return 1
            print(f"{symbol:<10} {quote['price']:>14}  {quote['currency']}")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
