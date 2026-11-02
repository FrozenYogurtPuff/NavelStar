"""采纳那一刻后端的判定（设计 `docs/ai-decide/design-adopt-on-backend.md` 第二节 A）：这一条此刻能不能采纳、采纳要写什么。

判定留两份：卡上「能不能应用」要跟着作者打字即时变，前端那一份（`changeList.ts` 的 `assess`）只读、只管显示；这里是采纳那一刻的权威。
两份靠 `contracts/adopt-cases.json` 对拍（`cases` 那一段，期望值由前端现在的判定跑出来冻住，`test_adopt_contract.py` 逐条比）。**只比
`outcome` 和 `apply`**，卡面上摆的字不进这里。

`work` 是 `GET /work` 的形状（`storage.load_work`）。`apply` 是前端 `ChangeApply` 的 JSON（`{"to": "chapterRemove", "id": …}`），写书那一步
（`adopt.py` 的登记表）照它调领域函数。

一类一个函数，照前端那一支逐行移植，函数名后面注着前端是哪一个；判定里写着的每一种 `outcome` 在合同里都有用例（`test_adopt_contract.py`
的覆盖测试）。删章、删节拍前端只判「认不出 / 不在 / 能应用」三种，没有「原文已变」（CONTROL 11-02 核过）。
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, Literal

from . import structural_change

Outcome = Literal["ready", "drifted", "missing", "ambiguous", "unrecognised"]
Verdict = dict[str, Any]
"""`{"outcome": …, "apply": ChangeApply 或 None}`：`ready` / `drifted` 带 `apply`，别的是 `None`。"""


def _verdict(outcome: Outcome, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _str(source: Mapping[str, Any], key: str) -> str | None:
    """前端的 `str(source, key)`：是字符串才算，别的（缺、`null`、数字）都是 `None`。"""
    value = source.get(key)
    return value if isinstance(value, str) else None


def _opt_str(source: Mapping[str, Any], key: str) -> tuple[str | None] | None:
    """前端的 `optStr`：`null` 和字符串是一个值（装在一元组里），缺了或别的类型是 `None`。"""
    if key in source and source[key] is None:
        return (None,)
    value = source.get(key)
    return (value,) if isinstance(value, str) else None


def _exists(base: Mapping[str, Any]) -> bool:
    return base.get("exists") is True


def _rows(value: Any) -> list[Mapping[str, Any]]:
    """前端的 `rowsOf`：是列表就留下里面的对象，别的一律当空。"""
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: str) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _beat(work: Mapping[str, Any], beat_id: str) -> Mapping[str, Any] | None:
    for chapter in _rows(work.get("chapters")):
        found = _find(chapter.get("beats"), beat_id)
        if found is not None:
            return found
    return None


# ---------------------------------------------------------------------------
# 稿子那一族的两类删除（前端 `assessRecordRemove`）：只看 payload 里那个 id 在不在。
# ---------------------------------------------------------------------------

def _record_remove(key: str, to: str, payload: Mapping[str, Any], found: Callable[[str], bool]) -> Verdict:
    target_id = _str(payload, key)
    if target_id is None or target_id == "":
        return _verdict("unrecognised")
    if not found(target_id):
        return _verdict("missing")
    return _verdict("ready", {"to": to, "id": target_id})


def judge_chapter_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.remove`（前端 `assessChapterRemove`）。"""
    return _record_remove("chapterId", "chapterRemove", item["payload"],
                          lambda one: _find(work.get("chapters"), one) is not None)


def judge_beat_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.remove`（前端 `assessBeatRemove`）。"""
    return _record_remove("beatId", "beatRemove", item["payload"], lambda one: _beat(work, one) is not None)


# ---------------------------------------------------------------------------
# 结构族那三类删除（前端 `structuralMissing` / `structuralVerdict`）：叠加走 `structural_change.merge`，同前端 `mergeChange`。
# ---------------------------------------------------------------------------

def _structural(kind: str, item: Mapping[str, Any], current: Mapping[str, Any] | None, drift: Callable[[], bool],
                apply: dict[str, Any]) -> Verdict:
    target, payload, base = item["target"], item["payload"], item["base"]
    if not _exists(base) or current is None:
        merged = structural_change.merge(kind, target, payload, {})
        return _verdict("unrecognised" if "skip" in merged else "missing")
    merged = structural_change.merge(kind, target, payload, current)
    if "skip" in merged:
        return _verdict("unrecognised")
    return _verdict("drifted" if drift() else "ready", apply)


def judge_time_point_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.point.remove`（前端 `assessTimePointRemove`）：漂移比标题。文件夹也是一条时刻，不按 kind 挑。"""
    node_id = _str(item["target"], "id")
    if node_id is None or node_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("timeNodes"), node_id)
    return _structural("time.point.remove", item, now,
                       lambda: _str(item["base"], "title") != (now or {}).get("title"),
                       {"to": "timePointRemove", "id": node_id})


def judge_plan_node_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.remove`（前端 `assessPlanNodeRemove`）：漂移比标题。"""
    node_id = _str(item["target"], "id")
    if node_id is None or node_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("nodes"), node_id)
    return _structural("plan.node.remove", item, now,
                       lambda: _str(item["base"], "title") != (now or {}).get("title"),
                       {"to": "planNodeRemove", "id": node_id})


