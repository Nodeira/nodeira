#!/bin/bash
# Provision a private trust root and a separate remote bearer credential.
set -euo pipefail
umask 077
cd "${XDG_CONFIG_HOME:-$HOME/.config}/nodeira-pilot"
ip=$(tailscale ip -4 | head -1)
[[ $ip =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
if [[ -e remote.env || -e nodeira-device.json || -e ca.pem || -e sync.key || -e sync.pem ]]; then
  echo 'Remote credentials already exist. Move them aside before rotating.' >&2
  exit 1
fi
tmp=$(mktemp -d)
trap 'rm -f "$tmp/ca.key" "$tmp/server.csr" "$tmp/ext"; rmdir "$tmp"' EXIT
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1095 \
  -subj '/CN=Nodeira private CA' -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign' -keyout "$tmp/ca.key" -out ca.pem
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -subj '/CN=Nodeira sync' -keyout sync.key -out "$tmp/server.csr"
printf 'subjectAltName=IP:%s\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n' "$ip" > "$tmp/ext"
openssl x509 -req -days 730 -in "$tmp/server.csr" -CA ca.pem -CAkey "$tmp/ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -extfile "$tmp/ext" -out sync.pem
if [[ ${NODEIRA_INDIVIDUAL_DEVICES:-} == 1 ]]; then
  printf 'NODEIRA_LISTEN_TLS=%s:8443\n' "$ip" > remote.env
  exit 0
fi
python3 - "$ip" <<'PY'
import json,pathlib,secrets,sys
root=pathlib.Path.cwd()
host=sys.argv[1]+':8443'
token=secrets.token_hex(32)
(root/'remote.env').write_text(f'NODEIRA_LISTEN_TLS={host}\nNODEIRA_REMOTE_TOKEN={token}\nNODEIRA_TLS_CERT="{root}/sync.pem"\nNODEIRA_TLS_KEY="{root}/sync.key"\n')
(root/'nodeira-device.json').write_text(json.dumps(dict(url='https://'+host,token=token,ca=(root/'ca.pem').read_text())))
print('Private client configuration written to',root/'nodeira-device.json')
PY
