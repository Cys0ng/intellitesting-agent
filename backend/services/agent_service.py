import os
import operator
import re
import json
from typing import TypedDict, Annotated, List, Union, Optional

from langchain_deepseek import ChatDeepSeek
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, BaseMessage, ToolMessage
from langgraph.graph import StateGraph, END
from langgraph.prebuilt import ToolNode

from core.tools import run_unit_tests, analyze_source_code, read_file
from core.test_runner import TestRunner
from core import run_log
from dotenv import load_dotenv

load_dotenv()

from langchain_core.tools import tool
from schemas import AgentOutput

# Any DeepSeek model with tool calls works; override with DEEPSEEK_MODEL in .env.
DEFAULT_MODEL = "deepseek-flash"

@tool
def submit_final_result(
    explanation: str, 
    interactive_questions: List[str], 
    imports_and_setup: str,
    test_cases: List[dict]
):
    """
    Submits the final test generation result.
    Call this tool ONLY when you have successfully generated a comprehensive test suite.
    
    Args:
        explanation: A brief Markdown explanation of the strategy.
        interactive_questions: Questions for the user about edge cases (if any).
        imports_and_setup: The required import statements and any setup/teardown methods.
        test_cases: A list of dicts representing the generated independent test cases. Each dict must have 'id', 'intent', 'expected_behavior', and 'code' keys.
    """
    return "Result submitted successfully."

@tool
def submit_test_plan(
    explanation: str,
    plan_cases: List[dict]
):
    """
    Submits a proposed test plan for user review when no specification is provided.
    Call this tool ONLY when you are in Interactive Mode and have a test plan ready.
    Do NOT generate code yet.
    
    Args:
        explanation: A brief summary of the test plan.
        plan_cases: A list of dicts, where each dict has 'scenario', 'inputs', 'expected_output',
            'category' ('happy' for normal use, 'boundary' for limits and edge values, 'error' for
            invalid input or exceptions) and 'rationale' (one sentence on why the case matters) keys.
    """
    return "Test plan submitted for user review."

UNVERIFIED_SUBMIT_NOTE = (
    "Rejected: you have not run these tests yet. Call run_unit_tests with the complete test file first, "
    "then call submit_final_result again."
)


def _ran_tests_this_turn(messages) -> bool:
    """True if run_unit_tests was called since the developer's latest message."""
    for msg in reversed(messages):
        if isinstance(msg, ToolMessage) and msg.name == "run_unit_tests":
            return True
        if isinstance(msg, HumanMessage):
            return False
    return False


PASSED_NOTE = "All tests passed. Now call submit_final_result with exactly these tests."

SPEC_PASSED_NOTE = (
    "Every test passed against the current code. With a specification, that needs one check before you "
    "submit: the code may have bugs, so a suite that agrees with it everywhere may have copied it. Go through "
    "the specification rule by rule. For each rule, name the test that covers it and recompute its expected "
    "value from the rule alone, not from the code or from earlier tests. Boundaries such as 'X or more' need a "
    "test at exactly X. If any expected value or boundary was wrong, fix the test and call run_unit_tests "
    "again; a failure there means the code differs from the spec, which is the point. If every value already "
    "matches the specification, call submit_final_result."
)


def _passed_before_this_turn_run(messages) -> bool:
    """Has a sandbox run already passed since the developer's last message?"""
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return False
        if isinstance(msg, ToolMessage) and msg.name == "run_unit_tests":
            try:
                if json.loads(msg.content).get("passed") is True:
                    return True
            except (TypeError, ValueError):
                pass
    return False

REPEATED_FAILURE_NOTE = (
    "This is the same failure as the previous run, so the last fix did not work. Do not try it again. "
    "Without a specification: delete the failing test. With a specification: keep it, because it shows a bug. "
    "Then call submit_final_result now and mention the failing test in the explanation."
)


def _failure_signature(result_json: str) -> str:
    """The failing test names and assertion lines of a sandbox run, or '' if it passed or is unreadable."""
    try:
        data = json.loads(result_json)
    except (TypeError, ValueError):
        return ""
    if data.get("passed"):
        return ""
    text = "\n".join(str(data.get(k, "")) for k in ("error", "stdout", "stderr"))
    lines = [l.strip() for l in text.splitlines()
             if (l.strip()[:1].isdigit() and ")" in l) or "Error" in l or "error:" in l]
    # Drop the random sandbox folder from compiler paths so repeated runs compare equal.
    return "\n".join(re.sub(r"\S*[\\/]tmp\w*[\\/]", "", l) for l in lines)


