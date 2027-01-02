"""Asynchronous client for FinAPI."""

from __future__ import annotations

import asyncio
from typing import Any, Iterable, Optional

import httpx

from .client import DEFAULT_BASE_URL, FinAPIError, _parse_response, _retry_delay


class AsyncFinAPIClient:
    """Async counterpart to FinAPIClient with non-blocking retries."""

    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        api_key: Optional[str] = None,
        timeout: float = 15.0,
        max_retries: int = 3,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        headers = {}
        if api_key:
            headers["X-API-Key"] = api_key
        self._client = httpx.AsyncClient(base_url=self.base_url, headers=headers, timeout=timeout, transport=transport)

    async def __aenter__(self) -> "AsyncFinAPIClient":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.close()

    async def close(self) -> None:
        await self._client.aclose()

    async def _request(self, method: str, path: str, **kwargs) -> Any:
        attempt = 0
        while True:
            resp = await self._client.request(method, path, **kwargs)
            delay = _retry_delay(resp, attempt, self.max_retries)
            if delay is None:
                return _parse_response(resp)
            await asyncio.sleep(delay)
            attempt += 1

    async def quote(self, symbol: str, market: Optional[str] = None) -> dict[str, Any]:
        params: dict[str, Any] = {"symbol": symbol}
        if market:
            params["market"] = market
        return await self._request("GET", "/api/quote", params=params)

    async def quotes(
        self,
        symbols: Iterable[str],
        *,
        raise_on_error: bool = False,
        concurrency: int = 3,
    ) -> dict[str, Any]:
        """Fetch spot quotes concurrently with at most max(1, concurrency) in flight.

        Makes one API request per unique symbol, and each counts against your quota and
        rate limits. Keys follow first-seen deduplicated order. With raise_on_error=False,
        failed symbols map to the caught FinAPIError or httpx.RequestError instance; with
        raise_on_error=True, the first error is raised and remaining tasks are cancelled.
        """
        unique = list(dict.fromkeys(symbols))
        if not unique:
            return {}
        sem = asyncio.Semaphore(max(1, concurrency))

        async def fetch(symbol: str) -> Any:
            async with sem:
                if raise_on_error:
                    return await self.quote(symbol)
                try:
                    return await self.quote(symbol)
                except (FinAPIError, httpx.RequestError) as exc:
                    return exc

        tasks = [asyncio.ensure_future(fetch(symbol)) for symbol in unique]
        try:
            values = await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        return dict(zip(unique, values))

    async def history(self, symbol: str, interval: str = "1d", limit: int = 100) -> dict[str, Any]:
        return await self._request("GET", "/api/history", params={"symbol": symbol, "interval": interval, "limit": limit})

    async def redeem(self, code: str) -> dict[str, Any]:
        return await self._request("POST", "/v1/billing/redeem", json={"code": code})

    async def usage(self) -> dict[str, Any]:
        return await self._request("GET", "/v1/billing/me")
