import os, tempfile, sys
from pathlib import Path
import httpx


def export(path):
    p = Path(path)
    old = p.read_text() if p.exists() else ""
    start, end = "<!-- trackjob:begin -->", "<!-- trackjob:end -->"
    if (old.count(start), old.count(end)) not in ((0, 0), (1, 1)):
        raise ValueError("已有受管区段不完整")
    r = httpx.get(
        os.environ["TRACKJOB_BASE_URL"].rstrip("/") + "/api/v1/workflow/export",
        headers={"Authorization": "Bearer " + os.environ["TRACKJOB_DEVICE_TOKEN"]},
    )
    r.raise_for_status()
    content = start + "\n" + r.text.rstrip() + "\n" + end
    if start in old:
        before, rest = old.split(start)
        _, after = rest.split(end)
        new = before + content + after
    else:
        new = old.rstrip() + "\n\n" + content + "\n"
    if new != old:
        with tempfile.NamedTemporaryFile("w", dir=p.parent, delete=False) as f:
            f.write(new)
        os.replace(f.name, p)


if __name__ == "__main__":
    export(sys.argv[1])
