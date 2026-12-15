#!/usr/bin/env bash
# The fast checks of exactly what is staged, run by .githooks/pre-commit before the SonarQube scan:
#   gitleaks    every staged file, documentation included
#   eslint      staged TypeScript and JavaScript of the Worker and the TypeScript client
#   ruff        staged Python files, of the client and of the repository's tools: lint and format
#   semgrep     our own rules (tools/semgrep/rules) on the staged tree, offline, when code or the
#               rules change, and the rules' planted tests when the rules change; the registry's
#               rules need the network and run in make audit and before each push
#   redocly     the OpenAPI contract, when it or redocly.yaml changes
#   ShellCheck  staged shell scripts
#   actionlint and zizmor, when a file under .github/ changes
# The staged tree is exported first, so that an unstaged edit can neither hide nor cause a finding,
# and the configuration is the staged one too. Every check runs, and the script exits non-zero if
# any failed. gitleaks, Semgrep and the workflow and shell checks run from the images pinned in
# tools/<tool>/Dockerfile, without network, so a commit needs Docker; without it the commit waits.
set -uo pipefail
# Arrays need bash 4.3 or newer; macOS's own /bin/bash is 3.2.
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 403)); then
  echo "$0 needs bash 4.3 or newer (on macOS: brew install bash)." >&2
  exit 1
fi

repo="$(git rev-parse --show-toplevel)"
cd "$repo" || exit 1

