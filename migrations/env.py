from alembic import context
from backend.models import engine, Base
from backend import workflow_models


def migrate(connection):
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


if "connection" in context.config.attributes:
    migrate(context.config.attributes["connection"])
else:
    with engine.begin() as connection:
        migrate(connection)
