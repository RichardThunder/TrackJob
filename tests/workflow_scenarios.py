"""Boundary tests using two FastAPI clients, real DB transactions and an isolated local vault."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import io, json, os
from pathlib import Path
import pymupdf
from docx import Document
from fastapi.testclient import TestClient
from sqlalchemy import inspect, update
from backend.models import Base, engine, Session, Token, now
from backend import service

# Start from a real v1 schema and a pre-existing application, then let migration adopt it.
assert not inspect(engine).get_table_names(), (
    "test requires an empty disposable database"
)
Base.metadata.create_all(engine)
original = service.upsert_jobs(
    [{"company": "历史公司", "title": "旧岗位", "external_id": "legacy"}]
)["items"][0]
legacy = service.record_application(
    original["id"], status="submitted", evidence={"content": "历史回执"}
)
from backend.app import app
from backend.migrate import upgrade
from backend.workflow_models import runs
from local_runner.local_api import app as local_app
from local_runner import profile, client, sources
from local_runner.storage import items, root
from local_runner.worker import process
from local_runner.export import export
from local_runner.demo import prepare
from unittest.mock import patch
from httpx import HTTPStatusError


def main():
    with TestClient(app) as web, TestClient(local_app) as local:
        upgrade()
        assert service.get_application(legacy["id"])["status"] == "submitted"
        for app_client, sign_in, sign_out, protected, password in [
            (web, "/api/v1/session", "/api/v1/session", "/api/v1/jobs", "test-login"),
            (
                local,
                "/local/v1/login",
                "/local/v1/logout",
                "/local/v1/library",
                "local-test",
            ),
        ]:
            valid = {"username": "演练账号", "password": password}
            for invalid in (
                {"password": password},
                {**valid, "username": "其他账号"},
                {**valid, "password": "错误"},
            ):
                assert app_client.post(sign_in, json=invalid).status_code == 401
            assert app_client.get(protected).status_code == 401
            app_client.post(sign_in, json=valid).raise_for_status()
            cookie = app_client.cookies.get(
                "vault" if app_client is local else "trackjob_session"
            )
            assert app_client.get(protected).status_code == 200
            app_client.delete(sign_out).raise_for_status()
            assert app_client.get(protected).status_code == 401
            name = "vault" if app_client is local else "trackjob_session"
            assert (
                app_client.get(
                    protected, headers={"Cookie": f"{name}={cookie}"}
                ).status_code
                == 401
            )

        web.post(
            "/api/v1/session", json={"username": "演练账号", "password": "test-login"}
        ).raise_for_status()

        def call(method, path, body=None, device=True):
            r = web.request(
                method,
                "/api/v1" + path,
                json=body,
                headers={"Authorization": "Bearer isolated-device"} if device else {},
            )
            r.raise_for_status()
            return None if r.status_code == 204 else r.json()

        def admin(method, path, b=None):
            return call(method, path, b, False)

        def reject(code, fn):
            try:
                fn()
            except HTTPStatusError as e:
                assert e.response.status_code == code, (e.response.text, code)
            else:
                raise AssertionError("expected rejection")

        assert local.get("/local/v1/library").status_code == 401
        local.post(
            "/local/v1/login", json={"username": "演练账号", "password": "local-test"}
        ).raise_for_status()
        assert (
            local.post(
                "/local/v1/sync", headers={"Origin": "https://example.invalid"}
            ).status_code
            == 403
        )

        def upload(name, raw):
            r = local.post("/local/v1/materials", files={"file": (name, raw)})
            r.raise_for_status()
            return r.json()

        pdf = pymupdf.open()
        pdf.new_page().insert_text((20, 40), "School: Demo College")
        raw = pdf.tobytes()
        d = upload("demo.pdf", raw)
        assert d["facts"][0]["value"] == "Demo College" and d["facts"][0][
            "source_ref"
        ].endswith("#p1")
        assert upload("again.pdf", raw)["id"] == d["id"]
        doc = Document()
        doc.add_table(1, 2).cell(0, 0).text = "Name"
        doc.tables[0].cell(0, 1).text = "Someone"
        buf = io.BytesIO()
        doc.save(buf)
        assert upload("demo.docx", buf.getvalue())["facts"][0]["value"] == "Someone"
        scan = pymupdf.open()
        page = scan.new_page()
        page.insert_image(
            page.rect, pixmap=pdf[0].get_pixmap(matrix=pymupdf.Matrix(2, 2))
        )
        assert "Demo" in upload("scan.pdf", scan.tobytes())["spans"]["p1"]
        d = upload(
            "profile.json",
            json.dumps(
                {
                    "教育经历": [{"结束时间": "2025-06"}],
                    "申请专用偏好": [{"出勤": "五天"}],
                }
            ).encode(),
        )
        assert (
            d["facts"][0]["precision"] == "month" and d["facts"][1]["scope"] == "review"
        )
        d = local.patch(
            "/local/v1/drafts/" + d["id"],
            json={
                "revision": d["revision"],
                "changes": [
                    {
                        "path": "教育经历[0].结束时间",
                        "value": "2025-07",
                        "scope": "global",
                    }
                ],
            },
        ).json()
        from local_runner.blocks import groups

        d = profile.edit(
            d["id"],
            d["revision"],
            [
                {"path": "申请答案.出勤", "value": "五天", "scope": "job-a"},
                {"path": "申请答案.出勤", "value": "四天", "scope": "global"},
            ],
        )
        assert groups(d["facts"], "申请答案", "job-a")["0"]["出勤"] == "五天"
        assert groups(d["facts"], "申请答案", "job-b")["0"]["出勤"] == "四天"
        version = profile.publish(d["id"], [])
        changed = upload(
            "new.json", json.dumps({"教育经历": [{"结束时间": "2025-08"}]}).encode()
        )
        assert (
            changed["conflicts"]
            and items("versions")[version]["facts"][0]["value"] == "2025-07"
        )
        with patch.object(client, "server", call):
            sample = prepare("http://127.0.0.1:18792")
            target = json.loads(Path(sample["target_file"]).read_text())[sample["url"]]
        profile_id = sample["profile"]
        mat = sample["material"]
        job = next(
            j for j in admin("GET", "/jobs")["items"] if j["url"] == sample["url"]
        )
        snap = next(
            p for p in root().glob("demo-*.json") if p.name != "demo-targets.json"
        )
        with patch.object(client, "server", call):
            assert sources.import_source(snap, profile_id)["unchanged"] == 1
            changed_row = json.loads(snap.read_text())
            changed_row["description"] += "，维护 SQL 服务"
            snap.write_text(json.dumps(changed_row))
            assert sources.import_source(snap, profile_id)["changed"] == 1
        target_check = local.put("/local/v1/targets", json=target)
        target_check.raise_for_status()
        assert local.get("/local/v1/targets").json()[0]["url"] == sample["url"]

        def policy(mode="selected", channel="web", job=job):
            b = {
                "mode": mode,
                "job_ids": [job["id"]],
                "account": "演练账号",
                "channels": [channel],
                "limit": 1,
                "expires": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                "idempotency_key": os.urandom(8).hex(),
            }
            return admin("POST", "/workflow/grants", b)["id"]

        def enqueue(g, j=job, channel="web", key=None):
            return admin(
                "POST",
                "/workflow/runs",
                {
                    "job_id": j["id"],
                    "account_ref": "演练账号",
                    "profile_version": profile_id,
                    "material_ids": [mat],
                    "channel": channel,
                    "grant_id": g,
                    "idempotency_key": key or os.urandom(8).hex(),
                },
            )

        reject(409, lambda: enqueue(policy("search")))
        no = policy()
        admin("POST", "/workflow/grants/" + no + "/revoke")
        reject(409, lambda: enqueue(no))
        g = policy()
        reject(409, lambda: enqueue(g, channel="email"))
        with ThreadPoolExecutor(2) as pool:
            created = list(pool.map(lambda _: enqueue(g), range(2)))
        rid = created[0]["id"]
        assert created[1]["id"] == rid

        def claim(id=rid):
            return call("POST", "/workflow/claims", {"run_id": id})

        run = claim()
        assert claim() is None
        old = run["epoch"]
        sibling = call(
            "POST",
            "/workflow/source-jobs",
            {
                "company": job["company"],
                "title": "测试工程师",
                "url": job["url"] + "-qa",
                "url_is_detail": True,
                "source": "fixture",
                "external_id": "qa",
            },
        )
        sibling_grant = policy(job=sibling)
        sibling_id = enqueue(sibling_grant, sibling)["id"]
        assert claim(sibling_id) is None
        call(
            "POST",
            "/workflow/runs/" + rid + "/pause",
            {"lease_epoch": old, "reason": "待登录", "workspace": "77"},
        )
        assert claim(sibling_id) is None
        admin("POST", "/workflow/runs/" + rid + "/resume")
        assert claim(sibling_id) is None
        run = claim()
        old = run["epoch"]
        admin("POST", "/workflow/grants/" + sibling_grant + "/revoke")

        class Form:
            space = 77
            entries = []
            current = None
            uploaded = False
            receipt = False
            clicks = 0
            batches = []

            def __init__(self, *args):
                pass

            def call(self, op, **kw):
                if op == "open":
                    return
                if op == "write":
                    for a in kw["actions"]:
                        if a["kind"] == "file":
                            Form.uploaded = True
                        else:
                            Form.current[a["selector"]] = a["value"]
                    Form.batches.append(kw["actions"])

            def wait(self, *args):
                pass

            def click(self, sel):
                if sel == "#add":
                    Form.current = {}
                if sel == "#save":
                    Form.entries.append(dict(Form.current))
                    Form.current = None
                if sel == "#submit":
                    Form.clicks += 1
                    Form.receipt = True

            def read(self, root=None, **selectors):
                if root:
                    if Form.current is None:
                        return {"missing": True}
                    return {
                        "controls": [
                            {
                                "label": key,
                                "kind": "input",
                                "type": "text",
                                "disabled": False,
                                "required": True,
                                "selector": s,
                                "value": Form.current.get(s, ""),
                                "error": "",
                            }
                            for s, key in target["blocks"][0]["fields"].items()
                        ]
                    }
                values = {
                    "#account": ["演练账号"],
                    "#title": [job["title"]],
                    "#preview": [job["title"]],
                    "#files .file": ["sample-cv.pdf"] if Form.uploaded else [],
                    ".saved": [" · ".join(x.values()) for x in Form.entries],
                    ".receipt": [job["title"] + " 已投递 2026-11-25"]
                    if Form.receipt
                    else [],
                }
                return {
                    "url": sample["url"],
                    "values": {k: values.get(v, []) for k, v in selectors.items()},
                }

        target["blocks"][0]["dependencies"] = {}

        class Crash(BaseException):
            pass

        def after_save(method, path, b):
            if "/blocks/" in path and len(Form.entries) == 2:
                raise Crash()
            return call(method, path, b)

        try:
            process(run, target, after_save, Form)
        except Crash:
            pass
        assert (
            len(Form.entries) == 2
            and len(admin("GET", "/workflow/runs/" + rid)["blocks"]) == 1
        )

        def expire(id):
            with Session.begin() as db:
                db.execute(
                    update(runs)
                    .where(runs.c.id == id)
                    .values(lease=now() - timedelta(seconds=3))
                )

        expire(rid)
        run = claim()
        reject(
            409,
            lambda: call(
                "POST", "/workflow/runs/" + rid + "/renew", {"lease_epoch": old}
            ),
        )

        def after_submit(method, path, b):
            if path.endswith("/result"):
                raise Crash()
            return call(method, path, b)

        try:
            process(run, target, after_submit, Form)
        except Crash:
            pass
        assert (
            Form.clicks == 1
            and len(Form.entries) == 2
            and Form.batches[-1]
            and len(Form.batches[-1]) == 4
        )
        expire(rid)
        run = claim()
        assert run["operation"] == "verify_only"
        assert (
            call(
                "POST",
                "/workflow/runs/" + rid + "/attempts",
                {"lease_epoch": run["epoch"], "preview_digest": "old"},
            )["operation"]
            == "verify_only"
        )
        result = process(run, target, call, Form)
        assert result["state"] == "verified" and Form.clicks == 1
        detail = admin("GET", "/workflow/runs/" + rid)
        assert detail["result"]["official_date"] == "2026-11-25"
        app_detail = admin("GET", "/applications/" + result["id"])
        assert app_detail["applied_at"] is None and len(app_detail["events"]) == 1
        proof = {**detail["result"], "lease_epoch": run["epoch"]}
        assert (
            call("POST", "/workflow/attempts/" + run["attempt"] + "/result", proof)[
                "id"
            ]
            == result["id"]
        )
        assert (
            next(x for x in admin("GET", "/workflow/grants") if x["id"] == g)[
                "allocated"
            ]
            == 1
        )
        # Email branch. Simulate a message accepted by Gmail with a lost response.
        mail_job = call(
            "POST",
            "/workflow/source-jobs",
            {
                "company": "测试邮件",
                "title": "另一个岗位",
                "url": "https://example.test/mail",
                "url_is_detail": True,
            },
        )
        mail_grant = policy(channel="email", job=mail_job)
        mail_id = enqueue(mail_grant, mail_job, "email")["id"]

        class Mail:
            sent_count = 0
            reply = False

            def __init__(self, *a):
                pass

            def find(self, q):
                return []

            def send(self, *a):
                Mail.sent_count += 1
                raise TimeoutError()

            def sent(self, *a):
                return {
                    "source": "https://example.test/sent/1",
                    "sent_ms": 1795557600000,
                    "files": [Path(items("materials")[mat]["file"]).stem],
                }

            def confirmed(self, *a):
                return "https://example.test/reply/1" if Mail.reply else None

        conf = {
            "email": {"to": "hr@example.test", "subject": "另一个岗位", "body": "test"},
            "account": "演练账号",
            "url": mail_job["url"],
        }
        assert (
            process(claim(mail_id), conf, call, Form, Mail)["state"]
            == "pending_verification"
        )
        admin("POST", "/workflow/runs/" + mail_id + "/resume")
        r = process(claim(mail_id), conf, call, Form, Mail)
        assert (
            r["state"] == "mail_sent"
            and admin("GET", "/applications/" + r["id"])["status"] == "unknown"
        )
        Mail.reply = True
        admin("POST", "/workflow/runs/" + mail_id + "/resume")
        assert (
            process(claim(mail_id), conf, call, Form, Mail)["state"] == "verified"
            and Mail.sent_count == 1
        )
        seen = admin("GET", "/workflow/runs/" + mail_id)
        assert seen["result"]["delivered_materials"] == [mat]
        out = web.get("/api/v1/workflow/export")
        assert out.status_code == 200 and out.text.count("<!-- run:") == 3
        assert all(
            out.text.count(f"<!-- run:{i} -->") == 1 for i in (rid, sibling_id, mail_id)
        )
        md = Path(os.environ["TRACKJOB_TEST_ROOT"]) / "test.md"
        md.write_text("手写备注")
        with patch("local_runner.export.httpx.get", return_value=out):
            export(md)
            expected = md.read_bytes()
            export(md)
        assert md.read_bytes() == expected and "手写备注" in md.read_text()
        old_token = "legacy-check"
        import hashlib

        with Session.begin() as db:
            db.add(
                Token(
                    name="test", digest=hashlib.sha256(old_token.encode()).hexdigest()
                )
            )
        assert (
            web.post(
                "/api/v1/workflow/claims",
                headers={"Authorization": "Bearer " + old_token},
                json={},
            ).status_code
            == 403
        )
        assert web.get("/api/v1/dashboard").json()["unknown_applied_date"] == 1

        assert (
            web.get(
                "/api/v1/workflow/profiles",
                headers={"Authorization": "Bearer unrelated"},
            ).status_code
            == 403
        )
        # Two distinct positions compete for one grant. Scope filters run on the server.
        choices = [
            call(
                "POST",
                "/workflow/source-jobs",
                {
                    "source": "control",
                    "external_id": str(n),
                    "company": "权限演练",
                    "title": title,
                    "url": "https://example.invalid/jobs/" + str(n),
                    "url_is_detail": True,
                    "location": "上海",
                    "data": {"kind": "实习"},
                    "description": "Python 服务开发",
                },
            )
            for n, title in enumerate(["后端研发", "后端测试"])
        ]

        def new_grant(**changes):
            body = {
                "mode": "selected",
                "job_ids": [j["id"] for j in choices],
                "account": "演练账号",
                "channels": ["web"],
                "limit": 1,
                "expires": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                "idempotency_key": os.urandom(8).hex(),
                **changes,
            }
            return admin("POST", "/workflow/grants", body)["id"]

        expired = new_grant(
            expires=(datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        )
        reject(409, lambda: enqueue(expired, choices[0]))
        unauth = new_grant(job_ids=[choices[1]["id"]])
        reject(409, lambda: enqueue(unauth, choices[0]))
        scoped = new_grant(
            mode="scope",
            cities=["上海"],
            keywords=["后端"],
            kinds=["实习"],
            exclude_keywords=["测试"],
        )
        call(
            "POST",
            "/workflow/matches",
            {
                "job_id": choices[1]["id"],
                "profile": profile_id,
                "fingerprint": "scoped",
                "basis": ["技能.语言"],
                "gaps": [],
                "eligible": True,
            },
        )
        reject(409, lambda: enqueue(scoped, choices[1]))
        capacity = new_grant()

        def compete(j):
            try:
                return enqueue(capacity, j)["id"]
            except HTTPStatusError as err:
                assert err.response.status_code == 409
                return None

        with ThreadPoolExecutor(2) as pool:
            wins = [r for r in pool.map(compete, choices) if r]
        assert len(wins) == 1
        active = claim(wins[0])
        call(
            "POST",
            "/workflow/runs/" + wins[0] + "/existing",
            {
                "outcome": "verified",
                "kind": "portal_record",
                "job_id": active["job_id"],
                "lease_epoch": active["epoch"],
                "observed_at": datetime.now(timezone.utc).isoformat(),
                "source": active["job"]["url"],
                "content": "已有同岗记录",
                "delivered_materials": [],
            },
        )
        admin("POST", "/workflow/grants/" + capacity + "/revoke")
        assert admin("GET", "/workflow/runs/" + wins[0])["state"] == "verified"
        assert (
            next(g for g in admin("GET", "/workflow/grants") if g["id"] == capacity)[
                "allocated"
            ]
            == 0
        )

        other = next(j for j in choices if j["id"] != active["job_id"])
        rid_lost = enqueue(new_grant(), other)["id"]
        held_run = claim(rid_lost)
        prefix = "/workflow/runs/" + rid_lost
        stamp = {"lease_epoch": held_run["epoch"], "preview_digest": "snapshot"}
        call(
            "PUT",
            prefix + "/preview",
            {**stamp, "selected_material_ids": [mat], "verified": True},
        )
        call(
            "POST", prefix + "/attempts", stamp
        )  # The client loses this response before clicking.
        expire(rid_lost)
        verifier = claim(rid_lost)
        assert verifier["operation"] == "verify_only"
        assert (
            call(
                "POST",
                prefix + "/attempts",
                {**stamp, "lease_epoch": verifier["epoch"]},
            )["operation"]
            == "verify_only"
        )
        assert admin("GET", prefix)["application_id"] is None

        if os.getenv("TRACKJOB_TEST_EGO") == "1":
            import threading, functools
            from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
            from local_runner.browser import Browser

            site = root() / "site"
            httpd = ThreadingHTTPServer(
                ("127.0.0.1", 0),
                functools.partial(SimpleHTTPRequestHandler, directory=str(site)),
            )
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            try:
                origin = "http://127.0.0.1:" + str(httpd.server_port)
                with patch.object(client, "server", call):
                    sample2 = prepare(origin)
                j = next(
                    j
                    for j in admin("GET", "/jobs")["items"]
                    if j["url"] == sample2["url"]
                )
                config = json.loads(Path(sample2["target_file"]).read_text())[j["url"]]
                grant_id = policy(job=j)
                queued = admin(
                    "POST",
                    "/workflow/runs",
                    {
                        "grant_id": grant_id,
                        "account_ref": sample2["account"],
                        "profile_version": sample2["profile"],
                        "job_id": j["id"],
                        "material_ids": [sample2["material"]],
                        "idempotency_key": "real-fixture",
                    },
                )
                rid2 = queued["id"]

                def cut_after_save(method, path, b):
                    if "/blocks/" in path and path.endswith("-1"):
                        raise Crash()
                    return call(method, path, b)

                try:
                    process(claim(rid2), config, cut_after_save)
                except Crash:
                    pass
                expire(rid2)

                class LostReceipt(Browser):
                    def click(self, selector):
                        super().click(selector)
                        if selector == config["submit"]:
                            raise Crash()

                try:
                    process(claim(rid2), config, call, LostReceipt)
                except Crash:
                    pass
                expire(rid2)
                observed = []

                class InspectCounts(Browser):
                    def receipt_image(self, c, t):
                        observed.append(
                            json.loads(
                                self.read(None, count="#counts")["values"]["count"][0]
                            )
                        )
                        return super().receipt_image(c, t)

                def upload_image(id, epoch, data):
                    resp = web.post(
                        f"/api/v1/workflow/runs/{id}/evidence?lease_epoch={epoch}",
                        headers={
                            "Authorization": "Bearer isolated-device",
                            "Content-Type": "image/png",
                        },
                        content=data,
                    )
                    resp.raise_for_status()
                    return resp.json()["id"]

                with patch.object(client, "upload_receipt", upload_image):
                    result = process(claim(rid2), config, call, InspectCounts)
                assert result["state"] == "verified" and observed == [
                    {"rows": 2, "clicks": 1}
                ], (result, observed)
                proof_id = admin("GET", "/workflow/runs/" + rid2)["result"]["proof_id"]
                assert web.get(
                    "/api/v1/workflow/evidence/" + proof_id
                ).content.startswith(b"\x89PNG")
                print("EGO RECOVERY PASS", observed)
            finally:
                httpd.shutdown()
        print(
            "PASS: migration, source import, 4 resume formats, local privacy, version conflict, quota, block recovery, stale lease, ambiguous submission, mail receipt, export"
        )


if __name__ == "__main__":
    main()
