"""Durable local source subscriptions. The scheduler holds a process lock during each poll."""

import fcntl
import json
import os
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Literal
from urllib.parse import urljoin, urlsplit
from uuid import uuid4
from xml.etree import ElementTree

import httpx
from fastapi import APIRouter, HTTPException, UploadFile
from pydantic import BaseModel, Field, model_validator

from . import client
from .desktop import browser_action
from .intake import Intake, extract, mapped, normalize, save_row, structured
from .scan_progress import ScanProgress
from .storage import digest, get, items, put, root, store

router = APIRouter(tags=["跟踪信息源"])
MAX_BYTES = 3_000_000


class Watch(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: Literal["website", "resource", "file"]
    target: str = Field(min_length=1, max_length=2000)
    minutes: int = Field(ge=1, le=43200)
    company: str = Field(default="", max_length=200)
    selector: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def valid(self):
        if self.kind == "file":
            if Path(
                self.target
            ).name != self.target or not self.target.lower().endswith(".json"):
                raise ValueError("请输入来源目录中的 JSON 文件名")
        else:
            url = urlsplit(self.target)
            if (
                not url.hostname
                or url.username
                or url.password
                or url.scheme not in {"http", "https"}
            ):
                raise ValueError("请输入 HTTP 或 HTTPS 链接")
            if (
                self.kind == "website"
                and url.scheme != "https"
                and url.netloc != "127.0.0.1:18792"
            ):
                raise ValueError("浏览器来源需要 HTTPS")
        return self


def inbox():
    path = Path(os.getenv("TRACKJOB_SOURCE_DIR") or (root() / "sources"))
    path.mkdir(parents=True, exist_ok=True)
    return path


@router.post("/files")
def upload(file: UploadFile):
    import tempfile

    name = file.filename or ""
    if Path(name).name != name or not name.lower().endswith(".json"):
        raise HTTPException(422, "请选择 JSON 文件")
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "文件超过 3 MB")
    try:
        json.loads(raw)
    except ValueError as exc:
        raise HTTPException(422, "JSON 格式无效") from exc
    with tempfile.NamedTemporaryFile(dir=inbox(), delete=False) as tmp:
        tmp.write(raw)
    os.replace(tmp.name, inbox() / name)
    return {"target": name}


@router.get("")
def subscriptions():
    return sorted(items("watch").values(), key=lambda w: w["created"], reverse=True)


@router.post("")
def create(body: Watch):
    moment = time.time()
    w = {
        **body.model_dump(),
        "id": str(uuid4()),
        "enabled": True,
        "state": "waiting",
        "created": moment,
        "next_at": moment,
        "last_at": None,
        "note": "",
        "scan_id": None,
        "space": None,
        "resume": False,
    }
    with store() as db:
        put(db, "watch", w["id"], w)
    return w


class Change(BaseModel):
    action: Literal["pause", "enable", "now"]


@router.post("/{key}/action")
def change(key: str, b: Change):
    with store() as db:
        w = get(db, "watch", key)
        if not w:
            raise HTTPException(404, "信息源不存在")
        if b.action == "pause":
            w["enabled"] = False
        else:
            if w["state"] == "running":
                raise HTTPException(409, "正在检查此信息源")
            w.update(
                enabled=True,
                next_at=time.time(),
                resume=bool(w.get("space")),
                state="waiting",
            )
        put(db, "watch", key, w)
        return w


@router.put("/{key}")
def edit(key: str, b: Watch):
    with store() as db:
        w = get(db, "watch", key)
        if not w:
            raise HTTPException(404, "信息源不存在")
        if w["state"] == "running":
            raise HTTPException(409, "请等待当前检查完成")
        if w["target"] != b.target or w["kind"] != b.kind:
            w.update(space=None, resume=False)
        w.update(**b.model_dump(), next_at=time.time(), state="waiting", note="")
        put(db, "watch", key, w)
        return w


def modify(key, **changes):
    with store() as db:
        w = get(db, "watch", key)
        w.update(changes)
        put(db, "watch", key, w)
        return w


class NeedsUser(ValueError):
    pass


def browser_read(w):
    if not os.getenv("TRACKJOB_DESKTOP_URL") and not shutil.which("ego-browser"):
        raise NeedsUser(
            "请在已连接 Mac 桌面浏览器的工作台检查网站，或将公开页面作为资源链接添加"
        )
    origin = urlsplit(w["target"])
    args = {
        "name": "TrackJob · 来源 " + w["id"],
        "origins": [origin.scheme + "://" + origin.netloc],
        "space": w["space"],
        "resume": w["resume"],
    }
    res = browser_action(
        {**args, "op": "source", "url": w["target"], "selector": w["selector"]}
    )
    modify(
        w["id"],
        space=res["space"] if not res["ok"] or res["result"].get("login") else None,
        resume=False,
    )
    if not res["ok"] or res["result"].get("login"):
        raise NeedsUser(
            "请在 ego-browser 工作空间 "
            + str(res["space"])
            + " 登录或确认推送页面，再点击立即检查"
        )
    return res["result"]


