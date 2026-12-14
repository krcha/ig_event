#!/usr/bin/env python3
"""Rotate only registered, unmodified EventZeka releases after verified cutover."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

from recovery_drill import REPORT, digest, require

ROOT = Path("/opt/eventzeka")
RECORDS = REPORT.parent / "releases"
WEEK = 7 * 86400


def tree_hash(root):
    require(root.is_dir() and not root.is_symlink() and root.resolve() == root)
    sha = hashlib.sha256()
    for f in sorted(root.rglob("*")):
        require(not f.is_symlink() and not f.is_mount())
        if f.is_dir():
            continue
        require(f.is_file() and f.stat().st_uid == os.getuid() and f.stat().st_nlink == 1)
        require(f.name not in (".env", ".env.local", ".env.production") and ".git" not in f.parts)
        with f.open("rb") as stream:
            sha.update(f.relative_to(root).as_posix().encode() + b"\0" + digest(stream).encode())
    return sha.hexdigest()


def docker(*args):
    return subprocess.check_output(["docker", *args], stderr=subprocess.DEVNULL, timeout=60, text=True)


def candidates(records, now, protected):
    ordered = sorted(records, key=lambda r: r["verifiedAt"], reverse=True)
    fallback = [r for r in ordered if r["image"] not in protected]
    return [r for r in fallback[2:] if now - r["verifiedAt"] > WEEK]


def location(sha):
    require(re.fullmatch("[a-f0-9]{40}", sha))
    return ROOT / "releases" / ("qa-" + sha[:12]), "eventzeka/app:" + sha + "-qa"


def image_id(tag, sha):
    image, = json.loads(docker("image", "inspect", tag))
    require(image["Config"]["Labels"]["org.opencontainers.image.revision"] == sha)
    require(image["RepoTags"] == [tag])
    return image["Id"]


def rotate(register, apply):
    now = int(time.time())
    RECORDS.mkdir(exist_ok=True, mode=0o700)
    live = json.loads(docker("inspect", "eventzeka-web", "eventzeka-social", "eventzeka-convex-backend"))
    require(all(c["State"]["Health"]["Status"] == "healthy" for c in live))
    manifest = (ROOT / "compose.json").read_text()
    if register:
        root, tag = location(register)
        image = image_id(tag, register)
        require(all(c["Image"] == image and c["Config"]["Image"] == tag for c in live[:2]))
        require(tag in manifest and (root / "source" / "Dockerfile").is_file())
        info = dict(sha=register, verifiedAt=now, image=image, digest=tree_hash(root))
        with (RECORDS / (register + ".json")).open("x") as f:
            json.dump(info, f)
        return
    receipt = json.loads(REPORT.read_text())
    require(receipt["ok"] and now - receipt["checkedAt"] < 8 * 86400 and now - receipt["archiveAt"] < WEEK)
    records = [json.loads(p.read_text()) for p in RECORDS.glob("*.json")]
    ids = docker("ps", "-aq").split()
    require(ids)
    containers = json.loads(docker("inspect", *ids))
    protected = {c["Image"] for c in containers}
    references = manifest + json.dumps(containers)
    require(len({r["image"] for r in records}) == len(records))
    for record in candidates(records, now, protected):
        sha = record["sha"]
        root, tag = location(sha)
        if str(root) in references or tag in references or sha in references:
            continue
        require(tree_hash(root) == record["digest"])
        require(image_id(tag, sha) == record["image"])
        print("Eligible release", sha[:12], "apply", apply)
        if apply:
            docker("image", "rm", tag)
            shutil.rmtree(root)
            (RECORDS / (sha + ".json")).rename(RECORDS / (sha + ".retired"))


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--register")
    group.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with contextlib.ExitStack() as stack:
        for name in ("eventzeka-backup", "eventzeka-reviewed-release", "eventzeka-karmakoma-release",
                     "ig-event-discover-following", "ig-event-durable-daily"):
            lock = stack.enter_context(open("/run/lock/" + name + ".lock", "a"))
            fcntl.flock(lock, fcntl.LOCK_NB | fcntl.LOCK_EX)
        rotate(args.register, args.apply)
