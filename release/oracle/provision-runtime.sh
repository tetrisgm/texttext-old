#!/usr/bin/env bash
# Prepare the private runtime on a clean Ubuntu ARM64 host before its first release.
set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

origin="${1:-}"
[[ $# == 1 && "$origin" =~ ^https://[a-z0-9]+([.-][a-z0-9]+)+$ ]] ||
  die "Usage: sudo bash provision-runtime.sh https://<public-hostname>"
[[ $EUID == 0 && $(uname -s) == Linux && $(uname -m) == aarch64 ]] ||
  die "Run as root on the replacement Linux ARM64 host."
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 && "$(getent passwd ubuntu | cut -d: -f6)" == /home/ubuntu ]] ||
  die "Ubuntu 24.04 and the existing ubuntu identity are required."

here=$(cd -- "$(dirname -- "$0")" && pwd)
root=/home/ubuntu/texttext
config=/etc/texttext
units=/etc/systemd/system
service_files=(texttext.service texttext-postgres.service texttext-backup.service texttext-backup.timer)
exec 9>/run/lock/texttext-provision-runtime.lock
flock -n 9 || die "A TextText host provisioning process is already running."

for path in "$root" "$config" "${service_files[@]/#/$units/}"; do
  [[ ! -e "$path" && ! -L "$path" ]] || die "Refusing to overwrite existing TextText state at $path."
done
for unit in "${service_files[@]}"; do
  [[ -f "$here/$unit" ]] || die "Missing service file $unit."
  if systemctl cat "$unit" >/dev/null 2>&1; then
    die "A TextText systemd unit already exists: $unit."
  fi
done
[[ -z "$(ss -H -lnt '( sport = :5433 or sport = :3400 )')" ]] ||
  die "TextText database or application port is already in use."

