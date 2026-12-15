#!/usr/bin/env bash
# The static checks of `make audit`, CI's static analysis job and the pre-push hook:
#   semgrep     our rules (tools/semgrep/rules) and the registry's p/default, p/python,
#               p/typescript and p/react, fetched on each run
#   trivy       known vulnerabilities with a fix in the lock files, and misconfiguration
#   licences    every dependency has an allowed licence (tools/licences.toml)
#   ShellCheck  every tracked shell script (the comment is not a directive: capital S)
#   actionlint  the GitHub workflows
#   zizmor      the security of the GitHub workflows, offline
#
#   scripts/audit.sh [TREE]     (default: the repository that holds this script)
#
# Each tool runs from the image pinned in tools/<tool>/Dockerfile. Every check runs, even after
# another has failed, and the script exits non-zero if any failed. The tree is mounted into the
# containers read-only. The tools that need no network get none.
set -uo pipefail
# Arrays need bash 4.3 or newer; macOS's own /bin/bash is 3.2.
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 403)); then
  echo "$0 needs bash 4.3 or newer (on macOS: brew install bash)." >&2
  exit 1
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tree="$(cd "${1:-$here}" && pwd)"
# Trivy's databases, kept between runs outside the tree.
cache="${KISA_TOOL_CACHE:-$HOME/.cache/kisa-tools}"
mkdir -p "$cache/trivy"

image() { sed -n 's/^FROM //p' "$here/tools/$1/Dockerfile"; }
# As the calling user, so that nothing the tools write belongs to root.
tool() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp "$@"; }

failed=()
check() {
  local name="$1"
  shift
  echo "== $name" >&2
  if ! "$@"; then
    failed+=("$name")
  fi
}

semgrep() {
  # .semgrepignore in the tree leaves out docs/, the rule fixtures and the test files.
  tool -v "$tree:/src:ro" -v "$here/tools/semgrep/rules:/rules:ro" -w /src \
    -e SEMGREP_ENABLE_VERSION_CHECK=0 -e SEMGREP_SEND_METRICS=off "$(image semgrep)" \
    semgrep scan --metrics=off --disable-version-check --quiet --error \
    --config /rules --config p/default --config p/python --config p/typescript --config p/react
}

trivy() {
  tool -v "$tree:/src:ro" -v "$cache/trivy:/cache" "$(image trivy)" \
    fs --quiet --cache-dir /cache --exit-code 1 --scanners vuln,misconfig \
    --severity HIGH,CRITICAL --ignore-unfixed \
    --skip-dirs '**/node_modules' --skip-dirs '**/.venv' --skip-dirs docs /src
}

licences() {
  uv run --project "$here" --no-sync --quiet python "$here/scripts/check_licences.py" "$tree"
}

tree_files() {
  # The tracked files when the tree is a git work tree of its own (a worktree included); otherwise,
  # as for an export, every file but dependencies, caches and reports.
  if [[ "$(git -C "$tree" rev-parse --show-toplevel 2>/dev/null)" == "$(cd "$tree" && pwd -P)" ]]; then
    git -C "$tree" ls-files -z
  else
    (cd "$tree" && find . \( -name .git -o -name node_modules -o -name .venv -o -name .scannerwork -o -name reports \) -prune \
      -o -type f -print0) | while IFS= read -r -d '' file; do printf '%s\0' "${file#./}"; done
  fi
}

shell_scripts() {
  # Files that are shell scripts by name or by their first line; documentation is not code.
  local shell_line='^#!.*[/ ](ba)?sh( |$)' first
  tree_files | while IFS= read -r -d '' file; do
    case "$file" in docs/*) continue ;; esac
    first=""
    [[ -f "$tree/$file" ]] && IFS= read -r first <"$tree/$file"
    if [[ "$file" == *.sh || "$first" =~ $shell_line ]]; then
      printf '%s\0' "$file"
    fi
  done
}

shellcheck() {
  local files=()
  while IFS= read -r -d '' file; do files+=("$file"); done < <(shell_scripts)
  # The repository has shell scripts: finding none means the listing failed, not that all is well.
  if [[ ${#files[@]} -eq 0 ]]; then
    echo "No shell script found in $tree." >&2
    return 1
  fi
  tool --network none -v "$tree:/src:ro" -w /src "$(image shellcheck)" "${files[@]}"
}

# By name, so that a tree without its own .git folder (an export, a worktree) is checked too.
actionlint() {
  local files=()
  shopt -s nullglob
  files=("$tree"/.github/workflows/*.y*ml)
  shopt -u nullglob
  [[ ${#files[@]} -gt 0 ]] || return 0
  tool --network none -v "$tree:/src:ro" -w /src "$(image actionlint)" -no-color -- "${files[@]#"$tree"/}"
}

zizmor() {
  tool --network none -v "$tree:/src:ro" -w /src "$(image zizmor)" --offline --no-progress .github
}

check semgrep semgrep
check trivy trivy
check licences licences
check shellcheck shellcheck
check actionlint actionlint
check zizmor zizmor

if [[ ${#failed[@]} -gt 0 ]]; then
  echo "audit: failed: ${failed[*]}" >&2
  exit 1
fi
echo "audit: every check passed." >&2
