"""Turn LangGraph state updates into short, human-readable progress events.

The VS Code extension shows these as a live timeline, so the developer can watch the
agent analyse the code, generate tests, run them in the sandbox and repair failures.
"""
import json
from typing import Any, Dict, List

MAX_DETAIL = 600


def _short(text: Any, limit: int = MAX_DETAIL) -> str:
    text = str(text or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _first_error_lines(result: Dict[str, Any]) -> str:
    """Pick the most useful part of a failed test run for display."""
    for key in ("error_message", "stderr", "stdout"):
        value = (result.get(key) or "").strip()
        if value:
            lines = [l for l in value.splitlines() if l.strip()]
            return _short("\n".join(lines[:8]))
    return ""


def _step(kind: str, title: str, detail: str = "") -> Dict[str, Any]:
    event = {"type": "step", "kind": kind, "title": title}
    if detail:
        event["detail"] = detail
    return event


def describe_update(node: str, update: Any) -> List[Dict[str, Any]]:
    """Describe one LangGraph `updates` chunk ({node: update}) as progress events."""
    if not isinstance(update, dict):
        return []
    messages = update.get("messages") or []
    events: List[Dict[str, Any]] = []

    if node == "agent":
        for msg in messages:
            tool_calls = getattr(msg, "tool_calls", None) or []
            content = getattr(msg, "content", "")
            if isinstance(content, list):  # Gemini can return content parts
                content = " ".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in content)
            if str(content).startswith("Error invoking LLM"):
                events.append(_step("error", "The language model call failed", _short(content)))
                continue
            if not tool_calls and str(content).strip():
                events.append(_step("think", "Reasoning", _short(content, 300)))
            for call in tool_calls:
                name, args = call.get("name"), call.get("args") or {}
                if name == "analyze_source_code":
                    events.append(_step("analyze", "Analysing the code under test"))
                elif name == "read_file":
                    events.append(_step("read", f"Reading {args.get('file_path', 'a related file')}"))
                elif name == "run_unit_tests":
                    events.append(_step("run", "Generated tests, compiling and running them in the sandbox"))
                elif name == "submit_test_plan":
                    n = len(args.get("plan_cases") or [])
                    events.append(_step("plan", f"Proposing a test plan with {n} scenario{'s' if n != 1 else ''}"))
                elif name == "submit_final_result":
                    n = len(args.get("test_cases") or [])
                    events.append(_step("submit", f"Submitting {n} verified test case{'s' if n != 1 else ''}"))

    elif node == "tools":
        for msg in messages:
            name = getattr(msg, "name", "")
            if name == "run_unit_tests":
                try:
                    result = json.loads(msg.content)
                except (TypeError, ValueError):
                    result = {"passed": False, "error_message": str(msg.content)}
                if result.get("passed"):
                    events.append(_step("pass", "Sandbox run passed"))
                else:
                    events.append(_step("fail", "Sandbox run failed, the agent will repair the tests",
                                        _first_error_lines(result)))
            elif name == "analyze_source_code":
                try:
                    info = json.loads(msg.content)
                except (TypeError, ValueError):
                    continue
                parts = []
                if info.get("classes"):
                    parts.append("classes: " + ", ".join(info["classes"][:5]))
                methods = info.get("methods") or info.get("functions")
                if methods:
                    parts.append("methods: " + ", ".join(sorted(methods)[:8]))
                if parts:
                    events.append(_step("analyze", "Found " + "; ".join(parts)))
    return events
