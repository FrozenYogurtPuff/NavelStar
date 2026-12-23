"""`GET /work` against the shape the browser actually consumes."""
from __future__ import annotations

from pathlib import Path

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.response_models import Work
from backend.storage import connect, create_package, load_work, sample_seed

from .conftest import work_keys_from_types_ts

# `revision` rides along with every read (design 3.2) and is the one field the
# aggregate carries beyond `types.ts`. See
# `research/dto-vs-types-ts.md` for the deltas the front end owes this DTO.
EXTRA_OVER_TYPES_TS = {"revision"}

CHAPTER_FIELDS = {
    "id", "volumeId", "position", "title", "wordCount", "version",
    "timePointId", "beats", "text", "outline", "status",
}
BEAT_FIELDS = {"id", "position", "title", "range", "color", "tailFollowing"}
TIME_NODE_FIELDS = {"id", "parentId", "position", "kind", "title", "description"}
PLAN_NODE_FIELDS = {
    "id", "lineId", "parentId", "position", "title", "body", "textRefs", "timePointId", "fieldValues",
}
TEXT_REF_FIELDS = {"id", "position", "from", "to", "timePointId"}
VOLUME_FIELDS = {"id", "position", "title", "outline"}
LINE_FIELDS = {"id", "position", "title", "color", "description", "fields"}
MATERIAL_FIELDS = {"id", "position", "title", "useWhen", "body"}
NOTE_FIELDS = {"id", "body", "createdAt", "updatedAt", "folderId"}
NOTE_FOLDER_FIELDS = {"id", "parentId", "title"}
# 整理器的进度（`GET /organizer/status`，暂停 / 继续 / 全部重建也回这一份）。
ORGANIZER_STATUS_KEYS = {
    "modelConfigured", "modelStatus", "paused", "running", "blocked", "retryInSeconds", "reason",
    "chapters", "done", "stale", "pending", "failed", "empty", "progress", "current", "pendingChars", "lastError",
    # 第 2b 步：账记到第几章、地图做了几段。
    "threads", "map",
}


def test_top_level_shape_tracks_types_ts(seeded: Path) -> None:
    payload = TestClient(create_app(seeded)).get("/work").json()
    assert set(payload) == work_keys_from_types_ts() | EXTRA_OVER_TYPES_TS


def test_every_row_carries_every_field(seeded: Path) -> None:
    """Field-by-field, on real rows.

    With an empty seed each of these loops is vacuously true, which is exactly
    how a contract test can pass while checking nothing.
    """
    payload = TestClient(create_app(seeded)).get("/work").json()
    assert payload["chapters"] and payload["timeNodes"] and payload["nodes"]

    for volume in payload["volumes"]:
        assert set(volume) == VOLUME_FIELDS
    seen_beats = 0
    for chapter in payload["chapters"]:
        assert set(chapter) == CHAPTER_FIELDS
        assert isinstance(chapter["wordCount"], int)
        for beat in chapter["beats"]:
            assert set(beat) == BEAT_FIELDS
            assert beat["range"] is None or set(beat["range"]) == {"start", "end"}
            seen_beats += 1
    assert seen_beats == 6

    for node in payload["timeNodes"]:
        assert set(node) == TIME_NODE_FIELDS
        assert node["kind"] in {"point", "folder"}
    for line in payload["lines"]:
        assert set(line) == LINE_FIELDS
    seen_refs = 0
    for node in payload["nodes"]:
        assert set(node) == PLAN_NODE_FIELDS
        for ref in node["textRefs"]:
            assert set(ref) == TEXT_REF_FIELDS
            assert set(ref["from"]) == {"chapterId", "beatId"}
            assert set(ref["to"]) == {"chapterId", "beatId"}
            seen_refs += 1
    assert seen_refs == 11
    for material in payload["materials"]:
        assert set(material) == MATERIAL_FIELDS


