from __future__ import annotations

import sys

import pytest

pd = pytest.importorskip("pandas")

from finapi_sdk.pandas_utils import to_dataframe  # noqa: E402


def test_unix_seconds_are_indexed_as_utc():
    frame = to_dataframe(
        {
            "bars": [
                {"timestamp": 1704067200, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
                {"timestamp": 1704153600, "open": 1.15, "high": 1.3, "low": 1.1, "close": 1.25},
            ]
        }
    )
    assert list(frame.columns) == ["open", "high", "low", "close"]
    assert str(frame.index.tz) == "UTC"
    assert frame.index[0].isoformat() == "2024-01-01T00:00:00+00:00"
    assert frame["close"].tolist() == [1.15, 1.25]


def test_iso_dates_and_milliseconds_are_supported():
    frame = to_dataframe(
        {
            "bars": [
                {"date": "2024-01-02T00:00:00Z", "close": 10},
                {"timestamp": 1704153600000, "close": 11},
            ]
        }
    )
    assert str(frame.index.tz) == "UTC"
    assert frame["close"].tolist() == [10, 11]


def test_rows_without_timestamp_keep_positional_index():
    frame = to_dataframe({"bars": [{"close": 3}, {"close": 4}]})
    assert list(frame.index) == [0, 1]


@pytest.mark.parametrize("payload", [{}, {"bars": {}}, {"bars": [1]}])
def test_invalid_payload_rejected(payload):
    with pytest.raises(ValueError):
        to_dataframe(payload)


def test_missing_timestamp_or_invalid_timestamp_rejected():
    with pytest.raises(ValueError):
        to_dataframe({"bars": [{"timestamp": 1704067200}, {"close": 2}]})
    with pytest.raises(ValueError):
        to_dataframe({"bars": [{"timestamp": "not-a-date"}]})


def test_missing_pandas_has_friendly_install_hint(monkeypatch):
    monkeypatch.setitem(sys.modules, "pandas", None)
    with pytest.raises(ImportError, match=r"pip install finapi-client\[pandas\]"):
        to_dataframe({"bars": []})
