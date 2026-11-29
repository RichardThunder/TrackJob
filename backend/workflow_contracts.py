from datetime import datetime, date
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class MaterialInfo(Body):
    id: str
    purpose: Literal["resume", "transcript", "attachment"]
    extension: Literal["pdf", "docx", "json"]


class Manifest(Body):
    material_info: list[MaterialInfo] = []
    version_id: str
    materials: list[str] = Field(min_length=1)


class Match(Body):
    job_id: str
    profile: str
    fingerprint: str
    basis: list[str]
    gaps: list[str]
    eligible: bool


class Policy(Body):
    mode: Literal["search", "selected", "scope"]
    account: str = Field(min_length=1)
    job_ids: list[str] = []
    cities: list[str] = []
    keywords: list[str] = []
    exclude_keywords: list[str] = []
    kinds: list[str] = []
    channels: list[Literal["web", "email"]] = Field(min_length=1)
    limit: int = Field(ge=1, le=500)
    expires: datetime
    idempotency_key: str

    @model_validator(mode="after")
    def scope(self):
        if self.mode == "selected" and not self.job_ids:
            raise ValueError("请选择岗位")
        if self.mode == "scope" and not (self.cities and self.keywords and self.kinds):
            raise ValueError("范围授权需要城市、方向和性质")
        if not self.expires.tzinfo:
            raise ValueError("失效时间需要时区")
        return self


class Queue(Body):
    job_id: str
    grant_id: str
    profile_version: str
    material_ids: list[str] = Field(min_length=1)
    account_ref: str
    channel: Literal["web", "email"] = "web"
    idempotency_key: str


class Claim(Body):
    run_id: str | None = None
    channels: list[Literal["web", "email"]] = ["web", "email"]


class Held(Body):
    lease_epoch: int


class BrowserContext(Held):
    workspace: str = Field(min_length=1, max_length=100)
    account_materials: list[str] | None = None
    selected_materials: list[str] | None = None


class Checkpoint(Held):
    revision: int = Field(ge=1)
    save_state: Literal["verified", "uncertain"]
    verified_fields: int = Field(ge=0)
    next_action: str
    workspace: str = ""


class Pause(Held):
    reason: str = Field(min_length=1, max_length=400)
    workspace: str = ""


class Preview(Held):
    selected_material_ids: list[str]
    preview_digest: str = Field(min_length=1)
    verified: bool


class Intent(Held):
    preview_digest: str


class Result(Held):
    outcome: Literal["verified", "mail_sent"]
    kind: Literal["portal_record", "receipt", "employer_email", "sent_mail"]
    job_id: str
    observed_at: datetime
    official_date: date | None = None
    official_time: datetime | None = None
    source: str = Field(min_length=1)
    content: str = Field(min_length=1, max_length=800)
    delivered_materials: list[str] = []
    proof_id: str | None = None
    external_id: str | None = None

    @model_validator(mode="after")
    def supported(self):
        from urllib.parse import urlsplit

        if (
            urlsplit(self.source).scheme not in {"https", "http"}
            or not urlsplit(self.source).hostname
        ):
            raise ValueError("回执需要可验证来源链接")
        if (self.kind == "sent_mail") != (self.outcome == "mail_sent"):
            raise ValueError("回执类型与结果不一致")
        if not self.observed_at.tzinfo or (
            self.official_time and not self.official_time.tzinfo
        ):
            raise ValueError("请提供时区")
        return self


class Resume(Body):
    profile_version: str | None = None
    material_ids: list[str] | None = None


class Absent(Body):
    attempt_id: str
    evidence: str = Field(min_length=4, max_length=500)
    executor_stopped: Literal[True]
