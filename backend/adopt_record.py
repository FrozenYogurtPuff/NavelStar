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


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "chapterRemove": _removed,
    "beatRemove": _removed,
    "timePointRemove": _removed,
    "planNodeRemove": _removed,
    "relationRemove": _removed,
    "conceptRemove": _removed,
    "planNodeRefRemove": _ref_removed,
}
"""按 `apply.to` 分：已经搬到后端的那几类会交出来的写法。"""


def application_of(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """这一笔采纳的记录；记不下来是 `None`（同前端：照样记 `adopted`、不带记录，撤回时就是「已经修改，无法撤回」）。"""
    one = RECORDERS.get(str(apply.get("to")))
    return None if one is None else one(apply, before, after, receipt)
