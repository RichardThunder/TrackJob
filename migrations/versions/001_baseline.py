"""Adopt v1 databases only after checking each existing table's columns."""

from alembic import op
from sqlalchemy import inspect
from backend.models import Base

revision = "001"
down_revision = None


def upgrade():
    conn = op.get_bind()
    for t in Base.metadata.sorted_tables:
        if t.name.startswith("wf_"):
            continue
        inspector = inspect(conn)
        if inspector.has_table(t.name):
            if set(t.c.keys()) - {c["name"] for c in inspector.get_columns(t.name)}:
                raise RuntimeError("Incompatible v1 table: " + t.name)
        else:
            t.create(conn)


def downgrade():
    raise RuntimeError("Restore the v1 backup to roll back the baseline")
