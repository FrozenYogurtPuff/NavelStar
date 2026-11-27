"""作者在卡上点「应用」之前确认过的那两样（第 5 批，单子 order-adopt-b5，CONTROL 11-27 定 ②）：

- `inverted`：挪时间点会让哪几张设定卡 / 关系卡的在场区间颠倒，作者确认过的那几张的 id（前端先问 `GET /time-nodes/{id}/location-impact`、弹框，确认了带来）；
- `drop_values`：换故事线节点模板 / 分类字段表会清掉作者填的值，作者认了清（前端先问 `fields-impact`、弹框）。

`POST /change-items/adopt` 的 `seen` 那一格里带（`AdoptSeen.confirmInverted` / `dropValues`）；AI、替身那两路不带——一律是空的那一份，会颠倒 / 会清值就写不下去，
回 `needs_author`（`adopt.needs_author_why` 那一句）。

写的那一步照**这一刻的书**再算一遍：会颠倒 / 会清值、又没被确认盖住，抛 `NeedsConfirm`，一个字不写（同 `base_check.BaseChanged` 的规矩：作者那一路回 `stale`，
卡上照旧再问一次；AI、替身回 `needs_author`）。
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class Confirmed:
    """作者这一下确认过的。缺省是什么都没确认（AI、替身那两路）。"""

    inverted: frozenset[str] = field(default_factory=frozenset)
    drop_values: bool = False


NOTHING = Confirmed()


def confirmed_of(seen: Mapping[str, Any] | None) -> Confirmed:
    """`AdoptSeen` 那一格（已经过 pydantic 校验的 dict）→ `Confirmed`。没给就是什么都没确认。"""
    if not seen:
        return NOTHING
    raw = seen.get("confirmInverted")
    inverted = frozenset(str(one) for one in raw) if isinstance(raw, list) else frozenset()
    return Confirmed(inverted=inverted, drop_values=seen.get("dropValues") is True)


class NeedsConfirm(Exception):
    """这一笔要作者确认、而确认没盖住（会颠倒的卡多了 / 会清值而没认）：一个字没写。"""
