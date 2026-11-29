"""The unified local product uses its existing operator session and preserves stage history."""

import os
import subprocess
import sys
from pathlib import Path


def test_operator_console(tmp_path):
    root = Path(__file__).resolve().parents[1]
    env = {
        **os.environ,
        "PYTHONPATH": str(root),
        "DATABASE_URL": "sqlite:///" + str(tmp_path / "jobs.db"),
        "TRACKJOB_VAULT": str(tmp_path / "vault"),
        "TRACKJOB_USERNAME": "admin",
        "TRACKJOB_PASSWORD": "test",
        "TRACKJOB_EMBED_VAULT": "1",
        "TRACKJOB_SOURCE_SCHEDULER": "0",
        "TRACKJOB_DEVICE_TOKEN": "dev-token",
    }
    subprocess.run(
        [sys.executable, str(Path(__file__).resolve())], env=env, cwd=root, check=True
    )


def scenario():
    import json
    from unittest.mock import patch
    from uuid import uuid4
    from fastapi.testclient import TestClient
    from backend.app import app
    from local_runner import watch_sources as watch
    from local_runner import client

    with TestClient(app) as w:

        def api(method, path, **kwargs):
            r = w.request(method, "/api/v1" + path, **kwargs)
            r.raise_for_status()
            return r.json()

        for path in ("/library/library", "/sources", "/scans"):
            assert w.get("/api/v1" + path).status_code in (401, 403)
        api("POST", "/session", json={"username": "admin", "password": "test"})
        assert api("GET", "/library/library")["versions"] == []
        assert (
            w.get(
                "/api/v1/library/library", headers={"Authorization": "Bearer dev-token"}
            ).status_code
            == 401
        )
        owner = {"Authorization": "Bearer dev-token"}

        def send(method, path, body=None, **kw):
            return api(method, path, json=body, headers=owner)

        scan = "/scans/" + str(uuid4())
        snap = {
            "revision": 1,
            "state": "running",
            "source": "test",
            "stage": "读取",
            "total": 3,
        }
        send("PUT", scan, snap)
        send("PUT", scan, snap)
        assert (
            w.put(
                "/api/v1" + scan, json={**snap, "stage": "different"}, headers=owner
            ).status_code
            == 409
        )
        api("POST", scan + "/stop")
        assert send("PUT", scan, {**snap, "revision": 2, "processed": 1})[
            "stop_requested"
        ]
        send("PUT", scan, {**snap, "revision": 3, "processed": 1, "state": "stopped"})
        api("POST", scan + "/review")
        assert api("GET", "/scans")[0]["reviewed"]
        hist = {
            "kind": "history",
            "text": json.dumps(
                [
                    {
                        "company": "示例",
                        "title": "Engineer",
                        "status": "submitted",
                        "applied_at": "2026-02-01",
                        "evidence": "官网显示已提交",
                    }
                ]
            ),
        }
        batch = api("POST", "/imports/preview", json=hist)
        for _ in range(2):
            assert (
                len(
                    api(
                        "POST",
                        "/imports/" + batch["id"] + "/commit",
                        json={"indices": [0]},
                    )["items"]
                )
                == 1
            )
        apps = api("GET", "/applications")["items"]
        assert (
            len(apps) == 1
            and len(apps[0]["events"]) == 1
            and apps[0]["applied_at"] is None
        )
        assert (
            apps[0]["official_day"]
            == apps[0]["events"][0]["evidence"]["official_date"]
            == "2026-02-01"
        )
        unknown = api(
            "POST",
            "/imports/preview",
            json={
                "kind": "history",
                "text": '[{"company":"示例","title":"X","status":"submitted"}]',
            },
        )
        assert unknown["rows"][0]["status"] == "unknown"
        with patch(
            "local_runner.intake.ask",
            return_value={"rows": [{"company": "不存在", "title": "工程师"}]},
        ):
            forged = api(
                "POST",
                "/imports/preview",
                json={"kind": "jobs", "text": "某公司招聘工程师"},
            )
            assert forged["errors"] and not forged["rows"]
        assert (
            w.post(
                "/api/v1/sources",
                json={
                    "name": "bad",
                    "kind": "file",
                    "target": "../bad.json",
                    "minutes": 1,
                },
            ).status_code
            == 422
        )
        api(
            "POST",
            "/sources/files",
            files={
                "file": (
                    "watch.json",
                    b'[{"company":"Demo","title":"Role","external_id":"123"}]',
                )
            },
        )
        row = api(
            "POST",
            "/sources",
            json={"name": "file", "kind": "file", "target": "watch.json", "minutes": 1},
        )
        with patch.object(client, "server", send):
            for expected in ("changed", "unchanged"):
                api("POST", "/sources/" + row["id"] + "/action", json={"action": "now"})
                watch.run_watch(api("GET", "/sources")[0])
                assert api("GET", "/scans")[0][expected] == 1
        assert len(api("GET", "/jobs")["items"]) == 2
        api("DELETE", "/session")
        assert w.get("/api/v1/library/library").status_code == 401


if __name__ == "__main__":
    scenario()
