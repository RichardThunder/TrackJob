"""Incremental import for Shixiseng exports and individually reviewed job files."""

import argparse, json, re, time, os, fcntl
import httpx
from pathlib import Path
from . import client
from .storage import items, put, store, digest, root
from .model_adapter import ask
from .scan_progress import ScanProgress


def import_source(path, profile, grant=None, materials=(), account="", channel="web"):
    with ScanProgress("岗位快照") as scan:
        return _import(path, profile, grant, materials, account, channel, scan)


def _import(path, profile, grant, materials, account, channel, scan):
    folder = Path(path)
    if folder.is_dir():
        daily = sorted(folder.glob("实习僧岗位核查-????-??-??.json"))
        if not daily:
            return {
                "rows": 0,
                "changed": 0,
                "unchanged": 0,
                "needs_detail": 0,
                "queued": 0,
                "errors": 0,
                "coverage": [],
            }
        path = daily[-1]
    raw = json.loads(Path(path).read_text())
    if isinstance(raw, list):
        entries = raw
    elif "rows" in raw:
        entries = raw["rows"]
    elif "jobs" in raw:
        entries = raw["jobs"]
    else:
        entries = [raw]
    v = items("versions")[profile]
    facts = {
        f["path"]: f["value"]
        for f in v["facts"]
        if f["scope"] == "global"
        and re.search("技能|项目经历|工作描述|专业|课程", f["path"])
        and len(f["value"]) < 2500
    }
    report = {
        "rows": len(entries),
        "changed": 0,
        "unchanged": 0,
        "needs_detail": 0,
        "queued": 0,
        "errors": 0,
        "coverage": raw.get("queries", []) if isinstance(raw, dict) else [],
    }
    scan.data["total"] = len(entries)
    scan.send("读取和匹配岗位")
    cache = items("source_cache")
    for index, row in enumerate(entries):
        scan.update(index, report)
        if scan.stop:
            break
        if not isinstance(row, dict):
            report["needs_detail"] += 1
            continue
        title = row.get("title") or row.get("title_decoded")
        url = row.get("url")
        if not title or not url or not row.get("company"):
            report["needs_detail"] += 1
            continue
        source = row.get("source") or (
            "shixiseng" if "shixiseng.com/" in url else "official"
        )
        job = {
            "company": row["company"],
            "title": title,
            "location": row.get("location")
            or row.get("search_city")
            or row.get("city"),
            "url": url,
            "url_is_detail": True,
            "description": row.get("description") or row.get("text") or "",
            "external_id": row.get("external_id") or row.get("id"),
            "source": source,
            "data": {
                "kind": row.get("kind")
                or ("实习" if source == "shixiseng" or "实习" in title else "未知")
            },
        }
        if row.get("role_family"):
            job["data"]["role_family"] = row["role_family"]
        key = digest([source, job["external_id"] or url, profile])
        stamp = digest([job, profile, "match-v1", os.getenv("TRACKJOB_MODEL")])
        old = cache.get(key)
        try:
            if old and old["stamp"] == stamp:
                report["unchanged"] += 1
                match = old
            else:
                saved = client.server("POST", "/workflow/source-jobs", job)
                text = job["description"]
                tokens = set(
                    re.findall(r"[a-z][a-z0-9+#.]{1,}", (text + " " + title).lower())
                )
                basis = [
                    k
                    for k, v in facts.items()
                    if any(
                        re.search(
                            r"(?<![a-z])" + re.escape(t) + r"(?![a-z])", v.lower()
                        )
                        for t in tokens
                    )
                ]
                match = {
                    "job_id": saved["id"],
                    "basis": basis[:8],
                    "gaps": [] if basis else ["待核实职责与经历"],
                    "eligible": bool(text and basis),
                }
                ans = ask(
                    "match",
                    "依据岗位要求与资料字段，返回 {basis:[支持的字段路径],gaps:[未覆盖的岗位要求],eligible:boolean}。不要返回个人信息。",
                    {"description": text, "facts": facts},
                )
                if ans:
                    match["basis"] = [k for k in ans.get("basis", []) if k in facts]
                    match["eligible"] = bool(
                        match["basis"] and text and ans.get("eligible") is True
                    )
                    match["gaps"] = [str(x)[:160] for x in ans.get("gaps", [])][:8]
                client.server(
                    "POST",
                    "/workflow/matches",
                    {**match, "profile": profile, "fingerprint": stamp},
                )
                match["stamp"] = stamp
                with store() as db:
                    put(db, "source_cache", key, match)
                report["changed"] += 1
                if saved.get("action") == "created":
                    scan.data["added"] += 1
            if grant and match["eligible"]:
                try:
                    result = client.server(
                        "POST",
                        "/workflow/runs",
                        {
                            "job_id": match["job_id"],
                            "grant_id": grant,
                            "profile_version": profile,
                            "material_ids": list(materials),
                            "account_ref": account,
                            "channel": channel,
                            "idempotency_key": digest(
                                [
                                    grant,
                                    match["job_id"],
                                    profile,
                                    list(materials),
                                    channel,
                                ]
                            ),
                        },
                    )
                    if result.get("state") == "queued":
                        report["queued"] += 1
                except httpx.HTTPStatusError as e:
                    if e.response.status_code != 409:
                        raise
        except Exception:
            report["errors"] += 1
    if not scan.stop:
        scan.update(len(entries), report)
    with store() as db:
        put(db, "scans", str(Path(path).resolve()), report)
    return report


def main():
    p = argparse.ArgumentParser()
    p.add_argument("path")
    p.add_argument("--profile", required=True)
    p.add_argument("--grant")
    p.add_argument("--material", action="append", default=[])
    p.add_argument("--account", default="个人账号")
    p.add_argument("--channel", default="web")
    p.add_argument("--interval", type=int, default=0)
    a = p.parse_args()
    ownership = None
    if a.interval:
        ownership = (
            root() / ("source-" + digest(str(Path(a.path).resolve())) + ".lock")
        ).open("w")
        try:
            fcntl.flock(ownership, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            p.error("已有同一来源的日常任务")
    while True:
        result = import_source(
            a.path, a.profile, a.grant, a.material, a.account, a.channel
        )
        print(
            json.dumps(
                {k: v for k, v in result.items() if k != "coverage"}, ensure_ascii=False
            ),
            flush=True,
        )
        if not a.interval:
            break
        time.sleep(max(a.interval, 30))


if __name__ == "__main__":
    main()
