"""历史面板那一条时间线（单 31 第一步 ①，作者 11-10 批；CONTROL 11-10 改：「最近删除」并进时间线、不过期；合同 contracts/history-timeline.json）。

两种条目按时间倒排：
- **存档**（`history.list_history` 那一行）；
- **删除**（协作库 `tombstone` 的一块墓碑）：删了什么、连带删掉了什么（`tombstone_more.describe`）、谁删的（采纳记录指着它的是 AI 提议、作者
  采纳的，带那张提议卡和那一条对话；拿回就是卡上的「撤回」，不走通用口子）、拿回过没有（`tombstone_spent`）、现在拿不拿得回（拿现在的书
  照 `tombstone.validate` 核一遍，拿不回的说一句人话 `plain_reasons`）。

筛「全部 / 只看删除 / 只看手动保存」、按名字搜（存档的标签；删除的名字和连带删掉的名字）、往前翻页（`before` 是上一页回包的 `nextBefore`，
一个不透明的游标，见 `timeline`）。
删除条目一直留着：不过期、不设清空（作者「为什么非要已删除留30天呢？」）；存档照 `history._cleanup` 越老越稀。协作对话本身的删除不在这里
（归协作对话管理）。时间统一成 UTC、毫秒、`Z` 结尾（存档和墓碑原来的写法不一样，排序前对齐）。
"""
from __future__ import annotations

import base64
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
    from .tombstone import has_batch_columns

    with closed_after(_connect(package)) as conn:
        # 批量删除那两列（单子 order-batch-delete-be）老库还没有：没有就当每一块都是单个删除（NULL），不改表。
        batch = "batch_id, batch_seq" if _table(conn, "tombstone") and has_batch_columns(conn) else "NULL, NULL"
        tombstones = conn.execute(f"SELECT id, kind, target_id, created_at, payload_json, {batch} FROM tombstone ORDER BY created_at DESC, id DESC"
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
    batches: dict[str, list[Any]] = {}
    for row in rows:
        if row[5] is not None:
            batches.setdefault(str(row[5]), []).append(row)
    with open_package(package) as conn:
        for batch_id, members in batches.items():
            out.append(_batch_entry(conn, batch_id, members, spent))
        for tombstone_id, kind, _target_id, created_at, payload_json, batch_id, _seq in rows:
            if batch_id is not None:
                continue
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
                        "why": why, "restoredAt": None if restored_at is None else _at(restored_at), "dependsOn": [], "batchId": None,
                        "deleted": None})
    by_id = {one["tombstoneId"]: one for one in out}
    for one in out:
        wanted = missing.get(one["tombstoneId"])
        if wanted:
            one["dependsOn"] = [{"tombstoneId": other, "kind": by_id[other]["kind"], "title": by_id[other]["title"],
                                 "restorable": by_id[other]["restorable"]}
                                for other, gives in provided.items() if other != one["tombstoneId"] and gives & wanted]
    return out


def _batch_entry(conn: sqlite3.Connection, batch_id: str, members: list[Any], spent: dict[str, str]) -> dict[str, Any]:
    """一批删除合成一条（单子 order-batch-delete-be，PLAN 3.3）：「108 章、2 个时间点」；`deleted` 是这一批自己删的每一类（几样、头几个名字，照 `KINDS`
    的先后、同标题），`carried` 只放连带删掉的（各块墓碑的 `carried` 按类加起来）。~~自己删的也放在 `carried` 头上~~：历史页照 `carried` 印「连带删除：3 个章……」，
    作者读着像那 3 章是被连带删的（单 order-batch-own-vs-carried，fe 4b 报告第 9 节）。那一条的「拿回」是整批拿回（`POST /deletions/{batchId}/restore`）。
    `kind` 是 `batch`、`batchId` 是批号，`tombstoneId` 是这一批头一块（删的先后）。

    拿不拿得回：拿回过（这一批的墓碑都记了「复原过」）不行；不然拿**最先放回去的那一块**（删得最晚的那一块）照现在的书核一遍。不把整批模拟放一遍：
    300 章一批放一遍要好几秒（PLAN 第 6 节），时间线每次打开都跑一遍不行；真拿回时一个事务里倒着逐块核，哪一块不行整批回滚、409 说清是哪一样。"""
    from . import tombstone, tombstone_more
    from .batch_delete import KINDS, TOMBSTONE_KIND, summary

    ordered = sorted(members, key=lambda row: (row[6] if row[6] is not None else 0, str(row[0])))
    kind_of = {stone_kind: kind for kind, stone_kind in TOMBSTONE_KIND.items()}
    counts: dict[str, int] = {}
    own: dict[str, list[str]] = {}
    carried_by_kind: dict[str, dict[str, Any]] = {}
    for _id, stone_kind, _target, _at_text, payload_json, _batch, _seq in ordered:
        kind = kind_of.get(str(stone_kind), str(stone_kind))
        counts[kind] = counts.get(kind, 0) + 1
        try:
            title, carried = tombstone_more.describe(str(stone_kind), json.loads(payload_json))
        except (TypeError, ValueError):
            title, carried = "", []
        own.setdefault(kind, []).append(title)
        for one in carried:
            bucket = carried_by_kind.setdefault(str(one["kind"]), {"kind": str(one["kind"]), "count": 0, "names": []})
            bucket["count"] += int(one["count"])
            bucket["names"] = (bucket["names"] + list(one["names"]))[:tombstone_more.NAMES_SHOWN]
    deleted = [{"kind": kind, "count": len(own[kind]), "names": [name for name in own[kind] if name][:tombstone_more.NAMES_SHOWN]}
               for kind in KINDS if kind in own]
    restored = [spent[str(row[0])] for row in ordered if str(row[0]) in spent]
    why: str | None
    if restored:
        restorable, why = False, "这一批删除已撤回。"
    else:
        last = ordered[-1]
        try:
            reasons = tombstone.validate(conn, str(last[1]), json.loads(last[4]))
        except (KeyError, TypeError, ValueError, sqlite3.Error):
            reasons = ["删除记录无法读取。"]
        restorable, why = (not reasons), (tombstone.plain_reasons(str(last[1]), reasons) if reasons else None)
    return {"type": "deletion", "at": _at(ordered[0][3]), "tombstoneId": str(ordered[0][0]), "kind": "batch", "title": summary(counts),
            "deleted": deleted, "carried": list(carried_by_kind.values()), "by": "author", "proposal": None, "restorable": restorable, "why": why,
            "restoredAt": max(_at(one) for one in restored) if restored else None, "dependsOn": [], "batchId": batch_id}


