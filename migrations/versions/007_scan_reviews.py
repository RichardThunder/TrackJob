"""Record operator reviews separately from scan producer snapshots."""

from alembic import op

from backend.workflow_models import scan_reviews

revision = "007"
down_revision = "006"


def upgrade():
    scan_reviews.create(op.get_bind())


def downgrade():
    scan_reviews.drop(op.get_bind())
