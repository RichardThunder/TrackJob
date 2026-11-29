"""Personal application workflow. All quota/lease/intent mutations serialize in one short transaction."""

import hashlib
import os
import secrets
import re
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field
from typing import Literal
import httpx
from .preview_transport import call_preview
from sqlalchemy import select, update, insert, text, and_, or_
from .workflow_models import history
from .contracts import JobInput
from . import service as svc
from .models import Session, Job, Application, Idempotency, now, uid
from .workflow_models import profiles, matches, grants, runs, blocks, proofs
from .workflow_contracts import (
    Manifest,
    Match,
    Policy,
    Queue,
    Claim,
    Held,
    Pause,
    Resume,
    Checkpoint,
    BrowserContext,
    Preview,
    Intent,
    Result,
    Absent,
)

router = APIRouter(prefix="/api/v1/workflow")


def fail(status, reason):
    raise HTTPException(status, reason)


def device(request: Request):
    key = os.environ.get("TRACKJOB_DEVICE_TOKEN", "")
    if not key or not secrets.compare_digest(
        request.headers.get("Authorization", ""), "Bearer " + key
    ):
        fail(403, "需要本机执行器凭证")
    return os.environ.get("TRACKJOB_DEVICE_ID", "mac")


def operator(request: Request):
    from .app import authenticated

    if request.headers.get("authorization") or not authenticated(request):
        fail(403, "需要工作台登录会话")
    origin = request.headers.get("origin")
    if origin and origin not in {
        str(request.base_url).rstrip("/"),
        "https://" + request.url.netloc,
    }:
        fail(403, "来源不匹配")


def either(request: Request):
    if request.headers.get("authorization"):
        return device(request)
    operator(request)


@contextmanager
def transact():
    with Session.begin() as db:
        if db.bind.dialect.name == "sqlite":
            db.execute(text("BEGIN IMMEDIATE"))
        else:
            db.execute(text("SELECT pg_advisory_xact_lock(71291855)"))
        yield db


def rows(db, table, *criteria):
    return [dict(r) for r in db.execute(select(table).where(*criteria)).mappings()]


def one(db, table, id):
    found = rows(db, table, table.c.id == id)
    if not found:
        fail(404, "记录不存在")
    return found[0]


def put(db, t, id, **values):
    db.execute(update(t).where(t.c.id == id).values(**values))


def replay(db, prefix, b, fn):
    key = "wf:" + prefix + ":" + b.idempotency_key
    fingerprint = hashlib.sha256(b.model_dump_json().encode()).hexdigest()
    old = db.get(Idempotency, key)
    if old:
        if old.fingerprint != fingerprint:
            fail(409, "操作键与请求不一致")
        return old.response
    response = fn()
    db.add(Idempotency(key=key, fingerprint=fingerprint, response=response))
    return response


@router.post("/profiles")
def register(b: Manifest, dev=Depends(device)):
    with transact() as db:
        old = rows(db, profiles, profiles.c.id == b.version_id)
        if old and (old[0]["materials"] != b.materials or old[0]["device"] != dev):
            fail(409, "版本内容冲突")
        if not old:
            db.execute(
                insert(profiles).values(
                    id=b.version_id, device=dev, materials=b.materials
                )
            )
        from .workflow_models import material_info

        for item in b.material_info:
            if item.id not in b.materials:
                fail(422, "材料不属于资料版本")
            if not rows(db, material_info, material_info.c.id == item.id):
                db.execute(
                    insert(material_info).values(device=dev, **item.model_dump())
                )
    return {"id": b.version_id}


@router.get("/profiles", dependencies=[Depends(either)])
def versions():
    with Session() as db:
        from .workflow_models import material_info

        info = {m["id"]: m for m in rows(db, material_info)}
        return [
            {**p, "material_info": {k: info[k] for k in p["materials"] if k in info}}
            for p in rows(db, profiles)
        ]


@router.post("/matches", dependencies=[Depends(device)])
def match(b: Match):
    with transact() as db:
        one(db, profiles, b.profile)
        svc.require(db, Job, b.job_id)
        old = rows(
            db, matches, matches.c.profile == b.profile, matches.c.job_id == b.job_id
        )
        data = b.model_dump(exclude={"job_id", "profile", "fingerprint"})
        if old:
            put(db, matches, old[0]["id"], fingerprint=b.fingerprint, summary=data)
        else:
            db.execute(
                insert(matches).values(
                    job_id=b.job_id,
                    profile=b.profile,
                    fingerprint=b.fingerprint,
                    summary=data,
                )
            )
    return {"ok": True}


