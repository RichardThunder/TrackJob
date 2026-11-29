from time import monotonic
from uuid import uuid4

from . import client


class ScanProgress:
    def __init__(self, source, scan_id=None):
        self.id = scan_id or str(uuid4())
        self.data = {
            "source": source[:120],
            "revision": 0,
            "state": "running",
            "stage": "准备读取",
            "total": None,
            "processed": 0,
            "added": 0,
            "changed": 0,
            "unchanged": 0,
            "needs_detail": 0,
            "errors": 0,
        }
        self.sent = 0
        self.stop = False

    def send(self, stage, state="running"):
        self.data.update(
            stage=stage[:240], state=state, revision=self.data["revision"] + 1
        )
        result = client.server("PUT", "/scans/" + self.id, self.data)
        self.stop = result["stop_requested"]
        self.sent = monotonic()

    def update(self, index, report):
        self.data.update(
            processed=index,
            **{
                k: report[k] for k in ("changed", "unchanged", "needs_detail", "errors")
            },
        )
        if index % 20 == 0 or monotonic() - self.sent >= 2:
            self.send("读取和去重岗位")

    def __enter__(self):
        self.send("开始读取信息源")
        return self

    def __exit__(self, typ, exc, tb):
        if typ:
            self.send("读取失败，请检查来源或执行器日志", "failed")
        else:
            self.send(
                "已停止" if self.stop else "处理完成",
                "stopped" if self.stop else "completed",
            )