NO_TOOL_CALL_NOTE = (
    "You replied with text only, so the developer received nothing. Do not write the result as text: "
    "call submit_test_plan, or run the tests with run_unit_tests and then call submit_final_result."
)


def _same_failure_as_last_run(messages, result_json: str) -> bool:
    current = _failure_signature(result_json)
    if not current:
        return False
    for msg in reversed(messages):
        if isinstance(msg, ToolMessage) and msg.name == "run_unit_tests":
            return _failure_signature(msg.content) == current
    return False


# 1. Define Agent State
class AgentState(TypedDict):
    messages: Annotated[List[BaseMessage], operator.add]
    file_content: str
    selected_code: str
    language: str
    framework: str
    final_test_code: str
    imports_and_setup: str
    test_cases: List[dict]
    proposed_plan: List[dict]
    interactive_questions: Optional[List[str]]
    iterations: int
    log_path: Optional[str]
    has_spec: bool

# 2. Setup LLM and Tools
tools = [analyze_source_code, run_unit_tests, read_file, submit_final_result, submit_test_plan]

# Cache for the default (server-key) app to avoid rebuilding every request
_default_app = None

def build_agent_app(api_key: str = None):
    """Build a compiled LangGraph app, optionally with a user-provided API key."""
    global _default_app
    resolved_key = api_key or os.getenv("DEEPSEEK_API_KEY")

    # Return cached app if using the server's default key
    if not api_key and _default_app is not None:
        return _default_app

    llm = ChatDeepSeek(
        model=os.getenv("DEEPSEEK_MODEL") or DEFAULT_MODEL,
        api_key=resolved_key,
        temperature=0,
        # Thinking mode is slower and, with tools, needs its reasoning sent back on every turn.
        extra_body={"thinking": {"type": "disabled"}},
        # Fail fast on rate limits instead of retrying silently for minutes.
        max_retries=1,
        timeout=300,
    )
    llm_with_tools = llm.bind_tools(tools)

    compiled = _compile_graph(llm_with_tools)

    if not api_key:
        _default_app = compiled

    return compiled