stage=$(mktemp -d /var/tmp/texttext-provision.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
chmod 0711 "$stage"
install -d -m 0700 "$stage/downloads"

# Use Ubuntu's signed APT metadata, with the server and client unpacked privately.
# Install library dependencies only, never PostgreSQL's system cluster or services.
apt-get update -qq
apt-get install -q -y --no-install-recommends libicu74 libllvm17t64 libpq5 libxslt1.1
(
  cd "$stage/downloads"
  apt-get download postgresql-16 postgresql-client-16
  install -d -m 0755 "$stage/postgres"
  for deb in ./*.deb; do dpkg-deb -x "$deb" "$stage/postgres"; done
)

node_version=22.23.3
node_checksum=a44aeb94849a299b22df10b9e622ec2f605c2183501bc40590705131de7c740f
if [[ -e /usr/bin/node || -L /usr/bin/node ]]; then
  [[ $(/usr/bin/node -p 'process.versions.node.split(".")[0]') == 22 ]] ||
    die "The existing /usr/bin/node must be Node 22."
else
  node_archive="node-v$node_version-linux-arm64.tar.xz"
  curl --fail --silent --show-error --max-time 120 --proto '=https' \
    "https://nodejs.org/dist/v$node_version/$node_archive" -o "$stage/downloads/$node_archive"
  (
    cd "$stage/downloads"
    printf '%s  %s\n' "$node_checksum" "$node_archive" | sha256sum --check --status
    tar --extract --xz --file "$node_archive" --strip-components=2 --wildcards '*/bin/node'
  )
fi

pg="$stage/postgres/usr/lib/postgresql/16/bin"
install -d -o ubuntu -g ubuntu -m 0700 "$stage/pgdata"
runuser -u ubuntu -- "$pg/initdb" --pgdata="$stage/pgdata" --data-checksums \
  --locale=C.UTF-8 --encoding=UTF8 --auth-local=peer --auth-host=scram-sha-256 --no-instructions
cat >> "$stage/pgdata/postgresql.conf" <<CONFIG
listen_addresses = '127.0.0.1'
port = 5433
unix_socket_directories = '$root/state/postgres-socket'
unix_socket_permissions = 0700
max_connections = 40
shared_buffers = 256MB
max_wal_size = 512MB
dynamic_shared_memory_type = mmap
CONFIG
cat > "$stage/pgdata/pg_hba.conf" <<'CONFIG'
local all ubuntu peer
host texttext texttext 127.0.0.1/32 scram-sha-256
host all texttext_restore 127.0.0.1/32 scram-sha-256
CONFIG

# Keep generated credentials in memory and protected files. The database setup
# receives credentials through stdin and never emits its statement diagnostics.
app_password=$(openssl rand -hex 32)
restore_password=$(openssl rand -hex 32)
auth_secret=$(openssl rand -hex 32)
if ! {
  printf "CREATE ROLE texttext LOGIN PASSWORD '%s';\n" "$app_password"
  printf "CREATE ROLE texttext_restore LOGIN CREATEDB PASSWORD '%s';\n" "$restore_password"
  printf '%s\n' 'CREATE DATABASE texttext OWNER texttext;'
} | runuser -u ubuntu -- "$pg/postgres" --single -D "$stage/pgdata" postgres >/dev/null 2>&1; then
  die "Could not initialize the replacement database roles and database."
fi
database_url="postgresql://texttext:$app_password@127.0.0.1:5433/texttext"
cat > "$stage/runtime.env" <<CONFIG
DATABASE_URL=$database_url
AUTH_SECRET=$auth_secret
AUTH_URL=$origin
AUTH_TRUST_HOST=true
TEXTTEXT_PRODUCT_ORIGIN=$origin
ROOT_DOMAIN=${origin#https://}
NEXT_PUBLIC_ROOT_DOMAIN=${origin#https://}
MEDIA_ORIGIN=$origin
TEXTTEXT_MEDIA_ROOT=$root/state/media
TEXTTEXT_VAULT_ROOT=$root/state/vault
PORT=3400
CONFIG
cat > "$stage/backup.env" <<CONFIG
DATABASE_URL=$database_url
TEXTTEXT_BACKUP_DIR=$root/backups
PG_DUMP=$root/postgres/usr/lib/postgresql/16/bin/pg_dump
PG_RESTORE=$root/postgres/usr/lib/postgresql/16/bin/pg_restore
CONFIG
printf 'DATABASE_URL=postgresql://texttext_restore:%s@127.0.0.1:5433/postgres\n' \
  "$restore_password" > "$stage/database-admin.env"

install -d -o ubuntu -g ubuntu -m 0755 "$root"
install -d -o ubuntu -g ubuntu -m 0700 "$root"/{backups,state,state/media,state/vault,state/postgres-socket}
mv -T "$stage/postgres" "$root/postgres"
mv -T "$stage/pgdata" "$root/state/postgres"
install -d -m 0755 "$config"
install -m 0600 "$stage/"{runtime,backup,database-admin}.env "$config/"
if [[ -f "$stage/downloads/node" ]]; then
  install -m 0755 "$stage/downloads/node" /usr/bin/node
fi
for unit in "${service_files[@]}"; do
  install -m 0644 "$here/$unit" "$units/$unit"
done
systemctl daemon-reload
systemctl start texttext-postgres.service
pg="$root/postgres/usr/lib/postgresql/16/bin"
for ((attempt = 0; attempt < 30; attempt++)); do
  if "$pg/pg_isready" --quiet --host=127.0.0.1 --port=5433; then break; fi
  sleep 1
done
[[ $(PGPASSWORD="$app_password" "$pg/psql" --no-psqlrc --no-password --tuples-only --no-align \
  --host=127.0.0.1 --port=5433 --username=texttext --dbname=texttext --command \
  "SELECT current_user || ':' || current_setting('data_checksums') || ':' || count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace") == texttext:on:0 ]] ||
  die "Replacement database verification failed."
[[ $(PGPASSWORD="$restore_password" "$pg/psql" --no-psqlrc --no-password --tuples-only --no-align \
  --host=127.0.0.1 --port=5433 --username=texttext_restore --dbname=postgres --command \
  "SELECT rolcreatedb AND NOT rolsuper FROM pg_roles WHERE rolname = current_user") == t ]] ||
  die "Scratch restore credential verification failed."
systemctl enable texttext-postgres.service
printf '%s\n' 'Private TextText runtime ready for first deployment. Application and backup timer await the deployed release.'
