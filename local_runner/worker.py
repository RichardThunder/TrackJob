import argparse, json, os, re, time, threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
import httpx
from .browser import Browser, NeedUser
from .blocks import fill_blocks
from .storage import root, items, store, get, put, digest
from . import client
from .mail import Gmail


def utc():
    return datetime.now(timezone.utc).isoformat()


def read_text(browser, selector):
    vals = browser.read(None, target=selector)["values"]["target"]
    if len(vals) != 1:
        raise NeedUser("页面元素缺失或无法唯一核实")
    return vals[0]


def process(run, config, send=client.server, browser_type=Browser, mail_type=Gmail):
    prefix = "/workflow/runs/" + run["id"]
    epoch = run["epoch"]
    stopped = threading.Event()
    lost = threading.Event()

    def guard():
        if lost.is_set():
            raise NeedUser("执行租约已中断，需重新核实")

    def renew_loop():
        while not stopped.wait(40):
            try:
                send("POST", prefix + "/renew", {"lease_epoch": epoch})
            except Exception:
                lost.set()
                return

    keeper = threading.Thread(target=renew_loop, daemon=True)
    keeper.start()

    def event(method, route, **data):
        guard()
        return send(method, prefix + route, {"lease_epoch": epoch, **data})

    browser = None
    attempt = run.get("attempt")
    try:
        if attempt:
            pending_key = "result-" + attempt
            pending = items("pending_results").get(pending_key)
            if pending:
                result = send(
                    "POST",
                    "/workflow/attempts/" + attempt + "/result",
                    {**pending, "lease_epoch": epoch},
                )
                with store() as db:
                    db.execute(
                        "delete from objects where kind='pending_results' and key=?",
                        (pending_key,),
                    )
                return result
        if (
            not config
            or config.get("url") != run["job"]["url"]
            or config.get("account") != run["account"]
        ):
            raise NeedUser("请在本机核对目标岗位、账号及申请渠道配置")
        v = items("versions").get(run["profile"])
        if not v:
            raise NeedUser("当前设备缺少任务绑定的资料版本")
        files = []
        for mid in run["materials"]:
            m = items("materials")[mid]
            path = root() / m["file"]
            if digest(path.read_bytes()) != path.stem:
                raise NeedUser("材料摘要不一致")
            if path.suffix == ".json":
                raise NeedUser("请选择实际投递附件，填表 JSON 仅供本机使用")
            files.append((path, m["name"]))
        if run["channel"] == "email":
            gmail = mail_type(run["account"])
            to = config["email"]["to"]
            subject = config["email"]["subject"]
            body = config["email"]["body"]
            if not attempt:
                if gmail.find(
                    "in:sent to:"
                    + to
                    + " subject:"
                    + json.dumps(subject, ensure_ascii=False)
                ):
                    raise NeedUser("已发件中存在同岗申请，请核对")
                fingerprint = digest(
                    [run["job_id"], to, subject, body, run["materials"]]
                )
                event(
                    "PUT",
                    "/preview",
                    selected_material_ids=run["materials"],
                    preview_digest=fingerprint,
                    verified=True,
                )
                intent = event("POST", "/attempts", preview_digest=fingerprint)
                attempt = intent["attempt_id"]
                guard()
                if intent["operation"] == "submit_once":
                    gmail.send(attempt, to, subject, body, files)
            sent = gmail.sent(attempt, to)
            if not sent:
                raise NeedUser("已发件中暂未找到本次申请")
            actual = [
                m
                for m, (path, _) in zip(run["materials"], files)
                if path.stem in sent["files"]
            ]
            proof = {
                "kind": "sent_mail",
                "outcome": "mail_sent",
                "source": sent["source"],
                "content": "已发件中核实消息标识、收件人与附件",
                "official_time": datetime.fromtimestamp(
                    sent["sent_ms"] / 1000, timezone.utc
                ).isoformat(),
                "delivered_materials": actual,
            }
            reply = gmail.confirmed(
                attempt,
                config["email"].get("reply_from"),
                config["email"].get("receipt_phrase"),
                run["job"]["title"],
            )
            if reply:
                proof.update(
                    kind="employer_email",
                    outcome="verified",
                    source=reply,
                    content="已匹配原邮件标识和招聘方确认回执",
                )
        else:
            origin = config["origin"]
            url = urlsplit(config["url"])
            if origin != url.scheme + "://" + url.netloc or (
                url.scheme != "https" and url.hostname not in ("localhost", "127.0.0.1")
            ):
                raise NeedUser("请核对官网来源")
            browser = browser_type(run, [origin])
            browser.guard = guard
            browser.call("open", url=config["url"])
            if (
                not attempt
                and run.get("workspace")
                and str(browser.space) != str(run["workspace"])
            ):
                raise NeedUser("原工作空间已失效，需核实现场")

            def record(page=None):
                page = page or browser.read(
                    None, records=config["receipts"], account=config["account_selector"]
                )
                if page["values"]["account"] != [config["account_text"]]:
                    raise NeedUser("登录或账号状态需要核对")
                for row in page["values"]["records"]:
                    phrase = config["receipt_phrase"]
                    if phrase not in row:
                        continue
                    # Require the full title after removing the known status and timestamp.
                    lines = [part.strip() for part in row.splitlines()]
                    remainder = re.sub(
                        r"(?<!\d)20\d\d[-/]\d{2}[-/]\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?(?!\d)",
                        "",
                        row.replace(phrase, "", 1),
                    )
                    title = run["job"]["title"]
                    if title in lines or remainder.strip(" ·|，。　\t\n-") == title:
                        return row, page["url"]
                return None

            previous = record()

            def link_existing(row):
                result = event(
                    "POST",
                    "/existing",
                    outcome="verified",
                    kind="portal_record",
                    job_id=run["job_id"],
                    observed_at=utc(),
                    source=row[1],
                    content=run["job"]["title"] + " · " + config["receipt_phrase"],
                    delivered_materials=[],
                )
                browser.call("finish")
                return result

            if previous and not attempt:
                return link_existing(previous)
            if not attempt:
                if read_text(browser, config["title_selector"]) != run["job"]["title"]:
                    raise NeedUser("当前岗位名称与任务不符")
                if config.get("history_url"):
                    history_page = browser.call(
                        "history",
                        url=config["history_url"],
                        account=config["account_selector"],
                        receipts=config["receipts"],
                    )
                    if prior := record(history_page):
                        return link_existing(prior)
                event("PUT", "/browser-context", workspace=str(browser.space))
                if (
                    config.get("remaining_selector")
                    and int(read_text(browser, config["remaining_selector"])) < 1
                ):
                    raise NeedUser("官网名额不足")
                if (
                    config.get("apply")
                    and not browser.read(None, form=config["form_marker"])["values"][
                        "form"
                    ]
                ):
                    browser.click(config["apply"])
                browser.wait(config["form_marker"])
                # Restore the original attachment filename for native upload controls.
                paths = []
                for mid, (path, name) in zip(run["materials"], files):
                    dest = root() / "upload" / mid / Path(name).name
                    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    if not dest.exists():
                        os.link(path, dest)
                    paths.append(str(dest))

                def attachment_ok():
                    visible = browser.read(None, files=config["selected_files"])[
                        "values"
                    ]["files"]
                    return sorted(visible) == sorted(name for _, name in files)

                if not attachment_ok():
                    browser.call(
                        "write",
                        actions=[
                            {
                                "kind": "file",
                                "selector": config["upload"],
                                "files": paths,
                            }
                        ],
                    )
                    if config.get("parse"):
                        browser.click(config["parse"])
                    browser.wait(config["parsed_marker"])
                    if not attachment_ok():
                        raise NeedUser("页面未确认选中的附件，请核对")
                selection = {
                    "workspace": str(browser.space),
                    "selected_materials": run["materials"],
                }
                if config.get("account_files"):
                    listed = browser.read(None, files=config["account_files"])[
                        "values"
                    ]["files"]
                    selection["account_materials"] = [
                        m
                        for m, (_, name) in zip(run["materials"], files)
                        if name in listed
                    ]
                event("PUT", "/browser-context", **selection)
                rev = {b["entry"]: b["revision"] for b in run.get("blocks", [])}

                def checkpoint(entry, count):
                    event(
                        "PUT",
                        "/blocks/" + entry,
                        revision=rev.get(entry, 0) + 1,
                        save_state="verified",
                        verified_fields=count,
                        next_action="next_block",
                        workspace=str(browser.space),
                    )

                if config.get("precheck"):
                    for sel, expected in config["precheck"].items():
                        if read_text(browser, sel) != expected:
                            raise NeedUser("志愿、独立声明或页面约束需核对")
                fill_blocks(browser, config, v["facts"], run, checkpoint)
                preview = read_text(browser, config["preview"])
                if run["job"]["title"] not in preview or not attachment_ok():
                    raise NeedUser("最终预览与任务不一致")
                for text in config.get("preview_required", []):
                    if text not in preview:
                        raise NeedUser("最终预览缺少已确认事项")
                fingerprint = digest([preview, run["materials"], run["profile"]])
                event(
                    "PUT",
                    "/preview",
                    selected_material_ids=run["materials"],
                    preview_digest=fingerprint,
                    verified=True,
                )
                receipt = event("POST", "/attempts", preview_digest=fingerprint)
                attempt = receipt["attempt_id"]
                if receipt["operation"] == "submit_once":
                    browser.click(config["submit"])
            if not previous:
                if config.get("history_url"):
                    browser.call("open", url=config["history_url"], navigate=True)
                browser.wait(config["receipts"])
                previous = record()
            if not previous:
                raise NeedUser("尚待官网同岗回执")
            content, source = previous
            proof = {
                "kind": "portal_record",
                "outcome": "verified",
                "source": source,
                "content": config["receipt_phrase"] + " · " + run["job"]["title"],
                "delivered_materials": [],
            }
            if config.get("delivered_files"):
                delivered = browser.read(None, files=config["delivered_files"])[
                    "values"
                ]["files"]
                proof["delivered_materials"] = [
                    m
                    for m, (_, name) in zip(run["materials"], files)
                    if name in delivered
                ]
                if "在线简历" in delivered:
                    proof["delivered_materials"].append("online_profile")
            official = re.search(r"(?<!\d)(20\d\d-\d\d-\d\d)(?!\d)", content)
            if official:
                proof["official_date"] = official[1]
            if hasattr(browser, "receipt_image"):
                image = browser.receipt_image(config, run["job"]["title"])
                if image:
                    proof["proof_id"] = client.upload_receipt(run["id"], epoch, image)
        key = "result-" + attempt
        with store() as db:
            cached = get(db, "pending_results", key)
            payload = cached or {**proof, "job_id": run["job_id"], "observed_at": utc()}
            put(db, "pending_results", key, payload)
        result = send(
            "POST",
            "/workflow/attempts/" + attempt + "/result",
            {**payload, "lease_epoch": epoch},
        )
        with store() as db:
            db.execute(
                "delete from objects where kind='pending_results' and key=?", (key,)
            )
        if browser:
            browser.call("finish")
        return result
    except Exception as error:
        import traceback

        frame = traceback.extract_tb(error.__traceback__)[-1]
        print(
            f"执行诊断 {type(error).__name__} {Path(frame.filename).name}:{frame.lineno}",
            flush=True,
        )
        reason = (
            str(error)
            if isinstance(error, NeedUser)
            else "执行未完成，请检查页面、邮箱或本机配置"
        )
        if browser and browser.space and not attempt:
            try:
                browser.call("handoff")
            except Exception:
                pass
        try:
            event(
                "POST",
                "/pause",
                reason=reason,
                workspace=str(browser.space) if browser and browser.space else "",
            )
        except httpx.HTTPError:
            pass
        return {
            "state": "pending_verification" if attempt else "needs_user",
            "reason": reason,
        }

    finally:
        stopped.set()
        keeper.join(timeout=1)


def tick():
    client.sync()
    if os.getenv("TRACKJOB_DESKTOP_URL"):
        from .desktop import request

        request("health")
    run = client.server("POST", "/workflow/claims", {})
    if not run:
        return None
    configs = (
        json.loads(Path(os.environ["TRACKJOB_TARGETS_FILE"]).read_text())
        if os.getenv("TRACKJOB_TARGETS_FILE")
        and Path(os.environ["TRACKJOB_TARGETS_FILE"]).is_file()
        else {}
    )
    return process(
        run,
        items("targets").get(run["job"]["url"] + "|" + run["account"])
        or configs.get(run["job_id"])
        or configs.get(run["job"]["url"]),
    )


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--once", action="store_true")
    a = p.parse_args()
    while True:
        try:
            r = tick()
        except (OSError, httpx.HTTPError, ValueError, KeyError):
            r = {"state": "offline"}
        if r:
            print(json.dumps(r, ensure_ascii=False), flush=True)
        if a.once:
            return
        time.sleep(5)


if __name__ == "__main__":
    main()
