#!/usr/bin/env python3
"""Generate the single Compose document for Vigara without loading deployment secrets."""
import argparse
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--data-root", type=Path, default=Path("/mnt/data/nodeira-native"))
data_root = parser.parse_args().data_root
if not data_root.is_absolute() or ".." in data_root.parts or "$" in str(data_root):
    parser.error("Use a literal absolute data directory")
root = Path(__file__).resolve().parents[1]
stack = json.loads(subprocess.check_output([
    "docker", "compose", "--env-file", "/dev/null", "-f", "compose.vigara.yaml",
    "config", "--no-interpolate", "--no-normalize", "--format", "json"
], cwd=root))
services = stack["services"]
del services["identity"], stack["volumes"], services["db"]["ports"]
stack.pop("x-locked", None)
# Caddy installations generate downloads on demand in the Go service.
del services["backup"], services["export-directory"]
db = services["db"]
config, = db.pop("configs")
content = stack.pop("configs")[config["source"]]["content"]
target = config["target"]
db["entrypoint"] = ["/bin/sh", "-ec"]
db["command"] = [f"cat > {target} <<'NODEIRA_CONFIG'\n{content.rstrip()}\nNODEIRA_CONFIG\nexec docker-entrypoint.sh postgres"]
stack["networks"] = {"default": {"internal": True}, "web": {"external": True, "name": "web"}}
sync = services["sync"]
del sync["network_mode"], sync["depends_on"]["identity"]
sync["networks"] = ["default", "web"]
del sync["depends_on"]["export-directory"]
del sync["tmpfs"]
for name, service in services.items():
    service["container_name"] = "${NODEIRA_CONTAINER_PREFIX:-nodeira-native}-" + name
db["volumes"] = [{
    "type": "bind", "bind": {"create_host_path": True},
    "source": str(data_root / "db"), "target": "/var/lib/postgresql/data", "read_only": False,
}]
# Only anonymous, open files use this space. Nothing persists after a download.
stack["volumes"] = {"download-scratch": {}}
sync["volumes"] = ["download-scratch:/tmp"]
env = sync["environment"]

# Caddy defaults to device authentication and a probes-only loopback listener.
for key in ("NODEIRA_INDIVIDUAL_DEVICES", "NODEIRA_SYNC_TOKEN", "NODEIRA_LOCAL_ADDR"):
    del env[key]
for key in ("NODEIRA_TLS_CA", "NODEIRA_TLS_CERT", "NODEIRA_TLS_KEY", "NODEIRA_LISTEN_TLS"):
    del env[key]
env["NODEIRA_DATABASE_URL"] = "postgres://nodeira_app:${NODEIRA_APP_PASSWORD:?}@db:5432/${NODEIRA_DATABASE_NAME:-nodeira}?sslmode=disable"
env["NODEIRA_PUBLIC_HOST"] = "${NODEIRA_PUBLIC_HOST:?Set the public DNS name}"
for key in ("NODEIRA_NTFY_ORIGIN","NODEIRA_NTFY_KEY","NODEIRA_SETUP_TOKEN", "NODEIRA_OIDC_ISSUER", "NODEIRA_OIDC_CLIENT_ID", "NODEIRA_OIDC_CLIENT_SECRET"):
    env[key] = "${" + key + ":-}"
sync["labels"] = {"caddy": env["NODEIRA_PUBLIC_HOST"], "caddy.reverse_proxy": "{{upstreams 3001}}"}
print(json.dumps(stack, indent=2))
