"""采纳 / 撤回只留一份实现，放在后端（作者 11-01：「按理说AI调用工具不需要走前端，你这样太耦合了」；设计
`docs/ai-decide/design-adopt-on-backend.md`，CONTROL 11-01 定、作者 11-02「全部同意」）。

三条路调同一个 `adopt_items`：卡上「应用」（`POST /change-items/adopt`）、AI 的 `decide_proposals`（`agent.py`，进程里直接调）、全自动替身
（`auto_step.py`，同上）。撤回同理 `undo_item`（`POST /change-items/{id}/undo`）。页面只管按之前把没存的写入落定、写完以后把书接进来。

**一条采纳做哪几步**（设计 3.2，整段拿一把按书的采纳锁，三条路同时到也一条一条来）：

1. 读条目：不见了、不在这条对话里、已经有结论了，都不写；
2. 锁定：它动到的东西锁着（`thread_item_lock_message`）、整本只读锁定（`collab.read_global_lock`），不写；
3. 判：`adopt_judge.judge(item, load_work(package))`，加上作者按下那一刻看到的（`seen`，设计 2.2 那张表）；
4. 打点：当天第一次改动前那个点（`history.ensure_session_snapshot`，HTTP 那一路的中间件不管这两条路由，这里自己打），再是「应用变更前」
   那个点（设计 5.1，一个变更集一个，认 revision）。判过了才打，判不过的一个点都不多打；
5. 写：照判出来的写法调领域函数（`ADOPT_KINDS`），带墓碑的拿回墓碑 id；
6. 记：在同一处拼采纳记录（`adopt_record`），用 `update_status(…, "adopted", application, require_pending=True)` 记——它那一大段逐类
   核对照旧跑一遍，当作自检；状态只认 `pending` 的带条件写，作者那边刚好先有了结论（放弃了……）就不盖掉。

别的改待处理条目的写（作者「放弃」、「舍弃全部」、AI 拒绝、撤回放回待处理、改提议正文、删对话 / 删一轮）也拿同一把锁（`book_lock`），排在正在
走的那一趟后面；「只认 pending」的带条件写照留，挡的是不经过这把锁的写（另一个进程开着同一本书——锁是进程内的）。

写之前还要过 HTTP 写入那几道闸（设计 3.3）：正在导出 / 导入数据（`data_migration.busy`）不写；进程里那两路另外问一声开着的还是不是这本书
（`still_open`，HTTP 那一路由中间件 `package_generation_guard` 管）。

两个库不在一个事务里（设计 3.4）：作品在 `work.sqlite3`，清单和墓碑在 `collab.sqlite3`。先写作品、再记账；中间失败就是「作品改了、清单上还是
待处理」，照实回 `record_failed`，不补偿。

只收 `ADOPT_KINDS` 里的类，键必须等于 `contracts/adopt-on-backend.json` 的 `kinds`（`test_adopt.py`）。别的类回 `not_on_backend`、一个字不写，
调的人照旧走前端那条路。
"""
from __future__ import annotations

import logging
import sqlite3
import threading
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from . import adopt_judge, adopt_record, adopt_undo
from . import tombstone as tombstone_module
from .storage import NotFoundError, PackageError, closed_after, load_work, open_package

_LOG = logging.getLogger(__name__)

By = Literal["author", "ai", "auto"]

STATUS_WORDS: dict[str, str] = {
    "adopted": "已采纳", "rejected": "已拒绝", "superseded": "已被同组选择取代", "reverted": "采纳后已撤回", "stale": "已失效",
}
"""一条已经有结论的提议，结论怎么说（同「提议结局」那一段的说法）。"""

MISSING = "这一条提议不见了"
OTHER_THREAD = "这一条不在这条对话里"
NOT_ON_BACKEND = "这一类还不归后端采纳，照旧在卡上点「应用」"
READONLY = "只读锁定中，换到「允许修改」才能应用"
MIGRATION_BUSY = "正在导出或导入数据，这一条没有写进作品，等它做完再应用"
PACKAGE_SWITCHED = "别的地方已经切换了作品，这一笔没有写下去"
STALE = "按下「应用」之后这一处又被改过了，这一条没有写进作品、也没有记成已采纳。看一眼再应用。"
AMBIGUOUS = "同一处有几处一样的字，要作者在卡上选是哪一处"
UNRECOGNISED = "这一条提议的内容认不出来，没法采纳"
NO_POINT = "「应用变更前」那个历史点没存上，这一条没有写进作品"
WRITE_FAILED = "写进作品那一步没成，书没动"
NEEDS_AUTHOR = "作者在提议之后改过这一处，要作者自己看过点「覆盖应用」"
"""给作者 / 模型看的那几句。`NEEDS_AUTHOR` 同 `contracts/no-overwrite.json` 的 `needsAuthor.why`（AI、替身替作者采纳时「原文已变」的那一句，作者 11-03 定 D-1）。`STALE` 同前端 `ChangeListPanel.tsx` 的 `STALE_SENTENCE`、`READONLY` 同 `lockView.ts` 的
`GLOBAL_LOCK_PROPOSAL_TITLE`，卡上照旧说的就是这一句。"""


FIELDS_NEEDS_AUTHOR = "采纳这一条会清掉作者在{count}上填过的值（{detail}），要作者自己确认；这一条没有写进作品，留给作者"
"""改故事线节点模板 / 分类字段表的那一条，AI / 替身替作者按「应用」会清掉作者填的值、被挡下时回给模型的那一句（EXP-BATCH4 P2，同合同
`contracts/field-drop.json` 的 `aiHand.why`）。`{count}` 是「2 张卡」/「3 个节点」，`{detail}` 逐格：「「境界」2 张、「阵营」的选项「正派」1 张」/
「「方向」3 个节点」。"""

