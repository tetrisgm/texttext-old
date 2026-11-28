#!/usr/bin/env bash
# Fill in the hostname settings on an already provisioned Oracle runtime.
set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 0 && $EUID == 0 ]] || die "Usage: sudo bash sync-runtime-root-domain.sh"

config=/etc/texttext/runtime.env
exec 9>/run/lock/texttext-provision-runtime.lock
flock -n 9 || die "A TextText host provisioning process is already running."
[[ -f "$config" && ! -L "$config" && $(stat -c '%u:%g:%a' "$config") == 0:0:600 ]] ||
  die "TextText runtime configuration must be a root-owned regular file with mode 0600."

# Read only non-secret hostname settings, without sourcing the environment.
setting() {
  awk -v key="$1" '
    $0 ~ "^[[:space:]]*" key "[[:space:]]*=" {
      if ($0 !~ "^" key "=" || found++) exit 1
      print substr($0, length(key) + 2)
    }
  ' "$config"
}
origin=$(setting AUTH_URL) || die "AUTH_URL configuration is ambiguous."
[[ "$origin" =~ ^https://[a-z0-9]+([.-][a-z0-9]+)+$ ]] ||
  die "AUTH_URL must specify the HTTPS hostname."
domain=${origin#https://}

missing=()
for key in ROOT_DOMAIN NEXT_PUBLIC_ROOT_DOMAIN; do
  value=$(setting "$key") || die "$key configuration is ambiguous."
  if [[ -z "$value" ]]; then
    if awk -v key="$key" '$0 == key "=" { found = 1 } END { exit !found }' "$config"; then
      die "$key is present but empty. Review it before syncing."
    fi
    missing+=("$key=$domain")
  elif [[ "$value" != "$domain" ]]; then
    die "$key does not match AUTH_URL. Review it before syncing."
  fi
done
if (( ${#missing[@]} == 0 )); then
  printf '%s\n' 'Runtime hostname settings already match AUTH_URL.'
  exit 0
fi

tmp=$(mktemp /etc/texttext/.runtime-env.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
cat -- "$config" > "$tmp"
printf '\n' >> "$tmp"
printf '%s\n' "${missing[@]}" >> "$tmp"
chown root:root "$tmp"
chmod 0600 "$tmp"
mv -T -- "$tmp" "$config"
printf '%s\n' 'Runtime hostname settings now match AUTH_URL.'
