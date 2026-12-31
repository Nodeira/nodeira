#!/usr/bin/env python3
"""Back up the Nodeira sync schema and rehearse a restore before rotating."""
import argparse
import datetime as dt
import fcntl
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import uuid

ARCHIVE = re.compile(r"nodeira-\d{8}T\d{6}Z-[a-f0-9]{12}")
CHECK = """
SELECT 1 WHERE EXISTS (SELECT FROM nodeira_pilot.feed)
AND NOT EXISTS (SELECT FROM nodeira_pilot.accounts a WHERE NOT EXISTS (SELECT FROM nodeira_pilot.feed f WHERE f.account_id=a.id))
AND NOT EXISTS (
 SELECT FROM nodeira_pilot.feed f
 WHERE f.cursor <> (SELECT coalesce(max(seq),0) FROM nodeira_pilot.versions v WHERE v.account_id=f.account_id)
)
AND NOT EXISTS (
 SELECT FROM nodeira_pilot.versions v
 WHERE NOT EXISTS (SELECT FROM nodeira_pilot.versions p WHERE p.account_id=v.account_id AND p.id=v.vault AND p.id=p.vault)
 OR (jsonb_typeof(convert_from(v.payload,'UTF8')::jsonb #> '{entry,file}')='object'
     AND NOT EXISTS (SELECT FROM nodeira_pilot.assets a WHERE a.account_id=v.account_id AND a.id=v.id))
);
"""
LEGACY_CHECK = """
SELECT server_id, cursor, (SELECT count(*) FROM nodeira_pilot.versions),
       (SELECT count(*) FROM nodeira_pilot.assets)
FROM nodeira_pilot.feed
WHERE cursor = (SELECT coalesce(max(seq), 0) FROM nodeira_pilot.versions)
AND NOT EXISTS (
 SELECT FROM nodeira_pilot.versions v
 WHERE NOT EXISTS (SELECT FROM nodeira_pilot.versions p WHERE p.id=v.vault AND p.id=p.vault)
 OR (jsonb_typeof(convert_from(v.payload,'UTF8')::jsonb #> '{entry,file}')='object'
     AND NOT EXISTS (SELECT FROM nodeira_pilot.assets a WHERE a.id=v.id))
);
"""


def pg(*args, **options):
    return subprocess.run(["docker", "exec", "-i", container, *args], check=True, **options)


def digest(stream):
    stream.seek(0)
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(chunk)
    stream.seek(0)
    return result.hexdigest()


def promote(db, expected, cursor):
    # Called only on the database just created by restore(). Never modify the
    # original cluster. Invalidate both active tokens and unredeemed invitations.
    sql = """
    WITH rotated AS (
        UPDATE nodeira_pilot.feed SET server_id=gen_random_uuid()
        WHERE EXISTS (SELECT FROM nodeira_pilot.feed WHERE coalesce(to_jsonb(feed)->>'account_id','00000000-0000-0000-0000-000000000001')='00000000-0000-0000-0000-000000000001' AND server_id=:'expected'::uuid AND cursor=:'cursor'::bigint)
        RETURNING server_id, to_jsonb(feed)->>'account_id' AS account
    ), revoked AS (
        UPDATE nodeira_pilot.devices SET revoked_at=now()
        WHERE revoked_at IS NULL AND EXISTS (SELECT FROM rotated)
        RETURNING id
    )
    SELECT server_id, (SELECT count(*) FROM revoked) FROM rotated WHERE account IS NULL OR account='00000000-0000-0000-0000-000000000001';
    """
    row = pg("psql", "-XAtq", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1",
             "-v", f"expected={expected}", "-v", f"cursor={cursor}",
             input=sql, text=True, stdout=subprocess.PIPE).stdout.strip()
    if not row:
        raise ValueError("Archive server or cursor does not match the recovery plan")
    identity, count = row.split("|")
    print(f"Revoked {count} restored credentials and invitations", file=sys.stderr)
    print(uuid.UUID(identity))


