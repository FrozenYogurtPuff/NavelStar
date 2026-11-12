"""历史面板那一条时间线（单 31 第一步 ①，作者 11-10 批；CONTROL 11-10 改：「最近删除」并进时间线、不过期；合同 contracts/history-timeline.json）。

两种条目按时间倒排：
- **存档**（`history.list_history` 那一行）；
- **删除**（协作库 `tombstone` 的一块墓碑）：删了什么、连带删掉了什么（`tombstone_more.describe`）、谁删的（采纳记录指着它的是 AI 提议、作者
  采纳的，带那张提议卡和那一条对话；拿回就是卡上的「撤回」，不走通用口子）、拿回过没有（`tombstone_spent`）、现在拿不拿得回（拿现在的书
  照 `tombstone.validate` 核一遍，拿不回的说一句人话 `plain_reasons`）。

筛「全部 / 只看删除 / 只看手动保存」、按名字搜（存档的标签；删除的名字和连带删掉的名字）、往前翻页（`before` 是上一页最后那一条的 `at`）。
删除条目一直留着：不过期、不设清空（作者「为什么非要已删除留30天呢？」）；存档照 `history._cleanup` 越老越稀。协作对话本身的删除不在这里
（归协作对话管理）。时间统一成 UTC、毫秒、`Z` 结尾（存档和墓碑原来的写法不一样，排序前对齐）。
"""
from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

THREAD_TITLE_CHARS = 30


def _at(raw: Any) -> str:
    """一个时刻统一成 UTC、毫秒、`Z` 结尾；认不出的原样（排在一起也不至于乱）。"""
    try:
        moment = datetime.fromisoformat(str(raw))
    except ValueError:
        return str(raw)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _collab_rows(package: str) -> tuple[list[Any], dict[str, str], dict[str, dict[str, Any]]]:
    """墓碑、拿回过的（id → 什么时候）、采纳记录指着的（墓碑 id → 提议卡和对话）。协作库没有那几张表就是空的，不建表。"""
    from .collab import _connect
    from .storage import closed_after

    if not (Path(package).expanduser() / "collab.sqlite3").is_file():
        return [], {}, {}
    with closed_after(_connect(package)) as conn:
        tombstones = conn.execute("SELECT id, kind, target_id, created_at, payload_json FROM tombstone ORDER BY created_at DESC, id DESC"
                                  ).fetchall() if _table(conn, "tombstone") else []
        spent = {str(row[0]): str(row[1]) for row in conn.execute("SELECT tombstone_id, restored_at FROM tombstone_spent")} if _table(
            conn, "tombstone_spent") else {}
        proposals: dict[str, dict[str, Any]] = {}
        if _table(conn, "change_item") and _table(conn, "change_set"):
            for item_id, application, thread_id in conn.execute(
                    "SELECT ci.id, ci.application_json, cs.thread_id FROM change_item ci JOIN change_set cs ON cs.id=ci.set_id "
                    "WHERE ci.application_json LIKE '%tombstoneId%'"):
                try:
                    tombstone_id = json.loads(application).get("tombstoneId")
                except (TypeError, ValueError, AttributeError):
                    continue
                if isinstance(tombstone_id, str):
                    first = conn.execute("SELECT user_message FROM round WHERE thread_id=? ORDER BY created_at, rowid LIMIT 1",
                                         (thread_id,)).fetchone() if _table(conn, "round") else None
                    title = None if first is None else str(first[0])[:THREAD_TITLE_CHARS]
                    proposals[tombstone_id] = {"itemId": str(item_id), "threadId": str(thread_id), "threadTitle": title}
    return list(tombstones), spent, proposals


def _deletions(package: str) -> list[dict[str, Any]]:
    """每一块墓碑一条（新的在前）。拿不回的那几条另带 `dependsOn`：拿回它之前得先拿回的那几块（依赖也被删了：关系卡两头的卡、章所在的卷、
    卡某一刻的那个时间点、时间点所在的文件夹……；CONTROL 11-11 补）。每块墓碑照旧整块拿回。"""
    from . import tombstone, tombstone_more
    from .storage import open_package

    rows, spent, proposals = _collab_rows(package)
    if not rows:
        return []
    out: list[dict[str, Any]] = []
    missing: dict[str, set[Any]] = {}
    provided: dict[str, set[Any]] = {}
    with open_package(package) as conn:
        for tombstone_id, kind, _target_id, created_at, payload_json in rows:
            payload = json.loads(payload_json)
            title, carried = tombstone_more.describe(str(kind), payload)
            restored_at = spent.get(str(tombstone_id))
            why: str | None
            if restored_at is not None:
                restorable, why = False, "这条删除已撤回。"
            else:
                try:
                    reasons = tombstone.validate(conn, str(kind), payload)
                except (KeyError, TypeError, ValueError, sqlite3.Error):
                    reasons = ["删除记录无法读取。"]
                restorable, why = (not reasons), (tombstone.plain_reasons(str(kind), reasons) if reasons else None)
                provided[str(tombstone_id)] = tombstone_more.provides(str(kind), payload)
                if reasons:
                    missing[str(tombstone_id)] = tombstone_more.missing(conn, tombstone_more.needs(str(kind), payload))
            proposal = proposals.get(str(tombstone_id))
            out.append({"type": "deletion", "at": _at(created_at), "tombstoneId": str(tombstone_id), "kind": str(kind), "title": title,
                        "carried": carried, "by": "proposal" if proposal else "author", "proposal": proposal, "restorable": restorable,
                        "why": why, "restoredAt": None if restored_at is None else _at(restored_at), "dependsOn": []})
    by_id = {one["tombstoneId"]: one for one in out}
    for one in out:
        wanted = missing.get(one["tombstoneId"])
        if wanted:
            one["dependsOn"] = [{"tombstoneId": other, "kind": by_id[other]["kind"], "title": by_id[other]["title"],
                                 "restorable": by_id[other]["restorable"]}
                                for other, gives in provided.items() if other != one["tombstoneId"] and gives & wanted]
    return out


def depends_on(package: str, tombstone_id: str) -> list[dict[str, Any]]:
    """拿回 `tombstone_id` 之前得先拿回的那几块（同时间线那一格；通用口子 409 的回包带它）。"""
    return next((one["dependsOn"] for one in _deletions(package) if one["tombstoneId"] == tombstone_id), [])


def _matches(entry: dict[str, Any], needle: str) -> bool:
    if entry["type"] == "snapshot":
        return needle in str(entry["version"].get("label", ""))
    names = [entry["title"], *(name for one in entry["carried"] for name in one["names"])]
    return any(needle in str(name) for name in names)


def timeline(package: str, *, show: str = "all", q: str | None = None, before: str | None = None, limit: int = 100) -> dict[str, Any]:
    from .history import list_history

    entries: list[dict[str, Any]] = []
    if show in ("all", "manual"):
        for version in list_history(package):
            if show == "manual" and version.get("source") != "manual":
                continue
            entries.append({"type": "snapshot", "at": _at(version["createdAt"]), "version": version})
    if show in ("all", "deleted"):
        entries += _deletions(package)
    needle = (q or "").strip()
    if needle:
        entries = [one for one in entries if _matches(one, needle)]
    entries.sort(key=lambda one: one["at"], reverse=True)
    if before is not None:
        entries = [one for one in entries if one["at"] < _at(before)]
    page = entries[:limit]
    return {"entries": page, "nextBefore": page[-1]["at"] if len(entries) > limit else None}
