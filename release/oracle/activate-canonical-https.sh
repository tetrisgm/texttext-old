#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
binary=/usr/local/libexec/texttext-reboot-caddy
config=/etc/texttext/Caddyfile.canonical
service=texttext-reboot-https.service
override_dir="/etc/systemd/system/$service.d"
override="$override_dir/canonical.conf"

if [[ ${1:-} != --activate || $# != 1 ]]; then
	printf 'Use --activate after configuring the runtime for https://texttext.app\n' >&2
	exit 2
fi
sudo -n true
sudo test -x "$binary"
sudo test -f /etc/texttext/Caddyfile.reboot
sudo systemctl is-active --quiet "$service"
origin=$(sudo /usr/bin/node --env-file=/etc/texttext/runtime.env \
	-p 'new URL(process.env.AUTH_URL || process.env.TEXTTEXT_PRODUCT_ORIGIN).origin')
if [[ $origin != https://texttext.app ]]; then
	printf 'TextText runtime origin is not https://texttext.app\n' >&2
	exit 1
fi

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
cat > "$work_dir/canonical.conf" <<EOF_OVERRIDE
[Unit]
Description=TextText HTTPS and certificate renewal

[Service]
ExecStart=
ExecStart=$binary run --config $config --adapter caddyfile
EOF_OVERRIDE

check_destination() {
	local source=$1 destination=$2
	if sudo test -L "$destination" || { sudo test -e "$destination" && ! sudo cmp -s "$source" "$destination"; }; then
		printf 'Refusing to overwrite %s\n' "$destination" >&2
		exit 1
	fi
}

check_destination "$source_dir/Caddyfile.canonical" "$config"
check_destination "$work_dir/canonical.conf" "$override"
"$binary" validate --config "$source_dir/Caddyfile.canonical" --adapter caddyfile

sudo mkdir -p -- "$override_dir"
sudo test -f "$config" || sudo install -m 0644 "$source_dir/Caddyfile.canonical" "$config"
sudo test -f "$override" || sudo install -m 0644 "$work_dir/canonical.conf" "$override"
sudo systemd-analyze verify "$service"
sudo systemctl daemon-reload
sudo systemctl restart "$service"