@router.get("/matches", dependencies=[Depends(either)])
def candidates():
    with Session() as db:
        return rows(db, matches)


@router.get("/grants", dependencies=[Depends(either)])
def policies():
    with Session() as db:
        return rows(db, grants)


@router.post("/grants", dependencies=[Depends(operator)])
def grant(b: Policy):
    with transact() as db:

        def create():
            id = uid()
            db.execute(
                insert(grants).values(
                    id=id,
                    policy=b.model_dump(mode="json", exclude={"idempotency_key"}),
                    capacity=b.limit,
                    expires=svc.date(b.expires.isoformat()),
                )
            )
            return {"id": id}

        return replay(db, "grant", b, create)


def eligible(g, job, channel, account):
    p = g["policy"]
    if (
        g["revoked"]
        or g["expires"] <= now()
        or p["mode"] == "search"
        or channel not in p["channels"]
        or account != p["account"]
    ):
        fail(409, "授权已失效或不覆盖此渠道、账号")
    if p["mode"] == "selected":
        if job.id not in p["job_ids"]:
            fail(409, "岗位未被选中")
    elif not (
        any(c in (job.location or "") for c in p["cities"])
        and any(k.lower() in job.title.lower() for k in p["keywords"])
        and job.data.get("kind") in p["kinds"]
        and not any(
            term.casefold()
            in (
                job.company + " " + job.title + " " + (job.description or "")
            ).casefold()
            for term in p.get("exclude_keywords", [])
            if term.strip()
        )
    ):
        fail(409, "岗位超出授权范围")


def close(db, r, reason):
    put(db, runs, r["id"], state="closed", owner=None, lease=None, note=reason)
    db.execute(
        update(grants)
        .where(grants.c.id == r["grant_id"])
        .values(allocated=grants.c.allocated - 1)
    )


@router.post("/grants/{id}/revoke", dependencies=[Depends(operator)])
def revoke(id: str):
    with transact() as db:
        one(db, grants, id)
        put(db, grants, id, revoked=now())
        for r in rows(
            db,
            runs,
            runs.c.grant_id == id,
            runs.c.attempt.is_(None),
            runs.c.state.in_(["queued", "filling", "ready", "needs_user"]),
        ):
            close(db, r, "授权已撤销")
    return {"ok": True}


@router.post("/runs", dependencies=[Depends(either)])
def queue(b: Queue, request: Request):
    with transact() as db:

        def create():
            g = one(db, grants, b.grant_id)
            job = svc.require(db, Job, b.job_id)
            eligible(g, job, b.channel, b.account_ref)
            if request.headers.get("authorization") and g["policy"]["mode"] != "scope":
                fail(403, "调度器仅使用范围授权")
            if g["policy"]["mode"] == "scope":
                m = rows(
                    db,
                    matches,
                    matches.c.job_id == job.id,
                    matches.c.profile == b.profile_version,
                )
                if not m or not m[0]["summary"]["eligible"]:
                    fail(409, "岗位尚无匹配依据")
            pr = one(db, profiles, b.profile_version)
            if not set(b.material_ids) <= set(pr["materials"]):
                fail(422, "附件不属于资料版本")
            prior = rows(
                db,
                runs,
                runs.c.job_id == job.id,
                runs.c.account == b.account_ref,
                runs.c.state != "closed",
            )
            if prior:
                return {"id": prior[0]["id"], "state": prior[0]["state"]}
            if db.scalar(
                select(Application.id).where(Application.job_id == job.id).limit(1)
            ):
                fail(409, "岗位已有申请，请复核记录")

            def role_family(j):
                explicit = j.data.get("role_family")
                if explicit:
                    return explicit
                title = re.sub(
                    r"[（(【\[]?(深圳|广州|上海|杭州|合肥)(市|站)?[）)】\]]?",
                    "",
                    j.title,
                )
                return re.sub(r"[\s·/_—-]+", "", title).casefold()

            related = db.scalars(
                select(Job).where(Job.company == job.company, Job.id != job.id)
            )
            for other in related:
                if role_family(other) != role_family(job):
                    continue
                if db.scalar(
                    select(Application.id)
                    .where(Application.job_id == other.id)
                    .limit(1)
                ) or rows(
                    db,
                    runs,
                    runs.c.job_id == other.id,
                    runs.c.account == b.account_ref,
                    runs.c.state != "closed",
                ):
                    fail(409, "同公司同方向已有申请或活动任务，请复核城市版本")
            if g["allocated"] >= g["capacity"]:
                fail(409, "名额已用完")
            id = uid()
            db.execute(
                insert(runs).values(
                    id=id,
                    job_id=job.id,
                    company=job.company,
                    grant_id=g["id"],
                    profile=b.profile_version,
                    materials=b.material_ids,
                    account=b.account_ref,
                    channel=b.channel,
                    state="queued",
                )
            )
            put(db, grants, g["id"], allocated=g["allocated"] + 1)
            return {"id": id, "state": "queued"}

        return replay(db, "queue", b, create)


