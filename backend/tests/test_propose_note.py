"""AI 能提议新建 / 改 / 挪 / 删笔记，以及新建 / 改名 / 挪 / 删笔记文件夹（G 单，作者 10-15：「建议做的全做」）。

~~AI 只能读笔记（`read_note`），一个写笔记的提议工具都没有~~。现在 `propose_note` 带八个 action，照参考资料、故事线那几个：只记进变更
清单；作者点「应用」时前端照作者界面那几条路写（`POST /notes` …），再把采纳记录 PATCH 上来，这里逐格核；撤回 = 前端照记录写回去、
再 `POST /change-items/{id}/revert`。下面每个动作走一遍「提 → 照作者那条路写 → 采纳 → 写回去 → 撤回」，每一步对一次书里的样子。

判据里最要紧的三把刀（共用规矩「每张单子至少三把」）：
- 删笔记撤回不放回（不带建的时间、最后改的时间，或者带了不照写）：`test_remove_a_note_then_undo_brings_back_every_field` 红在时间 / 先后那两句；
- 删非空文件夹没拒：`test_refusals_say_what_is_wrong[remove_folder 非空]` 红；
- 挪进不存在的文件夹没拒：`test_refusals_say_what_is_wrong[move 进不存在的文件夹]` 红。
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import load_work

FOLDER_A = "01JG00000000000000000000A1"  # 旧稿：最外层，里面有 NOTE_1 和子文件夹 B
FOLDER_B = "01JG00000000000000000000B1"  # 第一卷：在 A 下面，里面只有子文件夹 C
FOLDER_C = "01JG00000000000000000000C1"  # 空的：在 B 下面，空文件夹
NOTE_1 = "01JG00000000000000000000N1"  # 在 A 里
NOTE_2 = "01JG00000000000000000000N2"  # 最外层
MISSING = "01JG00000000000000000000Z9"

NOTE_1_BODY = "旧案线索\n内库那一夜，档上有墨点。"
NOTE_2_BODY = "城门规矩\n三更闭门，五更开门。"
# 两条笔记的时间写死（`NoteCreate` 收这两格）：NOTE_2 后改过，列表里排在前面——删 NOTE_1 再撤回，它要回到 NOTE_2 后面。
NOTE_1_TIMES = {"createdAt": "2026-10-01T08:00:00.000000Z", "updatedAt": "2026-10-02T08:00:00.000000Z"}
NOTE_2_TIMES = {"createdAt": "2026-10-01T09:00:00.000000Z", "updatedAt": "2026-10-03T08:00:00.000000Z"}


@pytest.fixture
def notebook(seeded: Path) -> Path:
    client = TestClient(create_app(seeded))
    for folder in (
        {"id": FOLDER_A, "title": "旧稿"},
        {"id": FOLDER_B, "title": "第一卷", "parentId": FOLDER_A},
        {"id": FOLDER_C, "title": "空的", "parentId": FOLDER_B},
    ):
        assert client.post("/note-folders", json=folder).status_code == 200
    assert client.post("/notes", json={"id": NOTE_1, "body": NOTE_1_BODY, "folderId": FOLDER_A, **NOTE_1_TIMES}).status_code == 200
    assert client.post("/notes", json={"id": NOTE_2, "body": NOTE_2_BODY, **NOTE_2_TIMES}).status_code == 200
    return seeded


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _propose(package: Path, thread: str = "notes", **arguments: Any) -> dict[str, Any]:
    """打注册的那一个（`propose_note`），不打底下的函数。"""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_note"]
    ctx = _ctx(package, thread)
    filled = {"id": None, "body": None, "folder_id": None, "title": None, "parent_id": None, "rationale": "r", **arguments}
    result = tool.function(ctx, **filled)
    assert ctx.deps.tool_calls[-1]["name"] == "propose_note"
    return cast(dict[str, Any], result)


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _revert(client: TestClient, item: dict[str, Any]) -> None:
    response = client.post(f"/change-items/{item['id']}/revert")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "pending"


def _notes(package: Path) -> list[dict[str, Any]]:
    return list(load_work(package)["notes"])


def _note(package: Path, note_id: str) -> dict[str, Any] | None:
    return next((note for note in _notes(package) if note["id"] == note_id), None)


def _folders(package: Path) -> dict[str, dict[str, Any]]:
    return {folder["id"]: folder for folder in load_work(package)["noteFolders"]}


def _status(package: Path, item: dict[str, Any]) -> str:
    stored = get_item(package, item["id"])
    assert stored is not None
    return str(stored["status"])


# ---------------------------------------------------------------------------
# 每个动作：提 → 采 → 撤
# ---------------------------------------------------------------------------


def test_add_a_note_into_a_folder_then_undo(notebook: Path) -> None:
    body = "南市火起\n去查城门。"
    item = _propose(notebook, action="add", body=body, folder_id=FOLDER_A)["item"]
    note_id = item["payload"]["noteId"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.add", {"noteId": note_id}, {"noteId": note_id, "body": body, "folderId": FOLDER_A}, {"exists": False, "noteId": note_id},
    )
    assert _note(notebook, note_id) is None, "提议只记进清单，不写进笔记"

    client = TestClient(create_app(notebook))
    assert client.post("/notes", json={"id": note_id, "body": body, "folderId": FOLDER_A}).status_code == 200
    adopted = _adopt(client, item, {"kind": "noteAdd", "noteId": note_id, "folderId": FOLDER_A, "body": body})
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["status"] == "adopted"
    added = _note(notebook, note_id)
    assert added is not None and (added["body"], added["folderId"]) == (body, FOLDER_A)

    assert client.delete(f"/notes/{note_id}").status_code == 200
    _revert(client, item)
    assert _note(notebook, note_id) is None
    assert [note["id"] for note in _notes(notebook)] == [NOTE_2, NOTE_1]


def test_add_without_a_folder_lands_at_the_top_level(notebook: Path) -> None:
    item = _propose(notebook, action="add", body="随手一记")["item"]
    assert item["payload"]["folderId"] is None


def test_edit_a_note_then_undo(notebook: Path) -> None:
    new_body = "旧案线索\n内库那一夜，档上的墨点是后加的。"
    item = _propose(notebook, action="edit", id=NOTE_1, body=new_body)["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.edit", {"noteId": NOTE_1},
        {"noteId": NOTE_1, "before": {"body": NOTE_1_BODY}, "after": {"body": new_body}},
        {"noteId": NOTE_1, "before": {"body": NOTE_1_BODY}},
    )

    client = TestClient(create_app(notebook))
    before = cast(dict[str, Any], _note(notebook, NOTE_1))
    assert client.patch(f"/notes/{NOTE_1}", json={"body": new_body}).status_code == 200
    application = {
        "kind": "noteEdit", "noteId": NOTE_1, "before": {"body": NOTE_1_BODY}, "after": {"body": new_body},
        "updatedAt": before["updatedAt"],
    }
    assert _adopt(client, item, application).status_code == 200
    edited = cast(dict[str, Any], _note(notebook, NOTE_1))
    assert edited["body"] == new_body
    assert edited["updatedAt"] != before["updatedAt"]

    # 撤回：照原文写回去，**连最后修改时间**（记录里那一格）——笔记按它排，回到列表里原来那一格。整张一样。
    assert client.patch(f"/notes/{NOTE_1}", json={"body": NOTE_1_BODY, "updatedAt": application["updatedAt"]}).status_code == 200
    _revert(client, item)
    assert _note(notebook, NOTE_1) == before


def test_move_a_note_then_undo(notebook: Path) -> None:
    before = cast(dict[str, Any], _note(notebook, NOTE_2))
    item = _propose(notebook, action="move", id=NOTE_2, folder_id=FOLDER_B)["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.move", {"noteId": NOTE_2}, {"noteId": NOTE_2, "folderId": FOLDER_B},
        {"exists": True, "noteId": NOTE_2, "folderId": None},
    )

    client = TestClient(create_app(notebook))
    assert client.put(f"/notes/{NOTE_2}/location", json={"folderId": FOLDER_B}).status_code == 200
    application = {"kind": "noteMove", "noteId": NOTE_2, "before": {"folderId": None}, "after": {"folderId": FOLDER_B}}
    assert _adopt(client, item, application).status_code == 200
    assert cast(dict[str, Any], _note(notebook, NOTE_2))["folderId"] == FOLDER_B

    assert client.put(f"/notes/{NOTE_2}/location", json={"folderId": None}).status_code == 200
    _revert(client, item)
    # 挪不算改了它：一来一回，整张一样（连最后修改时间）。
    assert _note(notebook, NOTE_2) == before


def test_move_without_a_folder_goes_back_to_the_top_level(notebook: Path) -> None:
    item = _propose(notebook, action="move", id=NOTE_1, folder_id="")["item"]
    assert (item["payload"], item["base"]["folderId"]) == ({"noteId": NOTE_1, "folderId": None}, FOLDER_A)


def test_remove_a_note_then_undo_brings_back_every_field(notebook: Path) -> None:
    before = cast(dict[str, Any], _note(notebook, NOTE_1))
    order = [note["id"] for note in _notes(notebook)]
    assert order == [NOTE_2, NOTE_1]
    item = _propose(notebook, action="remove", id=NOTE_1)["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("note.remove", {"noteId": NOTE_1}, {})
    assert item["base"] == {
        "exists": True, "noteId": NOTE_1, "body": NOTE_1_BODY, "folderId": FOLDER_A, **NOTE_1_TIMES,
    }

    client = TestClient(create_app(notebook))
    assert client.delete(f"/notes/{NOTE_1}").status_code == 200
    application = {"kind": "noteRemove", "noteId": NOTE_1, "body": NOTE_1_BODY, "folderId": FOLDER_A, **NOTE_1_TIMES}
    assert _adopt(client, item, application).status_code == 200
    assert _note(notebook, NOTE_1) is None

    # 撤回：照采纳记录一样不少地建回来（`NoteCreate` 收 createdAt / updatedAt）。
    restored = {key: application[key] for key in ("body", "folderId", "createdAt", "updatedAt")}
    assert client.post("/notes", json={"id": NOTE_1, **restored}).status_code == 200
    _revert(client, item)
    assert _note(notebook, NOTE_1) == before
    # 列表按最后修改时间排：放回来的那一条回到原来的位置，没有跳到最前面。
    assert [note["id"] for note in _notes(notebook)] == order


def test_add_a_folder_then_undo(notebook: Path) -> None:
    item = _propose(notebook, action="add_folder", title="  南市  ", parent_id=FOLDER_A)["item"]
    folder_id = item["payload"]["folderId"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.folder.add", {"folderId": folder_id}, {"folderId": folder_id, "title": "南市", "parentId": FOLDER_A},
        {"exists": False, "folderId": folder_id},
    )

    client = TestClient(create_app(notebook))
    assert client.post("/note-folders", json={"id": folder_id, "title": "南市", "parentId": FOLDER_A}).status_code == 200
    application = {"kind": "noteFolderAdd", "folderId": folder_id, "title": "南市", "parentId": FOLDER_A}
    assert _adopt(client, item, application).status_code == 200
    assert _folders(notebook)[folder_id] == {"id": folder_id, "title": "南市", "parentId": FOLDER_A}

    assert client.delete(f"/note-folders/{folder_id}").status_code == 200
    _revert(client, item)
    assert folder_id not in _folders(notebook)


def test_rename_a_folder_then_undo(notebook: Path) -> None:
    item = _propose(notebook, action="rename_folder", id=FOLDER_A, title="旧稿（整理过）")["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.folder.rename", {"folderId": FOLDER_A},
        {"folderId": FOLDER_A, "before": {"title": "旧稿"}, "after": {"title": "旧稿（整理过）"}},
        {"folderId": FOLDER_A, "before": {"title": "旧稿"}},
    )

    client = TestClient(create_app(notebook))
    assert client.patch(f"/note-folders/{FOLDER_A}", json={"title": "旧稿（整理过）"}).status_code == 200
    application = {"kind": "noteFolderRename", "folderId": FOLDER_A, "before": {"title": "旧稿"}, "after": {"title": "旧稿（整理过）"}}
    assert _adopt(client, item, application).status_code == 200
    assert _folders(notebook)[FOLDER_A]["title"] == "旧稿（整理过）"

    assert client.patch(f"/note-folders/{FOLDER_A}", json={"title": "旧稿"}).status_code == 200
    _revert(client, item)
    assert _folders(notebook)[FOLDER_A]["title"] == "旧稿"


def test_move_a_folder_then_undo(notebook: Path) -> None:
    item = _propose(notebook, action="move_folder", id=FOLDER_B)["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "note.folder.move", {"folderId": FOLDER_B}, {"folderId": FOLDER_B, "parentId": None},
        {"exists": True, "folderId": FOLDER_B, "parentId": FOLDER_A},
    )

    client = TestClient(create_app(notebook))
    assert client.put(f"/note-folders/{FOLDER_B}/location", json={"parentId": None}).status_code == 200
    application = {"kind": "noteFolderMove", "folderId": FOLDER_B, "before": {"parentId": FOLDER_A}, "after": {"parentId": None}}
    assert _adopt(client, item, application).status_code == 200
    assert _folders(notebook)[FOLDER_B]["parentId"] is None

    assert client.put(f"/note-folders/{FOLDER_B}/location", json={"parentId": FOLDER_A}).status_code == 200
    _revert(client, item)
    assert _folders(notebook)[FOLDER_B]["parentId"] == FOLDER_A
    # 底下的跟着走、跟着回来。
    assert _folders(notebook)[FOLDER_C]["parentId"] == FOLDER_B


def test_remove_an_empty_folder_then_undo_brings_it_back_in_place(notebook: Path) -> None:
    before = _folders(notebook)[FOLDER_C]
    item = _propose(notebook, action="remove_folder", id=FOLDER_C)["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("note.folder.remove", {"folderId": FOLDER_C}, {})
    assert item["base"] == {"exists": True, "folderId": FOLDER_C, "title": "空的", "parentId": FOLDER_B}

    client = TestClient(create_app(notebook))
    assert client.delete(f"/note-folders/{FOLDER_C}").status_code == 200
    application = {"kind": "noteFolderRemove", "folderId": FOLDER_C, "title": "空的", "parentId": FOLDER_B}
    assert _adopt(client, item, application).status_code == 200
    assert FOLDER_C not in _folders(notebook)

    assert client.post("/note-folders", json={"id": FOLDER_C, "title": "空的", "parentId": FOLDER_B}).status_code == 200
    _revert(client, item)
    assert _folders(notebook)[FOLDER_C] == before


# ---------------------------------------------------------------------------
# 提议那一刻就拒
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("arguments", "fragment"),
    [
        pytest.param({"action": "remove_folder", "id": FOLDER_A}, "这个文件夹里还有 1 条笔记、1 个子文件夹", id="remove_folder 非空"),
        pytest.param({"action": "remove_folder", "id": FOLDER_B}, "这个文件夹里还有 0 条笔记、1 个子文件夹", id="remove_folder 只有子文件夹"),
        pytest.param({"action": "move", "id": NOTE_2, "folder_id": MISSING}, f"找不到文件夹「{MISSING}」", id="move 进不存在的文件夹"),
        pytest.param({"action": "add", "body": "新的", "folder_id": MISSING}, f"找不到文件夹「{MISSING}」", id="add 进不存在的文件夹"),
        pytest.param({"action": "add_folder", "title": "新的", "parent_id": MISSING}, f"找不到文件夹「{MISSING}」", id="add_folder 挂在不存在的文件夹下"),
        pytest.param({"action": "move_folder", "id": FOLDER_A, "parent_id": MISSING}, f"找不到文件夹「{MISSING}」", id="move_folder 挂到不存在的文件夹下"),
        pytest.param({"action": "move_folder", "id": FOLDER_A, "parent_id": FOLDER_C}, "不能挪进它自己，也不能挪进它下面的文件夹", id="move_folder 挪进子孙"),
        pytest.param({"action": "move_folder", "id": FOLDER_A, "parent_id": FOLDER_A}, "不能挪进它自己，也不能挪进它下面的文件夹", id="move_folder 挪进自己"),
        pytest.param({"action": "edit", "id": NOTE_1, "body": NOTE_1_BODY}, "一字不差，没有改动", id="edit 没改"),
        pytest.param({"action": "rename_folder", "id": FOLDER_A, "title": " 旧稿 "}, "文件夹名字没有变化", id="rename_folder 没改"),
        pytest.param({"action": "move", "id": NOTE_1, "folder_id": FOLDER_A}, "已经在这个文件夹里了", id="move 到原地"),
        pytest.param({"action": "move", "id": NOTE_2}, "已经在最外层了", id="move 最外层到最外层"),
        pytest.param({"action": "move_folder", "id": FOLDER_B, "parent_id": FOLDER_A}, "已经挂在那个文件夹下了", id="move_folder 到原地"),
        pytest.param({"action": "move_folder", "id": FOLDER_A}, "已经在最外层了", id="move_folder 最外层到最外层"),
        pytest.param({"action": "add", "body": "  \n "}, "笔记正文不能为空", id="add 正文空白"),
        pytest.param({"action": "edit", "id": NOTE_1, "body": " "}, "笔记正文不能为空", id="edit 正文空白"),
        pytest.param({"action": "add_folder", "title": "  "}, "文件夹名字不能为空", id="add_folder 名字空白"),
        pytest.param({"action": "rename_folder", "id": FOLDER_A, "title": "  "}, "文件夹名字不能为空", id="rename_folder 名字空白"),
        # 缺格和查不到要分得开（判据规矩二）：删掉缺格那一道，这几条从「要给」变成「找不到」。
        pytest.param({"action": "add"}, "新建笔记、改笔记正文要给 body", id="add 没给 body"),
        pytest.param({"action": "edit", "body": "新的"}, "改笔记正文要给 id（笔记 id）", id="edit 没给 id"),
        pytest.param({"action": "rename_folder", "title": "新的"}, "给文件夹改名要给 id（文件夹 id）", id="rename_folder 没给 id"),
        pytest.param({"action": "add_folder"}, "新建文件夹、给文件夹改名要给 title", id="add_folder 没给 title"),
        pytest.param({"action": "add", "id": NOTE_1, "body": "新的"}, "不接受 id", id="add 给了 id"),
        pytest.param({"action": "edit", "id": MISSING, "body": "新的"}, f"找不到笔记「{MISSING}」", id="edit 查不到笔记"),
        pytest.param({"action": "remove", "id": MISSING}, f"找不到笔记「{MISSING}」", id="remove 查不到笔记"),
        pytest.param({"action": "rename_folder", "id": MISSING, "title": "新的"}, f"找不到文件夹「{MISSING}」", id="rename_folder 查不到文件夹"),
    ],
)
def test_refusals_say_what_is_wrong(notebook: Path, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(notebook, **arguments)
    assert result.get("error") == "invalid_target", result
    assert fragment in result["message"]
    assert list_items(notebook) == []


def test_a_folder_proposed_but_not_adopted_cannot_be_used_yet(notebook: Path) -> None:
    """放进 / 挪进这一轮刚提议、还没采纳的新文件夹：说清是清单第几条、先请作者采纳那一条，不做链式提议（同 `_raise_if_pending`）。"""
    new_folder = _propose(notebook, action="add_folder", title="南市")["item"]["payload"]["folderId"]
    for arguments in (
        {"action": "add", "body": "新的", "folder_id": new_folder},
        {"action": "move", "id": NOTE_2, "folder_id": new_folder},
        {"action": "move_folder", "id": FOLDER_A, "parent_id": new_folder},
        {"action": "rename_folder", "id": new_folder, "title": "北市"},
    ):
        result = _propose(notebook, **arguments)
        assert result.get("error") == "invalid_target", arguments
        assert "清单第 1 条「新建笔记文件夹：南市」" in result["message"] and "先请作者采纳那一条" in result["message"], result
    assert [item["kind"] for item in list_items(notebook)] == ["note.folder.add"]


def test_a_note_proposed_but_not_adopted_cannot_be_edited_yet(notebook: Path) -> None:
    new_note = _propose(notebook, action="add", body="南市火起\n去查城门。")["item"]["payload"]["noteId"]
    result = _propose(notebook, action="edit", id=new_note, body="南市火起\n改过了。")
    assert result.get("error") == "invalid_target"
    assert "清单第 1 条「新建笔记：南市火起」" in result["message"] and "先请作者采纳那一条" in result["message"]


# ---------------------------------------------------------------------------
# 采纳记录逐格核
# ---------------------------------------------------------------------------


def _cases() -> dict[str, tuple[dict[str, Any], dict[str, Any], list[tuple[str, dict[str, Any]]]]]:
    """每一类：提议的参数、对的采纳记录、一串错的（各错一格）。对的那一条最后也要过——错的被拒是因为那一格，不是因为别的。"""
    return {
        "noteAdd": (
            {"action": "add", "body": "新的", "folder_id": FOLDER_A},
            {"kind": "noteAdd", "folderId": FOLDER_A, "body": "新的"},
            [
                ("body is not the proposal", {"body": "别的"}),
                ("folder is not the proposal", {"folderId": FOLDER_B}),
                ("folder of a wrong type", {"folderId": 1}),
            ],
        ),
        "noteEdit": (
            {"action": "edit", "id": NOTE_1, "body": "新的"},
            {"kind": "noteEdit", "noteId": NOTE_1, "before": {"body": NOTE_1_BODY}, "after": {"body": "新的"}, "updatedAt": "2026-10-15T00:00:00Z"},
            [
                ("another note", {"noteId": NOTE_2}),
                ("no time to put back", {"updatedAt": ""}),
                ("time of a wrong type", {"updatedAt": 1}),
                ("after is not the proposal", {"after": {"body": "别的"}}),
                ("before not an object", {"before": NOTE_1_BODY}),
                ("after with an extra key", {"after": {"body": "新的", "folderId": None}}),
            ],
        ),
        "noteMove": (
            {"action": "move", "id": NOTE_2, "folder_id": FOLDER_B},
            {"kind": "noteMove", "noteId": NOTE_2, "before": {"folderId": None}, "after": {"folderId": FOLDER_B}},
            [
                ("another note", {"noteId": NOTE_1}),
                ("after is not the proposal", {"after": {"folderId": FOLDER_A}}),
                ("after is the top level", {"after": {"folderId": None}}),
                ("before missing its key", {"before": {}}),
            ],
        ),
        "noteRemove": (
            {"action": "remove", "id": NOTE_1},
            {"kind": "noteRemove", "noteId": NOTE_1, "body": NOTE_1_BODY, "folderId": FOLDER_A, **NOTE_1_TIMES},
            [
                ("another note", {"noteId": NOTE_2}),
                ("no updatedAt", {"updatedAt": ""}),
                ("createdAt of a wrong type", {"createdAt": None}),
                ("body of a wrong type", {"body": None}),
            ],
        ),
        "noteFolderAdd": (
            {"action": "add_folder", "title": "南市", "parent_id": FOLDER_A},
            {"kind": "noteFolderAdd", "title": "南市", "parentId": FOLDER_A},
            [
                ("title is not the proposal", {"title": "北市"}),
                ("parent is not the proposal", {"parentId": None}),
                ("folder id missing", {"folderId": None}),
            ],
        ),
        "noteFolderRename": (
            {"action": "rename_folder", "id": FOLDER_A, "title": "新名"},
            {"kind": "noteFolderRename", "folderId": FOLDER_A, "before": {"title": "旧稿"}, "after": {"title": "新名"}},
            [
                ("another folder", {"folderId": FOLDER_B}),
                ("after is not the proposal", {"after": {"title": "别的名"}}),
                ("before not an object", {"before": "旧稿"}),
            ],
        ),
        "noteFolderMove": (
            {"action": "move_folder", "id": FOLDER_B},
            {"kind": "noteFolderMove", "folderId": FOLDER_B, "before": {"parentId": FOLDER_A}, "after": {"parentId": None}},
            [
                ("another folder", {"folderId": FOLDER_C}),
                ("after is not the proposal", {"after": {"parentId": FOLDER_C}}),
                ("after is itself", {"after": {"parentId": FOLDER_B}}),
            ],
        ),
        "noteFolderRemove": (
            {"action": "remove_folder", "id": FOLDER_C},
            {"kind": "noteFolderRemove", "folderId": FOLDER_C, "title": "空的", "parentId": FOLDER_B},
            [
                ("another folder", {"folderId": FOLDER_B}),
                ("title of a wrong type", {"title": None}),
            ],
        ),
    }


@pytest.mark.parametrize("kind", list(_cases()))
def test_every_field_of_the_undo_record_is_checked(notebook: Path, kind: str) -> None:
    arguments, good, wrongs = _cases()[kind]
    item = _propose(notebook, **arguments)["item"]
    # 新建的那两类：id 是提议铸的，从提议里取。
    if kind == "noteAdd":
        good = {**good, "noteId": item["payload"]["noteId"]}
    if kind == "noteFolderAdd":
        good = {**good, "folderId": item["payload"]["folderId"]}
    other_kind = (
        {"kind": "noteFolderRemove", "folderId": FOLDER_C, "title": "空的", "parentId": FOLDER_B} if kind != "noteFolderRemove"
        else {"kind": "noteRemove", "noteId": NOTE_1, "body": NOTE_1_BODY, "folderId": FOLDER_A, **NOTE_1_TIMES}
    )
    missing_key = next(key for key in good if key != "kind")
    client = TestClient(create_app(notebook))
    for label, application in [
        *((label, {**good, **change}) for label, change in wrongs),
        ("extra field", {**good, "position": 0}),
        ("missing field", {key: value for key, value in good.items() if key != missing_key}),
        ("other kind", other_kind),
    ]:
        response = _adopt(client, item, application)
        assert response.status_code == 422, (label, response.text)
        assert response.json()["error"] == "bad_application", label
        assert _status(notebook, item) == "pending", label
    adopted = _adopt(client, item, good)
    assert adopted.status_code == 200, adopted.text
    assert _status(notebook, item) == "adopted"


@pytest.mark.parametrize(
    ("arguments", "remove", "application", "error"),
    [
        pytest.param(
            {"action": "edit", "id": NOTE_2, "body": "新的"}, f"/notes/{NOTE_2}",
            {"kind": "noteEdit", "noteId": NOTE_2, "before": {"body": NOTE_2_BODY}, "after": {"body": "新的"}, "updatedAt": "2026-10-15T00:00:00Z"},
            "note_missing", id="改正文的笔记被作者删了",
        ),
        pytest.param(
            {"action": "move", "id": NOTE_2, "folder_id": FOLDER_C}, f"/notes/{NOTE_2}",
            {"kind": "noteMove", "noteId": NOTE_2, "before": {"folderId": None}, "after": {"folderId": FOLDER_C}},
            "note_missing", id="要挪的笔记被作者删了",
        ),
        pytest.param(
            {"action": "move", "id": NOTE_2, "folder_id": FOLDER_C}, f"/note-folders/{FOLDER_C}",
            {"kind": "noteMove", "noteId": NOTE_2, "before": {"folderId": None}, "after": {"folderId": FOLDER_C}},
            "note_folder_missing", id="挪进的文件夹没了",
        ),
        pytest.param(
            {"action": "add", "body": "新的", "folder_id": FOLDER_C}, f"/note-folders/{FOLDER_C}",
            {"kind": "noteAdd", "folderId": FOLDER_C, "body": "新的"},
            "note_folder_missing", id="放进的文件夹没了",
        ),
        pytest.param(
            {"action": "rename_folder", "id": FOLDER_C, "title": "新名"}, f"/note-folders/{FOLDER_C}",
            {"kind": "noteFolderRename", "folderId": FOLDER_C, "before": {"title": "空的"}, "after": {"title": "新名"}},
            "note_folder_missing", id="改名的文件夹没了",
        ),
        pytest.param(
            {"action": "move_folder", "id": FOLDER_C, "parent_id": FOLDER_A}, f"/note-folders/{FOLDER_C}",
            {"kind": "noteFolderMove", "folderId": FOLDER_C, "before": {"parentId": FOLDER_B}, "after": {"parentId": FOLDER_A}},
            "note_folder_missing", id="要挪的文件夹没了",
        ),
        pytest.param(
            {"action": "add_folder", "title": "南市", "parent_id": FOLDER_C}, f"/note-folders/{FOLDER_C}",
            {"kind": "noteFolderAdd", "title": "南市", "parentId": FOLDER_C},
            "note_folder_missing", id="挂在下面的文件夹没了",
        ),
    ],
)
def test_adopting_when_the_thing_is_gone_is_refused(
    notebook: Path, arguments: dict[str, Any], remove: str, application: dict[str, Any], error: str,
) -> None:
    item = _propose(notebook, **arguments)["item"]
    if application["kind"] == "noteAdd":
        application = {**application, "noteId": item["payload"]["noteId"]}
    if application["kind"] == "noteFolderAdd":
        application = {**application, "folderId": item["payload"]["folderId"]}
    client = TestClient(create_app(notebook))
    assert client.delete(remove).status_code == 200
    refused = _adopt(client, item, application)
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"] == error
    assert _status(notebook, item) == "pending"


# ---------------------------------------------------------------------------
# 下一轮按名字听得到；建笔记的两个时间
# ---------------------------------------------------------------------------


def test_next_round_hears_notes_and_folders_by_name(notebook: Path) -> None:
    _propose(notebook, thread="names", action="edit", id=NOTE_1, body="旧案线索\n改过。")
    _propose(notebook, thread="names", action="add", body="南市火起\n去查城门。")
    _propose(notebook, thread="names", action="rename_folder", id=FOLDER_A, title="旧稿（整理过）")
    _propose(notebook, thread="names", action="add_folder", title="南市")
    text = agent_module._proposal_outcomes(load_work(notebook), str(notebook), "names")
    assert text is not None
    for line in ("note.edit｜旧案线索｜还在待定", "note.add｜南市火起｜还在待定", "note.folder.rename｜旧稿｜还在待定", "note.folder.add｜南市｜还在待定"):
        assert line in text, text


def test_note_create_rejects_a_time_that_is_not_a_time(notebook: Path) -> None:
    client = TestClient(create_app(notebook))
    response = client.post("/notes", json={"id": "01JG00000000000000000000N3", "updatedAt": "上周三"})
    assert response.status_code == 422
    assert response.json()["error"] == "constraint_violated"
    assert _note(notebook, "01JG00000000000000000000N3") is None
