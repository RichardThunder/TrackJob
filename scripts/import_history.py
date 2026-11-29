"""Preview or import a private Markdown application ledger via TrackJob REST."""

import argparse
import hashlib
import json
import os
import re
import shutil
import urllib.request
from pathlib import Path

LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
CLOCK = re.compile(r"(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)")
JOB_LINK = ("岗位直链", "官网直链", "岗位链接", "官方岗位链接")
LOC = ("地点", "城市", "官网地点", "可选城市")
SOURCE = "历史投递记录"


def first(row, *keys):
    return next((row[k] for k in keys if row.get(k)), "")


def url(cell):
    found = LINK.search(cell)
    if found and found[2].startswith(("https://", "http://")):
        return found[2]
    return cell.strip() if cell.strip().startswith(("http://", "https://")) else ""


def stage(raw):
    if re.search("简历筛选中|简历初筛|官网应聘记录显示初筛|筛选待评估|简历评估中", raw):
        return "screening"
    if re.search("已投递|已收到申请|已成功提交申请|已向对方发送简历", raw):
        return "submitted"
    if re.search("待完成|待确认|填写中|已填写|已上传|待本人手动登录|待核实", raw):
        return "unknown"
    return None


def parse(path):
    lines = path.read_text().splitlines()
    jobs, report, header = {}, [], []
    section = ""

    def add(company, title, location, link, raw, fields, n, references=()):
        if not (company and title):
            report.append([n, section, "需核对：缺少公司或岗位"])
            return
        key = link or f"{section}/{company}/{title}"
        job = jobs.setdefault(
            key,
            dict(
                company=company,
                title=title,
                location=location,
                url=link or None,
                metadata={"source": SOURCE, "history": []},
            ),
        )
        history = job["metadata"]["history"]
        entry = {
            "file": path.name,
            "section": section,
            "line": n,
            "status_text": raw,
            **fields,
        }
        history.append(entry)
        if references:
            entry["references"] = list(references)
        report.append([n, section, "关联已有岗位" if len(history) > 1 else "解析岗位"])

    for n, original in enumerate(lines, 1):
        line = original.strip()
        if line.startswith("#"):
            if line.startswith("## "):
                section = line[3:]
            header = []
            continue
        if not line:
            header = []
            continue
        if line.startswith("|"):
            cells = [x.strip().replace("**", "") for x in line.strip("|").split("|")]
            if not header:
                header = cells
                continue
            if all(re.fullmatch(r"[-: ]+", x) for x in cells):
                continue
            if len(header) != len(cells):
                report.append([n, section, "需核对：列数不符"])
                continue
            row = dict(zip(header, cells))
            company = first(row, "公司", "招聘方")
            if not company:
                company = next(
                    (v for v in ("哔哩哔哩", "腾讯音乐") if section.startswith(v)), ""
                )
            title = first(row, "岗位", "校招岗位", "岗位及城市")
            location = first(row, *LOC)
            if "岗位及城市" in row:
                parts = re.split("[；，]", title, maxsplit=1)
                if len(parts) == 2:
                    title, location = parts
            link = url(first(row, *JOB_LINK))
            if "岗位与岗位链接" in row:
                label = LINK.search(row["岗位与岗位链接"])
                title = (
                    label[1] if label else row["岗位与岗位链接"].split("（岗位直链")[0]
                )
                link = url(row["岗位与岗位链接"])
                raw = row["最近核实的状态"]
                fields = {
                    "官网申请日期": row["官网投递日期"],
                    "应聘记录入口": row["应聘记录入口"],
                    "原始阶段": raw,
                    "首次核实／最近复核时间": row["首次核实／最近复核时间"],
                }
                if "截图文件时间" in fields["首次核实／最近复核时间"]:
                    fields["证据时间说明"] = fields.pop("首次核实／最近复核时间")
                refs = [v for _, v in LINK.findall(row["截图或其他证据"])]
                add(
                    company,
                    title,
                    row["地点／志愿"],
                    link,
                    "官网记录：简历筛选中" if raw == "筛选中" else "已投递；" + raw,
                    fields,
                    n,
                    refs,
                )
                continue
            if not link:
                matches = [
                    j
                    for j in jobs.values()
                    if j["company"] == company
                    and (
                        title == j["title"]
                        or title.startswith(j["title"] + "（")
                        or (
                            company == "远景能源"
                            and title.replace("，上海", "") == j["title"]
                        )
                    )
                ]
                if len(matches) == 1:
                    link = matches[0]["url"]
                else:
                    report.append([n, section, "需核对：缺少岗位直链或唯一关联"])
                    continue
            raw = first(row, "状态", "当前状态")
            evidence = first(row, "成功截图", "证据位置", "证据", "证据与下一步")
            fields = {
                k: v
                for k, v in row.items()
                if "核实时间" in k or k in ("官网申请日期", "应聘记录入口", "应聘记录")
            }
            refs = [v for _, v in LINK.findall(evidence + " " + raw)]
            add(company, title, location, link, raw, fields, n, refs)
            continue
        header = []
        bullet = re.match(r"- \*\*(.+?)：(.+?)\*\*：(.+)", line)
        if bullet and "药" in section:
            company, title, text = bullet.groups()
            company = re.sub(r" J\d+$", "", company)
            parts = title.split("，", 1)
            joburl = next((v for label, v in LINK.findall(text) if label == "岗位"), "")
            refs = [v for label, v in LINK.findall(text) if "截图" in label]
            if "未提交。" in text:
                raw = "未提交"
            elif "简历初筛中" in text:
                raw = "官网记录：简历初筛中"
            elif "已成功提交申请" in text:
                raw = "官网已成功提交申请"
            elif "已向对方发送简历" in text:
                raw = "平台回执：已向对方发送简历"
            else:
                report.append([n, section, "需核对：无法确认进度"])
                continue
            day = DATE.search(text)
            add(
                company,
                parts[0],
                parts[1] if len(parts) > 1 else "",
                joburl,
                raw,
                {},
                n,
                refs,
            )
        elif "扩展车企线索" in line and "VCTC" in line:
            for company, chunk in zip(
                ("大众中国 VCTC", "吉利"), line.split("吉利官网", 1)
            ):
                links = LINK.findall(chunk)
                if not links or "已成功提交申请" not in chunk:
                    continue
                check = re.search(
                    r"首次成功核实时间 (\d{4}-\d\d-\d\d \d\d:\d\d)", chunk
                )
                fields = (
                    {"首次成功核实时间": check[1], "官网申请日期": check[1][:10]}
                    if check
                    else {}
                )
                add(
                    company,
                    links[0][0],
                    "上海" if company == "吉利" else "",
                    links[0][1],
                    "已成功提交申请",
                    fields,
                    n,
                    [v for label, v in links if "截图" in label],
                )
        else:
            report.append([n, section, "需人工核对：叙述段落，保留原文位置"])
    report = [[*entry, lines[entry[0] - 1]] for entry in report]
    return enrich(path, list(jobs.values()), report), report


