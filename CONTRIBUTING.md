# Contributing to finapi-client

Thanks for helping improve FinAPI's open-source ecosystem!

## Ground rules

1. Fork the repo and create a feature branch from `main`.
2. Keep PRs focused — one issue per PR.
3. Run `pytest` locally before opening a PR. Never commit real API keys or secrets.
4. Never modify CI workflows to exfiltrate secrets. PRs from forks run with no repository secrets by design.
5. By contributing code, you agree to license it under the MIT license already in this repository (DCO style — no CLA bot required).

## Local setup and tests

The repository contains three components; CI runs tests for all three on every PR.

- **Python SDK** (Python 3.9+ — do not use 3.10+ only syntax such as runtime `X | Y` unions or `asyncio.TaskGroup`):
  ```bash
  python -m venv .venv && source .venv/bin/activate
  pip install -e ".[dev]"
  pytest -q
  ```
  (If your global pytest plugins conflict, run `PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest -q tests`.)
- **TypeScript SDK** (`sdk-ts/`, Node.js 20+):
  ```bash
  cd sdk-ts && npm ci && npm test
  ```
- **Edge MCP & Billing Worker** (`server/`, Node.js 20+, zero runtime dependencies):
  ```bash
  cd server && npm test
  ```

Tests must be offline: mock HTTP transports / `fetch` and never call the production API with real or newly minted keys (that would consume guest IP or account quotas). Never commit real API keys or redeem codes.

## Publishing `finapi-client` to PyPI

`.github/workflows/publish-pypi.yml` publishes with [PyPI Trusted Publishing](https://docs.pypi.org/trusted-publishers/) (GitHub OIDC — no `PYPI_API_TOKEN` secret is stored in the repository).

One-time PyPI setup (owner only):
1. On PyPI go to **Account settings → Publishing → Add a new pending publisher** with:
   - PyPI project name: `finapi-client`
   - Owner: `aialls-netizen`
   - Repository name: `finapi-sdk`
   - Workflow name: `publish-pypi.yml`
   - Environment name: `pypi`
2. The GitHub environment `pypi` already exists; optional reviewers/wait rules can be added under **Settings → Environments → pypi**.

Publishing a release:
1. Bump `version` in `pyproject.toml` and `finapi_sdk.__version__` together (`tests/test_version.py` asserts they match) and update `CHANGELOG.md`.
2. Create and publish a GitHub Release whose tag is `vX.Y.Z` (must match `pyproject.toml`), or run **Actions → Publish Python package to PyPI** with `publish` checked. Running the workflow manually with `publish` unchecked only builds and verifies artifacts.

Once `finapi-client` is live on PyPI, update the README's Python install command back to `pip install finapi-client` (and `pip install "finapi-client[pandas]"`).

## Claiming a task

Comment on the issue before starting large tasks so we avoid duplicate work. PRs must pass CI and be reviewed by a maintainer before credits rewards are issued. Rewards are granted once per person per issue; do not open multiple GitHub accounts to farm quotas.
