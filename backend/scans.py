"""Cumulative snapshots from a scan producer. Only the producer can advance its scan."""

import hashlib
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import insert, select

from .models import Session, now
from .workflow_api import device, operator, put, rows, transact
from .workflow_models import scan_reviews, scans

router = APIRouter(prefix="/api/v1/scans", tags=["岗位抓取"])


class Snapshot(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    revision: int = Field(ge=1)
    source: str = Field(min_length=1, max_length=120)
    state: Literal["running", "completed", "failed", "stopped"]
    stage: str = Field(min_length=1, max_length=240)
    total: int | None = Field(default=None, ge=0)
    processed: int = Field(default=0, ge=0)
    added: int = Field(default=0, ge=0)
    changed: int = Field(default=0, ge=0)
    unchanged: int = Field(default=0, ge=0)
    needs_detail: int = Field(default=0, ge=0)
    errors: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def check_counts(self):
        if self.total is not None and (
            self.processed > self.total
            or self.state == "completed"
            and self.processed != self.total
        ):
            raise ValueError("已处理数与总数不符")
        if self.added > self.changed:
            raise ValueError("新增岗位数超过写入数")
        if self.changed + self.unchanged + self.needs_detail > self.processed:
            raise ValueError("分类计数超过已处理数")
        return self


def writer(request: Request):
    from .app import authenticated

    if request.headers.get("authorization", "").startswith("Bearer ") and authenticated(
        request
    ):
        return (
            "agent:"
            + hashlib.sha256(request.headers["authorization"].encode()).hexdigest()
        )
    return "device:" + device(request)


def view(row):
    return {
        "id": row["id"],
        **row["snapshot"],
        "stop_requested": bool(row["stop_requested"]),
        "created": row["created"],
        "updated": row["updated"],
    }


@router.put("/{scan_id}")
def report(scan_id: UUID, body: Snapshot, owner=Depends(writer)):
    key = str(scan_id)
    snap = body.model_dump()
    with transact() as db:
        found = rows(db, scans, scans.c.id == key)
        if found:
            r = found[0]
            if owner != r["writer"]:
                raise HTTPException(403, "此扫描属于其他执行器")
            old = r["snapshot"]
            if old == snap:
                return view(r)
            if (
                old["state"] != "running"
                or old["revision"] >= body.revision
                or old["source"] != body.source
                or any(
                    snap[k] < old.get(k, 0)
                    for k in (
                        "processed",
                        "added",
                        "changed",
                        "unchanged",
                        "needs_detail",
                        "errors",
                    )
                )
            ):
                raise HTTPException(409, "扫描已结束或进度版本冲突")
            put(db, scans, key, snapshot=snap, updated=now())
        else:
            db.execute(insert(scans).values(id=key, writer=owner, snapshot=snap))
        return view(rows(db, scans, scans.c.id == key)[0])


@router.get("/{scan_id}")
def read_own(scan_id: UUID, owner=Depends(writer)):
    with Session() as db:
        found = rows(db, scans, scans.c.id == str(scan_id))
        if not found:
            raise HTTPException(404, "扫描不存在")
        if found[0]["writer"] != owner:
            raise HTTPException(403, "此扫描属于其他执行器")
        return view(found[0])


@router.get("", dependencies=[Depends(operator)])
def list_scans():
    with Session() as db:
        reviewed = set(db.scalars(select(scan_reviews.c.id)))
        return [
            {**view(r), "reviewed": r["id"] in reviewed}
            for r in db.execute(
                select(scans).order_by(scans.c.updated.desc())
            ).mappings()
        ]


@router.post("/{scan_id}/stop", dependencies=[Depends(operator)])
def stop(scan_id: UUID):
    key = str(scan_id)
    with transact() as db:
        found = rows(db, scans, scans.c.id == key)
        if not found:
            raise HTTPException(404, "扫描不存在")
        if found[0]["snapshot"]["state"] != "running":
            raise HTTPException(409, "扫描已经结束")
        put(db, scans, key, stop_requested=1)
        return {"stop_requested": True}


@router.post("/{scan_id}/review", dependencies=[Depends(operator)])
def review(scan_id: UUID):
    key = str(scan_id)
    with transact() as db:
        found = rows(db, scans, scans.c.id == key)
        if not found:
            raise HTTPException(404, "扫描不存在")
        if found[0]["snapshot"]["state"] == "running":
            raise HTTPException(409, "请等待本次扫描结束")
        if not rows(db, scan_reviews, scan_reviews.c.id == key):
            db.execute(insert(scan_reviews).values(id=key))
    return {"reviewed": True}