def enrich(path, jobs, report):
    """Enrich only explicit, attributable facts; retain every source passage for review."""
    lines = path.read_text().splitlines()

    def add_entry(job, n, text, **facts):
        entry = {
            "file": path.name,
            "line": n,
            "section": "叙述补充",
            "status_text": facts.pop("status_text", text),
            "legacy_text": text,
            **facts,
        }
        job["metadata"]["history"].append(entry)

    for n, text in enumerate(lines, 1):
        if text.startswith("投递结果核实：") and "15038" in text:
            for j in jobs:
                if "post-details?id=15038" in (j.get("url") or ""):
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="已投递；简历已投递",
                        官网申请日期="2026-11-02 15:24",
                        状态核实时间="2026-11-02 15:26",
                        references=[v for _, v in LINK.findall(text)],
                    )
        elif text.startswith("字节投递核实（2026-11-01）"):
            for j in jobs:
                if "7667885791859837237" in (j.get("url") or ""):
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="已投递；官网成功页确认",
                        官网申请日期="2026-11-01",
                        状态核实时间="2026-11-01 13:03",
                        references=[v for _, v in LINK.findall(text)],
                    )
        elif text.startswith("申请进度：OPPO"):
            for j in jobs:
                if j["company"] == "vivo" and "AI架构" in j["title"]:
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="已投递；简历初筛中",
                        官网申请日期="2026-11-01 23:05",
                    )
                elif j["company"] == "荣耀" and "AI软件开发" in j["title"]:
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="待完成；尚未提交",
                        状态核实日期="2026-11-02",
                    )
        elif text.startswith("小鹏 3 个职位均于"):
            for j in jobs:
                if j["company"] == "小鹏" and stage(
                    j["metadata"]["history"][-1]["status_text"]
                ):
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="已投递；简历已收到",
                        官网申请日期="2026-11-03",
                        核实时间范围="2026-11-03 12:48–12:55（约）",
                    )
        elif text.startswith("蔚来 #2、#3 于"):
            for j in jobs:
                if j["company"] == "蔚来" and (
                    "资源服务" in j["title"]
                    or "校招-AI" in j["title"]
                    and "平台研发" not in j["title"]
                ):
                    if stage(j["metadata"]["history"][-1]["status_text"]):
                        add_entry(
                            j,
                            n,
                            text,
                            status_text="已投递；简历已收到",
                            官网申请日期="2026-11-03",
                            提交时间范围="2026-11-03 17:40–17:44（约）",
                        )
        elif text.startswith("蔚来 #1 在原任务空间"):
            for j in jobs:
                if j["company"] == "蔚来" and "AI平台研发" in j["title"]:
                    add_entry(
                        j, n, text, status_text="已投递", 官网申请日期="2026-11-03"
                    )
                if j["company"] == "零跑":
                    add_entry(
                        j,
                        n,
                        text,
                        status_text="已投递；简历初筛中",
                        官网申请日期="2026-11-03 13:10",
                        核实时间范围="2026-11-03 17:34 后",
                    )
        elif (
            text.startswith("|") and "2026-11-04 已投递成功" in text and "优湃" in text
        ):
            for j in jobs:
                if "优湃" in j["company"]:
                    add_entry(
                        j, n, text, status_text="已投递成功", 官网申请日期="2026-11-04"
                    )
    sibling = path.parent / "七通智能2027秋招候选-2026-11-15.md"
    if sibling.is_file() and sibling.name in path.read_text():
        for n, text in enumerate(sibling.read_text().splitlines(), 1):
            match = re.match(r"\d+\. \*\*(.+?)，(.+?)\*\*", text)
            links = LINK.findall(text)
            if not match or not links:
                continue
            title, location = match.groups()
            link = links[0][1]
            j = next((j for j in jobs if j.get("url") == link), None)
            if not j:
                j = {
                    "company": "七通智能",
                    "title": title,
                    "location": location,
                    "url": link,
                    "metadata": {"source": SOURCE, "history": []},
                }
                jobs.append(j)
            j["metadata"]["history"].append(
                {
                    "file": sibling.name,
                    "line": n,
                    "status_text": "公开职位，未投递；无正式投递渠道"
                    if title == "FDE工程师"
                    else "公开职位，未投递",
                    "legacy_text": text,
                    "状态核实日期": "2026-11-15",
                }
            )
            if title == "FDE工程师":
                for ln, line in enumerate(lines, 1):
                    if "本次官方页面核验时间为 2026-11-17" in line:
                        add_entry(
                            j,
                            ln,
                            line,
                            status_text="公开职位，未投递；无正式投递渠道",
                            状态核实日期="2026-11-17",
                        )
    sibling = path.parent / "医药行业投递进度-2026-11-13.json"
    if sibling.is_file() and sibling.name in path.read_text():
        for item in json.loads(sibling.read_text()).get("items", []):
            j = next((j for j in jobs if j.get("url") == item.get("url")), None)
            if not j:
                j = {
                    "company": item["company"],
                    "title": item["title"],
                    "location": "",
                    "url": item["url"],
                    "metadata": {"source": SOURCE, "history": []},
                }
                jobs.append(j)
            raw = (
                "已投递；简历初筛中"
                if "初筛" in item["status"]
                else "已投递"
                if item["submitted"]
                else item["status"] + "；" + item["note"]
            )
            j["metadata"]["history"].append(
                {
                    "file": sibling.name,
                    "line": None,
                    "status_text": raw,
                    "legacy_text": item["note"],
                    "官网申请日期": item.get(
                        "application_time_displayed", item.get("application_date", "")
                    ),
                    "状态核实时间": item.get("verified_at", ""),
                    "references": [item["evidence"]] if item.get("evidence") else [],
                }
            )
    return jobs


