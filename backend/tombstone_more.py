"""作者从界面删的另外九种也带墓碑（单 31 第一步 ①，作者 11-10 批；对照 fe 的删除清点 worker-out/history1-fe/delete-inventory.md）。

`tombstone.py` 那七种（时间点、计划节点、关系卡、设定卡、章、节拍、对应正文）照旧；这里是 fe 清点里「api 还不收墓碑」的九种：

| 种类 | 删的时候连带的 | 拿回 |
|---|---|---|
| `volumeDissolve`（卷，`DELETE /volumes/{id}?merge=1`） | 卷里的章交给相邻那一卷 | 卷照原位建回、那几章挪回来、相邻那一卷剩下的照旧 |
| `timeFolderDissolve`（解散时间段） | 孩子挪到上一级、接在它原来那一格 | 照 `timeline.regroup_folder` 那一套建回来、孩子挪回去 |
| `cardVersionClear`（卡的某一刻那一版） | — | 那一版的说明放回 |
| `cardCategoryRemove`（分类） | 用它的卡变成未分类 | 分类照原位建回、那几张卡（还是未分类的）改回去 |
| `storyLineRemove`（故事线） | 线上的计划节点、对应正文、锁 | 线照原位建回、节点照原样、对应正文、锁 |
| `materialRemove`（资料） | 锁 | 照原位放回 |
| `noteRemove`（笔记） | — | 放回原来的文件夹 |
| `noteFolderRemove`（笔记文件夹） | 子文件夹、里面的笔记 | 整棵放回 |
| `writingRuleRemove`（守则） | — | 放回（启用 / 停用照旧） |

三件一套，同 `tombstone`：`capture`（删之前在同一个写事务里记下那几行，原样）、`validate`（拿回之前核：id 空着、上一级还在……回短语）、`restore`
（核过了照原样放回，回放回了什么）。位置照原来那一格：先把现在的兄弟挪开，放回去，再整组重排（`tombstone._restore_sibling_order`）。
拿回不了的短语在 `PLAIN_REASONS`，通用口子的 409 说人话（`tombstone.plain_reasons` 合进去）；同一个短语在 `tombstone._PLAIN_REASONS`
里另有一句的，按种类写在 `PLAIN_REASONS_BY_KIND`（单 COPYA A 段 1）。
"""
from __future__ import annotations

import json
import sqlite3
from typing import Any

KINDS = frozenset({"volumeDissolve", "timeFolderDissolve", "cardVersionClear", "cardCategoryRemove", "storyLineRemove",
                   "materialRemove", "noteRemove", "noteFolderRemove", "writingRuleRemove"})

PLAIN_REASONS = {
    "volume still exists": "这个卷的 id 已被其他卷占用。",
    "volume chapters moved": "原来在卷里的章已被移动或删除。",
    "folder still exists": "这个时间文件夹的 id 已被占用。",
    "folder parent is missing": "原来的上一级时间文件夹已被删除。",
    "folder children moved": "原来在其中的时间点已被移动或删除。",
    "card is missing": "这张设定卡已被删除。",
    "snapshot exists again": "这张设定卡在此时间点已有新的版本。",
    "category still exists": "这个分类的 id 已被占用。",
    "category name taken": "已有同名的分类。",
    "story line still exists": "这条故事线的 id 已被占用。",
    "plan node ids are no longer absent": "故事线上节点的 id 已被其他节点占用。",
    "text reference ids are no longer absent": "故事线上对应正文的 id 已被占用。",
    "material still exists": "这份参考资料的 id 已被占用。",
    "note still exists": "这条笔记的 id 已被占用。",
    "note folder is missing": "原来所在的笔记文件夹已被删除。",
    "note folder still exists": "这个文件夹或其中内容的 id 已被占用。",
    "note folder parent is missing": "原来的上一级文件夹已被删除。",
    "writing rule still exists": "这条写作守则的 id 已被占用。",
}

