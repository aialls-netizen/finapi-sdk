from pathlib import Path


HTML = Path(__file__).resolve().parents[1] / "examples" / "dashboard" / "index.html"


def test_dashboard_has_required_controls_and_markets():
    text = HTML.read_text(encoding="utf-8")
    assert 'src="https://cdn.jsdelivr.net/npm/lightweight-charts@' in text
    for value in ("EURUSD", "BTCUSDT", "SH600519", "1d", "/api/history"):
        assert value in text
    assert 'id="base-url"' in text and 'id="api-key"' in text and 'id="interval"' in text
    assert "X-Cached" in text and "X-API-Key" in text


def test_dashboard_keeps_credentials_out_of_storage_and_urls():
    text = HTML.read_text(encoding="utf-8")
    assert "localStorage" not in text and "sessionStorage" not in text
    assert "searchParams.set('api" not in text and "searchParams.set(\"api" not in text
