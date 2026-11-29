import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import URL, create_engine
from starlette.middleware.trustedhost import TrustedHostMiddleware

from backend.browser_login import BrowserLogin, sessions
from backend.contracts import LoginInput

from .library_api import router as library_router
from .storage import root


@asynccontextmanager
async def lifespan(app):
    engine = create_engine(URL.create("sqlite", database=str(root() / "vault.sqlite3")))
    sessions.create(engine, checkfirst=True)
    app.state.login = BrowserLogin(engine, "vault", "TRACKJOB_LOCAL_PASSWORD", 3600)
    try:
        yield
    finally:
        engine.dispose()


app = FastAPI(
    title="TrackJob Local Vault",
    docs_url=None,
    redoc_url=None,
    openapi_url="/local/v1/openapi.json",
    lifespan=lifespan,
)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"]
)


@app.middleware("http")
async def guard(request: Request, next_call):
    if request.url.path.startswith("/local/"):
        origin = request.headers.get("origin")
        if origin and origin != str(request.base_url).rstrip("/"):
            return JSONResponse({"detail": "请从本机资料页面操作"}, 403)
        if request.url.path not in {
            "/local/v1/login",
            "/local/v1/logout",
        } and not app.state.login.valid(request):
            return JSONResponse({"detail": "请登录本机资料库"}, 401)
    response = await next_call(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/local/v1/login")
def login(body: LoginInput, request: Request, response: Response):
    app.state.login.sign_in(body, request, response)
    return {"ok": True}


@app.delete("/local/v1/logout")
def logout(request: Request, response: Response):
    app.state.login.sign_out(request, response)
    return {"ok": True}


app.include_router(library_router, prefix="/local/v1")

dist = Path(__file__).resolve().parents[1] / "frontend/dist"


@app.get("/health", include_in_schema=False)
def health():
    return {"status": "ok"}


@app.get("/")
def home():
    if base := os.getenv("TRACKJOB_WORKBENCH_PUBLIC_URL"):
        return RedirectResponse(base.rstrip("/") + "/?view=library")
    return FileResponse(dist / "profile.html")


if (dist / "assets").exists():
    app.mount("/assets", StaticFiles(directory=dist / "assets"))
