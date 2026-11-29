#!/bin/sh
# Start the installed development runtime using private project configuration.
set -eu
cd "$(dirname "$0")/.."
set -a
. ./.env
set +a
if [ "${1:-web}" = web ] && [ -n "${TRACKJOB_LOCAL_PG_CTL:-}" ]; then
  if ! "$TRACKJOB_LOCAL_PG_CTL" -D .local/postgres status >/dev/null; then
    "$TRACKJOB_LOCAL_PG_CTL" -D .local/postgres -l .local/postgres.log \
      -o "-h 127.0.0.1 -p ${TRACKJOB_LOCAL_PG_PORT:?} -k $PWD/.local/pgsocket" start
  fi
fi
case "${1:-web}" in
  web) exec .local/venv/bin/uvicorn backend.app:app --host 127.0.0.1 --port "${TRACKJOB_PORT:-8789}" ;;
  worker) exec .local/venv/bin/python -m backend.worker ;;
  *) echo 'Usage: run-local.sh [web|worker]' >&2; exit 2 ;;
esac
