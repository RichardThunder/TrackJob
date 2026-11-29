"""Run against isolated databases in subprocesses; the developer's .env is never loaded."""

import os, subprocess, sys
from pathlib import Path
import pytest


@pytest.mark.parametrize("dialect", ["sqlite", "postgres"])
def test_full_stack(tmp_path, dialect):
    url = "sqlite:///" + str(tmp_path / "isolated.db")
    if dialect == "postgres":
        url = os.getenv("TRACKJOB_TEST_POSTGRES_URL")
        if not url:
            pytest.skip(
                "set TRACKJOB_TEST_POSTGRES_URL to an empty disposable database"
            )
    env = {
        **os.environ,
        "DATABASE_URL": url,
        "TRACKJOB_VAULT": str(tmp_path / "vault"),
        "TRACKJOB_WORKFLOW_EVIDENCE": str(tmp_path / "proof"),
        "TRACKJOB_USERNAME": "演练账号",
        "TRACKJOB_PASSWORD": "test-login",
        "TRACKJOB_DEVICE_TOKEN": "isolated-device",
        "TRACKJOB_BASE_URL": "http://testserver",
        "TRACKJOB_LOCAL_PASSWORD": "local-test",
        "TRACKJOB_OCR_LANG": "eng",
        "TRACKJOB_MODEL_URL": "",
        "TRACKJOB_TEST_ROOT": str(tmp_path),
        "PYTHONPATH": str(Path(__file__).resolve().parents[1]),
    }
    subprocess.run(
        [sys.executable, str(Path(__file__).with_name("workflow_scenarios.py"))],
        env=env,
        check=True,
    )
