"""全书替换（EXP-BATCH11 单 30；order-be-book-replace，合同 `contracts/book-replace.json`，`backend/book_replace.py`）：预览、一个写事务里替换、撤回一步。

都走真路由，样例书上用路由写出这样一本（名字用样例书里没有的「林小满」，数才是确定的）：
- 「林小满」在三章正文里（第四章 1 处、第五章 2 处、第六章 1 处）；第五章有两个节拍，盖在第二段、第三段（那几处后面）；第七章章名里也有；
- 设定分类「修士」：境界（任意值）、阵营（单选，选项文字「林小满一派」/「旁门」）；一张卡「林小满」归「修士」，境界「林小满亲传」、阵营选「林小满一派」。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import book_replace
from backend.app import create_app
from backend.history import list_versions

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "book-replace.json").read_text(encoding="utf-8"))
NAME, NEW = "林小满", "林晓满"


def u(n: int) -> str:
    return f"01ARZ3NDEKTSV4RRFFQ69G{n:04d}"


CARD, REALM, SIDE, OURS, OTHERS = u(1), u(2), u(3), u(4), u(5)
BEAT_A, BEAT_B = u(11), u(12)
FIVE = f"第一段，{NAME}进了门。\n\n第二段，{NAME}坐下。\n\n第三段，雨停了。"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _beats(client: TestClient, chapter_id: str, text: str, spans: list[tuple[str, str, str | None]]) -> None:
    """按段放节拍：`(id, 起头那一段的开头几个字, 末尾那一段的开头几个字或 None=到章末)`，下标按 UTF-16（同前端）。"""
    def u16(prefix: str) -> int:
        return len(prefix.encode("utf-16-le")) // 2

    for position, (beat_id, first, last) in enumerate(spans):
        start = u16(text[:text.index(first)])
        end = u16(text) if last is None else u16(text[:text.index(last)]) - 2  # 去掉段之间那个空行
        _ok(client.post(f"/chapters/{chapter_id}/beats", json={"id": beat_id, "position": position, "title": beat_id[-2:],
                                                                "range": {"start": start, "end": end}}))


@pytest.fixture
def client(seeded: Path) -> TestClient:
    client = TestClient(create_app(seeded))
    _ok(client.put("/chapters/c4/text", json={"text": f"{NAME}在南市。"}))
    _ok(client.put("/chapters/c5/text", json={"text": FIVE}))
    _ok(client.put("/chapters/c6/text", json={"text": f"对质那天{NAME}没来。"}))
    _beats(client, "c5", FIVE, [(BEAT_A, "第二段", "第三段"), (BEAT_B, "第三段", None)])
    _ok(client.patch("/chapters/c7", json={"title": f"{NAME}旧档"}))
    _ok(client.post("/card-categories", json={"kind": "concept", "name": "修士", "fields": [
        {"id": REALM, "name": "境界", "type": "text", "options": []},
        {"id": SIDE, "name": "阵营", "type": "single", "options": [{"id": OURS, "label": f"{NAME}一派"}, {"id": OTHERS, "label": "旁门"}]},
    ]}))
    _ok(client.post("/concepts", json={"id": CARD, "title": NAME, "type": "修士", "fieldValues": {REALM: f"{NAME}亲传", SIDE: OURS}}))
    return client


def _work(client: TestClient) -> dict[str, Any]:
    return _ok(client.get("/work"))


def _chapter(client: TestClient, chapter_id: str) -> dict[str, Any]:
    return next(one for one in _work(client)["chapters"] if one["id"] == chapter_id)


def _card(client: TestClient) -> dict[str, Any]:
    return next(one for one in _work(client)["concepts"] if one["id"] == CARD)


def _query(find: str = NAME, replace: str = NEW, parts: list[str] | None = None, case: bool = True) -> dict[str, Any]:
    return {"find": find, "replace": replace, "caseSensitive": case, "parts": parts or ["text", "concept"]}


def _preview(client: TestClient, query: dict[str, Any]) -> dict[str, Any]:
    return _ok(client.post("/book-replace/preview", json=query))


def _replace(client: TestClient, query: dict[str, Any], *, excluded: list[str] | None = None, locked: list[str] | None = None) -> Any:
    preview = _preview(client, query)
    return client.post("/book-replace", json={**query, "revision": preview["revision"], "excluded": excluded or [],
                                              "lockedIncluded": locked or []})


def _covered(chapter: dict[str, Any]) -> dict[str, list[str]]:
    """每个节拍盖着哪几段（按段比，不是按偏移；下标是 UTF-16）。"""
    units = chapter["text"].encode("utf-16-le")
    out: dict[str, list[str]] = {}
    for beat in chapter["beats"]:
        if beat["range"]:
            piece = units[2 * beat["range"]["start"]:2 * beat["range"]["end"]].decode("utf-16-le")
            out[beat["id"]] = [one for one in piece.split("\n\n") if one]
    return out


def _snapshot(client: TestClient) -> dict[str, Any]:
    """书里这一单会碰的那几样：比「一格不动」用。"""
    work = _work(client)
    return {"revision": work["revision"], "chapters": [(one["id"], one["title"], one["text"], one["version"],
                                                        [(beat["id"], beat["range"]) for beat in one["beats"]]) for one in work["chapters"]],
            "card": _card(client)}


def test_only_the_ticked_parts_change_and_the_preview_counts_them(client: TestClient) -> None:
    """判据：只勾正文 + 设定卡 → 预览的数对；换完只有勾了的那几处变了，章名、单选那一格（存的选项 id、选项文字）没动。变异点：选项 id 被换。"""
    preview = _preview(client, _query())
    assert preview["counts"] == {"text": 4, "concept": 2}
    assert sorted((row["kind"], row["id"], row["field"], row["count"]) for row in preview["rows"]) == [
        ("chapter", "c4", "text", 1), ("chapter", "c5", "text", 2), ("chapter", "c6", "text", 1),
        ("concept", CARD, "fieldValue", 1), ("concept", CARD, "title", 1)]
    field_row = next(row for row in preview["rows"] if row["field"] == "fieldValue")
    assert (field_row["slotId"], field_row["slotName"], field_row["timePointId"]) == (REALM, "境界", None)
    assert next(row for row in preview["rows"] if row["id"] == "c5")["snippets"][0] == {"before": "第一段，", "match": NAME, "after": "进了门。\n\n第二段，林小"}
    assert [(hit["slotName"], hit["count"]) for hit in preview["choiceHits"]] == [("阵营", 1)]

    done = _ok(client.post("/book-replace", json={**_query(), "revision": preview["revision"], "excluded": [], "lockedIncluded": []}))
    assert (done["counts"], done["rows"], done["revision"]) == (preview["counts"], 5, preview["revision"] + 1)
    for chapter_id in ("c4", "c5", "c6"):
        text = _chapter(client, chapter_id)["text"]
        assert NAME not in text and NEW in text
    assert _chapter(client, "c7")["title"] == f"{NAME}旧档"
    card = _card(client)
    assert (card["title"], card["fieldValues"][REALM][""], card["fieldValues"][SIDE][""]) == (NEW, f"{NEW}亲传", OURS)
    category = next(one for one in _work(client)["cardCategories"] if one["name"] == "修士")
    assert [option["label"] for option in category["fields"][1]["options"]] == [f"{NAME}一派", "旁门"]


def test_the_beats_still_cover_the_same_paragraphs(client: TestClient) -> None:
    """判据：那一章节拍还盖着原来那几段（按段比）。变异点：不挪节拍。"""
    before = _covered(_chapter(client, "c5"))
    assert before == {BEAT_A: [f"第二段，{NAME}坐下。"], BEAT_B: ["第三段，雨停了。"]}
    _ok(_replace(client, _query(replace="林晓满满")))  # 换成长一点的，节拍得往后挪
    assert _covered(_chapter(client, "c5")) == {BEAT_A: ["第二段，林晓满满坐下。"], BEAT_B: ["第三段，雨停了。"]}


def test_an_emoji_before_the_match_moves_the_beat_by_utf16(client: TestClient) -> None:
    """判据：命中前面有 emoji（UTF-16 里占两格、Python 里是一个码点）那一章，节拍范围照样对。命中正好在一个节拍的开头、前面垫着三个 emoji：
    码点和 UTF-16 差出来的那三格会把这一处替换算到节拍起点前面去，起点跟着挪。变异点：码点当 UTF-16。"""
    text = f"😀😀😀{NAME}出门。\n\n{NAME}𠀋第二段。\n\n第三段。"
    _ok(client.put("/chapters/c8/text", json={"text": text}))
    _beats(client, "c8", text, [(u(21), f"{NAME}𠀋第二段", "第三段"), (u(22), "第三段", None)])
    _ok(_replace(client, _query(replace="林晓满满")))
    assert _covered(_chapter(client, "c8")) == {u(21): ["林晓满满𠀋第二段。"], u(22): ["第三段。"]}


def test_undo_puts_everything_back(client: TestClient) -> None:
    """判据：撤回一次全部回到换之前（正文、节拍、卡名、字段值）；再撤一次 409。"""
    before = _snapshot(client)
    done = _ok(_replace(client, _query()))
    undone = _ok(client.post(f"/book-replace/{done['replaceId']}/undo"))
    assert (undone["restored"], undone["alreadyModified"]) == (5, [])
    after = _snapshot(client)
    assert after["revision"] == done["revision"] + 1
    # 版本号（version）撤回时照普通写正文那样再加一，不倒回去；别的一样。
    assert [(one[0], one[1], one[2], one[4]) for one in after["chapters"]] == [(one[0], one[1], one[2], one[4]) for one in before["chapters"]]
    assert (after["card"]["title"], after["card"]["fieldValues"]) == (before["card"]["title"], before["card"]["fieldValues"])
    again = client.post(f"/book-replace/{done['replaceId']}/undo")
    assert (again.status_code, again.json()["error"]) == (409, "already_undone")
    assert client.post("/book-replace/nope/undo").json()["error"] == "replace_not_found"


def test_undo_skips_what_was_changed_afterwards_and_lists_it(client: TestClient) -> None:
    """判据：撤回前又改过一章 → 那一章不硬撤、列进 alreadyModified，别的照撤（不整批拒）。第五章只拖了节拍、字没动，也算改过。"""
    done = _ok(_replace(client, _query()))
    _ok(client.put("/chapters/c6/text", json={"text": f"对质那天{NEW}没来，雨下了一夜。"}))
    chapter = _chapter(client, "c5")
    moved = [{"beatId": beat["id"], "range": beat["range"]} for beat in chapter["beats"]]
    moved[1]["range"] = {"start": moved[1]["range"]["start"] + 1, "end": moved[1]["range"]["end"]}
    _ok(client.put("/chapters/c5/beat-ranges", json={"ranges": moved}))
    undone = _ok(client.post(f"/book-replace/{done['replaceId']}/undo"))
    assert sorted((one["id"], one["field"]) for one in undone["alreadyModified"]) == [("c5", "text"), ("c6", "text")]
    assert undone["restored"] == 3
    assert _chapter(client, "c4")["text"] == f"{NAME}在南市。" and _card(client)["title"] == NAME
    assert _chapter(client, "c6")["text"] == f"对质那天{NEW}没来，雨下了一夜。"


def test_a_growing_replacement_is_done_once(client: TestClient) -> None:
    """判据：「老鸦」→「老鸦儿」只换一轮：预览的数、换完的字都是一轮的。变异点：预览和替换各用一份比对、替换那一份越换越多。"""
    _ok(client.put("/chapters/c8/text", json={"text": "老鸦老鸦，老鸦飞了。"}))
    preview = _preview(client, _query(find="老鸦", replace="老鸦儿", parts=["text"]))
    assert preview["counts"] == {"text": 3}
    done = _ok(client.post("/book-replace", json={**_query(find="老鸦", replace="老鸦儿", parts=["text"]), "revision": preview["revision"],
                                                 "excluded": [], "lockedIncluded": []}))
    assert done["counts"] == {"text": 3}
    assert _chapter(client, "c8")["text"] == "老鸦儿老鸦儿，老鸦儿飞了。"


@pytest.mark.parametrize(("case", "count", "result"), [
    pytest.param(True, 2, "Shen 沈 沈 SHEN", id="case-sensitive"), pytest.param(False, 4, "沈 沈 沈 沈", id="case-insensitive")])
def test_case_sensitive_or_not(client: TestClient, case: bool, count: int, result: str) -> None:
    """判据：区分大小写只换写法一样的那两处；不区分时几种写法都换（逐字比）。"""
    _ok(client.put("/chapters/c8/text", json={"text": "Shen shen shen SHEN"}))
    query = _query(find="shen", replace="沈", parts=["text"], case=case)
    assert _preview(client, query)["counts"] == {"text": count}
    _ok(_replace(client, query))
    assert _chapter(client, "c8")["text"] == result


def test_a_book_changed_after_the_preview_is_refused(client: TestClient) -> None:
    """判据：预览之后书变了 → 替换 409 book_changed（带现在的 revision），书一格不动。变异点：不核 revision。"""
    preview = _preview(client, _query())
    _ok(client.put("/chapters/c8/text", json={"text": "别处改了一句。"}))
    before = _snapshot(client)
    refused = client.post("/book-replace", json={**_query(), "revision": preview["revision"], "excluded": [], "lockedIncluded": []})
    assert refused.status_code == 409
    assert refused.json() == {"error": "book_changed", "detail": refused.json()["detail"], "revision": before["revision"]}
    assert _snapshot(client) == before


def test_a_locked_chapter_is_only_replaced_when_ticked(client: TestClient) -> None:
    """判据：锁着的一章预览里标 locked；没勾（不在 lockedIncluded）不换，勾了才换。没锁的取消勾（excluded）也不换。"""
    _ok(client.post("/locks/toggle", json={"kind": "chapter", "id": "c4"}))
    rows = {row["id"]: row for row in _preview(client, _query(parts=["text"]))["rows"]}
    assert (rows["c4"]["locked"], rows["c6"]["locked"]) == (True, False)
    _ok(_replace(client, _query(parts=["text"]), excluded=[rows["c6"]["key"]]))
    assert NAME in _chapter(client, "c4")["text"] and NAME in _chapter(client, "c6")["text"] and NAME not in _chapter(client, "c5")["text"]
    _ok(_replace(client, _query(parts=["text"]), locked=[rows["c4"]["key"]]))
    assert NAME not in _chapter(client, "c4")["text"]


def test_a_failure_halfway_changes_nothing(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：半路抛错（第二行写的时候）→ 一处都没换（一个写事务）。变异点：逐行提交。"""
    preview = _preview(client, _query())
    before = _snapshot(client)
    real = book_replace._write
    calls: list[int] = []

    def broken(conn: Any, item: Any, value: Any) -> None:
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("半路坏了")
        real(conn, item, value)

    monkeypatch.setattr(book_replace, "_write", broken)
    failed = TestClient(client.app, raise_server_exceptions=False).post(
        "/book-replace", json={**_query(), "revision": preview["revision"], "excluded": [], "lockedIncluded": []})
    assert failed.status_code == 500 and len(calls) == 2
    assert _snapshot(client) == before


