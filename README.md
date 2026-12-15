# IntelliTesting

**An AI agent in VS Code that writes unit tests from your requirements, not just from your code, and proves they compile and run before handing them over.**

[![CI](https://github.com/Cys0ng/intellitesting-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/Cys0ng/intellitesting-agent/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-agent-1C3C3C)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

<p align="center">
  <img src="docs/images/demo.gif" alt="IntelliTesting demo: plan, generate and run tests, then catch a bug with a specification" width="800">
</p>
<p align="center"><sub>
  Select a class → review the proposed test plan → 25 generated tests pass locally → attach the spec →
  2 tests fail because the code charges shipping at exactly 50.00. Waiting for the model is sped up 4×;
  <a href="docs/images/demo.mp4">sharper MP4</a>.
</sub></p>

---

## Why

Most AI test generators read the implementation and write tests that assert **whatever the code currently does**.
If the code is wrong, the tests are wrong too, and they still pass. This is the *test oracle problem*.

IntelliTesting treats the **specification** as the source of truth:

- Give it a requirements document and it writes tests that assert the *specified* behaviour, so a buggy
  implementation produces **failing** tests instead of a false sense of safety.
- No spec? It surfaces its assumptions as a **reviewable test plan** and asks about ambiguous cases before
  writing any code.
- Every generated suite is **compiled and executed in a sandbox** by the agent itself, and repaired until it runs.
  The agent cannot hand over tests it has not run.

The demo above is [`examples/java/CheckoutCalculator.java`](examples/java/CheckoutCalculator.java), which has a planted bug:
free shipping uses `> 50` where its [specification](examples/java/checkout-spec.md) says "50.00 or more".
Tests generated from the code alone all pass; with the spec attached, the two boundary tests fail and the agent names the bug.

## Results

Measured during development (details in the project report):

| What | Result |
| --- | --- |
| Branch coverage on SV-COMP RERS 2012 *Problem10* (≈60 error branches) | **76%** bytecode (JaCoCo), **86.7%** of `calculate_output` at source level (OpenClover); hand-written baseline: 76.7% |
| Generated test files that failed to compile | **~40% → under 5%** after adding the self-verifying loop and structured output (≈60 requests) |
| Typical generation time | 15–25 s |
| Extension idle overhead | < 1% CPU, < 50 MB RAM |

## How it works

<p align="center">
  <img src="docs/images/architecture.png" alt="Architecture" width="760">
</p>

```mermaid
flowchart LR
    A[Select code in VS Code] --> B{Spec provided?}
    B -- yes --> C[Spec-driven generation]
    B -- no --> D[Propose test plan<br/>+ clarifying questions]
    D -->|developer approves| C
    C --> E[Run tests in sandbox]
    E -- compile / runtime error --> F[Agent diagnoses & fixes]
    F --> E
    E -- passes, spec given --> H[Re-check every expected value<br/>against the spec, rule by rule]
    H -- value was wrong --> F
    H -- matches --> G
    E -- passes --> G[Return suite to IDE<br/>Run · Apply]
```

- **Extension (TypeScript):** a chat view in its own activity-bar panel that follows the VS Code theme, file I/O,
  and local test execution through pluggable runners (`RunnerFactory` → `JavaRunner` / `PythonRunner`). JUnit 4 is
  bundled, so Java tests run without any project setup. Conversations are kept per file and survive a reload.
- **Backend (Python, FastAPI):** a **LangGraph** state machine around DeepSeek Flash (any DeepSeek model with tool calls, set by `DEEPSEEK_MODEL`) with tools to analyse
  source code, run tests and submit structured results. The loop is capped at 8 iterations.
  Guard rails keep it honest: a submission without a sandbox run is sent back, a run that fails exactly like the
  previous one makes the agent change approach, and a text-only answer is sent back once instead of ending the run empty.
  `POST /generate_tests/stream` streams each step as NDJSON, so the IDE shows the agent's work as it happens.
- **Language support** is a Strategy pattern (`core/languages/`): each language supplies its own code analysis,
  prompt template and test-path conventions, so adding a language does not touch the agent.
- **Safety:** tests run in throw-away temp directories with timeouts; remote execution can be disabled on public
  deployments (`DISABLE_TEST_EXECUTION=true`) so code only runs on the developer's machine. Anonymous use is
  rate-limited; users can bring their own API key.

## In the IDE

- **Live agent timeline:** every step (analysing the code, running the tests, a failure and its fix) appears as
  it happens, then folds into a one-line summary. A **Stop** button cancels the run.
- **Test plan as cards, one per page:** each scenario shows its kind (happy path, boundary, error), the inputs
  (*Given*), the expected result (*Expect*) and why it matters. Edit any value or untick a scenario, then
  generate only what you approved.
- **Test cards:** one test per page with its intent, expected behaviour and code. After a local run the card
  shows **passed / failed / error**; a failure shows **Expected vs Actual** side by side, the full output, and an
  **Ask agent to fix** button. With a spec attached, a failure reads **Code differs from the spec**. The pass/fail
  chips filter the list, and the view jumps to the first failure.
- **Diff before apply:** *Apply* opens the proposed test file as a diff against the existing one (or as a new
  file), and writes it only after you confirm.

## Screenshots

| Test plan (no spec) | Generated tests, run locally | Spec attached: bug found |
| --- | --- | --- |
| ![Test plan card](docs/images/interactive-mode.png) | ![Passing test card](docs/images/execution.png) | ![Failing test card: code differs from the spec](docs/images/spec-driven.png) |

## Getting started

**Requirements:** Python 3.11+, Node.js 18+, a JDK (for Java tests) and a [DeepSeek API key](https://platform.deepseek.com/api_keys).

```bash
# 1. Backend
cd backend
cp .env.example .env          # add your DEEPSEEK_API_KEY (never commit .env)
pip install -r requirements.txt
uvicorn main:app --reload     # http://127.0.0.1:8000

# 2. Extension
cd ../extension
npm ci
npm run compile
code .                        # then press F5 to launch an Extension Development Host
```

In the Extension Development Host, set **IntelliTesting › Backend Url** to `http://127.0.0.1:8000` (and, if the
backend has no key of its own, **IntelliTesting › Deepseek Api Key**), open a Java or Python file, select a method
and click the **beaker** icon. Try it on [`examples/java/CheckoutCalculator.java`](examples), with and without its specification.

Run with Docker instead: `docker build -t intellitesting-backend backend && docker run -p 8000:8000 --env-file backend/.env intellitesting-backend`.

### Run logs (local development)

Every agent run is written to `logs/backend/<time>-<id>.jsonl`: the prompt, each model reply with its timing and
token usage, every tool call with its result (including compiler and JUnit output), and the final result. The
extension, when launched with F5, writes its requests, responses and local test runs to `logs/extension/<date>.jsonl`.
`logs/` is git-ignored; set `RUN_LOG=false` in `backend/.env` to turn backend logging off.

## Tests

```bash
cd backend
pip install -r requirements-dev.txt
pytest
```

```bash
cd extension
npm test                      # compiles, then runs the result-parser tests
```

CI runs both on every push.

## Project layout

```
backend/     FastAPI app, LangGraph agent, language strategies, sandbox runner, tests
extension/   VS Code extension (TypeScript) and webview UI
examples/    Demo program with a specification, and the benchmark used for the coverage evaluation
docs/        Architecture diagram, screenshots and the demo recording
```

## Roadmap

- More languages (JavaScript/TypeScript with Jest)
- Symbolic execution / constraint solving to reach branches that search-based generation misses
- Publish to the VS Code Marketplace

## Author

**Chengyan Song** · [GitHub](https://github.com/Cys0ng)

Licensed under the [MIT License](LICENSE).
