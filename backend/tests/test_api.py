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


def test_stream_endpoint_emits_ndjson_events(monkeypatch):
    import json
    from services.test_generation import TestGenerationService

    def fake_stream(**kwargs):
        yield {"type": "step", "kind": "start", "title": "Agent started"}
        yield {"type": "step", "kind": "pass", "title": "Sandbox run passed"}
        yield {"type": "result", "imports_and_setup": "import x;", "test_cases": [{"id": "t1", "code": "..."}],
               "proposed_plan": [], "suggested_file_path": "src/test/java/FooTest.java", "interactive_questions": None}

    monkeypatch.setattr(TestGenerationService, "stream_tests", staticmethod(fake_stream))
    client = TestClient(main.app)
    body = {"file_content": "class Foo {}", "selected_code": "class Foo {}", "selection_range": {"start": 0, "end": 0},
            "language": "java", "configuration": {}, "framework": "junit"}
    response = client.post("/generate_tests/stream", json=body)
    assert response.status_code == 200
    events = [json.loads(line) for line in response.text.splitlines() if line]
    assert [e["type"] for e in events] == ["step", "step", "result"]
    assert events[-1]["status"] == "success"
    assert events[-1]["test_cases"][0]["id"] == "t1"


def test_stream_endpoint_reports_errors_in_band(monkeypatch):
    import json
    from services.test_generation import TestGenerationService

    def broken(**kwargs):
        yield {"type": "step", "kind": "start", "title": "Agent started"}
        raise RuntimeError("model unavailable")

    monkeypatch.setattr(TestGenerationService, "stream_tests", staticmethod(broken))
    client = TestClient(main.app)
    body = {"file_content": "", "selected_code": "", "selection_range": {"start": 0, "end": 0},
            "language": "java", "configuration": {}, "framework": "junit"}
    events = [json.loads(l) for l in client.post("/generate_tests/stream", json=body).text.splitlines() if l]
    assert events[-1] == {"type": "error", "message": "model unavailable"}
