"""Extensible aggregate assembly and time-node cascade hooks."""
from __future__ import annotations

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

CascadeAction = Callable[[sqlite3.Connection, str], None]

@dataclass
class CascadeRegistry:
    """Modules register cleanup actions without coupling the time-node use case."""
    _actions: list[CascadeAction] = field(default_factory=list)

    def register(self, action: CascadeAction) -> None:
        if action not in self._actions:
            self._actions.append(action)

    def clear_time_node(self, conn: sqlite3.Connection, time_node_id: str) -> None:
        """Run every registered cleanup for one disappearing time point.

        Called from `backend.timeline.delete_time_node` inside its transaction.
        """
        for action in tuple(self._actions):
            action(conn, time_node_id)

cascade_registry = CascadeRegistry()

@dataclass
class AggregateAssembler:
    loaders: list[Callable[[sqlite3.Connection], dict[str, Any]]] = field(default_factory=list)

    def register(self, loader: Callable[[sqlite3.Connection], dict[str, Any]]) -> None:
        """Append a loader. Later loaders win on a key both of them return."""
        if loader not in self.loaders:
            self.loaders.append(loader)

    def assemble(self, conn: sqlite3.Connection, base: dict[str, Any]) -> dict[str, Any]:
        result = dict(base)
        for loader in self.loaders:
            result.update(loader(conn))
        return result

aggregate_assembler = AggregateAssembler()
