"""Validated REST inputs; keep batch item validation independent for partial success."""

from datetime import datetime
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, ValidationError

Status = Literal[
    "unknown",
    "submitted",
    "screening",
    "assessment",
    "interview",
    "offer",
    "rejected",
    "withdrawn",
]
Outcome = Literal["changed", "unchanged", "needs_human", "failed"]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Evidence(BaseModel):
    model_config = ConfigDict(extra="allow")
    kind: str | None = None
    content: str | None = None
    url: str | None = None


class JobInput(Contract):
    company: str = Field(min_length=1)
    title: str = Field(min_length=1)
    id: str | None = None
    source: str | None = None
    external_id: str | None = None
    url: str | None = None
    url_is_detail: bool = False
    location: str | None = None
    description: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    data: dict[str, Any] = Field(default_factory=dict)


class JobsBatch(Contract):
    jobs: list[Any] = Field(json_schema_extra={"items": JobInput.model_json_schema()})
    idempotency_key: str | None = None
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "jobs": [
                        {
                            "company": "示例公司",
                            "title": "后端工程师",
                            "source": "official",
                            "external_id": "job-123",
                            "url": "https://example.com/jobs/123",
                            "url_is_detail": True,
                        }
                    ],
                    "idempotency_key": "import-20261119",
                }
            ]
        },
    )


class ApplicationInput(Contract):
    job_id: str = Field(min_length=1)
    applied_at: datetime | None = Field(
        default=None, description="真实投递时间；未知须留空，不能用导入时间代替。"
    )
    status: Status = "unknown"
    verified_at: datetime | None = None
    evidence: Evidence | None = None
    occurred_at: datetime | None = None
    idempotency_key: str | None = None
    external_id: str | None = None
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "job_id": "job-uuid",
                    "status": "submitted",
                    "applied_at": "2026-11-19T09:00:00+08:00",
                    "evidence": {"kind": "receipt", "content": "招聘官网显示投递成功"},
                }
            ]
        },
    )


class ProgressInput(Contract):
    status: Status | None = None
    occurred_at: datetime | None = None
    note: str | None = None
    evidence: Evidence | None = None
    corrects_event_id: str | None = None
    idempotency_key: str | None = None
    actor: str = "agent"
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "status": "interview",
                    "occurred_at": "2026-11-19T10:00:00+08:00",
                    "evidence": {"kind": "note", "content": "收到官方面试邀请"},
                    "note": "第一轮面试",
                }
            ]
        },
    )


class ScheduleInput(Contract):
    next_check_at: datetime | None = Field(
        description="下次核查时间；null 取消计划。终态申请不得安排核查。",
        examples=["2026-11-20T09:00:00+08:00", None],
    )


class CheckResultInput(Contract):
    status: Status | None = None
    evidence: Evidence | None = None
    occurred_at: datetime | None = None
    note: str | None = None
    idempotency_key: str | None = None
    outcome: Outcome | None = None
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "outcome": "unchanged",
                    "evidence": {"url": "https://example.com/application/status"},
                    "note": "官网状态未变化",
                },
                {"outcome": "needs_human", "note": "官网要求验证码"},
            ]
        },
    )


class CallbackInput(CheckResultInput):
    check_id: str = Field(min_length=1)


class LoginInput(Contract):
    username: str = ""
    password: str


class TokenInput(Contract):
    name: str = "Agent"
