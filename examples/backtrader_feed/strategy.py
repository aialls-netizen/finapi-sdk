"""Run an educational moving-average crossover on historical daily data."""

import os

import backtrader as bt

from finapi_sdk import FinAPIClient

from .bars import load_daily_bars


class DailyFeed(bt.feed.DataBase):
    def start(self):
        super().start()
        self._bars = iter(self.p.dataname)

    def _load(self):
        bar = next(self._bars, None)
        if bar is None:
            return False
        self.lines.datetime[0] = bt.date2num(bar.date)
        self.lines.open[0] = bar.open
        self.lines.high[0] = bar.high
        self.lines.low[0] = bar.low
        self.lines.close[0] = bar.close
        self.lines.volume[0] = bar.volume
        self.lines.openinterest[0] = 0
        return True


class MovingAverageCross(bt.Strategy):
    def __init__(self):
        fast = bt.ind.SMA(self.data.close, period=5)
        slow = bt.ind.SMA(self.data.close, period=20)
        self.cross = bt.ind.CrossOver(fast, slow)

    def next(self):
        if not self.position and self.cross[0] > 0:
            self.buy()
        elif self.position and self.cross[0] < 0:
            self.close()


def main():
    with FinAPIClient(api_key=os.environ["FINAPI_API_KEY"]) as client:
        bars = load_daily_bars(client, "EURUSD")
    if len(bars) < 21:
        raise SystemExit("A 20-day crossover needs at least 21 daily bars.")

    engine = bt.Cerebro()
    engine.adddata(DailyFeed(dataname=bars), name="EURUSD")
    engine.addstrategy(MovingAverageCross)
    engine.run()
    print(
        f"Processed {len(bars)} daily bars. Simulated portfolio value: {engine.broker.getvalue():.6f}"
    )


if __name__ == "__main__":
    main()
