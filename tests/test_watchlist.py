from functools import partial

import httpx

from examples import watchlist
from finapi_sdk import FinAPIClient


def test_watchlist_keeps_other_quotes_after_a_failure(monkeypatch, capsys):
    def handler(request):
        assert request.url.host == "quotes.test"
        assert request.headers["X-API-Key"] == "test-key"
        symbol = request.url.params["symbol"]
        if symbol == "BTCUSDT":
            return httpx.Response(400, json={"message": "No price"})
        price, currency = {"EURUSD": (1.08, "USD"), "SH600519": (1400, "CNY")}[symbol]
        return httpx.Response(200, json={"symbol": symbol, "price": price, "currency": currency})

    monkeypatch.setenv("FINAPI_BASE_URL", "https://quotes.test")
    monkeypatch.setenv("FINAPI_API_KEY", "test-key")
    factory = partial(FinAPIClient, transport=httpx.MockTransport(handler))
    monkeypatch.setattr(watchlist, "FinAPIClient", factory)
    assert watchlist.main() == 1
    out, err = capsys.readouterr()
    assert "EURUSD" in out and "1.08" in out and "USD" in out
    assert "SH600519" in out and "1400" in out and "CNY" in out
    assert "BTCUSDT" in err and "No price" in err
    assert "test-key" not in out + err


def test_missing_key_prints_setup_hint(monkeypatch, capsys):
    monkeypatch.delenv("FINAPI_API_KEY", raising=False)
    assert watchlist.main() == 1
    err = capsys.readouterr().err
    assert "FINAPI_API_KEY" in err and "/v1/keys/free" in err


def test_invalid_key_stops_after_one_request(monkeypatch, capsys):
    calls = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(401, json={"message": "Invalid key"})

    monkeypatch.setenv("FINAPI_API_KEY", "test-key")
    factory = partial(FinAPIClient, transport=httpx.MockTransport(handler))
    monkeypatch.setattr(watchlist, "FinAPIClient", factory)
    assert watchlist.main() == 1
    assert len(calls) == 1
    assert "/v1/keys/free" in capsys.readouterr().err
