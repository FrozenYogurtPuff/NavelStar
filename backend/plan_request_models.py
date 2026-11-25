"""Validated request bodies for story-plan write endpoints."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, field_validator

from .app_requests import StrictRequest

FieldValueBody = str | list[str] | None
"""一格字段值（C2）：任意值是字符串，单选是选项 id 或 null，多选是选项 id 的数组。"""


class FieldOptionBody(StrictRequest):
    id: str
    label: str


class FieldDefBody(StrictRequest):
    """模板里的一个字段（C2）：id 前端发（ULID），值按它存；任意值字段 `options` 给空表。别的规矩（名字不空不重、选项文字不重）在
    `field_templates.normalize_template` 里判，不合 422。设定卡分类、故事线的节点模板共用。"""

    id: str
    name: str
    type: Literal["text", "single", "multi"]
    options: list[FieldOptionBody]


class StoryLineCreate(StrictRequest):
    id: str
    position: int
    title: str
    color: str
    # 作用描述、节点模板（C2 B 步）：采纳「新建故事线」时提议里套好的一笔写进来；作者在左栏新建是空的。
    description: str = ""
    fields: list[FieldDefBody] = Field(default=[])


BASE_DESCRIPTION = (
    "这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份"
    "（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。"
)


class StoryLineBase(StrictRequest):
    title: str | None = None
    color: str | None = None
    description: str | None = None


class StoryLinePatch(StrictRequest):
    title: str | None = None
    color: str | None = None
    description: str | None = None
    # 节点模板整份换（C2 B 步）。删掉的字段 / 选项在节点上有值时要带 `dropValues: true`（作者在确认框里点了），不然 409。
    fields: list[FieldDefBody] | None = None
    dropValues: bool | None = None
    base: StoryLineBase | None = Field(default=None, description=BASE_DESCRIPTION)

    @field_validator("title", "color", "description", "fields", mode="before")
    @classmethod
    def reject_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("must not be null")
        return value


class StoryLineFieldsBody(StrictRequest):
    fields: list[FieldDefBody]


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
    # 字段值（C2 B 步）：字段 id → 值，按那条线的模板校验；空的格子不存。
    fieldValues: dict[str, FieldValueBody] = Field(default={})


class PlanNodeBase(StrictRequest):
    title: str | None = None
    body: str | None = None
    timePointId: str | None = None
    # 字段 id → 改之前的值（没有那一格给 null）。
    fieldValues: dict[str, FieldValueBody] | None = None


class PlanNodePatch(StrictRequest):
    title: str | None = None
    body: str | None = None
    timePointId: str | None = None
    # 只改给了的那几格（C2 B 步）：空值 = 清掉那一格，没给的格子原样。
    fieldValues: dict[str, FieldValueBody] | None = None
    base: PlanNodeBase | None = Field(default=None, description=BASE_DESCRIPTION)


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


class TextRefBase(StrictRequest):
    from_: NarrativePoint | None = Field(default=None, alias="from")
    to: NarrativePoint | None = None
    timePointId: str | None = None


class TextRefPatch(StrictRequest):
    from_: NarrativePoint | None = Field(default=None, alias="from")
    to: NarrativePoint | None = None
    timePointId: str | None = None
    base: TextRefBase | None = Field(default=None, description=BASE_DESCRIPTION)

    def domain_data(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True, exclude_unset=True, exclude={"base"})

    def base_data(self) -> dict[str, Any] | None:
        return None if self.base is None else self.base.model_dump(by_alias=True, exclude_unset=True)


class TextRefOrder(StrictRequest):
    textRefIds: list[str]
