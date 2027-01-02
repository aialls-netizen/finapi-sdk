"""Official lightweight Python client for FinAPI."""

from __future__ import annotations

import time
from typing import Any, Iterable, Optional

import httpx


class FinAPIError(Exception):
    def __init__(self, message: str, status_code: Optional[int] = None, code: Optional[str] = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code


DEFAULT_BASE_URL = "https://finapi-site.pages.dev"
# Overseas direct Worker mirror: https://finapi-edge-gateway.ltgjjt.workers.dev


def _retry_delay(resp: httpx.Response, attempt: int, max_retries: int) -> Optional[float]:
    if resp.status_code not in (429, 502, 503, 504) or attempt >= max_retries:
        return None
    retry_after = resp.headers.get("Retry-After")
    if retry_after and retry_after.isdigit():
        return float(retry_after)
    return min(0.5 * (2 ** attempt), 5.0)


def _parse_response(resp: httpx.Response) -> Any:
    try:
        data = resp.json()
    except ValueError:
        raise FinAPIError(f"Non-JSON response (HTTP {resp.status_code})", status_code=resp.status_code)

    if resp.status_code >= 400:
        msg = data.get("message") if isinstance(data, dict) else str(data)
        code = data.get("error") if isinstance(data, dict) else None
        raise FinAPIError(msg or f"HTTP {resp.status_code}", status_code=resp.status_code, code=code)
    return data


class FinAPIClient:
    """Synchronous client for FinAPI with automatic retries on 429/5xx.

    Example:
        from finapi_sdk import FinAPIClient
        with FinAPIClient(api_key="fin_...") as api:
            print(api.quote("EURUSD"))
            print(api.redeem("FIN-XXXX-XXXX-XXXX"))
    """

    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        api_key: Optional[str] = None,
        timeout: float = 15.0,
        max_retries: int = 3,
        transport: Optional[httpx.BaseTransport] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        headers = {}
        if api_key:
            headers["X-API-Key"] = api_key
        self._client = httpx.Client(base_url=self.base_url, headers=headers, timeout=timeout, transport=transport)

    def __enter__(self) -> "FinAPIClient":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def _request(self, method: str, path: str, **kwargs) -> Any:
        attempt = 0
        while True:
            resp = self._client.request(method, path, **kwargs)
            delay = _retry_delay(resp, attempt, self.max_retries)
            if delay is None:
                return _parse_response(resp)
            time.sleep(delay)
            attempt += 1

    def quote(self, symbol: str, market: Optional[str] = None) -> dict[str, Any]:
        params: dict[str, Any] = {"symbol": symbol}
        if market:
            params["market"] = market
        return self._request("GET", "/api/quote", params=params)

    def quotes(self, symbols: Iterable[str], *, raise_on_error: bool = False) -> dict[str, Any]:
        """Fetch spot quotes sequentially, keyed by unique symbol in first-seen order.

        Makes one API request per unique symbol, and each counts against your quota and
        rate limits. With raise_on_error=False, failed symbols map to the caught
        FinAPIError or httpx.RequestError instance; otherwise the first error is raised.
        """
        results: dict[str, Any] = {}
        for symbol in dict.fromkeys(symbols):
            try:
                results[symbol] = self.quote(symbol)
            except (FinAPIError, httpx.RequestError) as exc:
                if raise_on_error:
                    raise
                results[symbol] = exc
        return results

    def history(self, symbol: str, interval: str = "1d", limit: int = 100) -> dict[str, Any]:
        return self._request("GET", "/api/history", params={"symbol": symbol, "interval": interval, "limit": limit})

    def redeem(self, code: str) -> dict[str, Any]:
        return self._request("POST", "/v1/billing/redeem", json={"code": code})

    def usage(self) -> dict[str, Any]:
        return self._request("GET", "/v1/billing/me")

    @staticmethod
    def issue_free_key(base_url: str = DEFAULT_BASE_URL) -> dict[str, Any]:
        """Request a self-serve free API key (500 requests/day) without auth."""
        with httpx.Client(base_url=base_url.rstrip("/"), timeout=15.0) as c:
            r = c.post("/v1/keys/free")
            r.raise_for_status()
            return r.json()
