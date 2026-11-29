#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -x .local/workflow-venv/bin/python ]; then
  uv venv --python 3.13 .local/workflow-venv
  uv pip install --python .local/workflow-venv/bin/python -r local_runner/requirements.txt
fi
if [ ! -x frontend/node_modules/.bin/vite ]; then
  npm --prefix frontend ci
fi
if [ "${1:-}" = serve ] || [ ! -f frontend/dist/profile.html ]; then
  npm --prefix frontend run build
fi
if [ "${1:-}" = serve ] && [ "${TRACKJOB_DEV_BROWSER:-preview}" = preview ]; then
  if [ ! -x packages/preview-sdk/node_modules/.bin/playwright ]; then
    npm --prefix packages/preview-sdk ci
  fi
  chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  if [ -z "${TRACKJOB_PREVIEW_CHROMIUM:-}" ]; then
    if [ -x "$chrome" ]; then
      export TRACKJOB_PREVIEW_CHROMIUM="$chrome"
    else
      packages/preview-sdk/node_modules/.bin/playwright install --only-shell chromium
    fi
  fi
fi
exec .local/workflow-venv/bin/python scripts/workflow-dev.py "$@"
