"""Exercise the full stack exclusively against the built-in loopback fixture."""

import json, os
from urllib.parse import urlsplit
from datetime import datetime, timezone, timedelta
import httpx
from .demo import prepare
from .storage import digest


def run():
    target = os.environ["TRACKJOB_FIXTURE_URL"]
    base = os.environ["TRACKJOB_BASE_URL"]
    if any(urlsplit(x).hostname != "127.0.0.1" for x in (target, base)):
        raise ValueError("演练仅支持本机仿真服务")
    data = prepare(target)
    http = httpx.Client(base_url=base + "/api/v1")
    r = http.post(
        "/session",
        json={
            "username": os.getenv("TRACKJOB_USERNAME", "admin"),
            "password": os.environ["TRACKJOB_PASSWORD"],
        },
    )
    r.raise_for_status()
    job = next(j for j in http.get("/jobs").json()["items"] if j["url"] == data["url"])
    grant = http.post(
        "/workflow/grants",
        json={
            "account": data["account"],
            "job_ids": [job["id"]],
            "mode": "selected",
            "channels": ["web"],
            "limit": 1,
            "expires": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
            "idempotency_key": digest(job["id"]),
        },
    )
    grant.raise_for_status()
    q = http.post(
        "/workflow/runs",
        json={
            "grant_id": grant.json()["id"],
            "account_ref": data["account"],
            "profile_version": data["profile"],
            "material_ids": [data["material"]],
            "channel": "web",
            "job_id": job["id"],
            "idempotency_key": "sample-" + job["id"],
        },
    )
    q.raise_for_status()
    # Claim only the synthetic run. Other queues in the workspace belong to the user.
    from . import client
    from .worker import process

    run = client.server(
        "POST", "/workflow/claims", {"channels": ["web"], "run_id": q.json()["id"]}
    )
    if not run:
        import time

        for _ in range(180):
            row = http.get("/workflow/runs/" + q.json()["id"]).json()
            if row["state"] == "verified":
                print(
                    json.dumps(
                        {
                            "run": row["id"],
                            "state": "verified",
                            "id": row["application_id"],
                        }
                    )
                )
                return
            if row["state"] in {"closed", "needs_user"}:
                raise RuntimeError(row.get("note"))
            time.sleep(1)
        raise RuntimeError("示例任务未能在本次演练内核实")
    result = process(run, json.loads(open(data["target_file"]).read())[data["url"]])
    print(json.dumps({"run": run["id"], **result}, ensure_ascii=False))
    if result.get("state") != "verified":
        raise SystemExit(1)


if __name__ == "__main__":
    run()
