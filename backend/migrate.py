"""Serialize startup schema upgrades across both service processes."""

from pathlib import Path
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from .models import engine


def upgrade():
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with engine.begin() as conn:
        if conn.dialect.name == "postgresql":
            conn.execute(text("SELECT pg_advisory_xact_lock(71291854)"))
        elif conn.dialect.name == "sqlite":
            conn.exec_driver_sql("BEGIN IMMEDIATE")
        config.attributes["connection"] = conn
        command.upgrade(config, "head")


if __name__ == "__main__":
    upgrade()
