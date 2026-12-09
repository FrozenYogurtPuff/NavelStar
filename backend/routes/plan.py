"""故事计划的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Query

from ..plan import (
    create_plan_node,
    create_story_line,
    create_text_ref,
    delete_plan_node,
    delete_story_line,
    delete_text_ref,
    move_plan_node,
    reorder_plan_nodes,
    reorder_story_lines,
    reorder_text_refs,
    story_line_delete_impact,
    story_line_fields_impact,
    update_plan_node,
    update_story_line,
    update_text_ref,
)
from ..plan_request_models import (
    PlanNodeCreate,
    PlanNodeMove,
    PlanNodeOrder,
    PlanNodePatch,
    StoryLineCreate,
    StoryLineFieldsBody,
    StoryLineOrder,
    StoryLinePatch,
    TextRefCreate,
    TextRefOrder,
    TextRefPatch,
)
from ..response_models import (
    PlanDeletionResponse,
    RevisionResponse,
    StoryLineDeleteImpact,
    StoryLineFieldsImpact,
    TextRefDeletionResponse,
    TombstonedDeletionResponse,
)
from .common import _base_of, package_selector, skips_history_point, takes_history_point


def register(app: FastAPI) -> None:
    """故事计划：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.post("/story-lines", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_story_line(data: StoryLineCreate, package: str | None = None) -> dict[str, Any]:
        return create_story_line(selected_package(package), data.model_dump())

    @app.patch("/story-lines/{line_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_story_line(
        line_id: str, data: StoryLinePatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_story_line(
            selected_package(package), line_id, data.model_dump(exclude_unset=True, exclude={"base"}), _base_of(data),
        )

    @app.post(
        "/story-lines/{line_id}/fields-impact", response_model=None,
        responses={200: {"model": StoryLineFieldsImpact}},
    )
    @skips_history_point  # 只数字段表一改会清掉什么（POST 是为了带请求体），什么都不写
    def post_story_line_fields_impact(line_id: str, body: StoryLineFieldsBody, package: str | None = None) -> dict[str, Any]:
        """把这条线的节点模板换成 `fields`，会清掉几个节点上的值（只算，不写）。删字段 / 删选项的确认框用（C2 B 步）。"""
        return story_line_fields_impact(selected_package(package), line_id, [field.model_dump() for field in body.fields])

    @app.get("/story-lines/{line_id}/delete-impact", response_model=None, responses={200: {"model": StoryLineDeleteImpact}})
    def get_story_line_delete_impact(line_id: str, package: str | None = None) -> dict[str, int]:
        return story_line_delete_impact(selected_package(package), line_id)

    @app.delete("/story-lines/{line_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    @takes_history_point
    def remove_story_line(line_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_story_line(selected_package(package), line_id, tombstone=bool(tombstone))

    @app.put("/story-lines/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_story_line_order(
        data: StoryLineOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_story_lines(selected_package(package), data.lineIds)

    @app.post("/plan-nodes", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_plan_node(data: PlanNodeCreate, package: str | None = None) -> dict[str, Any]:
        return create_plan_node(selected_package(package), data.model_dump())

    @app.patch("/plan-nodes/{node_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_plan_node(
        node_id: str, data: PlanNodePatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_plan_node(
            selected_package(package), node_id, data.model_dump(exclude_unset=True, exclude={"base"}), _base_of(data),
        )

    @app.delete("/plan-nodes/{node_id}", response_model=None, responses={200: {"model": PlanDeletionResponse}})
    @takes_history_point
    def remove_plan_node(node_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_plan_node(selected_package(package), node_id, tombstone=bool(tombstone))

    @app.post("/plan-nodes/{node_id}/move", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_plan_node_move(
        node_id: str, data: PlanNodeMove, package: str | None = None
    ) -> dict[str, Any]:
        # 换上级、换位置、换线一步完成（大纲里的缩进 / 提级 / 拖动，CONTROL 10-06）。
        return move_plan_node(selected_package(package), node_id, data.lineId, data.parentId, data.afterId)

    @app.put("/story-lines/{line_id}/node-order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_node_order(
        line_id: str, data: PlanNodeOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_plan_nodes(selected_package(package), line_id, data.parentId, data.nodeIds)

    @app.post("/plan-nodes/{node_id}/text-refs", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_text_ref(
        node_id: str, data: TextRefCreate, package: str | None = None
    ) -> dict[str, Any]:
        return create_text_ref(selected_package(package), node_id, data.domain_data())

    @app.patch("/text-refs/{ref_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_text_ref(
        ref_id: str, data: TextRefPatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_text_ref(selected_package(package), ref_id, data.domain_data(), data.base_data())

    @app.delete("/text-refs/{ref_id}", response_model=None, responses={200: {"model": TextRefDeletionResponse}})
    @takes_history_point
    def remove_text_ref(ref_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_text_ref(selected_package(package), ref_id, tombstone=bool(tombstone))

    @app.put("/plan-nodes/{node_id}/text-refs/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_text_ref_order(
        node_id: str, data: TextRefOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_text_refs(selected_package(package), node_id, data.textRefIds)
