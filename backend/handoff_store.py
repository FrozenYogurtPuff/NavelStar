"""交接单的存取（作者 10-26 再改，调研报告第十节；单子 order-be-writer-model 末尾「10-26 再改：交接分两段」）。

表是 collab 库的 `handoff`（`collab._connect` 建）。一张交接单从对话模型起草（`draft_handoff`，`version` 1、`edited_by` ai）起，对话模型再改、作者在界面上改
（`PATCH …/handoffs/{id}`，`edited_by` author），每改一次 `version` 加一；作者点批准那一轮先核版本、位置，核过了 `pending` → `writing`，写成 `written`
（记下提议的 item id），停掉 / 出错回 `pending`（记下那句话）；作者放弃是 `discarded`。只有 `pending` 的能改、能批、能放弃。放弃了的能撤回
（`restore`：`discarded` → `pending`，版本号不变；作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）。

「正在写」只在这个进程里有一轮真在写它的时候才算数（EXP-BATCH2 单 6 · M6）：~~只有这一轮自己改得回去~~——程序在正文模型写的时候退出，重开后它永远
「正在写」，改、放弃、批准、加入提议列表全 409。现在开写那一下在进程里占住（`_claim`），读、改这条对话的交接单之前先看一眼（`_heal`）：没人在写
的回到待批准，带一句 `EXITED_WHILE_WRITING`。

接口给的那一份（`view`）：`{id, threadId, version, editedBy, status, createdRoundId, updatedRoundId, handoff, proposalItemId, lastError, approvedBy,
unrecordedProse}`，`handoff` 是交接单那几格（`write_prose` / `draft_handoff` 的参数名，snake_case 原样），`lastError` 是 `{message}` 或 `None`。作者的原话不进
接口：只给交接包用（`author_words`）。存着的那一份还多一格后端自己加的留底（`TARGET_TEXT`：起草、改「写在哪」那一刻目标那几段的原文，单子
order-be-writer-auto-resolve），也不进接口（前端 PATCH 是整份照回，带着它回来会被当成多填的一格）；批准、开写、加入提议列表照 `sheet` 那一份放。

正文模型写好了、加入提议列表失败时（单子 order-be-keep-unrecorded-prose）：正文留在 `unrecorded_prose`（`back_to_pending` 带上它），`lastError` 照旧是原因；
作者点「加入提议列表」（~~「再记一次」~~，作者 10-28：「看不懂，不是人话，改」；`POST …/handoffs/{id}/record`）照这张交接单**现在**的位置再加一次——
加的那一下先占住（`start_recording`：待批准 → 正在写），加成了同写成（`finish_writing`），加不进去回到待批准、正文照留。只有加成了才清空；改交接单（版本加一）
不清，改了「写在哪」正好用来再加一次。~~作者不要了（`discard`）也清空~~：作者 10-28 要能撤回放弃，不要了不再清，撤回以后写好的正文还在、照样能加。
"""
from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .collab import _connect
from .storage import closed_after, new_ulid

PENDING = "pending"
WRITING = "writing"
WRITTEN = "written"
DISCARDED = "discarded"
STATUS_WORDS = {PENDING: "待批准", WRITING: "正在写", WRITTEN: "已经写成", DISCARDED: "作者放弃了"}
# 「正在写」可写它的那一轮已经不在了（程序在正文模型写的时候退出：关便携版、自动升级重启、开发时 8000 重载）：回到待批准时记的那一句
# （EXP-BATCH2 单 6 · M6，`lastError.message`，卡上「没写成」那一行照它）。同 agent 的 `ROUND_ENDED_WRITING` 那一句的说法。
EXITED_WHILE_WRITING = "上次写的时候程序退出了，这一段没加入提议列表。"

# 这个进程里真在写的那几张（「正在写」的主人）：开写、加入提议列表那一下占住（`_claim`，提交之前就占），写成、回到待批准时放开（`_release`）。
# 库里「正在写」、这里没有的那一张就是写它的那一轮已经不在了——进程重启过（这里是空的），或者那一轮收完却没把它放回去——读、改的时候
# 回到待批准（`_heal`）。只记在内存里，同 `collab.running_rounds`：便携版、开发版都是单进程；同一本书被两个进程同时开着时，另一个进程
# 那一张会被这一个当成没人在写（单人用的程序，不防）。
_claims_lock = threading.Lock()
_claims: set[tuple[str, str]] = set()
# 交接单里后端自己加的那一格（`writer.target_text`）：不是模型给的参数，`view` 不给接口。
TARGET_TEXT = "target_text"


