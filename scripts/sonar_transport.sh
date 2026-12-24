#!/usr/bin/env bash
# Succeeds if plain http to HOST (scripts/sonar_address.sh) is protected by the network itself:
#   - loopback: localhost, 127.0.0.0/8 or [::1];
#   - Tailscale: an address in 100.64.0.0/10, or a *.ts.net name that resolves to one, that the
#     tailscale command knows as a peer, while it is running, and whose route leaves through the
#     interface that holds this machine's own Tailscale address. The range alone proves nothing:
#     it is shared CGNAT space, which any network may hand out and answer for. Without the
#     tailscale command, nothing in it is accepted.
# Anything else fails, a private LAN address included. Prints nothing; never names HOST.
set -euo pipefail

host="${1:?usage: scripts/sonar_transport.sh HOST}"
host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
host="${host%.}"

tailnet_ipv4() { [[ "$1" =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; }

resolve_ipv4() {
  if command -v getent >/dev/null 2>&1; then
    getent ahostsv4 "$1" 2>/dev/null | awk 'NR == 1 { print $1 }'
  elif command -v dscacheutil >/dev/null 2>&1; then
    dscacheutil -q host -a name "$1" 2>/dev/null | awk '/^ip_address:/ { print $2; exit }'
  fi
}

# The interface the route to an address leaves by.
route_interface() {
  if command -v ip >/dev/null 2>&1; then
    ip route get "$1" 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n 1
  else
    route -n get "$1" 2>/dev/null | awk '/interface:/ { print $2 }'
  fi
}

# Tailscale is connected. In JSON, a quote inside a name is escaped, so no peer's name can match.
tailscale_running() {
  local status
  status="$(tailscale status --json 2>/dev/null)" || return 1
  grep -Eq '"BackendState": *"Running"' <<<"$status"
}

# An address is that of a machine on this tailnet.
tailscale_peer() { [[ "$(tailscale ip -4 "$1" 2>/dev/null)" == "$1" ]]; }

# An interface holds exactly this machine's own Tailscale address, not just one of the same range.
interface_on_tailnet() {
  local own addrs
  own="$(tailscale ip -4 2>/dev/null)" || return 1
  tailnet_ipv4 "$own" || return 1
  if command -v ip >/dev/null 2>&1; then addrs="$(ip -4 addr show dev "$1" 2>/dev/null)"; else addrs="$(ifconfig "$1" 2>/dev/null)"; fi
  grep -Eq "inet ${own//./\\.}[/ ]" <<<"$addrs"
}

case "$host" in
  localhost | "[::1]") exit 0 ;;
esac
[[ "$host" =~ ^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] && exit 0

if [[ "$host" == *.ts.net ]]; then
  address="$(resolve_ipv4 "$host")"
elif tailnet_ipv4 "$host"; then
  address="$host"
else
  exit 1
fi
[[ -n "$address" ]] && tailnet_ipv4 "$address" || exit 1
command -v tailscale >/dev/null 2>&1 && tailscale_running && tailscale_peer "$address" || exit 1
interface="$(route_interface "$address")"
[[ -n "$interface" ]] && interface_on_tailnet "$interface"
