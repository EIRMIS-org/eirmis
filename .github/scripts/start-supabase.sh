#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

ports="$(
  awk '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
    /^[[:space:]]*\[[^]]+\][[:space:]]*$/ {
      enabled = 1
      next
    }
    /^[[:space:]]*enabled[[:space:]]*=/ {
      value = $0
      sub(/^[^=]*=[[:space:]]*/, "", value)
      gsub(/[[:space:]]/, "", value)
      enabled = (value == "true")
      next
    }
    /^[[:space:]]*port[[:space:]]*=/ && enabled {
      value = $0
      sub(/^[^=]*=[[:space:]]*/, "", value)
      sub(/[[:space:]]*#.*/, "", value)
      gsub(/[^0-9]/, "", value)
      if (value != "") print value
    }
  ' supabase/config.toml | sort -n -u
)"

if [[ -z "$ports" ]]; then
  echo "::error::No enabled Supabase service ports found in supabase/config.toml."
  exit 1
fi
mapfile -t supabase_ports <<< "$ports"

for attempt in 1 2 3; do
  echo "Attempt ${attempt}: starting Supabase stack..."
  docker ps -aq --filter "name=supabase" | xargs -r docker rm -f || true
  for port in "${supabase_ports[@]}"; do
    sudo fuser -k "${port}/tcp" 2>/dev/null || true
  done
  sleep 2
  if supabase start; then
    echo "Supabase started successfully on attempt ${attempt}."
    exit 0
  fi
  echo "::warning::supabase start failed on attempt ${attempt}, cleaning up and retrying..."
  supabase stop --no-backup || true
  sleep 5
done

echo "::error::supabase start failed after 3 attempts."
exit 1
