"""HTTP client for the optional, privately networked Preview browser worker."""

import base64
import os
from pathlib import Path

import httpx


def call_preview(route, payload, *, timeout):
    url = os.getenv("TRACKJOB_PREVIEW_URL")
    token = os.getenv("TRACKJOB_PREVIEW_TOKEN")
    if not url or not token:
        raise ValueError("Preview browser service is not configured")
    return httpx.post(
        url.rstrip("/") + "/" + route,
        headers={"Authorization": "Bearer " + token},
        json=payload,
        timeout=timeout,
        trust_env=False,
    )


def preview_operation(data):
    payload = dict(data)
    destination = payload.pop("path", None)
    try:
        reply = call_preview("operations", payload, timeout=55)
        reply.raise_for_status()
        result = reply.json()
    except (httpx.HTTPError, ValueError) as error:
        raise ValueError("Preview browser service is unavailable") from error
    image = result.pop("image", None)
    if image and destination and data["op"] == "shot":
        Path(destination).write_bytes(base64.b64decode(image, validate=True))
    return result
