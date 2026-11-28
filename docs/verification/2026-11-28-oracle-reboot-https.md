# Oracle reboot HTTPS check

November 28, 2026. The fresh Linux ARM64 host `shared-products-arm` serves
[reboot.texttext.app](https://reboot.texttext.app) using the isolated TextText
systemd service. Porkbun and public DNS returned the host's IPv4 address,
`146.235.201.5`, for the new record. The existing apex record kept its prior
address. Let's Encrypt issued the hostname's certificate using TLS-ALPN on
TCP 443.

The provisioner downloads the signed Ubuntu ARM64 Caddy package and extracts
only its binary. Caddy runs under the existing `ubuntu` identity. The service
adds a tagged host firewall rule for TCP 443 when started and removes that rule
when stopped. No OCI network rule changes were needed.

| Check from the Mac | Result |
| --- | --- |
| Test hostname, normal TLS validation before backend startup | Certificate verification succeeded. The proxy returned HTTP 502 while port 3400 had no backend. |
| Apex and www SNI, with matching Host or forged test Host | TLS handshake rejected in all four cases, with no HTTP response. |
| Test SNI with the apex Host header | HTTP 421. |
| Service stop and enable/start | Tagged rule disappeared on stop and returned exactly once on start. The enabled service returned a trusted HTTPS response after restart. |

On the fresh host, stage `Caddyfile.reboot`, `texttext-reboot-https.service`,
and `provision-reboot-https.sh` together. Run the script as `ubuntu`. It
checks the destination files and TCP port before installing and starting the
service. After verifying TLS and host isolation from the Mac, enable
`texttext-reboot-https.service` in systemd. The isolated origin forwards
only to the loopback TextText backend on port 3400.
