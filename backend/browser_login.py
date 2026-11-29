"""Authentication for the two single-user browser interfaces."""

import hashlib
import hmac
import os
import secrets
import time

from fastapi import HTTPException, Request, Response
from sqlalchemy import (
    BigInteger,
    Column,
    Engine,
    MetaData,
    String,
    Table,
    delete,
    select,
)

from .contracts import LoginInput

sessions = Table(
    "browser_sessions",
    MetaData(),
    Column("digest", String(64), primary_key=True),
    Column("expires_at", BigInteger, nullable=False),
)


class BrowserLogin:
    def __init__(
        self, engine: Engine, cookie: str, password_variable: str, lifetime: int
    ):
        self.engine = engine
        self.cookie = cookie
        self.lifetime = lifetime
        self.username = os.getenv("TRACKJOB_USERNAME", "admin").strip() or "admin"
        self.password = os.getenv(password_variable, "")
        identity = "\0".join((cookie, self.username, self.password))
        self.key = hmac.digest(
            os.getenv("SESSION_SECRET", "").encode(), identity.encode(), "sha256"
        )

    def digest(self, token: str):
        return hmac.new(self.key, token.encode(), hashlib.sha256).hexdigest()

    def valid(self, request: Request) -> bool:
        token = request.cookies.get(self.cookie, "")
        if not self.password or len(token) != 43:
            return False
        with self.engine.connect() as db:
            return (
                db.scalar(
                    select(sessions.c.expires_at).where(
                        sessions.c.digest == self.digest(token),
                        sessions.c.expires_at > int(time.time()),
                    )
                )
                is not None
            )

    def sign_in(self, credentials: LoginInput, request: Request, response: Response):
        self.check_origin(request)
        if not self.password:
            raise HTTPException(503, "尚未配置登录密码")
        correct_name = secrets.compare_digest(
            credentials.username.strip().encode(), self.username.encode()
        )
        correct_password = secrets.compare_digest(
            credentials.password.encode(), self.password.encode()
        )
        if not (correct_name and correct_password):
            raise HTTPException(401, "账号或密码错误")
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.engine.begin() as db:
            db.execute(delete(sessions).where(sessions.c.expires_at <= now))
            old = request.cookies.get(self.cookie)
            if old:
                db.execute(
                    delete(sessions).where(sessions.c.digest == self.digest(old))
                )
            db.execute(
                sessions.insert().values(
                    digest=self.digest(token), expires_at=now + self.lifetime
                )
            )
        response.set_cookie(
            self.cookie,
            token,
            max_age=self.lifetime,
            httponly=True,
            samesite="strict",
            secure=os.getenv("COOKIE_SECURE", "").lower() == "true"
            or request.url.scheme == "https"
            or request.headers.get("x-forwarded-proto") == "https",
        )
        response.headers["Cache-Control"] = "no-store"

    def sign_out(self, request: Request, response: Response):
        self.check_origin(request)
        token = request.cookies.get(self.cookie)
        if token:
            with self.engine.begin() as db:
                db.execute(
                    delete(sessions).where(sessions.c.digest == self.digest(token))
                )
        response.delete_cookie(self.cookie, httponly=True, samesite="strict")
        response.headers["Cache-Control"] = "no-store"

    @staticmethod
    def check_origin(request: Request):
        origin = request.headers.get("origin")
        if origin and origin not in {
            str(request.base_url).rstrip("/"),
            "https://" + request.url.netloc,
        }:
            raise HTTPException(403, "请从登录页面操作")
