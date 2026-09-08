"""Helpers for browser/e2e fixtures; this module is not wired into the app."""
from __future__ import annotations

import argparse
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from uuid import uuid4

# `backend.app` is the composition root and imports this for its registrations;
# this module is a second entry point into the same product code and never goes
# through `app.py`, so it owes the same import. Without it `cards.py` is never
# imported, `aggregate_assembler` keeps `storage.py`'s placeholder loader, and
# `load_work` reports zero concepts and zero relations — a card proposal here
# would then be built against an empty world.
from . import cards as _cards  # noqa: F401  (imported for registrations)
from .agent_tools import propose_description_change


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
    return propose_description_change(
        str(package), thread_id or f"e2e-fixture-{uuid4()}",
        round_id or f"e2e-round-{uuid4()}", dict(target), new_description, rationale, at="origin",
    )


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