# 这几个短语 `tombstone._PLAIN_REASONS` 里也有，说的是计划节点 / 设定卡本身（「它挂的对应正文……」「有一版描述……」）。~~两张平铺、先查
# tombstone.py 那张~~：这几句永远轮不到，拿回故事线说成了节点的话（be-strings「看到的问题」1）。按种类挑：`tombstone.plain_reason` 先查这里。
PLAIN_REASONS_BY_KIND: dict[str, dict[str, str]] = {
    "storyLineRemove": {
        "text reference chapter is missing": "故事线上节点的对应正文指向的章已被删除。",
        "text reference beat is missing": "故事线上节点的对应正文指向的节拍已被删除或移到了其他章。",
        "text reference time point is missing": "故事线上节点的对应正文所在的时间点已被删除。",
        "plan node time point is missing": "故事线上节点所在的时间点已被删除。",
    },
    "cardVersionClear": {
        "snapshot time point is missing": "这个版本所在的时间点已被删除。",
    },
}


def _row(row: Any) -> dict[str, Any]:
    return dict(zip(row.keys(), tuple(row), strict=True))


def _rows(conn: sqlite3.Connection, sql: str, args: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    return [_row(row) for row in conn.execute(sql, args)]


def _one(conn: sqlite3.Connection, sql: str, args: tuple[Any, ...]) -> dict[str, Any] | None:
    row = conn.execute(sql, args).fetchone()
    return None if row is None else _row(row)


def _exists(conn: sqlite3.Connection, table: str, entity_id: Any) -> bool:
    return conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (entity_id,)).fetchone() is not None


