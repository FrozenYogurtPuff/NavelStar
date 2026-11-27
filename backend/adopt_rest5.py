"""采纳搬到后端第 5 批（单子 order-adopt-b5）：设置 2 类（story_line.settings、card_category.settings）+ 不带墓碑（第 5 批改走墓碑，CONTROL 11-27 定 ①）的删除 8 类：writing.rule.remove、material.remove、note.remove、note.folder.remove、story_line.remove、card_category.remove、volume.remove、time.folder.dissolve。

接进采纳那一套的口子（`adopt.py` / `adopt_judge.py` / `adopt_record.py` / `adopt_undo.py` / `agent.py` 照这几张表合进去，这里只管填）：

- `JUDGES`：提议类 → `judge(item, work) -> Verdict`（同 `adopt_judge` 的形状，照前端 `changeList.ts` 那一份，`contracts/adopt-cases.json` 的 `cases` 逐条比）；
- `OUTCOMES`：提议类 → 那个判定会写出的 outcome（覆盖测试：每一种在合同里都有一条）；
- `WRITES`：提议类 → `write(package, apply, work, confirmed) -> Receipt`：拿判定读的那一份书（`work`）当底稿，写事务里对不上抛 `base_check.BaseChanged`；
  要作者确认而没被 `confirmed`（`adopt_confirm.Confirmed`）盖住抛 `adopt_confirm.NeedsConfirm`；整组先后在写事务里现拼。Receipt 至少有 `createdId` / `tombstoneId`，
  记录要的别的东西也放这里（挪时间点对调了哪几张卡、换模板清掉了哪些值……）；
- `RECORDERS`：`apply.to` → `record(apply, before, after, receipt) -> 采纳记录`（`contracts/adopt-cases.json` 的 `records`）；
- `UNDO_KINDS`：采纳记录的类 → 提议类；`assess_undo(item, application, conn, tombstone, work) -> {"outcome", "apply", ...}`（同 `adopt_undo.assess` 的形状，
  合同 `undo` 那一段逐条比）；`UNDO_WRITES`：撤回 `apply.to` → `execute(package, apply, work) -> None`；
- `TARGET_NOUNS`：提议类 → 「…已经不在了」前面那半句；`adopted_line(kind, title, item, work) -> str | None`：回给模型的那一句（不归这里的回 `None`）。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable, Mapping
from typing import Any

from .adopt_confirm import Confirmed

Verdict = dict[str, Any]
Receipt = dict[str, Any]

JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {}
OUTCOMES: dict[str, frozenset[str]] = {}
WRITES: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any], Confirmed], Receipt]] = {}
RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {}
UNDO_KINDS: dict[str, str] = {}
UNDO_WRITES: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any]], None]] = {}
TARGET_NOUNS: dict[str, str] = {}


def assess_undo(
    item: Mapping[str, Any], application: Mapping[str, Any], conn: sqlite3.Connection, tombstone: Mapping[str, Any] | None, work: Mapping[str, Any],
) -> dict[str, Any]:
    """这一条已采纳的现在撤不撤得回（不写）。"""
    return {"outcome": "modified", "apply": None, "reasons": [], "plain": None}


def adopted_line(kind: str, title: str, item: Mapping[str, Any] | None, work: Mapping[str, Any] | None) -> str | None:
    """后端采纳成了回给模型的那一句；不归这里的回 `None`。"""
    return None
