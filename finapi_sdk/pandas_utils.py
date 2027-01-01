"""Optional pandas conversion helpers for FinAPI responses."""

from __future__ import annotations

from typing import Any, Mapping

_INSTALL_HINT = "pandas is required for to_dataframe(). Install it with: pip install finapi-client[pandas]"


def _pandas():
    try:
        import pandas as pd
    except ImportError as exc:
        raise ImportError(_INSTALL_HINT) from exc
    return pd


def _timestamp_value(row: Mapping[str, Any]) -> Any:
    value = row.get("timestamp")
    return row.get("date") if value is None else value


def to_dataframe(history_response: Mapping[str, Any]):
    """Convert a history response's ``bars`` into a pandas DataFrame.

    Rows are indexed by a timezone-aware UTC ``DatetimeIndex`` when timestamps
    (Unix seconds/milliseconds or ISO dates) are present. Otherwise the normal
    positional index is kept. ``pandas`` is imported lazily on first use.
    """
    if not isinstance(history_response, Mapping) or not isinstance(history_response.get("bars"), list):
        raise ValueError("Expected a history response dictionary containing a 'bars' list")

    pd = _pandas()
    bars = history_response["bars"]
    if any(not isinstance(row, Mapping) for row in bars):
        raise ValueError("Each item in 'bars' must be an object")

    df = pd.DataFrame([dict(row) for row in bars])
    has_timestamp = any(_timestamp_value(row) is not None for row in bars)
    if not has_timestamp:
        return df

    stamps = []
    for row in bars:
        value = _timestamp_value(row)
        if value is None:
            raise ValueError("Cannot mix timestamped and non-timestamped bars")
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            unit = "ms" if abs(value) >= 100_000_000_000 else "s"
            stamp = pd.to_datetime(value, unit=unit, utc=True, errors="coerce")
        else:
            stamp = pd.to_datetime(value, utc=True, errors="coerce")
        if pd.isna(stamp):
            raise ValueError(f"Invalid bar timestamp: {value!r}")
        stamps.append(stamp)

    df.index = pd.DatetimeIndex(stamps, name="timestamp")
    return df.drop(columns=[c for c in ("timestamp", "date") if c in df.columns])
