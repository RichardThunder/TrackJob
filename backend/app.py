from collections import Counter
from datetime import timedelta
import os, secrets, hashlib, hmac, time, json
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException, Depends, Response
from fastapi.security import HTTPBearer, APIKeyCookie
from .contracts import (
    JobsBatch,
    JobInput,
    ApplicationInput,
    ProgressInput,
    ScheduleInput,
    CheckResultInput,
    CallbackInput,
    LoginInput,
    TokenInput,
    ValidationError,
)
from fastapi.responses import JSONResponse, FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastmcp import FastMCP
from sqlalchemy import select, func
from .models import *
from . import service as svc

from .browser_login import BrowserLogin

browser_login = BrowserLogin(engine, "trackjob_session", "TRACKJOB_PASSWORD", 7 * 86400)


def authenticated(request):
    bearer = request.headers.get("authorization", "")
    if bearer.startswith("Bearer "):
        with Session() as s:
            if s.scalar(
                select(Token).where(
                    Token.digest == hashlib.sha256(bearer[7:].encode()).hexdigest()
                )
            ):
                return True
        return False
    return browser_login.valid(request)


bearer_auth = HTTPBearer(auto_error=False, scheme_name="AgentBearer")
cookie_auth = APIKeyCookie(
    name="trackjob_session", auto_error=False, scheme_name="BrowserSession"
)


async def auth(
    request: Request, bearer=Depends(bearer_auth), cookie=Depends(cookie_auth)
):
    if not authenticated(request):
        raise HTTPException(401, "Authentication required")
    if request.method not in {"GET", "HEAD", "OPTIONS"} and not request.headers.get(
        "authorization", ""
    ).startswith("Bearer "):
        origin = request.headers.get("origin")
        if origin and origin not in {str(request.base_url).rstrip("/"), "https://" + request.url.netloc}:
            raise HTTPException(403, "Cross-origin request rejected")


mcp = FastMCP("TrackJob")


@mcp.tool
def upsert_jobs(jobs: list[dict], idempotency_key: str | None = None):
    return svc.upsert_jobs(jobs, idempotency_key)


@mcp.tool
def search_jobs(q: str | None = None, company: str | None = None):
    return svc.search_jobs(q, company)


@mcp.tool
def record_application(
    job_id: str,
    applied_at: str | None = None,
    status: str = "unknown",
    evidence: dict | None = None,
    occurred_at: str | None = None,
    idempotency_key: str | None = None,
    external_id: str | None = None,
):
    return svc.record_application(
        job_id,
        applied_at,
        status,
        evidence,
        idempotency_key,
        occurred_at=occurred_at,
        external_id=external_id,
    )


@mcp.tool
def append_progress(
    application_id: str,
    status: str | None = None,
    occurred_at: str | None = None,
    note: str | None = None,
    evidence: dict | None = None,
    corrects_event_id: str | None = None,
    idempotency_key: str | None = None,
    actor: str = "agent",
):
    return svc.append_progress(
        application_id,
        idempotency_key,
        status=status,
        occurred_at=occurred_at,
        note=note,
        evidence=evidence,
        corrects_event_id=corrects_event_id,
        actor=actor,
    )


@mcp.tool
def get_application(application_id: str):
    return svc.get_application(application_id)


@mcp.tool
def report_check_result(
    check_id: str,
    status: str | None = None,
    evidence: dict | None = None,
    occurred_at: str | None = None,
    note: str | None = None,
    idempotency_key: str | None = None,
    outcome: str | None = None,
):
    return svc.report_check_result(
        check_id, status, evidence, occurred_at, note, idempotency_key, outcome=outcome
    )


mcp_app = mcp.http_app(path="/")


@asynccontextmanager
async def lifespan(app):
    from .migrate import upgrade
    upgrade()
    async with mcp_app.lifespan(app):
        import threading
        stop = threading.Event()
        thread = None
        if embedded_library and os.getenv("TRACKJOB_SOURCE_SCHEDULER") == "1":
            from local_runner.watch_sources import scheduler
            thread = threading.Thread(target=scheduler, args=(stop,), daemon=True)
            thread.start()
        try:
            yield
        finally:
            stop.set()
            if thread:
                thread.join(timeout=2)


app = FastAPI(title="TrackJob", lifespan=lifespan)
embedded_library = os.getenv("TRACKJOB_EMBED_VAULT") == "1"


@app.middleware("http")
async def secure_mcp(request, call_next):
    if request.scope["path"] == "/mcp":
        request.scope["path"] = "/mcp/"
        request.scope["raw_path"] = b"/mcp/"
    if request.url.path.startswith("/mcp") and (
        not request.headers.get("authorization", "").startswith("Bearer ")
        or not authenticated(request)
    ):
        return JSONResponse({"detail": "Bearer token required"}, status_code=401)
    response = await call_next(request)
    if request.url.path.startswith("/api/v1/library/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/local-library", include_in_schema=False)
def local_library():
    return RedirectResponse("/?view=library" if embedded_library else os.getenv("TRACKJOB_VAULT_PUBLIC_URL", "http://127.0.0.1:18791/"))


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/v1/session")
def session_status(request: Request):
    return {"authenticated": authenticated(request), "library": embedded_library}


