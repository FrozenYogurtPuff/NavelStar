"""作者自己拆章 / 合章之后撤回一步（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」）：`POST /chapters/structure-undo`。

~~只有 `POST /change-items/{id}/restore-structure` 能撤，要一条 AI 采纳记录~~——作者自己拆合没有采纳记录。前端把拆 / 合那一下回包里的
`before` / `after` 原样带回来；后端核两份是同一下拆合的前后，再走 AI 那一条同一份还原（`manuscript_structure.restore_structure`）。
都走真路由：拆 / 合用 `POST /chapters/{id}/split`、`POST /chapters/merge`，改书也走路由。AI 那一条照旧绿见 `test_restore_structure.py`。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import list_versions
from backend.storage import connect

NEW_CHAPTER_ID = "01J00000000000000000000000"
UNDO = "/chapters/structure-undo"


def _book(client: TestClient) -> dict[str, Any]:
    """整本书（`GET /work`），去掉每一下都会变的 revision。"""
    work = client.get("/work").json()
    work.pop("revision")
    return work


def _text_refs(package: Path) -> list[tuple[Any, ...]]:
    with connect(package) as conn:
        return [tuple(row) for row in conn.execute("SELECT * FROM text_ref ORDER BY id")]


def _versions_bumped(work: dict[str, Any], bumps: dict[str, int]) -> dict[str, Any]:
    """`work` 里那几章的 version 加上 `bumps`（拆 / 合、撤回各给动过正文的那一章加一，同 AI 那一条的测试）。"""
    chapters = [{**chapter, "version": chapter["version"] + bumps.get(chapter["id"], 0)} for chapter in work["chapters"]]
    return {**work, "chapters": chapters}


def _split(client: TestClient) -> dict[str, Any]:
    response = client.post("/chapters/c3/split", json={"newChapterId": NEW_CHAPTER_ID, "offset": 105, "newTitle": "南市"})
    assert response.status_code == 200, response.text
    return response.json()


def _merge_ready(package: Path) -> None:
    """合 c1、c2 之前：两章都有正文、节拍、章纲，一条对应正文从 c1 的节拍连到 c2 的节拍（同 AI 那一条的 `_merge_application`）。直接写库：
    走路由改正文会给 c1 的 version 加一，撤回时被合掉的那一章是重新插回去的（version 从 0 起），比不上。"""
    with connect(package) as conn:
        conn.execute("UPDATE chapter SET text='合章前甲', outline='甲章的章纲' WHERE id='c1'")
        conn.execute("UPDATE chapter SET text='合章前乙', outline='乙章的章纲' WHERE id='c2'")
        conn.execute("UPDATE beat SET range_start=0, range_end=3 WHERE id='b1'")
        conn.execute("UPDATE beat SET range_start=0, range_end=3 WHERE id='b3'")
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b1', to_chapter_id='c2', to_beat_id='b3' WHERE id='ref-n1-1'"
        )
        conn.commit()


def _merge(client: TestClient) -> dict[str, Any]:
    response = client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c2"})
    assert response.status_code == 200, response.text
    return response.json()


def _undo(client: TestClient, kind: str, change: dict[str, Any]) -> Any:
    return client.post(UNDO, json={"kind": kind, "before": change["before"], "after": change["after"]})


def test_undo_an_authors_chapter_split_puts_the_book_back(seeded: Path) -> None:
    """拆一章 → 用回包撤回：章（标题、正文、章纲、先后）、节拍、对应正文和拆之前一样，拆出来的那一章没了。正文动过的 c3 version 加二（拆、撤各一）。"""
    with connect(seeded) as conn:
        # 一条对应正文从 c3 那一拍连到 c2（同 AI 那一条的测试）：拆的时候跟着挪，撤回要回到原样。
        conn.execute("UPDATE text_ref SET from_chapter_id='c3', from_beat_id='b6', to_chapter_id='c2', to_beat_id='b3' WHERE id='r1'")
        conn.commit()
    client = TestClient(create_app(seeded))
    before, refs = _book(client), _text_refs(seeded)
    split = _split(client)
    assert NEW_CHAPTER_ID in {chapter["id"] for chapter in _book(client)["chapters"]}

    response = _undo(client, "chapterSplit", split)

    assert response.status_code == 200, response.text
    assert response.json() == {"revision": split["revision"] + 1, "restored": split["before"]}
    assert _book(client) == _versions_bumped(before, {"c3": 2})
    assert _text_refs(seeded) == refs


def test_undo_an_authors_chapter_merge_puts_the_book_back(seeded: Path) -> None:
    """合两章 → 撤回：被合掉的那一章回来，两章的正文（合章补的那个换行去掉）、章纲（合章接在后面的那一段去掉）、节拍、对应正文和合之前一样。"""
    _merge_ready(seeded)
    client = TestClient(create_app(seeded))
    before, refs = _book(client), _text_refs(seeded)
    merge = _merge(client)
    kept = next(chapter for chapter in _book(client)["chapters"] if chapter["id"] == "c2")
    assert kept["text"] == "合章前甲\n合章前乙" and kept["outline"] == "乙章的章纲\n甲章的章纲"
    assert "c1" not in {chapter["id"] for chapter in _book(client)["chapters"]}

    response = _undo(client, "chapterMerge", merge)

    assert response.status_code == 200, response.text
    assert response.json() == {"revision": merge["revision"] + 1, "restored": merge["before"]}
    assert _book(client) == _versions_bumped(before, {"c2": 2})
    assert _text_refs(seeded) == refs


def test_undo_after_the_split_chapter_was_edited_is_409_and_writes_nothing(seeded: Path) -> None:
    """拆完又在拆出来的那一章里打了字 → 409 `already_modified`，书一格不动（revision 也不动）。"""
    client = TestClient(create_app(seeded))
    split = _split(client)
    assert client.put(f"/chapters/{NEW_CHAPTER_ID}/text", json={"text": "拆完又写的一句。"}).status_code == 200
    edited = client.get("/work").content

    response = _undo(client, "chapterSplit", split)

    assert response.status_code == 409, response.text
    assert response.json()["error"] == "already_modified" and response.json()["detail"]
    assert client.get("/work").content == edited


def test_undo_after_the_merged_chapter_was_edited_is_409_and_writes_nothing(seeded: Path) -> None:
    """合完又在合出来的那一章里打了字 → 409 `already_modified`，书一格不动；被合掉的那一章也没回来。"""
    _merge_ready(seeded)
    client = TestClient(create_app(seeded))
    merge = _merge(client)
    assert client.put("/chapters/c2/text", json={"text": "合完又改过的一章。"}).status_code == 200
    edited = client.get("/work").content

    response = _undo(client, "chapterMerge", merge)

    assert response.status_code == 409, response.text
    assert response.json()["error"] == "already_modified" and response.json()["detail"]
    assert client.get("/work").content == edited


def test_undo_refuses_a_before_and_after_that_are_not_one_change(seeded: Path) -> None:
    """`before` / `after` 不是同一下拆合的前后 → 422 `constraint_violated` / `not_this_change`，一笔不写。还原函数自己只核「书现在 == after」，
    `before` 是照着写回去的，所以要先核：拆合对调、`before` 里的正文 / 章纲改过、`after` 里拆出来那一章的正文改过，都不能写进书。
    章纲那一种最要紧：书原样就是 `after`，不核的话会把一份从没有过的章纲写进书、读回来还对得上。
    （~~`after` 里新章的标题改过~~：标题本来就是从 `after` 取的，那是「换个标题拆的那一下」，前后说得通，走到还原那一步因为书不是它回 409。）"""
    client = TestClient(create_app(seeded))
    split = _split(client)
    first_before, (kept, created) = split["before"]["chapters"][0], split["after"]["chapters"]
    other_text = {**split["before"], "chapters": [{**first_before, "text": "别人的一章。"}]}
    other_outline = {**split["before"], "chapters": [{**first_before, "outline": "从没有过的章纲"}]}
    other_right = {**split["after"], "chapters": [kept, {**created, "text": created["text"] + "多出来的"}]}
    book = client.get("/work").content

    for kind, before, after in [
        ("chapterMerge", split["before"], split["after"]),
        ("chapterSplit", other_text, split["after"]),
        ("chapterSplit", other_outline, split["after"]),
        ("chapterSplit", split["before"], other_right),
        ("chapterSplit", split["after"], split["before"]),
    ]:
        response = client.post(UNDO, json={"kind": kind, "before": before, "after": after})
        assert response.status_code == 422, (kind, response.text)
        assert response.json() == {"error": "constraint_violated", "detail": "not_this_change"}, kind
        assert client.get("/work").content == book, kind


def test_undo_only_takes_the_chapter_kinds(seeded: Path) -> None:
    """`kind` 只认章的那几种（拆分内容独立成章、并入下一章、合并）：节拍的拆合、别的名字 → 422（请求体不对），一笔不写。"""
    client = TestClient(create_app(seeded))
    split = _split(client)
    book = client.get("/work").content
    for kind in ("beatSplit", "beatMerge", "chapter.split"):
        response = _undo(client, kind, split)
        assert response.status_code == 422, (kind, response.text)
        assert response.json()["error"] == "invalid_request", kind
    assert client.get("/work").content == book


def test_undo_takes_the_session_point_like_other_writes(seeded: Path) -> None:
    """这一条照普通写入打「当天第一次改动前」那个点；提议卡上撤回 AI 拆合章那一条（`/change-items/{id}/restore-structure`）也打（NOWRITE，12-25；
    ~~那一条以 `/restore-structure` 结尾、不打，前端另打「撤回变更前」~~：前端那条老路已经删了）。"""
    client = TestClient(create_app(seeded))
    split = _split(client)
    with sqlite3.connect(seeded / "history" / "index.sqlite3") as conn:
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == []

    assert _undo(client, "chapterSplit", split).status_code == 200

    assert len([row for row in list_versions(seeded) if row["source"] == "session"]) == 1


def test_undo_route_is_in_the_openapi_with_its_answers(seeded: Path) -> None:
    """OpenAPI 写清（`schema.ts` 从这里生成）：请求体按 `kind` 分两种（作者 11-12 拆章重做加了「并入下一章」，~~一种、`kind` 恰好两种~~），
    各三格；拆 / 合带 `ChapterStructure`，并入下一章带 `ChapterPairStructure`；200 `ChapterStructureUndoResponse`（~~同 AI 那一条的
    `RestoreStructureResponse`~~，`restored` 多一种两章的结构）；409 `already_modified`。"""
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    op = spec["paths"][UNDO]["post"]

    def named(ref: dict[str, Any]) -> str:
        return str(ref["$ref"]).rsplit("/", 1)[-1]

    union = op["requestBody"]["content"]["application/json"]["schema"]
    assert union["discriminator"]["propertyName"] == "kind"
    structures: dict[str, str] = {}
    for ref in union["oneOf"]:
        body = schemas[named(ref)]
        assert set(body["required"]) == {"kind", "before", "after"}
        assert named(body["properties"]["before"]) == named(body["properties"]["after"])
        kind = body["properties"]["kind"]  # 只有一个值的 Literal 写成 `const`（有的版本另带 `enum`）
        for value in kind.get("enum", [kind.get("const")]):
            structures[value] = named(body["properties"]["before"])
    assert structures == {"chapterSplit": "ChapterStructure", "chapterMerge": "ChapterStructure", "chapterSplitIntoNext": "ChapterPairStructure"}
    assert named(op["responses"]["200"]["content"]["application/json"]["schema"]) == "ChapterStructureUndoResponse"
    restored = schemas["ChapterStructureUndoResponse"]["properties"]["restored"]
    assert {named(one) for one in restored["anyOf"]} == {"ChapterStructure", "ChapterPairStructure"}
    refusal = schemas[named(op["responses"]["409"]["content"]["application/json"]["schema"])]
    error = refusal["properties"]["error"]  # 只有一个值的 Literal，pydantic 写成 `const`（有的版本另带 `enum`）
    assert error.get("enum", [error.get("const")]) == ["already_modified"]
    assert set(refusal["required"]) == {"error", "detail"}