class HandoffNotFound(LookupError):
    """这条对话里没有这一张交接单（接口回 404）。"""


class HandoffConflict(Exception):
    """版本对不上、或者它已经不是待批准的了（接口回 409，带上现在那一份）。`str(exc)` 是给人看的那句话。"""

    def __init__(self, message: str, current: dict[str, Any]) -> None:
        super().__init__(message)
        self.current = current


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _claim_key(package: str | Path, handoff_id: str) -> tuple[str, str]:
    return (str(Path(package).expanduser().resolve()), handoff_id)


def _claim(package: str | Path, handoff_id: str) -> None:
    with _claims_lock:
        _claims.add(_claim_key(package, handoff_id))


def _release(package: str | Path, handoff_id: str) -> None:
    with _claims_lock:
        _claims.discard(_claim_key(package, handoff_id))


def being_written(package: str | Path, handoff_id: str) -> bool:
    """这个进程里有一轮（或一次「加入提议列表」）正在写这一张。"""
    with _claims_lock:
        return _claim_key(package, handoff_id) in _claims


def _heal(conn: sqlite3.Connection, package: str | Path, thread_id: str) -> None:
    """这条对话里「正在写」、可这个进程里没人在写的交接单（写它的那一轮已经不在了）：回到待批准，记下 `EXITED_WHILE_WRITING`，`approved_by`
    清掉（同 `back_to_pending`）；没加入提议列表的正文照留。自己一个小事务、当场提交。真在写的那一张（另一个标签页那一轮还在跑）不动。"""
    stale = [row["id"] for row in conn.execute("SELECT id FROM handoff WHERE thread_id=? AND status=?", (thread_id, WRITING))
             if not being_written(package, row["id"])]
    if not stale:
        return
    conn.execute(
        f"UPDATE handoff SET status=?, last_error=?, approved_by=NULL, updated_at=? WHERE status=? AND id IN ({','.join('?' for _ in stale)})",
        (PENDING, EXITED_WHILE_WRITING, _now(), WRITING, *stale),
    )
    conn.commit()


def _view(row: sqlite3.Row) -> dict[str, Any]:
    sheet = json.loads(row["handoff_json"])
    sheet.pop(TARGET_TEXT, None)
    return {
        "id": row["id"], "threadId": row["thread_id"], "version": row["version"], "editedBy": row["edited_by"], "status": row["status"],
        "createdRoundId": row["created_round_id"], "updatedRoundId": row["updated_round_id"],
        "handoff": sheet, "proposalItemId": row["proposal_item_id"],
        "lastError": None if row["last_error"] is None else {"message": row["last_error"]},
        # 谁让它开写的（单子 order-be-ai-modes）：author 作者批准 / continuous 允许修改·连贯起草了就写 / auto 全自动模式；还没写（待批准、放弃了、
        # 没写成回到待批准）是 `None`。
        "approvedBy": row["approved_by"],
        # 正文模型写好了、没加入提议列表的那一份（单子 order-be-keep-unrecorded-prose）；没有是 `None`。放弃了的照样带着（作者 10-28 要能撤回），前端放弃了的不画。
        "unrecordedProse": row["unrecorded_prose"],
    }


def _touched_rounds(row: sqlite3.Row) -> set[str]:
    """这张交接单沾过的那几轮：起草的（`created_round_id`）、最近一次 AI 改的（`updated_round_id`）、原话里记着的每一轮（`author_words_json` 的
    `roundId`：起草、改、批准那几轮作者说的话）。原话读不出来的那几条不算（这一份只有 `_with_words` 写，读不出来是库坏了；`author_words`
    那一处照旧会报错）。"""
    touched = {str(one) for one in (row["created_round_id"], row["updated_round_id"]) if one is not None}
    try:
        words = json.loads(row["author_words_json"])
    except (TypeError, ValueError):
        words = None
    if isinstance(words, list):
        touched |= {str(one["roundId"]) for one in words if isinstance(one, dict) and one.get("roundId") is not None}
    return touched


def _deleted_rounds(conn: sqlite3.Connection, thread_id: str) -> set[str]:
    """这条对话里单删的那几轮（`round.deleted_at`）。整条删的对话不在这里算，照旧（~~`collab.deleted_rounds_of` 那样整条删了全算~~：单子
    order-handoff-hide-deleted-rounds「整条删的对话照现在那样」）。"""
    return {str(one[0]) for one in conn.execute("SELECT id FROM round WHERE thread_id=? AND deleted_at IS NOT NULL", (thread_id,))}


