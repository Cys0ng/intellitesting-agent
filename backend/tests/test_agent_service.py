import json

from langchain_core.messages import ToolMessage

from langchain_core.messages import AIMessage, HumanMessage

from services import agent_service
from services.agent_service import _compile_graph, _same_failure_as_last_run


def _run(stdout="", error=None, stderr="", passed=False):
    data = {"passed": passed, "stdout": stdout, "stderr": stderr}
    if error:
        data["error"] = error
    return json.dumps(data)


ASSERT_FAIL = "There was 1 failure:\n1) testSave10(com.shop.CheckoutCalculatorTest)\njava.lang.AssertionError: expected:<48.74> but was:<61.24>\n\tat org.junit.Assert.fail(Assert.java:89)"


def test_repeated_assertion_failure_is_detected():
    history = [ToolMessage(content=_run(ASSERT_FAIL), name="run_unit_tests", tool_call_id="1")]
    assert _same_failure_as_last_run(history, _run(ASSERT_FAIL))


def test_different_failure_is_not_flagged():
    history = [ToolMessage(content=_run(ASSERT_FAIL), name="run_unit_tests", tool_call_id="1")]
    other = ASSERT_FAIL.replace("testSave10", "testGold").replace("48.74", "50.00")
    assert not _same_failure_as_last_run(history, _run(other))


def test_compile_errors_in_different_temp_folders_compare_equal():
    first = "C:\\Users\\me\\AppData\\Local\\Temp\\tmpabc123\\FooTest.java:3: error: package org.junit does not exist"
    second = first.replace("tmpabc123", "tmpxyz789")
    history = [ToolMessage(content=_run(error="Compilation Failed", stderr=first), name="run_unit_tests", tool_call_id="1")]
    assert _same_failure_as_last_run(history, _run(error="Compilation Failed", stderr=second))


def test_first_run_and_passing_runs_are_not_flagged():
    assert not _same_failure_as_last_run([], _run(ASSERT_FAIL))
    history = [ToolMessage(content=_run(passed=True), name="run_unit_tests", tool_call_id="1")]
    assert not _same_failure_as_last_run(history, _run(passed=True))


class ScriptedLLM:
    """Stands in for the model: returns the given replies in order."""
    def __init__(self, replies):
        self.replies = list(replies)

    def invoke(self, messages):
        return self.replies.pop(0)


def test_passing_sandbox_run_still_lets_the_agent_submit(monkeypatch):
    monkeypatch.setattr(agent_service.TestRunner, "run_test",
                        staticmethod(lambda language, code, source_code=None: {"passed": True, "stdout": "OK (1 test)"}))
    run = AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "id": "1",
                                              "args": {"test_code": "class T {}", "language": "java"}}])
    submit = AIMessage(content="", tool_calls=[{"name": "submit_final_result", "id": "2", "args": {
        "explanation": "x", "interactive_questions": [], "imports_and_setup": "public class T {",
        "test_cases": [{"id": "t", "intent": "i", "expected_behavior": "e", "code": "@Test public void t() {}"}]}}])
    graph = _compile_graph(ScriptedLLM([run, submit]))
    state = graph.invoke({"messages": [HumanMessage(content="go")], "file_content": "", "language": "java",
                          "iterations": 0, "test_cases": []})
    assert len(state["test_cases"]) == 1
    assert "submit_final_result" in json.loads(state["messages"][2].content)["note"]


def test_submit_without_a_sandbox_run_is_sent_back(monkeypatch):
    monkeypatch.setattr(agent_service.TestRunner, "run_test",
                        staticmethod(lambda language, code, source_code=None: {"passed": True, "stdout": "OK"}))
    args = {"explanation": "x", "interactive_questions": [], "imports_and_setup": "public class T {",
            "test_cases": [{"id": "t", "intent": "i", "expected_behavior": "e", "code": "@Test public void t() {}"}]}
    submit = lambda i: AIMessage(content="", tool_calls=[{"name": "submit_final_result", "id": i, "args": args}])
    run = AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "id": "r",
                                              "args": {"test_code": "class T {}", "language": "java"}}])
    graph = _compile_graph(ScriptedLLM([submit("1"), run, submit("2")]))
    state = graph.invoke({"messages": [HumanMessage(content="go")], "file_content": "", "language": "java",
                          "iterations": 0, "test_cases": []})
    names = [m.name for m in state["messages"] if hasattr(m, "name") and m.name]
    assert names == ["submit_final_result", "run_unit_tests", "submit_final_result"]
    assert state["messages"][2].content == agent_service.UNVERIFIED_SUBMIT_NOTE
    assert len(state["test_cases"]) == 1


def test_text_only_reply_is_sent_back_once(monkeypatch):
    monkeypatch.setattr(agent_service.TestRunner, "run_test",
                        staticmethod(lambda language, code, source_code=None: {"passed": True, "stdout": "OK"}))
    args = {"explanation": "x", "interactive_questions": [], "imports_and_setup": "public class T {",
            "test_cases": [{"id": "t", "intent": "i", "expected_behavior": "e", "code": "@Test public void t() {}"}]}
    text_only = AIMessage(content='{"imports_and_setup": "...", "test_cases": []}')
    run = AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "id": "r",
                                              "args": {"test_code": "class T {}", "language": "java"}}])
    submit = AIMessage(content="", tool_calls=[{"name": "submit_final_result", "id": "s", "args": args}])
    graph = _compile_graph(ScriptedLLM([text_only, run, submit]))
    state = graph.invoke({"messages": [HumanMessage(content="go")], "file_content": "", "language": "java",
                          "iterations": 0, "test_cases": []})
    assert state["messages"][2].content == agent_service.NO_TOOL_CALL_NOTE
    assert len(state["test_cases"]) == 1


def test_second_text_only_reply_ends_the_run():
    graph = _compile_graph(ScriptedLLM([AIMessage(content="a"), AIMessage(content="b")]))
    state = graph.invoke({"messages": [HumanMessage(content="go")], "file_content": "", "language": "java",
                          "iterations": 0, "test_cases": []})
    assert [m.content for m in state["messages"]][-1] == "b"


def test_with_a_spec_the_first_green_run_asks_for_a_spec_check(monkeypatch):
    monkeypatch.setattr(agent_service.TestRunner, "run_test",
                        staticmethod(lambda language, code, source_code=None: {"passed": True, "stdout": "OK"}))
    args = {"explanation": "x", "interactive_questions": [], "imports_and_setup": "public class T {",
            "test_cases": [{"id": "t", "intent": "i", "expected_behavior": "e", "code": "@Test public void t() {}"}]}
    run = lambda i: AIMessage(content="", tool_calls=[{"name": "run_unit_tests", "id": i,
                                                       "args": {"test_code": "class T {}", "language": "java"}}])
    submit = AIMessage(content="", tool_calls=[{"name": "submit_final_result", "id": "s", "args": args}])
    graph = _compile_graph(ScriptedLLM([run("1"), run("2"), submit]))
    state = graph.invoke({"messages": [HumanMessage(content="go")], "file_content": "", "language": "java",
                          "iterations": 0, "test_cases": [], "has_spec": True})
    notes = [json.loads(m.content)["note"] for m in state["messages"] if getattr(m, "name", None) == "run_unit_tests"]
    assert notes == [agent_service.SPEC_PASSED_NOTE, agent_service.PASSED_NOTE]
    assert len(state["test_cases"]) == 1
