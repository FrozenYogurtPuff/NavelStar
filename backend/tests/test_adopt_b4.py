"""采纳 / 撤回搬到后端，第 4 批（ADOPTB4：正文替换 / 插入 2 类，单子 order-adopt-b4）。

提议一律用 `agent_tools.propose_text_change` 记（AI 那个提议工具背后就是它，存下来的就是真实形状：段号、`head`、`paragraph_texts`、按这一章的样子
空行）；另有一条走 `POST /agent/chat` 让照稿子的模型真调 `read_chapter` → `propose_text_change` → `decide_proposals`（跨层，CONTROL 11-25）。

覆盖：
1. 五种写法（替换第 N 段 / 删除第 N 段 / 插在第 N 段后 / 插在全章最前 / 抄原文当锚点）+ 没段号的插入，逐种走卡上「应用」：正文、节拍范围跟着挪（插在
   某个节拍最后一段后面的归这个节拍），条目 `adopted`、记录是 `chapter`；撤回写回原来的正文和原来那一组范围。
2. AI（`decide_proposals`）两类都采纳得了，回给模型的那一句说哪一章、落在哪。
3. 原文已变：AI 回 `needs_author`；按钮按着「应用」回 `stale`、按着「覆盖应用」照写（落在找回的那几段）。
4. 同一处有几处一样的字（`ambiguous`，CONTROL 11-26 定 A）：AI 不写；作者指了第几处、指纹对得上照那一处写；中间作者改过一个字 → `stale`、书不动。
5. 判定之后、写之前作者的保存落库：一字不写（作者 `stale`、AI `needs_author`）。
6. 同一章三条一起采纳：逐条判（判的是上一条写完那一份），三条都成；第二条判不过就停，第一条留着、第三条没动；各撤各的。
7. 两个码元的字（表情）共用高位那一半：记录不切开代理对、存得进协作库、撤得回。
8. 锁着、只读锁定不写；采纳之后又改过撤不回。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, adopt_judge, adopt_text, agent_tools
from backend.app import create_app
from backend.change_set import get_item
from backend.collab import set_global_lock
from backend.locks import toggle_lock
from backend.manuscript import save_chapter_text
from backend.storage import connect, load_work

THREAD = "work~01ADOPTB4BACKEND0000000001"
FOCUS = {"kind": "work"}


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _chapter(package: Path, chapter_id: str = "c3") -> dict[str, Any]:
    return next(one for one in load_work(package)["chapters"] if one["id"] == chapter_id)


def _paragraphs(text: str) -> list[str]:
    return agent_tools._addressable_paragraphs(text)


def _ranges(package: Path, chapter_id: str = "c3") -> dict[str, Any]:
    return {beat["id"]: beat["range"] for beat in _chapter(package, chapter_id)["beats"]}


def _covered(package: Path, beat_id: str, chapter_id: str = "c3") -> str:
    chapter = _chapter(package, chapter_id)
    span = next(beat["range"] for beat in chapter["beats"] if beat["id"] == beat_id)
    return "" if span is None else chapter["text"][span["start"]:span["end"]]


def _propose(package: Path, **args: Any) -> dict[str, Any]:
    result = agent_tools.propose_text_change(str(package), THREAD, _round(), args.pop("chapter_id", "c3"), rationale="改", **args)
    assert "error" not in result, result
    return cast(dict[str, Any], result["item"])


def _head(text: str, paragraph: int) -> str:
    return _paragraphs(text)[paragraph - 1][:12]


def _adopt(client: TestClient, *item_ids: str, **body: Any) -> dict[str, Any]:
    response = client.post("/change-items/adopt", json={"itemIds": list(item_ids), **body})
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _undo(client: TestClient, item_id: str) -> dict[str, Any]:
    response = client.post(f"/change-items/{item_id}/undo")
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _scripted(steps: Sequence[Any]) -> Any:
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        step = steps[cursor] if cursor < len(steps) else "好的。"
        cursor += 1
        if callable(step):
            step = step(messages)
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    return FunctionModel(stream_function=stream)


def _decide(*item_ids: str) -> list[tuple[str, dict[str, Any]]]:
    return [("decide_proposals", {"decisions": [{"item_id": item_id, "decision": "adopt"} for item_id in item_ids]})]


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Any], words: str = "可以，就这个") -> None:
    model = _scripted(steps)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": f"run-{time.monotonic_ns()}", "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": words}],
              "tools": [], "context": [], "forwardedProps": {"contextText": ""}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _decided(package: Path) -> list[dict[str, Any]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        row = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='decide_proposals' "
            "ORDER BY r.created_at DESC, r.rowid DESC, t.id DESC LIMIT 1", (THREAD,),
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, "decide_proposals 没调到"
    return cast(list[dict[str, Any]], json.loads(row[0])["results"])


# ---------------------------------------------------------------------------
# 1. 五种写法 + 没段号的插入：卡上「应用」、撤回
# ---------------------------------------------------------------------------

def _each_writing(original: str) -> dict[str, tuple[dict[str, Any], Callable[[str], None]]]:
    """每一种写法：(propose_text_change 的参数, 采纳以后正文该是什么样的核对)。"""
    said = _paragraphs(original)

    def replaced(text: str) -> None:
        assert _paragraphs(text) == [said[0], "信封上没有落款。", *said[2:]]

    def deleted(text: str) -> None:
        assert _paragraphs(text) == [*said[:3], *said[4:]]

    def inserted(text: str) -> None:
        assert _paragraphs(text) == [said[0], "他把信又看了一遍。", *said[1:]]

    def front(text: str) -> None:
        assert _paragraphs(text) == ["那一夜雨很大。", *said]

    def anchored(text: str) -> None:
        assert "青绫纸" not in text and "旧年的素笺封的" in text and len(_paragraphs(text)) == len(said)

    def appended(text: str) -> None:
        # 没段号的插入原样接在章末（提议工具交出来的那一串，同前端 `current + text`）。
        assert text.startswith(original) and text.endswith("雨停了。") and len(text) > len(original)

    return {
        "replace": ({"replace_from": 2, "replace_to": 2, "head": said[1][:12], "new_text": "信封上没有落款。"}, replaced),
        "delete": ({"delete_from": 4, "delete_to": 4, "head": said[3][:12]}, deleted),
        "insert-after": ({"after_paragraph": 1, "head": said[0][:12], "new_text": "他把信又看了一遍。"}, inserted),
        "insert-front": ({"after_paragraph": 0, "head": "", "new_text": "那一夜雨很大。"}, front),
        "anchor": ({"anchored_text": "旧年的青绫纸封的", "new_text": "旧年的素笺封的"}, anchored),
        "append": ({"new_text": "雨停了。"}, appended),
    }


@pytest.mark.parametrize("writing", ["replace", "delete", "insert-after", "insert-front", "anchor", "append"])
def test_button_adopts_each_writing_with_its_beats_and_undoes_it(writing: str, seeded: Path, client: TestClient) -> None:
    original, ranges = _chapter(seeded)["text"], _ranges(seeded)
    args, check = _each_writing(original)[writing]
    item = _propose(seeded, **args)
    assert item["kind"] == ("text.insert" if writing in ("insert-after", "insert-front", "append") else "text.replace")

    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    text = _chapter(seeded)["text"]
    check(text)
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "adopted" and stored["application"]["kind"] == "chapter"
    # 节拍范围跟着正文一起换（同一个事务）：每个节拍还圈着它原来那几段；插在第 1 段后面的那一段归第 1 段所在的那个节拍（b4）。
    assert _covered(seeded, "b4").startswith(_paragraphs(original)[0] if writing != "insert-front" else "那一夜雨很大。")
    if writing == "insert-after":
        assert "他把信又看了一遍。" in _covered(seeded, "b4")
    if writing not in ("replace", "anchor"):  # 那两种换的就是第 2 段（b5）
        assert _covered(seeded, "b5").startswith(_paragraphs(original)[1][:12])

    undone = _undo(client, str(item["id"]))
    assert undone["outcome"] == "reverted", undone
    assert _chapter(seeded)["text"] == original
    assert _ranges(seeded) == ranges, "撤回连节拍范围一起换回原来那一组"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


# ---------------------------------------------------------------------------
# 2. AI 那一路
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(("args", "says"), [
    ({"replace_from": 2, "replace_to": 2, "new_text": "信封上没有落款。"}, "替换第 2 段"),
    ({"after_paragraph": 1, "new_text": "他把信又看了一遍。"}, "在第 1 段后插入"),
    ({"delete_from": 4, "delete_to": 4}, "删除第 4 段"),
    ({"anchored_text": "旧年的青绫纸封的", "new_text": "旧年的素笺封的"}, "换掉了「旧年的青绫纸封的」那一处"),
], ids=["replace", "insert", "delete", "anchor"])
def test_decide_proposals_adopts_text_and_says_where(args: dict[str, Any], says: str, seeded: Path, client: TestClient,
                                                     monkeypatch: pytest.MonkeyPatch) -> None:
    original = _chapter(seeded)["text"]
    low = args.get("replace_from") or args.get("after_paragraph") or args.get("delete_from")
    if low:
        args = {**args, "head": _head(original, low)}
    item = _propose(seeded, **args)
    _say(client, monkeypatch, [_decide(str(item["id"]))])
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    assert one["message"] == f"已采纳：改了「青绫纸」的正文：{says}（能撤回）", one
    assert _chapter(seeded)["text"] != original
    assert get_item(seeded, str(item["id"]))["status"] == "adopted"  # type: ignore[index]


def _item_id_from_last_tool_return(messages: Any) -> str:
    from pydantic_ai.messages import ToolReturnPart

    for message in reversed(messages):
        for part in getattr(message, "parts", []):
            if isinstance(part, ToolReturnPart):
                content = part.content if isinstance(part.content, dict) else json.loads(str(part.content))
                if "item" in content:
                    return str(content["item"]["id"])
    raise AssertionError("没找到提议工具的回包")


def test_ai_reads_proposes_with_the_real_tool_then_adopts_in_the_same_round(seeded: Path, client: TestClient,
                                                                          monkeypatch: pytest.MonkeyPatch) -> None:
    """真实形状：模型真调 read_chapter、propose_text_change（替换第 2 段，段号、head 照 read_chapter）记下一条，同一轮里 decide_proposals 采纳。"""
    original = _chapter(seeded)["text"]
    _say(client, monkeypatch, [
        [("read_chapter", {"chapter_id": "c3"})],
        [("propose_text_change", {"chapter_id": "c3", "action": "replace_range", "from_paragraph": 2, "to_paragraph": 2,
                                  "head": _head(original, 2), "new_text": "信封上没有落款。", "rationale": "改短"})],
        lambda messages: _decide(_item_id_from_last_tool_return(messages)),
    ], words="把第二段改短，改完直接用")
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    stored = get_item(seeded, str(one["item_id"]))
    assert stored is not None and stored["kind"] == "text.replace" and stored["target"]["paragraph_texts"] == [_paragraphs(original)[1]]
    assert _paragraphs(_chapter(seeded)["text"])[1] == "信封上没有落款。"


# ---------------------------------------------------------------------------
# 3. 原文已变
# ---------------------------------------------------------------------------

def test_author_edited_the_paragraph_ai_leaves_it_and_button_needs_override(seeded: Path, client: TestClient,
                                                                           monkeypatch: pytest.MonkeyPatch) -> None:
    original = _chapter(seeded)["text"]
    said = _paragraphs(original)
    item = _propose(seeded, replace_from=2, replace_to=2, head=said[1][:12], new_text="信封上没有落款。")
    # 作者在提议之后在最前面加了一段：原来第 2 段一字没动、挪到了第 3 段（段号对不上 → 原文已变，`paragraph_texts` 找得回它）。
    save_chapter_text(str(seeded), "c3", "作者加的开头。\n\n" + original)
    frozen = _dump(seeded)

    _say(client, monkeypatch, [_decide(str(item["id"]))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in ai["message"], ai
    assert _dump(seeded) == frozen, "AI 那一路原文已变一字不写（D-1）"

    [stale] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready"}})["results"]
    assert (stale["outcome"], stale["code"]) == ("refused", "stale"), stale
    assert _dump(seeded) == frozen

    [over] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "drifted"}})["results"]
    assert over["outcome"] == "adopted", over
    # 「覆盖应用」落在 `paragraph_texts` 找回的那一段（现在的第 3 段），不是段号说的第 2 段（作者加的开头）。
    assert _paragraphs(_chapter(seeded)["text"])[:3] == ["作者加的开头。", said[0], "信封上没有落款。"]


# ---------------------------------------------------------------------------
# 4. ambiguous：作者指一处
# ---------------------------------------------------------------------------

def test_an_anchor_that_now_appears_twice_waits_for_the_author_to_pick_one(seeded: Path, client: TestClient,
                                                                           monkeypatch: pytest.MonkeyPatch) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, anchored_text="先报火班", new_text="先报巡夜司")
    # 作者在提议之后又写了一句同样的话：锚点现在有两处。
    twice = original + "\n\n「先报火班。」他又说了一遍。"
    save_chapter_text(str(seeded), "c3", twice)
    assert adopt_judge.judge(get_item(seeded, str(item["id"])), load_work(seeded))["outcome"] == "ambiguous"  # type: ignore[arg-type]
    frozen = _dump(seeded)

    _say(client, monkeypatch, [_decide(str(item["id"]))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted" and adopt.AMBIGUOUS in ai["message"], ai
    [plain] = _adopt(client, str(item["id"]))["results"]
    assert (plain["outcome"], plain["code"]) == ("refused", "ambiguous"), plain
    assert _dump(seeded) == frozen

    # 指纹是按下那一刻那一章的正文：中间作者改了一个字 → stale，书不动。
    then = adopt_text.text_hash(twice)
    save_chapter_text(str(seeded), "c3", twice.replace("他又说了一遍", "他又说了两遍"))
    changed = _dump(seeded)
    [stale] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ambiguous", "occurrence": 1, "textHash": then}})["results"]
    assert (stale["outcome"], stale["code"], stale["why"]) == ("refused", "stale", adopt.STALE), stale
    assert _dump(seeded) == changed

    # 摘要一样：照作者指的那一处（第 2 处，从 0 数是 1）写，第 1 处原样。
    now = _chapter(seeded)["text"]
    [picked] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ambiguous", "occurrence": 1, "textHash": adopt_text.text_hash(now)}})["results"]
    assert picked["outcome"] == "adopted", picked
    text = _chapter(seeded)["text"]
    assert text.count("先报火班") == 1 and text.index("先报火班") == now.index("先报火班")
    assert "「先报巡夜司。」他又说了两遍。" in text


def test_ambiguous_pick_beyond_the_occurrences_is_stale(seeded: Path, client: TestClient) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, anchored_text="先报火班", new_text="先报巡夜司")
    twice = original + "\n\n先报火班。"
    save_chapter_text(str(seeded), "c3", twice)
    [one] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ambiguous", "occurrence": 5, "textHash": adopt_text.text_hash(twice)}})["results"]
    assert (one["outcome"], one["code"]) == ("refused", "stale"), one
    assert _chapter(seeded)["text"] == twice


# ---------------------------------------------------------------------------
# 5. 判定之后、写之前作者的保存落库
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["author", "ai"])
def test_author_save_landing_between_judge_and_write_is_not_overwritten(path: str, seeded: Path, client: TestClient,
                                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, replace_from=2, replace_to=2, head=_head(original, 2), new_text="信封上没有落款。")
    real = adopt_judge.judge
    author = original + "作者刚存上的一句。"

    def judged_then_saved(one: Any, work: Any) -> Any:
        verdict = real(one, work)
        save_chapter_text(str(seeded), "c3", author)
        return verdict

    monkeypatch.setattr(adopt_judge, "judge", judged_then_saved)
    if path == "author":
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"], one["why"]) == ("refused", "stale", adopt.STALE), one
    else:
        _say(client, monkeypatch, [_decide(str(item["id"]))])
        [one] = _decided(seeded)
        assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    assert _chapter(seeded)["text"] == author, "作者那一笔不许被盖掉"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


def test_author_save_landing_between_undo_check_and_write_back_is_not_overwritten(seeded: Path, client: TestClient,
                                                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, replace_from=2, replace_to=2, head=_head(original, 2), new_text="信封上没有落款。")
    assert _adopt(client, str(item["id"]))["results"][0]["outcome"] == "adopted"
    adopted = _chapter(seeded)["text"]
    real = adopt.adopt_undo.assess
    author = adopted + "作者又补的一句。"

    def judged_then_saved(*args: Any, **kwargs: Any) -> Any:
        verdict = real(*args, **kwargs)
        save_chapter_text(str(seeded), "c3", author)
        return verdict

    monkeypatch.setattr(adopt.adopt_undo, "assess", judged_then_saved)
    undone = _undo(client, str(item["id"]))
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert _chapter(seeded)["text"] == author
    assert get_item(seeded, str(item["id"]))["status"] == "adopted"  # type: ignore[index]


# ---------------------------------------------------------------------------
# 6. 同一章三条一起采纳
# ---------------------------------------------------------------------------

def _three(seeded: Path) -> tuple[list[dict[str, Any]], list[str]]:
    """同一条对话、同一章三条：替换第 2 段，再在第 3 段后插一段，再删第 5 段——后两条的段号是叠着前面那几条算的（AI 在 read_chapter 里看到的那一份）。"""
    said = _paragraphs(_chapter(seeded)["text"])
    first = _propose(seeded, replace_from=2, replace_to=2, head=said[1][:12], new_text="信封上没有落款。")
    second = _propose(seeded, after_paragraph=3, head=said[2][:12], new_text="伍长没有动。")
    third = _propose(seeded, delete_from=5, delete_to=5, head=said[3][:12])
    expected = [said[0], "信封上没有落款。", said[2], "伍长没有动。", *said[4:]]
    return [first, second, third], expected


def test_three_in_one_chapter_adopted_together_are_judged_one_after_another(seeded: Path, client: TestClient) -> None:
    original, ranges = _chapter(seeded)["text"], _ranges(seeded)
    items, expected = _three(seeded)
    result = _adopt(client, *(str(one["id"]) for one in items))
    assert [one["outcome"] for one in result["results"]] == ["adopted"] * 3, result
    assert _paragraphs(_chapter(seeded)["text"]) == expected
    # 节拍范围逐条写完的样子：b4 还是第 1 段；b5 圈着换上去的第 2 段。
    assert _covered(seeded, "b4") == expected[0]
    assert _covered(seeded, "b5").startswith("信封上没有落款。")
    # 各撤各的（倒着撤：后面那几条是叠着前面写完的那一份写的）。
    for one in reversed(items):
        assert _undo(client, str(one["id"]))["outcome"] == "reverted"
    assert _chapter(seeded)["text"] == original
    assert _ranges(seeded) == ranges


def test_three_together_stop_at_the_one_that_cannot_be_adopted(seeded: Path, client: TestClient) -> None:
    items, _ = _three(seeded)
    said = _paragraphs(_chapter(seeded)["text"])
    # 作者在提议之后改了第 3 段的开头：第二条（插在第 3 段后，核第 3 段的 head）判不过。
    save_chapter_text(str(seeded), "c3", _chapter(seeded)["text"].replace(said[2], "作者改写：" + said[2]))
    result = _adopt(client, *(str(one["id"]) for one in items))
    assert [one["outcome"] for one in result["results"]] == ["adopted", "refused"], result
    assert result["results"][1]["code"] == "conflict"
    text = _chapter(seeded)["text"]
    assert _paragraphs(text)[1] == "信封上没有落款。" and "伍长没有动。" not in text and said[4] in text
    assert [get_item(seeded, str(one["id"]))["status"] for one in items] == ["adopted", "pending", "pending"]  # type: ignore[index]


# ---------------------------------------------------------------------------
# 7. 两个码元的字
# ---------------------------------------------------------------------------

def test_emoji_sharing_a_high_surrogate_records_whole_characters_and_undoes(seeded: Path, client: TestClient) -> None:
    """😀→🔥 共用高位那一半（D83D）：前端掐公共前缀会切开代理对，记录里留下半个字存不进协作库；后端拼记录不切对子。"""
    text = "他笑了😀，没说话。\n\n雨停了。"
    save_chapter_text(str(seeded), "c3", text)
    item = _propose(seeded, anchored_text="笑了😀", new_text="笑了🔥")
    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    application = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    assert (application["before"], application["after"]) == ("😀", "🔥")
    assert not any(0xD800 <= ord(ch) <= 0xDFFF for value in application.values() if isinstance(value, str) for ch in value)
    assert _chapter(seeded)["text"] == "他笑了🔥，没说话。\n\n雨停了。"
    assert _undo(client, str(item["id"]))["outcome"] == "reverted"
    assert _chapter(seeded)["text"] == text


# ---------------------------------------------------------------------------
# 8. 锁、只读、撤不回
# ---------------------------------------------------------------------------

def test_locked_chapter_and_readonly_refuse_and_write_nothing(seeded: Path, client: TestClient) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, replace_from=2, replace_to=2, head=_head(original, 2), new_text="信封上没有落款。")
    toggle_lock(seeded, "chapter", "c3")
    [locked] = _adopt(client, str(item["id"]))["results"]
    assert locked["outcome"] == "refused" and locked["code"] == "locked", locked
    toggle_lock(seeded, "chapter", "c3")
    set_global_lock(seeded, True)
    [readonly] = _adopt(client, str(item["id"]))["results"]
    assert (readonly["outcome"], readonly["why"]) == ("refused", adopt.READONLY), readonly
    assert _chapter(seeded)["text"] == original


def test_undo_refuses_after_the_adopted_text_changed_again(seeded: Path, client: TestClient) -> None:
    original = _chapter(seeded)["text"]
    item = _propose(seeded, replace_from=2, replace_to=2, head=_head(original, 2), new_text="信封上没有落款。")
    assert _adopt(client, str(item["id"]))["results"][0]["outcome"] == "adopted"
    save_chapter_text(str(seeded), "c3", _chapter(seeded)["text"].replace("信封上没有落款。", "信封上落了款。"))
    check = client.get(f"/change-items/{item['id']}/undo-check").json()
    assert check["canUndo"] is False, check
    undone = _undo(client, str(item["id"]))
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert "信封上落了款。" in _chapter(seeded)["text"]


# ---------------------------------------------------------------------------
# 9. 回包形状：前端测试替身照的那一份（contracts/adopt-response-shape.json）问真后端
# ---------------------------------------------------------------------------

SHAPE = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "adopt-response-shape.json").read_text(encoding="utf-8"))


def test_the_real_responses_match_the_shape_the_frontend_double_copies(seeded: Path, client: TestClient) -> None:
    """前端那个替身（`test-fixtures/textBackend.ts`）回的键照合同；这里拿真后端跑一遍，键一格不多一格不少（CONTROL 11-26）。"""
    original = _chapter(seeded)["text"]
    item = _propose(seeded, replace_from=2, replace_to=2, head=_head(original, 2), new_text="信封上没有落款。")
    adopted = _adopt(client, str(item["id"]))
    [result] = adopted["results"]
    assert sorted(adopted) == SHAPE["adopt"]["response"]
    assert sorted(result) == SHAPE["adopt"]["result"]
    assert sorted(result["item"]) == SHAPE["item"]
    assert sorted(result["item"]["application"]) == SHAPE["application"]
    check = client.get(f"/change-items/{item['id']}/undo-check").json()
    assert sorted(check) == SHAPE["undoCheck"]["response"]
    undone = _undo(client, str(item["id"]))
    assert sorted(undone) == SHAPE["undo"]["response"]
    assert sorted(undone["item"]) == SHAPE["item"]


def test_the_refusal_sentences_the_double_copies_are_the_backends() -> None:
    sentences = SHAPE["sentences"]
    assert sentences["missing"] == adopt.MISSING
    assert sentences["stale"] == adopt.STALE
    assert sentences["ambiguous"] == adopt.AMBIGUOUS
    assert sentences["conflict"] == adopt._blocked_drifted_why("text.replace", None)
    assert sentences["unrecognised"] == adopt.UNRECOGNISED
    assert sentences["textReplaceGone"] == f"{adopt.TARGET_NOUNS['text.replace']}已经不在了"
    assert sentences["textInsertGone"] == f"{adopt.TARGET_NOUNS['text.insert']}已经不在了"
    assert sentences["undoModified"] == adopt.UNDO_MODIFIED
    assert sentences["writeFailed"] == adopt.WRITE_FAILED
    assert sentences["noPoint"] == adopt.NO_POINT
