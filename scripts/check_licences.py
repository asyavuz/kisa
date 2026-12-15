#!/usr/bin/env python3
"""Each dependency has a licence compatible with the project's licence, Apache-2.0.

Reads the licence of every package, offline:
- npm: every package of package-lock.json, for every platform, from the licence the lock records;
- Python: the installed packages of the repository's tool environment (the one that runs this
  script) and of the Python client (clients/python/.venv), from their metadata.

tools/licences.toml holds the allow list and the named exceptions. Exits non-zero and lists each
package that the list does not allow, and also when it finds no package of either kind, so that it
cannot pass on a tree without its dependencies.

    uv run python scripts/check_licences.py [ROOT]
"""

import fnmatch
import json
import re
import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from importlib import metadata
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
POLICY = Path("tools") / "licences.toml"
# Each Python environment's folder: the tools' at the root, the client's in its project.
VENV = ".venv"
CLIENT_ENV = Path("clients") / "python" / VENV

# The trove classifiers that packages still use instead of an SPDX expression. "BSD License"
# does not say which BSD licence, so it stays "BSD", which only a named exception allows.
CLASSIFIERS = {
    "Apache Software License": "Apache-2.0",
    "BSD License": "BSD",
    "ISC License (ISCL)": "ISC",
    "MIT License": "MIT",
    "MIT No Attribution License (MIT-0)": "MIT-0",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "Python Software Foundation License": "PSF-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
    "zlib/libpng License": "Zlib",
    "GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
    "GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
    "GNU General Public License v2 (GPLv2)": "GPL-2.0-only",
}
# A License field that is an SPDX expression rather than the licence's full text.
SPDX_EXPRESSION = re.compile(r"^[A-Za-z0-9.+\-() ]{1,80}$")
WORD = re.compile(r"\(|\)|[^\s()]+")
# Words of the expression's grammar, in any case, which never name a licence.
GRAMMAR = {"(", ")", "AND", "OR", "WITH"}


@dataclass(frozen=True)
class Package:
    ecosystem: str  # "python" or "npm"
    name: str
    licence: str  # an SPDX expression, or "" when the package names none


@dataclass(frozen=True)
class Policy:
    allowed: frozenset[str]
    # (ecosystem, package pattern, licence)
    exceptions: tuple[tuple[str, str, str], ...]


def load_policy(path: Path) -> Policy:
    data: dict[str, Any] = tomllib.loads(path.read_text(encoding="utf8"))
    exceptions = tuple(
        (entry["ecosystem"], pattern, entry["licence"])
        for entry in data.get("exception", [])
        for pattern in entry["packages"]
    )
    return Policy(frozenset(data["allowed"]), exceptions)


def python_licence(meta: Any) -> str:
    expression = (meta.get("License-Expression") or "").strip()
    if expression:
        return str(expression)
    field = (meta.get("License") or "").strip()
    if SPDX_EXPRESSION.match(field):
        return str(field)
    classifiers = meta.get_all("Classifier") or []
    names = [c.split(" :: ")[-1] for c in classifiers if c.startswith("License ::")]
    licences = [CLASSIFIERS.get(name, name) for name in names if name != "OSI Approved"]
    # Classifiers do not say whether two licences are a choice or both apply: both apply.
    return " AND ".join(licences)


def _python(found: Iterable[metadata.Distribution]) -> set[Package]:
    return {
        Package("python", dist.metadata["Name"], python_licence(dist.metadata)) for dist in found
    }


def _site_packages(env: Path) -> list[str]:
    return [str(path) for path in env.glob("lib/python*/site-packages")]


def python_packages(root: Path = ROOT) -> list[Package]:
    """The packages of the tool environment and of the Python client's environment. For this
    repository the tool environment is the one that runs this script; for another tree, its
    .venv."""
    tools = (
        metadata.distributions()
        if root == ROOT
        else metadata.distributions(path=_site_packages(root / VENV))
    )
    client = _site_packages(root / CLIENT_ENV)
    found = _python(tools) | (_python(metadata.distributions(path=client)) if client else set())
    return sorted(found, key=lambda p: p.name.lower())


