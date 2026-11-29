import os

os.environ["DATABASE_URL"] = (
    "sqlite://"  # Never run destructive fixtures on a deployment database.
)
os.environ.setdefault("TRACKJOB_PASSWORD", "testing")
from backend.models import Base, engine, Session, Check, now
from backend import service as s
from backend.worker import tick
from datetime import timedelta
import pytest


@pytest.fixture(autouse=True)
def database():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)


def application():
    j = s.upsert_jobs([{"company": "ACME", "title": "Agent", "external_id": "1"}])[
        "items"
    ][0]
    return s.record_application(
        j["id"], status="submitted", evidence={"content": "receipt"}
    )


def test_evidence_idempotency_and_chronology():
    a = application()
    assert a["applied_at"] is None
    one = s.append_progress(
        a["id"],
        idempotency_key="p1",
        status="interview",
        occurred_at="2026-11-18",
        evidence={"url": "https://official.example/status"},
    )
    assert (
        s.append_progress(
            a["id"],
            idempotency_key="p1",
            status="interview",
            occurred_at="2026-11-18",
            evidence={"url": "https://official.example/status"},
        )
        == one
    )
    s.append_progress(
        a["id"],
        status="screening",
        occurred_at="2026-11-01",
        evidence={"content": "old official email"},
    )
    # Unknown occurrence uses observation order; do not manufacture an applied date.
    assert s.get_application(a["id"])["applied_at"] is None


def test_expired_dispatch_exhausts_and_result_dedupes(monkeypatch):
    a = application()
    with Session.begin() as db:
        c = Check(
            application_id=a["id"],
            state="dispatched",
            attempts=4,
            lease_until=now() - timedelta(seconds=1),
        )
        db.add(c)
        db.flush()
        id = c.id
    tick()
    with Session() as db:
        assert db.get(Check, id).state == "failed"
    first = s.report_check_result(
        id, status="offer", evidence={"content": "official offer"}
    )
    second = s.report_check_result(
        id, status="rejected", evidence={"content": "duplicate callback"}
    )
    assert first == second
    assert s.get_application(a["id"])["status"] == "offer"
    assert s.get_application(a["id"])["next_check_at"] is None


def test_cross_source_identity_and_evidence_counts():
    from backend.app import dashboard

    job = {
        "company": "C",
        "title": "Dev",
        "url": "https://EXAMPLE.com/team#/job/1",
        "url_is_detail": True,
    }
    initial = s.upsert_jobs([job])["items"][0]["id"]
    upgraded = s.upsert_jobs([dict(job, source="ats", external_id="1")])["items"][0]
    assert upgraded["id"] == initial
    assert s.upsert_jobs([job])["items"][0]["id"] == initial
    second = s.upsert_jobs([dict(job, source="ats", external_id="2")])["items"][0]
    assert second["id"] != initial
    app = s.record_application(
        initial, status="submitted", evidence={"content": "received"}
    )
    assert dashboard()["verified"] == 1 and dashboard()["unknown_applied_date"] == 1
    observed = s.append_progress(
        app["id"], status="interview", evidence={"content": "invitation"}
    )
    s.append_progress(
        app["id"],
        status="screening",
        corrects_event_id=observed["id"],
        evidence={"content": "corrected"},
    )
    assert dashboard()["interview_ever"] == 0