def _insert(conn: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    columns = list(row)
    conn.execute(f"INSERT INTO {table}({','.join(columns)}) VALUES ({','.join('?' * len(columns))})", [row[name] for name in columns])


def _put_back_at(conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...], row: dict[str, Any]) -> None:
    """照原来那一格放回一行：现在的兄弟先挪开（负数位置），放回去，整组按「原位插进现在的先后」重排。"""
    from .tombstone import _park_siblings, _restore_sibling_order

    siblings = [str(item[0]) for item in conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY position,id", args)]
    _park_siblings(conn, table, where, args)
    _insert(conn, table, {**row, "position": -1_000_000_000})
    _restore_sibling_order(conn, table, where, args, str(row["id"]), int(row["position"]), siblings)


def _locks(conn: sqlite3.Connection, kind: str, ids: list[str]) -> list[dict[str, Any]]:
    from .tombstone import _explicit_locks

    if not ids:
        return []
    return _explicit_locks(conn, f"kind=? AND target_id IN ({','.join('?' * len(ids))})", [kind, *ids])


# —— 记下来 ——

def capture(conn: sqlite3.Connection, kind: str, target_id: str) -> dict[str, Any]:
    from .storage import NotFoundError

    if kind == "volumeDissolve":
        volume = _one(conn, "SELECT * FROM volume WHERE id=?", (target_id,))
        if volume is None:
            raise NotFoundError("no such volume")
        chapters = [str(row[0]) for row in conn.execute("SELECT id FROM chapter WHERE volume_id=? ORDER BY position,id", (target_id,))]
        return {"volume": volume, "chapters": chapters, "chapterTitles": [str(row[0]) for row in conn.execute(
            "SELECT title FROM chapter WHERE volume_id=? ORDER BY position,id", (target_id,))],
            "locks": _locks(conn, "volume", [target_id])}
    if kind == "timeFolderDissolve":
        folder = _one(conn, "SELECT * FROM time_node WHERE id=?", (target_id,))
        if folder is None:
            raise NotFoundError("no such time node")
        children = [str(row[0]) for row in conn.execute("SELECT id FROM time_node WHERE parent_id=? ORDER BY position,id", (target_id,))]
        return {"folder": folder, "children": children, "locks": _locks(conn, "time_point", [target_id])}
    if kind == "cardVersionClear":
        card_kind, card_id, time_point_id = json.loads(target_id)
        snapshot = _one(conn, "SELECT * FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?", (card_id, card_kind, time_point_id))
        if snapshot is None:
            raise NotFoundError("no such card snapshot")
        card = _one(conn, f"SELECT * FROM {card_kind} WHERE id=?", (card_id,))
        return {"snapshot": snapshot, "cardTitle": None if card is None else str(card.get("title") or card.get("value") or ""),
                "timeTitle": _title_of(conn, "time_node", time_point_id)}
    if kind == "cardCategoryRemove":
        category = _one(conn, "SELECT * FROM card_category WHERE id=?", (target_id,))
        if category is None:
            raise NotFoundError("no such category")
        table = str(category["kind"])
        cleared = [str(row[0]) for row in conn.execute(f"SELECT id FROM {table} WHERE type=? ORDER BY id", (str(category["name"]),))]
        return {"category": category, "cleared": cleared}
    if kind == "storyLineRemove":
        line = _one(conn, "SELECT * FROM story_line WHERE id=?", (target_id,))
        if line is None:
            raise NotFoundError("no such story line")
        nodes = _rows(conn, "SELECT * FROM plan_node WHERE line_id=? ORDER BY position,id", (target_id,))
        node_ids = [str(node["id"]) for node in nodes]
        refs = _rows(conn, f"SELECT * FROM text_ref WHERE node_id IN ({','.join('?' * len(node_ids))}) ORDER BY node_id,position",
                     tuple(node_ids)) if node_ids else []
        return {"line": line, "nodes": nodes, "textRefs": refs,
                "locks": _locks(conn, "story_line", [target_id]) + _locks(conn, "plan_node", node_ids)}
    if kind == "materialRemove":
        material = _one(conn, "SELECT * FROM material WHERE id=?", (target_id,))
        if material is None:
            raise NotFoundError("no such material")
        return {"material": material, "locks": _locks(conn, "material", [target_id])}
    if kind == "noteRemove":
        note = _one(conn, "SELECT * FROM note WHERE id=?", (target_id,))
        if note is None:
            raise NotFoundError("no such note")
        return {"note": note}
    if kind == "noteFolderRemove":
        if not _exists(conn, "note_folder", target_id):
            raise NotFoundError("no such note folder")
        folders = _rows(conn, """WITH RECURSIVE tree(id) AS (SELECT id FROM note_folder WHERE id=?
                                 UNION ALL SELECT f.id FROM note_folder f JOIN tree t ON f.parent_id=t.id)
                                 SELECT note_folder.* FROM note_folder JOIN tree ON tree.id=note_folder.id""", (target_id,))
        folder_ids = [str(folder["id"]) for folder in folders]
        notes = _rows(conn, f"SELECT * FROM note WHERE folder_id IN ({','.join('?' * len(folder_ids))}) ORDER BY id", tuple(folder_ids))
        return {"root": target_id, "folders": folders, "notes": notes}
    if kind == "writingRuleRemove":
        rule = _one(conn, "SELECT * FROM writing_rule WHERE id=?", (target_id,))
        if rule is None:
            raise NotFoundError("no such writing rule")
        return {"rule": rule}
    raise ValueError("unsupported tombstone kind")


def _title_of(conn: sqlite3.Connection, table: str, entity_id: Any) -> str | None:
    if entity_id is None:
        return None
    row = conn.execute(f"SELECT title FROM {table} WHERE id=?", (entity_id,)).fetchone()
    return None if row is None else str(row[0])


# —— 核 ——

def _validate_text_refs(conn: sqlite3.Connection, refs: list[dict[str, Any]]) -> list[str]:
    reasons: list[str] = []
    for ref in refs:
        for chapter_key, beat_key in (("from_chapter_id", "from_beat_id"), ("to_chapter_id", "to_beat_id")):
            if not _exists(conn, "chapter", ref[chapter_key]):
                reasons.append("text reference chapter is missing")
            elif ref.get(beat_key) is not None and conn.execute(
                    "SELECT 1 FROM beat WHERE id=? AND chapter_id=?", (ref[beat_key], ref[chapter_key])).fetchone() is None:
                reasons.append("text reference beat is missing")
        if ref.get("time_point_id") is not None and not _exists(conn, "time_node", ref["time_point_id"]):
            reasons.append("text reference time point is missing")
    return reasons


def validate(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    if kind == "volumeDissolve":
        if _exists(conn, "volume", payload["volume"]["id"]):
            reasons.append("volume still exists")
        homes = {row[0] for row in conn.execute(
            f"SELECT volume_id FROM chapter WHERE id IN ({','.join('?' * len(payload['chapters']))})", tuple(payload["chapters"]))
        } if payload["chapters"] else set()
        found = conn.execute(f"SELECT COUNT(*) FROM chapter WHERE id IN ({','.join('?' * len(payload['chapters']))})",
                             tuple(payload["chapters"])).fetchone()[0] if payload["chapters"] else 0
        if found != len(payload["chapters"]) or len(homes) > 1:
            reasons.append("volume chapters moved")
    elif kind == "timeFolderDissolve":
        folder = payload["folder"]
        if _exists(conn, "time_node", folder["id"]):
            reasons.append("folder still exists")
        parent_id = folder["parent_id"]
        if parent_id is not None and conn.execute("SELECT 1 FROM time_node WHERE id=? AND kind='folder'", (parent_id,)).fetchone() is None:
            reasons.append("folder parent is missing")
        else:
            siblings = [str(row[0]) for row in conn.execute("SELECT id FROM time_node WHERE parent_id IS ? ORDER BY position,id", (parent_id,))]
            position, children = int(folder["position"]), list(payload["children"])
            if children and siblings[position:position + len(children)] != children:
                reasons.append("folder children moved")
    elif kind == "cardVersionClear":
        snapshot = payload["snapshot"]
        if not _exists(conn, str(snapshot["card_kind"]), snapshot["card_id"]):
            reasons.append("card is missing")
        if not _exists(conn, "time_node", snapshot["time_point_id"]):
            reasons.append("snapshot time point is missing")
        if conn.execute("SELECT 1 FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?",
                        (snapshot["card_id"], snapshot["card_kind"], snapshot["time_point_id"])).fetchone() is not None:
            reasons.append("snapshot exists again")
    elif kind == "cardCategoryRemove":
        category = payload["category"]
        if _exists(conn, "card_category", category["id"]):
            reasons.append("category still exists")
        if conn.execute("SELECT 1 FROM card_category WHERE kind=? AND name=?", (category["kind"], category["name"])).fetchone() is not None:
            reasons.append("category name taken")
    elif kind == "storyLineRemove":
        if _exists(conn, "story_line", payload["line"]["id"]):
            reasons.append("story line still exists")
        if any(_exists(conn, "plan_node", node["id"]) for node in payload["nodes"]):
            reasons.append("plan node ids are no longer absent")
        if any(_exists(conn, "text_ref", ref["id"]) for ref in payload["textRefs"]):
            reasons.append("text reference ids are no longer absent")
        if any(node.get("time_point_id") is not None and not _exists(conn, "time_node", node["time_point_id"]) for node in payload["nodes"]):
            reasons.append("plan node time point is missing")
        reasons += _validate_text_refs(conn, payload["textRefs"])
    elif kind == "materialRemove":
        if _exists(conn, "material", payload["material"]["id"]):
            reasons.append("material still exists")
    elif kind == "noteRemove":
        note = payload["note"]
        if _exists(conn, "note", note["id"]):
            reasons.append("note still exists")
        if note.get("folder_id") is not None and not _exists(conn, "note_folder", note["folder_id"]):
            reasons.append("note folder is missing")
    elif kind == "noteFolderRemove":
        if any(_exists(conn, "note_folder", folder["id"]) for folder in payload["folders"]) or any(
                _exists(conn, "note", note["id"]) for note in payload["notes"]):
            reasons.append("note folder still exists")
        root = next(folder for folder in payload["folders"] if folder["id"] == payload["root"])
        if root.get("parent_id") is not None and not _exists(conn, "note_folder", root["parent_id"]):
            reasons.append("note folder parent is missing")
    elif kind == "writingRuleRemove":
        if _exists(conn, "writing_rule", payload["rule"]["id"]):
            reasons.append("writing rule still exists")
    return list(dict.fromkeys(reasons))


# —— 放回 ——

def restore(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    from .tombstone import RestoreConflict, _restore_locks

    reasons = validate(conn, kind, payload)
    if reasons:
        raise RestoreConflict(reasons)
    if kind == "volumeDissolve":
        volume = payload["volume"]
        _put_back_at(conn, "volume", "1=1", (), volume)
        moving = list(payload["chapters"])
        if moving:
            home = conn.execute("SELECT volume_id FROM chapter WHERE id=?", (moving[0],)).fetchone()[0]
            left = [str(row[0]) for row in conn.execute("SELECT id FROM chapter WHERE volume_id IS ? ORDER BY position,id", (home,))
                    if str(row[0]) not in moving]
            everyone = [*moving, *left]
            for index, chapter_id in enumerate(everyone):
                conn.execute("UPDATE chapter SET position=? WHERE id=?", (-1 - index, chapter_id))
            for index, chapter_id in enumerate(moving):
                conn.execute("UPDATE chapter SET volume_id=?, position=? WHERE id=?", (volume["id"], index, chapter_id))
            for index, chapter_id in enumerate(left):
                conn.execute("UPDATE chapter SET position=? WHERE id=?", (index, chapter_id))
        _restore_locks(conn, payload.get("locks", []))
        return {"kind": kind, "ids": [str(volume["id"])], "chapters": moving}
    if kind == "timeFolderDissolve":
        from .timeline import _park, _siblings, _write_order

        folder, children = payload["folder"], list(payload["children"])
        parent_id, position = folder["parent_id"], int(folder["position"])
        siblings = [row["id"] for row in _siblings(conn, parent_id)]
        remaining = siblings[:position] + [folder["id"]] + siblings[position + len(children):]
        _park(conn, siblings)
        _insert(conn, "time_node", {**folder, "position": -1 - len(siblings)})
        if children:
            _write_order(conn, folder["id"], children)
        _write_order(conn, parent_id, remaining)
        _restore_locks(conn, payload.get("locks", []))
        return {"kind": kind, "ids": [str(folder["id"])], "children": children}
    if kind == "cardVersionClear":
        _insert(conn, "card_snapshot", payload["snapshot"])
        return {"kind": kind, "ids": [str(payload["snapshot"]["card_id"])]}
    if kind == "cardCategoryRemove":
        category = payload["category"]
        _put_back_at(conn, "card_category", "kind=?", (category["kind"],), category)
        cleared = list(payload["cleared"])
        back = []
        for card_id in cleared:
            if conn.execute(f"UPDATE {category['kind']} SET type=? WHERE id=? AND type=''", (category["name"], card_id)).rowcount:
                back.append(card_id)
        return {"kind": kind, "ids": [str(category["id"])], "cards": back}
    if kind == "storyLineRemove":
        _put_back_at(conn, "story_line", "1=1", (), payload["line"])
        pending_nodes = {str(node["id"]): node for node in payload["nodes"]}
        while pending_nodes:  # 上一级先放：墓碑里的先后不保证
            for node_id, node in list(pending_nodes.items()):
                if node["parent_id"] is None or str(node["parent_id"]) not in pending_nodes:
                    _insert(conn, "plan_node", node)
                    del pending_nodes[node_id]
        for ref in payload["textRefs"]:
            _insert(conn, "text_ref", ref)
        _restore_locks(conn, payload.get("locks", []))
        return {"kind": kind, "ids": [str(payload["line"]["id"])], "planNodes": [str(node["id"]) for node in payload["nodes"]]}
    if kind == "materialRemove":
        _put_back_at(conn, "material", "1=1", (), payload["material"])
        _restore_locks(conn, payload.get("locks", []))
        return {"kind": kind, "ids": [str(payload["material"]["id"])]}
    if kind == "noteRemove":
        _insert(conn, "note", payload["note"])
        return {"kind": kind, "ids": [str(payload["note"]["id"])]}
    if kind == "noteFolderRemove":
        pending_folders = {str(folder["id"]): folder for folder in payload["folders"]}
        while pending_folders:
            for folder_id, folder in list(pending_folders.items()):
                if folder["parent_id"] is None or str(folder["parent_id"]) not in pending_folders:
                    _insert(conn, "note_folder", folder)
                    del pending_folders[folder_id]
        for note in payload["notes"]:
            _insert(conn, "note", note)
        return {"kind": kind, "ids": [str(folder["id"]) for folder in payload["folders"]], "notes": [str(note["id"]) for note in payload["notes"]]}
    if kind == "writingRuleRemove":
        _insert(conn, "writing_rule", payload["rule"])
        return {"kind": kind, "ids": [str(payload["rule"]["id"])]}
    raise ValueError("unsupported tombstone kind")


def attach(package: Any, result: dict[str, Any], kind: str, target_id: str, payload: dict[str, Any] | None) -> dict[str, Any]:
    """删的那一笔提交以后，把删之前记下的那一份存进协作库（同 `cards.delete_card`：两个文件，这一笔在作品那一笔之后），回包带上 `tombstoneId`。
    `payload` 是 None（没带 `?tombstone=1`）原样回。"""
    if payload is None:
        return result
    from .collab import _connect
    from .storage import closed_after
    from .tombstone import save

    with closed_after(_connect(package)) as collab_conn:
        tombstone_id = save(collab_conn, kind=kind, target_id=target_id, payload=payload)
        collab_conn.commit()
    return {**result, "tombstoneId": tombstone_id}


# —— 时间线上那一条删除怎么说（`history_timeline`）：删了什么、连带删掉了什么 ——

NAMES_SHOWN = 5


def _first_line(text: Any, size: int = 30) -> str:
    line = next((one.strip() for one in str(text or "").splitlines() if one.strip()), "")
    return line if len(line) <= size else line[:size] + "…"


def _carried(kind: str, rows: list[Any], name: str) -> list[dict[str, Any]]:
    if not rows:
        return []
    return [{"kind": kind, "count": len(rows), "names": [_first_line(row.get(name)) for row in rows[:NAMES_SHOWN] if isinstance(row, dict)]}]


def describe(kind: str, payload: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    """一块墓碑的名字（给人看的）和连带删掉的每一类。认不出的格子就少说一句，不抛。"""
    def root(nodes: list[dict[str, Any]], root_id: Any) -> dict[str, Any]:
        return next((node for node in nodes if node.get("id") == root_id), nodes[0] if nodes else {})

    if kind in ("timePointRemove", "planNodeRemove"):
        nodes = list(payload.get("nodes") or [])
        top = root(nodes, payload.get("rootId"))
        rest = [node for node in nodes if node is not top]
        carried = _carried("timePoint" if kind == "timePointRemove" else "planNode", rest, "title")
        if kind == "planNodeRemove":
            if payload.get("textRefs"):
                carried.append({"kind": "textRef", "count": len(payload["textRefs"]), "names": []})
        else:
            snapshots = list((payload.get("references") or {}).get("snapshots") or [])
            if snapshots:
                carried.append({"kind": "snapshot", "count": len(snapshots), "names": []})
        return _first_line(top.get("title")), carried
    if kind == "relationRemove":
        relation = payload.get("relation") or {}
        return _first_line(relation.get("value") or relation.get("type") or "关系"), []
    if kind == "conceptRemove":
        relations = [one.get("relation") or {} for one in payload.get("relations") or []]
        return _first_line((payload.get("concept") or {}).get("title")), _carried("relation", relations, "value")
    if kind == "chapterRemove":
        refs = list(payload.get("textRefs") or [])
        carried = _carried("beat", list(payload.get("beats") or []), "title")
        if refs:
            carried.append({"kind": "textRef", "count": len(refs), "names": []})
        return _first_line((payload.get("chapter") or {}).get("title")), carried
    if kind == "beatRemove":
        return _first_line((payload.get("beat") or {}).get("title")), []
    if kind == "planNodeRefRemove":
        return "对应正文", []
    if kind == "volumeDissolve":
        return _first_line(payload["volume"].get("title")), []
    if kind == "timeFolderDissolve":
        return _first_line(payload["folder"].get("title")), []
    if kind == "cardVersionClear":
        return f"设定卡「{payload.get('cardTitle') or ''}」（时间点：{payload.get('timeTitle') or ''}）", []
    if kind == "cardCategoryRemove":
        return _first_line(payload["category"].get("name")), []
    if kind == "storyLineRemove":
        carried = _carried("planNode", list(payload.get("nodes") or []), "title")
        if payload.get("textRefs"):
            carried.append({"kind": "textRef", "count": len(payload["textRefs"]), "names": []})
        return _first_line(payload["line"].get("title")), carried
    if kind == "materialRemove":
        return _first_line(payload["material"].get("title")), []
    if kind == "noteRemove":
        return _first_line(payload["note"].get("body")) or "空笔记", []
    if kind == "noteFolderRemove":
        folders = list(payload.get("folders") or [])
        top = next((folder for folder in folders if folder.get("id") == payload.get("root")), {})
        return _first_line(top.get("title")), _carried("noteFolder", [one for one in folders if one is not top], "title") + _carried(
            "note", list(payload.get("notes") or []), "body")
    if kind == "writingRuleRemove":
        return _first_line(payload["rule"].get("text"), 40), []
    return kind, []


# —— 拿不回是因为依赖也被删了：列出得先拿回的那几块墓碑（CONTROL 11-11 补，`dependsOn`）——
# 每块墓碑整块拿回（不拆开）。一块墓碑「放回什么」（`provides`）和「放回去要什么还在」（`needs`）都按（表, id）算；拿不回的那一块，现在不在的
# 那几样里，有哪几块还没拿回过的墓碑放得回来，就是它的 `dependsOn`。认不出的格子就少算一样，不抛。

Ref = tuple[str, str]


def _ids_of(rows: Any, table: str) -> set[Ref]:
    return {(table, str(row["id"])) for row in rows or [] if isinstance(row, dict) and row.get("id") is not None}


def provides(kind: str, payload: dict[str, Any]) -> set[Ref]:
    if kind in ("timePointRemove", "planNodeRemove"):
        return _ids_of(payload.get("nodes"), "time_node" if kind == "timePointRemove" else "plan_node")
    if kind == "relationRemove":
        return _ids_of([payload.get("relation")], "relation")
    if kind == "conceptRemove":
        return _ids_of([payload.get("concept")], "concept") | _ids_of([one.get("relation") for one in payload.get("relations") or []], "relation")
    if kind == "chapterRemove":
        return _ids_of([payload.get("chapter")], "chapter") | _ids_of(payload.get("beats"), "beat")
    if kind == "beatRemove":
        return _ids_of([payload.get("beat")], "beat")
    if kind == "planNodeRefRemove":
        return _ids_of([payload.get("textRef")], "text_ref")
    single = {"volumeDissolve": ("volume", "volume"), "timeFolderDissolve": ("folder", "time_node"),
              "cardCategoryRemove": ("category", "card_category"), "materialRemove": ("material", "material"),
              "noteRemove": ("note", "note"), "writingRuleRemove": ("rule", "writing_rule")}
    if kind in single:
        key, table = single[kind]
        return _ids_of([payload.get(key)], table)
    if kind == "storyLineRemove":
        return _ids_of([payload.get("line")], "story_line") | _ids_of(payload.get("nodes"), "plan_node")
    if kind == "noteFolderRemove":
        return _ids_of(payload.get("folders"), "note_folder") | _ids_of(payload.get("notes"), "note")
    return set()


def _camel(key: str) -> str:
    head, *rest = key.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in rest)


def _refs(row: Any, pairs: tuple[tuple[str, str], ...]) -> set[Ref]:
    """一行里指着别处的那几格。墓碑里有两种写法：章、节拍、对应正文那几种照合同存成驼峰（`chapter_row` / `beat_row` / `text_ref_row`：
    `volumeId`、`chapterId`、`nodeId`……），别的几种是表里原样的下划线——两种都认，不然那几种的 dependsOn 永远是空的。"""
    if not isinstance(row, dict):
        return set()
    out: set[Ref] = set()
    for key, table in pairs:
        value = row.get(key) if row.get(key) is not None else row.get(_camel(key))
        if value is not None:
            out.add((table, str(value)))
    return out


_TEXT_REF_NEEDS = (("node_id", "plan_node"), ("from_chapter_id", "chapter"), ("to_chapter_id", "chapter"), ("from_beat_id", "beat"),
                   ("to_beat_id", "beat"), ("time_point_id", "time_node"))
_CARD_NEEDS = (("exists_from", "time_node"), ("exists_until", "time_node"))


def needs(kind: str, payload: dict[str, Any]) -> set[Ref]:
    out: set[Ref] = set()
    if kind == "relationRemove":
        relation = payload.get("relation")
        out |= _refs(relation, (("a_id", "concept"), ("b_id", "concept"), *_CARD_NEEDS))
        out |= {ref for row in payload.get("snapshots") or [] for ref in _refs(row, (("time_point_id", "time_node"),))}
    elif kind == "conceptRemove":
        out |= _refs(payload.get("concept"), _CARD_NEEDS)
        out |= {ref for row in payload.get("snapshots") or [] for ref in _refs(row, (("time_point_id", "time_node"),))}
        for one in payload.get("relations") or []:
            out |= needs("relationRemove", one)
        out -= provides(kind, payload)
    elif kind == "chapterRemove":
        out |= _refs(payload.get("chapter"), (("volume_id", "volume"), ("time_point_id", "time_node")))
        out |= {ref for row in payload.get("textRefs") or [] for ref in _refs(row, _TEXT_REF_NEEDS)} - provides(kind, payload)
    elif kind == "beatRemove":
        out |= _refs(payload.get("beat"), (("chapter_id", "chapter"),))
    elif kind == "planNodeRefRemove":
        out |= _refs(payload.get("textRef"), _TEXT_REF_NEEDS)
    elif kind in ("timePointRemove", "planNodeRemove"):
        table = "time_node" if kind == "timePointRemove" else "plan_node"
        if payload.get("rootParentId") is not None:
            out.add((table, str(payload["rootParentId"])))
        if kind == "planNodeRemove":
            out |= {ref for row in payload.get("nodes") or [] for ref in _refs(row, (("line_id", "story_line"), ("time_point_id", "time_node")))}
            out |= {ref for row in payload.get("textRefs") or [] for ref in _refs(row, _TEXT_REF_NEEDS)}
            out -= provides(kind, payload)
    elif kind == "volumeDissolve":
        out |= {("chapter", str(one)) for one in payload.get("chapters") or []}
    elif kind == "timeFolderDissolve":
        out |= _refs(payload.get("folder"), (("parent_id", "time_node"),)) | {("time_node", str(one)) for one in payload.get("children") or []}
    elif kind == "cardVersionClear":
        snapshot = payload.get("snapshot") or {}
        if snapshot.get("card_kind") in ("concept", "relation"):
            out.add((str(snapshot["card_kind"]), str(snapshot["card_id"])))
        out |= _refs(snapshot, (("time_point_id", "time_node"),))
    elif kind == "storyLineRemove":
        out |= {ref for row in payload.get("nodes") or [] for ref in _refs(row, (("time_point_id", "time_node"),))}
        out |= {ref for row in payload.get("textRefs") or [] for ref in _refs(row, _TEXT_REF_NEEDS)}
        out -= provides(kind, payload)
    elif kind == "noteRemove":
        out |= _refs(payload.get("note"), (("folder_id", "note_folder"),))
    elif kind == "noteFolderRemove":
        root = next((one for one in payload.get("folders") or [] if one.get("id") == payload.get("root")), None)
        out |= _refs(root, (("parent_id", "note_folder"),))
    return out


def missing(conn: sqlite3.Connection, refs: set[Ref]) -> set[Ref]:
    return {(table, entity_id) for table, entity_id in refs if not _exists(conn, table, entity_id)}
