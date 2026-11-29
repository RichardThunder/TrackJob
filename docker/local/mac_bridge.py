"""Loopback-only adapter for fixed native browser operations and Gmail access tokens."""

import base64
import hmac
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / ".local/workflow-compose"
VAULT = STATE / "vault"
LABEL = "local.trackjob.compose-desktop"
EGO = shutil.which("ego-browser") or str(Path.home() / ".local/bin/ego-browser")
sys.path.insert(0, str(ROOT))
from local_runner.desktop import native_browser


def browser(body):
    if body["op"] not in {
        "open",
        "finish",
        "handoff",
        "history",
        "read",
        "write",
        "wait",
        "snapshot",
        "source",
        "shot",
    }:
        raise ValueError("未知浏览器操作")
    if not body["name"].startswith("TrackJob · "):
        raise ValueError("无效工作空间")
    origins = body["origins"]
    if not origins or not all(
        urlsplit(o).scheme == "https" or o == "http://127.0.0.1:18792" for o in origins
    ):
        raise ValueError("无效招聘站点")
    if "url" in body:
        url = urlsplit(body["url"])
        if (url.scheme + "://" + url.netloc) not in origins:
            raise ValueError("目标站点不匹配")
    if body["op"] == "write":
        for action in body["actions"]:
            if action["kind"] == "file":
                paths = []
                for file in action["files"]:
                    relative = Path(file).relative_to("/vault/upload")
                    path = (VAULT / "upload" / relative).resolve(strict=True)
                    if (
                        not path.is_relative_to((VAULT / "upload").resolve())
                        or not path.is_file()
                    ):
                        raise ValueError("无效附件位置")
                    paths.append(str(path))
                action["files"] = paths
    if body["op"] != "shot":
        return native_browser(body, EGO)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "receipt.png"
        result = native_browser({**body, "path": str(path)}, EGO)
        if result["ok"] and result["result"] and path.is_file():
            result["image"] = base64.b64encode(path.read_bytes()).decode("ascii")
        return result


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        supplied = self.headers.get("Authorization", "")
        if self.headers.get("Origin") or not hmac.compare_digest(
            supplied, "Bearer " + self.server.bridge_token
        ):
            self.send_error(403)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 2_000_000:
                raise ValueError()
            body = json.loads(self.rfile.read(length))
            if self.path == "/health":
                result = {"ready": True}
            elif self.path == "/browser":
                result = browser(body)
            elif self.path == "/mail-token":
                # OAuth setup installs this environment on demand. Credentials stay in Keychain.
                helper = ROOT / ".local/workflow-venv/bin/python"
                token = subprocess.run(
                    [
                        str(helper),
                        "-c",
                        "import sys; from local_runner.mail import native_token; print(native_token(sys.stdin.read()))",
                    ],
                    cwd=ROOT,
                    input=body["account"],
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=55,
                )
                result = {"token": token.stdout.strip()}
            else:
                self.send_error(404)
                return
            data = json.dumps(result).encode()
        except Exception:
            self.send_error(422, "Native operation unavailable")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def install():
    if not Path(EGO).is_file():
        raise SystemExit("请先安装 ego-browser，再连接 Mac 浏览器。")
    folder = Path.home() / "Library/LaunchAgents"
    folder.mkdir(exist_ok=True)
    path = folder / (LABEL + ".plist")
    service = {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "serve"],
        "WorkingDirectory": str(ROOT),
        "RunAtLoad": True,
        "KeepAlive": True,
        "EnvironmentVariables": {
            "TRACKJOB_BRIDGE_VERSION": hashlib.sha256(
                Path(__file__).read_bytes()
            ).hexdigest()
        },
    }
    serialized = plistlib.dumps(service)
    domain = "gui/" + str(os.getuid())
    if (
        path.exists()
        and path.read_bytes() == serialized
        and subprocess.run(
            ["launchctl", "print", domain + "/" + LABEL], capture_output=True
        ).returncode
        == 0
    ):
        return
    path.write_bytes(serialized)
    if (
        subprocess.run(
            ["launchctl", "print", domain + "/" + LABEL], capture_output=True
        ).returncode
        == 0
    ):
        subprocess.run(["launchctl", "bootout", domain + "/" + LABEL], check=True)
    # launchd can acknowledge bootout before the previous registration is released.
    for attempt in range(6):
        result = subprocess.run(
            ["launchctl", "bootstrap", domain, str(path)], capture_output=True, text=True
        )
        if result.returncode == 0:
            return
        if result.returncode != 5 or attempt == 5:
            raise SystemExit(result.stderr.strip() or "无法注册 Mac 桌面连接")
        time.sleep(0.5 * (attempt + 1))


if __name__ == "__main__":
    if sys.argv[1:] == ["install"]:
        install()
    elif sys.argv[1:] == ["serve"]:
        server = ThreadingHTTPServer(("127.0.0.1", 18793), Handler)
        server.bridge_token = json.loads(
            (STATE / "config/desktop/env.json").read_text()
        )["TRACKJOB_DESKTOP_TOKEN"]
        server.serve_forever()
    else:
        raise SystemExit("usage: mac_bridge.py install | serve")