def restore(directory, target=None, expected=None, cursor=None):
    # Only remove databases this invocation created. Never overwrite a database.
    db = target or "verify_" + secrets.token_hex(12)
    with (directory / "sync.dump").open("rb") as stream:
        if digest(stream) != (directory / "sha256").read_text().strip():
            raise ValueError("Backup checksum mismatch")
        pg("createdb", "-U", user, "-T", "template0", "-O", owner, db)
        try:
            pg("pg_restore", "-U", user, "-d", db, "--no-owner", "--no-privileges",
               "--single-transaction", "--role", owner, stdin=stream)
            scoped = pg("psql", "-XAt", "-U", user, "-d", db, "-c",
                        "SELECT to_regclass('nodeira_pilot.accounts') IS NOT NULL",
                        stdout=subprocess.PIPE, text=True).stdout.strip() == "t"
            summary = pg("psql", "-XAt", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1",
                         "-c", CHECK if scoped else LEGACY_CHECK, stdout=subprocess.PIPE, text=True).stdout.strip()
            if not summary or "\n" in summary:
                raise ValueError("Invalid feed cursor, missing vault or missing attachment")
            print("Verified all restored feeds and attachments", file=sys.stderr)
            if expected is not None:
                promote(db, expected, cursor)
        except BaseException:
            pg("dropdb", "-U", user, db)
            raise
        if target is None:
            pg("dropdb", "-U", user, db)


def backup(root, keep):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if root.is_symlink() or root.stat().st_mode & 0o077 or root.stat().st_uid != os.getuid():
        raise ValueError("Use a private backup directory owned by the current user (0700)")
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        staging = Path(tempfile.mkdtemp(dir=root, prefix=".pending-"))
        try:
            with (staging / "sync.dump").open("w+b") as stream:
                pg("pg_dump", "-U", user, "-d", source, "-Fc", "-n", "nodeira_pilot",
                   "--no-owner", "--no-privileges", stdout=stream)
                os.fsync(stream.fileno())
                checksum = digest(stream)
            with (staging / "sha256").open("w") as out:
                out.write(checksum + "\n")
                out.flush()
                os.fsync(out.fileno())
            restore(staging)
            name = dt.datetime.now(dt.timezone.utc).strftime("nodeira-%Y%m%dT%H%M%SZ-")
            final = root / (name + secrets.token_hex(6))
            staging.rename(final)
        finally:
            if staging.exists():
                shutil.rmtree(staging)
        print(final)
        prior = [p for p in root.iterdir() if ARCHIVE.fullmatch(p.name) and p != final
                 and not p.is_symlink() and p.is_dir()]
        for old in sorted(prior, key=lambda p: p.stat().st_mtime_ns, reverse=True)[keep-1:]:
            if {p.name for p in old.iterdir()} == {"sync.dump", "sha256"}:
                shutil.rmtree(old)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["backup", "verify", "restore"])
    parser.add_argument("path", type=Path, help="backup root or specific archive directory")
    parser.add_argument("--new-database", help="unused name for a restored database")
    parser.add_argument("--keep", type=int, default=os.getenv("NODEIRA_KEEP", "14"))
    parser.add_argument("--promote-from", type=uuid.UUID, help="expected archived UUID for a new recovery feed")
    parser.add_argument("--at-cursor", type=int, help="expected cursor in the archive to promote")
    args = parser.parse_args()
    if args.promote_from is not None or args.at_cursor is not None:
        if args.command != "restore" or args.promote_from is None or args.at_cursor is None or args.at_cursor < 0:
            parser.error("Promotion needs restore, --promote-from and a nonnegative --at-cursor")
    container = os.getenv("NODEIRA_DB_CONTAINER", "")
    user = os.getenv("NODEIRA_DB_USER", "postgres")
    owner = os.getenv("NODEIRA_RESTORE_OWNER", user)
    source = os.getenv("NODEIRA_DB_NAME", "nodeira")
    if args.keep < 1 or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", container):
        parser.error("Invalid retention or container name")
    for value in [source, user, owner, args.new_database or source]:
        if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", value):
            parser.error("Expected a lowercase SQL identifier")
    if (args.command == "restore") != bool(args.new_database):
        parser.error("Only restore requires --new-database")
    try:
        if args.command == "backup":
            backup(args.path, args.keep)
        else:
            restore(args.path, args.new_database, args.promote_from, args.at_cursor)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"Recovery operation failed: {error}")
