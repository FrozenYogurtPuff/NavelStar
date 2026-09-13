"""Helpers for browser/e2e fixtures; this module is not wired into the app."""
from __future__ import annotations

import argparse
import json
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any
from uuid import uuid4

# `backend.app` is the composition root and imports this for its registrations;
# this module is a second entry point into the same product code and never goes
# through `app.py`, so it owes the same import. Without it `cards.py` is never
# imported, `aggregate_assembler` keeps `storage.py`'s placeholder loader, and
# `load_work` reports zero concepts and zero relations — a card proposal here
# would then be built against an empty world.
from . import agent as _agent
from . import cards as _cards  # noqa: F401  (imported for registrations)


def create_change_set_fixture(
    package: str | Path,
    *,
    target: Mapping[str, Any],
    new_description: str,
    rationale: str = "e2e fixture",
    thread_id: str | None = None,
    round_id: str | None = None,
) -> dict[str, Any]:
    """Create a real change-set fixture through the product proposal path.

    This is deliberately an e2e-only entry point and is not registered as an
    application route. It must call the same proposal function as the agent;
    it does not construct ``collab.sqlite3`` rows or SQL itself.
    """
    from fastapi.testclient import TestClient
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    resolved_thread_id = thread_id or "chapter:c1"
    resolved_round_id = round_id or f"e2e-round-{uuid4()}"
    tool_args = {
        "target": dict(target), "new_description": new_description,
        "rationale": rationale, "at": "origin",
    }
    calls = 0

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield {0: DeltaToolCall(
                name="propose_description_change",
                json_args=json.dumps(tool_args, ensure_ascii=False),
            )}
        else:
            yield "e2e fixture proposal recorded"

    model = FunctionModel(stream_function=scripted_response)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda: model
    try:
        focus = {"kind": "chapter", "id": "c1"}
        with TestClient(_agent_app(str(package))) as client:
            response = client.post(
                "/agent/chat",
                headers={
                    "x-agent-thread-id": resolved_thread_id,
                    "x-agent-focus": json.dumps(focus, separators=(",", ":")),
                    "x-agent-now-time-id": "t1",
                },
                json={
                    "threadId": resolved_thread_id, "runId": resolved_round_id,
                    "messages": [{"id": "fixture-user", "role": "user", "content": "请提出这项改动"}],
                    "tools": [], "context": [],
                    "forwardedProps": {"contextText": "e2e fixture context"},
                },
            )
            if response.status_code != 200:
                raise RuntimeError(f"fixture agent request failed: {response.status_code}")
            items = client.get("/change-items", params={"threadId": resolved_thread_id}).json()
            if len(items) != 1:
                raise RuntimeError("fixture agent request did not create exactly one change item")
            return {"item": items[0], "thread_id": resolved_thread_id}
    finally:
        _agent.configured_model = previous_model


def _agent_app(package: str) -> Any:
    from .app import create_app

    return create_app(package)


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a real change-set e2e fixture")
    parser.add_argument("package", type=Path)
    parser.add_argument("target", help='JSON target, e.g. {"kind":"concept","id":"k1"}')
    parser.add_argument("new_description")
    parser.add_argument("--rationale", default="e2e fixture")
    args = parser.parse_args()
    result = create_change_set_fixture(
        args.package, target=json.loads(args.target),
        new_description=args.new_description, rationale=args.rationale,
    )
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
