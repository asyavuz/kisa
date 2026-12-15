#!/usr/bin/env bash
# Prints the address of the SonarQube server: SONAR_HOST_URL from the environment, or else from
# the untracked .env at the root of the repository (see .env.example). Only http or https; the
# messages never name the address.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
url="${SONAR_HOST_URL:-}"
if [[ -z "$url" && -f "$repo/.env" ]]; then
  url="$(sed -n 's/^SONAR_HOST_URL=//p' "$repo/.env" | tail -n 1)"
fi
if [[ -z "$url" ]]; then
  echo "SONAR_HOST_URL is not set. Put it in .env at the repository root (see .env.example)." >&2
  exit 1
fi
# curl would take a bare host for http.
case "$(printf '%s' "$url" | tr '[:upper:]' '[:lower:]')" in
  http://* | https://*) ;;
  *)
    echo "The SonarQube address must start with http:// or https://." >&2
    exit 1
    ;;
esac
printf '%s\n' "${url%/}"
