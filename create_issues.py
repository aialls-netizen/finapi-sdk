#!/usr/bin/env python3
"""Create all 10 curated good-first-issues in a GitHub repo using the `gh` CLI.

Prerequisites:
    1. Push this `opensource-sdk` folder to a public GitHub repo (e.g. finapi-sdk).
    2. Authenticate `gh`: run `gh auth login` (or export GITHUB_TOKEN=ghp_...).

Usage:
    python3 create_issues.py <owner/repo>
    # Example: python3 create_issues.py octocat/finapi-sdk
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def run(args: list[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, check=check)


def main() -> None:
    if len(sys.argv) < 2 or "/" not in sys.argv[1]:
        sys.exit("Usage: python3 create_issues.py <owner/repo>")
    repo = sys.argv[1]

    auth = run(["gh", "auth", "status"], check=False)
    if auth.returncode != 0:
        sys.exit("gh is not authenticated. Run `gh auth login` or set GITHUB_TOKEN first.")

    issues = json.loads(Path(__file__).with_name("issues.json").read_text(encoding="utf-8"))

    # Ensure labels exist
    for label in {lb for it in issues for lb in it["labels"]}:
        run(["gh", "label", "create", label, "--repo", repo, "--force"], check=False)

    created = 0
    for it in issues:
        cmd = ["gh", "issue", "create", "--repo", repo, "--title", it["title"], "--body", it["body"]]
        for lb in it["labels"]:
            cmd += ["--label", lb]
        res = run(cmd, check=False)
        if res.returncode == 0:
            created += 1
            print("Created:", res.stdout.strip())
        else:
            print("FAILED:", it["title"], "\n", res.stderr.strip())

    print(f"\nDone: {created}/{len(issues)} issues created in {repo}.")


if __name__ == "__main__":
    main()
