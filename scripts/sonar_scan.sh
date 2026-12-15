#!/usr/bin/env bash
# SonarQube scan with the quality gate, in exactly one of three forms:
#   scripts/sonar_scan.sh            the working tree, without coverage (make sonar)
#   scripts/sonar_scan.sh --staged   exactly what is staged, without coverage (the pre-commit hook)
#   scripts/sonar_scan.sh --reports  the tree with the coverage reports of make coverage (make
#                                    sonar-reports, the pre-push hook)
# The forms without coverage leave it out of the scan, so the gate's condition on coverage has no
# lines to judge; every other condition applies. --reports fails without every report, so no scan
# with coverage passes the gate without it. Any other argument exits with 2. Exits non-zero when
# the server cannot be reached or the quality gate fails, and lists the open issues.
#
# The server is your own SonarQube, with a project, gate and rule profiles for Kısa
# (scripts/sonar_setup.sh). Its address is
# SONAR_HOST_URL, from the environment or the untracked .env (see .env.example). The token comes
# from SONAR_TOKEN in the environment only, never from a file in the repository.
set -euo pipefail

case "$#:${1:-}" in
  0:) mode=tree ;;
  1:--staged) mode=staged ;;
  1:--reports) mode=reports ;;
  *)
    echo "usage: scripts/sonar_scan.sh [--staged | --reports]" >&2
    exit 2
    ;;
esac

repo="$(git rev-parse --show-toplevel)"
project="kisa"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
url="$("$here/sonar_address.sh")"
if [[ -z "${SONAR_TOKEN:-}" ]]; then
  echo "SONAR_TOKEN is not set. It comes from the environment only (see .env.example)." >&2
  exit 1
fi
SONAR_HOST_URL="$url"
export SONAR_HOST_URL SONAR_TOKEN
# grep reads a string, not a pipe: with pipefail, grep -q ending early could fail the curl before it.
# The configured server directly, never through a proxy from the environment.
if ! grep -q '"status":"UP"' <<<"$(curl -fsS --noproxy '*' --max-time 10 "$url/api/system/status" 2>/dev/null)"; then
  echo "SonarQube is not running at the configured address. The commit or push waits until it" >&2
  echo "can be reached: do not start a local SonarQube and do not bypass the hook." >&2
  exit 1
fi

reports=(reports/coverage-worker/lcov.info reports/coverage-ts-client/lcov.info
  reports/coverage-python-client.xml reports/coverage-tools.xml)
check_reports() {
  local report
  for report in "${reports[@]}"; do
    if [[ ! -s "$repo/$report" ]]; then
      echo "There is no coverage report $report: make coverage writes it," \
        "then make sonar-reports scans it." >&2
      return 1
    fi
  done
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
base="$repo"
scm="false"
# The forms without the reports: no coverage to read, and none for the gate to judge.
coverage=(-Dsonar.coverage.exclusions='**' -Dsonar.javascript.lcov.reportPaths= -Dsonar.python.coverage.reportPaths=)
case "$mode" in
  staged)
    # Exactly what is staged, so that an unstaged edit cannot pass for a staged one. Inside a git
    # hook, GIT_DIR and GIT_INDEX_FILE point at the real repository: the index read here is the one
    # being committed.
    base="$work/tree"
    mkdir "$base"
    git -C "$repo" checkout-index --all --prefix="$base/"
    # The copy has no history of its own: the scanner walks it file by file.
    scm="true"
    # TypeScript looks for the dependencies in every folder above a file: from here the type-aware
    # rules know the types of Hono, Vitest, Node and the Workers runtime, as in the working tree.
    ln -s "$repo/node_modules" "$base/node_modules"
    ;;
  reports)
    check_reports
    coverage=(
      "-Dsonar.javascript.lcov.reportPaths=reports/coverage-worker/lcov.info,reports/coverage-ts-client/lcov.info"
      "-Dsonar.python.coverage.reportPaths=reports/coverage-python-client.xml,reports/coverage-tools.xml"
    )
    ;;
esac

# Source and test folders that exist in the scanned tree; an early commit may lack some.
join_existing() {
  local out="" dir
  for dir in "$@"; do
    if [[ -d "$base/$dir" ]]; then out+="${out:+,}$dir"; fi
  done
  echo "${out:-.}"
}
sources="$(join_existing worker/src worker/scripts worker/migrations clients/typescript/src clients/python/src scripts tools)"
tests="$(join_existing worker/test clients/typescript/test clients/python/tests tests)"

log="$repo/reports/sonar-scan.log"
mkdir -p "$repo/reports"
status=0
(cd "$base" && uv run --project "$repo" --no-sync --quiet pysonar \
  --sonar-host-url "$url" \
  --sonar-project-key "$project" \
  --sonar-scanner-java-opts=-Xmx640m \
  -Dsonar.javascript.node.maxspace=1024 \
  --sonar-project-base-dir "$base" \
  -Dsonar.sources="$sources" \
  -Dsonar.tests="$tests" \
  -Dsonar.scm.disabled="$scm" \
  "${coverage[@]}" \
  -Dsonar.qualitygate.wait=true \
  -Dsonar.qualitygate.timeout=300) >"$log" 2>&1 || status=$?

if [[ $status -ne 0 ]]; then
  echo "SonarQube: the quality gate failed or the scan did not finish (exit $status)." >&2
  grep -E "ERROR|QUALITY GATE" "$log" | tail -5 >&2 || true
  # The token reaches curl through a file descriptor, never a command line.
  curl -fsS --noproxy '*' --max-time 30 --config <(printf 'user = "%s:"\n' "$SONAR_TOKEN") \
    "$url/api/issues/search?components=$project&resolved=false&ps=100&s=FILE_LINE" 2>/dev/null |
    uv run --project "$repo" --no-sync --quiet python "$here/sonar_issues.py" >&2 || true
  echo "Gate conditions: $url/dashboard?id=$project" >&2
  exit 1
fi
echo "SonarQube: quality gate passed ($url/dashboard?id=$project)."