@router.get("/runs", dependencies=[Depends(either)])
def list_runs():
    with Session() as db:
        return rows(db, runs)[::-1]


@router.get("/runs/{id}", dependencies=[Depends(either)])
def detail(id: str):
    with Session() as db:
        r = one(db, runs, id)
        return {
            **r,
            "blocks": rows(db, blocks, blocks.c.run_id == id),
            "history": [
                dict(e)
                for e in db.execute(
                    select(history)
                    .where(history.c.run_id == id)
                    .order_by(history.c.created, history.c.id)
                ).mappings()
            ],
            "job": svc.serialize(db.get(Job, r["job_id"])),
        }


class PreviewInput(BaseModel):
    type: Literal["click", "wheel", "key", "text"]
    x: float = Field(default=0, ge=0, le=1120)
    y: float = Field(default=0, ge=0, le=740)
    dx: float = Field(default=0, ge=-4000, le=4000)
    dy: float = Field(default=0, ge=-4000, le=4000)
    key: str = Field(default="", max_length=64)
    text: str = Field(default="", max_length=8192)


class PreviewViewer(BaseModel):
    action: Literal["view", "take", "release", "input"]
    viewer: str = Field(pattern=r"^[0-9a-f-]{36}$")
    after: int = Field(default=0, ge=0)
    event: PreviewInput | None = None


@router.post("/runs/{id}/browser-view", dependencies=[Depends(operator)])
def browser_view(id: str, body: PreviewViewer):
    with Session() as db:
        workspace = one(db, runs, id)["workspace"]
    if not workspace or not workspace.startswith("preview:"):
        fail(404, "这个任务没有 Preview 标签页")
    if body.action == "input" and body.event is None:
        fail(422, "缺少浏览器输入")
    try:
        reply = call_preview(
            "viewer", {**body.model_dump(), "space": workspace}, timeout=22
        )
        result = reply.json()
    except (httpx.HTTPError, ValueError):
        fail(503, "Preview 浏览器服务未连接")
    if reply.is_error:
        fail(reply.status_code, result.get("error", "Preview 请求未完成"))
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/claims")
def claim(b: Claim, dev=Depends(device)):
    with transact() as db:
        tick = now()
        db.execute(
            update(runs)
            .where(runs.c.owner.is_not(None), runs.c.lease <= tick)
            .values(owner=None, lease=None)
        )
        for r in rows(
            db,
            runs,
            runs.c.owner.is_(None),
            runs.c.state.in_(["queued", "filling", "ready", "verifying", "mail_sent"]),
            runs.c.channel.in_(b.channels),
        ):
            if b.run_id and r["id"] != b.run_id:
                continue
            if r["lease"] and r["lease"] > tick:
                continue
            if one(db, profiles, r["profile"])["device"] != dev:
                continue
            if rows(
                db,
                runs,
                runs.c.account == r["account"],
                runs.c.company == r["company"],
                runs.c.id != r["id"],
                or_(
                    runs.c.owner.is_not(None),
                    and_(
                        r["channel"] == "web",
                        runs.c.channel == "web",
                        or_(
                            runs.c.state.in_(["filling", "ready", "verifying"]),
                            and_(
                                runs.c.workspace.is_not(None),
                                runs.c.state.in_(["needs_user", "queued"]),
                            ),
                        ),
                    ),
                ),
            ):
                continue
            job = db.get(Job, r["job_id"])
            if not r["attempt"]:
                try:
                    eligible(
                        one(db, grants, r["grant_id"]), job, r["channel"], r["account"]
                    )
                except HTTPException:
                    close(db, r, "授权已失效")
                    continue
            state = r["state"] if r["attempt"] else "filling"
            put(
                db,
                runs,
                r["id"],
                state=state,
                owner=dev,
                epoch=r["epoch"] + 1,
                lease=tick + timedelta(minutes=3),
            )
            return {
                **one(db, runs, r["id"]),
                "job": svc.serialize(job),
                "operation": "verify_only" if r["attempt"] else "fill",
                "blocks": rows(db, blocks, blocks.c.run_id == r["id"]),
            }
    from fastapi import Response

    return Response(status_code=204)


