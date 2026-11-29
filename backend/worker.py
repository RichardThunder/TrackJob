"""Run separately: python -m backend.worker. All deliveries retain check ID across retries."""

import os, time, json, hmac, hashlib
from datetime import timedelta
import httpx
from sqlalchemy import select, update
from .models import *

DELAYS = [300, 1800, 7200]


def tick():
    current = now()
    with Session.begin() as s:
        for a in s.scalars(
            select(Application)
            .where(
                Application.next_check_at <= current, Application.needs_human.is_(False)
            )
            .with_for_update(skip_locked=True)
        ):
            existing = s.scalar(
                select(Check).where(
                    Check.application_id == a.id,
                    Check.state.in_(["pending", "retry", "dispatched"]),
                )
            )
            if not existing:
                s.add(Check(application_id=a.id))
            a.next_check_at = current + timedelta(
                days=1 if a.status == "unknown" else 3
            )
        ids = list(
            s.scalars(
                select(Check.id).where(
                    (
                        (Check.state.in_(["pending", "retry"]))
                        & (Check.due_at <= current)
                    )
                    | ((Check.state == "dispatched") & (Check.lease_until <= current))
                )
            )
        )
    for id in ids:
        with Session.begin() as s:
            claimed = s.execute(
                update(Check)
                .where(
                    Check.id == id,
                    (
                        (Check.state.in_(["pending", "retry"]))
                        & (Check.due_at <= current)
                    )
                    | ((Check.state == "dispatched") & (Check.lease_until <= current)),
                )
                .values(
                    state="dispatched",
                    lease_until=current + timedelta(minutes=15),
                    attempts=Check.attempts + 1,
                )
            )
            if not claimed.rowcount:
                continue
            c = s.get(Check, id)
            application = s.get(Application, c.application_id)
            if (
                application.status in {"offer", "rejected", "withdrawn"}
                or application.needs_human
            ):
                c.state = "cancelled"
                c.lease_until = None
                continue
            if c.attempts > 4:
                c.state = "failed"
                c.last_error = "Callback timeout; retry budget exhausted"
                c.lease_until = None
                continue
            c.last_error = None
            attempt = c.attempts
            delivery_id = f"{c.id}:{c.due_at.isoformat()}:{attempt}"
            c.lease_until = current + timedelta(seconds=DELAYS[min(attempt - 1, 2)])
            payload = {
                "event_type": "application.check_requested",
                "task_id": id,
                "application_id": c.application_id,
            }
        try:
            endpoint = os.getenv("HERMES_URL", "")
            secret = os.getenv("HERMES_SECRET", "")
            if not endpoint or not secret:
                raise RuntimeError("HERMES_URL and HERMES_SECRET required")
            raw = json.dumps(payload, separators=(",", ":")).encode()
            stamp = str(int(time.time()))
            signature = hmac.new(
                secret.encode(), stamp.encode() + b"." + raw, hashlib.sha256
            ).hexdigest()
            socket_path = os.getenv("HERMES_UNIX_SOCKET")
            transport = httpx.HTTPTransport(uds=socket_path) if socket_path else None
            with httpx.Client(timeout=30, transport=transport) as client:
                response = client.post(
                    endpoint,
                    content=raw,
                    headers={
                        "Content-Type": "application/json",
                        "X-Webhook-Timestamp": stamp,
                        "X-Webhook-Signature-V2": signature,
                        "X-Request-ID": delivery_id,
                    },
                )
                response.raise_for_status()
                if (
                    response.status_code == 200
                    and response.json().get("status") == "ignored"
                ):
                    raise RuntimeError(
                        "Hermes ignored this event; verify the route event filter"
                    )
        except Exception as exc:
            with Session.begin() as s:
                c = s.get(Check, id)
                if c.state != "dispatched" or c.attempts != attempt:
                    continue
                c.last_error = str(exc)[:1000]
                c.lease_until = None
                if c.attempts > len(DELAYS):
                    c.state = "failed"
                else:
                    c.state = "retry"
                    c.due_at = now() + timedelta(seconds=DELAYS[c.attempts - 1])


if __name__ == "__main__":
    from .migrate import upgrade
    upgrade()
    while True:
        try:
            tick()
        except Exception as exc:
            print("Worker tick failed:", repr(exc), flush=True)
        time.sleep(10)
