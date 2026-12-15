"""The licence check refuses what it must and allows what the policy allows."""

import json
from pathlib import Path

import pytest

from scripts import check_licences as cl

POLICY = cl.Policy(
    allowed=frozenset({"MIT", "Apache-2.0", "BSD-3-Clause"}),
    exceptions=(("npm", "lightningcss-*", "MPL-2.0"), ("python", "pysonar", "LGPL-3.0-only")),
)


def npm(name: str, licence: str) -> cl.Package:
    return cl.Package("npm", name, licence)


@pytest.mark.parametrize(
    ("licence", "ok"),
    [
        ("MIT", True),
        ("MIT OR GPL-3.0-only", True),
        ("(MIT OR GPL-3.0-only) AND Apache-2.0", True),
        ("MIT AND GPL-3.0-only", False),
        ("GPL-3.0-only", False),
        ("", False),
        ("MIT OR", False),
        ("(MIT", False),
        ("MIT GPL-3.0-only", False),
        ("AND", False),
    ],
)
def test_expressions(licence: str, ok: bool) -> None:
    assert cl.allowed(POLICY, npm("some-package", licence)) is ok


def test_an_exception_names_its_ecosystem_packages_and_licence() -> None:
    assert cl.allowed(POLICY, npm("lightningcss-linux-x64-gnu", "MPL-2.0"))
    assert not cl.allowed(POLICY, npm("lightningcss", "MPL-2.0"))  # the pattern needs a suffix
    assert not cl.allowed(POLICY, npm("lightningcss-linux-x64-gnu", "GPL-3.0-only"))
    assert not cl.allowed(POLICY, cl.Package("python", "lightningcss-x", "MPL-2.0"))
    assert cl.allowed(POLICY, cl.Package("python", "pysonar", "LGPL-3.0-only"))


def test_no_package_of_an_ecosystem_is_a_problem() -> None:
    found = cl.problems(POLICY, [npm("a", "MIT")])
    assert found == ["no python package found: install the dependencies first"]


def test_a_refused_package_is_named() -> None:
    packages = [npm("a", "MIT"), npm("b", "GPL-3.0-only"), cl.Package("python", "c", "MIT")]
    assert cl.problems(POLICY, packages) == ["npm b: GPL-3.0-only"]


def test_the_lock_gives_every_package_but_the_workspaces(tmp_path: Path) -> None:
    lock = {
        "packages": {
            "": {"name": "root"},
            "worker": {"name": "kisa-worker"},
            "node_modules/kisa-worker": {"resolved": "worker", "link": True},
            "node_modules/a": {"license": "MIT"},
            "node_modules/a/node_modules/b": {"license": {"type": "ISC"}},
            "node_modules/@scope/c": {},
        }
    }
    (tmp_path / "package-lock.json").write_text(json.dumps(lock), encoding="utf8")
    assert cl.npm_packages(tmp_path) == [npm("@scope/c", ""), npm("a", "MIT"), npm("b", "ISC")]


def test_python_licence_prefers_the_expression_then_the_field_then_classifiers() -> None:
    class Meta(dict[str, str]):
        def __init__(self, classifiers: list[str], **fields: str) -> None:
            super().__init__(fields)
            self.classifiers = classifiers

        def get_all(self, _name: str) -> list[str]:
            return self.classifiers

    assert cl.python_licence(Meta([], **{"License-Expression": "MIT"})) == "MIT"
    assert cl.python_licence(Meta([], License="BSD-3-Clause")) == "BSD-3-Clause"
    long_text = "Permission is hereby granted, free of charge, to any person obtaining a copy " * 3
    classifiers = ["License :: OSI Approved :: MIT License", "License :: OSI Approved"]
    assert cl.python_licence(Meta(classifiers, License=long_text)) == "MIT"


def test_the_repository_policy_parses() -> None:
    policy = cl.load_policy(cl.ROOT / cl.POLICY)
    assert "Apache-2.0" in policy.allowed
    assert all(licence for _, _, licence in policy.exceptions)
