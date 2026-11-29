"""Measure the same two education entries in the local Ego fixture, never submit."""

import json, sys, os, time, uuid
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch
from local_runner.blocks import fill_blocks
from local_runner.browser import Browser
from local_runner.storage import items, root


def main():
    configs = json.loads(Path(os.environ["TRACKJOB_TARGETS_FILE"]).read_text())
    series = uuid.uuid4().hex[:8]
    config = next(
        c for c in configs.values() if urlsplit(c["url"]).hostname == "127.0.0.1"
    )
    facts = next(
        v["facts"]
        for v in items("versions").values()
        if any(f["value"] == "示例学院" for f in v["facts"])
    )
    source = Path(__file__).parent / "fixtures/recruitment_form.html"
    results = []
    for repeat in range(3):
        for mode in ("逐字段", "分块冷缓存", "分块热缓存"):
            cfg = json.loads(json.dumps(config))
            rnd = uuid.uuid4().hex
            path = root() / "site" / (rnd + ".html")
            path.write_text(source.read_text().replace("学历<input", "学业层级<input"))
            url = cfg["origin"] + "/" + path.name
            run = {
                "company": "TrackJob 基准",
                "account": "演练账号",
                "job_id": "benchmark",
            }

            class MeasuredBrowser(Browser):
                def call(self, op, **args):
                    if mode == "逐字段" and op == "write" and len(args["actions"]) > 1:
                        for a in args["actions"]:
                            super().call("write", actions=[a])
                            self.read("#edu")
                        return
                    return super().call(op, **args)

            b = MeasuredBrowser(run, [cfg["origin"]])
            b.call("open", url=url)
            count = 0
            # Hide one fixture label behind an unfamiliar business term; map using
            # a deterministic model stub, then measure reuse on identical schema.
            block = cfg["blocks"][0]
            block["fields"].pop("#degree")

            # Namespace the map by trial to keep measurements independent of user data.
            cfg["origin"] = (
                cfg["origin"]
                + "#bench-"
                + series
                + str(repeat)
                + ("-baseline" if mode == "逐字段" else "")
            )

            def mapping(*args):
                nonlocal count
                count += 1
                return {"mapping": {"#degree": "学历"}}

            b.calls = 0
            start = time.monotonic()
            with patch("local_runner.blocks.ask", mapping):
                fill_blocks(b, cfg, facts, run, lambda *_: None)
            calls = b.calls
            elapsed = time.monotonic() - start
            saved = b.read(None, rows=".saved")["values"]["rows"]
            assert len(saved) == 2 and len(set(saved)) == 2
            results.append(
                dict(
                    mode=mode,
                    repeat=repeat + 1,
                    calls=calls,
                    model=count,
                    seconds=round(elapsed, 3),
                    saved=saved,
                )
            )
            b.call("finish")
            print(mode, calls, count, flush=True)
    for i in range(0, len(results), 3):
        a, b, c = results[i : i + 3]
        assert (
            a["saved"] == b["saved"] == c["saved"]
            and c["calls"] < a["calls"]
            and c["model"] == 0
        )
    dest = Path(sys.argv[1])
    dest.write_text(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