FIELDS_KINDS = frozenset({"card_category.settings", "story_line.settings"})


def _fields_drop_why(package: str | Path, item: Mapping[str, Any]) -> str | None:
    """`card_category.settings` / `story_line.settings` 那一条照**现在的书**再算一遍：采纳会清掉作者填的值就回 `FIELDS_NEEDS_AUTHOR`，不会（那只手
    报 needs_author 是因为原文已变那一种）回 None。算法就是采纳那一刻后端 409 用的那一个（`card_categories.fields_impact`、
    `plan.story_line_fields_impact`）。字段表本身已经不合规矩、目标不见了：回 None（照旧 H1 那一句）。"""
    payload, target = item.get("payload"), item.get("target")
    if not isinstance(payload, Mapping) or not isinstance(target, Mapping) or not isinstance(payload.get("fields"), list):
        return None
    try:
        if item.get("kind") == "card_category.settings":
            from .card_categories import fields_impact

            impact = fields_impact(package, str(target.get("id")), payload["fields"])
            count, unit = int(impact["cards"]), "张卡"
            parts = [f"「{one['name']}」{one['cards']} 张" for one in impact["fields"]]
            parts += [f"「{one['fieldName']}」的选项「{one['label']}」{one['cards']} 张" for one in impact["options"]]
            detail = "、".join(parts)
        else:
            from .field_templates import impact_words
            from .plan import story_line_fields_impact

            impact = story_line_fields_impact(package, str(target.get("id")), payload["fields"])
            count, unit, detail = int(impact["nodes"]), "个节点", impact_words(impact)
    except (PackageError, ValueError, TypeError, KeyError):
        return None
    return FIELDS_NEEDS_AUTHOR.format(count=f" {count} {unit}", detail=detail) if count else None


def needs_author_why(kind: str | None, package: str | Path | None = None, item: Mapping[str, Any] | None = None) -> str:
    """AI / 替身替作者按「应用」被挡下、前端那只手报 needs_author 时回给模型的那一句，按条目的类挑（CONTROL 11-06）：挪时间点那一类是
    `timeline.INVERTED_NEEDS_AUTHOR`（会让在场区间颠倒、要作者确认）；改故事线节点模板 / 分类字段表那两类、照现在的书采纳会清掉作者填的值的，
    是 `FIELDS_NEEDS_AUTHOR`（P2：那只手不带 `dropValues`、后端 409 挡下，不替作者确认）；别的照旧 H1 那一句 `NEEDS_AUTHOR`。"""
    if kind == "time.point.move":
        from .timeline import INVERTED_NEEDS_AUTHOR

        return INVERTED_NEEDS_AUTHOR
    if kind in FIELDS_KINDS and package is not None and item is not None:
        why = _fields_drop_why(package, item)
        if why is not None:
            return why
    return NEEDS_AUTHOR

TARGET_NOUNS: dict[str, str] = {
    "chapter.remove": "这一章", "beat.remove": "这个节拍", "time.point.remove": "这个时间点", "plan.node.remove": "这个计划节点",
    "relation.remove": "这条关系", "card.remove": "这张概念卡", "plan.node.ref.remove": "这一段对应正文",
}
"""判成「找不到」时那一句说的是什么（照卡上的叫法）。"""


# ---------------------------------------------------------------------------
# 登记表：已经搬到后端的类，各自怎么写、写之前数什么。
# ---------------------------------------------------------------------------

Receipt = dict[str, Any]
"""写那一步交回的：`{"createdId", "tombstoneId"}`（同前端 `ApplyEcho`），拼记录用。"""


@dataclass(frozen=True)
class AdoptKind:
    """一类怎么写（`write(package, apply) -> Receipt`）、写之前数一数连带动到什么（`impact`，回给模型那一句用，同 `delete-impact`）。"""

    write: Callable[[str, Mapping[str, Any]], Receipt]
    impact: Callable[[str, Mapping[str, Any], Mapping[str, Any]], dict[str, int]] = lambda package, work, apply: {}


def _tombstoned(delete: Callable[[str, str], Mapping[str, Any]], key: str = "id") -> Callable[[str, Mapping[str, Any]], Receipt]:
    def write(package: str, apply: Mapping[str, Any]) -> Receipt:
        result = delete(package, str(apply[key]))
        return {"createdId": None, "tombstoneId": result.get("tombstoneId")}
    return write


def _delete_chapter(package: str, chapter_id: str) -> Mapping[str, Any]:
    from .manuscript import delete_chapter
    return delete_chapter(package, chapter_id, tombstone=True)


def _delete_beat(package: str, beat_id: str) -> Mapping[str, Any]:
    from .manuscript import delete_beat
    return delete_beat(package, beat_id, tombstone=True)


def _delete_time_node(package: str, node_id: str) -> Mapping[str, Any]:
    from .timeline import delete_time_node
    return delete_time_node(package, node_id, tombstone=True)


def _delete_plan_node(package: str, node_id: str) -> Mapping[str, Any]:
    from .plan import delete_plan_node
    return delete_plan_node(package, node_id, tombstone=True)


def _delete_relation(package: str, relation_id: str) -> Mapping[str, Any]:
    from .cards import delete_card
    return delete_card(package, "relation", relation_id, tombstone=True)


def _delete_concept(package: str, concept_id: str) -> Mapping[str, Any]:
    from .cards import delete_card
    return delete_card(package, "concept", concept_id, tombstone=True)


