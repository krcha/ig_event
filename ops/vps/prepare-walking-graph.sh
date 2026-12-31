#!/usr/bin/env bash
# Stage a dated Serbia pedestrian graph. Never switch the running router.
set -euo pipefail
umask 027
datecode=$1
[[ $datecode =~ ^[0-9]{6}$ ]] || { echo "Expected Geofabrik date YYMMDD" >&2; exit 2; }
base=/opt/eventzeka/data/walking
target="$base/serbia-$datecode"
image=$(awk '$1 == "image:" {print $2}' "$(dirname "$0")/../../docker-compose.walking.yml")
[[ $image == ghcr.io/project-osrm/osrm-backend@sha256:* ]]
mkdir -p "$base"
cd "$base"
test ! -e "$target"
test "$(df -k --output=avail . | tail -1)" -gt 12000000
test "$(awk '/MemAvailable/{print $2}' /proc/meminfo)" -gt 4950000
work=$(mktemp -d "$base/.build-$datecode-XXXXXX")
echo "Build logs and temporary data in $work"
cd "$work"
mkdir stage
url="https://download.geofabrik.de/europe/serbia/serbia-$datecode.osm.pbf"
curl --proto '=https' -fsSL --retry 2 "$url" -o stage/serbia.osm.pbf
curl --proto '=https' -fsSL --retry 2 "$url.md5" |
  awk '{print $1 "  stage/serbia.osm.pbf"}' | md5sum -c -
sha256sum stage/serbia.osm.pbf >extract.sha256

prepare() {
  docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --memory=3840m --memory-swap=3840m --cpus=1.6 --pids-limit=128 -v "$PWD/stage:/data" "$image" "$@"
}
# Exclude ferries. A walking itinerary must stay on foot.
prepare sh -ec 'test "$(grep -c "local data = {" /opt/foot.lua)" = 1; sed "/local data = {/i\  if way:get_value_by_key(\x27route\x27) == \x27ferry\x27 then return end" /opt/foot.lua >/opt/walk-only.lua; grep -q "ferry.*then.*return.*end" /opt/walk-only.lua; exec osrm-extract -t 2 -p /opt/walk-only.lua /data/serbia.osm.pbf' >extract.log 2>&1
tail -3 extract.log;date -Is
prepare osrm-partition -t 2 /data/serbia.osrm >partition.log 2>&1
prepare osrm-customize -t 2 /data/serbia.osrm >customize.log 2>&1
tail -3 customize.log;du -sh stage;date -Is
test -s stage/serbia.osrm.partition;test -s stage/serbia.osrm.cell_metrics
touch stage/ready
rm stage/serbia.osm.pbf
chmod 755 stage
chmod 644 stage/serbia.osrm*
mv -T stage "$target"
echo "Ready at $target. The live graph has not changed."
