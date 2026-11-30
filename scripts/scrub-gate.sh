#!/usr/bin/env bash
#
# Scrub gate for the public OSS repo.
#
# Fails if any token reserved for non-OSS variants slips into the public
# repository. Generic ClickHouse / Postgres / Docker (the OSS self-host scale
# tier) are ALLOWED — only the specific reserved tokens below are forbidden.
#
# One exemption (ADR 0055): the marketing site's single waitlist link may name
# the hosted app's host in `oss/apps/web/src/cloud.ts`. That file is still
# checked for every other forbidden token, and every other file is still
# checked for the host.
#
# Run locally: bash scripts/scrub-gate.sh
set -euo pipefail

# Forbidden tokens (extended regex, case-insensitive).
PATTERN='@uptimizr/(hosted-api|hosted-web|scale-store|tenancy|auth)|hosted/apps|hosted/packages|HOSTED_API|app\.uptimizr\.com|multi-tenant saas'

matches=$(grep -rEnI -i \
  --exclude-dir=node_modules \
  --exclude-dir=.git \
  --exclude-dir=dist \
  --exclude-dir=build \
  --exclude-dir=.next \
  --exclude-dir=.turbo \
  --exclude-dir=.astro \
  --exclude=pnpm-lock.yaml \
  --exclude=scrub-gate.sh \
  "$PATTERN" . || true)

# ADR 0055: drop a match from the exempt file when the host is its only
# forbidden token. Lowercasing first keeps this portable (no sed `I` flag).
ALLOWED_FILE='./oss/apps/web/src/cloud.ts'
ALLOWED_TOKEN='app\.uptimizr\.com'
if [ -n "$matches" ]; then
  matches=$(printf '%s\n' "$matches" | while IFS= read -r line; do
    if [ "${line#"$ALLOWED_FILE":}" != "$line" ] &&
      ! printf '%s' "$line" | tr '[:upper:]' '[:lower:]' | sed -E "s/$ALLOWED_TOKEN//g" | grep -Eqi "$PATTERN"; then
      continue
    fi
    printf '%s\n' "$line"
  done)
fi

if [ -n "$matches" ]; then
  echo "ERROR: scrub gate FAILED — forbidden tokens found:"
  echo "$matches"
  exit 1
fi

echo "OK: scrub gate passed — no forbidden tokens found."
