"""Asynchronous client for FinAPI."""

from __future__ import annotations

import asyncio
from typing import Any, Optional

import httpx

from .client import DEFAULT_BASE_URL, _parse_response, _retry_delay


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

    async def history(self, symbol: str, interval: str = "1d", limit: int = 100) -> dict[str, Any]:
        return await self._request("GET", "/api/history", params={"symbol": symbol, "interval": interval, "limit": limit})

    async def redeem(self, code: str) -> dict[str, Any]:
        return await self._request("POST", "/v1/billing/redeem", json={"code": code})

    async def usage(self) -> dict[str, Any]:
        return await self._request("GET", "/v1/billing/me")
