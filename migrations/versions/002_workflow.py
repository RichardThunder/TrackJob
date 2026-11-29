from alembic import op
from backend.workflow_models import profiles, matches, grants, runs, blocks, proofs

revision = "002"
down_revision = "001"


def upgrade():
    for table in (profiles, matches, grants, runs, blocks, proofs):
        table.create(op.get_bind())


def downgrade():
    for table in (proofs, blocks, runs, grants, matches, profiles):
        table.drop(op.get_bind())