def test_the_before_version_is_in_history(client: TestClient, seeded: Path) -> None:
    """判据：有「替换前」那一份，历史里看得见（source 同整本还原前那一种）。"""
    done = _ok(_replace(client, _query()))
    version = next(one for one in list_versions(seeded) if one["id"] == done["beforeVersionId"])
    # 名字写明是全书替换、带上旧词新词（FINDWRITE 第 5 节；~~「全书替换前」~~，历史里看不出是哪一次）。
    body = _query()
    assert (version["source"], version["label"]) == ("before-restore", f"全书替换前：「{body['find']}」→「{body['replace']}」")


def test_the_before_version_name_clips_long_words_to_one_line() -> None:
    assert book_replace.history_label("北衙", "") == "全书替换前：「北衙」→「」"
    assert book_replace.history_label("一二三四五六七八九十甲乙丙", "换\n行  了") == "全书替换前：「一二三四五六七八九十甲乙…」→「换 行 了」"


def test_names_that_would_break_the_rules_are_listed_and_not_replaced(client: TestClient) -> None:
    """章名换完是空的 / 换出系统编号 → chapter_title_invalid；卡名换成空 → title_blank；别名换完重复 → alias_duplicate；这几行不换。"""
    _ok(client.patch("/chapters/c7", json={"title": NAME}))
    _ok(client.patch(f"/concepts/{CARD}", json={"aliases": [f"小{NAME}", f"老{NAME}"]}))
    rows = {(row["id"], row["field"]): row for row in _preview(client, _query(replace="", parts=["chapterTitle", "concept"]))["rows"]}
    assert rows[("c7", "title")]["skipReason"] == "chapter_title_invalid"
    assert rows[(CARD, "title")]["skipReason"] == "title_blank"
    numbered = {(row["id"], row["field"]): row for row in _preview(client, _query(replace="第三章 ", parts=["chapterTitle"]))["rows"]}
    assert numbered[("c7", "title")]["skipReason"] == "chapter_title_invalid"
    duplicate = {(row["id"], row["field"]): row for row in _preview(client, _query(find="小", replace="老", parts=["concept"]))["rows"]}
    assert duplicate[(CARD, "aliases")]["skipReason"] == "alias_duplicate"
    _ok(_replace(client, _query(replace="", parts=["chapterTitle", "concept"])))
    assert _chapter(client, "c7")["title"] == NAME and _card(client)["title"] == NAME


