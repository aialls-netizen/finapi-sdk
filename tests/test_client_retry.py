from __future__ import annotations

import json

import httpx
import pytest

from finapi_sdk import FinAPIClient, FinAPIError


def test_client_request_contracts():
    requests = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"path": request.url.path})

    with FinAPIClient(api_key="test-key", transport=httpx.MockTransport(handle)) as client:
        assert client.quote("EURUSD", market="fx") == {"path": "/api/quote"}
        assert client.history("EURUSD", interval="1h", limit=5) == {"path": "/api/history"}
        assert client.usage() == {"path": "/v1/billing/me"}
        assert client.redeem("test-code") == {"path": "/v1/billing/redeem"}

    assert all(r.headers["X-API-Key"] == "test-key" for r in requests)
    assert [r.method for r in requests] == ["GET", "GET", "GET", "POST"]
    assert dict(requests[0].url.params) == {"symbol": "EURUSD", "market": "fx"}
    assert dict(requests[1].url.params) == {"symbol": "EURUSD", "interval": "1h", "limit": "5"}
    assert json.loads(requests[3].content) == {"code": "test-code"}


@pytest.mark.parametrize("status", [429, 503])
def test_transient_error_backs_off_until_success(monkeypatch, status):
    delays = []
    monkeypatch.setattr("finapi_sdk.client.time.sleep", delays.append)
    statuses = iter([status, status, 200])

    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(next(statuses), json={"price": 1.25})

    with FinAPIClient(transport=httpx.MockTransport(handle), max_retries=2) as client:
        assert client.quote("EURUSD") == {"price": 1.25}
    assert delays == [0.5, 1.0]


def test_non_json_gateway_error_preserves_status_after_last_retry(monkeypatch):
    delays = []
    monkeypatch.setattr("finapi_sdk.client.time.sleep", delays.append)

    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502, headers={"Retry-After": "3"}, text="Bad gateway")

    with FinAPIClient(transport=httpx.MockTransport(handle), max_retries=1) as client:
        with pytest.raises(FinAPIError, match="Non-JSON") as error:
            client.usage()
    assert error.value.status_code == 502
    assert delays == [3.0]
