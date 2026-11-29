import os

from .desktop import browser_action
from backend.preview_transport import preview_operation
from .storage import items, store, put


def _uses_preview(data):
    if data["space"]:
        return str(data["space"]).startswith("preview:")
    return data["op"] == "open" and bool(os.getenv("TRACKJOB_PREVIEW_URL"))


class NeedUser(Exception):
    pass


class Browser:
    def __init__(self, run, origins):
        self.key = run["company"] + "|" + run["account"]
        self.space = items("spaces").get(self.key)
        if not self.space and str(run.get("workspace")).startswith("preview:"):
            self.space = run["workspace"]
        self.resume = run.get("note") == "本人已处理，重新核实"
        self.origins = origins
        self.calls = 0

    def call(self, op, **args):
        if op not in ("handoff", "finish"):
            getattr(self, "guard", lambda: None)()
        self.calls += 1
        data = {
            "op": op,
            "space": self.space,
            "resume": self.resume,
            "name": "TrackJob · " + self.key,
            "origins": self.origins,
            **args,
        }
        try:
            action = preview_operation if _uses_preview(data) else browser_action
            out = action(data)
        except ValueError as exc:
            raise NeedUser("浏览器未返回结果，请在原工作空间核对") from exc
        self.space = out["space"]
        self.resume = False
        with store() as db:
            put(db, "spaces", self.key, None if op == "finish" else self.space)
        if not out["ok"]:
            raise NeedUser(out["reason"])
        return out["result"]

    def read(self, root=None, **selectors):
        return self.call("read", args={"root": root, "selectors": selectors})

    def click(self, selector):
        self.call("write", actions=[{"kind": "click", "selector": selector}])

    def wait(self, selector):
        self.call("wait", selector=selector)

    def receipt_image(self, config, title):
        import tempfile
        from pathlib import Path
        import pymupdf

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "receipt.png"
            measured = self.call(
                "shot",
                path=str(path),
                args={
                    "selector": config["receipts"],
                    "title": title,
                    "phrase": config["receipt_phrase"],
                },
            )
            if not measured or not path.exists():
                return None
            pix = pymupdf.Pixmap(str(path))
            width, height = measured["viewport"]
            rect = pymupdf.IRect(
                *[
                    round(
                        v * (pix.width / width if i % 2 == 0 else pix.height / height)
                    )
                    for i, v in enumerate(measured["box"])
                ]
            )
            if rect.is_empty:
                return None
            out = pymupdf.Pixmap(pix.colorspace, rect, pix.alpha)
            out.copy(pix, rect)
            return out.tobytes("png")
