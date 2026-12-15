import json

from langchain_core.messages import AIMessage, ToolMessage

import services.test_generation as tg

JAVA = "package com.acme;\npublic class Calc { public int add(int a, int b) { return a + b; } }"


class FakeGraph:
    """Replays a fixed sequence of LangGraph `updates` chunks."""

    def __init__(self, chunks):
        self.chunks = chunks

    def stream(self, state, stream_mode):
        assert stream_mode == "updates"
        yield from self.chunks


def run(monkeypatch, chunks, **overrides):
    monkeypatch.setattr(tg, "build_agent_app", lambda api_key=None: FakeGraph(chunks))
    args = dict(file_content=JAVA, selected_code=JAVA, selection_range={"start": 0, "end": 1},
                language="java", framework="junit", configuration={}, file_path="src/main/java/com/acme/Calc.java",
                specification="add returns the sum")
    args.update(overrides)
    return list(tg.TestGenerationService.stream_tests(**args))


def test_stream_reports_fix_loop_and_final_result(monkeypatch):
    case = {"id": "testAdd", "intent": "sum", "expected_behavior": "3", "code": "@Test public void testAdd() {}"}
    chunks = [
        {"agent": {"messages": [AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "args": {}, "id": "1"}])], "iterations": 1}},
        {"tools": {"messages": [ToolMessage(content=json.dumps({"passed": False, "stderr": "boom"}), name="run_unit_tests", tool_call_id="1")]}},
        {"agent": {"messages": [AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "args": {}, "id": "2"}])], "iterations": 2}},
        {"tools": {"messages": [ToolMessage(content=json.dumps({"passed": True}), name="run_unit_tests", tool_call_id="2")]}},
        {"agent": {"messages": [AIMessage(content="", tool_calls=[{"name": "submit_final_result", "args": {"test_cases": [case]}, "id": "3"}])], "iterations": 3}},
        {"tools": {"messages": [], "imports_and_setup": "import org.junit.Test;", "test_cases": [case]}},
    ]
    events = run(monkeypatch, chunks)
    kinds = [e.get("kind") for e in events if e["type"] == "step"]
    assert kinds == ["start", "run", "fail", "run", "pass", "submit"]
    result = events[-1]
    assert result["type"] == "result"
    assert result["test_cases"] == [case]
    assert result["imports_and_setup"] == "import org.junit.Test;"
    assert result["suggested_file_path"] == "src/test/java/com/acme/CalcTest.java"


def test_stream_writes_a_run_log(monkeypatch, tmp_path):
    case = {"id": "testAdd", "intent": "sum", "expected_behavior": "3", "code": "@Test public void testAdd() {}"}
    chunks = [{"tools": {"messages": [], "imports_and_setup": "", "test_cases": [case]}}]
    run(monkeypatch, chunks)
    logs = list((tmp_path / "run-logs").glob("*.jsonl"))
    assert len(logs) == 1
    records = [json.loads(line) for line in logs[0].read_text(encoding="utf-8").splitlines()]
    assert [r["event"] for r in records] == ["run_start", "run_end"]
    assert records[0]["language"] == "java" and records[0]["messages"]
    assert records[1]["result"]["test_cases"] == [case]


def test_stream_rejects_unsupported_language(monkeypatch):
    events = run(monkeypatch, [], language="cobol")
    assert events == [{"type": "error", "message": "Unsupported language: cobol"}]


def test_earlier_suite_is_replayed_as_code_not_json():
    payload = json.dumps({"imports_and_setup": "import org.junit.Test;",
                          "test_cases": [{"id": "testAdd", "intent": "sum", "expected_behavior": "3",
                                          "code": "@Test public void testAdd() {}"}]})
    text = tg.TestGenerationService._history_text(payload)
    assert not text.lstrip().startswith("{")
    assert "@Test public void testAdd() {}" in text and "testAdd: sum" in text
    assert tg.TestGenerationService._history_text("### plain text") == "### plain text"
