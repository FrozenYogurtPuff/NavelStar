"""撤回那一刻后端的判定（设计 `docs/ai-decide/design-adopt-on-backend.md` 第七节）：这一条已采纳的提议现在撤不撤得回。**不写任何东西。**

一律「严格没变」才撤：采纳之后那一处动过一点就是 `modified`（「已经修改，无法撤回」），不做部分复原。不是已采纳、没有采纳记录、记录读不懂、
墓碑对不上，都一样是 `modified`（同前端 `assessUndo`）。

第 1 批那七类带墓碑的删除，判的是现有的 `tombstone.validate`：对着这一本书的作品库，问墓碑里那几行原样放回去还放不放得下（id 空着、上级
还在、兄弟次序没变……）。真撤的那一步（`tombstone.restore_tombstone`）在自己的事务里再判一遍——两道，后面那道是准的。

前端那一份（`assessUndo`，摆「撤回」还是「已经修改，无法撤回」）和这一份靠 `contracts/adopt-cases.json` 的 `undo` 那一段对拍：后端测试拿用例
里的 `now`（`GET /work` 的形状）建一本临时书再判（`test_adopt_contract.py`）。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Mapping
from typing import Any

from . import tombstone as tombstone_module
from .change_set import ChangeApplicationError, _validate_application

TOMBSTONE_UNDO_KINDS: dict[str, str] = {
    "chapterRemove": "chapter.remove",
    "beatRemove": "beat.remove",
    "timePointRemove": "time.point.remove",
    "planNodeRemove": "plan.node.remove",
    "relationRemove": "relation.remove",
    "conceptRemove": "card.remove",
    "planNodeRefRemove": "plan.node.ref.remove",
}
"""采纳记录的类 → 提议类：撤回走墓碑的那几类。"""

MODIFIED: dict[str, Any] = {"outcome": "modified", "apply": None}


def parse_application(item: Mapping[str, Any]) -> dict[str, Any] | None:
    """这一条的采纳记录，读不懂（没有、形状不对）是 `None`。同 `update_status` 收记录时那一道核对（`_validate_application`）。"""
    application = item.get("application")
    if not isinstance(application, Mapping):
        return None
    try:
        return _validate_application(dict(application))
    except (ChangeApplicationError, ValueError, KeyError, TypeError):
        return None


def assess(item: Mapping[str, Any], conn: sqlite3.Connection, tombstone: Mapping[str, Any] | None) -> dict[str, Any]:
    """`{"outcome": "revertible" | "modified", "apply": …, "reasons": […]}`。`conn` 是这一本书作品库的连接（只读就够），`tombstone` 是
    `tombstone.get` 读回来的那一份（读不到是 `None`）。`reasons` 是 `tombstone.validate` 的短语，给日志看，不进合同。"""
    if item.get("status") != "adopted":
        return {**MODIFIED, "reasons": []}
    application = parse_application(item)
    if application is None or application["kind"] not in TOMBSTONE_UNDO_KINDS:
        return {**MODIFIED, "reasons": []}
    if tombstone is None or tombstone.get("kind") != application["kind"] or tombstone.get("targetId") != application.get("targetId"):
        return {**MODIFIED, "reasons": []}
    reasons = tombstone_module.validate(conn, str(application["kind"]), dict(tombstone["payload"]))
    if reasons:
        return {**MODIFIED, "reasons": reasons}
    return {"outcome": "revertible", "apply": {"to": "restoreRemoved", "itemId": item["id"]}, "reasons": []}