def _delete_text_ref(package: str, ref_id: str) -> Mapping[str, Any]:
    from .plan import delete_text_ref
    return delete_text_ref(package, ref_id, tombstone=True)


def _chapter_impact(package: str, work: Mapping[str, Any], apply: Mapping[str, Any]) -> dict[str, int]:
    """删章连带删掉几个节拍、几段对应正文：同删章影响框（`GET /chapters/{id}/delete-impact`）那两个数。"""
    from .manuscript import chapter_delete_impact
    counted = chapter_delete_impact(package, str(apply["id"]))
    return {"beats": counted["beats"], "textRefs": counted["textRefs"]}


def _plan_node_impact(package: str, work: Mapping[str, Any], apply: Mapping[str, Any]) -> dict[str, int]:
    """删计划节点连带删掉几个下级节点、几段对应正文（`delete_plan_node` 删的是整棵子树，连同挂在上面的对应正文）。"""
    nodes = [row for row in work.get("nodes", []) if isinstance(row, Mapping)]
    doomed = {str(apply["id"])}
    grew = True
    while grew:
        grew = False
        for row in nodes:
            if row.get("parentId") in doomed and row.get("id") not in doomed:
                doomed.add(str(row.get("id")))
                grew = True
    refs = sum(len(row.get("textRefs") or []) for row in nodes if row.get("id") in doomed)
    return {"children": len(doomed) - 1, "textRefs": refs}


def _time_point_impact(package: str, work: Mapping[str, Any], apply: Mapping[str, Any]) -> dict[str, int]:
    """删时间点 / 连内容删文件夹连带动到什么（单 18 fe 报的后端那一处）：同作者自己在时间轴里删时框里那几个数（前端 `timeDelete.ts` 的
    `timeDeleteImpact` → `model.ts` 的 `timeDeleteAccount`，量的是整棵子树：它自己 + 里面全部；后端写的那一下是 `timeline.delete_time_node`）。
    - `isGroup`：删的是不是文件夹（1 / 0）；`points` / `folders`：文件夹里一起删掉的时间点、下级文件夹，不含它自己；
    - `planNodes` / `textRefs` / `chapters`：对应时间、钉着的时间点会被清空的计划节点、对应正文、章；
    - `snapshots`：在这几刻有快照的卡；`valueCards` / `values`：在这几刻写了字段值的卡、一共几格；`bounds`：登场或退场就在这几刻的卡。"""
    nodes = [one for one in work.get("timeNodes") or [] if isinstance(one, Mapping)]
    root = next((one for one in nodes if one.get("id") == apply["id"]), None)
    doomed = {str(apply["id"])}
    grew = True
    while grew:
        grew = False
        for one in nodes:
            if one.get("parentId") in doomed and one.get("id") not in doomed:
                doomed.add(str(one.get("id")))
                grew = True
    inside = [one for one in nodes if one.get("id") in doomed and one.get("id") != apply["id"]]
    cards = [one for key in ("concepts", "relations") for one in work.get(key) or [] if isinstance(one, Mapping)]

    def cells(card: Mapping[str, Any]) -> int:
        values = card.get("fieldValues")
        return sum(1 for history in (values.values() if isinstance(values, Mapping) else []) if isinstance(history, Mapping)
                   for at in history if at in doomed)

    plan = [one for one in work.get("nodes") or [] if isinstance(one, Mapping)]
    return {
        "isGroup": int(root is not None and root.get("kind") == "folder"),
        "points": sum(1 for one in inside if one.get("kind") == "point"),
        "folders": sum(1 for one in inside if one.get("kind") == "folder"),
        "planNodes": sum(1 for one in plan if one.get("timePointId") in doomed),
        "textRefs": sum(1 for one in plan for ref in one.get("textRefs") or [] if isinstance(ref, Mapping) and ref.get("timePointId") in doomed),
        "chapters": sum(1 for one in work.get("chapters") or [] if isinstance(one, Mapping) and one.get("timePointId") in doomed),
        "snapshots": sum(1 for card in cards if any(at in doomed for at in card.get("snapshots") or {})),
        "valueCards": sum(1 for card in cards if cells(card)),
        "values": sum(cells(card) for card in cards),
        "bounds": sum(1 for card in cards if card.get("existsFrom") in doomed or card.get("existsUntil") in doomed),
    }


def _concept_impact(package: str, work: Mapping[str, Any], apply: Mapping[str, Any]) -> dict[str, int]:
    """删概念卡连带删掉几张关系卡（两端有它的那几张，外键连带删）。"""
    card_id = apply["id"]
    return {"relations": sum(1 for row in work.get("relations", []) if card_id in (row.get("aId"), row.get("bId")))}


ADOPT_KINDS: dict[str, AdoptKind] = {
    "chapter.remove": AdoptKind(_tombstoned(_delete_chapter), _chapter_impact),
    "beat.remove": AdoptKind(_tombstoned(_delete_beat)),
    "time.point.remove": AdoptKind(_tombstoned(_delete_time_node), _time_point_impact),
    "plan.node.remove": AdoptKind(_tombstoned(_delete_plan_node), _plan_node_impact),
    "relation.remove": AdoptKind(_tombstoned(_delete_relation)),
    "card.remove": AdoptKind(_tombstoned(_delete_concept), _concept_impact),
    "plan.node.ref.remove": AdoptKind(_tombstoned(_delete_text_ref, "refId")),
}
"""已经搬到后端采纳的类（第 1 批：七类带墓碑的删除）。键 = `contracts/adopt-on-backend.json` 的 `kinds` = `adopt_judge.JUDGES` 的键。"""


