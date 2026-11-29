import hashlib, json
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from fastapi import HTTPException
from .models import *

STATUSES = {
    "unknown",
    "submitted",
    "screening",
    "assessment",
    "interview",
    "offer",
    "rejected",
    "withdrawn",
}
TERMINAL = {"offer", "rejected", "withdrawn"}


def serialize(obj):
    return {
        c.name: (
            getattr(obj, c.name).isoformat() + "Z"
            if isinstance(getattr(obj, c.name), datetime)
            else getattr(obj, c.name)
        )
        for c in obj.__table__.columns
        if c.name not in {"identity", "digest"}
    }


def date(v):
    if not v:
        return None
    try:
        return (
            datetime.fromisoformat(v.replace("Z", "+00:00"))
            .astimezone(timezone.utc)
            .replace(tzinfo=None)
            if datetime.fromisoformat(v.replace("Z", "+00:00")).tzinfo
            else datetime.fromisoformat(v)
        )
    except (ValueError, TypeError):
        raise HTTPException(422, "Invalid ISO date")


def require(s, model, id):
    obj = s.scalar(select(model).where(model.id == id).with_for_update())
    if not obj:
        raise HTTPException(404, "Not found")
    return obj


def atomic(key, payload, fn):
    fingerprint = hashlib.sha256(
        json.dumps(payload, sort_keys=True).encode()
    ).hexdigest()
    for attempt in range(3):
        try:
            with Session.begin() as s:
                if key:
                    old = s.get(Idempotency, key)
                    if old:
                        if old.fingerprint != fingerprint:
                            raise HTTPException(
                                409, "Idempotency key reused with different data"
                            )
                        return old.response
                result = fn(s)
                if key:
                    s.add(
                        Idempotency(key=key, fingerprint=fingerprint, response=result)
                    )
                return result
        except IntegrityError:
            if attempt == 2:
                raise HTTPException(
                    409,
                    "Concurrent or duplicate operation; retry with original idempotency key",
                )


def _upsert_jobs(jobs, idempotency_key=None):
    def run(s):
        items = []
        for d in jobs:
            if not d.get("company") or not d.get("title"):
                raise HTTPException(422, "company and title required")
            url = d.get("url")
            if url:
                try:
                    parts = urlsplit(url)
                except ValueError as exc:
                    raise HTTPException(422, "Invalid job URL") from exc
                if parts.scheme not in {"https", "http"} or not parts.hostname:
                    raise HTTPException(422, "Job URL must be http or https")
                url = urlunsplit(
                    (
                        parts.scheme.lower(),
                        parts.netloc.lower(),
                        parts.path,
                        urlencode(
                            [
                                (k, v)
                                for k, v in parse_qsl(
                                    parts.query, keep_blank_values=True
                                )
                                if not k.lower().startswith("utm_")
                            ]
                        ),
                        parts.fragment,
                    )
                )
                d = {**d, "url": url}
            detail_url = url if d.get("url_is_detail") else None
            external_id = d.get("external_id")
            if external_id:
                scope = str(d.get("source") or d["company"]).strip().lower()
                identity = "external:" + scope + ":" + str(external_id)
            elif detail_url:
                identity = "url:" + detail_url
            else:
                identity = "new:" + uid()
            if d.get("id"):
                j = require(s, Job, d["id"])
            else:
                j = s.scalar(
                    select(Job).where(Job.identity == identity).with_for_update()
                )
            if j is None and detail_url:
                # Link a URL-only observation to a known source ID, or upgrade the
                # previous URL-only identity. Distinct source IDs stay distinct.
                matches = select(Job).where(Job.url == detail_url)
                if external_id:
                    matches = matches.where(Job.identity == "url:" + detail_url)
                else:
                    matches = matches.where(
                        Job.company == d["company"], Job.external_id.is_not(None)
                    )
                candidates = list(s.scalars(matches.limit(2).with_for_update()))
                if len(candidates) == 1:
                    j = candidates[0]
                    if external_id:
                        j.identity = identity
            action = "updated" if j else "created"
            if not j:
                j = Job(identity=identity, company=d["company"], title=d["title"])
                s.add(j)
            for k in ("company", "title", "url", "location", "description"):
                if k in d:
                    setattr(j, k, d[k])
            j.source = d.get("source", j.source)
            j.external_id = d.get("external_id", j.external_id)
            j.last_seen_at = now()
            if "metadata" in d or "data" in d:
                j.data = {**(j.data or {}), **d.get("metadata", d.get("data", {}))}
            s.flush()
            items.append(dict(serialize(j), action=action))
        return {"items": items}

    return atomic(idempotency_key, {"jobs": jobs}, run)