def app_payload(job):
    events = [e for e in job["metadata"]["history"] if stage(e["status_text"])]
    if not events:
        return None
    current = events[-1]
    refs = [ref for e in events for ref in e.get("references", [])]
    dates = [
        e["官网申请日期"] for e in events if DATE.search(e.get("官网申请日期", ""))
    ]
    observations = [
        (key, value)
        for e in events
        for key, value in e.items()
        if "核实时间" in key
        and "范围" not in key
        and isinstance(value, str)
        and CLOCK.search(value)
    ]
    status = stage(current["status_text"])
    source = f"{current['file']} 第 {current.get('line') or '结构化'} 行"
    applied = dates[-1] if dates else None
    clock = CLOCK.search(applied or "")
    applied_at = (
        (clock[1] + "T" + clock[2] + "+08:00")
        if clock
        else DATE.search(applied)[0]
        if applied
        else None
    )
    verified = observations[-1][1] if observations else None
    if verified and CLOCK.search(verified):
        m = CLOCK.search(verified)
        verified = m[1] + "T" + m[2] + "+08:00"
    return dict(
        status=status,
        applied_at=applied_at,
        occurred_at=verified,
        verified_at=verified,
        evidence={
            "content": current["status_text"],
            "source": source,
            "references": list(dict.fromkeys(refs)),
            "applied_at_precision": "minute"
            if clock
            else "day"
            if applied
            else "unknown",
            "verified_at": verified,
            "legacy_verification": observations,
            "url": next((r for r in refs if r.startswith("https://")), None),
        },
    )


