from __future__ import annotations

import httpx
import pytest

from finapi_sdk import FinAPIClient, FinAPIError


def test_sdk_quote_and_redeem_with_mock_transport():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("x-api-key") == "fin_test"
        if request.url.path == "/api/quote":
            return httpx.Response(200, json={"symbol": request.url.params["symbol"], "price": 1.1})
        if request.url.path == "/v1/billing/redeem":
            return httpx.Response(200, json={"redeemed": True, "added_credits": 60000})
        return httpx.Response(404, json={"message": "not found"})

    transport = httpx.MockTransport(handler)
    with FinAPIClient("https://api.test", api_key="fin_test", transport=transport) as api:
        assert api.quote("EURUSD")["price"] == 1.1
        assert api.redeem("FIN-1111-2222-3333")["added_credits"] == 60000


def test_sdk_retries_503_then_succeeds():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] < 3:
            return httpx.Response(503, json={"message": "busy"})
        return httpx.Response(200, json={"symbol": "EURUSD", "price": 1.08})

    # Patch sleep to avoid slowing down unit tests
    import time
    orig_sleep = time.sleep
    time.sleep = lambda s: None
    try:
        with FinAPIClient("https://api.test", api_key="k", max_retries=3, transport=httpx.MockTransport(handler)) as api:
            assert api.quote("EURUSD")["price"] == 1.08
            assert calls["n"] == 3
    finally:
        time.sleep = orig_sleep


def test_sdk_raises_structured_error_on_402():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(402, json={"error": "free_quota_exhausted", "message": "Quota exhausted"})

    with FinAPIClient("https://api.test", api_key="k", max_retries=0, transport=httpx.MockTransport(handler)) as api:
        with pytest.raises(FinAPIError) as exc:
            api.usage()
        assert exc.value.status_code == 402
        assert exc.value.code == "free_quota_exhausted"
