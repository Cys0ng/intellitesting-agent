"""Per-run JSON Lines log for local development.

Every agent run writes one file, <repo>/logs/backend/<timestamp>-<id>.jsonl, with one
JSON object per line: the prompt, every LLM reply and tool call, and the final result.
Set RUN_LOG=false to turn it off, or RUN_LOG_DIR to write somewhere else.
"""
import json
import os
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

_DEFAULT_DIR = Path(__file__).resolve().parents[2] / "logs" / "backend"


def _enabled() -> bool:
    return os.getenv("RUN_LOG", "true").strip().lower() not in ("0", "false", "no", "off")


def start(**data) -> Optional[str]:
    """Create the log file for a new run and write its `run_start` record."""
    if not _enabled():
        return None
    try:
        folder = Path(os.getenv("RUN_LOG_DIR") or _DEFAULT_DIR)
        folder.mkdir(parents=True, exist_ok=True)
        name = f"{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}.jsonl"
        path = str(folder / name)
        event(path, "run_start", **data)
        print(f"Run log: {path}")
        return path
    except OSError as e:
        print(f"WARN: run log disabled for this run: {e}")
        return None


def event(path: Optional[str], kind: str, **data) -> None:
    """Append one record. Never raises: logging must not break a run."""
    if not path:
        return
    record = {"ts": datetime.now().isoformat(timespec="milliseconds"), "event": kind, **data}
    try:
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
    except OSError as e:
        print(f"WARN: could not write run log: {e}")


def message_dict(msg) -> dict:
    """A LangChain message as plain JSON (role, content, tool calls)."""
    out = {"role": getattr(msg, "type", type(msg).__name__), "content": getattr(msg, "content", str(msg))}
    if getattr(msg, "tool_calls", None):
        out["tool_calls"] = msg.tool_calls
    if getattr(msg, "name", None):
        out["name"] = msg.name
    return out


class Timer:
    def __init__(self):
        self.t0 = time.perf_counter()

    def ms(self) -> int:
        return int((time.perf_counter() - self.t0) * 1000)