def page_rows(payload, w):
    jobs = []

    def visit(obj):
        if isinstance(obj, list):
            for child in obj:
                visit(child)
        elif isinstance(obj, dict):
            if "@graph" in obj:
                visit(obj["@graph"])
            if obj.get("@type") == "JobPosting":
                org = obj.get("hiringOrganization") or {}
                jobs.append(
                    {
                        "company": org.get("name", "")
                        if isinstance(org, dict)
                        else str(org),
                        "title": obj.get("title"),
                        "url": urljoin(w["target"], obj["url"])
                        if obj.get("url")
                        else "",
                        "description": re.sub(
                            "<[^>]+>", " ", str(obj.get("description") or "")
                        ),
                    }
                )

    for ld in payload.get("ld", []):
        try:
            visit(json.loads(ld))
        except ValueError:
            continue
    if jobs:
        return jobs
    if not payload.get("text", "").strip():
        raise NeedsUser("页面没有可读取的岗位，请核对页面或内容选择器")
    if w["company"]:
        payload = {**payload, "source_company": w["company"]}
    return source_extract(json.dumps(payload, ensure_ascii=False), w)


def source_extract(text, w):
    stamp = digest(
        [w["target"], w["company"], os.getenv("TRACKJOB_INTAKE_MODEL"), text]
    )
    with store() as db:
        cached = get(db, "watch_extract", w["id"])
    if cached and cached["fingerprint"] == stamp:
        return cached["rows"]
    result = extract(Intake(kind="jobs", text=text, use_ai=True))
    if result["errors"]:
        raise NeedsUser("提取结果缺少可核对的公司或岗位，请检查来源页面")
    with store() as db:
        put(
            db, "watch_extract", w["id"], {"fingerprint": stamp, "rows": result["rows"]}
        )
    return result["rows"]


def read(w):
    if w["kind"] == "website":
        return page_rows(browser_read(w), w)
    if w["kind"] == "file":
        folder = inbox().resolve()
        path = (folder / w["target"]).resolve()
        if path.parent != folder or not path.is_file():
            raise NeedsUser("来源文件不存在，请上传或更新同名 JSON 文件")
        with path.open("rb") as f:
            raw = f.read(MAX_BYTES + 1)
    else:
        with httpx.stream(
            "GET", w["target"], follow_redirects=True, timeout=25, trust_env=False
        ) as res:
            if res.status_code in (401, 403):
                raise NeedsUser("此链接需要登录，请改用网站或推送页类型")
            res.raise_for_status()
            data = bytearray()
            for part in res.iter_bytes():
                data.extend(part)
                if len(data) > MAX_BYTES:
                    raise ValueError("资源超过 3 MB")
            raw = bytes(data)
    if len(raw) > MAX_BYTES:
        raise ValueError("资源超过 3 MB")
    text = raw.decode("utf-8-sig")
    rows = structured(text)
    if rows is not None:
        records = [
            {
                **entry,
                "company": entry.get("company") or entry.get("公司") or w["company"],
            }
            if isinstance(entry, dict)
            else entry
            for entry in rows
        ]
        if all(mapped(entry, "jobs") for entry in records):
            return records
        return source_extract(json.dumps(records, ensure_ascii=False), w)
    if w["kind"] == "file" or text.lstrip().startswith(("{", "[")):
        payload = {"source_company": w["company"], "data": json.loads(text)}
        return source_extract(json.dumps(payload, ensure_ascii=False), w)
    if "<rss" in text[:1000] or "<feed" in text[:1000]:
        tree = ElementTree.fromstring(text)
        entries = tree.findall(".//item") + tree.findall(".//{*}entry")
        return [
            {
                "title": e.findtext("{*}title"),
                "company": w["company"],
                "url": (
                    e.findtext("{*}link")
                    or next(
                        (
                            n.get("href", "")
                            for n in e.findall("{*}link")
                            if n.get("rel", "alternate") == "alternate"
                        ),
                        "",
                    )
                ),
                "description": e.findtext("{*}description")
                or e.findtext("{*}summary")
                or "",
            }
            for e in entries
        ]
    from html.parser import HTMLParser

    class Page(HTMLParser):
        def __init__(self):
            super().__init__()
            self.ld = []
            self.words = []
            self.links = []
            self.script = ""
            self.buffer = []

        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            if tag in ("script", "style"):
                self.script = (
                    "ld" if a.get("type") == "application/ld+json" else "ignore"
                )
                self.buffer = []
            if tag == "a" and a.get("href"):
                self.links.append(urljoin(w["target"], a["href"]))

        def handle_endtag(self, tag):
            if tag in ("script", "style"):
                if self.script == "ld":
                    self.ld.append("".join(self.buffer))
                self.script = ""

        def handle_data(self, s):
            if self.script == "ld":
                self.buffer.append(s)
            elif not self.script:
                self.words.append(s)

    page = Page()
    page.feed(text)
    return page_rows(
        {
            "text": " ".join(page.words)[:40000],
            "ld": page.ld,
            "links": page.links[:300],
        },
        w,
    )