def _row(conn: sqlite3.Connection, thread_id: str, handoff_id: str) -> sqlite3.Row:
    """这条对话里的这一张。沾了单删那几轮的（`_touched_rounds`）当作没有，同 `list_handoffs` 藏起来的那一种：按 id 看、改、放弃、撤回放弃、
    批准、开写、加入提议列表、对话模型带 `handoff_id` 改，都回「没有这一张」（接口 404，开场里告诉对话模型的也是这一句）。写到一半的收尾
    （`finish_writing` / `back_to_pending`）只认 id、不走这里，照常收。"""
    row = conn.execute("SELECT * FROM handoff WHERE id=? AND thread_id=?", (handoff_id, thread_id)).fetchone()
    if row is None or _touched_rounds(row) & _deleted_rounds(conn, thread_id):
        raise HandoffNotFound("这条对话里没有这一张交接单")
    return row


def _not_pending(row: sqlite3.Row) -> HandoffConflict:
    return HandoffConflict(f"这张交接单{STATUS_WORDS.get(row['status'], row['status'])}，不能再改", _view(row))


def _with_words(row: sqlite3.Row | None, round_id: str, kind: str, text: str) -> str:
    """起草到批准那几轮作者的原话：这一轮的那一句追加在后面（同一轮已经记过的不再记）。"""
    words: list[dict[str, Any]] = json.loads(row["author_words_json"]) if row is not None else []
    if text and not any(one.get("roundId") == round_id and one.get("kind") == kind for one in words):
        words.append({"roundId": round_id, "kind": kind, "text": text})
    return json.dumps(words, ensure_ascii=False)


def list_handoffs(package: str | Path, thread_id: str, *, include_deleted: bool = False) -> list[dict[str, Any]]:
    """这条对话的全部交接单，按起草的先后。单 35「删了就不给 AI 看」：缺省不带沾了单删那几轮的（协作栏、AI 每轮开场那一段「交接单」都读这里）；
    `include_deleted`（「协作对话管理」）全带。撤回删除以后自己回来（读的时候滤，不动行）。

    「沾了」（作者 11-18 选「整张藏起来」，单子 order-handoff-hide-deleted-rounds，同导出包 `package_transfer._drop_handoffs` 那一条）：起草的、
    最近一次 AI 改的、原话里记着的任一轮单删了（`_touched_rounds`）。~~只看起草的那一轮（`created_round_id NOT IN …`）~~：在留下的那一轮起草、
    在被删那一轮里被 AI 改过或被作者批准过的那一张，开场照样给对话模型看被删那一轮改出来的那一版，批准时被删那一轮作者的话照样交给正文模型。
    在 Python 里判、不用 SQLite 的 `json_each`：按 id 取的那几条路（`_row`）用的是同一个判法，只写一份；`json_each` 碰上一条读不出来的原话
    整句报错，开场那一段跟着拿不到。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        rows = conn.execute("SELECT * FROM handoff WHERE thread_id=? ORDER BY created_at, rowid", (thread_id,)).fetchall()
        deleted: set[str] = set() if include_deleted else _deleted_rounds(conn, thread_id)
    return [_view(row) for row in rows if not _touched_rounds(row) & deleted]


def get_handoff(package: str | Path, thread_id: str, handoff_id: str) -> dict[str, Any]:
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        return _view(_row(conn, thread_id, handoff_id))


def sheet(package: str | Path, thread_id: str, handoff_id: str) -> dict[str, Any]:
    """存着的那一份交接单原样，连留底（`TARGET_TEXT`）一起。"""
    with closed_after(_connect(package)) as conn:
        return dict(json.loads(_row(conn, thread_id, handoff_id)["handoff_json"]))


def author_words(package: str | Path, thread_id: str, handoff_id: str) -> list[dict[str, Any]]:
    """起草到批准那几轮作者的原话（`[{roundId, kind, text}]`，kind 是 draft / approve），交接包「作者的原话」那一块原样用。"""
    with closed_after(_connect(package)) as conn:
        return list(json.loads(_row(conn, thread_id, handoff_id)["author_words_json"]))


def draft(package: str | Path, thread_id: str, round_id: str, handoff: Mapping[str, Any], words: str,
          handoff_id: str | None = None) -> dict[str, Any]:
    """对话模型起草（`handoff_id` 是 `None`：新起一张，第 1 版）或改它（只许改这条对话里待批准的那一张：版本加一）。`words` 是这一轮作者的原话。"""
    body = json.dumps(dict(handoff), ensure_ascii=False)
    now = _now()
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        if handoff_id is None:
            new_id = new_ulid()
            conn.execute(
                "INSERT INTO handoff(id,thread_id,created_round_id,updated_round_id,version,edited_by,status,handoff_json,"
                "author_words_json,proposal_item_id,last_error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (new_id, thread_id, round_id, round_id, 1, "ai", PENDING, body, _with_words(None, round_id, "draft", words),
                 None, None, now, now),
            )
            handoff_id = new_id
        else:
            row = _row(conn, thread_id, handoff_id)
            if row["status"] != PENDING:
                raise _not_pending(row)
            conn.execute(
                "UPDATE handoff SET version=version+1, edited_by='ai', updated_round_id=?, handoff_json=?, author_words_json=?, "
                "last_error=NULL, updated_at=? WHERE id=?",
                (round_id, body, _with_words(row, round_id, "draft", words), now, handoff_id),
            )
        conn.commit()
        return _view(_row(conn, thread_id, handoff_id))


def author_edit(package: str | Path, thread_id: str, handoff_id: str, version: int, handoff: Mapping[str, Any]) -> dict[str, Any]:
    """作者改（`PATCH`）：整份替换。`version` 不是现在那一版、或者它已经不是待批准的了 → `HandoffConflict`（409，带上现在那一份）。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        row = _row(conn, thread_id, handoff_id)
        if row["status"] != PENDING:
            raise _not_pending(row)
        if row["version"] != version:
            raise HandoffConflict(f"这张交接单现在是第 {row['version']} 版，改的是第 {version} 版：先看一眼现在这一份", _view(row))
        conn.execute(
            "UPDATE handoff SET version=version+1, edited_by='author', handoff_json=?, last_error=NULL, updated_at=? WHERE id=?",
            (json.dumps(dict(handoff), ensure_ascii=False), _now(), handoff_id),
        )
        conn.commit()
        return _view(_row(conn, thread_id, handoff_id))


