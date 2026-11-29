import os, httpx
from .storage import items, store


def server(method, path, body=None, **kwargs):
    base = os.environ["TRACKJOB_BASE_URL"].rstrip("/")
    token = os.environ["TRACKJOB_DEVICE_TOKEN"]
    r = httpx.request(
        method,
        base + "/api/v1" + path,
        json=body,
        headers={"Authorization": "Bearer " + token},
        timeout=35,
        **kwargs,
    )
    r.raise_for_status()
    return None if r.status_code == 204 else r.json()


def sync():
    for k, body in items("outbox").items():
        server("POST", "/workflow/profiles", body)
        with store() as db:
            db.execute("delete from objects where kind='outbox' and key=?", (k,))


def upload_receipt(id, epoch, raw):
    url = (
        os.environ["TRACKJOB_BASE_URL"].rstrip("/")
        + f"/api/v1/workflow/runs/{id}/evidence"
    )
    r = httpx.post(
        url,
        params={"lease_epoch": epoch},
        headers={
            "Authorization": "Bearer " + os.environ["TRACKJOB_DEVICE_TOKEN"],
            "Content-Type": "image/png",
        },
        content=raw,
        timeout=35,
    )
    r.raise_for_status()
    return r.json()["id"]