# ---------------------------------------------------------------------------
# 结局
# ---------------------------------------------------------------------------

@dataclass
class AdoptOne:
    """一条的结局。`public()` 是 HTTP 回包里那一条（`AdoptResult`）；`impact` 只给进程里那两路（回给模型的那一句）。~~`drifted`~~：作者 11-03 定 D-1 起
    那两路不写「原文已变」的（`_writes`），回给模型的那一句不用再说「照现在的原文写了」。"""

    item_id: str
    outcome: Literal["adopted", "refused"]
    code: str | None = None
    why: str | None = None
    item: dict[str, Any] | None = None
    impact: dict[str, int] = field(default_factory=dict)

    def public(self) -> dict[str, Any]:
        return {"itemId": self.item_id, "outcome": self.outcome, "code": self.code, "why": self.why, "item": self.item}


@dataclass
class AdoptOutcome:
    results: list[AdoptOne]
    stopped_at: int | None
    revision: int
    history_version_id: str | None
    batch_id: str | None = None

    def public(self) -> dict[str, Any]:
        return {
            "results": [one.public() for one in self.results], "stoppedAt": self.stopped_at,
            "revision": self.revision, "historyVersionId": self.history_version_id, "batchId": self.batch_id,
        }


@dataclass
class UndoOutcome:
    outcome: Literal["reverted", "refused"]
    code: str | None
    why: str | None
    item: dict[str, Any] | None
    revision: int
    history_version_id: str | None
    reasons: list[str] = field(default_factory=list)

    def public(self) -> dict[str, Any]:
        return {
            "outcome": self.outcome, "code": self.code, "why": self.why, "item": self.item,
            "revision": self.revision, "historyVersionId": self.history_version_id,
        }


# ---------------------------------------------------------------------------
# 按书的采纳锁
# ---------------------------------------------------------------------------

_LOCKS: dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


@contextmanager
def book_lock(package: str | Path) -> Iterator[None]:
    """同一本书上改待处理条目的写一条一条来（进程内，同 `collab.running_rounds` 那一套；便携版、开发版都是单进程，设计第九节风险第 4 条）。

    拿它的（CONTROL 11-02：凡是改待处理条目状态的写都拿同一把，作者点「放弃」落在 AI 采纳中途就排在后面，拿到「已经有结论了（已采纳）」，
    书和条目对得上）：`adopt_items`、`undo_item`、`reject_pending`（`decide_proposals` 拒绝那一支），以及路由 `PATCH /change-items/{id}/status`、
    `POST …/revert`、`POST …/reject-versions`、`PATCH …/payload`、`POST …/payload/reset`、删对话 / 删一轮。

    **不可重入**：拿着它的时候别再调 `adopt_items` / `undo_item` / `reject_pending`（它们自己拿）；里面调的 `change_set` 那几个函数不拿锁。
    **别在事件循环线程上等它**：进程里那两路一律 `asyncio.to_thread`，路由是同步的（在线程池里跑）。"""
    key = str(Path(package).expanduser().resolve())
    with _LOCKS_GUARD:
        lock = _LOCKS.setdefault(key, threading.Lock())
    with lock:
        yield


def reject_pending(package: str | Path, item_id: str) -> tuple[bool, dict[str, Any]]:
    """AI 照作者的话拒绝一条（`decide_proposals`）：拿采纳锁再 `change_set.reject_if_pending`（只认还待处理的）。"""
    from .change_set import reject_if_pending
    with book_lock(package):
        return reject_if_pending(package, item_id)


# ---------------------------------------------------------------------------
# 「应用变更前」那个历史点（设计 5.1，CONTROL 11-01 定：认 revision）
# ---------------------------------------------------------------------------

def _revision(package: str) -> int:
    with open_package(package) as conn:
        return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _collab(package: str) -> sqlite3.Connection:
    from .change_set import _open
    return _open(package)


def _point_for(package: str, set_id: str, batch: Sequence[str], revision: int) -> str | None:
    """这一条要的「应用变更前」那个点：沿用的、新打的，交回它的 id；沿用的是前端那条路打的（`adopt_point` 里没有）交回 `None`。打不成抛。

    认「打过了」两道：① 这个变更集里已经有 `adopted`（`superseded` 不算）——一个集里第二条起都沿用；② `adopt_point` 里记着给这个集打过点，
    **而且作品的 revision 从那以后没变过**——只管「点打了、写没成、作者再点一次」那一种（后端是先判、判过了才打点）。都不是就打一个新的，
    名字照这一趟要应用的那几条拼（`batch`），记进 `adopt_point`。
    """
    from .history import before_apply

    with closed_after(_collab(package)) as conn:
        adopted = conn.execute(
            "SELECT 1 FROM change_item WHERE set_id=? AND status='adopted' LIMIT 1", (set_id,),
        ).fetchone() is not None
        row = conn.execute("SELECT version_id, revision FROM adopt_point WHERE set_id=?", (set_id,)).fetchone()
    if adopted:
        return None if row is None else str(row[0])
    if row is not None and int(row[1]) == revision:
        return str(row[0])
    version = before_apply(package, batch)
    with closed_after(_collab(package)) as conn:
        conn.execute(
            "INSERT INTO adopt_point(set_id, version_id, revision, created_at) VALUES(?,?,?,?) "
            "ON CONFLICT(set_id) DO UPDATE SET version_id=excluded.version_id, revision=excluded.revision, created_at=excluded.created_at",
            (set_id, str(version["id"]), revision, datetime.now(UTC).isoformat()),
        )
        conn.commit()
    return str(version["id"])


