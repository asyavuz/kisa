#!/usr/bin/env bash
# Makes a release: sets every part to the version, dates the changelog's Unreleased section,
# checks everything, commits "Release X.Y.Z" and tags it vX.Y.Z (annotated). Pushes nothing.
# If a step fails, the files it changed are put back as they were.
#   scripts/release.sh 0.2.0      (make release VERSION=0.2.0)
set -euo pipefail
repo="$(git rev-parse --show-toplevel)"
cd "$repo"

# Whether X.Y.Z version $1 is higher than X.Y.Z version $2.
higher() {
  local a b i
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    if ((a[i] != b[i])); then
      ((a[i] > b[i]))
      return
    fi
  done
  return 1
}

version="${1:-}"
# X.Y.Z only: the Python client's version can't carry a SemVer pre-release (scripts/version.py).
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Give the new version, X.Y.Z such as 0.2.0: make release VERSION=0.2.0" >&2
  exit 2
fi
if [[ "$(git rev-parse --abbrev-ref HEAD)" != "main" ]]; then
  echo "Releases are made on main." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "Commit or stash your changes first: the release commit holds only the release." >&2
  exit 1
fi
if git rev-parse -q --verify "refs/tags/v$version" >/dev/null; then
  echo "The tag v$version exists already." >&2
  exit 1
fi
last="$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1 || true)"
if [[ -n "$last" ]] && ! higher "$version" "${last#v}"; then
  echo "$version is not higher than the last release, ${last#v}." >&2
  exit 1
fi
# Not behind main's upstream, when it has one.
if git rev-parse -q --verify '@{upstream}' >/dev/null 2>&1; then
  git fetch -q
  if ! git merge-base --is-ancestor '@{upstream}' HEAD; then
    echo "main is behind its upstream: pull first." >&2
    exit 1
  fi
fi
# The Unreleased section must say what the release brings: an entry, not only headings.
notes="$(awk '/^## \[Unreleased\]/{on=1; next} /^## \[/{on=0} on && NF && !/^#/' CHANGELOG.md)"
if [[ -z "$notes" ]]; then
  echo "CHANGELOG.md says nothing under [Unreleased]: describe the release there first." >&2
  exit 1
fi

# The files the release changes. The commit holds these and nothing else, and they are put back
# if a step fails, so that the release can simply be run again.
changed=(CHANGELOG.md)
restore() {
  git checkout -q HEAD -- "${changed[@]}"
  rm -f CHANGELOG.md.new
  echo "The release failed: the versions and the changelog are as they were." >&2
}
trap restore EXIT

uv run --locked --quiet python scripts/version.py "$version" >/dev/null
while IFS= read -r -d '' file; do
  [[ "$file" == CHANGELOG.md ]] || changed+=("$file")
done < <(git diff --name-only -z)
today="$(date -u +%Y-%m-%d)"
awk -v v="$version" -v d="$today" \
  '/^## \[Unreleased\]/ && !done {print; print ""; print "## [" v "] - " d; done=1; next} {print}' \
  CHANGELOG.md >CHANGELOG.md.new && mv CHANGELOG.md.new CHANGELOG.md

make --no-print-directory check
git add -- "${changed[@]}"
git commit -q -m "Release $version"
trap - EXIT
git tag -a "v$version" -m "Kısa $version"
echo "Released $version: commit $(git rev-parse --short HEAD), tag v$version."
echo "Nothing is pushed. When you're ready: git push origin main v$version"
