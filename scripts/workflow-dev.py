"""Personal local dev cluster. All runtime files are isolated under .local/workflow-dev."""

import argparse, hmac, os, secrets, signal, subprocess, sys, time, json
from pathlib import Path

base = Path(__file__).resolve().parents[1]
state = Path(os.getenv("TRACKJOB_DEV_DIR", base / ".local/workflow-dev")).expanduser().resolve()
state.mkdir(parents=True, mode=0o700, exist_ok=True)
secret_file = state / "访问凭证.json"
if not secret_file.exists():
    fd = os.open(secret_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(
            {
                "TRACKJOB_PASSWORD": "admin",
                "TRACKJOB_LOCAL_PASSWORD": "admin",
                "TRACKJOB_DEVICE_TOKEN": secrets.token_urlsafe(24),
                "SESSION_SECRET": secrets.token_urlsafe(24),
            },
            f,
            indent=2,
        )
env = {
    **os.environ,
    **json.loads(secret_file.read_text()),
    "TRACKJOB_VAULT": str(state / "vault"),
    "DATABASE_URL": os.getenv(
        "TRACKJOB_DEV_DB", "sqlite:///" + str(state / "server.db")
    ),
    "TRACKJOB_WORKFLOW_EVIDENCE": str(state / "proofs"),
    "PYTHONUNBUFFERED": "1",
}
port = int(os.getenv("TRACKJOB_DEV_PORT", "18790"))
env["TRACKJOB_EMBED_VAULT"] = "1"
env["TRACKJOB_SOURCE_SCHEDULER"] = "1"
env.setdefault("TRACKJOB_INTAKE_MODEL_URL", "http://127.0.0.1:1234/v1")
env.setdefault("TRACKJOB_INTAKE_MODEL", "qwen/qwen3.5-9b")
if (state / "tessdata").is_dir():
    env.setdefault("TESSDATA_PREFIX", str(state / "tessdata"))
env["TRACKJOB_WORKBENCH_PUBLIC_URL"] = f"http://127.0.0.1:{port}"
env["TRACKJOB_BASE_URL"] = f"http://127.0.0.1:{port}"
env["TRACKJOB_FIXTURE_URL"] = f"http://127.0.0.1:{port + 2}"
preview_enabled = os.getenv("TRACKJOB_DEV_BROWSER", "preview") == "preview"
preview_port = port + 4
if preview_enabled:
    env["TRACKJOB_PREVIEW_URL"] = f"http://127.0.0.1:{preview_port}"
    env.setdefault(
        "TRACKJOB_PREVIEW_TOKEN",
        hmac.digest(
            env["SESSION_SECRET"].encode(), b"trackjob-local-preview", "sha256"
        ).hex(),
    )
# Keep operator passwords separate from the signing key and device credential.
login_path = state / "登录信息.txt"
with os.fdopen(
    os.open(login_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w"
) as login:
    login.write(f"账号　{env.get('TRACKJOB_USERNAME', 'admin')}\n\n")
    login.write(
        f"投递工作台　http://127.0.0.1:{port}/\n密码　{env['TRACKJOB_PASSWORD']}\n\n"
    )
    login.write(
        f"本机资料库　http://127.0.0.1:{port}/?view=library\n口令　{env['TRACKJOB_LOCAL_PASSWORD']}\n"
    )

env.setdefault("TRACKJOB_TARGETS_FILE", str(state / "vault/demo-targets.json"))
p = argparse.ArgumentParser()
p.add_argument(
    "action",
    choices=[
        "serve",
        "demo",
        "once",
        "worker",
        "scan",
        "export",
        "mail-login",
        "sample",
    ],
)
p.add_argument("args", nargs=argparse.REMAINDER)
a = p.parse_args()


def run(*args):
    return subprocess.run([sys.executable, *args], env=env, cwd=base, check=True)


if a.action == "demo":
    run("-m", "local_runner.demo")
elif a.action == "export":
    run("-m", "local_runner.export", *a.args)
elif a.action == "scan":
    run("-m", "local_runner.sources", *a.args)
elif a.action == "sample":
    run("-m", "local_runner.demo_run", *a.args)
elif a.action == "mail-login":
    run(
        "-c",
        "import sys;from local_runner.mail import connect;connect(*sys.argv[1:])",
        *a.args,
    )
elif a.action in ("once", "worker"):
    run("-m", "local_runner.worker", *(["--once"] if a.action == "once" else []))
else:
    site = state / "vault/site"
    site.mkdir(mode=0o700, parents=True, exist_ok=True)
    commands = [
        [sys.executable, "-m", "local_runner.worker"],
        [sys.executable, "-m", "uvicorn", "backend.app:app", "--port", str(port)],
        [
            sys.executable, "-m", "uvicorn", "local_runner.local_api:app",
            "--port", str(port + 1),
        ],
        [
            sys.executable,
            "-m",
            "http.server",
            str(port + 2),
            "--bind",
            "127.0.0.1",
            "--directory",
            str(site),
        ],
    ]
    children = []
    try:
        if preview_enabled:
            preview_env = {
                **os.environ,
                "HOST": "127.0.0.1",
                "PORT": str(preview_port),
                "TRACKJOB_PREVIEW_TOKEN": env["TRACKJOB_PREVIEW_TOKEN"],
                "TRACKJOB_PREVIEW_PROFILES": str(state / "preview-profiles"),
                "TRACKJOB_PREVIEW_UPLOAD_ROOT": str(state / "vault/upload"),
            }
            children.append(
                subprocess.Popen(
                    ["node", "local_runner/preview_server.mjs"], cwd=base, env=preview_env
                )
            )
        for command in commands:
            children.append(subprocess.Popen(command, cwd=base, env=env))

        def stop(*_):
            raise KeyboardInterrupt

        signal.signal(signal.SIGTERM, stop)
        while all(c.poll() is None for c in children):
            time.sleep(0.5)
        raise SystemExit(next((c.returncode for c in children if c.returncode), 1))
    except KeyboardInterrupt:
        pass
    finally:
        for c in children:
            if c.poll() is None:
                c.terminate()
        for c in children:
            c.wait()
