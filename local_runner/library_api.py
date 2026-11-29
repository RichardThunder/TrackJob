import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from . import profile
from .client import sync
from .storage import get, items, store

router = APIRouter(tags=["资料库"])


@router.get("/library")
def library():
    return {
        "drafts": [
            {"id": k, "issues": v["issues"]} for k, v in items("drafts").items()
        ],
        "materials": [
            {k: v[k] for k in ("id", "name", "purpose", "school")}
            for v in items("materials").values()
        ],
        "versions": list(items("versions")),
        "pending": list(items("outbox")),
        "scans": list(items("scans").values())[-10:],
        "targets": [
            {"url": v["url"], "account": v["account"]}
            for v in items("targets").values()
        ],
    }


@router.post("/materials")
def upload(
    file: UploadFile = File(...), purpose: str = Form("resume"), school: str = Form("")
):
    raw = file.file.read(25_000_001)
    if len(raw) > 25_000_000:
        raise HTTPException(413, "文件超过 25 MB")
    try:
        return profile.ingest(file.filename or "", raw, purpose, school)
    except Exception as exc:
        raise HTTPException(422, "无法解析材料，请检查类型、模型或 OCR 配置") from exc


@router.get("/drafts/{id}")
def draft(id: str):
    with store() as db:
        d = get(db, "drafts", id)
    if not d:
        raise HTTPException(404, "草稿不存在")
    return d


@router.patch("/drafts/{id}")
def edit(id: str, body: dict):
    try:
        return profile.edit(id, body["revision"], body["changes"])
    except (KeyError, ValueError) as e:
        raise HTTPException(409, str(e))


@router.post("/drafts/{id}/publish")
def publish(id: str, body: dict):
    try:
        v = profile.publish(id, body.get("material_ids", []))
    except ValueError as e:
        raise HTTPException(422, str(e))
    try:
        sync()
    except (KeyError, OSError, httpx.HTTPError):
        pass
    return {"version_id": v, "pending": v in items("outbox")}


@router.post("/sync")
def resend():
    try:
        sync()
    except Exception:
        raise HTTPException(503, "请检查执行器凭证和工作台连接")
    return {"ok": True}


@router.post("/sources")
def source(file: UploadFile = File(...), profile_version: str = Form(...)):
    import tempfile

    from .sources import import_source
    from .storage import root

    raw = file.file.read(20_000_001)
    if len(raw) > 20_000_000:
        raise HTTPException(413, "快照文件过大")
    with tempfile.NamedTemporaryFile(dir=root(), suffix=".json") as f:
        f.write(raw)
        f.flush()
        try:
            return import_source(f.name, profile_version)
        except Exception as exc:
            raise HTTPException(422, "请核对快照格式和资料版本") from exc


@router.post("/moka")
def moka(body: dict):
    import json
    import tempfile

    from .adapters.moka import inspect_job
    from .sources import import_source
    from .storage import root

    try:
        job = inspect_job(body["url"], body["company"], body["location"], body["kind"])
        with tempfile.NamedTemporaryFile(mode="w", dir=root(), suffix=".json") as f:
            json.dump(job, f)
            f.flush()
            return import_source(f.name, body["profile_version"])
    except Exception as exc:
        raise HTTPException(
            422, "未能读取或匹配 Moka 岗位，请核对链接及工作空间"
        ) from exc


@router.get("/targets")
def target_list():
    return [
        {"url": v["url"], "account": v["account"]} for v in items("targets").values()
    ]


@router.put("/targets")
def target_form(body: dict):
    from .targets import save

    try:
        return save(body)
    except ValueError as exc:
        raise HTTPException(
            422, "配置字段无效，请核对岗位、账号、邮箱或网页定位"
        ) from exc
