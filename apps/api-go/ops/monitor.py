#!/usr/bin/env python3
"""Host-side probe for the Vigara stack. Only aggregate status goes to stdout."""
import argparse
import http.client
import json
import ssl
import time
import re
import subprocess
import sys


def docker(*args):
    result = subprocess.run(["docker", *args], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=12, check=True)
    return result.stdout.decode(errors="replace").strip()


def inspect_service(project, service, report, problems):
    ids = docker("ps", "-q", "--filter", f"label=com.docker.compose.project={project}",
                 "--filter", f"label=com.docker.compose.service={service}").split()
    if len(ids) != 1:
        problems.append(f"{service}: expected one running container")
        return None
    cid = ids[0]
    health, restarts = docker("inspect", "-f", "{{.State.Health.Status}} {{.RestartCount}}", cid).split()
    report[service] = {"health": health, "restarts": int(restarts)}
    if health != "healthy":
        problems.append(f"{service}: unhealthy or starting")
    if int(restarts) >= 3:
        problems.append(f"{service}: repeated restarts")
    return cid


def disk(cid, path, key, report, problems):
    row = docker("exec", cid, "df", "-Pk", path).splitlines()[-1].split()
    available, used = int(row[3]) * 1024, int(row[4].rstrip("%"))
    report[key] = {"available_bytes": available, "used_percent": used}
    if available < 1024**3 or used >= 90:
        problems.append(f"{key}: low disk space")


def check_tls(cid, report, problems):
    try:
        status = json.loads(docker("exec", cid, "/nodeira-sync", "tls-check"))
        seconds = status["seconds_remaining"]
        if type(seconds) is not int:
            raise ValueError("invalid remaining lifetime")
        report["sync"]["tls_days_remaining"] = seconds // 86400
        if seconds <= 45 * 86400:
            problems.append("sync: TLS renewal due within 45 days")
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        problems.append("sync: TLS listener or identity check failed")


def check_caddy(host, report, problems):
    # Use the public route and normal platform trust, without a device token.
    conn = http.client.HTTPSConnection(host, timeout=8)
    try:
        conn.connect()
        expiry = ssl.cert_time_to_seconds(conn.sock.getpeercert()["notAfter"])
        seconds = int(expiry - time.time())
        report["sync"]["tls_days_remaining"] = seconds // 86400
        if seconds <= 10 * 86400:
            problems.append("sync: public TLS renewal due within 10 days")
        conn.request("GET", "/")
        response = conn.getresponse()
        if response.status != 200 or not re.fullmatch("[0-9a-f]{64}", response.getheader("X-Nodeira-Build", "")):
            problems.append("sync: unexpected public web response")
    except (http.client.HTTPException, OSError, ValueError, KeyError):
        problems.append("sync: public HTTPS check failed")
    finally:
        conn.close()


def monitor(project, *, local_only=False, public_host=None):
    problems = []
    report = {"project": project, "alerts": problems}
    services = ("sync", "db") if public_host else ("sync", "db", "backup")
    for service in services:
        try:
            cid = inspect_service(project, service, report, problems)
            if not cid:
                continue
            if service == "sync":
                docker("exec", cid, "/nodeira-sync", "healthcheck")
                if public_host:
                    check_caddy(public_host, report, problems)
                elif not local_only:
                    check_tls(cid, report, problems)
                lines = docker("logs", "--since", "10m", "--tail", "10000", cid)
                errors = sum('"level":"ERROR"' in line for line in lines.splitlines())
                report["sync"]["recent_errors"] = errors
                if errors:
                    problems.append("sync: recent error logs")
            elif service == "db":
                disk(cid, "/var/lib/postgresql/data", "postgres_volume", report, problems)
                report["db"]["cluster_bytes"] = int(docker(
                    "exec", cid, "psql", "-XAt", "-U", "postgres", "-d", "postgres",
                    "-c", "SELECT sum(pg_database_size(oid)) FROM pg_database"))
            else:
                disk(cid, "/output/exports", "exports", report, problems)
                disk(cid, "/tmp", "restore_workspace", report, problems)
                if not docker("exec", cid, "find", "/tmp/verified", "-maxdepth", "0", "-type", "f", "-mmin", "-480", "-print"):
                    problems.append("backup: last verified restore older than 8 hours")
                if not docker("exec", cid, "sh", "-ec",
                              'archive="/output/exports/$SOURCE_DB.tar"; '
                              'if test -s "$archive"; then find "$archive" -maxdepth 0 -type f -mmin -480 -print; fi'):
                    problems.append("backup: active archive missing, empty or older than 8 hours")
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            problems.append(f"{service}: probe failed")
    print(json.dumps(report, sort_keys=True))
    return int(bool(problems))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=str)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--public-host", help="verify Caddy HTTPS using this DNS name")
    mode.add_argument("--local-only", action="store_true", help="skip TLS only for loopback rehearsals")
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9][a-z0-9_-]*", args.project):
        parser.error("invalid compose project")
    if args.public_host is not None and not re.fullmatch(r"[a-z0-9.-]+", args.public_host):
        parser.error("expected a DNS name")
    sys.exit(monitor(args.project, local_only=args.local_only, public_host=args.public_host))
