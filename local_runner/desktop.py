"""Use the Mac's existing browser session and system keychain from a local container."""

import base64
import json
import os
import subprocess
from pathlib import Path


def native_browser(data, executable="ego-browser"):
    script = (
        "const input="
        + json.dumps(data)
        + ";\n"
        + Path(__file__).with_name("browser_operation.mjs").read_text().removeprefix("export ")
        + "\n"
        + Path(__file__).with_name("browser_actions.mjs").read_text()
    )
    result = subprocess.run(
        [executable, "nodejs"], input=script, capture_output=True, text=True, timeout=55
    )
    for line in (result.stdout + "\n" + result.stderr).splitlines():
        if line.startswith("WF_RESULT "):
            return json.loads(line[10:])
    raise ValueError("浏览器未返回结果，请在原工作空间核对")


def request(action, payload=None):
    import httpx

    response = httpx.post(
        os.environ["TRACKJOB_DESKTOP_URL"] + "/" + action,
        json=payload or {},
        headers={"Authorization": "Bearer " + os.environ["TRACKJOB_DESKTOP_TOKEN"]},
        timeout=70 if action != "health" else 3,
        trust_env=False,
    )
    response.raise_for_status()
    return response.json()


def browser_action(data):
    if not os.getenv("TRACKJOB_DESKTOP_URL"):
        return native_browser(data)
    data = dict(data)
    destination = data.pop("path", None)
    result = request("browser", data)
    image = result.pop("image", None)
    if data["op"] == "shot" and image and destination:
        Path(destination).write_bytes(base64.b64decode(image, validate=True))
    return result
