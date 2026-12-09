"""时间轴的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse
from pydantic import Field

from ..app_requests import StrictRequest
from ..plan_request_models import BASE_DESCRIPTION
from ..response_models import (
    CardExistenceInvertedRefusal,
    CascadeDeletionResponse,
    DeleteImpact,
    RevisionResponse,
    TimeNodeLocationImpact,
    TombstonedRevisionResponse,
)
from ..timeline import (
    CardExistenceInverted,
    create_time_node,
    delete_time_node,
    dissolve_folder,
    location_impact,
    regroup_folder,
    relocate_time_node,
    time_node_impact,
    update_time_node,
)
from .common import _base_of, package_selector, takes_history_point


class TimeNodeCreate(StrictRequest):
    id: str
    parentId: str | None = None
    position: int = Field(ge=0)
    kind: str
    title: str
    description: str = ""


class TimeNodeBase(StrictRequest):
    title: str | None = None
    description: str | None = None


class TimeNodePatch(StrictRequest):
    title: str | None = None
    description: str | None = None
    base: TimeNodeBase | None = Field(default=None, description=BASE_DESCRIPTION)


class TimeNodeLocation(StrictRequest):
    parentId: str | None
    orderedSiblingIds: list[str]
    # 作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（EXP-BATCH3 单 10 · T6，`GET …/location-impact` / 409 点名的那几张）：会颠倒的没被它
    # 全盖住就 409、书不动。不带 = 一张都没确认（老前端、AI / 替身替作者按的那只手一律不带）。
    confirmInverted: list[str] | None = None


class TimeNodeRegroup(StrictRequest):
    """把解散的分组放回去（H 单，撤回 AI 提议的「解散分组」，`timeline.regroup_folder`）：分组原来在哪一层（`parentId`，null = 最上层）、
    第几个（`position`）、名字、说明，原来里面按先后的那几个（`childIds`）。前端照采纳记录 `timeFolderDissolve` 那几格原样发。"""

    parentId: str | None
    position: int = Field(ge=0)
    title: str
    description: str
    childIds: list[str] = Field(min_length=1)


def register(app: FastAPI) -> None:
    """时间轴：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.post("/time-nodes", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_time_node(body: TimeNodeCreate, package: str | None = None) -> dict[str, int]:
        selected = selected_package(package)
        return create_time_node(
            selected,
            node_id=body.id,
            kind=body.kind,
            parent_id=body.parentId,
            position=body.position,
            title=body.title,
            description=body.description,
        )

    @app.patch("/time-nodes/{node_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_time_node(
        node_id: str, body: TimeNodePatch, package: str | None = None
    ) -> dict[str, int]:
        return update_time_node(
            selected_package(package), node_id, title=body.title, description=body.description, base=_base_of(body),
        )

    # 挪时间点会让设定卡的在场区间颠倒（EXP-BATCH3 单 10 · T6）：会颠倒、作者没确认（`confirmInverted` 没盖住）的，409 `card_existence_inverts`
    # 带那几张卡，书不动；挪之前前端先问 `GET …/location-impact`。
    @app.put(
        "/time-nodes/{node_id}/location", response_model=None,
        responses={200: {"model": RevisionResponse}, 409: {"model": CardExistenceInvertedRefusal}},
    )
    @takes_history_point
    def put_time_node_location(
        node_id: str, body: TimeNodeLocation, package: str | None = None
    ) -> Any:
        try:
            return relocate_time_node(
                selected_package(package),
                node_id,
                parent_id=body.parentId,
                ordered_sibling_ids=body.orderedSiblingIds,
                confirm_inverted=body.confirmInverted,
            )
        except CardExistenceInverted as exc:
            return JSONResponse(status_code=409, content={"error": "card_existence_inverts", "detail": str(exc), "cards": exc.cards})

    # 照这一份最终先后（同 `PUT …/location` 的两格）挪以后，在场区间会颠倒的那几张卡（EXP-BATCH3 单 10 · T6，照 `…/existence-impact` 那一种只问
    # 不写）：前端挪之前问，有就弹确认，作者确认了才带 `confirmInverted` 去挪。`parentId` 不带 = 最上层。
    @app.get(
        "/time-nodes/{node_id}/location-impact", response_model=None,
        responses={200: {"model": TimeNodeLocationImpact}},
    )
    def get_time_node_location_impact(
        node_id: str, orderedSiblingIds: Annotated[list[str], Query()], parentId: str | None = None, package: str | None = None,
    ) -> dict[str, Any]:
        return location_impact(
            selected_package(package), node_id, parent_id=parentId, ordered_sibling_ids=orderedSiblingIds,
        )

    @app.post("/time-nodes/{node_id}/dissolve", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    @takes_history_point
    def post_time_node_dissolve(node_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return dissolve_folder(selected_package(package), node_id, tombstone=bool(tombstone))

    # 解散的反过来（H 单）：一个事务里照原 id、名字、说明、位置把分组建回来，再把原来的孩子按原先后挪回去。时间轴已经不是解散之后那个
    # 样子（id 又被占了、上级不在了、孩子不在那一格连着、先后不一样）就 409 `regroup_mismatch`，一笔都不写。
    @app.post("/time-nodes/{node_id}/regroup", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_time_node_regroup(node_id: str, body: TimeNodeRegroup, package: str | None = None) -> dict[str, int]:
        return regroup_folder(
            selected_package(package), node_id, parent_id=body.parentId, position=body.position,
            title=body.title, description=body.description, child_ids=body.childIds,
        )

    @app.get("/time-nodes/{node_id}/delete-impact", response_model=None, responses={200: {"model": DeleteImpact}})
    def get_time_node_impact(node_id: str, package: str | None = None) -> dict[str, int]:
        return time_node_impact(selected_package(package), node_id)

    @app.delete("/time-nodes/{node_id}", response_model=None, responses={200: {"model": CascadeDeletionResponse}})
    @takes_history_point
    def remove_time_node(node_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_time_node(selected_package(package), node_id, tombstone=bool(tombstone))