def test_every_note_carries_every_field(seeded: Path) -> None:
    """样例书里没有笔记——先建一张，不然这一格是空转（同上面那一条的道理）。"""
    client = TestClient(create_app(seeded))
    assert client.post("/notes", json={"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "body": "第一行\n第二行"}).status_code == 200
    notes = client.get("/work").json()["notes"]
    assert len(notes) == 1
    assert set(notes[0]) == NOTE_FIELDS


def test_every_note_folder_carries_every_field(seeded: Path) -> None:
    """同上：样例书里没有笔记文件夹，先建一个套一个、再放一张笔记进去，不然这几格是空转。"""
    client = TestClient(create_app(seeded))
    outer, inner, note = "01ARZ3NDEKTSV4RRFFQ69G5F01", "01ARZ3NDEKTSV4RRFFQ69G5F02", "01ARZ3NDEKTSV4RRFFQ69G5FN1"
    assert client.post("/note-folders", json={"id": outer, "title": "外"}).status_code == 200
    assert client.post("/note-folders", json={"id": inner, "title": "内", "parentId": outer}).status_code == 200
    assert client.post("/notes", json={"id": note, "folderId": inner}).status_code == 200
    payload = client.get("/work").json()
    assert len(payload["noteFolders"]) == 2
    for folder in payload["noteFolders"]:
        assert set(folder) == NOTE_FOLDER_FIELDS
    assert [folder["parentId"] for folder in payload["noteFolders"]] == [None, outer]
    assert payload["notes"][0]["folderId"] == inner


def test_author_visible_work_does_not_expose_model_only_chapter_summary(seeded: Path) -> None:
    # 书走启动参数：`?package=` 只收作品文件夹里的书和开着的那一本（EXP-BATCH46 第 5 条），`seeded` 在临时目录里。
    response = TestClient(create_app(seeded)).get("/work")
    assert response.status_code == 200
    chapter = response.json()["chapters"][0]
    assert "chapter_summary" not in chapter
    assert "summary_of_version" not in chapter


def test_revision_is_served_with_every_read(seeded: Path) -> None:
    payload = TestClient(create_app(seeded)).get("/work").json()
    assert payload["revision"] == 0
    assert load_work(seeded)["revision"] == 0


def _two_volume_package(root: Path, first_id: str, second_id: str) -> Path:
    """A package whose volume ids sort the opposite way to their positions."""
    package = root / "order.navelstar"
    create_package(
        package,
        {
            "title": "排序",
            "volumes": [
                {"id": first_id, "position": 0, "title": "卷一"},
                {"id": second_id, "position": 1, "title": "卷二"},
            ],
            "chapters": [
                {"id": "ch-a", "volumeId": first_id, "position": 0, "title": "第一章"},
                {"id": "ch-b", "volumeId": first_id, "position": 1, "title": "第二章"},
                {"id": "ch-c", "volumeId": second_id, "position": 0, "title": "第三章"},
            ],
        },
    )
    return package


def test_chapters_follow_volume_position_not_volume_id(tmp_path: Path) -> None:
    """Ids are front-end-generated ULIDs (design 3.1).

    Ordering chapters by `volume_id` happens to work while ids are `v1`/`v2`
    and scrambles the book the moment they are not.
    """
    package = _two_volume_package(tmp_path, "01JZZZ", "01JAAA")
    chapters = [chapter["id"] for chapter in load_work(package)["chapters"]]
    assert chapters == ["ch-a", "ch-b", "ch-c"]


def test_volume_less_chapters_come_last(tmp_path: Path) -> None:
    """Matches `buildNarrativeOrder` (`frontend/src/model.ts:141`)."""
    package = tmp_path / "loose.navelstar"
    create_package(
        package,
        {
            "title": "散章",
            "volumes": [{"id": "vol", "position": 0, "title": "卷一"}],
            "chapters": [
                {"id": "loose", "volumeId": None, "position": 0, "title": "无卷章"},
                {"id": "bound", "volumeId": "vol", "position": 0, "title": "卷内章"},
            ],
        },
    )
    assert [c["id"] for c in load_work(package)["chapters"]] == ["bound", "loose"]


def test_trees_arrive_in_pre_order(seeded: Path) -> None:
    """Parents before children, siblings by position.

    The browser rebuilds both trees from `parentId` + `position`
    (`frontend/src/model.ts:58`), so this is a readability guarantee rather
    than a correctness one — but it must not depend on id strings either.
    """
    work = load_work(seeded)
    assert [node["id"] for node in work["timeNodes"]] == [
        "sf1", "t0", "sf2", "t1", "t2", "sf3", "t3", "t4", "t5", "sf4",
    ]
    assert [node["id"] for node in work["nodes"]] == [
        "n1", "n2", "n7", "n3", "n4", "n6", "n5", "n8",
    ]

    for collection in (work["timeNodes"], work["nodes"]):
        seen: set[str] = set()
        for node in collection:
            if node["parentId"] is not None:
                assert node["parentId"] in seen, f"{node['id']} arrived before its parent"
            seen.add(node["id"])


def test_openapi_schema_is_exportable(seeded: Path) -> None:
    schema = TestClient(create_app(seeded)).get("/openapi.json").json()
    assert "/work" in schema["paths"]


# This checks only declared OpenAPI shapes, not runtime response keys; 368ae4e
# demonstrated that declaration and implementation can drift independently.
# 「协作对话管理」列表里的一项，同归档 / 取消归档 / 撤回删除回的那一条（单 35）。
# AI 起的标题（作者 11-18，单子 order-ai-thread-title）：`title` / `titleAt`，同协作主页那一份。
MANAGED_SUMMARY = {"threadId", "status", "statusAt", "focus", "createdAt", "updatedAt", "roundCount", "deletedRoundCount", "firstMessage",
                   "lastMessage", "title", "titleAt"}


def test_write_responses_describe_contract_shapes(
    seeded: Path, tmp_path: Path, monkeypatch,
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    schema = TestClient(create_app(seeded)).get("/openapi.json").json()
    expected = {
        ("post", "/agent/chat"): ("Response", set()),
        # 交接单（作者 10-26 再改，单子 order-be-writer-model）：整条对话顶层也带一份。
        # 外部对话的来源（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：`source`。
        ("get", "/agent/threads/{thread_id}"): ("AgentThread", {"threadId", "focus", "rounds", "handoffs", "title", "titleAt", "source"}),
        # 这条对话现在多长（单 33 第一步 ②，合同 contracts/long-chat-1.json）。
        ("get", "/agent/threads/{thread_id}/length"): ("ThreadLength", {
            "tokens", "source", "estimatedTokens", "calibration", "roundTokens", "limit", "limitSource", "lines", "compaction"}),
        # 压缩（单 33 第二步，合同 contracts/long-chat-2.json）。
        ("post", "/agent/threads/{thread_id}/compress"): ("CompactionStarted", {"status"}),
        ("post", "/agent/threads/{thread_id}/compress/undo"): ("CompactionUndone", {"undone"}),
        ("get", "/agent/threads/{thread_id}/summary"): ("ThreadSummaryView", {
            "summaryId", "firstRound", "lastRound", "lastRoundId", "reason", "createdAt", "model", "inputTokens", "outputTokens",
            "cacheReadTokens", "programBlock", "aiBlock", "text"}),
        ("get", "/agent/threads/{thread_id}/handoffs"): ("AgentHandoff", {
            "id", "threadId", "version", "editedBy", "status", "createdRoundId", "updatedRoundId", "handoff", "proposalItemId", "lastError",
            "unrecordedProse",
        }),
        ("patch", "/agent/threads/{thread_id}/handoffs/{handoff_id}"): ("AgentHandoff", {
            "id", "threadId", "version", "editedBy", "status", "createdRoundId", "updatedRoundId", "handoff", "proposalItemId", "lastError",
            "unrecordedProse",
        }),
        ("post", "/agent/threads/{thread_id}/handoffs/{handoff_id}/discard"): ("AgentHandoff", {
            "id", "threadId", "version", "editedBy", "status", "createdRoundId", "updatedRoundId", "handoff", "proposalItemId", "lastError",
            "unrecordedProse",
        }),
        # 撤回放弃（作者 10-28）：放弃了 → 待批准，回那一张。
        ("post", "/agent/threads/{thread_id}/handoffs/{handoff_id}/restore"): ("AgentHandoff", {
            "id", "threadId", "version", "editedBy", "status", "createdRoundId", "updatedRoundId", "handoff", "proposalItemId", "lastError",
            "unrecordedProse",
        }),
        # 正文写好了、没加入提议列表时作者点「加入提议列表」（~~「再记一次」~~；单子 order-be-keep-unrecorded-prose）：照交接单现在的位置加，回那一张。
        ("post", "/agent/threads/{thread_id}/handoffs/{handoff_id}/record"): ("AgentHandoff", {
            "id", "threadId", "version", "editedBy", "status", "createdRoundId", "updatedRoundId", "handoff", "proposalItemId", "lastError",
            "unrecordedProse",
        }),
        ("get", "/agent/threads"): ("AgentThreadSummary", {"threadId", "focus", "createdAt", "updatedAt", "roundCount", "firstMessage", "lastMessage",
                                                         "title", "titleAt", "source"}),
        # 外面的 AI 工具没先开一轮就调的那本账（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）。
        ("get", "/agent/mcp-refused"): ("McpRefusedCall", {"at", "toolName", "arguments", "why", "clientName"}),
        # 删整条对话 / 删一轮（作者 10-07）：删了几轮、几条提议。
        ("delete", "/agent/threads/{thread_id}"): ("CollabDeleteResponse", {"deletedRounds", "deletedItems"}),
        ("delete", "/agent/threads/{thread_id}/rounds/{round_id}"): ("CollabDeleteResponse", {"deletedRounds", "deletedItems"}),
        # 「协作对话管理」（EXP-BATCH15 单 35，合同 contracts/collab-manage.json）。
        ("get", "/agent/manage/threads"): ("ManagedThreadSummary", MANAGED_SUMMARY),
        ("get", "/agent/manage/threads/{thread_id}"): ("ManagedThread", {"threadId", "status", "statusAt", "focus", "rounds", "handoffs", "modeChanges",
                                                                          "title", "titleAt"}),
        # 调试页（作者 11-15 开发者模式，单子 order-debug-mode 第 3 节）：只读三个。
        ("get", "/agent/debug/threads"): ("DebugThreads", {"info", "threads"}),
        ("get", "/agent/debug/rounds"): ("DebugRounds", {"threadId", "status", "rounds"}),
        ("get", "/agent/debug/round"): ("DebugRound", {
            "roundId", "threadId", "number", "deleted", "recorded", "recordNote", "overview", "systemPrompt", "tools", "context", "history",
            "thisRound", "raw", "titleRequest"}),
        ("post", "/agent/manage/threads/{thread_id}/archive"): ("ManagedThreadSummary", MANAGED_SUMMARY),
        ("post", "/agent/manage/threads/{thread_id}/unarchive"): ("ManagedThreadSummary", MANAGED_SUMMARY),
        ("post", "/agent/manage/threads/{thread_id}/restore"): ("ManagedThreadSummary", MANAGED_SUMMARY),
        ("post", "/agent/manage/threads/{thread_id}/rounds/{round_id}/restore"): ("ManagedThreadSummary", MANAGED_SUMMARY),
        # batchId / batchSize：「撤回这一批」认它（单子 order-batch-delete-be，合同 contracts/collab-manage.json）。
        ("get", "/change-items/{item_id}/undo-check"): ("UndoCheck", {"canUndo", "code", "why", "reasons", "plain", "batchId", "batchSize"}),
        # 全书替换（EXP-BATCH11 单 30，合同 contracts/book-replace.json）。
        ("post", "/book-replace/preview"): ("BookReplacePreview", {"revision", "rows", "choiceHits", "counts"}),
        ("post", "/book-replace"): ("BookReplaceResult", {"revision", "replaceId", "beforeVersionId", "counts", "rows"}),
        ("post", "/book-replace/{replace_id}/undo"): ("BookReplaceUndone", {"revision", "restored", "alreadyModified"}),
        # 本次会话里刚回完的那一轮按前端的 runId 要用量和模型（作者 10-15）。
        ("get", "/agent/threads/{thread_id}/runs/{run_id}/meta"): ("AgentRoundMeta", {"usage", "model", "ended", "writer", "persona"}),
        # 自动模式：替作者走下一步（作者 10-21）——拍板了什么、滤掉了什么、下一步说什么或为什么停。
        ("post", "/agent/threads/{thread_id}/auto-step"): ("AutoStepResponse", {"runId", "step", "decisions", "dropped", "next", "autoRetry"}),
        # 全自动模式点了停止（单子 order-be-auto-stop）：停了没有、停下生效之前已经写进书的那几条。
        ("post", "/agent/threads/{thread_id}/auto-step/stop"): ("AutoStepStopResponse", {"stopped", "adopted"}),
        # 等这一轮在后端收完（同一单第二条）：收完了没有、这一轮 AI 采纳成了哪几条。
        ("get", "/agent/threads/{thread_id}/runs/{run_id}/settled"): ("AgentRunSettled", {"runId", "settled", "adopted"}),
        # 这一轮之后 AI 起的标题（作者 11-18，单子 order-ai-thread-title）：现在的标题、换没换、还在等没有。
        ("get", "/agent/threads/{thread_id}/runs/{run_id}/title"): ("AgentRunTitle", {"threadId", "runId", "title", "titleAt", "changed", "pending"}),
        ("get", "/change-sets"): ("ChangeSetView", {"id", "threadId", "roundId", "createdAt", "status"}),
        ("get", "/change-sets/{set_id}/items"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        ("get", "/change-items"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        ("get", "/change-items/{item_id}"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        ("patch", "/change-items/{item_id}/status"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        # 作者直接改提议 / 恢复 AI 原稿（作者 10-15 第 4 条）：回的这一条带 AI 原稿（`originalPayload`，没改过是 null）。
        ("patch", "/change-items/{item_id}/payload"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "originalPayload", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        ("post", "/change-items/{item_id}/payload/reset"): (
            "ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "originalPayload", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber"}
        ),
        ("get", "/history"):  ("HistoryListEntry", {"id", "createdAt", "label", "packageTitle", "source", "summary"}),
        # 历史面板那一条时间线（单 31 第一步，合同 contracts/history-timeline.json）。
        ("get", "/history/timeline"): ("HistoryTimeline", {"entries", "nextBefore"}),
        ("get", "/history/current"): ("HistoryCurrent", {"latestId", "identical", "summary"}),
        ("get", "/history/compare"): (
            "HistoryComparison", {"from", "to", "changes", "counts", "plus", "minus", "chapterIds"}
        ),
        ("get", "/history/compare/entry"): (
            "HistoryChangeDetail", {"from", "to", "kind", "id", "name", "number", "change", "fields"}
        ),
        ("patch", "/history/{version_id}"): ("HistoryVersion", {"id", "createdAt", "label", "packageTitle", "source"}),
        ("delete", "/history/{version_id}"): ("HistoryDeletion", {"deleted"}),
        ("get", "/chapters/{chapter_id}/history"): (
            "ChapterHistoryEntry", {"versionId", "createdAt", "label", "source", "presence", "title", "length", "readable"}
        ),
        ("get", "/chapters/{chapter_id}/history/{version_id}"): (
            "ChapterHistoryDetail", {"versionId", "createdAt", "label", "source", "presence", "title", "length", "readable", "text"}
        ),
        ("get", "/history/{version_id}/restore-impact"): (
            "HistoryRestoreImpact", {"packageTitle", "createdAt", "integrityOk"}
        ),
        # 「只拿回这一章」（EXP-BATCH4 B2）：正文和节拍一趟写回那一份的样子。
        ("post", "/history/{version_id}/chapters/{chapter_id}/take-back"): (
            "ChapterTakeBackResponse", {"revision", "beforeRestoreId", "unplacedBeatIds"}
        ),
        # 单 31 第二步（合同 contracts/history-item.json）：只拿回这一样（先看、再拿）、按样东西查。
        ("get", "/history/{version_id}/take-back"): (
            "HistoryTakeBackPreview", {"versionId", "kind", "id", "name", "action", "detail", "needs", "canTakeBack", "why"}
        ),
        ("post", "/history/{version_id}/take-back"): (
            "HistoryTakeBackResponse", {"revision", "beforeRestoreId", "restored", "unplacedBeatIds"}
        ),
        ("get", "/history/item"): ("HistoryItemHistory", {"kind", "id", "name", "current", "versions"}),
        ("post", "/volumes"): ("RevisionResponse", {"revision"}),
        ("patch", "/volumes/{volume_id}"): ("RevisionResponse", {"revision"}),
        ("put", "/volumes/order"): ("RevisionResponse", {"revision"}),
        ("delete", "/volumes/{volume_id}"): ("TombstonedRevisionResponse", {"revision", "tombstoneId"}),
        ("post", "/chapters"): ("RevisionResponse", {"revision"}),
        ("post", "/chapters/merge"): ("ChapterStructureChange", {"revision", "before", "after"}),
        ("post", "/chapters/{chapter_id}/split"): ("ChapterStructureChange", {"revision", "before", "after"}),
        # 拆分内容并入下一章（作者 11-12 拆章重做，合同 contracts/structure-ops.json `chapterSplitIntoNext`）。
        ("post", "/chapters/{chapter_id}/split-into-next"): ("ChapterSplitIntoNextChange", {"revision", "before", "after"}),
        ("post", "/beats/{beat_id}/split"): ("BeatStructureChange", {"revision", "before", "after"}),
        ("post", "/beats/merge"): ("BeatStructureChange", {"revision", "before", "after"}),
        ("patch", "/chapters/{chapter_id}"): ("RevisionResponse", {"revision"}),
        ("put", "/chapters/{chapter_id}/location"): ("RevisionResponse", {"revision"}),
        # 章节状态（CHAPTERSTATE）：几章一起改是一笔。
        ("put", "/chapters/status"): ("RevisionResponse", {"revision"}),
        ("get", "/chapters/{chapter_id}/delete-impact"): (
            "ChapterDeleteImpact", {"textRefs", "planNodes", "beats", "threads"}
        ),
        ("delete", "/chapters/{chapter_id}"): (
            "ChapterCascadeDeletionResponse", {"revision", "deleted", "cleared", "tombstoneId"}
        ),
        ("put", "/chapters/{chapter_id}/text"): ("RevisionResponse", {"revision"}),
        ("put", "/volumes/{volume_id}/outline"): ("RevisionResponse", {"revision"}),
        ("put", "/chapters/{chapter_id}/outline"): ("RevisionResponse", {"revision"}),
        ("post", "/chapters/{chapter_id}/beats"): ("RevisionResponse", {"revision"}),
        ("patch", "/beats/{beat_id}"): ("RevisionResponse", {"revision"}),
        ("delete", "/beats/{beat_id}"): ("BeatDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("put", "/chapters/{chapter_id}/beats/order"): ("RevisionResponse", {"revision"}),
        ("post", "/story-lines"): ("RevisionResponse", {"revision"}),
        ("get", "/story-lines/{line_id}/delete-impact"): (
            "StoryLineDeleteImpact", {"textRefs", "planNodes"}
        ),
        ("patch", "/story-lines/{line_id}"):  ("RevisionResponse", {"revision"}),
        ("delete", "/story-lines/{line_id}"): ("TombstonedDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("put", "/story-lines/order"): ("RevisionResponse", {"revision"}),
        ("post", "/plan-nodes"): ("RevisionResponse", {"revision"}),
        ("patch", "/plan-nodes/{node_id}"): ("RevisionResponse", {"revision"}),
        # 带 `?tombstone=1` 删才有墓碑 id：大纲里作者删节点之后的 ⌘Z 靠它复原（`POST /tombstones/{id}/restore`，CONTROL 10-06）。
        ("delete", "/plan-nodes/{node_id}"): ("PlanDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        # 换上级、换位置、换线一步完成（大纲的缩进 / 提级 / 拖动，CONTROL 10-06）。
        ("post", "/plan-nodes/{node_id}/move"): ("RevisionResponse", {"revision"}),
        ("put", "/story-lines/{line_id}/node-order"): ("RevisionResponse", {"revision"}),
        ("post", "/plan-nodes/{node_id}/text-refs"): ("RevisionResponse", {"revision"}),
        ("patch", "/text-refs/{ref_id}"): ("RevisionResponse", {"revision"}),
        # 采纳「删对应正文」那一笔要墓碑（`?tombstone=1`），撤回照它原 id 放回原位（2026-10-05）。
        ("delete", "/text-refs/{ref_id}"): ("TextRefDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("put", "/plan-nodes/{node_id}/text-refs/order"): ("RevisionResponse", {"revision"}),
        ("post", "/time-nodes"): ("RevisionResponse", {"revision"}),
        ("patch", "/time-nodes/{node_id}"): ("RevisionResponse", {"revision"}),
        ("put", "/time-nodes/{node_id}/location"): ("RevisionResponse", {"revision"}),
        # 挪以后在场区间会颠倒的卡（单子 order-be-structure-ops，T6）：挪之前前端问这一条。
        ("get", "/time-nodes/{node_id}/location-impact"): ("TimeNodeLocationImpact", {"invertedCards"}),
        ("post", "/time-nodes/{node_id}/dissolve"): ("TombstonedRevisionResponse", {"revision", "tombstoneId"}),
        # 解散的反过来（H 单，10-15）：撤回 AI 提议的「解散分组」，一个事务把分组照原样放回去。
        ("post", "/time-nodes/{node_id}/regroup"): ("RevisionResponse", {"revision"}),
        ("delete", "/time-nodes/{node_id}"): (
            "CascadeDeletionResponse", {"revision", "deleted", "cleared"}
        ),
        ("get", "/time-nodes/{node_id}/delete-impact"): (
            "DeleteImpact", {"timeNodes", "planNodes", "textRefs", "chapters", "cards"}
        ),
        ("patch", "/work"): ("RevisionResponse", {"revision"}),
        # 锁定（作者 10-21）：点一下，回新的 revision 和这一下之后的显式锁（同 GET /work 的 locks）。
        ("post", "/locks/toggle"): ("LockToggleResponse", {"revision", "locks"}),
        # ~~全局锁定（作者 10-21）`GET` / `PUT /global-lock`~~：10-27 随三个模式的下拉拿掉（单子 order-fe-ai-modes），换档走下面的 `/ai-mode`。
        # 本地更新包自动升级（作者 10-27）：最近一次的结果（没有是 null）；作者关掉提示记成看过了。
        ("get", "/update/status"): ("UpdateStatus", {"result"}),
        ("post", "/update/seen"): ("UpdateSeenResponse", {"seen"}),
        # 服务这边是哪一版（单子 order-stale-page-cache，合同 contracts/app-version.json）。
        ("get", "/app/version"): ("AppVersionResponse", {"version"}),
        # 这一版的更新说明（EXP-BATCH46 第 2 条）：设置里「关于」、升级提示的「看看改了什么」读它。
        ("get", "/app/changelog"): ("AppChangelogResponse", {"version", "changelog"}),
        # 三个模式（作者 10-26，单子 order-be-ai-modes）：这本书是哪一档、上一次选的「允许修改」子选项、换档的时间。
        ("get", "/ai-mode"): ("AiModeState", {"mode", "editMode", "updatedAt"}),
        ("put", "/ai-mode"): ("AiModeState", {"mode", "editMode", "updatedAt"}),
        # 这本书上次开着哪条对话（EXP-BATCH13 单 32）：同 `/ai-mode`，整本书一个。
        ("get", "/agent/open-thread"): ("OpenThreadState", {"kind", "threadId"}),
        # 页面探模型配没配（BACKUP2 第 2 条）：只读的 GET，代替原来那次空的 POST /agent/chat。
        ("get", "/agent/model-status"): ("ModelStatusResponse", {"configured"}),
        ("put", "/agent/open-thread"): ("OpenThreadState", {"kind", "threadId"}),
        ("post", "/materials"): ("RevisionResponse", {"revision"}),
            ("post", "/writing-rules"): ("RevisionResponse", {"revision"}),
            ("patch", "/writing-rules/{rule_id}"): ("RevisionResponse", {"revision"}),
            ("delete", "/writing-rules/{rule_id}"): ("TombstonedDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("patch", "/materials/{material_id}"): ("RevisionResponse", {"revision"}),
        ("delete", "/materials/{material_id}"): ("TombstonedDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("put", "/materials/order"): ("RevisionResponse", {"revision"}),
        ("post", "/notes"): ("RevisionResponse", {"revision"}),
        ("patch", "/notes/{note_id}"): ("RevisionResponse", {"revision"}),
        ("delete", "/notes/{note_id}"): ("TombstonedDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("put", "/notes/{note_id}/location"): ("RevisionResponse", {"revision"}),
        ("post", "/note-folders"): ("RevisionResponse", {"revision"}),
        ("patch", "/note-folders/{folder_id}"): ("RevisionResponse", {"revision"}),
        ("put", "/note-folders/{folder_id}/location"): ("RevisionResponse", {"revision"}),
        ("delete", "/note-folders/{folder_id}"): (
            "NoteFolderDeletionResponse", {"revision", "deleted", "deletedNotes", "beforeDeleteId", "tombstoneId"},
        ),
        ("put", "/chapters/{chapter_id}/beat-ranges"): ("RevisionResponse", {"revision"}),
        ("post", "/concepts"): ("RevisionResponse", {"revision"}),
        ("patch", "/concepts/{concept_id}"): ("RevisionResponse", {"revision"}),
        # 带 `?tombstone=1`（采纳「概念删除」，E 单）才有墓碑 id。
        ("delete", "/concepts/{concept_id}"): ("ConceptDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("get", "/concepts/{concept_id}/delete-impact"): ("ConceptDeleteImpact", {"relations"}),
        ("post", "/relations"): ("RevisionResponse", {"revision"}),
        ("post", "/history"): ("HistoryVersion", {"id", "createdAt", "label", "source"}),
        ("post", "/history/{version_id}/restore"): (
            "HistoryRestoreResponse", {"revision", "beforeRestoreId"}
        ),
        ("patch", "/relations/{relation_id}"): ("RevisionResponse", {"revision"}),
        ("delete", "/relations/{relation_id}"): ("RelationDeletionResponse", {"revision", "deleted", "tombstoneId"}),
        ("get", "/tombstones/{tombstone_id}"): ("TombstoneView", {"id", "kind", "targetId", "createdAt", "payload"}),
        # 通用的墓碑复原口子（作者自己删的节点 ⌘Z，CONTROL 10-06）：先只开放 `planNodeRemove`。
        ("post", "/tombstones/{tombstone_id}/restore"): ("RevisionResponse", {"revision"}),
        ("post", "/change-items/{item_id}/revert"): ("ChangeItemView", {"id", "setId", "position", "kind", "target", "payload", "rationale", "base", "variantGroup", "variantIndex", "editedByAuthor", "status", "outcomeNote", "derivedFromItemId", "versionRootId", "versionNumber", "application", "adoptedAt", "revertedAt"}),
        # 「舍弃全部」（作者 10-28 几版并行）：拒了几条、拒的是哪几条。
        ("post", "/change-items/{item_id}/reject-versions"): ("RejectVersionsResponse", {"count", "items"}),
        ("post", "/change-items/{item_id}/restore-removed"): ("RestoreRemovedResponse", {"revision", "restored"}),
        ("post", "/change-items/{item_id}/restore-structure"): ("RestoreStructureResponse", {"revision", "restored"}),
        # 作者自己拆章 / 合章 / 并入下一章之后撤销一步（EXP-BATCH10 单 29；作者 11-12 拆章重做）：~~回包同上面那一条~~，`restored` 多一种两章的结构。
        ("post", "/chapters/structure-undo"): ("ChapterStructureUndoResponse", {"revision", "restored"}),
        # 采纳 / 撤回搬到后端（设计 docs/ai-decide/design-adopt-on-backend.md 3.1、第七节）：卡上「应用」那一路。
        ("post", "/change-items/adopt"): ("AdoptResponse", {"results", "stoppedAt", "revision", "historyVersionId", "batchId"}),
        # 批量删除、整批拿回、「撤回这一批」（单子 order-batch-delete-be，PLAN worker-out/batch-delete/plan.md 第 3、5 节）。
        ("post", "/deletions/impact"): ("BatchDeletionImpactResponse", {"sections", "missing"}),
        ("post", "/deletions"): ("BatchDeletionResponse", {"revision", "batchId", "deleted", "cleared", "skipped"}),
        ("post", "/deletions/{batch_id}/restore"): ("BatchDeletionRestoreResponse", {"revision", "batchId", "restored"}),
        ("post", "/change-items/batches/{batch_id}/undo"): ("AdoptBatchUndoResponse", {
            "batchId", "undone", "skipped", "stoppedAt", "code", "why", "reasons", "plain", "revision", "historyVersionId"}),
        ("post", "/change-items/{item_id}/undo"): (
            "UndoResponse", {"outcome", "code", "why", "item", "revision", "historyVersionId"}
        ),
        # 设定卡的分类清单（作者 10-06）：一条轻读（建卡 / 换分类 / 删卡之后前端只读它）和作者在「分类」里的四样写入。
        ("get", "/card-categories"): ("CardCategories", {"cardCategories"}),
        ("post", "/card-categories"): ("CardCategoryCreated", {"revision", "id"}),
        ("patch", "/card-categories/{category_id}"): ("RevisionResponse", {"revision"}),
        ("delete", "/card-categories/{category_id}"): ("CardCategoryDeleted", {"revision", "cleared", "tombstoneId"}),
        ("put", "/card-categories/order"): ("RevisionResponse", {"revision"}),
        # 字段表换掉会清掉几张卡上的值（只算不写，C2）；卡上从某一刻起改几格字段值。
        ("post", "/card-categories/{category_id}/fields-impact"): ("CardCategoryFieldsImpact", {"cards", "fields", "options"}),
        ("get", "/card-categories/{category_id}/delete-impact"): ("CardCategoryDeleteImpact", {"cards", "valueCards", "valueCells", "fields"}),
        ("post", "/story-lines/{line_id}/fields-impact"): ("StoryLineFieldsImpact", {"nodes", "fields", "options"}),
        ("put", "/cards/{kind}/{card_id}/field-values"): ("RevisionResponse", {"revision"}),
        ("put", "/cards/{kind}/{card_id}/text"):  ("RevisionResponse", {"revision"}),
        ("delete", "/cards/{kind}/{card_id}/snapshots/{time_point_id}"): ("TombstonedRevisionResponse", {"revision", "tombstoneId"}),
        ("patch", "/cards/{kind}/{card_id}/existence"): ("RevisionResponse", {"revision"}),
        ("get", "/cards/{kind}/{card_id}/existence-impact"): ("CardExistenceImpact", {"snapshotsOutsideRange"}),
        ("get", "/search"): ("SearchResults", {"query", "truncated", "hits"}),
        # ~~`GET /search/semantic`、`POST /search/index/rebuild`、`GET /search/index`、`PUT /settings/embedding`~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。
        ("post", "/import/manuscript/preview"): ("TxtPreviewResponse", {"textHash", "volumes", "chapters", "rejected", "skippedVolumes"}),
        ("post", "/import/manuscript"): ("TxtImportResponse", {"revision", "volumes", "chapters"}),
        ("post", "/import/manuscript/extract"): ("WordExtractResponse", {"text", "filename", "format"}),
        # 后台整理器（作者 10-26，单子 order-be-step1a-organizer）：进度、只读翻看、暂停 / 继续 / 全部重建（后三条回的都是进度）。
        ("get", "/organizer/status"): ("OrganizerStatus", ORGANIZER_STATUS_KEYS),
        ("get", "/organizer/chapters"): ("OrganizerChapters", {"total", "first", "last", "chapters"}),
        ("post", "/organizer/pause"): ("OrganizerStatus", ORGANIZER_STATUS_KEYS),
        ("post", "/organizer/resume"): ("OrganizerStatus", ORGANIZER_STATUS_KEYS),
        ("post", "/organizer/rebuild"): ("OrganizerStatus", ORGANIZER_STATUS_KEYS),
        # 名字索引（第 2a 步，作者 10-26）：名字表、一个「谁」的出现位置。
        ("get", "/organizer/names"): ("IndexedNameList", {"total", "offset", "limit", "names"}),
        ("get", "/organizer/names/{name_id}"): ("IndexedNameDetail", {
            "id", "canonical", "aliases", "kind", "cardId", "count", "chapterCount", "first", "last", "offset", "limit", "occurrences",
        }),
        # 未回收事项账、全书地图（第 2b 步，作者 10-26）。
        ("get", "/organizer/threads"): ("LedgerThreadList", {
            "recordedThrough", "stoppedAt", "progress", "asOf", "status", "openCount", "resolvedCount", "total", "offset", "limit", "threads",
        }),
        ("get", "/organizer/map"): ("BookMap", {
            "segments", "done", "stale", "pending", "total", "omitted", "totalChars", "maxChars", "progress",
        }),
        ("get", "/settings/model"): ("ModelSettingsResponse", {"model", "profileName", "modelName", "reasoningEffort", "configPath", "settingsRecovery", "profiles", "models", "modelStatus",
                                                               # 索引模型（作者 10-26，单子 order-be-step1a-organizer）。
                                                               "organizerModel", "organizerReasoningEffort", "organizerModelStatus",
                                                               # 正文模型（作者 10-26，单子 order-be-writer-model）。
                                                               "writerModel", "writerReasoningEffort", "writerModelStatus"}),
        # ~~("get" / "put", "/settings/collaboration")~~：作者 11-10 取消「跨章 + 超时另开」（EXP-BATCH13 单 32），整条路由拿掉了。
        ("put", "/settings/provider"): ("SettingsSavedResponse", {"saved"}),
        ("put", "/settings/provider/profiles/{profile_id}/enabled"): ("SettingsSavedResponse", {"saved"}),
        # 这一档的这个模型能接多长（单 33 第一步 ②，合同 contracts/long-chat-1.json）。
        ("put", "/settings/provider/profiles/{profile_id}/context-window"): ("SettingsSavedResponse", {"saved"}),
        # 导出勾选带哪几样（单 34，合同 contracts/export-pick.json）：导入那一条回包有了类型（~~在上面不登记那一组里~~）。
        ("get", "/packages/export/parts"): ("ExportParts", {"parts", "modelSettings"}),
        ("post", "/packages/import"): ("PackageImported", {"imported", "modelSettings", "generation"}),
        ("post", "/packages/import/model-settings"): ("ImportedModelSettingsAdded", {"added", "renamed", "choices"}),
        ("patch", "/settings/provider/profiles/{profile_id}"): ("SettingsSavedResponse", {"saved"}),
        ("delete", "/settings/provider/profiles/{profile_id}"): ("ProfileDeletedResponse", {"saved"}),
        ("post", "/settings/provider/models"): ("ProviderModelsResponse", {"models"}),
        ("put", "/settings/agent"): ("SettingsSavedResponse", {"saved"}),
        ("put", "/settings/organizer"): ("SettingsSavedResponse", {"saved"}),
        ("put", "/settings/writer"): ("SettingsSavedResponse", {"saved"}),
        # 智能体人设（作者 11-12，单子 order-be-persona，合同 contracts/persona.json）：读、新建、编辑、删、开关、选用哪一个，写入一律回整份。
        ("get", "/settings/personas"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas"}),
        ("post", "/settings/personas"): ("PersonaCreatedResponse", {"enabled", "activeId", "personas", "id"}),
        ("put", "/settings/personas/{persona_id}"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas"}),
        ("delete", "/settings/personas/{persona_id}"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas"}),
        ("put", "/settings/personas/enabled"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas"}),
        ("put", "/settings/personas/active"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas"}),
        # 改写用哪一个模型（作者 11-12 补）：回包同上，多那两格改写模型。
        ("put", "/settings/personas/model"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas", "rewriteModel", "rewriteModelStatus"}),
        # 「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：回包同上，多这一格。
        ("put", "/settings/personas/show-original"): ("PersonaSettingsResponse", {"enabled", "activeId", "personas", "showOriginalWhileRewriting"}),
        ("post", "/packages"): ("PackageNameResponse", {"name"}),
        # 书架上「打开示例书」（EXP-BATCH46 第 2 条）：示例书的盘上名字、这一次是不是新造的。
        ("post", "/packages/sample"): ("SamplePackageResponse", {"name", "created"}),
        # 书架上「从备份恢复」（RESTORE，`backup_restore.py`）：备份文件夹里的书和各份、一份里有什么、恢复成的新书的盘上名字。
        ("get", "/packages/backups"): ("BackupListResponse", {"state", "detail", "books"}),
        ("get", "/packages/backups/copy"): ("BackupCopyFacts", {"title", "volumeCount", "chapterCount", "wordCount"}),
        ("post", "/packages/restore"): ("PackageNameResponse", {"name"}),
        ("get", "/packages"): ("PackageListResponse", {"packages", "current", "details"}),
        ("post", "/packages/select"): ("PackageSelectionResponse", {"name", "generation"}),
        # 数据迁移（作者 10-11）：打包回编号、选文件回摘要、导入、取消。按编号取导出的那一下回的是 zip，在下面那一组。
        ("post", "/data-migration/export"): ("DataExportPrepared", {"token"}),
        ("post", "/data-migration/import"): (
            "DataImportSummary",
            {"token", "source", "appVersion", "books", "hasSettings", "profileCount", "skills", "warnings"},
        ),
        ("post", "/data-migration/import/{token}"): ("DataImported", {"books", "backup", "generation"}),
        ("delete", "/data-migration/import/{token}"): ("DataImportCancelled", {"cancelled"}),
        # 外面的 AI 工具经 MCP 连进来用的钥匙（设计 docs/ai-decide/design-mcp.md 第一节，作者 11-26 定要钥匙）。`/mcp` 本身是一条 Starlette 路由，不在这张表里。
        # 整条地址、设置所在的文件夹（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：`url`、`dataDir`；`confirmElicit` 为 11-29 弹框确认可选开关。
        ("get", "/settings/mcp"): ("McpConnectionResponse", {"key", "path", "url", "dataDir", "confirmElicit"}),
        ("post", "/settings/mcp/key"): ("McpConnectionResponse", {"key", "path", "url", "dataDir", "confirmElicit"}),
        ("put", "/settings/mcp/confirm"): ("McpConnectionResponse", {"key", "path", "url", "dataDir", "confirmElicit"}),
        # MCP 第一步 1a-2：推送那一头比 revision 的小接口；作者在网页上批准外部对话里的交接单。
        ("get", "/work/revision"): ("WorkRevisionResponse", {"revision", "generation"}),
        # 今天写了多少字（CHAPTERSTATE 第 2 节）。
        ("get", "/today-words"): ("TodayWords", {"day", "baseline", "total"}),
        ("post", "/agent/threads/{thread_id}/handoffs/{handoff_id}/approve"): ("AgentHandoff", {"id", "version", "status", "handoff"}),
        ("get", "/settings/works-root"): ("WorksRootResponse", {"worksRoot", "effective", "source", "exists", "defaultPackageCount"}),
        ("put", "/settings/works-root"): ("WorksRootResponse", {"worksRoot", "effective", "source", "exists", "defaultPackageCount"}),
        # 备份文件夹与「立即备份」（EXP-BATCH46 第 1 条，单子 order-be-auto-backup，`auto_backup.py`）。
        ("get", "/settings/backup-root"): ("BackupRootResponse", {"backupRoot", "effective", "exists"}),
        ("put", "/settings/backup-root"): ("BackupRootResponse", {"backupRoot", "effective", "exists"}),
        ("post", "/backups/run"): ("BackupRunResponse", {"results"}),
        ("get", "/skills"): ("SkillListResponse", {"root", "rootExists", "skills"}),
        ("get", "/skills/{skill_id}"): ("SkillDetailResponse", {"id", "name", "description", "body", "files"}),
        ("put", "/skills/{skill_id}/enabled"): ("SkillSummary", {
            "id", "name", "description", "source", "folder", "enabled", "mode", "error", "manageIn", "ruleCount",
        }),
        # 设置里「用量」那一页（EXPORTUSE 第 2 节，`backend/routes/usage.py`）。
        ("get", "/usage/books"): ("UsageBooks", {"month", "books"}),
        ("get", "/usage/book"): ("UsageBook", {"name", "title", "month", "unreadable", "rows"}),
        ("get", "/usage/prices"): ("UsagePrices", {"prices"}),
        ("put", "/usage/prices"): ("UsagePrices", {"prices"}),
    }
    client = TestClient(create_app(seeded))
    settings_model_keys = set(client.get("/settings/model").json())
    assert settings_model_keys == expected[("get", "/settings/model")][1]
    # ~~collaboration_settings_keys = set(client.get("/settings/collaboration").json())~~：那条路由拿掉了（单 32）。
    assert set(client.get("/agent/open-thread").json()) == expected[("get", "/agent/open-thread")][1]

    app_routes = {
        (method.lower(), route.path)
        for route in create_app(seeded).routes
        if isinstance(route, APIRoute)
        for method in (route.methods or set())
        if method in {"GET", "POST", "PUT", "PATCH", "DELETE"}
    }
    assert set(expected) | {
        ("get", "/work"),
        # 推送（`events.py`）：服务器推送事件的流，不进接口文档。
        ("get", "/events"),
        ("get", "/chapters/{chapter_id}/delete-impact"),
        ("get", "/time-nodes/{node_id}/delete-impact"),
        ("get", "/concepts/{concept_id}/delete-impact"),
        ("get", "/history/{version_id}/restore-impact"),
        ("get", "/settings/model"),
        ("get", "/packages/export"),
        ("get", "/data-migration/export/{token}"),
        ("get", "/export/manuscript"),
        ("put", "/settings/provider"),
        ("delete", "/settings/provider/profiles/{profile_id}"),
        ("post", "/settings/provider/models"),
        ("put", "/settings/agent"),
    } == app_routes

    for (method, path), (model_name, keys) in expected.items():
        response_schema = schema["paths"][path][method]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        assert response_schema.get("additionalProperties") is not True, (method, path)
        if method == "post" and path == "/agent/chat":
            assert response_schema == {}
            continue
        if method == "get" and path in {"/history", "/chapters/{chapter_id}/history", "/change-sets", "/change-sets/{set_id}/items", "/change-items", "/agent/threads",
                                        "/agent/manage/threads", "/agent/mcp-refused",
                                        "/agent/threads/{thread_id}/handoffs"}:
            assert response_schema["type"] == "array"
            assert response_schema["items"]["$ref"] == f"#/components/schemas/{model_name}"
        else:
            assert response_schema["$ref"] == f"#/components/schemas/{model_name}"
        model_schema = schema["components"]["schemas"][model_name]
        if model_name in {"DeleteImpact", "StoryLineDeleteImpact"}:
            assert set(model_schema["properties"]) == keys, (method, path)
        else:
            assert set(model_schema["properties"]) >= keys, (method, path)

    cleared = schema["components"]["schemas"]["Cleared"]
    assert set(cleared["properties"]) == {"planNodes", "textRefs", "chapters", "cards"}
    assert "kind:id" in cleared["properties"]["cards"]["description"]


def test_write_routes_disable_response_filtering(seeded: Path) -> None:
    app = create_app(seeded)
    for route in app.routes:
        if isinstance(route, APIRoute) and route.path != "/history":
            assert route.response_field is None, (sorted(route.methods or set()), route.path)


def test_openapi_work_response_describes_the_work_model(seeded: Path) -> None:
    schema = TestClient(create_app(seeded)).get("/openapi.json").json()
    response_schema = schema["paths"]["/work"]["get"]["responses"]["200"]["content"][
        "application/json"
    ]["schema"]

    # Undocumented, this read `{"type": "object", "additionalProperties": true,
    # "title": "Response Get Work Work Get"}`. Comparing against the bare
    # two-key dict could therefore never fail — the generated title was always
    # there — so assert on the substance: an aggregate that admits any property
    # is exactly the shell the front end cannot generate a DTO from.
    assert response_schema.get("additionalProperties") is not True
    assert response_schema["$ref"] == "#/components/schemas/Work"
    work_schema = schema["components"]["schemas"]["Work"]
    assert set(work_schema["properties"]) == {
        "title", "packageName", "revision", "volumes", "chapters", "timeNodes", "lines",
        "nodes", "concepts", "relations", "cardCategories", "materials", "notes", "noteFolders", "writingRules", "locks", "revisions", "context",
        "candidates", "analysis", "thread",
    }


def test_work_model_still_describes_what_load_work_returns(seeded: Path) -> None:
    """The OpenAPI document is only worth as much as this equality.

    `GET /work` documents `Work` without validating against it, because a
    `response_model=` makes FastAPI *silently drop* every key a later
    aggregate loader contributes (`backend/aggregate.py`) — `08-15` would ship
    a 200 with its cards missing rather than an error. That is the right
    trade, and this test is what pays for it: validate the real payload, dump
    it back, and a field the model lacks, one it declares but nobody sends, or
    a type it quietly coerces all fail here instead of reaching the browser as
    an OpenAPI document that lies.
    """
    payload = load_work(seeded)
    assert Work.model_validate(payload).model_dump(by_alias=True) == payload


def test_seeded_package_ships_no_orphan_references(seeded: Path) -> None:
    work = load_work(seeded)
    chapters = {chapter["id"] for chapter in work["chapters"]}
    beats = {beat["id"] for chapter in work["chapters"] for beat in chapter["beats"]}
    points = {node["id"] for node in work["timeNodes"] if node["kind"] == "point"}

    for chapter in work["chapters"]:
        assert chapter["timePointId"] is None or chapter["timePointId"] in points
    for node in work["nodes"]:
        assert node["timePointId"] is None or node["timePointId"] in points
        for ref in node["textRefs"]:
            for end in (ref["from"], ref["to"]):
                assert end["chapterId"] in chapters
                assert end["beatId"] is None or end["beatId"] in beats
            assert ref["timePointId"] is None or ref["timePointId"] in points
    assert sample_seed()["title"] == work["title"]
    assert all(
        card["existsFrom"] is None or card["existsFrom"] in points
        for card in [*work["concepts"], *work["relations"]]
    )
    assert all(
        card["existsUntil"] is None or card["existsUntil"] in points
        for card in [*work["concepts"], *work["relations"]]
    )
    with connect(seeded) as conn:
        snapshot_points = {
            row["time_point_id"]
            for row in conn.execute("SELECT time_point_id FROM card_snapshot")
        }
    assert snapshot_points <= points
