"""Validated request bodies for story-plan write endpoints."""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class RequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StoryLineCreate(RequestBody):
    id: str
    position: int
    title: str
    color: str


class StoryLinePatch(RequestBody):
    title: str | None = None
    color: str | None = None

    @field_validator("title", "color", mode="before")
    @classmethod
    def reject_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("must not be null")
        return value


class StoryLineOrder(RequestBody):
    lineIds: list[str]


class PlanNodeCreate(RequestBody):
    id: str
    lineId: str
    parentId: str | None
    position: int
    title: str
    body: str = ""
    timePointId: str | None = None


class PlanNodePatch(RequestBody):
    title: str | None = None
    body: str | None = None
    timePointId: str | None = None


class PlanNodeOrder(RequestBody):
    parentId: str | None
    nodeIds: list[str]


class NarrativePoint(RequestBody):
    chapterId: str
    beatId: str | None = None


class TextRefCreate(RequestBody):
    id: str
    position: int
    from_: NarrativePoint = Field(alias="from")
    to: NarrativePoint
    timePointId: str | None = None

    def domain_data(self) -> dict[str, Any]:
        data = self.model_dump(by_alias=True)
        return data


class TextRefPatch(RequestBody):
    from_: NarrativePoint | None = Field(default=None, alias="from")
    to: NarrativePoint | None = None
    timePointId: str | None = None

    def domain_data(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True, exclude_unset=True)


class TextRefOrder(RequestBody):
    textRefIds: list[str]