def missing_environments(root: Path = ROOT) -> list[str]:
    """The Python environments python_packages reads that the tree lacks: the check must not pass
    on a tree without its dependencies. For this repository the tool environment is the one that
    runs this script, so only the client's can be missing."""
    envs = [CLIENT_ENV] if root == ROOT else [Path(VENV), CLIENT_ENV]
    return [
        f"no Python environment at {env}: install the dependencies first (make install)"
        for env in envs
        if not _site_packages(root / env)
    ]


def _npm_licence(entry: dict[str, Any]) -> str:
    licence = entry.get("license")
    if isinstance(licence, dict):  # the old form, {"type": "MIT", "url": ...}
        licence = licence.get("type")
    return licence.strip() if isinstance(licence, str) else ""


def _npm_name(path: str, entry: dict[str, Any]) -> str:
    return str(entry.get("name") or path.rpartition("node_modules/")[2])


def npm_packages(root: Path) -> list[Package]:
    """Every package that package-lock.json records, for every platform; not the workspaces'
    links, which are this repository's own packages."""
    lock = root / "package-lock.json"
    if not lock.is_file():
        return []
    entries: dict[str, dict[str, Any]] = json.loads(lock.read_text(encoding="utf8"))["packages"]
    found = {
        Package("npm", _npm_name(path, entry), _npm_licence(entry))
        for path, entry in entries.items()
        if path.startswith("node_modules/") or "/node_modules/" in path
        if not entry.get("link")
    }
    return sorted(found, key=lambda p: (p.name, p.licence))


def _terms(policy: Policy, package: Package) -> set[str]:
    """The licences this package may have: the allowed ones and its named exceptions."""
    named = {
        licence
        for ecosystem, pattern, licence in policy.exceptions
        if ecosystem == package.ecosystem and fnmatch.fnmatchcase(package.name, pattern)
    }
    return set(policy.allowed) | named


class _Expression:
    """An SPDX expression: OR binds looser than AND; `X WITH Y` counts as the term X WITH Y. It
    counts only when every word is read: a word left over, an unclosed group or a word of the
    grammar where a licence belongs raises ValueError, and a missing word IndexError."""

    def __init__(self, words: list[str], ok: set[str]) -> None:
        self.words, self.ok, self.position = words, ok, 0

    def value(self) -> bool:
        value = self.either()
        if self.position != len(self.words):
            raise ValueError(self.words[self.position])
        return value

    def take(self) -> str:
        word = self.words[self.position]
        self.position += 1
        return word

    def next_is(self, word: str) -> bool:
        return self.position < len(self.words) and self.words[self.position] == word

    def name(self) -> str:
        word = self.take()
        if word.upper() in GRAMMAR:
            raise ValueError(word)
        return word

    def term(self) -> bool:
        if self.next_is("("):
            self.position += 1
            value = self.either()
            if self.take() != ")":
                raise ValueError("unclosed group")
            return value
        licence = self.name()
        if self.next_is("WITH"):
            self.position += 1
            licence = f"{licence} WITH {self.name()}"
        return licence in self.ok

    def both(self) -> bool:
        value = self.term()
        while self.next_is("AND"):
            self.position += 1
            value = self.term() and value
        return value

    def either(self) -> bool:
        value = self.both()
        while self.next_is("OR"):
            self.position += 1
            value = self.both() or value
        return value


def allowed(policy: Policy, package: Package) -> bool:
    ok = _terms(policy, package)
    licence = package.licence.strip()
    if not licence:
        return "" in ok
    if licence in ok:
        return True
    try:
        return _Expression(WORD.findall(licence), ok).value()
    except IndexError, ValueError:  # an expression that does not parse is not allowed
        return False


def problems(policy: Policy, packages: list[Package]) -> list[str]:
    found = [
        f"no {ecosystem} package found: install the dependencies first"
        for ecosystem in ("python", "npm")
        if not any(p.ecosystem == ecosystem for p in packages)
    ]
    found += [
        f"{p.ecosystem} {p.name}: {p.licence or 'no licence'}"
        for p in packages
        if not allowed(policy, p)
    ]
    return found


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    root = Path(args[0]).resolve() if args else ROOT
    # The allow list of the repository that holds this script; the packages of the tree.
    policy = load_policy(ROOT / POLICY)
    packages = python_packages(root) + npm_packages(root)
    found = missing_environments(root) + problems(policy, packages)
    for line in found:
        print(f"Licence not allowed ({POLICY}): {line}", file=sys.stderr)
    if not found:
        print(f"Licences: {len(packages)} packages, all allowed by {POLICY}.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