def is_enabled(key):
    with store() as db:
        return get(db, "watch", key)["enabled"]


def recover(w):
    key = w["scan_id"]
    if key:
        try:
            old = client.server("GET", "/scans/" + key)
            if old["state"] == "running":
                body = {
                    k: v
                    for k, v in old.items()
                    if k not in ("id", "created", "updated", "stop_requested")
                }
                body.update(
                    state="failed",
                    stage="执行器重启，上次检查中断",
                    revision=old["revision"] + 1,
                )
                client.server("PUT", "/scans/" + key, body)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code != 404:
                raise
    modify(
        w["id"],
        state="failed",
        note="执行器重启，等待再次检查",
        next_at=time.time() + 30,
    )


def run_watch(w):
    scan = ScanProgress(w["name"])
    key = w["id"]
    with store() as db:
        current = get(db, "watch", key)
        if (
            not current["enabled"]
            or current["next_at"] > time.time()
            or current["state"] == "needs_user"
        ):
            return
        w = dict(current)
        current.update(state="running", scan_id=scan.id, note="")
        put(db, "watch", key, current)
    state = "completed"
    note = ""
    try:
        with scan:
            records = read(w)
            scan.data["total"] = len(records)
            scan.send("核对岗位和历史指纹")
            for i, raw in enumerate(records):
                if scan.stop or not is_enabled(key):
                    scan.stop = True
                    break
                try:
                    row = normalize(
                        {
                            **raw,
                            "company": raw.get("company")
                            or raw.get("公司")
                            or w["company"],
                        }
                    )
                    ident = (
                        row["external_id"]
                        or row["url"]
                        or [row["company"], row["title"], row["location"]]
                    )
                    k = digest([key, ident])
                    stamp = digest(row)
                    with store() as db:
                        old = get(db, "watch_seen", k)
                    if old == stamp:
                        scan.data["unchanged"] += 1
                    else:
                        saved = save_row(row, "jobs", "订阅/" + key, w["name"])
                        with store() as db:
                            put(db, "watch_seen", k, stamp)
                        scan.data["changed"] += 1
                        if saved["action"] == "created":
                            scan.data["added"] = scan.data.get("added", 0) + 1
                except (ValueError, TypeError, AttributeError):
                    scan.data["needs_detail"] += 1
                scan.update(i + 1, scan.data)
            if scan.stop:
                state = "stopped"
            if scan.data["needs_detail"]:
                note = "部分条目缺少公司、岗位或有效链接"
    except NeedsUser as exc:
        state = "needs_user"
        note = str(exc)
    except Exception as exc:
        state = "failed"
        note = (
            str(exc)[:180]
            if isinstance(exc, ValueError)
            else "读取失败，请检查链接、文件、模型或桌面连接"
        )
    modify(
        key,
        state=state,
        note=note,
        last_at=time.time(),
        next_at=time.time() + w["minutes"] * 60,
    )


def scheduler(stop: threading.Event):
    with (root() / "watch-scheduler.lock").open("a") as lock:
        while not stop.is_set():
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                stop.wait(2)
                continue
            for w in items("watch").values():
                if w["state"] == "running":
                    while not stop.is_set():
                        try:
                            recover(w)
                            break
                        except httpx.HTTPError:
                            if stop.wait(3):
                                return
            while not stop.is_set():
                due = [
                    w
                    for w in items("watch").values()
                    if w["enabled"]
                    and w["state"] != "needs_user"
                    and w["next_at"] <= time.time()
                ]
                if not due:
                    stop.wait(2)
                    continue
                run_watch(min(due, key=lambda w: w["next_at"]))
