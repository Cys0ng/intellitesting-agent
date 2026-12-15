import json

from langchain_core.messages import AIMessage, ToolMessage

from services.agent_events import describe_update


def call(name, args=None, id="c1"):
    return {"name": name, "args": args or {}, "id": id}


def kinds(events):
    return [e["kind"] for e in events]


def test_agent_tool_calls_become_steps():
    msg = AIMessage(content="", tool_calls=[
        call("analyze_source_code", id="a"),
        call("run_unit_tests", {"test_code": "x", "language": "java"}, id="b"),
    ])
    events = describe_update("agent", {"messages": [msg], "iterations": 1})
    assert kinds(events) == ["analyze", "run"]
    assert all(e["type"] == "step" for e in events)


def test_plan_and_submit_report_counts():
    plan = AIMessage(content="", tool_calls=[call("submit_test_plan", {"plan_cases": [{}, {}, {}]})])
    final = AIMessage(content="", tool_calls=[call("submit_final_result", {"test_cases": [{}]})])
    assert "3 scenarios" in describe_update("agent", {"messages": [plan]})[0]["title"]
    assert "Submitting 1 test case" in describe_update("agent", {"messages": [final]})[0]["title"]


def test_failed_sandbox_run_includes_error_detail():
    result = {"passed": False, "error": "Compilation Failed", "stderr": "Foo.java:3: error: cannot find symbol\n\n  symbol: Bar"}
    msg = ToolMessage(content=json.dumps(result), name="run_unit_tests", tool_call_id="b")
    [event] = describe_update("tools", {"messages": [msg]})
    assert event["kind"] == "fail"
    assert "cannot find symbol" in event["detail"]


def test_passed_sandbox_run():
    msg = ToolMessage(content=json.dumps({"passed": True}), name="run_unit_tests", tool_call_id="b")
    assert kinds(describe_update("tools", {"messages": [msg]})) == ["pass"]


def test_analysis_summary_lists_classes_and_methods():
    info = {"classes": ["LoanProcessor"], "methods": ["approveLoan", "riskScore"]}
    msg = ToolMessage(content=json.dumps(info), name="analyze_source_code", tool_call_id="a")
    [event] = describe_update("tools", {"messages": [msg]})
    assert "LoanProcessor" in event["title"] and "approveLoan" in event["title"]


def test_llm_errors_and_empty_updates():
    err = AIMessage(content="Error invoking LLM: quota exceeded")
    assert kinds(describe_update("agent", {"messages": [err]})) == ["error"]
    assert describe_update("tools", None) == []
    assert describe_update("tools", {"messages": []}) == []
