#!/usr/bin/env python3
"""Verify an existing EventZeka archive without touching live volumes."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time


ROOT = Path("/opt/eventzeka/recovery")
REPORT = Path("/var/lib/eventzeka-watch/drill.json")
DB = "data/convex/db.sqlite3"
AUTOMATION = "data/automation/database.sqlite"
WORKFLOWS = "records/workflows.json"


def require(ok):
    if not ok:
        raise ValueError("Archive integrity or restore check failed")


def digest(stream, copy=None):
    sha = hashlib.sha256()
    while True:
        block = stream.read(1024 * 1024)
        if not block:
            return sha.hexdigest()
        sha.update(block)
        if copy:
            copy.write(block)


def read_archive(stream, target):
    expected = None
    files = {}
    for_restore = {DB, AUTOMATION, WORKFLOWS}
    with tarfile.open(fileobj=stream, mode="r|", bufsize=1024 * 1024) as archive:
        for item in archive:
            if not item.isfile():
                continue
            name = item.name.removeprefix("./")
            require(name not in files)
            content = archive.extractfile(item)
            if name == "MANIFEST.json":
                require(expected is None and item.size < 128 * 1024**2)
                expected = json.load(content)
                continue
            if name in for_restore:
                require(shutil.disk_usage(target).free > item.size + 8 * 1024**3)
                with (target / Path(name).name).open("xb") as out:
                    checksum = digest(content, out)
            else:
                checksum = digest(content)
            files[name] = [item.size, checksum]
    while stream.read(1024 * 1024):
        pass
    require(expected and for_restore.issubset(files))
    for name, meta in expected.items():
        if meta[0] == "file":
            require(files.get(name) == meta[1:3])
    for category in ("modules", "files"):
        require(any(name.startswith("data/convex/storage/" + category + "/") for name in files))
    return len(files)


def drill(archive, staging):
    check = Path(str(archive) + ".sha256")
    receipt = Path(str(archive) + ".receipt")
    for file in (archive, check, receipt):
        require(not file.is_symlink() and file.is_file() and file.stat().st_uid == os.getuid()
                and file.stat().st_mode & 0o077 == 0)
    expected, name = check.read_text().strip().split()
    require(name == archive.name and re.fullmatch("[0-9a-f]{64}", expected))
    require(expected in receipt.read_text())
    with archive.open("rb") as data:
        require(digest(data) == expected)
        data.seek(0)
        with tempfile.TemporaryDirectory(dir=staging, prefix="restore-") as temp:
            folder = Path(temp)
            with subprocess.Popen(["zstd", "-qdc"], stdin=data, stdout=subprocess.PIPE) as proc:
                try:
                    count = read_archive(proc.stdout, folder)
                finally:
                    proc.stdout.close()
                require(proc.wait() == 0)
            for path in (DB, AUTOMATION):
                url = (folder / Path(path).name).as_uri() + "?mode=ro&immutable=1"
                with contextlib.closing(sqlite3.connect(url, uri=True)) as db:
                    db.execute("PRAGMA trusted_schema=OFF")
                    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
                    if path == AUTOMATION:
                        workflows = json.loads((folder / Path(WORKFLOWS).name).read_bytes())
                        require(workflows and {x[0] for x in db.execute("SELECT id FROM workflow_entity")}
                                == {x["id"] for x in workflows})
                    else:
                        for table in ("documents", "indexes", "persistence_globals"):
                            require(db.execute("SELECT 1 FROM " + table + " LIMIT 1").fetchone())
    return {"files": count, "archiveAt": int(archive.stat().st_mtime), "bytes": archive.stat().st_size,
            "archiveSHA256": expected, "workflows": len(workflows)}


def main():
    os.umask(0o077)
    REPORT.parent.mkdir(mode=0o700, exist_ok=True)
    with open("/run/lock/eventzeka-backup.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        result = {"ok": False}
        try:
            files = [p for p in ROOT.glob("*/eventzeka-*-full.tar.zst") if not p.parent.is_symlink()]
            archive = max(files, key=lambda p: p.stat().st_mtime)
            result = {"ok": True, **drill(archive, REPORT.parent)}
        finally:
            result["checkedAt"] = int(time.time())
            tmp = REPORT.with_suffix(".tmp")
            tmp.write_text(json.dumps(result))
            tmp.replace(REPORT)
            print("Recovery drill", "passed" if result["ok"] else "failed", result.get("files", 0))


if __name__ == "__main__":
    main()
