"""读工具里的故事时间和「此刻之前」（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1 / I3 / I4，作者 11-03「按建议派」）。

- **每一章的故事时间**：和「此刻」同一套推法（计划引用 → 章标注 → 继承 → 顺延，`context_list.StoryTimes`，前端 `currentStoryTime` 同一套），
  一个函数、不另写一份。~~只看章自己的 `timePointId`~~：靠计划节点标时间的书几乎每一章都被当成「初始 / 此刻之前」。推不出来是 `None`，对模型
  说「未标注」（`UNTIMED_TITLE`），~~不说「初始」~~。
- **一章的位置**：（故事时间的先后，书里的先后）。推不出来的章故事时间当最早：顺延从书的开头往后推，推不出来的只会是排在所有标了时间的章
  前面的那几章，或者整本书都没标。
- **在某个位置之前（含就在那儿）**：先比故事时间；一样的再比书里的先后——同一个时间点上排在作者所在那一章后面的章（c3 之后、也挂在 t3 上的 c4）
  算之后。位置给了时间、没给章（焦点不在章上）：只比故事时间。
- **此刻空着**（前端没发此刻，或者认不出那个时间点；CONTROL 11-06 定 SPOIL「留下的」①）：不按故事时间截——作者在某一章里，按章的先后截到这一章
  （含）；不在任何一章（世界观页、计划页没选时间点），全书都算、近的（书里靠后的）优先。~~此刻空着当故事开始之前、一章都不算~~。
- 说话范例、`lookup_name` 的首次 / 最近一次、`read_open_threads` 不填章号、`read_card` 出场（读的就是此刻、作者在某一章时；CONTROL 11-06 定
  「留下的」②：同一个时间点上排在作者那一章后面的章也标 after_now，~~出场只看故事时间~~）都照 `StoryCut.allows`。
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from .context_list import _narrative, chapter_story_times
from .projection import point_ranks

UNTIMED_TITLE = "未标注"

# 一个时间点和此刻比（`point_status`）：读设定卡各版、字段变化用（单子 order-be-versions-now，EXP-BATCH10 单 28 · R9）。名字照出场那一样（`before_now` /
# `after_now`），多两种：就在此刻那一刻、此刻空着。
BEFORE_NOW, AT_NOW, AFTER_NOW, NOW_UNSET = "before_now", "now", "after_now", "now_unset"


def known_rank(ranks: Mapping[str, int], time_id: str | None) -> int | None:
    """此刻那一格的先后（`point_ranks`）：空着、或者认不出那个时间点是 `None`（此刻空着，不按故事时间截）。`StoryClock`、`point_status` 共用这一份。"""
    return None if time_id is None or str(time_id) not in ranks else ranks[str(time_id)]


def point_status(ranks: Mapping[str, int], time_id: str | None, now_time_id: str | None) -> str:
    """时间点 `time_id`（`None` = 初始那一份）和此刻 `now_time_id` 比：各版、字段变化挂的都是时间点，不是章，所以只比时间轴上的先后。

    - 初始那一份（故事开始时的描述、最初的字段值）：算此刻之前（`before_now`）——此刻空着也一样，它总在任何一刻之前。
    - 此刻空着（或者认不出那个时间点）：`now_unset`，分不出发生没发生。同 `StoryCut` 此刻空着那一条，不按故事时间截、~~当成故事开始之前~~
      （CONTROL 11-06 定 SPOIL「留下的」①）：那样每一版都成了此刻之后；当成都已经发生，最后一版就会被当成现状。
    - 别的照时间轴先后：早于此刻 `before_now`，就是此刻 `now`，晚于此刻 `after_now`（还没发生，不当现状用）。"""
    if time_id is None:
        return BEFORE_NOW
    now = known_rank(ranks, now_time_id)
    if now is None:
        return NOW_UNSET
    rank = ranks.get(str(time_id), -1)
    return BEFORE_NOW if rank < now else AT_NOW if rank == now else AFTER_NOW


@dataclass(frozen=True)
class StoryCut:
    """一个位置：故事时间的先后（`rank`，-1 是最早 / 推不出来；`None` 是此刻空着，只按书里的先后比）、书里的先后（`order`，焦点不在章上是无穷大）。"""

    rank: int | None
    order: float
    keys: Mapping[str, tuple[int, int]]

    def allows(self, chapter_id: str) -> bool:
        """这一章在这个位置之前（含就在那儿）。书里没有的章不算。"""
        key = self.keys.get(str(chapter_id))
        if key is None:
            return False
        if self.rank is None:
            return float(key[1]) <= self.order
        return (key[0], float(key[1])) <= (self.rank, self.order)

    def nearness(self, chapter_id: str) -> tuple[int, int]:
        """排「近的优先」用：越大越近（越晚）。此刻空着时只看书里的先后。"""
        key = self.keys.get(str(chapter_id), (-2, -1))
        return (0, key[1]) if self.rank is None else key

    def prefix(self, chapter_ids: Iterable[str]) -> int:
        """按给的先后（书序）从头数，连着都在这个位置之前的有几章：账本那种按书序一章一章累起来的，记到这一章为止不会带进以后的事。"""
        count = 0
        for chapter_id in chapter_ids:
            if not self.allows(chapter_id):
                break
            count += 1
        return count

    @property
    def note(self) -> str:
        """对模型说这一回是怎么截的（说话范例的 `cut_note`）。"""
        if self.rank is None:
            if math.isinf(self.order):
                return "此刻空着、作者也不在哪一章：全书都取，书里靠后的在前"
            return "此刻空着：按章的先后，只从作者所在那一章和它前面的章里取，近的在前"
        return "只从此刻之前（含此刻所在那一章）的章里取，近的在前"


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

    def _known_rank(self, time_id: str | None) -> int | None:
        """此刻那一格的先后：空着、或者认不出那个时间点是 `None`（只按书里的先后截）。同 `known_rank`。"""
        return known_rank(self.ranks, time_id)

    def time_of(self, chapter_id: str) -> str | None:
        return self.times.get(str(chapter_id))

    def nearness_key(self, chapter_id: str) -> tuple[int, int]:
        """一章的位置（故事时间的先后，书里的先后），按它排就是故事里的先后。书里没有的章排最前。"""
        return self.keys.get(str(chapter_id), (-1, -1))

    def cut(self, time_id: str | None, chapter_id: str | None = None) -> StoryCut:
        """此刻 `time_id`、作者在 `chapter_id` 那一章（不在章上就不给）。"""
        order = math.inf if chapter_id is None or str(chapter_id) not in self.order else float(self.order[str(chapter_id)])
        return StoryCut(self._known_rank(time_id), order, self.keys)

    def cut_at_chapter(self, chapter_id: str | None, *, after: bool = False) -> StoryCut:
        """写在 `chapter_id` 那一章（`after`：新的一章接在它后面）：那一章的故事时间（推不出来就只按书里的先后）、它在书里的位置。`None`（排在全书
        最前面）：前面一章都没有。"""
        if chapter_id is None or str(chapter_id) not in self.order:
            return StoryCut(None, -0.5, self.keys)
        order = float(self.order[str(chapter_id)]) + (0.5 if after else 0.0)
        return StoryCut(self._known_rank(self.time_of(chapter_id)), order, self.keys)


def focus_chapter(focus: Mapping[str, Any] | None) -> str | None:
    """这一轮的焦点是章（或章里的节拍）时，那一章的 id。"""
    if not isinstance(focus, Mapping):
        return None
    if focus.get("kind") == "chapter" and focus.get("id") is not None:
        return str(focus["id"])
    chapter_id = focus.get("chapterId")
    return None if chapter_id is None else str(chapter_id)


__all__ = [
    "AFTER_NOW", "AT_NOW", "BEFORE_NOW", "NOW_UNSET", "UNTIMED_TITLE", "StoryClock", "StoryCut", "focus_chapter", "known_rank", "point_status",
]
