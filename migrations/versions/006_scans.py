"""Persist agent scan progress and cooperative stop requests."""

from alembic import op

from backend.workflow_models import scans

revision = "006"
down_revision = "005"


def upgrade():
    scans.create(op.get_bind())


def downgrade():
    scans.drop(op.get_bind())
