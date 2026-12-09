"""设定与资料的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse
from pydantic import Field

from ..app_requests import StrictRequest
from ..card_categories import (
    CategoryConflictError,
    FieldValuesWouldDropError,
    create_category,
    delete_category,
    delete_impact,
    fields_impact,
    load_card_categories,
    reorder_categories,
    update_category,
)
from ..cards import (
    CardConstraintError,
    CardKind,
    CardTimePointGoneError,
    card_existence_impact,
    concept_delete_impact,
    create_concept,
    create_relation,
    delete_card,
    delete_card_snapshot,
    set_card_existence,
    update_concept,
    update_relation,
    write_card_field_values,
    write_card_text,
)
from ..materials import create_material, delete_material, reorder_materials, update_material
from ..notes import (
    create_note,
    create_note_folder,
    delete_note,
    delete_note_folder,
    move_note,
    move_note_folder,
    rename_note_folder,
    update_note,
)
from ..plan_request_models import BASE_DESCRIPTION, FieldDefBody, FieldValueBody
from ..response_models import (
    CardCategories,
    CardCategoryCreated,
    CardCategoryDeleted,
    CardCategoryDeleteImpact,
    CardCategoryFieldsImpact,
    CardExistenceImpact,
    CardTextTargetMissing,
    ConceptDeleteImpact,
    ConceptDeletionResponse,
    NoteFolderDeletionResponse,
    RelationDeletionResponse,
    RevisionResponse,
    TombstonedDeletionResponse,
    TombstonedRevisionResponse,
)
from ..writing_rules import create_writing_rule, delete_writing_rule, update_writing_rule
from .common import TitleBase, _base_of, package_selector, skips_history_point, takes_history_point


class WritingRuleCreate(StrictRequest):
    """建一条写作守则。~~启用、时间都由后端记~~：撤回 AI 提议的「删守则」要一样不少地放回（F 单，作者 10-15）——同启用、同建的时间、
    同最后改的时间（守则按建的时间排，记成现在它就跑到最后去了）。所以多三格可选的 `enabled` / `createdAt` / `updatedAt`，**只有撤回
    删守则时前端带**（照 `NoteCreate`）；不给照旧是启用、现在。"""

    text: str
    id: str | None = None
    sourceChangeItemId: str | None = None
    enabled: bool | None = None
    createdAt: str | None = None
    updatedAt: str | None = None
    # 适用范围（作者 10-21 使用意见第 8 条，`rule_scopes`）：text / outline / plan / setting 多选，不给 / 空 = 全部。
    scope: list[str] | None = None


class WritingRuleBase(StrictRequest):
    text: str | None = None
    enabled: bool | None = None
    scope: list[str] | None = None


class WritingRulePatch(StrictRequest):
    """改守则的正文 / 启用。`updatedAt`（F 单）：**只有撤回 AI 提议的「改守则一格」时前端带**，连最后修改时间一起写回去（照 `NotePatch`）；
    不给照旧是现在。"""

    text: str | None = None
    enabled: bool | None = None
    updatedAt: str | None = None
    # 改适用范围：整份替换，空 = 全部（`rule_scopes`）。
    scope: list[str] | None = None
    base: WritingRuleBase | None = Field(default=None, description=BASE_DESCRIPTION + "`updatedAt` 不收底稿。")


class MaterialCreate(StrictRequest):
    id: str
    position: int = Field(ge=0)
    title: str
    useWhen: str = ""
    body: str = ""


class MaterialBase(StrictRequest):
    title: str | None = None
    useWhen: str | None = None
    body: str | None = None


class MaterialPatch(StrictRequest):
    title: str | None = None
    useWhen: str | None = None
    body: str | None = None
    base: MaterialBase | None = Field(default=None, description=BASE_DESCRIPTION)


class MaterialOrder(StrictRequest):
    materialIds: list[str]


class NoteCreate(StrictRequest):
    """笔记：只有 id 和正文（照 `MaterialCreate`）。没有标题（正文第一行就是）、没有位置（按最后修改时间排）、时间由后端记。

    可以直接建在某个文件夹里（`folderId`；不给 = 最外层）。

    ~~时间不能从请求里写~~：撤回 AI 提议的「删笔记」要一样不少地放回（G 单，作者 10-15），连建的时间、最后改的时间——列表按最后修改
    时间排，记成现在它就跳到最前面。所以多两格可选的 `createdAt` / `updatedAt`，**只有撤回删笔记时前端带**；不给照旧是现在。
    """

    id: str
    body: str = ""
    folderId: str | None = None
    createdAt: str | None = None
    updatedAt: str | None = None


class NoteBase(StrictRequest):
    body: str


class NotePatch(StrictRequest):
    """改笔记正文。`updatedAt`（G 单）：**只有撤回 AI 提议的「改正文」时前端带**，连最后修改时间一起写回去——笔记按它排，记成现在它就
    跳到最前面，不是原样。不给照旧是现在。"""

    body: str | None = None
    updatedAt: str | None = None
    base: NoteBase | None = Field(default=None, description=BASE_DESCRIPTION + "`updatedAt` 不收底稿。")


class NoteLocation(StrictRequest):
    """挪一张笔记：放进哪个文件夹。**必填**，`null` 就是挪回最外层（不给和给 `null` 不是一回事，同 `ChapterLocation`）。"""

    folderId: str | None


class NoteFolderCreate(StrictRequest):
    """笔记文件夹：id（前端铸的 ULID）、名字、放在哪个文件夹底下（不给 = 最外层）。没有位置：同一层按名字排。"""

    id: str
    title: str
    parentId: str | None = None


class NoteFolderPatch(StrictRequest):
    """改文件夹只改名字；挪它走 `PUT /note-folders/{id}/location`。"""

    title: str | None = None
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class NoteFolderLocation(StrictRequest):
    """挪一个文件夹：挂到哪个文件夹底下。必填，`null` 就是挪回最外层。"""

    parentId: str | None


# 一格字段值（C2）：任意值是字符串，单选是选项 id 或 null，多选是选项 id 的数组。按卡的分类的字段表校验（`field_templates`）。


class ConceptCreate(StrictRequest):
    id: str
    title: str
    # 分类名；空串 = 未分类（作者 10-06 定的第 4 条）。清单里没有的名字后端自动加进清单。
    type: str
    description: str = ""
    # 最初那一份字段值（字段 id → 值），按 `type` 那个分类的字段表校验；不带 = 一格都没填。
    fieldValues: dict[str, FieldValueBody] | None = None


class ConceptBase(StrictRequest):
    title: str | None = None
    type: str | None = None
    aliases: list[str] | None = None


class ConceptPatch(StrictRequest):
    title: str | None = None
    type: str | None = None
    aliases: list[str] | None = None
    base: ConceptBase | None = Field(default=None, description=BASE_DESCRIPTION)


class RelationCreate(StrictRequest):
    id: str
    aId: str
    bId: str
    # 分类（卡上的小标签，可空）和值（关系线上的字，可空）分开两格（作者 10-06）。
    type: str
    value: str = ""
    directed: bool = False
    description: str = ""
    fieldValues: dict[str, FieldValueBody] | None = None


class RelationBase(StrictRequest):
    aId: str | None = None
    bId: str | None = None
    type: str | None = None
    value: str | None = None
    directed: bool | None = None
    aliases: list[str] | None = None


class RelationPatch(StrictRequest):
    aId: str | None = None
    bId: str | None = None
    type: str | None = None
    value: str | None = None
    directed: bool | None = None
    aliases: list[str] | None = None
    base: RelationBase | None = Field(default=None, description=BASE_DESCRIPTION)


class CardCategoryCreate(StrictRequest):
    kind: Literal["concept", "relation"]
    name: str
    template: str = ""
    description: str | None = None
    fields: list[FieldDefBody] | None = None
    # 照这个 id 建（AI 提议新建分类、撤回删分类时用，作者 10-14 分类工具）；不给后端铸。
    id: str | None = None


class CardCategoryBase(StrictRequest):
    name: str | None = None
    template: str | None = None
    description: str | None = None


class CardCategoryPatch(StrictRequest):
    name: str | None = None
    template: str | None = None
    description: str | None = None
    # 整份换。删掉的字段 / 选项在卡上有值时要带 `dropValues: true`（作者在确认框里点了），不然 409。
    fields: list[FieldDefBody] | None = None
    dropValues: bool | None = None
    base: CardCategoryBase | None = Field(default=None, description=BASE_DESCRIPTION + "字段表不收底稿。")


class CardCategoryFieldsBody(StrictRequest):
    fields: list[FieldDefBody]


class CardFieldValuesBase(StrictRequest):
    values: dict[str, FieldValueBody] = Field(default_factory=dict)
    unset: list[str] = Field(default_factory=list)


class CardFieldValuesBody(StrictRequest):
    """从某一刻起改卡上的几格（C2）：`timePointId` 空 = 最初那一份；`unset` 撤掉那一刻自己的几格（回到接着用前面的值）。"""

    timePointId: str | None = None
    values: dict[str, FieldValueBody]
    unset: list[str] | None = None
    base: CardFieldValuesBase | None = Field(
        default=None,
        description=BASE_DESCRIPTION + "`values` 是那一刻原来有自己那一格的（值可以是空的），`unset` 是那一刻原来没有自己那一格的。",
    )


class CardCategoryOrder(StrictRequest):
    kind: Literal["concept", "relation"]
    ids: list[str]


class CardTextBase(StrictRequest):
    # 写某一刻那一版时 null = 那一刻原来没有自己那一版（和存了一份空的分开）。
    text: str | None


class CardTextBody(StrictRequest):
    timePointId: str | None = None
    text: str
    base: CardTextBase | None = Field(default=None, description=BASE_DESCRIPTION)


class CardExistenceBase(StrictRequest):
    existsFrom: str | None = None
    existsUntil: str | None = None


class CardExistencePatch(StrictRequest):
    existsFrom: str | None = None
    existsUntil: str | None = None
    base: CardExistenceBase | None = Field(default=None, description=BASE_DESCRIPTION)


def register(app: FastAPI) -> None:
    """设定与资料：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.exception_handler(CardConstraintError)
    async def card_constraint_handler(_: Any, exc: CardConstraintError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "constraint_violated", "detail": str(exc)}
        )

    @app.exception_handler(CardTimePointGoneError)
    async def card_time_point_gone_handler(_: Any, exc: CardTimePointGoneError) -> JSONResponse:
        """卡描述要写进的那个时间点书里没有了（EXP-BATCH8 单 26 · R6）：404，error 名跟卡不在的 `not_found` 分开，前端靠它说清是哪一样不在了。"""
        return JSONResponse(status_code=404, content={"error": "time_point_not_found", "detail": str(exc)})

    @app.post("/concepts", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_concept(body: ConceptCreate, package: str | None = None) -> dict[str, int]:
        return create_concept(str(selected_package(package)), body.model_dump())

    @app.patch("/concepts/{concept_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_concept(concept_id: str, body: ConceptPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_concept(str(selected_package(package)), concept_id, changes, _base_of(body))

    @app.delete("/concepts/{concept_id}", response_model=None, responses={200: {"model": ConceptDeletionResponse}})
    @takes_history_point
    def remove_concept(concept_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_card(str(selected_package(package)), "concept", concept_id, tombstone=bool(tombstone))

    @app.get("/concepts/{concept_id}/delete-impact", response_model=None, responses={200: {"model": ConceptDeleteImpact}})
    def get_concept_delete_impact(concept_id: str, package: str | None = None) -> dict[str, int]:
        return concept_delete_impact(str(selected_package(package)), concept_id)

    @app.post("/relations", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_relation(body: RelationCreate, package: str | None = None) -> dict[str, int]:
        return create_relation(str(selected_package(package)), body.model_dump())

    @app.patch("/relations/{relation_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_relation(relation_id: str, body: RelationPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_relation(str(selected_package(package)), relation_id, changes, _base_of(body))

    @app.delete("/relations/{relation_id}", response_model=None, responses={200: {"model": RelationDeletionResponse}})
    @takes_history_point
    def remove_relation(relation_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_card(str(selected_package(package)), "relation", relation_id, tombstone=bool(tombstone))

    @app.exception_handler(CategoryConflictError)
    async def category_conflict_handler(_: Any, exc: CategoryConflictError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "category_exists", "detail": str(exc)})

    @app.get("/card-categories", response_model=None, responses={200: {"model": CardCategories}})
    def get_card_categories(package: str | None = None) -> dict[str, Any]:
        return load_card_categories(str(selected_package(package)))

    @app.exception_handler(FieldValuesWouldDropError)
    async def field_values_would_drop_handler(_: Any, exc: FieldValuesWouldDropError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "field_values_would_drop", "detail": str(exc), "impact": exc.impact}
        )

    @app.post("/card-categories", response_model=None, responses={200: {"model": CardCategoryCreated}})
    @takes_history_point
    def post_card_category(body: CardCategoryCreate, package: str | None = None) -> dict[str, Any]:
        return create_category(
            str(selected_package(package)), body.kind, body.name, body.template, body.description or "",
            [field.model_dump() for field in body.fields or []], category_id=body.id,
        )

    @app.post(
        "/card-categories/{category_id}/fields-impact", response_model=None,
        responses={200: {"model": CardCategoryFieldsImpact}},
    )
    @skips_history_point  # 只数字段表一改会清掉什么（POST 是为了带请求体），什么都不写
    def post_card_category_fields_impact(category_id: str, body: CardCategoryFieldsBody, package: str | None = None) -> dict[str, Any]:
        """把这个分类的字段表换成 `fields`，会清掉几张卡上的值（只算，不写）。删字段 / 删选项的确认框用。"""
        return fields_impact(str(selected_package(package)), category_id, [field.model_dump() for field in body.fields])

    # 先后那一条写在 `/{category_id}` 前面：方法不同（PUT / PATCH）本来就不会认错，写在前面读的人也不用想。
    @app.put("/card-categories/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_card_category_order(body: CardCategoryOrder, package: str | None = None) -> dict[str, int]:
        return reorder_categories(str(selected_package(package)), body.kind, body.ids)

    @app.patch("/card-categories/{category_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_card_category(category_id: str, body: CardCategoryPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_category(str(selected_package(package)), category_id, changes, _base_of(body))

    @app.get(
        "/card-categories/{category_id}/delete-impact", response_model=None,
        responses={200: {"model": CardCategoryDeleteImpact}},
    )
    def get_card_category_delete_impact(category_id: str, package: str | None = None) -> dict[str, Any]:
        """删这个分类会怎样：几张卡会变成未分类，其中几张卡上的几格字段值会一起清掉（只算，不写）。删分类确认框用。"""
        return delete_impact(str(selected_package(package)), category_id)

    @app.delete("/card-categories/{category_id}", response_model=None, responses={200: {"model": CardCategoryDeleted}})
    @takes_history_point
    def remove_card_category(category_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_category(str(selected_package(package)), category_id, tombstone=bool(tombstone))

    @app.put(
        "/cards/{kind}/{card_id}/text", response_model=None,
        responses={200: {"model": RevisionResponse}, 404: {"model": CardTextTargetMissing}},
    )
    @takes_history_point
    def put_card_text(kind: CardKind, card_id: str, body: CardTextBody, package: str | None = None) -> dict[str, int]:
        """写卡描述：`timePointId` 为空写最初那一份，否则整份换掉那个时间点的那一版。卡不在 404 `not_found`；卡在、那个时间点书里已经没有了
        404 `time_point_not_found`（先查卡，两样都不在时说卡不在）；时间点是文件夹 422 `constraint_violated`。"""
        return write_card_text(
            str(selected_package(package)), kind, card_id, time_point_id=body.timePointId, text=body.text, base=_base_of(body),
        )

    @app.put("/cards/{kind}/{card_id}/field-values", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_card_field_values(kind: CardKind, card_id: str, body: CardFieldValuesBody, package: str | None = None) -> dict[str, int]:
        return write_card_field_values(
            str(selected_package(package)), kind, card_id, time_point_id=body.timePointId, values=dict(body.values),
            unset=list(body.unset or []), base=None if body.base is None else body.base.model_dump(),
        )

    @app.delete("/cards/{kind}/{card_id}/snapshots/{time_point_id}", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    @takes_history_point
    def remove_card_snapshot(kind: CardKind, card_id: str, time_point_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_card_snapshot(str(selected_package(package)), kind, card_id, time_point_id, tombstone=bool(tombstone))

    @app.get("/cards/{kind}/{card_id}/existence-impact", response_model=None, responses={200: {"model": CardExistenceImpact}})
    def get_card_existence_impact(kind: CardKind, card_id: str, exists_from: str | None = None, exists_until: str | None = None, package: str | None = None) -> dict[str, int]:
        return card_existence_impact(str(selected_package(package)), kind, card_id, exists_from, exists_until)

    @app.patch("/cards/{kind}/{card_id}/existence", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_card_existence(kind: CardKind, card_id: str, body: CardExistencePatch, package: str | None = None) -> dict[str, int]:
        return set_card_existence(
            str(selected_package(package)), kind, card_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.post("/writing-rules", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_writing_rule(body: WritingRuleCreate, package: str | None = None) -> dict[str, int]:
        return create_writing_rule(
            str(selected_package(package)), body.text, body.id, body.sourceChangeItemId,
            enabled=body.enabled, created_at=body.createdAt, updated_at=body.updatedAt, scope=body.scope,
        )

    @app.patch("/writing-rules/{rule_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_writing_rule(rule_id: str, body: WritingRulePatch, package: str | None = None) -> dict[str, int]:
        return update_writing_rule(
            str(selected_package(package)), rule_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/writing-rules/{rule_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    @takes_history_point
    def remove_writing_rule(rule_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_writing_rule(str(selected_package(package)), rule_id, tombstone=bool(tombstone))

    @app.post("/materials", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_material(body: MaterialCreate, package: str | None = None) -> dict[str, int]:
        return create_material(str(selected_package(package)), body.model_dump())

    @app.patch("/materials/{material_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_material(material_id: str, body: MaterialPatch, package: str | None = None) -> dict[str, int]:
        return update_material(
            str(selected_package(package)), material_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/materials/{material_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    @takes_history_point
    def remove_material(material_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_material(str(selected_package(package)), material_id, tombstone=bool(tombstone))

    @app.put("/materials/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_material_order(body: MaterialOrder, package: str | None = None) -> dict[str, int]:
        return reorder_materials(str(selected_package(package)), body.materialIds)

    # 笔记（照上面参考资料那三条；没有排序接口——按最后修改时间排，不手排）。
    @app.post("/notes", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_note(body: NoteCreate, package: str | None = None) -> dict[str, int]:
        return create_note(str(selected_package(package)), body.model_dump())

    @app.patch("/notes/{note_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_note(note_id: str, body: NotePatch, package: str | None = None) -> dict[str, int]:
        return update_note(str(selected_package(package)), note_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body))

    @app.delete("/notes/{note_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    @takes_history_point
    def remove_note(note_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_note(str(selected_package(package)), note_id, tombstone=bool(tombstone))

    # 挪一张笔记（照 `PUT /chapters/{id}/location`：挪和改分开——挪不算改了它，`updatedAt` 不动）。
    @app.put("/notes/{note_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_note_location(note_id: str, body: NoteLocation, package: str | None = None) -> dict[str, int]:
        return move_note(str(selected_package(package)), note_id, body.folderId)

    # 笔记文件夹：建、改名、挪（照时间轴文件夹，只是没有位置）、删（连里面的一起删，里面有东西先存一份）。
    @app.post("/note-folders", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_note_folder(body: NoteFolderCreate, package: str | None = None) -> dict[str, int]:
        return create_note_folder(str(selected_package(package)), body.model_dump())

    @app.patch("/note-folders/{folder_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_note_folder(folder_id: str, body: NoteFolderPatch, package: str | None = None) -> dict[str, int]:
        return rename_note_folder(
            str(selected_package(package)), folder_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.put("/note-folders/{folder_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_note_folder_location(folder_id: str, body: NoteFolderLocation, package: str | None = None) -> dict[str, int]:
        return move_note_folder(str(selected_package(package)), folder_id, body.parentId)

    @app.delete("/note-folders/{folder_id}", response_model=None, responses={200: {"model": NoteFolderDeletionResponse}})
    @takes_history_point
    def remove_note_folder(folder_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_note_folder(str(selected_package(package)), folder_id, tombstone=bool(tombstone))
