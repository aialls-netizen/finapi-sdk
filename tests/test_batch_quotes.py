import asyncio

import httpx
import pytest

from finapi_sdk import AsyncFinAPIClient, FinAPIClient, FinAPIError


def _quote_or_fail(request):
    symbol = request.url.params["symbol"]
    if symbol == "BAD":
        return httpx.Response(400, json={"message": f"unknown symbol {symbol}", "error": "bad_symbol"})
    return httpx.Response(200, json={"symbol": symbol, "price": 1.0})


def test_sync_dedup_order_and_empty():
    seen = []

    def handler(request):
        seen.append(request.url.params["symbol"])
        return _quote_or_fail(request)

    with FinAPIClient("https://api.test", transport=httpx.MockTransport(handler)) as api:
        assert api.quotes([]) == {}
        assert api.quotes(iter(["BTCUSDT", "EURUSD", "BTCUSDT", "600519.SH"])) == {
            "BTCUSDT": {"symbol": "BTCUSDT", "price": 1.0},
            "EURUSD": {"symbol": "EURUSD", "price": 1.0},
            "600519.SH": {"symbol": "600519.SH", "price": 1.0},
        }
    assert seen == ["BTCUSDT", "EURUSD", "600519.SH"]


def test_sync_partial_failure_and_raise_on_error():
    seen = []

    def handler(request):
        seen.append(request.url.params["symbol"])
        return _quote_or_fail(request)

    transport = httpx.MockTransport(handler)
    with FinAPIClient("https://api.test", transport=transport, max_retries=0) as api:
        out = api.quotes(["EURUSD", "BAD", "BTCUSDT"])
        assert list(out) == ["EURUSD", "BAD", "BTCUSDT"]
        assert isinstance(out["BAD"], FinAPIError)
        assert out["BAD"].code == "bad_symbol"
        assert out["EURUSD"]["price"] == 1.0
        assert out["BTCUSDT"]["price"] == 1.0

        seen.clear()
        with pytest.raises(FinAPIError):
            api.quotes(["EURUSD", "BAD", "BTCUSDT"], raise_on_error=True)
        assert seen == ["EURUSD", "BAD"]  # sequential: stops at the first error


def test_sync_catches_request_error_but_not_programming_errors():
    def handler(request):
        if request.url.params["symbol"] == "DOWN":
            raise httpx.ConnectError("connection refused", request=request)
        return _quote_or_fail(request)

    with FinAPIClient("https://api.test", transport=httpx.MockTransport(handler)) as api:
        out = api.quotes(["DOWN", "EURUSD"])
        assert isinstance(out["DOWN"], httpx.RequestError)
        assert out["EURUSD"]["price"] == 1.0

        def broken(symbol):
            raise TypeError("not a string")

        api.quote = broken
        with pytest.raises(TypeError):
            api.quotes(["EURUSD"])


def test_async_dedup_order_and_empty():
    seen = []

    def handler(request):
        seen.append(request.url.params["symbol"])
        return _quote_or_fail(request)

    async def run():
        async with AsyncFinAPIClient("https://api.test", transport=httpx.MockTransport(handler)) as api:
            assert await api.quotes([]) == {}
            assert await api.quotes(["BTCUSDT", "EURUSD", "BTCUSDT"]) == {
                "BTCUSDT": {"symbol": "BTCUSDT", "price": 1.0},
                "EURUSD": {"symbol": "EURUSD", "price": 1.0},
            }

    asyncio.run(run())
    assert seen == ["BTCUSDT", "EURUSD"]


def test_async_partial_failure_and_concurrency_bound():
    active = 0
    peak = 0

    async def handler(request):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(0.01)
            return _quote_or_fail(request)
        finally:
            active -= 1

    async def run():
        transport = httpx.MockTransport(handler)
        async with AsyncFinAPIClient("https://api.test", transport=transport) as api:
            out = await api.quotes(
                ["A", "B", "BAD", "C", "BAD", "D"], concurrency=2
            )
            assert list(out) == ["A", "B", "BAD", "C", "D"]
            assert isinstance(out["BAD"], FinAPIError)
            assert out["C"]["symbol"] == "C"
            assert await api.quotes(["A"], concurrency=0) == {"A": {"symbol": "A", "price": 1.0}}

    asyncio.run(run())
    assert peak <= 2
    assert peak > 1  # requests really overlapped


def test_async_raise_on_error_cancels_inflight_tasks():
    cancelled = []

    async def handler(request):
        symbol = request.url.params["symbol"]
        if symbol == "BAD":
            await asyncio.sleep(0.02)
            return httpx.Response(400, json={"message": "bad", "error": "bad"})
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:
            cancelled.append(symbol)
            raise
        return httpx.Response(200, json={"symbol": symbol})

    async def run():
        transport = httpx.MockTransport(handler)
        async with AsyncFinAPIClient("https://api.test", transport=transport) as api:
            with pytest.raises(FinAPIError):
                await api.quotes(["SLOW1", "SLOW2", "BAD"], raise_on_error=True, concurrency=3)

    asyncio.run(run())
    assert sorted(cancelled) == ["SLOW1", "SLOW2"]
