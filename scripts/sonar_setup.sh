#!/usr/bin/env bash
# Prepare a SonarQube server for Kısa's scans. Safe to run again.
#
# This script only configures the server, and it stores nothing: it starts no container, sets no
# password and makes no token. It creates the project "kisa", the quality gate "Kisa" and the rule
# profiles "Kisa", and gives the project that gate and those profiles. It changes no default of the
# server and no other project.
#
# The address comes from SONAR_HOST_URL, in the environment or in the untracked .env at the root
# (see .env.example). The token of an administrator, one who may create projects and administer
# quality gates and profiles, is read from stdin (hidden at a terminal) and kept in memory only:
#   make sonar-setup
#   security find-generic-password -a "$USER" -s <your admin token item> -w | make sonar-setup
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
url="$("$here/sonar_address.sh")"
project="kisa"
gate="Kisa"
profile="Kisa"

if [[ -t 0 ]]; then printf 'Token of a SonarQube administrator (not stored): ' >&2; fi
IFS= read -rs admin_token || true
if [[ -t 0 ]]; then echo >&2; fi
if [[ -z "${admin_token:-}" ]]; then
  echo "No administrator token on stdin. Nothing was changed." >&2
  exit 1
fi

api() { # api METHOD PATH [curl args...]; the token reaches curl through a file descriptor only
  local method="$1" path="$2"
  shift 2
  curl -fsS --noproxy '*' --max-time 30 --config <(printf 'user = "%s:"\n' "$admin_token") \
    -X "$method" "$url$path" "$@"
}

# grep reads a string, not a pipe: with pipefail, grep -q ending early could fail the curl before it.
if ! grep -q '"valid":true' <<<"$(api GET /api/authentication/validate)"; then
  echo "SonarQube refused the token. Nothing was changed." >&2
  exit 1
fi

if ! grep -q "\"key\":\"$project\"" <<<"$(api GET "/api/projects/search?projects=$project")"; then
  api POST /api/projects/create --data-urlencode "project=$project" --data-urlencode "name=Kısa" >/dev/null
  echo "SonarQube: project $project created."
fi

# Conditions on overall code, because the pre-commit scan has no pull request to compare with.
if ! api GET "/api/qualitygates/show?name=$gate" >/dev/null 2>&1; then
  api POST /api/qualitygates/create --data-urlencode "name=$gate" >/dev/null
  add_condition() { # metric operator threshold
    api POST /api/qualitygates/create_condition --data-urlencode "gateName=$gate" \
      --data-urlencode "metric=$1" --data-urlencode "op=$2" --data-urlencode "error=$3" >/dev/null
  }
  add_condition reliability_rating GT 1       # no bug of any severity
  add_condition security_rating GT 1          # no vulnerability
  add_condition sqale_rating GT 1             # maintainability A
  add_condition violations GT 0               # no open issue at all
  add_condition duplicated_lines_density GT 3 # at most 3% duplicated lines
  # SonarQube also adds its "clean as you code" conditions to every new gate: on new code, no
  # issue, at most 3% duplication, at least 80% coverage and every security hotspot reviewed.
  echo "SonarQube: quality gate $gate created."
fi
api POST /api/qualitygates/select --data-urlencode "gateName=$gate" --data-urlencode "projectKey=$project" >/dev/null

# "Sonar way comprehensive" for every language of the project, through a profile of Kısa's own that
# inherits it, so that SonarQube's updates to it still arrive. A rule is waived only in
# sonar-project.properties, with the reason, after the owner has agreed.
# The parent is set only when it isn't already, so that the script can run again.
parent_of() {
  python3 -c 'import json, sys
found = [p for p in json.load(sys.stdin)["profiles"] if p["name"] == sys.argv[1]]
print(found[0].get("parentName", "") if found else "-")' "$1"
}
for language in ts js py docker; do
  parent="$(api GET "/api/qualityprofiles/search?language=$language" | parent_of "$profile")"
  if [[ "$parent" == - ]]; then
    api POST /api/qualityprofiles/create --data-urlencode "language=$language" \
      --data-urlencode "name=$profile" >/dev/null
    echo "SonarQube: rule profile $profile created for $language."
  fi
  if [[ "$parent" != "Sonar way comprehensive" ]]; then
    api POST /api/qualityprofiles/change_parent --data-urlencode "language=$language" \
      --data-urlencode "qualityProfile=$profile" \
      --data-urlencode "parentQualityProfile=Sonar way comprehensive" >/dev/null
  fi
  api POST /api/qualityprofiles/add_project --data-urlencode "language=$language" \
    --data-urlencode "qualityProfile=$profile" --data-urlencode "project=$project" >/dev/null
done

# The user of the scan token (SONAR_TOKEN) may browse the project and read its code, so that a
# failed gate can list its issues. Scanning alone needs only the global "Execute Analysis".
if [[ -n "${SONAR_TOKEN:-}" ]]; then
  scanner="$(curl -fsS --noproxy '*' --max-time 30 --config <(printf 'user = "%s:"\n' "$SONAR_TOKEN") \
    "$url/api/users/current" | sed -n 's/.*"login":"\([^"]*\)".*/\1/p')"
  if [[ -n "$scanner" ]]; then
    for permission in user codeviewer; do
      api POST /api/permissions/add_user --data-urlencode "login=$scanner" \
        --data-urlencode "permission=$permission" --data-urlencode "projectKey=$project" >/dev/null
    done
    echo "SonarQube: the scan token's user may browse $project."
  fi
fi

echo "SonarQube is ready for Kısa: project $project, gate $gate and profiles $profile."
