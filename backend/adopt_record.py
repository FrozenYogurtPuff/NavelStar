"""采纳那一刻后端拼的采纳记录（设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1 `records`、第七节）。

记录要和前端 `applicationOf`（`changeList.ts`）会拼出来的**逐字一样**：过渡期任何一边都撤得了任何一条记录。两份靠
`contracts/adopt-cases.json` 的 `records` 那一段对拍（`test_adopt_contract.py`）。记录的形状本身由 `contracts/change-applications.json`
钉着，`change_set.update_status` 照旧逐类再核一遍。

`before` / `after` 是写之前、写之后那一份作品（`GET /work` 的形状）；第 1 批那七类删除用不上它们，只认墓碑。`receipt` 是写那一步交回的
`{"createdId", "tombstoneId"}`（同前端 `ApplyEcho` 那一份）。
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any


def _removed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
             receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """带墓碑的五类删除 + 删概念卡（前端 `applicationOf` 的 `chapterRemove` … `conceptRemove` 那一段）。墓碑 id 没拿到就记不下来。"""
    tombstone_id = receipt.get("tombstoneId")
    if tombstone_id is None:
        return None
    return {"kind": apply["to"], "targetId": apply["id"], "tombstoneId": tombstone_id}


def _ref_removed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                 receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """删一段对应正文（前端 `planNodeRefRemove` 那一支）：认的是那一段的 id。"""
    tombstone_id = receipt.get("tombstoneId")
    if tombstone_id is None:
        return None
    return {"kind": "planNodeRefRemove", "targetId": apply["refId"], "tombstoneId": tombstone_id}


def _time_point_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                      receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    node_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply.get("id")
    if node_id is None:
        return None
    return {
        "kind": "timePointAdd",
        "timeNodeId": node_id,
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "description": apply["description"],
    }


def _time_folder_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                       receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "timeFolderAdd",
        "folderId": apply["folderId"],
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "description": apply["description"],
    }


def _plan_node_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any]:
    node_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply["id"]
    return {
        "kind": "planNodeAdd",
        "planNodeId": node_id,
        "lineId": apply["lineId"],
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "body": apply["body"],
    }


def _plan_node_ref_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any]:
    span = apply["span"]
    return {
        "kind": "planNodeRefAdd",
        "nodeId": apply["nodeId"],
        "refId": apply["refId"],
        "fromChapterId": span["from"]["chapterId"],
        "fromBeatId": span["from"]["beatId"],
        "toChapterId": span["to"]["chapterId"],
        "toBeatId": span["to"]["beatId"],
        "timePointId": apply["timePointId"],
    }


def _chapter_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "chapterAdd",
        "chapterId": apply["chapterId"],
        "volumeId": apply["volumeId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "text": apply["text"],
        "outline": apply["outline"],
    }


def _beat_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "beatAdd",
        "beatId": apply["beatId"],
        "chapterId": apply["chapterId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "rangeStart": apply["rangeStart"],
        "rangeEnd": apply["rangeEnd"],
        "color": apply["color"],
        "tailFollowing": apply["tailFollowing"],
    }


def _volume_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                  receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "volumeAdd",
        "volumeId": apply["volumeId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "outline": apply["outline"],
    }


def _story_line_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                      receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "storyLineAdd",
        "lineId": apply["id"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "color": apply["color"],
    }


def _relation_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                    receipt: Mapping[str, Any]) -> dict[str, Any]:
    rel_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply["id"]
    return {
        "kind": "relationAdd",
        "relationId": rel_id,
        "aId": apply["aId"],
        "bId": apply["bId"],
        "type": apply["type"],
        "value": apply["value"],
        "directed": apply["directed"],
        "description": apply["description"],
    }


def _card_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "cardAdd",
        "cardKind": apply["cardKind"],
        "cardId": apply["cardId"],
        "cardType": apply["cardType"],
        "title": apply["title"],
        "description": apply["description"],
        "existsFrom": apply["existsFrom"],
        "existsUntil": apply["existsUntil"],
        "afterId": apply["afterId"],
    }


def _card_category_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "cardCategoryAdd",
        "categoryId": apply["id"],
        "cardKind": apply["cardKind"],
        "afterId": apply["afterId"],
        "name": apply["name"],
    }


def _material_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                    receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "materialAdd",
        "materialId": apply["materialId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "body": apply["body"],
        "useWhen": apply["useWhen"],
    }


def _writing_rule_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                        receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "writingRuleAdd",
        "ruleId": apply["ruleId"],
        "text": apply["text"],
        "scope": list(apply["scope"]),
    }


def _note_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "noteAdd",
        "noteId": apply["noteId"],
        "folderId": apply["folderId"],
        "body": apply["body"],
    }


def _note_folder_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                       receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "noteFolderAdd",
        "folderId": apply["folderId"],
        "title": apply["title"],
        "parentId": apply["parentId"],
    }


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "chapterRemove": _removed,
    "beatRemove": _removed,
    "timePointRemove": _removed,
    "planNodeRemove": _removed,
    "relationRemove": _removed,
    "conceptRemove": _removed,
    "planNodeRefRemove": _ref_removed,
    "timePointAdd": _time_point_added,
    "timeFolderAdd": _time_folder_added,
    "planNodeAdd": _plan_node_added,
    "planNodeRefAdd": _plan_node_ref_added,
    "chapterAdd": _chapter_added,
    "beatAdd": _beat_added,
    "volumeAdd": _volume_added,
    "storyLineAdd": _story_line_added,
    "relationAdd": _relation_added,
    "cardAdd": _card_added,
    "cardCategoryAdd": _card_category_added,
    "materialAdd": _material_added,
    "writingRuleAdd": _writing_rule_added,
    "noteAdd": _note_added,
    "noteFolderAdd": _note_folder_added,
}
"""按 `apply.to` 分：已经搬到后端的那几类会交出来的写法。"""


def application_of(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """这一笔采纳的记录；记不下来是 `None`（同前端：照样记 `adopted`、不带记录，撤回时就是「已经修改，无法撤回」）。"""
    one = RECORDERS.get(str(apply.get("to")))
    return None if one is None else one(apply, before, after, receipt)
