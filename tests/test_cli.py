import json
from functools import partial

import httpx
import pytest

from finapi_sdk import FinAPIClient, cli


def mock_api(monkeypatch, handler):
    factory = partial(FinAPIClient, transport=httpx.MockTransport(handler))
    monkeypatch.setattr(cli, "FinAPIClient", factory)


@pytest.mark.parametrize(
    ("args", "url"),
    [
        (["quote", "EURUSD"], "https://env.test/api/quote?symbol=EURUSD"),
        (["history", "BTCUSDT"], "https://env.test/api/history?symbol=BTCUSDT&interval=1d&limit=10"),
        (
            [
                "history",
                "BTCUSDT",
                "--interval",
                "1h",
                "--limit",
                "5",
                "--base-url",
                "https://flag.test",
            ],
            "https://flag.test/api/history?symbol=BTCUSDT&interval=1h&limit=5",
        ),
        (["--base-url", "https://flag.test", "usage"], "https://flag.test/v1/billing/me"),
    ],
)
def test_commands(monkeypatch, capsys, args, url):
    def handler(request):
        assert request.method == "GET"
        assert str(request.url) == url
        assert request.headers["X-API-Key"] == "test-key"
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setenv("FINAPI_BASE_URL", "https://env.test")
    monkeypatch.setenv("FINAPI_API_KEY", "test-key")
    mock_api(monkeypatch, handler)
    assert cli.main(args) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {"ok": True}
    assert not captured.err


def test_cli_error(monkeypatch, capsys):
    def handler(request):
        return httpx.Response(401, json={"message": "Invalid key"})

    mock_api(monkeypatch, handler)
    assert cli.main(["usage"]) == 1
    captured = capsys.readouterr()
    assert not captured.out
    assert "Invalid key" in captured.err


def test_invalid_limit(capsys):
    with pytest.raises(SystemExit) as error:
        cli.main(["history", "BTCUSDT", "--limit", "0"])
    assert error.value.code == 2
    assert "--limit" in capsys.readouterr().err


def test_network_failure_is_reported_on_stderr(monkeypatch, capsys):
    def handler(request):
        raise httpx.ConnectError("Offline", request=request)

    mock_api(monkeypatch, handler)
    assert cli.main(["quote", "EURUSD"]) == 1
    captured = capsys.readouterr()
    assert not captured.out
    assert "Offline" in captured.err


@pytest.mark.parametrize(
    "args, expected_base, expected_order",
    [
        (
            ["quote", "BTCUSDT", "EURUSD", "BTCUSDT"],
            "https://env.test",
            ["BTCUSDT", "EURUSD", "BTCUSDT"],
        ),
        (
            ["quote", "--base-url", "https://flag.test", "EURUSD", "BTCUSDT"],
            "https://flag.test",
            ["EURUSD", "BTCUSDT"],
        ),
        (
            ["--base-url", "https://flag.test", "quote", "EURUSD", "BTCUSDT"],
            "https://flag.test",
            ["EURUSD", "BTCUSDT"],
        ),
        (
            ["quote", "EURUSD", "BTCUSDT", "--base-url", "https://flag.test"],
            "https://flag.test",
            ["EURUSD", "BTCUSDT"],
        ),
    ],
)
def test_multi_quote_order_and_base_url(monkeypatch, capsys, args, expected_base, expected_order):
    calls = []

    def handler(request):
        symbol = request.url.params["symbol"]
        calls.append((str(request.url), symbol))
        return httpx.Response(200, json={"symbol": symbol, "price": 42})

    monkeypatch.setenv("FINAPI_BASE_URL", "https://env.test")
    monkeypatch.setenv("FINAPI_API_KEY", "test-key")
    mock_api(monkeypatch, handler)
    assert cli.main(args) == 0
    captured = capsys.readouterr()
    data = json.loads(captured.out)
    assert [item["symbol"] for item in data] == expected_order
    assert calls == [
        (f"{expected_base}/api/quote?symbol={s}", s) for s in expected_order
    ]
    assert not captured.err


def test_multi_quote_partial_and_all_failure(monkeypatch, capsys):
    calls = []

    def handler(request):
        symbol = request.url.params["symbol"]
        calls.append(symbol)
        if symbol == "BAD":
            return httpx.Response(404, json={"message": "no such symbol"})
        if symbol == "DOWN":
            raise httpx.ConnectError("connection failed", request=request)
        return httpx.Response(200, json={"symbol": symbol})

    mock_api(monkeypatch, handler)
    assert cli.main(["quote", "EURUSD", "BAD", "BTCUSDT", "DOWN"]) == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == [{"symbol": "EURUSD"}, {"symbol": "BTCUSDT"}]
    assert "BAD" in captured.err and "no such symbol" in captured.err
    assert "DOWN" in captured.err and "connection failed" in captured.err
    assert calls == ["EURUSD", "BAD", "BTCUSDT", "DOWN"]

    calls.clear()
    assert cli.main(["quote", "BAD", "DOWN"]) == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == []
    assert "BAD" in captured.err and "DOWN" in captured.err
    assert calls == ["BAD", "DOWN"]
