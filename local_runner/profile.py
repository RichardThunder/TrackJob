import json, os, re, subprocess, tempfile
from pathlib import Path
from .storage import root, digest, store, get, put
from .model_adapter import ask


def flatten(value, path=""):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from flatten(v, f"{path}.{k}" if path else k)
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from flatten(v, f"{path}[{i}]")
    elif value is not None and value != "":
        yield path, str(value)


def fact(path, value, ref, scope="global", state="extracted"):
    return {
        "path": path,
        "value": value,
        "source_ref": ref,
        "scope": scope,
        "verification": state,
        "precision": "month"
        if re.fullmatch(r"\d{4}[-/]\d{1,2}", value)
        else "day"
        if re.fullmatch(r"\d{4}[-/]\d{1,2}[-/]\d{1,2}", value)
        else None,
    }


def extract(path, material):
    suffix = path.suffix.lower()
    if suffix == ".json":
        obj = json.loads(path.read_bytes())
        if not isinstance(obj, dict):
            raise ValueError("填表 JSON 须为对象")
        facts = []
        for key, val in flatten(obj):
            scope = (
                "review"
                if key.startswith(
                    ("申请专用偏好", "补充经历确认", "待补信息", "填写规则", "来源")
                )
                else "global"
            )
            facts.append(fact(key, val, material + "#" + key, scope))
        return facts, {f["path"]: f["value"] for f in facts}, []
    spans = {}
    issues = []
    if suffix == ".pdf":
        import pymupdf

        with pymupdf.open(path) as doc:
            for i, page in enumerate(doc):
                ref = "p" + str(i + 1)
                text = page.get_text(sort=True).strip()
                if len(text) < 12:
                    with store() as db:
                        text = get(db, "ocr", material + ref, "")
                    if not text:
                        try:
                            pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2))
                            result = subprocess.run(
                                [
                                    "tesseract",
                                    "stdin",
                                    "stdout",
                                    "-l",
                                    os.getenv("TRACKJOB_OCR_LANG", "chi_sim+eng"),
                                ],
                                input=pix.tobytes("png"),
                                capture_output=True,
                                timeout=40,
                            )
                            text = result.stdout.decode().strip()
                            if (
                                result.returncode
                                or not text
                                or b"Failed loading language" in result.stderr
                            ):
                                issues.append(ref + " OCR 需复核或安装对应语言包")
                            elif text:
                                with store() as db:
                                    put(db, "ocr", material + ref, text)
                        except (OSError, subprocess.TimeoutExpired):
                            issues.append(ref + " OCR 未完成")
                spans[ref] = text
    elif suffix == ".docx":
        from docx import Document

        doc = Document(path)
        spans.update(
            {
                "段落" + str(i + 1): p.text
                for i, p in enumerate(doc.paragraphs)
                if p.text.strip()
            }
        )
        for i, table in enumerate(doc.tables):
            for j, row in enumerate(table.rows):
                spans[f"表{i + 1}行{j + 1}"] = " | ".join(c.text for c in row.cells)
    else:
        raise ValueError("支持 PDF、DOCX 或填表 JSON")
    facts = []
    for ref, text in spans.items():
        if not text.strip():
            continue
        key = digest(
            [
                material,
                ref,
                text,
                os.getenv("TRACKJOB_MODEL"),
                os.getenv("TRACKJOB_MODEL_URL"),
                "extract-v1",
            ]
        )
        with store() as db:
            parsed = get(db, "parsed", key)
        if parsed is None:
            answer = ask(
                "extract",
                "从简历提取 {facts:[{path,value}]}。value 必须是原文子串。用 基本信息.姓名、教育经历[0].学校、工作与实习经历[0].性质 等路径。条目跨页身份不清时保留原文供复核。",
                text,
            )
            parsed = [
                (str(x["path"]), str(x["value"]))
                for x in (answer or {}).get("facts", [])
                if x.get("path") and x.get("value") and str(x["value"]) in text
            ]
            if not parsed:
                for line in text.splitlines():
                    m = re.fullmatch(r"\s*([^:：|]{1,50})\s*[:：|]\s*(.+)", line)
                    if m:
                        parsed.append((m[1].strip(), m[2].strip()))
            if parsed:
                with store() as db:
                    put(db, "parsed", key, parsed)
        facts.extend(fact(k, v, material + "#" + ref) for k, v in parsed)
    if not facts:
        issues.append("请从原文补录字段，或配置模型后重新解析")
    return facts, spans, issues