def _session_point(package: str) -> None:
    """当天第一次改动前那个点（同中间件 `history_write_guard`：打不成记一行日志、照样往下写）。"""
    from .history import ensure_session_snapshot
    try:
        ensure_session_snapshot(package)
    except (OSError, sqlite3.DatabaseError, ValueError) as exc:
        _LOG.warning("session history snapshot skipped for package=%s reason=%s", Path(package).name, type(exc).__name__)


# ---------------------------------------------------------------------------
# 几道闸
# ---------------------------------------------------------------------------

def _gate(still_open: Callable[[], bool] | None) -> tuple[str, str] | None:
    """整趟都不写的那两种：正在导出 / 导入数据；开着的已经不是这本书（进程里那两路才有 `still_open`）。"""
    from .data_migration import busy
    if busy():
        return "migration_busy", MIGRATION_BUSY
    if still_open is not None and not still_open():
        return "package_switched", PACKAGE_SWITCHED
    return None


def _locked(package: str, owner: str, item: Mapping[str, Any], work: Mapping[str, Any]) -> tuple[str, str] | None:
    """它动到的东西锁着、整本只读锁定：先说锁（同前端 `lockOfItem`：只读锁定关掉它照样应用不了）。"""
    from .agent_tools import thread_item_lock_message
    from .collab import read_global_lock
    message = thread_item_lock_message(work, package, owner, item)
    if message is not None:
        return "locked", message
    if read_global_lock(package):
        return "readonly", READONLY
    return None


def _writes(verdict: Mapping[str, Any], seen: Mapping[str, Any] | None, by: By, kind: str) -> tuple[bool, str | None, str | None]:
    """判定 + 按下那一刻看到的 → 写不写（设计 2.2 那张表）。回（写不写，没写时的 code，那一句）。

    - 后端此刻判成 `ready`：写。
    - `drifted`：作者按的那一路只在按下那一刻也是 `drifted` 时写（对着「原文已变」按的「覆盖应用」），按下那一刻是 `ready` 就回 `stale`。
      AI 和替身**不写**，回 `needs_author`（`NEEDS_AUTHOR`）：作者 11-03 定 D-1：AI 和替身替作者采纳时，「原文已变」的一律不写，回给作者。
      ~~AI 和替身照写（同现在替 AI 按的那只手，CONTROL 11-01 定第 5 条）~~：作者在提议之后改过的那几格，被 AI 一句「已采纳」悄悄盖掉了。
      两条路都由这一道挡（`test_adopt.py` 的模块探针钉着），不在 `decide_proposals`、`auto_step` 各写一份。
    - `ambiguous`：不写。作者在卡上选了第几处（`seen.occurrence` + `textHash`）照那一处写的那一支，跟正文两类一起在第 4 批接上——第 1 批的类
      判不出 `ambiguous`。
    - 别的：不写，说为什么。
    """
    outcome = verdict["outcome"]
    if outcome == "ready":
        return True, None, None
    if outcome == "drifted":
        if by != "author":
            return False, "needs_author", NEEDS_AUTHOR
        seen_outcome = "ready" if seen is None else seen.get("outcome", "ready")
        return (True, None, None) if seen_outcome == "drifted" else (False, "stale", STALE)
    if outcome == "ambiguous":
        return False, "ambiguous", AMBIGUOUS
    if outcome == "missing":
        return False, "target_missing", f"{TARGET_NOUNS.get(kind, '要动的那一处')}已经不在了"
    return False, "unrecognised", UNRECOGNISED


# ---------------------------------------------------------------------------
# 采纳
# ---------------------------------------------------------------------------

