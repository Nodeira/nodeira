#!/usr/bin/env python3
"""Generate the single Compose document for Vigara without loading deployment secrets."""
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
stack = json.loads(subprocess.check_output([
    "docker", "compose", "--env-file", "/dev/null", "-f", "compose.vigara.yaml",
    "config", "--no-interpolate", "--no-normalize", "--format", "json"
], cwd=root))
services = stack["services"]
del services["identity"], stack["volumes"], services["db"]["ports"]
stack.pop("x-locked", None)
stack["networks"] = {"default": {"internal": True}, "web": {"external": True, "name": "web"}}
sync = services["sync"]
del sync["network_mode"], sync["depends_on"]["identity"]
sync["networks"] = ["default", "web"]
# Keep the live database out of the archive reader and writer mounts.
for name, service in services.items():
    service["container_name"] = "${NODEIRA_CONTAINER_PREFIX:-nodeira-native}-" + name
    db = name == "db"
    service["volumes"] = [{
        "type": "bind", "bind": {"create_host_path": True},
        "source": "${NODEIRA_DATA_ROOT:-/mnt/data/nodeira-native}/" + ("db" if db else "exports"),
        "target": "/var/lib/postgresql/data" if db else "/output/exports",
        "read_only": name == "sync",
    }]
env = sync["environment"]
for key in ("NODEIRA_TLS_CA", "NODEIRA_TLS_CERT", "NODEIRA_TLS_KEY", "NODEIRA_LISTEN_TLS"):
    del env[key]
env["NODEIRA_DATABASE_URL"] = "postgres://nodeira_app:${NODEIRA_APP_PASSWORD:?}@db:5432/${NODEIRA_DATABASE_NAME:-nodeira}?sslmode=disable"
env["NODEIRA_PUBLIC_HOST"] = "${NODEIRA_PUBLIC_HOST:?Set the public DNS name}"
sync["labels"] = {"caddy": env["NODEIRA_PUBLIC_HOST"], "caddy.reverse_proxy": "{{upstreams 3001}}"}
print(json.dumps(stack, indent=2))
