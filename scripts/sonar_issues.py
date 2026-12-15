#!/usr/bin/env python3
"""Prints the open issues of a SonarQube project, for a failed quality gate.

Reads the answer of /api/issues/search on stdin; scripts/sonar_scan.sh fetches it with curl, so
that the token never reaches a command line or this script.

    curl … "$url/api/issues/search?components=kisa&resolved=false&ps=100&s=FILE_LINE" \
      | uv run python scripts/sonar_issues.py
"""

import json
import sys
from typing import Any, TextIO


def format_issues(answer: dict[str, Any]) -> list[str]:
    """One line per issue, `path:line  rule  message`, and a note when there may be more."""
    found: list[dict[str, Any]] = answer.get("issues", [])
    lines = []
    for issue in found:
        where = str(issue.get("component", "?")).split(":", 1)[-1]
        line, rule = issue.get("line", "-"), issue.get("rule", "?")
        lines.append(f"{where}:{line}  {rule}  {issue.get('message', '')}")
    total = answer.get("total", answer.get("paging", {}).get("total", len(found)))
    if isinstance(total, int) and total > len(found):
        lines.append(f"(the first {len(found)} of {total} issues)")
    return lines


def main(stdin: TextIO, stdout: TextIO) -> int:
    try:
        answer = json.load(stdin)
    except json.JSONDecodeError:
        stdout.write("SonarQube's list of issues could not be read.\n")
        return 1
    if not isinstance(answer, dict):
        stdout.write("SonarQube's list of issues could not be read.\n")
        return 1
    for line in format_issues(answer):
        stdout.write(line + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.stdin, sys.stdout))
