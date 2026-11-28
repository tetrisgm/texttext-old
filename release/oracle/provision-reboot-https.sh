#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
config=/etc/texttext/Caddyfile.reboot
binary=/usr/local/libexec/texttext-reboot-caddy
unit=/etc/systemd/system/texttext-reboot-https.service
service=${unit##*/}

sudo -n true
for destination in "$config" "$binary" "$unit"; do
	if sudo test -e "$destination" || sudo test -L "$destination"; then
		printf 'Refusing to overwrite %s\n' "$destination" >&2
		exit 1
	fi
done
if [[ -n $(ss -H -lnt 'sport = :443') ]]; then
	printf 'TCP port 443 already has a listener\n' >&2
	exit 1
fi

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
(
	cd "$work_dir"
	apt-get download caddy
	dpkg-deb --extract caddy_*.deb package
	package/usr/bin/caddy validate --config "$source_dir/Caddyfile.reboot" --adapter caddyfile
)

sudo mkdir -p -- /etc/texttext /usr/local/libexec
sudo install -m 0755 "$work_dir/package/usr/bin/caddy" "$binary"
sudo install -m 0644 "$source_dir/Caddyfile.reboot" "$config"
sudo install -m 0644 "$source_dir/$service" "$unit"
sudo systemd-analyze verify "$unit"
sudo systemctl daemon-reload
sudo systemctl start "$service"