def upsert_jobs(jobs, idempotency_key=None):
    items = []
    errors = []
    for i, job in enumerate(jobs):
        try:
            result = _upsert_jobs(
                [job], f"{idempotency_key}:{i}" if idempotency_key else None
            )
            items.extend(result["items"])
        except HTTPException as exc:
            errors.append(
                {"index": i, "error": exc.detail, "status_code": exc.status_code}
            )
    return {"items": items, "errors": errors}


def search_jobs(q=None, company=None):
    with Session() as s:
        stmt = select(Job)
        if q:
            stmt = stmt.where(
                (Job.title.ilike("%" + q + "%")) | (Job.company.ilike("%" + q + "%"))
            )
        if company:
            stmt = stmt.where(Job.company.ilike("%" + company + "%"))
        return {
            "items": [
                serialize(j) for j in s.scalars(stmt.order_by(Job.created_at.desc()))
            ]
        }


def timeline(s, id):
    events = list(s.scalars(select(Event).where(Event.application_id == id)))
    corrected = {e.corrects_event_id for e in events if e.corrects_event_id}
    return sorted(
        events, key=lambda e: (e.occurred_at or e.recorded_at, e.recorded_at, e.id)
    ), corrected


def recompute(s, a):
    events, corrected = timeline(s, a.id)
    active = [e for e in events if e.id not in corrected and e.status]
    a.status = active[-1].status if active else "unknown"
    a.updated_at = now()
    a.next_check_at = (
        None
        if a.status in TERMINAL
        else now() + timedelta(days=1 if a.status == "unknown" else 3)
    )


def append(s, a, d):
    status = d.get("status")
    if status and status not in STATUSES:
        raise HTTPException(422, "Invalid status")
    evidence = d.get("evidence")
    if (
        status
        and status != "unknown"
        and (
            not isinstance(evidence, dict)
            or not (evidence.get("content") or evidence.get("url"))
        )
    ):
        raise HTTPException(422, "Status changes require evidence with content")
    correction = d.get("corrects_event_id")
    if correction:
        e = require(s, Event, correction)
        if e.application_id != a.id:
            raise HTTPException(422, "Correction must reference this application")
    e = Event(
        application_id=a.id,
        status=status,
        occurred_at=date(d.get("occurred_at")),
        actor=d.get("actor", "user"),
        note=d.get("note"),
        evidence=evidence,
        corrects_event_id=correction,
    )
    if status and status != "unknown" and e.occurred_at:
        a.last_verified_at = max(filter(None, (a.last_verified_at, e.occurred_at)))
    s.add(e)
    s.flush()
    recompute(s, a)
    s.flush()
    return serialize(e)


def record_application(
    job_id,
    applied_at=None,
    status="unknown",
    evidence=None,
    idempotency_key=None,
    **extra,
):
    payload = dict(
        job_id=job_id, applied_at=applied_at, status=status, evidence=evidence, **extra
    )

    def run(s):
        require(s, Job, job_id)
        existing = (
            s.scalar(
                select(Application).where(
                    Application.identity == job_id + ":" + str(extra["external_id"])
                )
            )
            if extra.get("external_id")
            else s.scalar(
                select(Application).where(
                    Application.job_id == job_id, Application.external_id.is_(None)
                )
            )
        )
        if existing:
            return detail(s, existing)
        a = Application(
            job_id=job_id,
            external_id=extra.get("external_id"),
            identity=job_id + ":" + str(extra.get("external_id") or "default"),
            applied_at=date(applied_at),
        )
        s.add(a)
        s.flush()
        append(
            s,
            a,
            {
                "status": status,
                "actor": extra.get("actor", "agent"),
                "occurred_at": extra.get("occurred_at"),
                "evidence": evidence,
            },
        )
        return detail(s, a)

    return atomic(idempotency_key, payload, run)