def depends_on(package: str, tombstone_id: str) -> list[dict[str, Any]]:
    """拿回 `tombstone_id` 之前得先拿回的那几块（同时间线那一格；通用口子 409 的回包带它）。"""
    return next((one["dependsOn"] for one in _deletions(package) if one["tombstoneId"] == tombstone_id), [])


def _matches(entry: dict[str, Any], needle: str) -> bool:
    if entry["type"] == "snapshot":
        return needle in str(entry["version"].get("label", ""))
    # 一批那一条：自己删的（`deleted`）和连带删的名字都认，同拆开之前。
    names = [entry["title"], *(name for one in [*(entry.get("deleted") or []), *entry["carried"]] for name in one["names"])]
    return any(needle in str(name) for name in names)


class BadCursor(ValueError):
    """`before` 不是这里发出去的游标（路由回 422）。"""


def _key(entry: dict[str, Any]) -> tuple[str, str, str]:
    """一条的位置：(时刻, 条目类型, id)，id 是删除的 `tombstoneId`（一批删除是这一批头一块，它自己不另成一条）、存档的版本 id。三样合起来
    每条都不一样，同一毫秒的几条也有固定的先后。"""
    own = entry["tombstoneId"] if entry["type"] == "deletion" else entry["version"].get("id", "")
    return entry["at"], entry["type"], str(own)


def _cursor(key: tuple[str, str, str]) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(key), ensure_ascii=False, separators=(",", ":")).encode("utf-8")).decode("ascii")


def _uncursor(raw: str) -> tuple[str, str, str]:
    try:
        key = json.loads(base64.urlsafe_b64decode(raw.encode("ascii")).decode("utf-8"))
    except (ValueError, UnicodeError) as exc:  # binascii.Error、JSONDecodeError 都是 ValueError
        raise BadCursor("翻页位置认不出来，请从头加载。") from exc
    if not (isinstance(key, list) and len(key) == 3 and all(isinstance(part, str) for part in key)):
        raise BadCursor("翻页位置认不出来，请从头加载。")
    return key[0], key[1], key[2]


def timeline(package: str, *, show: str = "all", q: str | None = None, before: str | None = None, limit: int = 100) -> dict[str, Any]:
    """按 (时刻, 条目类型, id) 倒排（EXP-BATCH45 第 2 条）；`nextBefore` 是这一页最后一条的位置编成的不透明字串，下一页从它之后接着取。

    ~~只按时刻排、`before` 是时刻、取「严格早于」~~：时刻只到毫秒，和上一页最后一条同一毫秒、没进上一页的那几条，下一页也取不到，
    同一毫秒的几条先后也不固定。
    """
    from .history import list_history

    after = None if before is None else _uncursor(before)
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
    entries.sort(key=_key, reverse=True)
    if after is not None:
        entries = [one for one in entries if _key(one) < after]
    page = entries[:limit]
    return {"entries": page, "nextBefore": _cursor(_key(page[-1])) if len(entries) > limit else None}
