"""Workflow tables. Legacy recruitment stages remain on Application and Event."""

from sqlalchemy import (
    Column,
    Table,
    UniqueConstraint,
    Integer,
    String,
    DateTime,
    ForeignKey,
    JSON,
    Index,
    text,
)
from .models import Base, uid, now


def table(name, *columns):
    return Table(
        "wf_" + name,
        Base.metadata,
        Column("id", String, primary_key=True, default=uid),
        *columns,
    )


def col(name, typ=String, **kwargs):
    return Column(name, typ, nullable=False, **kwargs)


profiles = table(
    "profiles",
    col("device"),
    col("materials", JSON),
    col("created", DateTime, default=now),
)
matches = table(
    "matches",
    col("job_id", ForeignKey("jobs.id")),
    col("profile", ForeignKey("wf_profiles.id")),
    col("fingerprint"),
    col("summary", JSON),
    UniqueConstraint("job_id", "profile"),
)
grants = table(
    "grants",
    col("policy", JSON),
    col("expires", DateTime),
    col("capacity", Integer),
    col("allocated", Integer, default=0),
    Column("revoked", DateTime),
)
runs = table(
    "runs",
    col("job_id", ForeignKey("jobs.id")),
    col("grant_id", ForeignKey("wf_grants.id")),
    col("profile", ForeignKey("wf_profiles.id")),
    col("materials", JSON),
    col("channel"),
    col("account"),
    col("company"),
    col("state"),
    col("epoch", Integer, default=0),
    Column("owner", String),
    Column("lease", DateTime),
    Column("workspace", String),
    Column("note", String),
    Column("preview", JSON),
    Column("attempt", String, unique=True),
    Column("result", JSON),
    Column("application_id", ForeignKey("applications.id")),
    col("created", DateTime, default=now),
)
for index, fields, predicate in [
    ("wf_one_job", ["job_id", "account"], "state != 'closed'"),
    ("wf_one_writer", ["company", "account"], "owner IS NOT NULL"),
]:
    Index(
        index,
        *(runs.c[f] for f in fields),
        unique=True,
        sqlite_where=text(predicate),
        postgresql_where=text(predicate),
    )
blocks = table(
    "blocks",
    col("run_id", ForeignKey("wf_runs.id")),
    col("entry"),
    col("revision", Integer),
    col("snapshot", JSON),
    UniqueConstraint("run_id", "entry"),
)
proofs = table(
    "proofs", col("run_id", ForeignKey("wf_runs.id")), col("filename"), col("sha256")
)

material_info = table("material_info", col("device"), col("purpose"), col("extension"))
history = table(
    "history",
    col("run_id", ForeignKey("wf_runs.id")),
    col("action"),
    col("details", JSON),
    col("created", DateTime, default=now),
)

scans = table(
    "scans",
    col("writer"),
    col("snapshot", JSON),
    col("stop_requested", Integer, default=0),
    col("created", DateTime, default=now),
    col("updated", DateTime, default=now),
)

scan_reviews = table("scan_reviews", col("created", DateTime, default=now))