def test_the_routes_match_the_contract(client: TestClient) -> None:
    spec = client.get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def body(name: str) -> set[str]:
        operation = spec["paths"][CONTRACT[name]["path"]][CONTRACT[name]["method"]]
        return set(schemas[operation["requestBody"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]]["properties"])

    def response(name: str) -> set[str]:
        operation = spec["paths"][CONTRACT[name]["path"]][CONTRACT[name]["method"]]
        return set(schemas[operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]]["properties"])

    assert body("preview") == set(CONTRACT["preview"]["body"]) and response("preview") == set(CONTRACT["preview"]["response"])
    assert body("replace") == set(CONTRACT["replace"]["body"]) and response("replace") == set(CONTRACT["replace"]["response"])
    assert response("undo") == set(CONTRACT["undo"]["response"])
    assert set(schemas["ReplaceRow"]["properties"]) == set(CONTRACT["preview"]["row"])
    assert set(schemas["ChoiceHit"]["properties"]) == set(CONTRACT["preview"]["choiceHits"])
    assert set(schemas["ReplaceRowRef"]["properties"]) == set(CONTRACT["undo"]["alreadyModified"])
    assert schemas["BookReplaceQuery"]["properties"]["parts"]["items"]["enum"] == CONTRACT["parts"]["keys"]
