"""作者直接改提议（作者 10-15 第 4 条：「当前提议卡片除了保留原本 ai 提议的原始内容备份外，用户可以直接在上面修改提议文本，这个会做
持久化；用户点击采纳时会直接采纳用户改过的版本进行应用」）——后端那一半。

`PATCH /change-items/{id}/payload` 存改过的那一份，第一次改时把 AI 那一份存进 `change_item_original`、之后再改不动它；
`POST /change-items/{id}/payload/reset` 换回 AI 原稿。读出去每一条都带 `originalPayload`（没改过是 null）。只有待处理的能改、能恢复
（409 `not_pending`）；改过的那一份要和 AI 那一份同一组键、每一格同一种类型，工具那一侧不许空的文字格不许改空（422 `bad_payload`）。
采纳绑定比的是**现在的** payload（改过的那一份）：前端拿着 AI 原稿交采纳记录要拒。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.agent_tools import propose_chapter_rename
from backend.app import create_app
from backend.change_set import (
    PAYLOAD_NORMALIZED_TEXT,
    PAYLOAD_REQUIRED_TEXT,
    TEXT_NORMALIZERS,
    append_item,
    derived_from_item,
    get_item,
    update_status,
)
from backend.collab import save_round
from backend.storage import load_work

OUTLINE_AI = {"outline": "沈砚夜入巡夜司，领了腰牌。"}
OUTLINE_EDITED = {"outline": "沈砚夜入巡夜司，先挨了一顿训，才领到腰牌。"}


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _outline(package: Path, round_id: str = "r", thread_id: str = "t") -> str:
    """一条「改第一章大纲」的提议（AI 给的是 `OUTLINE_AI`）。"""
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="chapter.outline", target={"chapter_id": "c1"},
        payload=dict(OUTLINE_AI), rationale="补一笔", base={"outline": "旧大纲"},
    )
    return str(item["id"])


def _originals(package: Path) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute("SELECT item_id, payload_json FROM change_item_original ORDER BY item_id")]
    finally:
        conn.close()


def _edit(client: TestClient, item_id: str, payload: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item_id}/payload", json={"payload": payload})


# ---------------------------------------------------------------------------
# 留 AI 原稿
# ---------------------------------------------------------------------------


def test_first_edit_keeps_the_ai_original_and_a_second_edit_does_not_touch_it(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    untouched = client.get(f"/change-items/{item_id}").json()
    assert untouched["originalPayload"] is None and untouched["editedByAuthor"] is False

    first = _edit(client, item_id, OUTLINE_EDITED)
    assert first.status_code == 200, first.text
    assert first.json()["payload"] == OUTLINE_EDITED
    assert first.json()["originalPayload"] == OUTLINE_AI
    assert first.json()["editedByAuthor"] is True

    again = {"outline": "沈砚夜入巡夜司。"}
    second = _edit(client, item_id, again)
    assert second.status_code == 200, second.text
    # 变异点：第二次改把原稿也覆盖成第一次改的那一份。
    assert second.json()["originalPayload"] == OUTLINE_AI
    assert second.json()["payload"] == again
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["originalPayload"] == OUTLINE_AI and stored["payload"] == again
    assert len(_originals(seeded)) == 1


def test_every_read_carries_the_original(seeded: Path, client: TestClient) -> None:
    """列表、按轮读、读一条：改过的那一条都带原稿，没改过的是 null。"""
    edited_id, plain_id = _outline(seeded), _outline(seeded, round_id="r2")
    assert _edit(client, edited_id, OUTLINE_EDITED).status_code == 200
    reads = [
        *client.get("/change-items").json(),
        *client.get("/change-sets/r/items").json(),
        *client.get("/change-sets/r2/items").json(),
        client.get(f"/change-items/{edited_id}").json(),
        client.get(f"/change-items/{plain_id}").json(),
    ]
    assert {(one["id"], str(one["originalPayload"])) for one in reads} == {
        (edited_id, str(OUTLINE_AI)), (plain_id, "None"),
    }


# ---------------------------------------------------------------------------
# 恢复 AI 原稿
# ---------------------------------------------------------------------------


def test_reset_puts_the_ai_original_back(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    _edit(client, item_id, {"outline": "又改了一次"})

    reset = client.post(f"/change-items/{item_id}/payload/reset")
    assert reset.status_code == 200, reset.text
    body = reset.json()
    assert body["payload"] == OUTLINE_AI
    assert body["originalPayload"] is None
    assert body["editedByAuthor"] is False
    assert _originals(seeded) == []

    # 恢复以后再改：原稿还是 AI 那一份（不是之前改过的哪一次）。
    again = _edit(client, item_id, {"outline": "恢复以后再改"})
    assert again.json()["originalPayload"] == OUTLINE_AI


def test_reset_of_an_unedited_proposal_changes_nothing(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    before = client.get(f"/change-items/{item_id}").json()
    reset = client.post(f"/change-items/{item_id}/payload/reset")
    assert reset.status_code == 200
    assert reset.json() == before


def test_missing_item_is_404_for_both_routes(client: TestClient) -> None:
    assert _edit(client, "nope", OUTLINE_EDITED).status_code == 404
    assert client.post("/change-items/nope/payload/reset").status_code == 404


# ---------------------------------------------------------------------------
# 只有待处理的能改
# ---------------------------------------------------------------------------


def _adopt_outline(client: TestClient, item_id: str, outline: str) -> Any:
    return client.patch(f"/change-items/{item_id}/status", json={
        "status": "adopted",
        "application": {"kind": "chapterOutline", "chapterId": "c1", "before": "旧大纲", "after": outline},
    })


@pytest.mark.parametrize("status, words", [
    ("adopted", "已经采纳了"), ("rejected", "已经拒了"), ("superseded", "已经被同组的另一条取代了"),
])
def test_only_pending_proposals_can_be_edited(seeded: Path, client: TestClient, status: str, words: str) -> None:
    item_id = _outline(seeded)
    if status == "adopted":
        assert _adopt_outline(client, item_id, OUTLINE_AI["outline"]).status_code == 200
    else:
        update_status(seeded, item_id, status)

    # 变异点：不查状态（已采纳的也能改）。
    response = _edit(client, item_id, OUTLINE_EDITED)
    assert response.status_code == 409, response.text
    assert response.json() == {"error": "not_pending", "detail": f"这条提议{words}，只有待处理的能改"}
    stored = get_item(seeded, item_id)
    assert stored is not None
    assert stored["payload"] == OUTLINE_AI and stored["editedByAuthor"] is False and stored["originalPayload"] is None
    assert _originals(seeded) == []


def test_only_pending_proposals_can_be_reset(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    assert _adopt_outline(client, item_id, OUTLINE_EDITED["outline"]).status_code == 200

    response = client.post(f"/change-items/{item_id}/payload/reset")
    assert response.status_code == 409, response.text
    assert response.json() == {"error": "not_pending", "detail": "这条提议已经采纳了，只有待处理的能恢复 AI 原稿"}
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["payload"] == OUTLINE_EDITED and stored["originalPayload"] == OUTLINE_AI


def test_structure_proposals_still_answer_payload_not_editable_first(seeded: Path, client: TestClient) -> None:
    """结构类照旧 422 `payload_not_editable`（就算已经拒了，也先说「这一类不能改」）。~~拿改章名当例子~~：10-16 起它能改新章名，换成挪章。"""
    item = append_item(seeded, thread_id="t", round_id="r", kind="chapter.move", target={},
                       payload={"chapterId": "c1", "volumeId": None, "afterId": None}, rationale="r", base={})
    update_status(seeded, str(item["id"]), "rejected")
    response = _edit(client, str(item["id"]), {"chapterId": "c1", "volumeId": None, "afterId": "c2"})
    assert response.status_code == 422
    assert response.json()["error"] == "payload_not_editable"


# ---------------------------------------------------------------------------
# 改章名：只许改新章名那一格（作者 10-16）
# ---------------------------------------------------------------------------


def _chapter_rename(package: Path) -> tuple[str, str, str]:
    """AI 真提一条「第一章改名」（走工具，payload 是工具给的那个形状）。交回（条目 id、现在的章名、AI 给的新章名）。"""
    old_title = str(load_work(package)["chapters"][0]["title"])
    chapter_id = str(load_work(package)["chapters"][0]["id"])
    result = propose_chapter_rename(str(package), "t", "r", chapter_id, "夜漏未尽", "换个更有夜色的名字")
    return str(result["item"]["id"]), old_title, "夜漏未尽"


def _adopt_rename(client: TestClient, package: Path, item_id: str, before: str, after: str) -> Any:
    """照前端采纳那一步：先把章名写进书（`PATCH /chapters/{id}`），再记采纳（采纳记录的新名字要和提议对得上）。"""
    chapter_id = str(load_work(package)["chapters"][0]["id"])
    assert client.patch(f"/chapters/{chapter_id}", json={"title": after}).status_code == 200
    return client.patch(f"/change-items/{item_id}/status", json={
        "status": "adopted",
        "application": {"kind": "chapterRename", "chapterId": chapter_id, "before": {"title": before}, "after": {"title": after}},
    })


def test_chapter_rename_new_title_can_be_edited_and_adopting_writes_the_edited_title(seeded: Path, client: TestClient) -> None:
    item_id, old_title, ai_title = _chapter_rename(seeded)
    chapter_id = str(load_work(seeded)["chapters"][0]["id"])

    # 变异点：改章名照旧整类不收（`payload_not_editable`）。
    edited = _edit(client, item_id, {"chapterId": chapter_id, "title": "夜漏将尽"})
    assert edited.status_code == 200, edited.text
    assert edited.json()["payload"] == {"chapterId": chapter_id, "title": "夜漏将尽"}
    assert edited.json()["originalPayload"] == {"chapterId": chapter_id, "title": ai_title}

    # 拿 AI 给的那个名字交采纳：对不上，拒。
    refused = client.patch(f"/change-items/{item_id}/status", json={
        "status": "adopted",
        "application": {"kind": "chapterRename", "chapterId": chapter_id, "before": {"title": old_title}, "after": {"title": ai_title}},
    })
    assert refused.status_code == 422, refused.text

    adopted = _adopt_rename(client, seeded, item_id, old_title, "夜漏将尽")
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["status"] == "adopted"
    assert next(one for one in client.get("/work").json()["chapters"] if one["id"] == chapter_id)["title"] == "夜漏将尽"


@pytest.mark.parametrize("edited, detail", [
    # 变异点：放开成什么键都能改（`PAYLOAD_EDITABLE_ONLY` 不查）。
    ({"chapterId": "c2", "title": "夜漏将尽"}, "这一条只能改新章名（「title」），「chapterId」得和 AI 给的一样"),
    ({"chapterId": "c2", "title": "夜漏未尽"}, "这一条只能改新章名（「title」），「chapterId」得和 AI 给的一样"),
])
def test_chapter_rename_can_only_change_the_new_title(seeded: Path, client: TestClient, edited: dict[str, Any], detail: str) -> None:
    item_id, _old, ai_title = _chapter_rename(seeded)
    chapter_id = str(load_work(seeded)["chapters"][0]["id"])
    assert chapter_id != "c2"

    response = _edit(client, item_id, edited)
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_payload", "detail": detail}
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["payload"] == {"chapterId": chapter_id, "title": ai_title} and stored["editedByAuthor"] is False


@pytest.mark.parametrize("title, detail", [
    ("", "「title」这一格不能是空的"),
    ("   ", "「title」这一格不能是空的"),
    # 采纳时写章名会再规整一次：没规整的存进来，书里写的就和采纳记录对不上，撤回判它「被改过了」。
    ("第五章 夜漏将尽", "「title」这一格前后不留空白，也不带「第几章」那一截（章号是系统排的）"),
    ("夜漏将尽 ", "「title」这一格前后不留空白，也不带「第几章」那一截（章号是系统排的）"),
])
def test_chapter_rename_new_title_cannot_be_emptied_or_unnormalized(seeded: Path, client: TestClient, title: str, detail: str) -> None:
    item_id, _old, _ai = _chapter_rename(seeded)
    chapter_id = str(load_work(seeded)["chapters"][0]["id"])

    response = _edit(client, item_id, {"chapterId": chapter_id, "title": title})
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_payload", "detail": detail}


def test_beat_title_can_be_edited_but_not_left_with_surrounding_blanks(seeded: Path, client: TestClient) -> None:
    """改节拍标题（`beat.fields`）本来就收；新标题首尾不留空白（采纳时 `renameBeat` 会 trim，留着的话书里和采纳记录对不上）。"""
    payload = {"beatId": "b1", "before": {"title": "雨停"}, "after": {"title": "雨歇"}}
    item = append_item(seeded, thread_id="t", round_id="r", kind="beat.fields", target={"beatId": "b1"}, payload=payload,
                       rationale="r", base={"chapterId": "c1", "before": {"title": "雨停"}})
    ok = _edit(client, str(item["id"]), {**payload, "after": {"title": "雨将歇"}})
    assert ok.status_code == 200, ok.text
    # 变异点：不查首尾空白。
    blank = _edit(client, str(item["id"]), {**payload, "after": {"title": "雨将歇 "}})
    assert blank.status_code == 422, blank.text
    assert blank.json() == {"error": "bad_payload", "detail": "「after.title」这一格前后不留空白"}
    # 只改颜色的那一种没有标题这一格，不查（形状照旧查）。
    colored = append_item(seeded, thread_id="t", round_id="r2", kind="beat.fields", target={"beatId": "b1"},
                          payload={"beatId": "b1", "before": {"color": "#d4679a"}, "after": {"color": "#5b8def"}}, rationale="r", base={})
    assert _edit(client, str(colored["id"]), {"beatId": "b1", "before": {"color": "#d4679a"}, "after": {"color": "#5b8dee"}}).status_code == 200


# ---------------------------------------------------------------------------
# 查形状
# ---------------------------------------------------------------------------

MATERIAL_EDIT_AI = {"materialId": "m1", "before": {"body": "旧"}, "after": {"body": "新", "title": "资料"}}


@pytest.mark.parametrize("edited, detail", [
    ({"materialId": "m1", "before": {"body": "旧"}}, "少了「after」这一格（AI 给的那一份有）"),
    ({**MATERIAL_EDIT_AI, "note": "多一格"}, "多了「note」这一格（AI 给的那一份没有）"),
    ({**MATERIAL_EDIT_AI, "after": {"body": "新"}}, "少了「after.title」这一格（AI 给的那一份有）"),
    ({**MATERIAL_EDIT_AI, "after": {"body": "新", "title": "资料", "useWhen": "多"}}, "多了「after.useWhen」这一格（AI 给的那一份没有）"),
    ({**MATERIAL_EDIT_AI, "after": {"body": 7, "title": "资料"}}, "「after.body」应该是文字，改成了数字"),
    ({**MATERIAL_EDIT_AI, "after": None}, "「after」应该是一组格子，改成了空值"),
    ({**MATERIAL_EDIT_AI, "materialId": ["m1"]}, "「materialId」应该是文字，改成了列表"),
])
def test_edit_must_keep_the_keys_and_types_of_the_ai_payload(
    seeded: Path, client: TestClient, edited: dict[str, Any], detail: str,
) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="material.edit", target={"id": "m1"},
                       payload=MATERIAL_EDIT_AI, rationale="r", base={})
    response = _edit(client, str(item["id"]), edited)
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_payload", "detail": detail}
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["payload"] == MATERIAL_EDIT_AI and stored["editedByAuthor"] is False
    assert _originals(seeded) == []


def test_shape_is_checked_against_the_ai_original_not_the_last_edit(seeded: Path, client: TestClient) -> None:
    """第二次改比的还是 AI 那一份：第一次改得对，第二次少一格照样拒。"""
    item = append_item(seeded, thread_id="t", round_id="r", kind="material.edit", target={"id": "m1"},
                       payload=MATERIAL_EDIT_AI, rationale="r", base={})
    first = {**MATERIAL_EDIT_AI, "after": {"body": "作者写的", "title": "资料"}}
    assert _edit(client, str(item["id"]), first).status_code == 200
    response = _edit(client, str(item["id"]), {**MATERIAL_EDIT_AI, "after": {"body": "再改"}})
    assert response.status_code == 422
    assert response.json()["detail"] == "少了「after.title」这一格（AI 给的那一份有）"
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["payload"] == first


def test_a_list_keeps_its_element_types_but_may_change_length(seeded: Path, client: TestClient) -> None:
    payload = {"aliases": ["阿砚", "沈二"]}
    item = append_item(seeded, thread_id="t", round_id="r", kind="card.fields", target={"kind": "concept", "id": "k1"},
                       payload=payload, rationale="r", base={})
    assert _edit(client, str(item["id"]), {"aliases": ["阿砚"]}).status_code == 200
    response = _edit(client, str(item["id"]), {"aliases": ["阿砚", 3]})
    assert response.status_code == 422
    assert response.json()["detail"] == "「aliases」第 2 项应该是文字，改成了数字"


def test_an_unchanged_edit_is_accepted(seeded: Path, client: TestClient) -> None:
    """改着改着回到原样不拒（采纳时什么都不写也没坏处）。"""
    item_id = _outline(seeded)
    response = _edit(client, item_id, OUTLINE_AI)
    assert response.status_code == 200
    assert response.json()["payload"] == OUTLINE_AI


# ---------------------------------------------------------------------------
# 采纳用改过的
# ---------------------------------------------------------------------------


def test_adopting_the_edited_version_is_accepted(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    response = _adopt_outline(client, item_id, OUTLINE_EDITED["outline"])
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "adopted"
    assert response.json()["application"]["after"] == OUTLINE_EDITED["outline"]
    assert response.json()["originalPayload"] == OUTLINE_AI


def test_adopting_the_ai_original_after_an_edit_is_refused(seeded: Path, client: TestClient) -> None:
    """前端拿着旧的（AI 原稿）交采纳记录：记录和提议对不上，拒，这一条还待处理。"""
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    # 变异点：采纳绑定比原稿。
    response = _adopt_outline(client, item_id, OUTLINE_AI["outline"])
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_application", "detail": "bad_application"}
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "pending" and stored["application"] is None


def test_undo_after_adopting_an_edited_proposal_puts_it_back_with_the_edit(seeded: Path, client: TestClient) -> None:
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    assert _adopt_outline(client, item_id, OUTLINE_EDITED["outline"]).status_code == 200

    undone = client.post(f"/change-items/{item_id}/revert")
    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert body["status"] == "pending" and body["application"] is None
    assert body["payload"] == OUTLINE_EDITED and body["originalPayload"] == OUTLINE_AI and body["editedByAuthor"] is True
    # 放回待处理之后照样能改、能再采纳改过的那一份。
    assert _edit(client, item_id, OUTLINE_EDITED).status_code == 200
    assert _adopt_outline(client, item_id, OUTLINE_EDITED["outline"]).status_code == 200


# ---------------------------------------------------------------------------
# 重新抽卡、删一轮
# ---------------------------------------------------------------------------


def test_rerolling_an_edited_proposal_keeps_it_pending_with_its_edit_and_original(seeded: Path, client: TestClient) -> None:
    # ~~重新抽卡把改过的那一版记成已拒绝（`REROLL_REJECT_NOTE`，作者 10-15）~~：作者 10-28 起几版并行，改过的那一版照旧待处理，是版本 1。
    item_id = _outline(seeded)
    _edit(client, item_id, OUTLINE_EDITED)
    with derived_from_item(item_id):
        fresh = append_item(seeded, thread_id="t", round_id="r2", kind="chapter.outline", target={"chapter_id": "c1"},
                            payload={"outline": "AI 重抽的一版"}, rationale="再来", base={"outline": "旧大纲"})
    old = get_item(seeded, item_id)
    assert old is not None
    assert old["status"] == "pending" and old["outcomeNote"] is None
    assert (old["versionRootId"], old["versionNumber"], fresh["versionRootId"], fresh["versionNumber"]) == (item_id, 1, item_id, 2)
    assert old["payload"] == OUTLINE_EDITED and old["originalPayload"] == OUTLINE_AI and old["editedByAuthor"] is True
    new = get_item(seeded, str(fresh["id"]))
    assert new is not None and new["originalPayload"] is None and new["editedByAuthor"] is False


def test_deleting_the_round_keeps_the_originals_of_its_proposals(seeded: Path, client: TestClient) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart

    for round_id in ("r1", "r2"):
        save_round(
            seeded, thread_id="t", round_id=round_id, focus={"kind": "chapter", "id": "c1"}, user_message=round_id,
            context_text="", messages=[ModelResponse(parts=[TextPart("好")])], tool_calls=[],
        )
    gone, kept = _outline(seeded, round_id="r1"), _outline(seeded, round_id="r2")
    _edit(client, gone, OUTLINE_EDITED)
    _edit(client, kept, OUTLINE_EDITED)

    # ~~删这一轮，它的提议留的 AI 原稿跟着删~~——单 35 起挪进「已删除」，AI 原稿一样不删（撤回删除时原样回来）。
    before = _originals(seeded)
    deleted = client.delete("/agent/threads/t/rounds/r1")
    assert deleted.status_code == 200, deleted.text
    assert _originals(seeded) == before and {row[0] for row in before} == {gone, kept}


# ---------------------------------------------------------------------------
# 工具那一侧不许空的文字格
# ---------------------------------------------------------------------------


def _nested(paths: tuple[str, ...], value: str) -> dict[str, Any]:
    """`("after.title", "body")` → `{"after": {"title": value}, "body": value}`。"""
    payload: dict[str, Any] = {}
    for path in paths:
        *parents, leaf = path.split(".")
        node = payload
        for key in parents:
            node = node.setdefault(key, {})
        node[leaf] = value
    return payload


@pytest.mark.parametrize("kind, path", [
    (kind, path) for kind, paths in sorted(PAYLOAD_REQUIRED_TEXT.items()) for path in paths
])
@pytest.mark.parametrize("blank", ["", "  \n"])
def test_a_text_the_tool_never_leaves_empty_cannot_be_emptied(
    seeded: Path, client: TestClient, kind: str, path: str, blank: str,
) -> None:
    paths = PAYLOAD_REQUIRED_TEXT[kind]
    ai = _nested(paths, "原来的字")
    item = append_item(seeded, thread_id="t", round_id="r", kind=kind, target={"id": "x"}, payload=ai, rationale="r", base={})
    edited = _nested(paths, "改过的字")
    *parents, leaf = path.split(".")
    node = edited
    for key in parents:
        node = node[key]
    node[leaf] = blank

    response = _edit(client, str(item["id"]), edited)
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_payload", "detail": f"「{path}」这一格不能是空的"}
    # 其余几格照样能改。
    assert _edit(client, str(item["id"]), _nested(paths, "改过的字")).status_code == 200


@pytest.mark.parametrize("kind, payload, emptied", [
    ("text.replace", {"text": "原句", "draftIssues": []}, {"text": "", "draftIssues": []}),
    ("chapter.outline", {"outline": "大纲"}, {"outline": ""}),
    ("card.add", {"id": "k9", "title": "新卡", "type": "人物", "description": "说明", "exists_from": None, "exists_until": None},
     {"id": "k9", "title": "新卡", "type": "", "description": "", "exists_from": None, "exists_until": None}),
])
def test_a_text_the_tool_allows_empty_can_be_emptied(
    seeded: Path, client: TestClient, kind: str, payload: dict[str, Any], emptied: dict[str, Any],
) -> None:
    """正文改成空（`text.replace` 给空串就是删那一段）、大纲、设定卡的类型和描述：工具本来就收空的，这里也收。"""
    item = append_item(seeded, thread_id="t", round_id="r", kind=kind, target={"chapter_id": "c1", "anchor": "原句"},
                       payload=payload, rationale="r", base={})
    response = _edit(client, str(item["id"]), emptied)
    assert response.status_code == 200, response.text
    assert response.json()["payload"] == emptied


def test_required_text_paths_name_keys_the_payload_contract_has() -> None:
    """表里每一格的第一段都是合同里那一类 payload 的键（写错一个字就等于没查）。"""
    import json

    contract = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "proposal-payloads.json").read_text(encoding="utf-8"))
    for kind, paths in PAYLOAD_REQUIRED_TEXT.items():
        spec = contract["kinds"][kind]
        keys = {*spec["always"], *spec["nullable"], *spec["omittable"]}
        for path in paths:
            assert path.split(".")[0] in keys, (kind, path)


# ---------------------------------------------------------------------------
# 写书会规整的那几格：没规整的进不来（前端存之前已经规整了，这一道是兜底）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("kind, path, how", [
    (kind, path, how) for kind, (path, how) in sorted(PAYLOAD_NORMALIZED_TEXT.items())
])
@pytest.mark.parametrize("unnormalized", [" 改过的字", "改过的字 ", "改过的字\u00a0"])
def test_a_text_written_normalized_must_come_in_normalized(
    seeded: Path, client: TestClient, kind: str, path: str, how: str, unnormalized: str,
) -> None:
    """表里每一类：首尾带空白（屏幕上打的空格，浏览器在行尾存成不换行空格那一种也算）→ 422；规整过的 → 200。"""
    ai = _nested((path,), "原来的字")
    item = append_item(seeded, thread_id="t", round_id="r", kind=kind, target={"id": "x"}, payload=ai, rationale="r", base={})

    # 变异点：表里拿掉这一类。
    response = _edit(client, str(item["id"]), _nested((path,), unnormalized))
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "bad_payload", "detail": f"「{path}」这一格{TEXT_NORMALIZERS[how][1]}"}
    assert _edit(client, str(item["id"]), _nested((path,), "改过的字")).status_code == 200


def test_normalized_text_paths_name_keys_the_payload_contract_has() -> None:
    """表里每一格的第一段都是合同里那一类 payload 的键（同 `PAYLOAD_REQUIRED_TEXT` 那一条）。"""
    import json

    contract = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "proposal-payloads.json").read_text(encoding="utf-8"))
    for kind, (path, how) in PAYLOAD_NORMALIZED_TEXT.items():
        spec = contract["kinds"][kind]
        assert path.split(".")[0] in {*spec["always"], *spec["nullable"], *spec["omittable"]}, (kind, path)
        assert how in TEXT_NORMALIZERS, (kind, how)


def test_normalized_text_tables_match_on_both_sides() -> None:
    """前端存之前规整的那张表（`frontend/src/agent/proposalEdits.ts` 的 `NORMALIZED_TEXT`）和这里一字不差：两边差了，要么前端存进来被这里
    拒（作者看见「没存上」），要么前端没规整、这里也放进来（书里和采纳记录对不上，撤不回）。"""
    import re

    source = (Path(__file__).resolve().parents[2] / "frontend" / "src" / "agent" / "proposalEdits.ts").read_text(encoding="utf-8")
    block = source[source.index("export const NORMALIZED_TEXT"):]
    block = block[: block.index("};")]
    frontend = {kind: (path, how) for kind, path, how in re.findall(r'"([\w.]+)": \["([\w.]+)", "(\w+)"\]', block)}
    assert frontend, "前端那张表一行都没认出来（写法变了？）"
    assert frontend == dict(PAYLOAD_NORMALIZED_TEXT)
