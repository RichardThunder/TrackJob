"""Create synthetic materials and a reviewed browser target for an isolated demo."""

from pathlib import Path
import json, os, shutil, uuid
import pymupdf
from . import client
from .profile import ingest, publish
from .sources import import_source
from .storage import root


def prepare(base):
    session = uuid.uuid4().hex[:12]
    url = base.rstrip("/") + "/" + session + ".html"
    site = root() / "site"
    site.mkdir(exist_ok=True)
    shutil.copy(
        Path(__file__).resolve().parents[1] / "tests/fixtures/recruitment_form.html",
        site / (session + ".html"),
    )
    obj = {
        "基本信息": {"姓名": "示例申请人"},
        "技能": {"语言": "Python"},
        "教育经历": [
            {"国家": "中国", "学校": "示例学院", "学历": "本科", "结束时间": "2023-06"},
            {"国家": "中国", "学校": "示例大学", "学历": "硕士", "结束时间": "2025-06"},
        ],
    }
    d = ingest("示例资料.json", json.dumps(obj, ensure_ascii=False).encode())
    pdf = pymupdf.open()
    pdf.new_page().insert_text((50, 60), "Demo applicant - Python")
    m = ingest("sample-cv.pdf", pdf.tobytes(), "attachment")
    v = publish(d["id"], [m["id"]])
    client.sync()
    source = root() / ("demo-" + session + ".json")
    source.write_text(
        json.dumps(
            {
                "source": "demo",
                "external_id": session,
                "company": "仿真招聘 " + session,
                "title": "Python 后端开发",
                "description": "使用 Python 开发后端服务",
                "location": "上海",
                "kind": "实习",
                "url": url,
            },
            ensure_ascii=False,
        )
    )
    result = import_source(source, v)
    if result["errors"]:
        raise ValueError("示例岗位导入失败")
    target = {
        "account": "演练账号",
        "origin": base,
        "url": url,
        "title_selector": "#title",
        "account_selector": "#account",
        "account_text": "演练账号",
        "upload": "#upload",
        "selected_files": "#files .file",
        "parsed_marker": "#files .file",
        "form_marker": "#form",
        "preview": "#preview",
        "submit": "#submit",
        "receipts": ".receipt",
        "receipt_phrase": "已投递",
        "blocks": [
            {
                "section": "教育经历",
                "identity": ["学校", "学历"],
                "verify": ["学校", "学历", "结束时间"],
                "add": "#add",
                "root": "#edu",
                "rows": ".saved",
                "fields": {
                    "#country": "国家",
                    "#school": "学校",
                    "#degree": "学历",
                    "#end": "结束时间",
                },
                "dependencies": {"#country": "#school[data-loaded]"},
                "save": "#save",
            }
        ],
    }
    targets = root() / "demo-targets.json"
    configs = json.loads(targets.read_text()) if targets.exists() else {}
    configs[url] = target
    targets.write_text(json.dumps(configs, ensure_ascii=False))
    return {
        "profile": v,
        "material": m["id"],
        "url": url,
        "file": "sample-cv.pdf",
        "account": "演练账号",
        "target_file": str(targets),
    }


if __name__ == "__main__":
    print(
        json.dumps(
            prepare(os.getenv("TRACKJOB_FIXTURE_URL", "http://127.0.0.1:8792")),
            ensure_ascii=False,
        )
    )
