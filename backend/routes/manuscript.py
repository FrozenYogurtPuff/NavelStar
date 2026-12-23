"""正文结构的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import FastAPI, Query
from pydantic import Field

from .. import manuscript as _manuscript
from ..app_requests import StrictRequest
from ..manuscript import (
    chapter_delete_impact,
    create_chapter,
    create_volume,
    delete_chapter,
    delete_volume,
    relocate_chapter,
    reorder_volumes,
    update_chapter,
    update_volume,
)
from ..manuscript_structure import (
    merge_beats,
    merge_chapters,
    split_beat,
    split_chapter,
    split_into_next,
)
from ..plan_request_models import BASE_DESCRIPTION
from ..response_models import (
    BeatDeletionResponse,
    BeatStructureChange,
    ChapterCascadeDeletionResponse,
    ChapterDeleteImpact,
    ChapterSplitIntoNextChange,
    ChapterStructureChange,
    NoNextChapter,
    RevisionResponse,
    TombstonedRevisionResponse,
)
from .common import TitleBase, _base_of, package_selector, takes_history_point


class TextBase(StrictRequest):
    text: str


class OutlineBody(StrictRequest):
    """`PUT /chapters/{id}/outline`、`PUT /volumes/{id}/outline`：整格换掉章纲 / 卷纲。"""

    text: str
    base: TextBase | None = Field(default=None, description=BASE_DESCRIPTION)


class ChapterSplitBody(StrictRequest):
    """拆分内容独立成章。`offset` 只能落在两段之间（前一个字是换行），否则 422 `not_paragraph_start`。拆在一个节拍中间：带了 `newBeatId`
    就把那一拍拆成两段（上半留原名，下半「{原名}（续）」用这个 id、跟着去新章）；没带 422 `beat_crosses_offset`（AI 提议拆章那一路不带）。"""

    newChapterId: str
    offset: int
    newTitle: str
    newBeatId: str | None = None


class ChapterSplitIntoNextBody(StrictRequest):
    """拆分内容并入下一章（作者 11-12 拆章重做）：`offset` 之后的正文挪到全书顺序的下一章开头。`offset`、`newBeatId` 的规矩同
    `ChapterSplitBody`。"""

    offset: int
    newBeatId: str | None = None


class ChapterMergeBody(StrictRequest):
    chapterIds: list[str]
    keepChapterId: str


class BeatSplitBody(StrictRequest):
    newBeatId: str
    offset: int
    newTitle: str


class BeatMergeBody(StrictRequest):
    beatIds: list[str]
    keepBeatId: str


class ChapterCreate(StrictRequest):
    id: str
    volumeId: str | None = None
    position: int = Field(ge=0)
    title: str
    text: str | None = None
    outline: str | None = None


class VolumeCreate(StrictRequest):
    id: str
    position: int = Field(ge=0)
    title: str


class VolumePatch(StrictRequest):
    title: str
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class VolumeOrder(StrictRequest):
    volumeIds: list[str]


class ChapterPatch(StrictRequest):
    title: str | None = None
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class ChapterStatusItem(StrictRequest):
    chapterId: str
    status: Literal["draft", "final", "published"]


class ChapterStatuses(StrictRequest):
    """`PUT /chapters/status`：几章各改成哪一档（草稿 / 定稿 / 已发布，CHAPTERSTATE）。"""

    statuses: list[ChapterStatusItem] = Field(min_length=1, max_length=10000)


class BeatBody(StrictRequest):
    id: str
    position: int
    title: str
    range: dict[str, int] | None = None
    color: str = "#64748b"
    tailFollowing: bool = False


class BeatBase(StrictRequest):
    """节拍改之前的名字 / 颜色 / 末尾跟着；范围不收底稿（整组那几笔归第 5 批）。"""

    title: str | None = None
    color: str | None = None
    tailFollowing: bool | None = None


class BeatPatch(StrictRequest):
    title: str | None = None
    range: dict[str, int] | None = None
    color: str | None = None
    tailFollowing: bool | None = None
    base: BeatBase | None = Field(default=None, description=BASE_DESCRIPTION)


class BeatOrder(StrictRequest):
    beatIds: list[str]


class BeatRangeUpdate(StrictRequest):
    beatId: str
    range: dict[str, int] | None = None


class BeatRanges(StrictRequest):
    ranges: list[BeatRangeUpdate]


class ChapterTextBody(StrictRequest):
    """`PUT /chapters/{chapter_id}/text`：存一章正文；`beatRanges` 可选（BEATUNDO，order-be-text-with-ranges）。"""

    text: str
    beatRanges: list[BeatRangeUpdate] | None = Field(
        default=None,
        description="这一章全部节拍按新正文的范围（每一项同 PUT /chapters/{chapter_id}/beat-ranges 的 ranges 那一项）。带了就和正文在同一个写事务里"
                    "写完；按新正文核，越界、重叠、不是恰好这一章的那几个节拍 → 422 invalid_beat_ranges，正文、范围都不动。不带只写正文（照旧）。",
    )
    base: TextBase | None = Field(default=None, description=BASE_DESCRIPTION + "范围不进底稿。")


class ChapterLocation(StrictRequest):
    volumeId: str | None
    orderedSiblingIds: list[str]


def register(app: FastAPI) -> None:
    """正文结构：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.post("/volumes", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_volume(body: VolumeCreate, package: str | None = None) -> dict[str, int]:
        return create_volume(str(selected_package(package)), body.model_dump())

    @app.patch("/volumes/{volume_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_volume(volume_id: str, body: VolumePatch, package: str | None = None) -> dict[str, int]:
        return update_volume(str(selected_package(package)), volume_id, body.title, _base_of(body))

    @app.put("/volumes/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_volume_order(body: VolumeOrder, package: str | None = None) -> dict[str, int]:
        return reorder_volumes(str(selected_package(package)), body.volumeIds)

    # `merge=1`：连卷里的章一起交给相邻那一卷（侧栏卷上那颗 ×，作者 09-30）；不带就只删空卷（采纳 AI「删卷」那条路）。
    # 单 31 第一步 ①：作者从界面删的每一样都能带 `?tombstone=1`（墓碑记在协作库，拿回走 `POST /tombstones/{id}/restore`，时间线上一条删除）。
    @app.delete("/volumes/{volume_id}", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    @takes_history_point
    def remove_volume(
        volume_id: str,
        package: str | None = None,
        merge: int = Query(0, ge=0, le=1),
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return delete_volume(str(selected_package(package)), volume_id, merge_chapters=bool(merge), tombstone=bool(tombstone))

    @app.post("/chapters", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_chapter(body: ChapterCreate, package: str | None = None) -> dict[str, int]:
        return create_chapter(str(selected_package(package)), body.model_dump())

    @app.post("/chapters/merge", response_model=None, responses={200: {"model": ChapterStructureChange}})
    @takes_history_point
    def post_chapter_merge(body: ChapterMergeBody, package: str | None = None) -> dict[str, Any]:
        return merge_chapters(str(selected_package(package)), body.chapterIds, body.keepChapterId)

    @app.post("/chapters/{chapter_id}/split", response_model=None, responses={200: {"model": ChapterStructureChange}})
    @takes_history_point
    def post_chapter_split(chapter_id: str, body: ChapterSplitBody, package: str | None = None) -> dict[str, Any]:
        """拆分内容独立成章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplit`）。只拆在两段之间；拆在节拍中间时带了
        `newBeatId` 就把那一拍拆成两段。撤销把回包的 `before` / `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplit`）。"""
        return split_chapter(
            str(selected_package(package)), chapter_id, body.offset, body.newChapterId, body.newTitle, body.newBeatId,
        )

    @app.post(
        "/chapters/{chapter_id}/split-into-next", response_model=None,
        responses={200: {"model": ChapterSplitIntoNextChange}, 409: {"model": NoNextChapter}},
    )
    @takes_history_point
    def post_chapter_split_into_next(chapter_id: str, body: ChapterSplitIntoNextBody, package: str | None = None) -> dict[str, Any]:
        """拆分内容并入下一章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplitIntoNext`）：`offset` 之后的正文挪到全书顺序的
        下一章开头（可以是下一卷第一章），两章正文、节拍、对应正文一个事务改完。全书最后一章 409 `no_next_chapter`。撤销把回包的 `before` /
        `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。"""
        return split_into_next(str(selected_package(package)), chapter_id, body.offset, body.newBeatId)

    @app.post("/beats/merge", response_model=None, responses={200: {"model": BeatStructureChange}})
    @takes_history_point
    def post_beat_merge(body: BeatMergeBody, package: str | None = None) -> dict[str, Any]:
        return merge_beats(str(selected_package(package)), body.beatIds, body.keepBeatId)

    @app.post("/beats/{beat_id}/split", response_model=None, responses={200: {"model": BeatStructureChange}})
    @takes_history_point
    def post_beat_split(beat_id: str, body: BeatSplitBody, package: str | None = None) -> dict[str, Any]:
        return split_beat(str(selected_package(package)), beat_id, body.offset, body.newBeatId, body.newTitle)

    @app.get("/chapters/{chapter_id}/delete-impact", response_model=None, responses={200: {"model": ChapterDeleteImpact}})
    def get_chapter_delete_impact(chapter_id: str, package: str | None = None) -> dict[str, int]:
        return chapter_delete_impact(selected_package(package), chapter_id)

    @app.delete("/chapters/{chapter_id}", response_model=None, responses={200: {"model": ChapterCascadeDeletionResponse}})
    @takes_history_point
    def remove_chapter(
        chapter_id: str,
        package: str | None = None,
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return delete_chapter(str(selected_package(package)), chapter_id, tombstone=bool(tombstone))

    @app.patch("/chapters/{chapter_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_chapter(chapter_id: str, body: ChapterPatch, package: str | None = None) -> dict[str, Any]:
        return update_chapter(
            str(selected_package(package)), chapter_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.put("/chapters/status", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_chapter_statuses(body: ChapterStatuses, package: str | None = None) -> dict[str, Any]:
        """章节状态（CHAPTERSTATE）：章树右键、正文抬头改的那一档，几章一起改是一笔。只是一个标记，不锁正文；有一章不在 404、一章都不写。
        AI 和外面接进来的工具没有改它的路（读得到：章列表里带着）。"""
        return _manuscript.set_chapter_statuses(str(selected_package(package)), [item.model_dump() for item in body.statuses])

    @app.put("/chapters/{chapter_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_chapter_location(chapter_id: str, body: ChapterLocation, package: str | None = None) -> dict[str, int]:
        return relocate_chapter(str(selected_package(package)), chapter_id, volume_id=body.volumeId, ordered_sibling_ids=body.orderedSiblingIds)

    # 422 不另声明模型：声明了 FastAPI 就不再给这条记参数校验那一种 422（HTTPValidationError），可那一种照样会回。invalid_beat_ranges 那一种写在
    # `ChapterTextBody.beatRanges` 的说明和合同 `contracts/text-with-ranges.json` 里。
    @app.put("/chapters/{chapter_id}/text", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_chapter_text(
        chapter_id: str, body: ChapterTextBody, package: str | None = None
    ) -> dict[str, Any]:
        ranges = None if body.beatRanges is None else [item.model_dump() for item in body.beatRanges]
        return _manuscript.save_chapter_text(str(selected_package(package)), chapter_id, body.text, ranges, _base_of(body))

    @app.put("/volumes/{volume_id}/outline", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_volume_outline(
        volume_id: str, body: OutlineBody, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.save_outline(str(selected_package(package)), "volume", volume_id, body.text, _base_of(body))

    @app.put("/chapters/{chapter_id}/outline", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_chapter_outline(
        chapter_id: str, body: OutlineBody, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.save_outline(str(selected_package(package)), "chapter", chapter_id, body.text, _base_of(body))

    @app.post("/chapters/{chapter_id}/beats", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def post_beat(chapter_id: str, body: BeatBody, package: str | None = None) -> dict[str, Any]:
        return _manuscript.create_beat(
            str(selected_package(package)), chapter_id, body.model_dump()
        )

    @app.patch("/beats/{beat_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_beat(beat_id: str, body: BeatPatch, package: str | None = None) -> dict[str, Any]:
        return _manuscript.update_beat(
            str(selected_package(package)), beat_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/beats/{beat_id}", response_model=None, responses={200: {"model": BeatDeletionResponse}})
    @takes_history_point
    def remove_beat(
        beat_id: str,
        package: str | None = None,
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return _manuscript.delete_beat(str(selected_package(package)), beat_id, tombstone=bool(tombstone))

    @app.put("/chapters/{chapter_id}/beats/order", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_beat_order(
        chapter_id: str, body: BeatOrder, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.reorder_beats(str(selected_package(package)), chapter_id, body.beatIds)

    @app.put("/chapters/{chapter_id}/beat-ranges", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def put_beat_ranges(
        chapter_id: str, body: BeatRanges, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.update_beat_ranges(
            str(selected_package(package)),
            chapter_id,
            [item.model_dump() for item in body.ranges],
        )
