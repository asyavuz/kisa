#!/usr/bin/env bash
# Prints the address of the SonarQube server: SONAR_HOST_URL from the environment, or else from
# the untracked .env at the root of the repository (see .env.example). https, or http only over
# loopback or Tailscale (scripts/sonar_transport.sh); the messages never name the address.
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
lower="$(printf '%s' "$url" | tr '[:upper:]' '[:lower:]')"
case "$lower" in
  https://*) ;;
  http://*)
    # Plain http carries the token, and the scanner engine and Java runtime the scan downloads,
    # unencrypted and to whoever answers. It is accepted only where the network itself protects
    # them: loopback, or Tailscale, whose WireGuard tunnel encrypts and authenticates. A LAN
    # address is refused: private ranges repeat from network to network, so on a café's Wi-Fi the
    # same address can be anyone's.
    host="${lower#http://}"
    host="${host%%/*}"
    host="${host##*@}"
    if [[ "$host" == \[* ]]; then host="${host%%]*}]"; else host="${host%%:*}"; fi
    if ! "$repo/scripts/sonar_transport.sh" "$host"; then
      echo "The SonarQube address uses plain http on a network that doesn't protect it: the token" >&2
      echo "and the scanner's downloads would go unencrypted to whatever answers at that address." >&2
      echo "Use https, or the server's Tailscale address (100.64.0.0/10 or a *.ts.net name) while" >&2
      echo "Tailscale is connected. Set SONAR_HOST_URL in .env (see .env.example)." >&2
      exit 1
    fi
    ;;
  *)
    echo "The SonarQube address must start with http:// or https://." >&2
    exit 1
    ;;
esac
printf '%s\n' "${url%/}"
