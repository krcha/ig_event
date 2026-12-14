from datetime import date
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
from unittest.mock import patch

from recovery_drill import DB, AUTOMATION, WORKFLOWS, read_archive
from retire_releases import candidates, WEEK
from runtime_watch import usage, apify_cost, social_status


def main(path):
    sample = usage(date.fromisoformat(path.stem), path.parent)
    assert sample["calls"] == 1 and sample["usd"] == 0.000139
    env = {"APIFY_API_TOKEN": "fixture", "EVENTZEKA_IG_ACCESS_TOKEN": "fixture",
           "EVENTZEKA_IG_GRAPH_VERSION": "v25.0", "EVENTZEKA_IG_TOKEN_EXPIRES_AT": "1000"}
    run = {"id": "A", "startedAt": "2026-12-13T23:30:00Z", "usageTotalUsd": 0.1, "status": "SUCCEEDED"}
    rows = [run, run, {**run, "id": "B", "startedAt": "2026-12-13T22:59:59Z"}]
    with patch("runtime_watch.read_api", return_value={"data": {"items": rows, "total": 3}}):
        assert apify_cost(env, date(2026, 12, 14)) == {"runs": 1, "pending": 0, "usd": 0.1}
    with patch("runtime_watch.read_api", return_value={"id": "ok"}):
        assert social_status(env, False, 1) == "expires_soon"
        assert social_status(env, False, 2000) == "check_expiry"
        assert social_status(env, True, 1) == "unconfigured"
    records = [{"verifiedAt": i, "image": str(i)} for i in range(5)]
    assert candidates(records, WEEK + 10, {"0", "4"}) == records[1:2]
    assert candidates(records, WEEK, set()) == []
    for corrupt in (False, True):
        with tempfile.TemporaryDirectory() as root:
            stream = io.BytesIO()
            with tarfile.open(fileobj=stream, mode="w") as archive:
                def add(name, content):
                    info = tarfile.TarInfo(name)
                    info.size = len(content)
                    archive.addfile(info, io.BytesIO(content))
                rows = {}
                for name in [DB, AUTOMATION, WORKFLOWS, "data/convex/storage/files/1", "data/convex/storage/modules/1"]:
                    add(name, b"test")
                    rows[name] = ["file", 4, hashlib.sha256(b"test").hexdigest()]
                if corrupt:
                    rows[DB][2] = "incorrect"
                add("MANIFEST.json", json.dumps(rows).encode())
            stream.seek(0)
            try:
                read_archive(stream, Path(root))
            except ValueError:
                assert corrupt
            else:
                assert not corrupt


if __name__ == "__main__":
    main(Path(sys.argv[1]))
