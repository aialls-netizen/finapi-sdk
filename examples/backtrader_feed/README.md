# Daily FinAPI bars in Backtrader

This example downloads one batch of EURUSD history and runs a simulated 5-day
and 20-day simple moving average crossover. The strategy buys one unit when the
fast average crosses above the slow one and closes the position on a downward
cross. It prints the number of bars and the final simulated portfolio value.

## Run from the repository root

Use a virtual environment and install the SDK plus the example dependency.

```sh
python -m pip install -e ".[dev]"
python -m pip install -r examples/backtrader_feed/requirements.txt
```

Set `FINAPI_API_KEY` in your environment using the [SDK quickstart](../../README.md).
Then run the example from the same directory.

```sh
python -m examples.backtrader_feed.strategy
```

FinAPI's daily FX bars use a single reference rate for the open, high, low
and close. They omit volume, which the feed sets to zero. Backtrader uses its
default simulated broker. The example does not model spreads, leverage or fees.

## Reuse history and limit quota usage

- Start with `interval="1d"` and `limit=100`. The crossover needs at least 21
  observations. Holidays and provider limits can reduce the number returned.
- The server accepts limits from 1 through 500. One history request costs three
  quota units, including a cache hit. The free tier has 500 units per day and a
  five-request-per-minute limit.
- Call `load_daily_bars` once per symbol and reuse the resulting list with
  `DailyFeed(dataname=bars)` for each experiment. The strategy makes no network
  requests. Retrying a backfill or launching the example again can use more quota.
- Use daily bars only. The adapter reads ISO dates or Unix timestamps in seconds
  and supplies naive UTC datetimes to Backtrader.

## Test offline

```sh
python -m pytest -q examples/backtrader_feed
```

The mapping tests use mocked HTTP responses. The feed test runs the actual
Backtrader engine when installed and skips otherwise. No test requires an API key.
