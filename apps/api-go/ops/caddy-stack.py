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
# Vigara validates literal mount sources and excludes Compose configs. Materialize
# the same non-secret scripts inside each container before its normal command.
configs = stack.pop("configs")
for name in ("db", "backup"):
    service = services[name]
    config, = service.pop("configs")
    content = configs[config["source"]]["content"]
    target = config["target"]
    command = "exec docker-entrypoint.sh postgres"
    if name == "backup":
        command, = service["command"]
        command = command.replace(target, "/tmp/backup.sh")
        target = "/tmp/backup.sh"
    service["entrypoint"] = ["/bin/sh", "-ec"]
    service["command"] = [f"cat > {target} <<'NODEIRA_CONFIG'\n{content.rstrip()}\nNODEIRA_CONFIG\n{command}"]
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
        "source": str(data_root / ("db" if db else "exports")),
        "target": "/var/lib/postgresql/data" if db else "/output/exports",
        "read_only": name == "sync",
    }]
env = sync["environment"]
for key in ("NODEIRA_TLS_CA", "NODEIRA_TLS_CERT", "NODEIRA_TLS_KEY", "NODEIRA_LISTEN_TLS"):
    del env[key]
env["NODEIRA_DATABASE_URL"] = "postgres://nodeira_app:${NODEIRA_APP_PASSWORD:?}@db:5432/${NODEIRA_DATABASE_NAME:-nodeira}?sslmode=disable"
env["NODEIRA_PUBLIC_HOST"] = "${NODEIRA_PUBLIC_HOST:?Set the public DNS name}"
for key in ("NODEIRA_BOOTSTRAP_USER", "NODEIRA_BOOTSTRAP_PASSWORD", "NODEIRA_OIDC_ISSUER", "NODEIRA_OIDC_CLIENT_ID", "NODEIRA_OIDC_CLIENT_SECRET"):
    env[key] = "${" + key + ":-}"
sync["labels"] = {"caddy": env["NODEIRA_PUBLIC_HOST"], "caddy.reverse_proxy": "{{upstreams 3001}}"}
print(json.dumps(stack, indent=2))
