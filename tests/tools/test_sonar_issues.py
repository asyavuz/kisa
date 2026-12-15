"""The formatter of SonarQube's open issues, for a failed quality gate."""

import io

from scripts.sonar_issues import format_issues, main


def test_one_line_per_issue_with_the_path_inside_the_project() -> None:
    answer = {
        "total": 2,
        "issues": [
            {
                "component": "kisa:worker/src/core/links.ts",
                "line": 12,
                "rule": "typescript:S1",
                "message": "One",
            },
            {"component": "kisa:scripts/audit.sh", "rule": "shelldre:S2", "message": "Two"},
        ],
    }
    assert format_issues(answer) == [
        "worker/src/core/links.ts:12  typescript:S1  One",
        "scripts/audit.sh:-  shelldre:S2  Two",
    ]


def test_says_when_only_the_first_page_is_shown() -> None:
    answer = {
        "paging": {"total": 250},
        "issues": [{"component": "kisa:a.ts", "line": 1, "rule": "r", "message": "m"}],
    }
    assert format_issues(answer)[-1] == "(the first 1 of 250 issues)"


def test_no_issues_prints_nothing() -> None:
    out = io.StringIO()
    assert main(io.StringIO('{"total": 0, "issues": []}'), out) == 0
    assert out.getvalue() == ""


def test_an_unreadable_answer_is_reported_not_raised() -> None:
    for text in ("<html>", "[1, 2]"):
        out = io.StringIO()
        assert main(io.StringIO(text), out) == 1
        assert "could not be read" in out.getvalue()
