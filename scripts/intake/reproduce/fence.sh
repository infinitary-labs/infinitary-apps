#!/usr/bin/env bash
# Linux only: gives the agent an account of its own (USER_NAME) that reaches this machine and,
# through the allowlist proxy on PROXY_PORT, the hosts proxy.mjs names, and nothing else.
# The account has no sudo, so it cannot undo this, and the runner's own files stay out of its reach.
set -euo pipefail

: "${USER_NAME:?}" "${PROXY_PORT:?}"
sudo useradd --create-home --shell /bin/bash "$USER_NAME"
for table in iptables ip6tables; do
  # Names resolve at the proxy alone: the machine's own resolver would carry words out in a lookup.
  sudo "$table" -A OUTPUT -m owner --uid-owner "$USER_NAME" -p udp --dport 53 -j REJECT
  sudo "$table" -A OUTPUT -m owner --uid-owner "$USER_NAME" -p tcp --dport 53 -j REJECT
  sudo "$table" -A OUTPUT -m owner --uid-owner "$USER_NAME" -o lo -j ACCEPT
  sudo "$table" -A OUTPUT -m owner --uid-owner "$USER_NAME" -j REJECT
done
# Fails the job when the fence does not hold, before any agent starts.
if sudo -u "$USER_NAME" curl --silent --max-time 10 --output /dev/null https://example.com; then
  echo "::error::The agent's account reaches the internet past the proxy."
  exit 1
fi