def discard(package: str | Path, thread_id: str, handoff_id: str) -> dict[str, Any]:
    """作者放弃：待批准 → 放弃了。不是待批准的 → `HandoffConflict`。

    ~~写好了、没加入提议列表的那一份正文跟着清空~~（10-28 那一单定的「不要了就清空」）：作者 10-28「交接单放弃后，应该支持撤回」，清了就撤不回来，
    所以照留——撤回（`restore`）以后正文还在，「加入提议列表」照样能用。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        row = _row(conn, thread_id, handoff_id)
        if row["status"] != PENDING:
            raise _not_pending(row)
        conn.execute("UPDATE handoff SET status=?, updated_at=? WHERE id=?", (DISCARDED, _now(), handoff_id))
        conn.commit()
        return _view(_row(conn, thread_id, handoff_id))


def restore(package: str | Path, thread_id: str, handoff_id: str) -> dict[str, Any]:
    """作者撤回放弃（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：放弃了 → 待批准，版本号不变，交接单那几格、上一次没写成的那句话、
    写好了没加入提议列表的正文都照原样（放弃本来就不动它们）。不是放弃了的 → `HandoffConflict`（409，带上现在那一份）。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        row = _row(conn, thread_id, handoff_id)
        if row["status"] != DISCARDED:
            raise HandoffConflict(f"这张交接单{STATUS_WORDS.get(row['status'], row['status'])}，不是放弃了的，没有可撤回的", _view(row))
        conn.execute("UPDATE handoff SET status=?, updated_at=? WHERE id=?", (PENDING, _now(), handoff_id))
        conn.commit()
        return _view(_row(conn, thread_id, handoff_id))


