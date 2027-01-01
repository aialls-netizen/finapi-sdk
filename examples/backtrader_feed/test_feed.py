from datetime import datetime, timezone

import httpx
import pytest

from finapi_sdk import FinAPIClient

from .bars import load_daily_bars


def test_daily_history_mapping():
    calls = []
    prices = {"open": 10, "high": 12, "low": 9, "close": 11}

    def history(request):
        calls.append(request)
        assert request.url.path == "/api/history"
        assert dict(request.url.params) == {
            "symbol": "EURUSD",
            "interval": "1d",
            "limit": "2",
        }
        return httpx.Response(
            200,
            json={
                "bars": [
                    {"date": "2026-01-02", **prices},
                    {"date": "2026-01-05", **prices, "volume": 123},
                ]
            },
        )

    with FinAPIClient(transport=httpx.MockTransport(history)) as client:
        bars = load_daily_bars(client, "EURUSD", limit=2)

    assert len(calls) == 1
    assert bars == [
        (datetime(2026, 1, 2), 10, 12, 9, 11, 0),
        (datetime(2026, 1, 5), 10, 12, 9, 11, 123),
    ]


def test_timestamp_is_interpreted_as_utc_seconds():
    day = datetime(2026, 1, 2, tzinfo=timezone.utc)
    bar = {
        "timestamp": int(day.timestamp()),
        "open": 1,
        "high": 2,
        "low": 1,
        "close": 2,
    }
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"bars": [bar]}))
    with FinAPIClient(transport=transport) as client:
        assert load_daily_bars(client, "BTCUSD")[0].date == datetime(2026, 1, 2)


def test_backtrader_reads_the_mapped_bars():
    bt = pytest.importorskip("backtrader")
    from .bars import DailyBar
    from .strategy import DailyFeed

    bars = [
        DailyBar(datetime(2026, 1, 2), 10, 12, 9, 11, 0),
        DailyBar(datetime(2026, 1, 5), 11, 15, 8, 13, 100),
    ]
    received = []

    class Capture(bt.Strategy):
        def next(self):
            data = self.data
            received.append(
                (
                    data.datetime.datetime(),
                    data.open[0],
                    data.high[0],
                    data.low[0],
                    data.close[0],
                    data.volume[0],
                )
            )

    engine = bt.Cerebro()
    engine.adddata(DailyFeed(dataname=bars))
    engine.addstrategy(Capture)
    engine.run()
    assert received == bars
