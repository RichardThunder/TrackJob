"""Read the visible Moka job detail. Write templates belong to the specific employer."""

import re
from urllib.parse import urlsplit
from ..browser import Browser, NeedUser


def inspect_job(url, company, location, kind, account="个人账号"):
    parsed = urlsplit(url)
    match = re.search(r"(?:^|/)job/([a-zA-Z0-9_-]+)", parsed.fragment)
    if (
        parsed.scheme != "https"
        or parsed.hostname not in {"app.mokahr.com", "app.mokahr.cn"}
        or not match
    ):
        raise ValueError("需要 Moka 官网职位详情链接")
    b = Browser({"company": company, "account": account}, ["https://" + parsed.netloc])
    # Do not navigate an existing application form to inspect another position.
    if b.space:
        raise NeedUser("请先完成此公司的活动表单，再读取新职位")
    b.call("open", url=url)
    selectors = {
        "title": '[class^="title-"][class*="heading"]',
        "description": '[class^="job-description-"]',
    }
    b.wait(selectors["description"])
    data = b.read(None, **selectors)["values"]
    if len(set(data["title"])) != 1 or not data["description"]:
        raise NeedUser("职位详情结构发生变化")
    job = {
        "source": "moka:" + parsed.path.strip("/"),
        "external_id": match[1],
        "url": url,
        "company": company,
        "title": data["title"][0],
        "description": "\n".join(dict.fromkeys(data["description"])),
        "location": location,
        "kind": kind,
    }
    b.call("finish")
    return job
