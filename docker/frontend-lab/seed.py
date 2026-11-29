"""Populate only the isolated frontend Compose project through the real HTTP routes."""

import json
import os

import httpx


def call(client, method, path, **kwargs):
    response = client.request(method, path, **kwargs)
    response.raise_for_status()
    return response.json()


def seed():
    web = httpx.Client(base_url="http://127.0.0.1:8000/api/v1", trust_env=False)
    vault = httpx.Client(
        base_url="http://vault:8001/local/v1",
        headers={"Host": "localhost"},
        trust_env=False,
    )
    device = httpx.Client(
        base_url=web.base_url,
        headers={"Authorization": "Bearer " + os.environ["TRACKJOB_DEVICE_TOKEN"]},
        trust_env=False,
    )
    with web, vault, device:
        call(
            web,
            "POST",
            "session",
            json={"username": "admin", "password": "admin"},
        )
        call(
            vault,
            "POST",
            "login",
            json={"username": "admin", "password": "admin"},
        )
        cv = {
            "基本信息": {"姓名": "示例申请人"},
            "教育经历": [{"学校": "示例大学", "学历": "硕士"}],
            "技能": {"语言": "Python"},
        }
        draft = call(
            vault,
            "POST",
            "materials",
            files={
                "file": (
                    "sample.json",
                    json.dumps(cv, ensure_ascii=False).encode(),
                    "application/json",
                )
            },
        )
        version = call(
            vault, "POST", f"drafts/{draft['id']}/publish", json={"material_ids": []}
        )
        if version["pending"]:
            raise RuntimeError("演示版本尚未同步")
        profile = version["version_id"]
        jobs = [
            {
                "company": co,
                "title": title,
                "location": city,
                "source": "frontend-lab",
                "external_id": key,
                "url": f"https://example.invalid/jobs/{key}",
                "url_is_detail": True,
            }
            for key, co, title, city in [
                ("backend", "云岸示例科技", "Python 后端实习生", "深圳"),
                ("agent", "山序示例实验室", "Agent 工程师", "上海"),
                ("web", "南川示例软件", "全栈工程师", "广州"),
            ]
        ]
        result = call(
            web,
            "POST",
            "jobs",
            json={"jobs": jobs, "idempotency_key": "frontend-lab-jobs-v1"},
        )
        if result["errors"]:
            raise RuntimeError(result["errors"])
        first, second, third = [job["id"] for job in result["items"]]
        for index, job in enumerate([first, second, third]):
            call(
                device,
                "POST",
                "workflow/matches",
                json={
                    "job_id": job,
                    "profile": profile,
                    "fingerprint": f"demo-{index}",
                    "basis": ["示例资料含 Python"],
                    "gaps": ["待确认项目经验"] if index == 2 else [],
                    "eligible": index != 2,
                },
            )
        app = call(
            web,
            "POST",
            "applications",
            json={
                "job_id": third,
                "status": "screening",
                "evidence": {"kind": "portal_record", "content": "虚构岗位显示筛选中"},
                "idempotency_key": "lab-application",
            },
        )
        call(web, "POST", f"applications/{app['id']}/check")
        grant = call(
            web,
            "POST",
            "workflow/grants",
            json={
                "mode": "selected",
                "account": "演练账号",
                "job_ids": [first, second],
                "channels": ["web"],
                "limit": 2,
                "expires": "2099-01-01T00:00:00Z",
                "idempotency_key": "frontend-grant",
            },
        )
        for job in [first, second]:
            run = call(
                web,
                "POST",
                "workflow/runs",
                json={
                    "job_id": job,
                    "profile_version": profile,
                    "grant_id": grant["id"],
                    "material_ids": [draft["id"]],
                    "account_ref": "演练账号",
                    "channel": "web",
                    "idempotency_key": "frontend-run-" + job,
                },
            )
            route = "workflow/runs/" + run["id"]
            if job == first and call(web, "GET", route)["state"] == "queued":
                claim = call(
                    device, "POST", "workflow/claims", json={"run_id": run["id"]}
                )
                lease = {"lease_epoch": claim["epoch"], "workspace": "演练工作空间"}
                call(
                    device,
                    "PUT",
                    route + "/blocks/教育经历-0",
                    json={
                        **lease,
                        "revision": 1,
                        "save_state": "verified",
                        "verified_fields": 2,
                        "next_action": "读取下一块",
                    },
                )
                call(
                    device,
                    "POST",
                    route + "/pause",
                    json={**lease, "reason": "演练表单需要本人确认毕业日期"},
                )
        if not any(
            w["name"] == "演示 JSON 职位源" for w in call(web, "GET", "sources")
        ):
            filename = "demo-openings.json"
            entries = [
                {
                    "company": "示例星野科技",
                    "title": "数据平台实习生",
                    "location": "深圳",
                    "url": "https://example.invalid/jobs/demo-data",
                }
            ]
            call(
                web,
                "POST",
                "sources/files",
                files={
                    "file": (
                        filename,
                        json.dumps(entries, ensure_ascii=False).encode(),
                        "application/json",
                    )
                },
            )
            call(
                web,
                "POST",
                "sources",
                json={
                    "name": "演示 JSON 职位源",
                    "kind": "file",
                    "target": filename,
                    "minutes": 60,
                },
            )
    print("演示资料、候选岗位、执行队列及申请进度已就绪")


if __name__ == "__main__":
    seed()
