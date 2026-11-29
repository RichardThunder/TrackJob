"""Read the two demo APIs from the host and optionally export their live contracts."""

import argparse
import json
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener


def session(port, login):
    opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))

    def fetch(path, body=None):
        req = Request(
            f"http://localhost:{port}{path}",
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json"},
        )
        with opener.open(req, timeout=10) as response:
            return json.load(response)

    fetch(login, {"username": "admin", "password": "admin"})
    return fetch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--schemas", type=Path, help="将两个实时 OpenAPI 契约写入指定目录"
    )
    args = parser.parse_args()
    web = session(18890, "/api/v1/session")
    vault = session(18891, "/local/v1/login")
    runs = web("/api/v1/workflow/runs")
    library = vault("/local/v1/library")
    summaries = []
    for run in runs:
        detail = web("/api/v1/workflow/runs/" + run["id"])
        summaries.append(
            {
                "company": run["company"],
                "state": run["state"],
                "note": detail["note"],
                "blocks": [
                    {"entry": b["entry"], **b["snapshot"]} for b in detail["blocks"]
                ],
            }
        )
    if args.schemas:
        args.schemas.mkdir(parents=True, exist_ok=True)
        for name, schema in [
            ("workbench", web("/openapi.json")),
            ("vault", vault("/local/v1/openapi.json")),
        ]:
            (args.schemas / f"{name}.openapi.json").write_text(
                json.dumps(schema, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
    print(
        json.dumps(
            {
                "runs": summaries,
                "materials": len(library["materials"]),
                "drafts": len(library["drafts"]),
                "versions": len(library["versions"]),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