def start_writing(package: str | Path, thread_id: str, handoff_id: str, version: int, round_id: str, words: str,
                  approved_by: str = "author") -> dict[str, Any]:
    """作者批准的这一张、这一版开写：还是待批准、版本对得上就改成正在写（作者这一轮的话记进原话），交回那一份；不行抛 `HandoffNotFound` /
    `HandoffConflict`（那句话就是这一轮开场里告诉对话模型的为什么）。`approved_by`：谁让它开写的（author / continuous / auto），没写成回到
    待批准时清掉（`back_to_pending`）。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        row = _row(conn, thread_id, handoff_id)
        if row["status"] != PENDING:
            raise _not_pending(row)
        if row["version"] != version:
            raise HandoffConflict(f"作者批准的是第 {version} 版，可这张交接单现在是第 {row['version']} 版（批准之后又改过）", _view(row))
        conn.execute(
            "UPDATE handoff SET status=?, author_words_json=?, last_error=NULL, approved_by=?, updated_at=? WHERE id=?",
            (WRITING, _with_words(row, round_id, "approve", words), approved_by, _now(), handoff_id),
        )
        # 提交之前就占住：提交和占住之间那一下别人来读，看到的「正在写」不能被当成没人在写（`_heal`）。
        _claim(package, handoff_id)
        try:
            conn.commit()
        except BaseException:
            _release(package, handoff_id)
            raise
        return _view(_row(conn, thread_id, handoff_id))


def finish_writing(package: str | Path, handoff_id: str, item_id: str, cut: str | None = None) -> None:
    """写成了：记成提议的那一条（`proposal_item_id`）。没加入提议列表的那一份正文（有的话）跟着清空——清空只剩这一处（作者 10-28 起放弃不清）。

    `cut`：写回来的正文没写完（AITRUST 第 2 条，`writer.CUT_SENTENCES` 的键），记在 `prose_cut`；写完了是 `None`。"""
    try:
        with closed_after(_connect(package)) as conn:
            conn.execute("UPDATE handoff SET status=?, proposal_item_id=?, last_error=NULL, unrecorded_prose=NULL, prose_cut=?, updated_at=? "
                         "WHERE id=? AND status=?", (WRITTEN, item_id, cut, _now(), handoff_id, WRITING))
            conn.commit()
    finally:
        _release(package, handoff_id)


def prose_cut_of(package: str | Path, item_id: str) -> str | None:
    """这一条提议是不是交接写回来、没写完的那一段（`prose_cut`）；不是交接写的、写完了的是 `None`。只读。"""
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT prose_cut FROM handoff WHERE proposal_item_id=? AND prose_cut IS NOT NULL LIMIT 1", (item_id,)).fetchone()
    return None if row is None else str(row[0])


def back_to_pending(package: str | Path, handoff_id: str, message: str, prose: str | None = None) -> None:
    """没写成（停掉、出错、这一轮收尾时还在写）：回到待批准，记下那句话。已经写成的不动。

    `prose`：正文模型写好了、加入提议列表失败的那一份，留在交接单上（`unrecorded_prose`）。不给（服务商出错、停掉……这一次没写出来）就不动原来留着的那一份：
    上一次写好没加进去的正文，这一次重写没写成，照旧留着。"""
    try:
        with closed_after(_connect(package)) as conn:
            conn.execute("UPDATE handoff SET status=?, last_error=?, approved_by=NULL, unrecorded_prose=COALESCE(?, unrecorded_prose), "
                         "updated_at=? WHERE id=? AND status=?", (PENDING, message, prose, _now(), handoff_id, WRITING))
            conn.commit()
    finally:
        _release(package, handoff_id)


def start_recording(package: str | Path, thread_id: str, handoff_id: str) -> dict[str, Any]:
    """作者点「加入提议列表」（~~「再记一次」~~，作者 10-28 改名）：还是待批准、手上有没加进去的正文，就先占住（待批准 → 正在写，同一张同时点两下
    只加一条），交回那一份；不行抛 `HandoffNotFound` / `HandoffConflict`（那一句前端原样印给作者）。加成了 `finish_writing`，加不进去
    `back_to_pending`（正文照留）。放弃了的先撤回（`restore`）才能加。"""
    with closed_after(_connect(package)) as conn:
        _heal(conn, package, thread_id)
        conn.execute("BEGIN IMMEDIATE")
        row = _row(conn, thread_id, handoff_id)
        if row["status"] != PENDING:
            raise HandoffConflict(f"这张交接单{STATUS_WORDS.get(row['status'], row['status'])}，不能加入提议列表", _view(row))
        if row["unrecorded_prose"] is None:
            raise HandoffConflict("这张交接单上没有写好了、没加入提议列表的内容", _view(row))
        conn.execute("UPDATE handoff SET status=?, updated_at=? WHERE id=?", (WRITING, _now(), handoff_id))
        _claim(package, handoff_id)
        try:
            conn.commit()
        except BaseException:
            _release(package, handoff_id)
            raise
        return _view(_row(conn, thread_id, handoff_id))
