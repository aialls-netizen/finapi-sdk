"""Keep package version metadata in sync (Python 3.9 compatible)."""

import re
from pathlib import Path

import finapi_sdk

ROOT = Path(__file__).resolve().parent.parent


def test_pyproject_version_matches_package():
    text = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    m = re.search(r'^version\s*=\s*"([^"]+)"', text, flags=re.MULTILINE)
    assert m is not None
    assert finapi_sdk.__version__ == m.group(1)
