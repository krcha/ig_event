#!/usr/bin/env python3
"""Host telemetry. Only numeric summaries and fixed status codes reach the admin UI."""
from datetime import datetime, timedelta
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import time
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo


ZONE = ZoneInfo("Europe/Belgrade")
STATE = Path("/var/lib/eventzeka-watch")
SUMMARY = STATE / "public" / "status.json"
USAGE = STATE / "usage"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read_api(url, token):
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=15) as response:
        return json.loads(response.read(4 * 1024**2))


def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=15).strip()


def container(role):
    return json.loads(command("docker", "inspect", "eventzeka-" + role))[0]


def environment(spec):
    return dict(x.split("=", 1) for x in spec["Config"]["Env"] if "=" in x)


def social_status(env, facebook, now):
    prefix = "EVENTZEKA_REELS_" if facebook else "EVENTZEKA_IG_"
    token = env.get(prefix + ("FB_ACCESS_TOKEN" if facebook else "ACCESS_TOKEN"))
    version = env.get(prefix + "GRAPH_VERSION", "")
    if not token or not re.fullmatch(r"v[0-9]+\.[0-9]+", version):
        return "unconfigured"
    host = "graph.facebook.com" if facebook else "graph.instagram.com"
    try:
        me = read_api("https://" + host + "/" + version + "/me?fields=id", token)
        if not me.get("id"):
            return "unknown"
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            return "reconnect"
        if error.code == 400 and json.loads(error.read(16384)).get("error", {}).get("code") == 190:
            return "reconnect"
        return "unknown"
    value = env.get(prefix + "TOKEN_EXPIRES_AT", "")
    if not value:
        return "valid_unknown_expiry"
    expiry = int(value) if value.isdigit() else datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    if expiry > 10**12:
        expiry /= 1000
    if expiry < now:
        return "check_expiry"
    return "expires_soon" if expiry - now < 7 * 86400 else "valid"


def apify_cost(env, day):
    seen = set()
    total, pending, finished = 0.0, 0, False
    for offset in range(0, 5000, 250):
        data = read_api("https://api.apify.com/v2/actor-runs?desc=true&limit=250&offset=" + str(offset),
                        env["APIFY_API_TOKEN"])["data"]
        for run in data["items"]:
            local = datetime.fromisoformat(run["startedAt"].replace("Z", "+00:00")).astimezone(ZONE)
            if local.date() < day:
                finished = True
                continue
            if local.date() != day or run["id"] in seen:
                continue
            seen.add(run["id"])
            cost = run.get("usageTotalUsd")
            if cost is None or run["status"] in ("READY", "RUNNING", "ABORTING", "TIMING-OUT"):
                pending += 1
            if cost is not None:
                if not math.isfinite(cost) or cost < 0:
                    raise ValueError("invalid run cost")
                total += cost
        if finished or offset + len(data["items"]) >= data["total"]:
            break
    else:
        raise ValueError("run list incomplete")
    return {"runs": len(seen), "pending": pending, "usd": round(total, 6)}


def usage(day, folder):
    path = folder / (day.isoformat() + ".jsonl")
    result = {"calls": 0, "input": 0, "output": 0, "missing": 0, "usd": 0.0}
    if not folder.is_dir():
        raise ValueError("usage volume missing")
    if not path.exists():
        return result
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 16 * 1024**2 or info.st_nlink != 1:
            raise ValueError("invalid metering file")
        for line in stream:
            result["calls"] += 1
            try:
                sample = json.loads(line)
                if sample["missing"]:
                    raise ValueError()
                values = [sample[k] for k in ("input", "output", "micros")]
                if not all(isinstance(v, (float, int)) and math.isfinite(v) and 0 <= v <= 1e10 for v in values):
                    raise ValueError()
                result["input"] += values[0]
                result["output"] += values[1]
                result["usd"] += values[2] / 1e6
            except (ValueError, KeyError, TypeError, OverflowError):
                result["missing"] += 1
    result["usd"] = round(result["usd"], 6)
    return result


def timer(name):
    unit = "ig-event-" + name
    properties = command("systemctl", "show", unit + ".timer", "-p", "UnitFileState,ActiveState,NextElapseUSecRealtime")
    props = dict(x.split("=", 1) for x in properties.splitlines())
    if props.get("UnitFileState") != "enabled" or props.get("ActiveState") != "active" or props.get("NextElapseUSecRealtime") in (None, "", "n/a"):
        return "timer_disabled"
    service = command("systemctl", "show", unit + ".service", "-p", "Result,MainPID,ExecMainStartTimestampMonotonic")
    props = dict(x.split("=", 1) for x in service.splitlines())
    if int(props["MainPID"]) > 0:
        elapsed = time.monotonic() - int(props["ExecMainStartTimestampMonotonic"]) / 1e6
        if elapsed > 3 * 3600:
            return "long_running"
        return "running"
    return "ok" if props["Result"] == "success" else "failed"


def check():
    now = int(time.time())
    day = datetime.fromtimestamp(now, ZONE).date()
    mem = {k: int(v) for k, v in re.findall(r"^(MemTotal|MemAvailable):\s+(\d+)", Path("/proc/meminfo").read_text(), re.M)}
    disk = shutil.disk_usage("/opt/eventzeka")
    result = {"checkedAt": now, "day": day.isoformat(), "disk": round(100 * disk.used / disk.total),
              "ram": round(100 * (1 - mem["MemAvailable"] / mem["MemTotal"])),
              "load": round(100 * os.getloadavg()[0] / (os.cpu_count() or 1))}
    def probe(name, fn):
        try:
            result[name] = fn()
        except Exception:
            result[name] = None
    def health(role):
        state = container(role)["State"]
        return bool(state["Running"] and state.get("Health", {}).get("Status", "healthy") == "healthy")
    for role in ("web", "social", "convex-backend", "automation", "proxy"):
        probe(role, lambda: health(role))
    for name in ("durable-daily", "following-discovery"):
        probe(name, lambda: timer(name))
    probe("drill", lambda: json.loads((STATE / "drill.json").read_text()))
    probe("openai", lambda: usage(day, USAGE))
    try:
        previous = json.loads(SUMMARY.read_text())
    except (OSError, ValueError):
        previous = {}
    if previous.get("day") == day and 0 <= now - previous.get("providersAt", 0) < 3600:
        for key in ("providersAt", "facebook", "instagram", "apify"):
            result[key] = previous.get(key)
    else:
        result["providersAt"] = now
        probe("apify", lambda: apify_cost(environment(container("web")), day))
        for name in ("facebook", "instagram"):
            probe(name, lambda: social_status(environment(container("automation")), name == "facebook", now))
    for path in USAGE.glob("????-??-??.jsonl"):
        if re.fullmatch(r"\d{4}-\d\d-\d\d\.jsonl", path.name) and path.stem < (day - timedelta(days=35)).isoformat():
            if stat.S_ISREG(path.lstat().st_mode):
                path.unlink(missing_ok=True)
    tmp = SUMMARY.with_suffix(".tmp")
    tmp.write_text(json.dumps(result, allow_nan=False))
    tmp.chmod(0o644)
    tmp.replace(SUMMARY)
    print("Monitor updated", day, "load", result["load"], "memory", result["ram"], "disk", result["disk"],
          "Instagram", result["instagram"], "Facebook", result["facebook"])


if __name__ == "__main__":
    os.umask(0o077)
    check()
