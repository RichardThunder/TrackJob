from alembic import op
from backend.workflow_models import material_info

revision = "003"
down_revision = "002"


def upgrade():
    material_info.create(op.get_bind())


def downgrade():
    material_info.drop(op.get_bind())
