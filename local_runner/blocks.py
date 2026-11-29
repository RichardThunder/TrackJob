"""One editable entry at a time; field values and mapped selectors stay on the Mac."""

import re
from .browser import NeedUser
from .storage import digest, store, get, put
from .model_adapter import ask


def groups(facts, section, job):
    result = {}
    # Apply the job-specific answer after the general answer regardless of insertion order.
    for f in sorted(facts, key=lambda item: item["scope"] == job):
        if f["scope"] not in ("global", job) or f["verification"] not in (
            "extracted",
            "confirmed",
        ):
            continue
        m = re.fullmatch(re.escape(section) + r"(?:\[(\d+)\])?\.(.+)", f["path"])
        if m:
            result.setdefault(m[1] or "0", {})[m[2]] = f["value"]
    return result


def plan_controls(controls, entry, template, site, root, tentative=None):
    known = template.get("fields", {})
    unknown = []
    mapping = {}
    for c in controls:
        if c["disabled"] or c["type"] in {"hidden", "file", "submit", "button"}:
            continue
        label = c["label"].strip().rstrip("*＊").strip()
        if c["selector"] in known:
            mapping[c["selector"]] = known[c["selector"]]
        elif label in entry:
            mapping[c["selector"]] = label
        else:
            unknown.append(c)
    if unknown:
        ids = [
            (c["selector"], c["label"], c["kind"], [o["label"] for o in c["options"]])
            for c in unknown
        ]
        key = digest([site, root, ids, sorted(entry)])
        with store() as db:
            extra = get(db, "mapping", key)
        if extra is None and tentative is not None:
            extra = tentative.get(key)
        if extra is None:
            ans = ask(
                "map",
                "根据字段标签映射到已有资料键，返回 {mapping:{selector:资料键}}。含义不确定则省略。",
                {"controls": ids, "keys": list(entry)},
            )
            extra = {
                k: v
                for k, v in (ans or {}).get("mapping", {}).items()
                if k in {c["selector"] for c in unknown} and v in entry
            }
        if tentative is not None:
            tentative[key] = extra
        mapping.update(extra)
    else:
        key = None
        extra = {}
    actions = []
    expected = {}
    for c in controls:
        if c["disabled"] or c["type"] in {"hidden", "file", "submit", "button"}:
            continue
        sel = c["selector"]
        field = mapping.get(sel)
        if not field or field not in entry:
            if c["required"]:
                raise NeedUser("缺少已确认必填资料：" + str(c["label"]))
            continue
        target = entry[field]
        expected[sel] = target
        if c["kind"] == "select":
            options = [o for o in c["options"] if target in (o["label"], o["value"])]
            if not options:
                raise NeedUser("选项需核对：" + str(c["label"]))
            expected[sel] = options[0]["value"]
            if c["value"] != expected[sel]:
                actions.append(
                    {"kind": "select", "selector": sel, "value": options[0]["label"]}
                )
        elif c["type"] in {"checkbox", "radio"}:
            if str(target).lower() not in ("是", "否", "true", "false"):
                raise NeedUser("勾选项需核对")
            desired = str(target).lower() in ("是", "true")
            expected[sel] = desired
            if c["value"] != desired:
                actions.append({"kind": "click", "selector": sel})
        elif c["value"] != target:
            if not sel:
                raise NeedUser("字段缺少唯一定位")
            actions.append({"kind": "fill", "selector": sel, "value": target})
        if actions and actions[-1]["selector"] in template.get("dependencies", []):
            break
    return actions, expected, key, extra


def fill_blocks(browser, config, facts, run, checkpoint):
    for block in config["blocks"]:
        for index, entry in groups(facts, block["section"], run["job_id"]).items():
            identity = [entry.get(k) for k in block["identity"]]
            if not all(identity):
                raise NeedUser("无法确定经历身份：" + block["section"])
            entry_key = block["section"] + "-" + index
            summaries = lambda: browser.read(None, entries=block["rows"])["values"][
                "entries"
            ]

            def saved():
                rows = [r for r in summaries() if all(v in r for v in identity)]
                if len(rows) > 1:
                    raise NeedUser("出现重复经历，请核对")
                if rows:
                    for k in block.get("verify", block["identity"]):
                        if entry.get(k) and entry[k] not in rows[0]:
                            raise NeedUser("已保存条目与资料不一致：" + k)
                return bool(rows)

            if saved():
                checkpoint(entry_key, len(identity))
                continue
            opened = browser.read(block["root"])
            if opened.get("missing"):
                browser.click(block["add"])
                browser.wait(block["root"])
            writes = {}
            tentative = {}
            for _ in range(20):
                obs = browser.read(block["root"])
                if obs.get("missing"):
                    raise NeedUser("编辑区块已变化")
                actions, expected, key, extra = plan_controls(
                    obs["controls"],
                    entry,
                    block,
                    config["origin"],
                    block["root"],
                    tentative,
                )
                if not actions:
                    if any(c["error"] for c in obs["controls"] if not c["disabled"]):
                        raise NeedUser("区块校验未通过")
                    if key and extra:
                        with store() as db:
                            put(db, "mapping", key, extra)
                    break
                batch = digest(actions)
                writes[batch] = writes.get(batch, 0) + 1
                if writes[batch] > 2:
                    raise NeedUser("批量读回仍有差异")
                browser.call("write", actions=actions)
                wait = block.get("dependencies", {}).get(actions[-1]["selector"])
                if wait:
                    browser.wait(wait)
            else:
                raise NeedUser("表单联动未稳定")
            browser.click(block["save"])
            browser.wait(block["rows"])
            if not saved():
                raise NeedUser("区块保存结果待核实")
            checkpoint(entry_key, len(expected))
