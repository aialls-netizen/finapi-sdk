"""Offline checks that README code blocks and install commands stay runnable."""

import ast
import re
from pathlib import Path

README = Path(__file__).resolve().parent.parent / "README.md"


def _fenced_blocks(lang):
    text = README.read_text(encoding="utf-8")
    pattern = rf"```{re.escape(lang)}\n(.*?)```"
    return re.findall(pattern, text, flags=re.DOTALL)


def test_python_blocks_are_valid_syntax():
    blocks = _fenced_blocks("python")
    assert len(blocks) >= 3
    for i, code in enumerate(blocks):
        ast.parse(code, filename=f"README python block #{i}")


def test_no_unpublished_pypi_install_commands():
    # `finapi-client` is not published to PyPI yet; bare PyPI installs must not
    # be advertised without a git URL or local checkout path.
    bash_text = "\n".join(_fenced_blocks("bash"))
    for line in bash_text.splitlines():
        if "pip install" in line:
            assert "git+" in line or "-e " in line, f"broken pip install line: {line}"


def test_redeem_example_is_not_outside_closed_client_context():
    for code in _fenced_blocks("python"):
        tree = ast.parse(code)
        with_blocks = [n for n in ast.walk(tree) if isinstance(n, ast.With)]
        inside_with = {
            id(sub)
            for w in with_blocks
            for stmt in w.body
            for sub in ast.walk(stmt)
        }
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "redeem"
            ):
                assert id(node) in inside_with, "api.redeem() must be called inside the `with` block"
