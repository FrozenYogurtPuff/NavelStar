"""读工具里的故事时间和「此刻之前」（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1 / I3 / I4，作者 11-03「按建议派」）。

- **每一章的故事时间**：和「此刻」同一套推法（计划引用 → 章标注 → 继承 → 顺延，`context_list.StoryTimes`，前端 `currentStoryTime` 同一套），
  一个函数、不另写一份。~~只看章自己的 `timePointId`~~：靠计划节点标时间的书几乎每一章都被当成「初始 / 此刻之前」。推不出来是 `None`，对模型
  说「未标注」（`UNTIMED_TITLE`），~~不说「初始」~~。
- **一章的位置**：（故事时间的先后，书里的先后）。推不出来的章故事时间当最早：顺延从书的开头往后推，推不出来的只会是排在所有标了时间的章
  前面的那几章，或者整本书都没标。
- **在某个位置之前（含就在那儿）**：先比故事时间；一样的再比书里的先后——同一个时间点上排在后面的章（c3 之后、也挂在 t3 上的 c4）算之后。
  位置给了时间、没给章（焦点不在章上）：只比故事时间。说话范例、`lookup_name` 的首次 / 最近一次、`read_open_threads` 不填章号时都照它；
  `read_card` 出场的 before_now / after_now 只看故事时间（「此刻」就是一个时间点，同一个时间点上的出场不算以后的事）。
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from .context_list import _narrative, chapter_story_times
from .projection import point_ranks

UNTIMED_TITLE = "未标注"


@dataclass(frozen=True)
class StoryCut:
    """一个位置：故事时间的先后（`rank`，-1 是最早 / 推不出来）、书里的先后（`order`，焦点不在章上是无穷大：只比时间）。"""

    rank: int
    order: float
    keys: Mapping[str, tuple[int, int]]

    def allows(self, chapter_id: str) -> bool:
        """这一章在这个位置之前（含就在那儿）。书里没有的章不算。"""
        key = self.keys.get(str(chapter_id))
        return key is not None and (key[0], float(key[1])) <= (self.rank, self.order)

    def nearness(self, chapter_id: str) -> tuple[int, int]:
        """排「近的优先」用：越大越近（越晚）。"""
        return self.keys.get(str(chapter_id), (-2, -1))

    def prefix(self, chapter_ids: Iterable[str]) -> int:
        """按给的先后（书序）从头数，连着都在这个位置之前的有几章：账本那种按书序一章一章累起来的，记到这一章为止不会带进以后的事。"""
        count = 0
        for chapter_id in chapter_ids:
            if not self.allows(chapter_id):
                break
            count += 1
        return count


class StoryClock:
    """一本书的每一章的故事时间和位置，量一遍（`chapter_story_times`）。"""

    def __init__(self, work: Mapping[str, Any]) -> None:
        self.ranks = point_ranks(work)
        self.times = chapter_story_times(work)
        _, _, order = _narrative(work)
        self.order = {str(chapter_id): index for chapter_id, index in order.items()}
        self.keys = {chapter_id: (self.rank(time_id), self.order.get(chapter_id, -1)) for chapter_id, time_id in self.times.items()}

    def rank(self, time_id: str | None) -> int:
        return -1 if time_id is None else self.ranks.get(str(time_id), -1)

    def time_of(self, chapter_id: str) -> str | None:
        return self.times.get(str(chapter_id))

    def nearness_key(self, chapter_id: str) -> tuple[int, int]:
        """一章的位置（故事时间的先后，书里的先后），按它排就是故事里的先后。书里没有的章排最前。"""
        return self.keys.get(str(chapter_id), (-1, -1))

    def cut(self, time_id: str | None, chapter_id: str | None = None) -> StoryCut:
        """此刻 `time_id`、作者在 `chapter_id` 那一章（不在章上就不给）。"""
        order = math.inf if chapter_id is None or str(chapter_id) not in self.order else float(self.order[str(chapter_id)])
        return StoryCut(self.rank(time_id), order, self.keys)

    def cut_at_chapter(self, chapter_id: str | None, *, after: bool = False) -> StoryCut:
        """写在 `chapter_id` 那一章（`after`：新的一章接在它后面）：那一章的故事时间、它在书里的位置。`None`（排在全书最前面）：前面一章都没有。"""
        if chapter_id is None or str(chapter_id) not in self.order:
            return StoryCut(-1, -0.5, self.keys)
        order = float(self.order[str(chapter_id)]) + (0.5 if after else 0.0)
        return StoryCut(self.rank(self.time_of(chapter_id)), order, self.keys)


def focus_chapter(focus: Mapping[str, Any] | None) -> str | None:
    """这一轮的焦点是章（或章里的节拍）时，那一章的 id。"""
    if not isinstance(focus, Mapping):
        return None
    if focus.get("kind") == "chapter" and focus.get("id") is not None:
        return str(focus["id"])
    chapter_id = focus.get("chapterId")
    return None if chapter_id is None else str(chapter_id)


__all__ = ["UNTIMED_TITLE", "StoryClock", "StoryCut", "focus_chapter"]