def append_progress(application_id, idempotency_key=None, **data):
    return atomic(
        idempotency_key,
        {"application_id": application_id, **data},
        lambda s: append(s, require(s, Application, application_id), data),
    )


def detail(s, a):
    result = serialize(a)
    result["job"] = serialize(require(s, Job, a.job_id))
    events, corrected = timeline(s, a.id)
    reported_days = [
        e for e in events if e.id not in corrected and (e.evidence or {}).get("official_date")
    ]
    newest = max(reported_days, key=lambda e: (e.recorded_at, e.id), default=None)
    result["official_day"] = newest.evidence["official_date"] if newest else None
    result["events"] = [
        dict(serialize(e), superseded=e.id in corrected) for e in events
    ]
    return result


def get_application(application_id):
    with Session() as s:
        return detail(s, require(s, Application, application_id))


def list_applications(status=None, q=None, source=None):
    with Session() as s:
        rows = [
            detail(s, a)
            for a in s.scalars(
                select(Application).order_by(Application.created_at.desc())
            )
        ]
        return {
            "items": [
                a
                for a in rows
                if (not status or a["status"] == status)
                and (not source or a["job"].get("source") == source)
                and (
                    not q
                    or q.lower()
                    in (a["job"]["company"] + " " + a["job"]["title"]).lower()
                )
            ]
        }


def report_check_result(
    check_id,
    status=None,
    evidence=None,
    occurred_at=None,
    note=None,
    idempotency_key=None,
    **extra,
):
    def run(s):
        c = require(s, Check, check_id)
        if c.state in {"completed", "needs_human", "cancelled"} or (
            c.state == "failed" and c.result
        ):
            return serialize(c)
        a = require(s, Application, c.application_id)
        outcome = extra.get("outcome") or ("changed" if status else "unchanged")
        if outcome in {"needs_human", "failed"} and status:
            raise HTTPException(
                422, "Unverified outcomes cannot change application status"
            )
        if outcome == "changed" and not status:
            raise HTTPException(422, "Changed outcome requires status and evidence")
        if outcome == "unchanged" and (
            not isinstance(evidence, dict)
            or not (evidence.get("content") or evidence.get("url"))
        ):
            raise HTTPException(422, "Unchanged verification requires evidence")
        if status:
            append(
                s,
                a,
                dict(
                    status=status,
                    evidence=evidence,
                    occurred_at=occurred_at,
                    note=note,
                    actor="agent",
                ),
            )
        else:
            recompute(s, a)
        outcome = extra.get("outcome") or ("changed" if status else "unchanged")
        if outcome not in {"changed", "needs_human", "failed", "unchanged"}:
            raise HTTPException(422, "Invalid check outcome")
        c.state = "completed" if outcome in {"changed", "unchanged"} else outcome
        a.needs_human = outcome == "needs_human"
        if a.needs_human:
            a.next_check_at = None
        if outcome in {"changed", "unchanged"}:
            a.last_verified_at = max(
                filter(None, (a.last_verified_at, date(occurred_at) or now()))
            )
        a.updated_at = now()
        c.lease_until = None
        c.last_error = None
        c.result = {
            "status": status,
            "evidence": evidence,
            "note": note,
            "outcome": outcome,
        }
        s.flush()
        return serialize(c)

    return atomic(
        idempotency_key,
        dict(
            check_id=check_id,
            status=status,
            evidence=evidence,
            occurred_at=occurred_at,
            note=note,
            **extra,
        ),
        run,
    )
