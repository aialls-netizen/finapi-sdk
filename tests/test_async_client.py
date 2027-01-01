import asyncio
import json
from unittest.mock import AsyncMock, call

import httpx
import pytest

from finapi_sdk import AsyncFinAPIClient, FinAPIError


def test_async_requests_and_cleanup():
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(200, json={"path": request.url.path})

    transport = httpx.MockTransport(handle)
    transport.aclose = AsyncMock()

    async def run():
        async with AsyncFinAPIClient("https://api.test/", api_key="test", transport=transport) as api:
            assert await api.quote("EURUSD", market="fx") == {"path": "/api/quote"}
            assert await api.history("EURUSD", interval="1h", limit=2) == {"path": "/api/history"}
            assert await api.redeem("example") == {"path": "/v1/billing/redeem"}
            assert await api.usage() == {"path": "/v1/billing/me"}

    asyncio.run(run())
    transport.aclose.assert_awaited_once()
    assert all(r.url.host == "api.test" and r.headers["X-API-Key"] == "test" for r in requests)
    assert [r.method for r in requests] == ["GET", "GET", "POST", "GET"]
    assert dict(requests[0].url.params) == {"symbol": "EURUSD", "market": "fx"}
    assert dict(requests[1].url.params) == {"symbol": "EURUSD", "interval": "1h", "limit": "2"}
    assert json.loads(requests[2].content) == {"code": "example"}


def test_async_retries_without_blocking(monkeypatch):
    sleep = AsyncMock()
    monkeypatch.setattr("finapi_sdk.async_client.asyncio.sleep", sleep)
    responses = iter([
        httpx.Response(503),
        httpx.Response(429, headers={"Retry-After": "0"}),
        httpx.Response(200, json={"price": 1.2}),
    ])

    async def run():
        async with AsyncFinAPIClient(transport=httpx.MockTransport(lambda _: next(responses))) as api:
            assert await api.quote("EURUSD") == {"price": 1.2}

    asyncio.run(run())
    assert sleep.await_args_list == [call(0.5), call(0.0)]


@pytest.mark.parametrize("status, code", [(402, "quota"), (502, None)])
def test_async_errors_and_cleanup(status, code):
    def handle(request):
        if code:
            return httpx.Response(status, json={"error": code, "message": "Quota exhausted"})
        return httpx.Response(status, text="Bad gateway")

    transport = httpx.MockTransport(handle)
    transport.aclose = AsyncMock()

    async def run():
        async with AsyncFinAPIClient(max_retries=0, transport=transport) as api:
            await api.usage()

    with pytest.raises(FinAPIError) as exc:
        asyncio.run(run())
    assert exc.value.status_code == status
    assert exc.value.code == code
    transport.aclose.assert_awaited_once()
