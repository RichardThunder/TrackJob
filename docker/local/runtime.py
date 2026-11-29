"""Prepare private SQLite state and load only the credentials needed by each process."""

import json
import os
import secrets
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

ROLES = {
    "web": (
        "TRACKJOB_USERNAME",
        "TRACKJOB_PASSWORD",
        "SESSION_SECRET",
        "TRACKJOB_DESKTOP_TOKEN",
        "TRACKJOB_DEVICE_TOKEN",
    ),
    "vault": (
        "TRACKJOB_USERNAME",
        "TRACKJOB_LOCAL_PASSWORD",
        "TRACKJOB_DEVICE_TOKEN",
        "TRACKJOB_DESKTOP_TOKEN",
    ),
    "runner": ("TRACKJOB_DEVICE_TOKEN", "TRACKJOB_DESKTOP_TOKEN"),
    "demo": (
        "TRACKJOB_USERNAME",
        "TRACKJOB_PASSWORD",
        "TRACKJOB_DEVICE_TOKEN",
        "TRACKJOB_DESKTOP_TOKEN",
    ),
    "desktop": ("TRACKJOB_DESKTOP_TOKEN",),
}


def private_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
        f.write(data)
    os.replace(f.name, path)


def initialize(state, previous=None):
    os.umask(0o077)
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    state.chmod(0o700)
    for name in [
        "server",
        "vault/site",
        "proofs",
        *("config/" + r for r in ROLES),
    ]:
        (state / name).mkdir(parents=True, exist_ok=True)
    keyfile = state / "identity.json"
    keys = (
        json.loads(keyfile.read_text()) if keyfile.is_file() else dict(previous or {})
    )
    username = os.getenv("TRACKJOB_USERNAME", "").strip() or keys.get(
        "TRACKJOB_USERNAME", "admin"
    )
    if not username.isprintable() or len(username) > 128:
        raise ValueError("登录账号须为 1 至 128 个可显示字符")
    keys["TRACKJOB_USERNAME"] = username
    keys.setdefault("TRACKJOB_PASSWORD", "admin")
    keys.setdefault("TRACKJOB_LOCAL_PASSWORD", "admin")
    for key in set().union(*ROLES.values()):
        if key not in keys:
            keys[key] = secrets.token_urlsafe(32)
    private_file(keyfile, json.dumps(keys))
    for role, names in ROLES.items():
        private_file(
            state / "config" / role / "env.json",
            json.dumps({k: keys[k] for k in names}),
        )
    private_file(
        state / "登录信息.txt",
        f"账号　{username}\n\n投递工作台　http://127.0.0.1:18790/\n密码　"
        + keys["TRACKJOB_PASSWORD"]
        + "\n\n本机资料库　http://127.0.0.1:18790/?view=library\n密码　"
        + keys["TRACKJOB_LOCAL_PASSWORD"]
        + "\n",
    )


def import_native(source, dest):
    if dest.exists():
        raise SystemExit("目标目录已存在，请选择全新的目录，再执行首次导入。")
    required = [
        source / "server.db",
        source / "vault/vault.sqlite3",
        source / "访问凭证.json",
    ]
    if not all(x.is_file() for x in required):
        raise SystemExit("原目录缺少资料库、服务数据库或登录凭证。")
    dest.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(dir=dest.parent))
    try:
        initialize(stage, json.loads(required[-1].read_text()))
        shutil.copytree(
            source / "vault",
            stage / "vault",
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("vault.sqlite3", "vault.sqlite3-*"),
        )
        if (source / "proofs").is_dir():
            shutil.copytree(source / "proofs", stage / "proofs", dirs_exist_ok=True)
        for old, new in [
            (required[0], stage / "server/server.db"),
            (required[1], stage / "vault/vault.sqlite3"),
        ]:
            with (
                sqlite3.connect(old.resolve().as_uri() + "?mode=ro", uri=True) as src,
                sqlite3.connect(new) as db,
            ):
                src.backup(db)
                if db.execute("pragma integrity_check").fetchone() != ("ok",):
                    raise RuntimeError("SQLite 完整性校验失败")
        os.rename(stage, dest)
    finally:
        if stage.exists():
            shutil.rmtree(stage)


if __name__ == "__main__":
    if sys.argv[1] == "init":
        initialize(Path(sys.argv[2]))
    elif sys.argv[1] == "import-native":
        import_native(Path(sys.argv[2]), Path(sys.argv[3]))
    else:
        env = {**os.environ, **json.loads(Path("/config/env.json").read_text())}
        os.execvpe(sys.argv[1], sys.argv[1:], env)
