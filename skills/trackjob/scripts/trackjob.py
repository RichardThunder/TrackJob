#!/usr/bin/env python3
"""TrackJob REST client. Pass JSON on stdin or via --file."""

import argparse
import json
import os
import sys
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

ROUTES = {
    "report_scan": ("PUT", "scans/{scan_id}"),
    "upsert_jobs": ("POST", "jobs"),
    "search_jobs": ("GET", "jobs"),
    "record_application": ("POST", "applications"),
    "append_progress": ("POST", "applications/{application_id}/progress"),
    "get_application": ("GET", "applications/{application_id}"),
    "report_check_result": ("POST", "checks/{check_id}/result"),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=ROUTES)
    parser.add_argument("--file", type=argparse.FileType("r"), default=sys.stdin)
    args = parser.parse_args()
    payload = json.load(args.file)
    method, path = ROUTES[args.operation]
    for key in ("application_id", "check_id", "scan_id"):
        if "{" + key + "}" in path:
            path = path.format(**{key: quote(payload.pop(key), safe="")})
    base = os.environ["TRACKJOB_BASE_URL"].rstrip("/")
    if method == "GET" and payload:
        path += "?" + urlencode(payload)
    req = Request(
        base + "/api/v1/" + path,
        method=method,
        headers={
            "Authorization": "Bearer " + os.environ["TRACKJOB_TOKEN"],
            "Content-Type": "application/json",
        },
        data=None if method == "GET" else json.dumps(payload).encode(),
    )
    try:
        with urlopen(req, timeout=30) as response:
            result = json.load(response)
            print(json.dumps(result, ensure_ascii=False))
            return int(bool(result.get("errors")))
    except HTTPError as exc:
        print(f"HTTP {exc.code}: {exc.read().decode()}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