# The staged paths that will be in the commit, NUL-separated, so that a name with a space or a
# letter outside ASCII arrives as it is. A deleted file has nothing left to check.
staged=()
while IFS= read -r -d '' path; do staged+=("$path"); done < <(
  git -c core.quotepath=false diff --cached --name-only --diff-filter=ACMRT -z
)
[[ ${#staged[@]} -gt 0 ]] || exit 0

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. The commit waits: the staged checks run in containers." >&2
  exit 1
fi

top="$(mktemp -d)"
trap 'rm -rf "$top"' EXIT
tree="$top/tree"   # the whole staged tree: the files and the configuration they are checked with
only="$top/staged" # the staged files alone, for the secret scan
# Without the exported trees there is nothing to check: stop rather than pass on an empty one.
git checkout-index --all --prefix="$tree/" || exit 1
printf '%s\0' "${staged[@]}" | git checkout-index -z --stdin --prefix="$only/" || exit 1

image() { sed -n 's/^FROM //p' "$tree/tools/$1/Dockerfile"; }
tool() { docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp "$@"; }

shopt -s extglob
# The staged paths that match a pattern of bash, for example 'worker/*.@(ts|tsx)'.
matching() {
  local pattern="$1" path
  for path in "${staged[@]}"; do
    # shellcheck disable=SC2053 # the pattern is meant to match
    [[ "$path" == $pattern ]] && printf '%s\0' "$path"
  done
}
list() {
  local -n into="$1"
  into=()
  while IFS= read -r -d '' p; do into+=("$p"); done < <(matching "$2")
}

failed=()
check() {
  local name="$1"
  shift
  if ! "$@"; then
    failed+=("$name")
  fi
}

secrets() {
  tool -v "$only:/scan:ro" -v "$tree/.gitleaks.toml:/config.toml:ro" -w /scan "$(image gitleaks)" \
    dir . --config /config.toml --no-banner --no-color --redact --verbose
}

worker=() tsclient=() pyclient=() pytools=() scripts=() workflows=() contract=() rules=()
list worker 'worker/*.@(ts|tsx|mts|cts|js|mjs|cjs|jsx)'
list tsclient 'clients/typescript/*.@(ts|mts|cts|js|mjs|cjs)'
list pyclient 'clients/python/*.py'
list pytools '@(scripts|tests)/*.py'
list scripts '*.sh'
list workflows '.github/*'
list contract '@(openapi/*|redocly.yaml)'
list rules '@(tools/semgrep/*|.semgrepignore)'
# Documentation is not code, as in audit.sh.
code_scripts=()
for path in "${scripts[@]}"; do [[ "$path" == docs/* ]] || code_scripts+=("$path"); done
scripts=(${code_scripts[@]+"${code_scripts[@]}"})
# A shell script without the .sh ending names its shell on its first line.
shell_line='^#!.*[/ ](ba)?sh( |$)'
for path in "${staged[@]}"; do
  [[ "$path" == *.sh || "$path" == docs/* ]] && continue
  first=""
  [[ -f "$tree/$path" ]] && IFS= read -r first <"$tree/$path"
  [[ "$first" =~ $shell_line ]] && scripts+=("$path")
done

# ESLint finds its plugins, and the type-aware rules their types, in the hoisted node_modules.
eslint_in() {
  local dir="$1"
  shift
  local relative=("${@#"$dir"/}")
  (cd "$tree/$dir" && "$repo/node_modules/.bin/eslint" --no-warn-ignored -- "${relative[@]}")
}
eslint() {
  ln -s "$repo/node_modules" "$tree/node_modules"
  local status=0
  [[ ${#worker[@]} -eq 0 ]] || eslint_in worker "${worker[@]}" || status=1
  [[ ${#tsclient[@]} -eq 0 ]] || eslint_in clients/typescript "${tsclient[@]}" || status=1
  return "$status"
}

ruff_in() {
  local project="$1"
  shift
  local relative=("${@#"$project"/}")
  [[ "$project" == . ]] && relative=("$@")
  (cd "$tree/$project" && uv run --project "$repo/$project" --no-sync --quiet ruff check --force-exclude -- "${relative[@]}") &&
    (cd "$tree/$project" && uv run --project "$repo/$project" --no-sync --quiet ruff format --check --force-exclude -- "${relative[@]}")
}
ruff() {
  local status=0
  [[ ${#pyclient[@]} -eq 0 ]] || ruff_in clients/python "${pyclient[@]}" || status=1
  [[ ${#pytools[@]} -eq 0 ]] || ruff_in . "${pytools[@]}" || status=1
  return "$status"
}

redocly() { (cd "$tree" && "$repo/node_modules/.bin/redocly" lint openapi/kisa-v1.yaml); }
shellcheck() { tool -v "$tree:/src:ro" -w /src "$(image shellcheck)" -- "${scripts[@]}"; }
# The whole staged tree, as make audit scans it: the tree's .semgrepignore leaves out the tests,
# the documentation and the rules' own fixtures.
semgrep() {
  tool -v "$tree:/src:ro" -w /src -e SEMGREP_ENABLE_VERSION_CHECK=0 "$(image semgrep)" \
    semgrep scan --metrics=off --disable-version-check --quiet --error --config tools/semgrep/rules
}
# The rules' planted tests (make test-audit), when the rules change.
semgrep_tests() {
  tool -v "$tree/tools/semgrep/rules:/rules:ro" -w /rules "$(image semgrep)" \
    semgrep scan --test --metrics=off --disable-version-check /rules
}
# By name: the exported tree has no .git folder, through which actionlint would find them.
actionlint() {
  local files=()
  shopt -s nullglob
  files=("$tree"/.github/workflows/*.y*ml)
  shopt -u nullglob
  [[ ${#files[@]} -gt 0 ]] || return 0
  tool -v "$tree:/src:ro" -w /src "$(image actionlint)" -no-color -- "${files[@]#"$tree"/}"
}
zizmor() { tool -v "$tree:/src:ro" -w /src "$(image zizmor)" --offline --no-progress .github; }

code=$((${#worker[@]} + ${#tsclient[@]} + ${#pyclient[@]} + ${#pytools[@]}))
check gitleaks secrets
[[ $((${#worker[@]} + ${#tsclient[@]})) -eq 0 ]] || check eslint eslint
[[ $((${#pyclient[@]} + ${#pytools[@]})) -eq 0 ]] || check ruff ruff
[[ $((code + ${#rules[@]})) -eq 0 ]] || check semgrep semgrep
[[ ${#rules[@]} -eq 0 ]] || check semgrep-tests semgrep_tests
[[ ${#contract[@]} -eq 0 ]] || check redocly redocly
[[ ${#scripts[@]} -eq 0 ]] || check shellcheck shellcheck
if [[ ${#workflows[@]} -gt 0 ]]; then
  check actionlint actionlint
  check zizmor zizmor
fi

if [[ ${#failed[@]} -gt 0 ]]; then
  echo "Staged checks failed: ${failed[*]}. Fix the staged files and stage them again." >&2
  exit 1
fi
