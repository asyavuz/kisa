#!/usr/bin/env bash
# The checks before each push (.githooks/pre-push), on the working tree, which must be exactly the
# commit being pushed:
#   make audit          Semgrep with the registry's rules, Trivy, licences, ShellCheck, actionlint
#                       and zizmor, after the planted tests of our own rules
#   make lint           lint, format and type checks of every part, and the OpenAPI contract
#   make coverage       every test that needs no running server, with coverage, into reports/
#   sonar_scan.sh       the SonarQube scan with those reports and the whole quality gate
# Stops at the first failure.
set -euo pipefail
repo="$(git rev-parse --show-toplevel)"
cd "$repo"

# The checks see the working tree: it must hold the commit being pushed and nothing else.
head="$(git rev-parse HEAD)"
zero="0000000000000000000000000000000000000000"
while read -r _local_ref local_sha _remote_ref _remote_sha; do
  [[ "$local_sha" == "$zero" ]] && continue
  # For an annotated tag, such as release.sh makes, git gives the tag object: what is checked out
  # is the commit it names.
  commit="$(git rev-parse -q --verify "$local_sha^{commit}" || true)"
  if [[ "$commit" != "$head" ]]; then
    echo "The push sends a commit that isn't checked out. Check out the branch you push, so that" >&2
    echo "the checks see what is sent." >&2
    exit 1
  fi
done
if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "The working tree has changes or new files that are not committed. Commit or stash them," >&2
  echo "so that the checks see exactly what is pushed." >&2
  exit 1
fi

make --no-print-directory audit
make --no-print-directory lint
make --no-print-directory coverage
scripts/sonar_scan.sh --reports