def attach_evidence(app, source_dir, destination):
    """Serve only explicitly referenced screenshots under the source directory."""
    for ref in app["evidence"]["references"]:
        path = (source_dir / ref).resolve()
        if not path.is_relative_to(source_dir.resolve()) or not path.is_file():
            continue
        suffix = path.suffix.lower()
        if suffix not in (".png", ".jpg", ".jpeg", ".webp"):
            continue
        name = hashlib.sha256(path.read_bytes()).hexdigest() + suffix
        destination.mkdir(parents=True, exist_ok=True, mode=0o700)
        destination.chmod(0o700)
        if not (destination / name).exists():
            shutil.copyfile(path, destination / name)
        (destination / name).chmod(0o600)
        app["evidence"]["url"] = "/api/v1/evidence/" + name
        return


def request(base, token, path, body=None):
    req = urllib.request.Request(
        base.rstrip("/") + "/api/v1/" + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
        },
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument(
        "--report",
        type=Path,
        help="Private JSON preview with source lines and review reasons",
    )
    args = parser.parse_args()
    jobs, report = parse(args.file)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        with os.fdopen(
            os.open(args.report, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w"
        ) as f:
            json.dump({"jobs": jobs, "lines": report}, f, ensure_ascii=False, indent=2)
        args.report.chmod(0o600)
    apps = [app_payload(j) for j in jobs]
    print(
        json.dumps(
            {
                "jobs": len(jobs),
                "verified": sum(bool(a and a["status"] != "unknown") for a in apps),
                "pending": sum(bool(a and a["status"] == "unknown") for a in apps),
                "review_lines": sum(r[2].startswith("需") for r in report),
            },
            ensure_ascii=False,
        )
    )
    if not args.apply:
        return
    base = os.environ["TRACKJOB_BASE_URL"]
    token = os.environ["TRACKJOB_TOKEN"]
    outcomes = []
    existing = {a["job_id"] for a in request(base, token, "applications")["items"]}
    for job, app in zip(jobs, apps):
        history = job["metadata"]["history"]
        outcome = {
            "company": job["company"],
            "title": job["title"],
            "sources": [{"file": h["file"], "line": h.get("line")} for h in history],
        }
        try:
            job["url_is_detail"] = bool(job["url"])
            job["source"] = SOURCE
            if not job["url"]:
                job["external_id"] = (
                    "history:"
                    + hashlib.sha256(
                        (job["company"] + "|" + job["title"]).encode()
                    ).hexdigest()
                )
            batch = request(base, token, "jobs", {"jobs": [job]})
            if batch.get("errors") or not batch.get("items"):
                raise ValueError(batch.get("errors", "No job result"))
            result = batch["items"][0]
            if "id" not in result:
                raise ValueError(result)
            outcome["job_action"] = result.get("action", "unknown")
            outcome["job_id"] = result["id"]
            if app:
                if os.getenv("TRACKJOB_EVIDENCE_DIR"):
                    attach_evidence(
                        app, args.file.parent, Path(os.environ["TRACKJOB_EVIDENCE_DIR"])
                    )
                app["job_id"] = result["id"]
                app["idempotency_key"] = (
                    "import:v1:"
                    + hashlib.sha256(
                        json.dumps(app, sort_keys=True).encode()
                    ).hexdigest()
                )
                application = request(base, token, "applications", app)
                outcome["application_action"] = (
                    "linked" if result["id"] in existing else "created"
                )
                outcome["application_id"] = application["id"]
                existing.add(result["id"])
            else:
                outcome["application_action"] = "candidate_only"
        except Exception as exc:
            outcome["error"] = str(exc)
        outcomes.append(outcome)
        print(json.dumps(outcome, ensure_ascii=False))
    summary = {
        "created_jobs": sum(o.get("job_action") == "created" for o in outcomes),
        "linked_jobs": sum(
            o.get("job_action") in {"updated", "linked"} for o in outcomes
        ),
        "created_applications": sum(
            o.get("application_action") == "created" for o in outcomes
        ),
        "linked_applications": sum(
            o.get("application_action") == "linked" for o in outcomes
        ),
        "errors": sum("error" in o for o in outcomes),
    }
    if args.report:
        with os.fdopen(
            os.open(args.report, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w"
        ) as f:
            json.dump(
                {
                    "jobs": jobs,
                    "lines": report,
                    "outcomes": outcomes,
                    "summary": summary,
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        args.report.chmod(0o600)
    print(json.dumps(summary, ensure_ascii=False))
    if summary["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
