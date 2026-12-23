# Contributing to finapi-client

Thanks for helping improve FinAPI's open-source ecosystem!

## Ground rules

1. Fork the repo and create a feature branch from `main`.
2. Keep PRs focused — one issue per PR.
3. Run `pytest` locally before opening a PR. Never commit real API keys or secrets.
4. Never modify CI workflows to exfiltrate secrets. PRs from forks run with no repository secrets by design.
5. By contributing code, you agree to license it under the MIT license already in this repository (DCO style — no CLA bot required).

## Local setup

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
pytest -q
```

## Claiming a task

Comment on the issue before starting large tasks so we avoid duplicate work. PRs must pass CI and be reviewed by a maintainer before credits rewards are issued. Rewards are granted once per person per issue; do not open multiple GitHub accounts to farm quotas.