def judge_relation_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`relation.remove`（前端 `assessRelationRemove`）：分类、线上的字哪一样变了都算已变。

    `base` 里没有 `value` 那一格是迁移之前记下的老提议，那时的 `type` 就是线上的字：拿它比现在的 `value`，不比分类。"""
    relation_id = _str(item["target"], "id")
    if relation_id is None or relation_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("relations"), relation_id)
    base = item["base"]

    def drifted() -> bool:
        current = now or {}
        if "value" not in base:
            return _str(base, "type") != current.get("value")
        return _str(base, "type") != current.get("type") or _str(base, "value") != current.get("value")

    return _structural("relation.remove", item, now, drifted, {"to": "relationRemove", "id": relation_id})


# ---------------------------------------------------------------------------
# 删概念卡（前端 `assessCardRemove`，走稿子那一族、不走结构族）。
# ---------------------------------------------------------------------------

def judge_card_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.remove`：卡不在 → missing；名字和 base 不一样、或者连带删掉的关系卡和提议那一刻不是同几张 → drifted，照给采纳。"""
    target, base = item["target"], item["base"]
    card_id = _str(target, "id")
    if card_id is None or card_id == "" or ("kind" in target and target["kind"] != "concept"):
        return _verdict("unrecognised")
    now = _find(work.get("concepts"), card_id)
    if not _exists(base) or now is None:
        return _verdict("missing")
    ties = {row.get("id") for row in _rows(work.get("relations")) if card_id in (row.get("aId"), row.get("bId"))}
    listed = {_str(row, "id") for row in _rows(base.get("relations"))}
    cascade_moved = len(ties) != len(listed) or any(one is None or one not in ties for one in listed)
    drifted = _str(base, "title") != now.get("title") or cascade_moved
    return _verdict("drifted" if drifted else "ready", {"to": "conceptRemove", "id": card_id})


# ---------------------------------------------------------------------------
# 删一段对应正文（前端 `assessPlanNodeRefRemove`）。
# ---------------------------------------------------------------------------

def _ref_cells(source: Mapping[str, Any]) -> tuple[tuple[str, str | None, str, str | None], str | None] | None:
    """前端 `refCellsOf`：提议里那五格（蛇形）读成（起止，对应时间）。形状不对回 `None`。"""
    from_chapter, to_chapter = _str(source, "from_chapter_id"), _str(source, "to_chapter_id")
    from_beat, to_beat = _opt_str(source, "from_beat_id"), _opt_str(source, "to_beat_id")
    time_point = _opt_str(source, "time_point_id")
    if not from_chapter or not to_chapter or from_beat is None or to_beat is None or time_point is None:
        return None
    return (from_chapter, from_beat[0], to_chapter, to_beat[0]), time_point[0]


def _span_of(ref: Mapping[str, Any]) -> tuple[Any, Any, Any, Any]:
    start, end = ref.get("from") or {}, ref.get("to") or {}
    return start.get("chapterId"), start.get("beatId"), end.get("chapterId"), end.get("beatId")


def judge_plan_node_ref_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.ref.remove`：节点或那一段不在 → missing；那一段现在和提议那一刻不一样了 → drifted（删的还是这一段，照给采纳）。"""
    target = item["target"]
    node_id, ref_id = _str(target, "node_id"), _str(target, "ref_id")
    if not node_id or not ref_id:
        return _verdict("unrecognised")
    node = _find(work.get("nodes"), node_id)
    now = None if node is None else _find(node.get("textRefs"), ref_id)
    if now is None:
        return _verdict("missing")
    was = _ref_cells(item["base"])
    drifted = was is not None and (_span_of(now) != was[0] or now.get("timePointId") != was[1])
    return _verdict("drifted" if drifted else "ready", {"to": "planNodeRefRemove", "nodeId": node_id, "refId": ref_id})


JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {
    "chapter.remove": judge_chapter_remove,
    "beat.remove": judge_beat_remove,
    "time.point.remove": judge_time_point_remove,
    "plan.node.remove": judge_plan_node_remove,
    "relation.remove": judge_relation_remove,
    "card.remove": judge_card_remove,
    "plan.node.ref.remove": judge_plan_node_ref_remove,
}
"""已经搬到后端的那几类各自的判定。键必须等于 `adopt.ADOPT_KINDS` 的键（`test_adopt.py`）。"""


OUTCOMES: dict[str, frozenset[str]] = {
    "chapter.remove": frozenset({"unrecognised", "missing", "ready"}),
    "beat.remove": frozenset({"unrecognised", "missing", "ready"}),
    "time.point.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "relation.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.ref.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
}
"""每一类的判定函数里写着的那几种 `outcome`（对着上面的函数体点的；改了函数体要跟着改这里）。覆盖测试要合同里每一种都有用例
（`test_adopt_contract.py`）：删掉某一种的用例，那一条红。"""


def judge(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """这一条此刻判成什么。不在 `JUDGES` 里的类是 `unrecognised`（那一类还没搬到后端，不该走到这里）。"""
    one = JUDGES.get(str(item.get("kind")))
    return _verdict("unrecognised") if one is None else one(item, work)
