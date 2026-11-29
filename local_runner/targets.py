"""Validate reviewed, local-only templates before giving them to the executor."""

from urllib.parse import urlsplit
from pydantic import BaseModel, ConfigDict, Field, model_validator
from .storage import store, put


class Schema(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Block(Schema):
    section: str
    identity: list[str] = Field(min_length=1)
    verify: list[str] = []
    add: str
    root: str
    rows: str
    save: str
    fields: dict[str, str] = {}
    dependencies: dict[str, str] = {}


class Email(Schema):
    to: str
    subject: str
    body: str
    reply_from: str | None = None
    receipt_phrase: str | None = None


class Target(Schema):
    url: str
    account: str = Field(min_length=1)
    origin: str = ""
    email: Email | None = None
    title_selector: str = ""
    account_selector: str = ""
    account_text: str = ""
    form_marker: str = ""
    upload: str = ""
    selected_files: str = ""
    account_files: str | None = None
    parsed_marker: str = ""
    preview: str = ""
    submit: str = ""
    receipts: str = ""
    receipt_phrase: str = ""
    blocks: list[Block] = []
    history_url: str | None = None
    apply: str | None = None
    parse: str | None = None
    remaining_selector: str | None = None
    delivered_files: str | None = None
    precheck: dict[str, str] = {}
    preview_required: list[str] = []

    @model_validator(mode="after")
    def validate_flow(self):
        from email.utils import parseaddr

        p = urlsplit(self.url)
        if (
            not p.hostname
            or p.username
            or p.password
            or (
                p.scheme != "https"
                and not (
                    p.scheme == "http" and p.hostname in ("localhost", "127.0.0.1")
                )
            )
        ):
            raise ValueError("请使用完整官网 HTTPS 地址")
        self.origin = p.scheme + "://" + p.netloc
        if self.email:
            if (
                parseaddr(self.email.to)[1] != self.email.to
                or "@" not in self.email.to
                or any(c in self.email.to for c in "\r\n,; ")
            ):
                raise ValueError("请输入单一招聘邮箱")
            if not self.email.subject or not self.email.body:
                raise ValueError("请填写邮件主题及正文")
        else:
            if not all(
                [
                    self.title_selector,
                    self.account_selector,
                    self.account_text,
                    self.form_marker,
                    self.upload,
                    self.selected_files,
                    self.parsed_marker,
                    self.preview,
                    self.submit,
                    self.receipts,
                    self.receipt_phrase,
                ]
            ):
                raise ValueError("请补齐账号、资料、预览及回执位置")
            if self.history_url and (
                urlsplit(self.history_url).scheme,
                urlsplit(self.history_url).netloc,
            ) != (p.scheme, p.netloc):
                raise ValueError("应聘记录须属于同一招聘站点")
            for b in self.blocks:
                if not b.verify:
                    b.verify = b.identity
        return self


def save(obj):
    config = Target.model_validate(obj).model_dump(exclude_none=True)
    with store() as db:
        put(db, "targets", config["url"] + "|" + config["account"], config)
    return {"url": config["url"], "account": config["account"]}