def held(db, id, b, dev):
    r = one(db, runs, id)
    if (
        r["owner"] != dev
        or r["epoch"] != b.lease_epoch
        or not r["lease"]
        or r["lease"] <= now()
    ):
        fail(409, "租约已过期")
    return r


@router.post("/runs/{id}/renew")
def renew(id: str, b: Held, dev=Depends(device)):
    with transact() as db:
        held(db, id, b, dev)
        put(db, runs, id, lease=now() + timedelta(minutes=3))
    return {"ok": True}


@router.post("/runs/{id}/pause")
def pause(id: str, b: Pause, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        db.execute(insert(history).values(run_id=id,action="pause",details={"reason":b.reason,"workspace":b.workspace or r["workspace"]}))
        put(
            db,
            runs,
            id,
            state="needs_user" if not r["attempt"] else r["state"],
            owner=None,
            lease=now() + timedelta(hours=1) if r["attempt"] else None,
            note=b.reason,
            workspace=b.workspace or r["workspace"],
        )
    return {"ok": True}


@router.post("/runs/{id}/resume", dependencies=[Depends(operator)])
def resume(id: str, b: Resume | None = None):
    with transact() as db:
        r = one(db, runs, id)
        if r["owner"] or r["state"] not in ("needs_user", "verifying", "mail_sent"):
            fail(409, "任务无需续办")
        if b and b.profile_version:
            if r["attempt"]:
                fail(409, "提交后已固定资料版本")
            p = one(db, profiles, b.profile_version)
            selected = b.material_ids or r["materials"]
            if not selected or not set(selected) <= set(p["materials"]):
                fail(409, "新版本与附件不匹配")
            db.execute(
                insert(history).values(
                    run_id=id,
                    action="rebind_profile",
                    details={
                        "from": r["profile"],
                        "to": p["id"],
                        "attachments": selected,
                    },
                )
            )
            put(db, runs, id, profile=p["id"], materials=selected, preview=None)
        db.execute(insert(history).values(run_id=id,action="resume",details={"reason":r["note"],"state":r["state"]}))
        put(
            db,
            runs,
            id,
            state=r["state"] if r["attempt"] else "queued",
            lease=None,
            note="本人已处理，重新核实",
        )
    return {"ok": True}


@router.put("/runs/{id}/browser-context")
def browser_context(id: str, b: BrowserContext, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        if r["channel"] != "web" or r["state"] != "filling":
            fail(409, "当前任务不能更新表单现场")
        if r["workspace"] and r["workspace"] != b.workspace:
            fail(409, "表单所在空间已变化")
        manifest = one(db, profiles, r["profile"])["materials"]
        if not set(b.account_materials or []) <= set(manifest) or not set(
            b.selected_materials or []
        ) <= set(r["materials"]):
            fail(422, "附件不属于任务资料")
        put(db, runs, id, workspace=b.workspace)
        info = b.model_dump(exclude={"lease_epoch"}, exclude_none=True)
        previous = db.execute(
            select(history.c.details)
            .where(history.c.run_id == id, history.c.action == "browser_context")
            .order_by(history.c.created.desc())
            .limit(1)
        ).scalar()
        if previous != info:
            db.execute(
                insert(history).values(
                    run_id=id, action="browser_context", details=info
                )
            )
    return {"ok": True}


@router.put("/runs/{id}/blocks/{entry}")
def checkpoint(id: str, entry: str, b: Checkpoint, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        if r["state"] != "filling":
            fail(409, "当前阶段不能写区块")
        existing = rows(db, blocks, blocks.c.run_id == id, blocks.c.entry == entry)
        data = b.model_dump(exclude={"lease_epoch", "revision"})
        if existing:
            e = existing[0]
            if b.revision < e["revision"] or (
                b.revision == e["revision"] and data != e["snapshot"]
            ):
                fail(409, "检查点版本冲突")
            put(db, blocks, e["id"], revision=b.revision, snapshot=data)
        else:
            db.execute(
                insert(blocks).values(
                    run_id=id, entry=entry, revision=b.revision, snapshot=data
                )
            )
        put(db, runs, id, workspace=b.workspace or r["workspace"])
    return {"ok": True}


@router.put("/runs/{id}/preview")
def preview(id: str, b: Preview, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        if (
            r["state"] not in ("filling", "ready")
            or not b.verified
            or set(b.selected_material_ids) != set(r["materials"])
        ):
            fail(409, "预览或附件不一致")
        if any(
            x["snapshot"]["save_state"] != "verified"
            for x in rows(db, blocks, blocks.c.run_id == id)
        ):
            fail(409, "尚有未核实区块")
        put(db, runs, id, state="ready", preview=b.model_dump(exclude={"lease_epoch"}))
    return {"ok": True}


@router.post("/runs/{id}/attempts")
def intent(id: str, b: Intent, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        if r["attempt"]:
            return {"attempt_id": r["attempt"], "operation": "verify_only"}
        if r["state"] != "ready" or r["preview"]["preview_digest"] != b.preview_digest:
            fail(409, "需要重新预览")
        job = db.get(Job, r["job_id"])
        eligible(one(db, grants, r["grant_id"]), job, r["channel"], r["account"])
        if db.scalar(
            select(Application.id).where(Application.job_id == job.id).limit(1)
        ):
            fail(409, "岗位已有申请")
        attempt = uid()
        put(db, runs, id, attempt=attempt, state="verifying")
        db.execute(
            insert(history).values(
                run_id=id,
                action="submission_intent",
                details={
                    "attempt": attempt,
                    "channel": r["channel"],
                    "profile": r["profile"],
                    "preview_digest": b.preview_digest,
                },
            )
        )
        return {"attempt_id": attempt, "operation": "submit_once"}


@router.post("/attempts/{attempt}/result")
def outcome(attempt: str, b: Result, dev=Depends(device)):
    with transact() as db:
        rs = rows(db, runs, runs.c.attempt == attempt)
        if not rs:
            fail(404, "提交意图不存在")
        r = rs[0]
        if r["result"] == b.model_dump(mode="json", exclude={"lease_epoch"}):
            return {"id": r["application_id"], "state": r["state"]}
        held(db, r["id"], b, dev)
        if (
            r["state"] not in ("verifying", "mail_sent")
            or r["job_id"] != b.job_id
            or (b.kind == "sent_mail" and r["channel"] != "email")
        ):
            fail(409, "证据与任务不符")
        return record_result(db, r, b)


@router.post("/runs/{id}/existing")
def existing(id: str, b: Result, dev=Depends(device)):
    with transact() as db:
        r = held(db, id, b, dev)
        if r["attempt"] or r["job_id"] != b.job_id or b.outcome != "verified":
            fail(409, "既有申请与当前任务不符")
        result = record_result(db, r, b)
        db.execute(
            update(grants)
            .where(grants.c.id == r["grant_id"])
            .values(allocated=grants.c.allocated - 1)
        )
        put(db, runs, id, note="已关联官网既有申请，本次未重复投递")
        return result


def record_result(db, r, b):
    if b.proof_id and one(db, proofs, b.proof_id)["run_id"] != r["id"]:
        fail(409, "证据不属于此申请")
    app = (
        db.get(Application, r["application_id"])
        if r["application_id"]
        else db.scalar(
            select(Application).where(Application.job_id == r["job_id"]).limit(1)
        )
    )
    if not app:
        app = Application(
            job_id=r["job_id"],
            identity=r["job_id"] + ":" + (b.external_id or "default"),
            external_id=b.external_id,
        )
        db.add(app)
        db.flush()
    if b.official_time:
        app.applied_at = svc.date(b.official_time.isoformat())
    evidence = {
        "kind": b.kind,
        "url": b.source,
        "content": b.content,
        "proof_id": b.proof_id,
        "official_date": b.official_date.isoformat() if b.official_date else None,
        "delivered_materials": b.delivered_materials,
    }
    prev = r["result"]
    if not (prev and prev.get("kind") == b.kind and prev.get("source") == b.source):
        svc.append(
            db,
            app,
            {
                "status": "submitted"
                if b.outcome == "verified" and app.status in ("submitted", "unknown")
                else None,
                "actor": "workflow",
                "occurred_at": b.observed_at.isoformat(),
                "note": "已核实投递"
                if b.outcome == "verified"
                else "邮件已发送，待招聘方回执",
                "evidence": evidence,
            },
        )
    put(
        db,
        runs,
        r["id"],
        state=b.outcome,
        owner=None,
        lease=now() + timedelta(days=1) if b.outcome == "mail_sent" else None,
        result=b.model_dump(mode="json", exclude={"lease_epoch"}),
        application_id=app.id,
        note=None,
    )
    return {"id": app.id, "state": b.outcome}


@router.post("/runs/{id}/evidence")
async def evidence(id: str, request: Request, lease_epoch: int, dev=Depends(device)):
    raw = await request.body()
    if len(raw) > 6000000 or not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        fail(422, "仅接受脱敏 PNG 图片")
    sha = hashlib.sha256(raw).hexdigest()
    with transact() as db:
        held(db, id, Held(lease_epoch=lease_epoch), dev)
        key = id + "-" + sha
        if not rows(db, proofs, proofs.c.id == key):
            folder = Path(
                os.getenv("TRACKJOB_WORKFLOW_EVIDENCE", ".local/workflow-evidence")
            )
            folder.mkdir(parents=True, exist_ok=True)
            (folder / (key + ".png")).write_bytes(raw)
            db.execute(
                insert(proofs).values(
                    id=key, run_id=id, sha256=sha, filename=key + ".png"
                )
            )
    return {"id": key}


@router.get("/evidence/{id}", dependencies=[Depends(operator)])
def get_image(id: str):
    with Session() as db:
        filename = one(db, proofs, id)["filename"]
    return FileResponse(
        Path(os.getenv("TRACKJOB_WORKFLOW_EVIDENCE", ".local/workflow-evidence"))
        / filename,
        media_type="image/png",
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/export", response_class=PlainTextResponse, dependencies=[Depends(either)])
def export():
    with Session() as db:
        lines = ["## TrackJob 投递记录", ""]
        for r in rows(db, runs):
            job = db.get(Job, r["job_id"])
            result = r["result"] or {}
            lines.append(
                f"- {job.company} · {job.title} ｜ {r['state']} ｜ {result.get('official_date') or result.get('official_time') or '日期未核实'} ｜ {result.get('source', '')} <!-- run:{r['id']} -->"
            )
        return "\n".join(lines) + "\n"


@router.post("/source-jobs", dependencies=[Depends(device)])
def ingest_job(b: JobInput):
    out = svc.upsert_jobs([b.model_dump(mode="json", exclude_unset=True)])
    if out["errors"]:
        fail(422, "岗位导入失败")
    return out["items"][0]


@router.post("/runs/{id}/confirm-absent", dependencies=[Depends(operator)])
def absent(id: str, b: Absent):
    with transact() as db:
        r = one(db, runs, id)
        if (
            r["state"] != "verifying"
            or not r["attempt"]
            or r["attempt"] != b.attempt_id
            or r["owner"]
        ):
            fail(409, "先等待执行器停止并核对当前提交尝试")
        db.execute(
            insert(history).values(
                run_id=id,
                action="confirmed_absent",
                details={"attempt": r["attempt"], "source": b.evidence},
            )
        )
        g = one(db, grants, r["grant_id"])
        if g["revoked"] or g["expires"] <= now():
            close(db, r, "已核实未提交，授权失效")
        else:
            put(
                db,
                runs,
                id,
                attempt=None,
                state="needs_user",
                lease=None,
                preview=None,
                note="已核实未提交，可恢复以重新预览",
            )
    return {"ok": True}