def adopt_items(
    package: str | Path, thread_id: str | None, item_ids: Sequence[str], *, by: By,
    seen: Mapping[str, Mapping[str, Any]] | None = None, batch: Sequence[str] | None = None,
    still_open: Callable[[], bool] | None = None, batch_id: str | None = None,
) -> AdoptOutcome:
    """按 `item_ids` 的先后逐条采纳；一条不成就停，前面写成的不回滚（同「一起采纳」）。

    `thread_id`：AI、替身那两路给，条目得在这条对话里；卡上按钮那一路是 `None`。`seen`：作者那一路按条目 id 给按下那一刻卡上是哪一种
    （设计 2.2），没给的当 `ready` 看；AI、替身那两路不给。`batch`：这一趟要应用的那几条，只拿来给「应用变更前」那个点起名，不给就是 `item_ids`。
    `still_open`：进程里那两路问「开着的还是不是这本书」。
    """
    from .change_set import (
        ChangeApplicationError,
        ProposalNotPending,
        get_item_in_thread,
        update_status,
    )

    package = str(package)
    names = list(batch) if batch is not None else list(item_ids)
    results: list[AdoptOne] = []
    point: str | None = None
    session_done = False
    with book_lock(package):
        for index, item_id in enumerate(item_ids):
            one = AdoptOne(item_id=item_id, outcome="refused")
            results.append(one)
            gated = _gate(still_open)
            if gated is not None:
                one.code, one.why = gated
                break
            found = get_item_in_thread(package, item_id)
            if found is None:
                one.code, one.why = "missing", MISSING
                break
            item, owner = found
            one.item = item
            if thread_id is not None and owner != thread_id:
                one.code, one.why = "other_thread", OTHER_THREAD
                break
            status = str(item["status"])
            if status != "pending":
                one.code, one.why = "not_pending", f"已经有结论了（{STATUS_WORDS.get(status, status)}）"
                break
            kind = str(item["kind"])
            spec = ADOPT_KINDS.get(kind)
            if spec is None:
                one.code, one.why = "not_on_backend", NOT_ON_BACKEND
                break
            work = load_work(package)
            locked = _locked(package, owner, item, work)
            if locked is not None:
                one.code, one.why = locked
                break
            verdict = adopt_judge.judge(item, work)
            writes, code, why = _writes(verdict, None if seen is None else seen.get(item_id), by, kind)
            if not writes:
                one.code, one.why = code, why
                break
            apply = verdict["apply"]
            if not session_done:
                _session_point(package)
                session_done = True
            try:
                point = _point_for(package, str(item["setId"]), names[index:] if batch is None else names, int(work["revision"])) or point
            except (OSError, sqlite3.DatabaseError, PackageError, ValueError) as exc:
                _LOG.warning("before-apply point failed: item=%s reason=%s", item_id, type(exc).__name__)
                one.code, one.why = "no_point", NO_POINT
                break
            one.impact = spec.impact(package, work, apply)
            try:
                receipt = spec.write(package, apply)
            except (NotFoundError, PackageError, sqlite3.DatabaseError, OSError, ValueError) as exc:
                _LOG.warning("adopt write failed: item=%s kind=%s reason=%s", item_id, kind, type(exc).__name__)
                one.code, one.why = "write_failed", WRITE_FAILED
                break
            # 第 1 批的类都带墓碑、`before` / `after` 用不上；后面几批要「写之后那一份」时在这里读。
            application = adopt_record.application_of(apply, work, {}, receipt)
            try:
                one.item = update_status(package, item_id, "adopted", application, require_pending=True)
            except ProposalNotPending:
                # 写书和记账之间作者那边刚好先拿了主意（放弃了、被同组另一版顶掉了……）：不盖掉作者那一个，照实说（设计 3.4，不补偿）。
                now = get_item_in_thread(package, item_id)
                one.item = None if now is None else now[0]
                status = "missing" if one.item is None else str(one.item["status"])
                one.code = "record_failed"
                one.why = f"作品已经改了，可没记成已采纳：作者那边刚好先有了结论（{STATUS_WORDS.get(status, status)}）"
                break
            except (ChangeApplicationError, ValueError, KeyError, RuntimeError) as exc:
                # 记录是后端自己拼的，`update_status` 那一段核对不过就是这里拼错了：按 bug 记日志。
                _LOG.error("adopt record rejected: item=%s kind=%s reason=%s", item_id, kind, exc)
                one.code, one.why = "record_failed", "作品已经改了，可没记成已采纳（采纳记录没核过，是程序的问题）"
                break
            one.outcome = "adopted"
            if batch_id is not None:
                _remember_batch(package, batch_id, item_id)
        stopped = next((index for index, one in enumerate(results) if one.outcome == "refused"), None)
        return AdoptOutcome(results=results, stopped_at=stopped, revision=_revision(package), history_version_id=point, batch_id=batch_id)


# ---------------------------------------------------------------------------
# 一趟一起采纳的：批号（单子 order-batch-delete-be 第 4 条，PLAN 5.2 的 A）
# ---------------------------------------------------------------------------
#
# 作者 11-21：应用提议一起删的，卡上加「撤回这一批」；每张卡自己的「撤回」照旧。前端「全部应用」是逐条调 `POST /change-items/adopt` 的，后端认不出哪几条
# 是同一趟，所以前端每一趟带同一个 `batchId`（一次调里给了好几条、又没带的，后端自己起一个）。记在协作库另一张表里（`adopt_batch_member`），不往
# 采纳记录（`application_json`）里加格子：那是一张写死的联合（`change_set._validate_application`），前后端都照它核，多一格每一类都要改。

_BATCH_TABLE = "adopt_batch_member"


def _ensure_batch_table(conn: sqlite3.Connection) -> None:
    conn.execute(f"CREATE TABLE IF NOT EXISTS {_BATCH_TABLE} (item_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, seq INTEGER NOT NULL, created_at TEXT NOT NULL)")
    conn.execute(f"CREATE INDEX IF NOT EXISTS {_BATCH_TABLE}_batch ON {_BATCH_TABLE}(batch_id, seq)")


def _remember_batch(package: str, batch_id: str, item_id: str) -> None:
    """记下「这一条是这一批的第几条」（采纳的先后）。记不上不拦采纳（书已经写了、条目已经记成已采纳）：这一条只是没有「撤回这一批」，自己的撤回照旧。"""
    from datetime import UTC, datetime

    try:
        with closed_after(_collab(package)) as conn:
            _ensure_batch_table(conn)
            seq = conn.execute(f"SELECT COALESCE(MAX(seq) + 1, 0) FROM {_BATCH_TABLE} WHERE batch_id=?", (batch_id,)).fetchone()[0]
            conn.execute(f"INSERT OR REPLACE INTO {_BATCH_TABLE}(item_id, batch_id, seq, created_at) VALUES(?,?,?,?)",
                         (item_id, batch_id, int(seq), datetime.now(UTC).isoformat()))
            conn.commit()
    except (OSError, sqlite3.DatabaseError) as exc:
        _LOG.warning("adopt batch not recorded: item=%s reason=%s", item_id, type(exc).__name__)


def batch_members(package: str | Path, batch_id: str) -> list[str]:
    """这一批的条目 id，照采纳的先后。只读：表还没有就是空的，不建表。"""
    with closed_after(_collab(str(package))) as conn:
        try:
            return [str(row[0]) for row in conn.execute(f"SELECT item_id FROM {_BATCH_TABLE} WHERE batch_id=? ORDER BY seq", (batch_id,))]
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return []
            raise