def ingest(name, raw, purpose="resume", school=""):
    ext = Path(name).suffix.lower()
    if ext not in {".docx", ".pdf", ".json"}:
        raise ValueError("不支持的文件格式")
    mid = digest(raw)
    path = root() / (mid + ext)
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=root(), delete=False) as tmp:
            tmp.write(raw)
        os.replace(tmp.name, path)
    key = digest([mid, purpose, school])[:32]
    with store() as db:
        put(
            db,
            "materials",
            key,
            {
                "id": key,
                "name": Path(name).name,
                "file": path.name,
                "purpose": purpose,
                "school": school,
            },
        )
        previous = get(db, "drafts", key)
    if previous and not previous.get("issues"):
        return previous
    if purpose == "resume":
        facts, spans, issues = extract(path, key)
    else:
        facts, spans, issues = [], {}, []
    with store() as db:
        prior = get(db, "versions", get(db, "meta", "latest", ""), {})
        saved = {
            (x["path"], x["scope"]): x
            for x in prior.get("facts", [])
            if x["verification"] == "confirmed"
        }
        conflicts = []
        merged = {}
        for f in facts:
            k = (f["path"], f["scope"])
            base = saved.get(k) or merged.get(k)
            if base and base["value"] != f["value"]:
                conflicts.append(
                    {
                        "path": f["path"],
                        "scope": f["scope"],
                        "previous": base["value"],
                        "incoming": f["value"],
                        "source_ref": f["source_ref"],
                    }
                )
            merged[k] = base or f
        if purpose == "resume":
            merged.update(saved)
        if previous:
            for f in previous["facts"]:
                if f["verification"] == "confirmed":
                    merged[(f["path"], f["scope"])] = f
        prior_values = {
            (x["path"], x["scope"]): x["value"] for x in prior.get("facts", [])
        }
        changes = [
            {
                "path": k[0],
                "scope": k[1],
                "before": prior_values.get(k),
                "after": f["value"],
            }
            for k, f in merged.items()
            if prior_values.get(k) != f["value"]
        ]
        changes.extend(
            {"path": k[0], "scope": k[1], "before": v, "after": None}
            for k, v in prior_values.items()
            if k not in merged
        )
        draft = {
            "changes": changes,
            "id": key,
            "facts": list(merged.values()),
            "spans": spans,
            "issues": issues,
            "conflicts": conflicts,
            "revision": (previous or {}).get("revision", 0) + 1,
        }
        put(db, "drafts", key, draft)
    return draft


def edit(id, revision, changes):
    with store() as db:
        d = get(db, "drafts", id)
        if not d or d["revision"] != revision:
            raise ValueError("草稿已变化，请重新读取")
        facts = {(x["path"], x["scope"]): x for x in d["facts"]}
        for c in changes:
            k = c["path"].strip()
            if not k:
                raise ValueError("字段路径不能为空")
            scope = c.get("scope", "global")
            facts[(k, scope)] = fact(
                k, c["value"], "本人确认/" + id, scope, "confirmed"
            )
            d["conflicts"] = [
                x
                for x in d["conflicts"]
                if (x["path"], x.get("scope", "global")) != (k, scope)
            ]
        d.update(facts=list(facts.values()), revision=revision + 1)
        put(db, "drafts", id, d)
        return d


def publish(id, material_ids):
    with store() as db:
        d = get(db, "drafts", id)
        if not d or not d["facts"]:
            raise ValueError("请先提供简历事实")
        for key in material_ids:
            if not get(db, "materials", key):
                raise ValueError("附件不存在")
        conflict = {(x["path"], x.get("scope", "global")) for x in d["conflicts"]}
        facts = [
            f
            for f in d["facts"]
            if (f["path"], f["scope"]) not in conflict
            or f["verification"] == "confirmed"
        ]
        if not facts:
            raise ValueError("请处理字段冲突")
        payload = {
            "facts": facts,
            "draft": id,
            "materials": sorted(set([id, *material_ids])),
        }
        version = digest(payload)
        if not get(db, "versions", version):
            put(
                db,
                "versions",
                version,
                {**payload, "parent": get(db, "meta", "latest")},
            )
            put(db, "meta", "latest", version)
        put(
            db,
            "outbox",
            version,
            {
                "version_id": version,
                "materials": payload["materials"],
                "material_info": [
                    {
                        "id": m["id"],
                        "purpose": m["purpose"],
                        "extension": Path(m["file"]).suffix.lstrip("."),
                    }
                    for k in payload["materials"]
                    if (m := get(db, "materials", k))
                ],
            },
        )
        return version
