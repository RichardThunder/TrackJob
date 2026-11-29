#!/bin/sh
# Bundle a Docker image and the files needed to run it on a Mac with Ego.
set -eu
cd "$(dirname "$0")/../.."
docker compose -f docker/local/compose.yaml build
arch=$(docker image inspect trackjob-workflow:local --format '{{.Architecture}}')
dest="$PWD/.local/docker-release"
mkdir -p "$dest"
stage=$(mktemp -d "$dest/.package.XXXXXX")
trap 'rm -rf "$stage"' EXIT
bundle="$stage/TrackJob"
mkdir -p "$bundle/docker/local" "$bundle/local_runner"
cp docker/local/compose.yaml docker/local/start.sh docker/local/mac_bridge.py docker/local/runtime.py docker/local/README.md "$bundle/docker/local/"
cp local_runner/__init__.py local_runner/desktop.py local_runner/browser_actions.mjs local_runner/browser_operation.mjs local_runner/mail.py "$bundle/local_runner/"
cp docker/local/README.md "$bundle/README.md"
docker image save trackjob-workflow:local -o "$bundle/workflow-image.tar"
docker image inspect trackjob-workflow:local --format '{{.Id}}' > "$bundle/workflow-image.id"
COPYFILE_DISABLE=1 tar -czf "$stage/package.tar.gz" -C "$stage" TrackJob
mv "$stage/package.tar.gz" "$dest/trackjob-mac-$arch.tar.gz"
echo "$dest/trackjob-mac-$arch.tar.gz"