def batch_of_item(package: str | Path, item_id: str) -> tuple[str, int] | None:
    """这一条在哪一批、这一批一共几条；不在哪一批是 None。只读。"""
    with closed_after(_collab(str(package))) as conn:
        try:
            row = conn.execute(f"SELECT batch_id FROM {_BATCH_TABLE} WHERE item_id=?", (item_id,)).fetchone()
            if row is None:
                return None
            size = conn.execute(f"SELECT COUNT(*) FROM {_BATCH_TABLE} WHERE batch_id=?", (row[0],)).fetchone()[0]
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return None
            raise
    return str(row[0]), int(size)


# ---------------------------------------------------------------------------
# 撤回（设计第七节）
# ---------------------------------------------------------------------------

UNDO_NOT_ON_BACKEND = "这一类还不归后端撤回，照旧在卡上点「撤回」"
UNDO_NOT_ADOPTED = "这一条不是已采纳的，没有可撤回的"
UNDO_NO_APPLICATION = "这一条没有采纳记录，已经修改，无法撤回"
UNDO_MODIFIED = "已经修改，无法撤回"
UNDO_NO_POINT = "「撤回变更前」那个历史点没存上，撤回没有写进去"
UNDO_WRITE_FAILED = "写回作品那一步没成，书没动"


@dataclass
class _UndoPlan:
    """撤回判得过：要写回的那一份墓碑、这一条。"""

    item: dict[str, Any]
    tombstone: dict[str, Any]


def _plan_undo(package: str, item_id: str) -> _UndoPlan | tuple[str, str, dict[str, Any] | None, list[str]]:
    """撤回这一条判不判得过（不写）：过了回 `_UndoPlan`，不过回（code, why, 这一条, 原因）。`undo_item` 真撤回、`undo_check` 只问，都走这一份
    （单 35「协作对话管理」灰着「已无法撤回」要的那一句，跟真点下去回的那一句是同一句）。已删除那几轮里的提议照样能撤：这里按 id 读，不看删没删。"""
    from .change_set import get_item_in_thread

    found = get_item_in_thread(package, item_id)
    if found is None:
        return "missing", MISSING, None, []
    item, owner = found
    if str(item["kind"]) not in ADOPT_KINDS:
        return "not_on_backend", UNDO_NOT_ON_BACKEND, item, []
    if item["status"] != "adopted":
        return "not_adopted", UNDO_NOT_ADOPTED, item, []
    application = adopt_undo.parse_application(item)
    if application is None:
        return "no_application", UNDO_NO_APPLICATION, item, []
    work = load_work(package)
    locked = _locked(package, owner, item, work)
    if locked is not None:
        return locked[0], locked[1], item, []
    tombstone = tombstone_module.get(package, str(application.get("tombstoneId")))
    with open_package(package) as conn:
        verdict = adopt_undo.assess(item, conn, tombstone)
    if verdict["outcome"] != "revertible" or tombstone is None:
        return "modified", UNDO_MODIFIED, item, list(verdict["reasons"])
    return _UndoPlan(item, tombstone)


def undo_check(package: str | Path, item_id: str) -> dict[str, Any]:
    """问一下这一条现在撤不撤得回（`GET /change-items/{id}/undo-check`，单 35），不写、不拿采纳锁。`canUndo`：true 撤得回；false 撤不回，`why` 是
    那一句、`reasons` / `plain` 是哪几样变了（`tombstone.plain_reasons` 那一句人话）；`null` 是这一类不归后端撤回（`not_on_backend`），照卡上
    原来那一路。"""
    # 这一条在哪一批（一趟一起采纳的，单子 order-batch-delete-be 第 4 条）：卡上认出自己在哪一批、要不要摆「撤回这一批」。不在哪一批是 null / 0。
    in_batch = batch_of_item(str(package), item_id)
    batch = {"batchId": None if in_batch is None else in_batch[0], "batchSize": 0 if in_batch is None else in_batch[1]}
    plan = _plan_undo(str(package), item_id)
    if isinstance(plan, _UndoPlan):
        return {"canUndo": True, "code": None, "why": None, "reasons": [], "plain": None, **batch}
    code, why, item, reasons = plan
    # 有原因就是 `adopt_undo.assess` 照这一条的墓碑核出来的：种类就是采纳记录的那一种（按种类挑那一句，单 COPYA A 段 1）。
    application = adopt_undo.parse_application(item) if item is not None and reasons else None
    kind = str(application["kind"]) if application is not None else ""
    return {"canUndo": None if code == "not_on_backend" else False, "code": code, "why": why, "reasons": reasons,
            "plain": tombstone_module.plain_reasons(kind, reasons) if reasons else None, **batch}


