import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture(autouse=True)
def reset_rate_limit():
    main.rate_limit_store.clear()
    yield
    main.rate_limit_store.clear()


def test_rate_limit_allows_daily_quota_then_blocks():
    ip = "203.0.113.7"
    for _ in range(main.DAILY_LIMIT):
        assert main.check_rate_limit(ip) is True
    assert main.check_rate_limit(ip) is False
    # Other clients are unaffected.
    assert main.check_rate_limit("198.51.100.1") is True


def test_remote_execution_can_be_disabled(monkeypatch):
    monkeypatch.setenv("DISABLE_TEST_EXECUTION", "true")
    client = TestClient(main.app)
    response = client.post("/run_tests", json={"language": "python", "test_code": "def test_x(): pass"})
    assert response.status_code == 403
