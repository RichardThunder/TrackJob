#!/bin/sh
# Start the local SQLite deployment with access to the current Mac user session.
set -eu
cd "$(dirname "$0")"
umask 077
if ! grep -q '^TRACKJOB_UID=' .env 2>/dev/null; then
    printf '\nTRACKJOB_UID=%s\n' "$(id -u)" >> .env
fi
if ! grep -q '^TRACKJOB_GID=' .env 2>/dev/null; then
    printf 'TRACKJOB_GID=%s\n' "$(id -g)" >> .env
fi
state=../../.local/workflow-compose
previous=../../.local/workflow-dev
if [ ! -d "$state" ] && [ -f "$previous/server.db" ]; then
    if curl -fsS --max-time 2 http://127.0.0.1:18790/health >/dev/null 2>&1; then
        echo "请先退出本机工作流服务，再复制已有记录。" >&2
        exit 1
    fi
    python3 runtime.py import-native "$previous" "$state"
fi
python3 runtime.py init "$state"
python3 mac_bridge.py install
if [ -f ../../workflow-image.tar ]; then
    expected=$(cat ../../workflow-image.id)
    installed=$(docker image inspect trackjob-workflow:local --format '{{.Id}}' 2>/dev/null || true)
    if [ "$installed" != "$expected" ]; then
        docker load -i ../../workflow-image.tar
    fi
    exec docker compose up -d --no-build --wait
fi
exec docker compose up -d --build --wait