def undo_item(package: str | Path, item_id: str, *, still_open: Callable[[], bool] | None = None) -> UndoOutcome:
    """撤回一条已采纳的提议，一趟做完：读条目和记录、判（`_plan_undo` → `adopt_undo.assess`）、打「撤回变更前」的点、写回、条目回到待处理（`revert_status`）。"""
    from .change_set import revert_status

    package = str(package)

    def refused(code: str, why: str, item: dict[str, Any] | None, reasons: list[str] | None = None,
                point: str | None = None) -> UndoOutcome:
        return UndoOutcome("refused", code, why, item, _revision(package), point, reasons or [])

    with book_lock(package):
        gated = _gate(still_open)
        if gated is not None:
            return refused(*gated, None)
        plan = _plan_undo(package, item_id)
        if not isinstance(plan, _UndoPlan):
            code, why, refused_item, reasons = plan
            return refused(code, why, refused_item, reasons)
        item, tombstone = plan.item, plan.tombstone
        _session_point(package)
        try:
            from .history import before_revert
            point = str(before_revert(package, [item_id])["id"])
        except (OSError, sqlite3.DatabaseError, PackageError, ValueError) as exc:
            _LOG.warning("before-revert point failed: item=%s reason=%s", item_id, type(exc).__name__)
            return refused("no_point", UNDO_NO_POINT, item)
        try:
            tombstone_module.restore_tombstone(package, tombstone)
        except tombstone_module.RestoreConflict as exc:
            return refused("modified", UNDO_MODIFIED, item, exc.reasons, point)
        except (NotFoundError, PackageError, sqlite3.DatabaseError, OSError, ValueError) as exc:
            _LOG.warning("undo write failed: item=%s reason=%s", item_id, type(exc).__name__)
            return refused("write_failed", UNDO_WRITE_FAILED, item, None, point)
        try:
            reverted = revert_status(package, item_id)
        except (KeyError, RuntimeError, sqlite3.DatabaseError) as exc:
            return refused("record_failed", f"作品已经写回了，可这一条没回到待处理（{exc}）", item, None, point)
        return UndoOutcome("reverted", None, None, reverted, _revision(package), point)


class AdoptBatchNotFound(Exception):
    """没有这一批（404）。"""


def undo_batch(package: str | Path, batch_id: str, *, still_open: Callable[[], bool] | None = None) -> dict[str, Any]:
    """「撤回这一批」（`POST /change-items/batches/{batchId}/undo`）：这一趟一起采纳的，**倒着**逐条撤回（同一卷里删了好几章，正着撤会撞同级顺序，
    PLAN 5.2）。已经各自撤回过的（不是已采纳的）跳过。一把采纳锁、一个「撤回变更前」的点（不是每条一个）。

    撤到一半撞上撤不回的那一条：**停在那儿**——前面撤回的照旧撤回了（各自的卡回到待处理），这一条和后面没撤的还是已采纳、各自的「撤回」照旧；回包说停在
    哪一条、为什么。不整批回滚：每一条的撤回各是一个事务、各自改了那张卡的状态，要回滚得跨类拼一个大事务，第一版不做（报告里写理由）。
    """
    from .change_set import revert_status

    package = str(package)
    members = batch_members(package, batch_id)
    if not members:
        raise AdoptBatchNotFound(batch_id)
    undone: list[str] = []
    skipped: list[str] = []
    stopped: dict[str, Any] | None = None
    point: str | None = None

    def result() -> dict[str, Any]:
        return {"batchId": batch_id, "undone": undone, "skipped": skipped, "stoppedAt": None if stopped is None else stopped["itemId"],
                "code": None if stopped is None else stopped["code"], "why": None if stopped is None else stopped["why"],
                "reasons": [] if stopped is None else stopped["reasons"], "plain": None if stopped is None else stopped["plain"],
                "revision": _revision(package), "historyVersionId": point}

    with book_lock(package):
        gated = _gate(still_open)
        if gated is not None:
            stopped = {"itemId": members[-1], "code": gated[0], "why": gated[1], "reasons": [], "plain": None}
            return result()
        for item_id in reversed(members):
            plan = _plan_undo(package, item_id)
            if not isinstance(plan, _UndoPlan):
                code, why, item, reasons = plan
                if code == "not_adopted":
                    skipped.append(item_id)
                    continue
                application = adopt_undo.parse_application(item) if item is not None and reasons else None
                kind = str(application["kind"]) if application is not None else ""
                stopped = {"itemId": item_id, "code": code, "why": why, "reasons": reasons,
                           "plain": tombstone_module.plain_reasons(kind, reasons) if reasons else None}
                break
            if point is None:
                _session_point(package)
                try:
                    from .history import before_revert
                    point = str(before_revert(package, [one for one in reversed(members)])["id"])
                except (OSError, sqlite3.DatabaseError, PackageError, ValueError) as exc:
                    _LOG.warning("before-revert point failed: batch=%s reason=%s", batch_id, type(exc).__name__)
                    stopped = {"itemId": item_id, "code": "no_point", "why": UNDO_NO_POINT, "reasons": [], "plain": None}
                    break
            try:
                tombstone_module.restore_tombstone(package, plan.tombstone)
            except tombstone_module.RestoreConflict as exc:
                application = adopt_undo.parse_application(plan.item)
                kind = str(application["kind"]) if application is not None else ""
                stopped = {"itemId": item_id, "code": "modified", "why": UNDO_MODIFIED, "reasons": exc.reasons,
                           "plain": tombstone_module.plain_reasons(kind, exc.reasons)}
                break
            except (NotFoundError, PackageError, sqlite3.DatabaseError, OSError, ValueError) as exc:
                _LOG.warning("batch undo write failed: item=%s reason=%s", item_id, type(exc).__name__)
                stopped = {"itemId": item_id, "code": "write_failed", "why": UNDO_WRITE_FAILED, "reasons": [], "plain": None}
                break
            try:
                revert_status(package, item_id)
            except (KeyError, RuntimeError, sqlite3.DatabaseError) as exc:
                stopped = {"itemId": item_id, "code": "record_failed", "why": f"作品已经写回了，可这一条没回到待处理（{exc}）", "reasons": [], "plain": None}
                break
            undone.append(item_id)
        return result()