def _compile_graph(llm_with_tools):
    """Compile a LangGraph agent with the given LLM."""

    def agent_node(state: AgentState):
        messages = state["messages"]
        log_path = state.get("log_path")
        iteration = state.get("iterations", 0) + 1
        timer = run_log.Timer()
        try:
            print("--- Invoking LLM ---")
            response = llm_with_tools.invoke(messages)
            run_log.event(log_path, "llm_response", iteration=iteration, duration_ms=timer.ms(),
                          content=response.content, tool_calls=response.tool_calls,
                          usage=getattr(response, "usage_metadata", None))
            print(f"DEBUG: LLM Response Type: {type(response)}")
            print(f"DEBUG: LLM Tool Calls: {response.tool_calls}")
            if response.content:
                print(f"DEBUG: LLM Content (Truncated): {str(response.content)[:100]}...")
        except Exception as e:
            print(f"ERROR: LLM Invocation Failed: {e}")
            run_log.event(log_path, "llm_error", iteration=iteration, duration_ms=timer.ms(), error=str(e))
            response = AIMessage(content=f"Error invoking LLM: {str(e)}")
        iterations = state.get("iterations", 0) + 1
        return {"messages": [response], "iterations": iterations}

    def tool_node_wrapper(state: AgentState):
        messages = state["messages"]
        last_message = messages[-1]
        if not hasattr(last_message, "tool_calls") or not last_message.tool_calls:
            return {"messages": []}

        tool_calls = last_message.tool_calls
        print(f"DEBUG: Processing {len(tool_calls)} tool calls...")
        outputs = []
        final_code_update = None
        imports_update = None
        cases_update = None
        plan_update = None
        questions_update = None

        for tool_call in tool_calls:
            tool_name = tool_call["name"]
            print(f"DEBUG: Executing Tool: {tool_name}")
            tool_args = tool_call["args"]
            result_content = ""

            if tool_name == "submit_final_result" and not _ran_tests_this_turn(messages) and state.get("iterations", 0) < 7:
                # Never hand the developer tests that were not compiled and run at least once.
                result_content = UNVERIFIED_SUBMIT_NOTE
            elif tool_name == "submit_final_result":
                imports_update = tool_args.get("imports_and_setup", "")
                cases_update = tool_args.get("test_cases", [])
                questions_update = tool_args.get("interactive_questions", [])
                result_content = "Submission accepted."
            elif tool_name == "submit_test_plan":
                plan_update = tool_args.get("plan_cases", [])
                questions_update = [tool_args.get("explanation", "Please review the proposed test plan.")]
                result_content = "Test plan submission accepted."
            elif tool_name == "run_unit_tests":
                final_code_update = tool_args.get("test_code")
                try:
                    # Compile against the real code under test, not just the test file.
                    result_content = json.dumps(TestRunner.run_test(
                        tool_args.get("language") or state.get("language", ""),
                        tool_args.get("test_code", ""),
                        source_code=state.get("file_content"),
                    ))
                    if json.loads(result_content).get("passed") is True:
                        # With a spec, the first all-green run gets a self-check before submitting.
                        note = SPEC_PASSED_NOTE if state.get("has_spec") and not _passed_before_this_turn_run(messages) else PASSED_NOTE
                        result_content = json.dumps({**json.loads(result_content), "note": note})
                    elif _same_failure_as_last_run(messages, result_content):
                        result_content = json.dumps({**json.loads(result_content), "note": REPEATED_FAILURE_NOTE})
                except Exception as e:
                    result_content = json.dumps({"passed": False, "error_message": f"Tool execution failed: {str(e)}"})
            elif tool_name == "analyze_source_code":
                try:
                    result = analyze_source_code.invoke(tool_args)
                    result_content = result
                except Exception as e:
                    result_content = f"Analysis failed: {str(e)}"
            elif tool_name == "read_file":
                try:
                    result = read_file.invoke(tool_args)
                    result_content = result
                except Exception as e:
                    result_content = f"Read file failed: {str(e)}"
            else:
                result_content = f"Unknown tool: {tool_name}"

            run_log.event(state.get("log_path"), "tool", name=tool_name, args=tool_args, result=result_content)
            outputs.append(ToolMessage(content=result_content, name=tool_name, tool_call_id=tool_call["id"]))

        update_dict = {"messages": outputs}
        if final_code_update:
            update_dict["final_test_code"] = final_code_update
        if imports_update is not None:
            update_dict["imports_and_setup"] = imports_update
        if cases_update is not None:
            update_dict["test_cases"] = cases_update
        if plan_update is not None:
            update_dict["proposed_plan"] = plan_update
        if questions_update is not None:
            update_dict["interactive_questions"] = questions_update
        return update_dict

    def nudge_node(state: AgentState):
        run_log.event(state.get("log_path"), "nudge", note=NO_TOOL_CALL_NOTE)
        return {"messages": [HumanMessage(content=NO_TOOL_CALL_NOTE)]}

    def should_continue(state: AgentState):
        messages = state["messages"]
        last_message = messages[-1]
        if not hasattr(last_message, "tool_calls") or not last_message.tool_calls:
            content = str(getattr(last_message, "content", ""))
            already_nudged = any(isinstance(m, HumanMessage) and m.content == NO_TOOL_CALL_NOTE for m in messages)
            # A text-only answer ends the run with nothing to show: send it back once.
            if not content.startswith("Error invoking LLM") and not already_nudged and state["iterations"] <= 8:
                return "nudge"
            return END
        if state["iterations"] > 8:
            return END
        return "tools"

    def check_test_results(state: AgentState):
        messages = state["messages"]
        for msg in reversed(messages):
            if not isinstance(msg, ToolMessage):
                break
            if msg.name in ["submit_final_result", "submit_test_plan"] and msg.content != UNVERIFIED_SUBMIT_NOTE:
                return END
        # A passing sandbox run is not the end: the agent still has to submit the tests
        # (submit_final_result), or the IDE gets nothing to show.
        return "agent"

    workflow = StateGraph(AgentState)
    workflow.add_node("agent", agent_node)
    workflow.add_node("tools", tool_node_wrapper)
    workflow.add_node("nudge", nudge_node)
    workflow.set_entry_point("agent")
    workflow.add_conditional_edges("agent", should_continue, {"tools": "tools", "nudge": "nudge", END: END})
    workflow.add_edge("nudge", "agent")
    workflow.add_conditional_edges("tools", check_test_results, {"agent": "agent", END: END})
    return workflow.compile()