@app.post("/api/v1/session")
async def login(d: LoginInput, response: Response, request: Request):
    browser_login.sign_in(d, request, response)
    return {"authenticated": True, "library": embedded_library}


@app.delete("/api/v1/session")
def logout(response: Response, request: Request):
    browser_login.sign_out(request, response)
    return {"authenticated": False}


from fastapi import APIRouter

api = APIRouter(prefix="/api/v1", dependencies=[Depends(auth)])


@api.get("/evidence/{name}")
def evidence_file(name: str):
    base = Path(os.getenv("TRACKJOB_EVIDENCE_DIR", ".local/evidence")).resolve()
    path = (base / name).resolve()
    if (
        path.parent != base
        or path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}
        or not path.is_file()
    ):
        raise HTTPException(404, "Evidence not found")
    return FileResponse(
        path,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@api.get("/jobs")
def jobs(q: str | None = None, company: str | None = None):
    return svc.search_jobs(q, company)


@api.post("/jobs")
def upsert(d: JobsBatch):
    accepted, errors, indexes = [], [], []
    for index, item in enumerate(d.jobs):
        try:
            accepted.append(
                JobInput.model_validate(item).model_dump(
                    mode="json", exclude_unset=True
                )
            )
            indexes.append(index)
        except ValidationError as exc:
            errors.append(
                {
                    "index": index,
                    "status_code": 422,
                    "error": exc.errors(include_context=False, include_input=False),
                }
            )
    result = svc.upsert_jobs(accepted, d.idempotency_key)
    for error in result.get("errors", []):
        error["index"] = indexes[error["index"]]
    return {
        "items": result.get("items", []),
        "errors": sorted(errors + result.get("errors", []), key=lambda e: e["index"]),
    }


@api.get("/applications")
def applications(
    status: str | None = None, q: str | None = None, source: str | None = None
):
    return svc.list_applications(status, q, source)


@api.post("/applications")
def record(d: ApplicationInput):
    return svc.record_application(**d.model_dump(mode="json", exclude_unset=True))


@api.patch("/applications/{id}")
def update_application(id: str, d: ScheduleInput):
    with Session.begin() as s:
        a = svc.require(s, Application, id)
        a.next_check_at = svc.date(d.model_dump(mode="json")["next_check_at"])
        if a.status in svc.TERMINAL and a.next_check_at:
            raise HTTPException(422, "Terminal applications cannot be scheduled")
        if a.next_check_at:
            a.needs_human = False
        a.updated_at = now()
        return svc.detail(s, a)


@api.get("/applications/{id}")
def application(id: str):
    return svc.get_application(id)


@api.post("/applications/{id}/progress")
def progress(id: str, d: ProgressInput, request: Request):
    data = d.model_dump(mode="json", exclude_unset=True)
    manual = not request.headers.get("authorization")
    data["actor"] = "user" if manual else "agent"
    if manual and d.status and not d.evidence:
        data["evidence"] = {"kind": "manual", "content": "用户在工作台确认此状态"}
    return svc.append_progress(id, **data)


@api.get("/dashboard")
def dashboard():
    with Session() as s:
        counts = dict(
            s.execute(
                select(Application.status, func.count()).group_by(Application.status)
            ).all()
        )
        observed = s.execute(select(Event.application_id, Event.evidence)
            .where(Event.evidence.is_not(None), Event.id.not_in(select(Event.corrects_event_id).where(Event.corrects_event_id.is_not(None))))
            .order_by(Event.recorded_at,Event.id))
        official_days = {aid: evidence["official_date"] for aid,evidence in observed if evidence and evidence.get("official_date")}
        calendar_days = []
        missing_days = 0
        for aid, submitted in s.execute(select(Application.id,Application.applied_at)):
            day = str((submitted+timedelta(hours=8)).date()) if submitted else official_days.get(aid)
            if day: calendar_days.append(day)
            else: missing_days += 1
        return {
            "jobs": s.scalar(select(func.count()).select_from(Job)),
            "verified": s.scalar(
                select(func.count())
                .select_from(Application)
                .where(Application.status != "unknown")
            ),
            "pending_verification": s.scalar(
                select(func.count())
                .select_from(Application)
                .where(Application.status == "unknown")
            ),
            "unknown_applied_date": missing_days,
            "interview_ever": s.scalar(
                select(func.count(Event.application_id.distinct())).where(
                    Event.status == "interview",
                    Event.id.not_in(
                        select(Event.corrects_event_id).where(
                            Event.corrects_event_id.is_not(None)
                        )
                    ),
                )
            ),
            "applications_due": s.scalar(
                select(func.count())
                .select_from(Application)
                .where(
                    Application.next_check_at <= now(),
                    Application.needs_human.is_(False),
                )
            ),
            "trend": [{"date": day, "count": count} for day, count in sorted(Counter(calendar_days).items())],
            "total": sum(counts.values()),
            "by_status": counts,
            "checks_due": s.scalar(
                select(func.count())
                .select_from(Check)
                .where(Check.state.in_(["pending", "retry"]), Check.due_at <= now())
            ),
            "recent_events": [
                svc.serialize(e)
                for e in s.scalars(
                    select(Event).order_by(Event.recorded_at.desc()).limit(20)
                )
            ],
        }


@api.get("/tokens")
def tokens():
    with Session() as s:
        return {"items": [svc.serialize(t) for t in s.scalars(select(Token))]}


@api.post(
    "/tokens",
    description="Requires BrowserSession cookie; Bearer tokens cannot administer tokens.",
)
def create_token(d: TokenInput, request: Request):
    if request.headers.get("authorization"):
        raise HTTPException(403, "Session required for token administration")
    token = secrets.token_urlsafe(32)
    with Session.begin() as s:
        t = Token(
            name=d.name,
            digest=hashlib.sha256(token.encode()).hexdigest(),
        )
        s.add(t)
        s.flush()
        return {**svc.serialize(t), "token": token}


@api.delete(
    "/tokens/{id}",
    description="Requires BrowserSession cookie; Bearer tokens cannot administer tokens.",
)
def revoke(id: str, request: Request):
    if request.headers.get("authorization"):
        raise HTTPException(403, "Session required for token administration")
    with Session.begin() as s:
        s.delete(svc.require(s, Token, id))
    return {"ok": True}


@api.get("/checks")
def checks():
    with Session() as s:
        return {
            "items": [
                svc.serialize(c)
                for c in s.scalars(select(Check).order_by(Check.created_at.desc()))
            ]
        }


@api.post("/applications/{id}/check")
def manual_check(id: str):
    with Session.begin() as s:
        a = svc.require(s, Application, id)
        if a.status in svc.TERMINAL:
            raise HTTPException(409, "Terminal applications do not need checks")
        a.needs_human = False
        old = s.scalar(
            select(Check).where(
                Check.application_id == id,
                Check.state.in_(["pending", "retry", "dispatched"]),
            )
        )
        if old:
            return svc.serialize(old)
        c = Check(application_id=id)
        s.add(c)
        s.flush()
        return svc.serialize(c)


@api.post("/checks/{id}/retry")
def retry(id: str):
    with Session.begin() as s:
        c = svc.require(s, Check, id)
        if c.state == "completed":
            raise HTTPException(409, "Completed check cannot be retried")
        active = s.scalar(
            select(Check).where(
                Check.application_id == c.application_id,
                Check.id != c.id,
                Check.state.in_(["pending", "retry", "dispatched"]),
            )
        )
        if active:
            raise HTTPException(409, "Another active check already exists")
        c.state = "retry"
        c.result = None
        c.last_error = None
        a = svc.require(s, Application, c.application_id)
        if a.status in svc.TERMINAL:
            raise HTTPException(409, "Terminal applications do not need checks")
        a.needs_human = False
        c.attempts = 0
        c.due_at = now()
        c.lease_until = None
        s.flush()
        return svc.serialize(c)


@api.post("/checks/{id}/result")
def result(id: str, d: CheckResultInput):
    return svc.report_check_result(id, **d.model_dump(mode="json", exclude_unset=True))


from .workflow_api import router as workflow_router
from .scans import router as scans_router
app.include_router(scans_router)
if embedded_library:
    from local_runner.library_api import router as library_router
    from local_runner.intake import router as intake_router
    from local_runner.watch_sources import router as watch_router

    def library_user(request: Request):
        if request.headers.get("authorization") or not browser_login.valid(request):
            raise HTTPException(401, "请登录工作台")
        browser_login.check_origin(request)

    app.include_router(watch_router, prefix="/api/v1/sources", dependencies=[Depends(library_user)])
    app.include_router(intake_router, prefix="/api/v1/imports", dependencies=[Depends(library_user)])
    app.include_router(library_router, prefix="/api/v1/library", dependencies=[Depends(library_user)])

app.include_router(workflow_router)
app.include_router(api)


@app.post(
    "/api/v1/callbacks/hermes",
    description="Requires x-webhook-timestamp and x-webhook-signature-v2 HMAC headers over the exact request bytes; bearer tokens are not accepted.",
)
async def callback(request: Request, payload: CallbackInput):
    body = await request.body()
    stamp = request.headers.get("x-webhook-timestamp", "")
    secret = os.getenv("HERMES_CALLBACK_SECRET", "")
    try:
        fresh = abs(time.time() - int(stamp)) < 300
    except ValueError:
        fresh = False
    expected = hmac.new(
        secret.encode(), stamp.encode() + b"." + body, hashlib.sha256
    ).hexdigest()
    if (
        not secret
        or not fresh
        or not hmac.compare_digest(
            expected, request.headers.get("x-webhook-signature-v2", "")
        )
    ):
        raise HTTPException(401, "Invalid callback signature")
    return svc.report_check_result(
        **payload.model_dump(mode="json", exclude_unset=True)
    )


app.mount("/mcp", mcp_app)
if Path("frontend/dist").is_dir():
    app.mount("/", StaticFiles(directory="frontend/dist", html=True), name="frontend")
