"""Validated request bodies for story-plan write endpoints."""
from __future__ import annotations

from typing import Any

from pydantic import Field, field_validator

from .app_requests import StrictRequest


class StoryLineCreate(StrictRequest):
    id: str
    position: int
    title: str
    color: str


class StoryLinePatch(StrictRequest):
    title: str | None = None
    color: str | None = None

    @field_validator("title", "color", mode="before")
    @classmethod
    def reject_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("must not be null")
        return value


class StoryLineOrder(StrictRequest):
    lineIds: list[str]


class PlanNodeCreate(StrictRequest):
    id: str
    lineId: str
    parentId: str | None
    position: int
    title: str
    body: str = ""
    timePointId: str | None = None


class PlanNodePatch(StrictRequest):
    title: str | None = None
    body: str | None = None
    timePointId: str | None = None


class PlanNodeOrder(StrictRequest):
    parentId: str | None
    nodeIds: list[str]


class PlanNodeMove(StrictRequest):
    """`POST /plan-nodes/{id}/move`：挪到哪条线、哪个上级底下（null = 顶层）、排在哪个兄弟后面（null = 排第一个）。

    三格都得给——`parentId` / `afterId` 是「可以是 null」，不是「可以不给」（fe 照这个形状写，CONTROL 10-06）。
    """

    lineId: str
    parentId: str | None
    afterId: str | None


class NarrativePoint(StrictRequest):
    chapterId: str
    beatId: str | None = None


class TextRefCreate(StrictRequest):
    id: str
    position: int
    from_: NarrativePoint = Field(alias="from")
    to: NarrativePoint
    timePointId: str | None = None

    def domain_data(self) -> dict[str, Any]:
        data = self.model_dump(by_alias=True)
        return data


class TextRefPatch(StrictRequest):
    from_: NarrativePoint | None = Field(default=None, alias="from")
    to: NarrativePoint | None = None
    timePointId: str | None = None

    def domain_data(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True, exclude_unset=True)


class TextRefOrder(StrictRequest):
    textRefIds: list[str]
