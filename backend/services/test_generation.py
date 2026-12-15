from services.agent_service import build_agent_app
from services.agent_events import describe_update
from schemas import SelectionRange
from langchain_core.messages import HumanMessage, AIMessage
from core.languages.factory import LanguageFactory
import re
import os
import json
from core import run_log

class TestGenerationService:
    @staticmethod
    def generate_tests(**kwargs):
        """Run the agent to completion and return the structured result."""
        try:
            strategy, initial_state = TestGenerationService._prepare(**kwargs)
        except ValueError as e:
            return {"error": str(e)}
        print("--- Executing Agent ---")
        try:
            final_state = build_agent_app(kwargs.get("api_key")).invoke(initial_state)
        except Exception as e:
            run_log.event(initial_state.get("log_path"), "run_error", error=repr(e))
            raise
        result = TestGenerationService._build_result(final_state, strategy, kwargs.get("file_path"))
        run_log.event(initial_state.get("log_path"), "run_end", iterations=final_state.get("iterations"), result=result)
        return result

    @staticmethod
    def stream_tests(**kwargs):
        """Run the agent and yield progress events, then a final `result` event.

        Takes the same arguments as generate_tests. Events are plain dicts:
        {"type": "step", "kind", "title", "detail"?}, {"type": "result", ...}
        or {"type": "error", "message"}.
        """
        try:
            strategy, initial_state = TestGenerationService._prepare(**kwargs)
        except ValueError as e:
            yield {"type": "error", "message": str(e)}
            return
        yield {"type": "step", "kind": "start", "title": "Agent started"}
        state = dict(initial_state)
        log_path = initial_state.get("log_path")
        agent_app = build_agent_app(kwargs.get("api_key"))
        try:
            for chunk in agent_app.stream(initial_state, stream_mode="updates"):
                for node, update in chunk.items():
                    if not isinstance(update, dict):
                        continue
                    for key, value in update.items():  # mirror LangGraph's reducers
                        state[key] = state.get(key, []) + value if key == "messages" else value
                    yield from describe_update(node, update)
        except Exception as e:
            run_log.event(log_path, "run_error", error=repr(e))
            raise
        result = TestGenerationService._build_result(state, strategy, kwargs.get("file_path"))
        run_log.event(log_path, "run_end", iterations=state.get("iterations"), result=result)
        yield {"type": "result", **result}

    @staticmethod
    def _prepare(
        file_content: str,
        selected_code: str,
        selection_range: SelectionRange,
        language: str,
        framework: str,
        configuration: dict,
        file_path: str = None,
        instruction: str = None,
        specification: str = None,
        chat_history: list = None,
        api_key: str = None
    ):
        # 1. Get Language Strategy
        source_package = None
        source_classes = []
        try:
            strategy = LanguageFactory.get_strategy(language)
            # Analyze FULL content to get package and class info
            analysis = strategy.analyze_code(file_content)
            source_package = analysis.get("package")
            source_classes = analysis.get("classes", [])
        except ValueError:
            raise

        # 2. Build Prompt using Strategy
        has_context = (specification and len(specification.strip()) > 0) or (instruction and len(instruction.strip()) > 5)

        # Logic for Packages and Imports (Specific to your project structure)
        package_instruction = ""
        if source_package:
            # Derived Test Package: change 'main' to 'test'
            test_package = source_package.replace("main", "test")
            
            # Identify the class to import
            class_to_test = source_classes[0] if source_classes else "Unknown"
            
            package_instruction = f"""
            PROJECT STRUCTURE CONVENTION:
            - SOURCE PACKAGE: `{source_package}`
            - TEST PACKAGE: `{test_package}`
            - REQUIREMENT: You MUST use `package {test_package};` at the top of the test file.
            - REQUIREMENT: You MUST `import {source_package}.{class_to_test};` to make the class accessible.
            """
        else:
            package_instruction = "SOURCE PACKAGE: None (Default). The test class should have no package declaration."

        if specification:
            spec_context = f"SPECIFICATION (Oracle - The Source of Truth):\n{specification}\n"
            behavior_instruction = """
            - Oracle Mode: Follow the spec strictly. Prioritize spec over code logic.
            - The code may contain bugs: that is what the spec is for. Never copy an expected value or
              a boundary from the code, its comments, or tests written earlier in this chat (those were
              derived from the code). Write at least one test per spec rule, and a test exactly on
              every boundary the spec names ("X or more" needs a test at exactly X).
            - Work out every expected value step by step from the spec (for money: each discount,
              the shipping decision, tax, rounding) and write that calculation in `expected_behavior`.
            - When a sandbox run fails, fix only compile errors and mistakes in the tests themselves.
              When an assertion fails, first redo the calculation from the spec step by step: if you made
              a mistake, fix the expected value and its explanation together.
              If it still fails because the code disagrees with the spec, the code has a bug: keep
              the spec's expected value, do not change it to match the code, and name the suspected bug
              in your `explanation` when you call `submit_final_result`.
            """
        else:
            spec_context = "NO SPECIFICATION PROVIDED."
            behavior_instruction = """
            - **Interactive Mode**: No specification provided. Your task is to propose a test plan.
            - **Action**: Call the `submit_test_plan` tool.
            - **`explanation`**: Briefly summarize the plan.
            - **`plan_cases`**: Create a comprehensive list of test cases covering happy paths, edge cases, and invalid inputs, based on your analysis of the source code. Each case should be a dictionary with "scenario", "inputs", "expected_output", "category" ("happy", "boundary" or "error") and "rationale" (one sentence on why it matters). Write "inputs" as short `name = value` pairs separated by "; ".
            - **CRITICAL**: Do NOT call `submit_final_result` or generate any code yet.
            - If the user then approves a plan and a generated test fails in the sandbox, the plan's
              expected value was only an estimate: work out the real value from the source code and fix
              the assertion, and update `expected_behavior` to match. If it still fails, delete that test
              rather than retrying.
            """
        
        lang_specific_prompt = strategy.get_test_prompt_template()

        initial_prompt = f"""
        {lang_specific_prompt}
        GOAL: Generate a comprehensive unit test suite.
        
        {package_instruction}
        
        INPUTS:
        1. FILE PATH: {file_path}
        2. SPECIFICATION Status: {spec_context}
        3. SOURCE CODE: {selected_code}
        
        METHODOLOGY: {behavior_instruction}
        """
        
        initial_messages = [HumanMessage(content=initial_prompt)]
        if chat_history:
            for msg in chat_history:
                if msg["role"] == "user":
                    initial_messages.append(HumanMessage(content=msg["content"]))
                elif msg["role"] == "assistant":
                    initial_messages.append(AIMessage(content=TestGenerationService._history_text(msg["content"])))
        if not (instruction and instruction.strip()) and specification:
            # A spec attached with no message: check the earlier tests against it.
            instruction = ("Check the code and any earlier tests against the attached specification. "
                           "Earlier tests were derived from the code, so recompute every expected value from "
                           "the specification. Write a test suite that follows the specification, run it with "
                           "run_unit_tests, then call submit_final_result. Tests that fail because the code "
                           "differs from the specification are the result the developer needs: keep them.")
        if instruction:
             initial_messages.append(HumanMessage(content=f"User Instruction: {instruction}"))

        initial_state = {
            "messages": initial_messages,
            "file_content": file_content,
            "selected_code": selected_code,
            "language": language,
            "framework": framework,
            "iterations": 0,
            "final_test_code": "",
            "imports_and_setup": "",
            "test_cases": [],
            "proposed_plan": [],
            "interactive_questions": [],
            "has_spec": bool(specification and specification.strip()),
        }
        initial_state["log_path"] = run_log.start(
            file_path=file_path,
            language=language,
            framework=framework,
            model=os.getenv("DEEPSEEK_MODEL") or "deepseek-flash",
            instruction=instruction,
            specification=specification,
            selected_code=selected_code,
            messages=[run_log.message_dict(m) for m in initial_messages],
        )

        return strategy, initial_state

    @staticmethod
    def _history_text(content: str) -> str:
        """Earlier test suites are stored as a JSON payload; replay them to the model as code.

        Raw JSON in an assistant turn makes the model answer with more raw JSON instead of
        calling a tool, so the run ends with no tests.
        """
        try:
            payload = json.loads(content)
        except (TypeError, ValueError):
            return content
        if not isinstance(payload, dict) or "test_cases" not in payload:
            return content
        cases = payload.get("test_cases") or []
        parts = [f"Earlier I generated and submitted {len(cases)} test case(s) with submit_final_result:", "```"]
        if payload.get("imports_and_setup"):
            parts.append(str(payload["imports_and_setup"]).strip())
        for case in cases:
            parts.append(f"// {case.get('id', '')}: {case.get('intent', '')} | expected: {case.get('expected_behavior', '')}")
            parts.append(str(case.get("code", "")).strip())
        parts.append("```")
        return "\n".join(parts)

    @staticmethod
    def _build_result(final_state, strategy, file_path):
        # --- STRUCTURED EXTRACTION ---
        # Look for code, plan, or questions in the final state
        imports_and_setup = final_state.get("imports_and_setup", "")
        test_cases = final_state.get("test_cases", [])
        proposed_plan_raw = final_state.get("proposed_plan", [])
        questions = final_state.get("interactive_questions", [])

        # Normalize proposed_plan: ensure inputs/expected_output are strings
        proposed_plan = []
        for case in proposed_plan_raw:
            proposed_plan.append({
                "scenario": str(case.get("scenario", "")),
                "inputs": str(case.get("inputs", "")),
                "expected_output": str(case.get("expected_output", "")),
                "category": str(case.get("category", "") or ""),
                "rationale": str(case.get("rationale", "") or ""),
            })

        # Format questions for display
        formatted_questions = None
        if questions:
            # The first question is often the explanation from the plan tool
            main_question = f"### {questions[0]}\n"
            other_questions = "\n".join([f"- {q}" for q in questions[1:]])
            formatted_questions = main_question + other_questions

        return {
            "imports_and_setup": imports_and_setup,
            "test_cases": test_cases,
            "proposed_plan": proposed_plan,
            "suggested_file_path": strategy.get_suggested_test_path(file_path),
            "interactive_questions": formatted_questions
        }

    @staticmethod
    def _clean_code(code) -> str:
        if not code: return ""
        if isinstance(code, list):
            code = "\n".join([p["text"] if isinstance(p, dict) and "text" in p else str(p) for p in code])
        elif isinstance(code, dict) and "text" in code:
            code = code["text"]
        
        code = str(code).strip()
        if "```" in code:
            parts = code.split("```")
            for part in parts:
                if part.strip().startswith(("java", "python", "javascript", "typescript")):
                    return "\n".join(part.strip().splitlines()[1:]).strip()
                if len(part.strip()) > 20: # Probable code block
                    return part.strip()
        return code