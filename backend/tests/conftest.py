import os
import sys

# Make the backend package importable when running `pytest` from backend/.
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import pytest


@pytest.fixture(autouse=True)
def _run_logs_in_tmp(tmp_path, monkeypatch):
    """Keep run logs from tests out of the repo's logs/ folder."""
    monkeypatch.setenv("RUN_LOG_DIR", str(tmp_path / "run-logs"))
