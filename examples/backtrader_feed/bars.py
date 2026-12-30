"""Fetch daily bars once, independently of the backtesting engine."""

from datetime import datetime, timezone
from typing import NamedTuple

from finapi_sdk import FinAPIClient


class DailyBar(NamedTuple):
    date: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float


def load_daily_bars(
    client: FinAPIClient, symbol: str, limit: int = 100
) -> list[DailyBar]:
    history = client.history(symbol, interval="1d", limit=limit)
    bars = []
    for row in history["bars"]:
        if "date" in row:
            day = datetime.fromisoformat(row["date"])
        else:
            # Backtrader expects naive UTC datetimes. FinAPI timestamps are seconds.
            day = datetime.fromtimestamp(row["timestamp"], timezone.utc).replace(
                tzinfo=None
            )
        bars.append(
            DailyBar(
                day,
                row["open"],
                row["high"],
                row["low"],
                row["close"],
                row.get("volume", 0),
            )
        )
    return bars
