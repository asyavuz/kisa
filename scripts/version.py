#!/usr/bin/env python3
"""Kısa's release version, which every part shares.

    uv run python scripts/version.py            prints the version, or lists the files that disagree
    uv run python scripts/version.py 0.2.0      sets every file to 0.2.0

The version follows semantic versioning (README, "Versions"), and releases are X.Y.Z: the Python
client's version follows PEP 440, which can't carry a SemVer pre-release as SemVer orders it. The
places that hold it are listed in PLACES: the Worker, both clients, their lock entries, the OpenAPI
document and the TypeScript client's README, which names the tarball `npm pack` makes.
"""

import re
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Semantic versioning 2.0's grammar, pre-release and build metadata included, to say why a version
# is refused; and the versions Kısa releases.
_NUMBER = r"(?:0|[1-9][0-9]*)"
_IDENTIFIER = rf"(?:{_NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
SEMVER = re.compile(
    rf"^{_NUMBER}\.{_NUMBER}\.{_NUMBER}"
    rf"(?:-{_IDENTIFIER}(?:\.{_IDENTIFIER})*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
RELEASE = re.compile(rf"^{_NUMBER}\.{_NUMBER}\.{_NUMBER}$")


@dataclass(frozen=True)
class Place:
    """A file, and a pattern whose group `v` is the version."""

    path: str
    pattern: str

    def regex(self) -> re.Pattern[str]:
        return re.compile(self.pattern, re.MULTILINE)


PLACES = (
    Place("worker/src/version.ts", r'^export const VERSION = "(?P<v>[^"]+)";'),
    Place("worker/package.json", r'^  "version": "(?P<v>[^"]+)",'),
    Place("clients/typescript/src/index.ts", r'^export const VERSION = "(?P<v>[^"]+)";'),
    Place("clients/typescript/package.json", r'^  "version": "(?P<v>[^"]+)",'),
    Place(
        "package-lock.json",
        r'^    "worker": \{\n      "name": "kisa-worker",\n      "version": "(?P<v>[^"]+)",',
    ),
    Place(
        "package-lock.json",
        r'^    "clients/typescript": \{\n      "name": "kisa-client",\n'
        r'      "version": "(?P<v>[^"]+)",',
    ),
    Place("clients/python/pyproject.toml", r'^version = "(?P<v>[^"]+)"$'),
    Place("clients/python/src/kisa/_version.py", r'^__version__ = "(?P<v>[^"]+)"$'),
    Place("clients/python/uv.lock", r'^name = "kisa-client"\nversion = "(?P<v>[^"]+)"$'),
    Place("openapi/kisa-v1.yaml", r"^info:\n  title: .*\n  version: (?P<v>\S+)$"),
    Place("clients/typescript/README.md", r"/kisa-client-(?P<v>[0-9A-Za-z.+-]+)\.tgz"),
)


def read(root: Path = ROOT) -> dict[str, list[str]]:
    """Each version found, with the files that hold it. A missing place counts as `?`."""
    found: dict[str, list[str]] = {}
    for place in PLACES:
        matches = place.regex().findall((root / place.path).read_text(encoding="utf-8"))
        version = matches[0] if len(matches) == 1 else "?"
        found.setdefault(version, []).append(place.path)
    return found


def write(version: str, root: Path = ROOT) -> None:
    """Sets every place to `version`, or changes nothing if one of them can't be found."""
    if not SEMVER.match(version):
        raise ValueError(f"{version!r} is not a semantic version such as 1.2.3")
    if not RELEASE.match(version):
        raise ValueError(
            f"{version!r}: releases are X.Y.Z, such as 1.2.3. The Python client's version"
            " follows PEP 440, which can't carry a pre-release or build metadata as semantic"
            " versioning does"
        )
    texts: dict[str, str] = {}
    for place in PLACES:
        text = texts.get(place.path) or (root / place.path).read_text(encoding="utf-8")
        regex = place.regex()
        match = regex.search(text)
        if match is None or len(regex.findall(text)) != 1:
            raise ValueError(f"{place.path}: the version is not where it should be")
        texts[place.path] = text[: match.start("v")] + version + text[match.end("v") :]
    for path, text in texts.items():
        (root / path).write_text(text, encoding="utf-8")


def main(argv: list[str]) -> int:
    if len(argv) > 1:
        sys.stderr.write("Give at most one argument: the new version.\n")
        return 2
    if argv:
        try:
            write(argv[0])
        except ValueError as e:
            sys.stderr.write(f"{e}\n")
            return 1
    found = read()
    if len(found) == 1 and "?" not in found:
        sys.stdout.write(f"{next(iter(found))}\n")
        return 0
    for version, paths in sorted(found.items()):
        sys.stderr.write(f"{version}: {', '.join(paths)}\n")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
