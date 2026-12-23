"""长对话第二步（order-be-long-chat 第二步，EXP-BATCH13 单 33 ③⑤；`compaction.py`，合同 `contracts/long-chat-2.json`）：切、摘要两块、换上、
读前面原话的工具、作废、撤回、再压、太长失败、自动压、期间作者又发了一句。

对话走产品入口（`run_agui_dispatch`），每一轮的模型是脚本、第一次被问时记下收到的全部文字；AI 那一块的模型另是一个脚本（换 `compaction.summary_model`），
记下它收到的那一段。三条线用 `NAVELSTAR_CHAT_LINES` 调小（同 e2e）。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart, UserPromptPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.collab as collab_module
from backend.app import create_app
from backend.tests.conftest import run_agui_dispatch


def _c() -> Any:
    """`backend.compaction`，用到时才取：刀 K0 把改过的文件换回改前时它 import 不进来，那一条各自红，不是整份收不起来。"""
    from backend import compaction
    return compaction


CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "long-chat-2.json").read_text(encoding="utf-8"))
T = "compact-thread"
LINES = "NAVELSTAR_CHAT_LINES"
Step = list[tuple[str, dict[str, Any]]] | str


def _said(messages: Any) -> str:
    out: list[str] = []
    for message in messages:
        for part in getattr(message, "parts", []):
            for name in ("content", "args"):
                value = getattr(part, name, None)
                if value is not None:
                    out.append(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str))
    return "\n".join(out)


class _Script:
    """每一轮一份脚本（第 i 次被问照第 i 步：一组工具调用或一句话）；第一次被问时记下收到的（`seen`）。"""

    def __init__(self) -> None:
        self.rounds: list[list[Step]] = []
        self.seen: list[str] = []

    def model(self, *_args: Any) -> FunctionModel:
        steps = self.rounds.pop(0) if self.rounds else []
        turn = 0

        async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
            nonlocal turn
            if turn == 0:
                self.seen.append(_said(messages))
            step = steps[turn] if turn < len(steps) else "好的。"
            turn += 1
            if isinstance(step, str):
                yield step
                return
            yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"c-{len(self.seen)}-{turn}-{index}")
                   for index, (name, args) in enumerate(step)}

        return FunctionModel(stream_function=stream)


class _Summary:
    """AI 那一块的脚本模型：回 `reply`（或者抛 `boom`），记下收到的那一段（`asked`）。"""

    def __init__(self) -> None:
        self.reply = "第 2 轮：作者要第一章收得更冷（不确定是不是全书都这样）。"
        self.boom: Exception | None = None
        self.asked: list[str] = []
        self.during: Any = None

    def model(self, _choice: Any) -> FunctionModel:
        def answer(messages: Any, _info: Any) -> ModelResponse:
            self.asked.append(_said(messages))
            if self.during is not None:
                self.during()
            if self.boom is not None:
                raise self.boom
            return ModelResponse(parts=[TextPart(self.reply)])
        return FunctionModel(function=answer)


@pytest.fixture(autouse=True)
def no_calibration(monkeypatch: pytest.MonkeyPatch) -> None:
    """脚本模型自己估的用量没意义（几十 token），校准会把每一轮缩成几乎 0：这一份里校准一律 1，大小就是按字估的（校准本身在 test_context_length）。"""
    from backend import context_length
    monkeypatch.setattr(context_length, "calibration", lambda _record: 1.0)
    try:
        monkeypatch.setattr(_c(), "calibration", lambda _record: 1.0)
    except ImportError:
        pass


@pytest.fixture
def script(monkeypatch: pytest.MonkeyPatch) -> _Script:
    one = _Script()
    monkeypatch.setattr(agent_module, "configured_model", one.model)
    return one


@pytest.fixture
def summary(monkeypatch: pytest.MonkeyPatch) -> _Summary:
    one = _Summary()
    try:
        monkeypatch.setattr(_c(), "summary_model", one.model)
    except ImportError:
        pass
    return one


def _say(package: Path, script: _Script, words: str, steps: list[Step] | None = None) -> str:
    script.rounds.append(steps or [f"{words}——这是第 {len(script.seen) + 1} 轮的回答。"])
    status, body = run_agui_dispatch(package, T, f"run-{len(script.seen)}", words)
    assert status == 200, body
    return body


def _ids(client: TestClient) -> list[str]:
    return [one["id"] for one in client.get(f"/agent/threads/{T}").json()["rounds"]]


def _first_words(rounds: list[list[Any]]) -> str:
    """发出去的第一轮里作者那一句前面带的（开场盘点 + 摘要那一段）和作者那一句。"""
    return "\n".join(part.content for part in rounds[0][0].parts if isinstance(part, UserPromptPart) and isinstance(part.content, str))


def _five_rounds(seeded: Path, script: _Script, client: TestClient) -> list[str]:
    """五轮：第 1 轮读一章，第 2 轮提议删 t0（作者采纳），第 3 轮作者贴了一大段，第 4、5 轮各说一句。每一轮作者的话、AI 的话都带自己的记号。"""
    _say(seeded, script, "第一轮原话：先读第一章", [[("read_chapter", {"chapter_id": "c1"})], "第一轮回答记号 A1"])
    _say(seeded, script, "第二轮原话：把三年前那个点删掉", [[("propose_time_point", {"action": "remove", "id": "t0", "rationale": "用不上了"})],
                                                       "第二轮回答记号 A2"])
    [removal] = [str(one["id"]) for one in client.get(f"/change-sets/{_ids(client)[1]}/items").json()]
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    _say(seeded, script, "第三轮原话：" + "她推门进来，雨水顺着伞骨往下淌。" * 60, ["第三轮回答记号 A3"])
    _say(seeded, script, "第四轮原话：接着说", ["第四轮回答记号 A4"])
    _say(seeded, script, "第五轮原话：再说一句", ["第五轮回答记号 A5"])
    return [removal]


def _lines_keeping_two(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """控制线刚好装得下最近两轮（第 4、5 轮），前三轮压掉；提示线、自动线放很高（不自动压）。"""
    rounds = collab_module.load_history_rounds(seeded, T, with_summary=False)
    from backend.context_length import estimate_messages
    sizes = [estimate_messages(one) for one in rounds]
    monkeypatch.setenv(LINES, f"{10**9},{10**9},{sizes[-1] + sizes[-2]}")


def test_the_cut_keeps_the_longest_tail_under_the_control_line_and_always_the_newest_round(monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：切——几轮大小不一，留下的是不超控制线的最长尾巴；最新一轮单独超线也留。变异点：最新一轮超线被切掉。"""
    assert _c().choose_cut([5, 3, 8, 2, 4], 7) == 3
    assert _c().choose_cut([1, 1, 30], 10) == 2
    assert _c().choose_cut([2, 2], 100) == 0
    assert _c().choose_cut([], 10) == 0
    assert _c().lines_for(128_000) == {"prompt": 64_000, "auto": 89_600, "control": 32_000}
    assert _c().lines_for(1_000_000) == {"prompt": 80_000, "auto": 120_000, "control": 40_000}
    monkeypatch.setenv(LINES, "10,20,5")
    assert _c().lines_for(128_000) == {"prompt": 10, "auto": 20, "control": 5}


def test_a_compressed_thread_sends_the_summary_and_the_tail_with_every_author_word_kept(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：压完以后下一轮发给模型的是摘要 + 留下的两轮，不是全部；程序块里每一轮作者原话逐字（贴了大段的留头尾 + 多少字）、读过什么、提议和书里的记录
    一致；AI 块是这条对话的模型（脚本）写的。变异点：作者原话被概括；压完下一轮还发全部。"""
    client = TestClient(create_app(seeded))
    [removal] = _five_rounds(seeded, script, client)
    ids = _ids(client)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"

    rounds = collab_module.load_history_rounds(seeded, T)
    assert len(rounds) == 2
    lead = _first_words(rounds)
    assert "第 1–3 轮已压缩" in lead and "read_earlier_rounds" in lead
    for words in ("第一轮原话：先读第一章", "第二轮原话：把三年前那个点删掉", "第四轮原话：接着说"):
        assert words in lead
    assert "（原话 " in lead and "要看全文用 read_earlier_rounds 读第 3 轮" in lead  # 第三轮贴的大段只留头尾
    assert "read_chapter（chapter_id=c1）" in lead
    assert f"第 2 轮的提议｜第 1 条｜time.point.remove｜三年前 （id=t0）｜已采纳｜编号 {removal}" in lead
    assert summary.reply in lead and "第一轮回答记号 A1" in summary.asked[0]

    _say(seeded, script, "第六轮原话：现在呢", ["第六轮回答"])
    sent = script.seen[-1]
    assert "第 1–3 轮已压缩" in sent and "第四轮回答记号 A4" in sent and "第五轮回答记号 A5" in sent
    for gone in ("第一轮回答记号 A1", "第二轮回答记号 A2", "第三轮回答记号 A3"):
        assert gone not in sent

    length = client.get(f"/agent/threads/{T}/length").json()
    active = length["compaction"]["active"]
    assert (active["firstRound"], active["lastRound"], active["lastRoundId"], active["reason"]) == (1, 3, ids[2], "manual")
    assert length["compaction"]["last"]["outcome"] == "replaced" and length["compaction"]["running"] is False
    view = client.get(f"/agent/threads/{T}/summary").json()
    assert view["aiBlock"] == summary.reply and "第一轮原话：先读第一章" in view["programBlock"] and view["text"] in lead
    # 屏幕上照旧是全部轮次，messages_json 一个字不动。
    assert len(_ids(client)) == 6


def test_new_rounds_append_after_the_cut_until_the_next_compression(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """只在压的那一下切：两次压之间新说的几轮照常接在后面，发出去的开头（摘要那一段）每一轮一样。变异点：每轮重切。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    before = _first_words(collab_module.load_history_rounds(seeded, T))
    _say(seeded, script, "第六轮原话", ["第六轮回答"])
    _say(seeded, script, "第七轮原话", ["第七轮回答"])
    rounds = collab_module.load_history_rounds(seeded, T)
    assert len(rounds) == 4 and _first_words(rounds) == before
    assert "第四轮回答记号 A4" in _said(rounds[0])


def test_a_summary_that_is_not_shorter_or_fails_or_names_what_the_book_lacks_is_not_used(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：比原来长的不换；生成失败不换；AI 块里的提议编号、章名对不上书的不换——发出去的照旧是全部，最近一次的结果说为什么。
    变异点：生成失败照换（另：没明显变短照换、对不上照换）。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    full = len(collab_module.load_history_rounds(seeded, T))
    last = lambda: client.get(f"/agent/threads/{T}/length").json()["compaction"]

    summary.reply = "很长的归纳。" * 20_000
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "not_shorter"
    assert len(collab_module.load_history_rounds(seeded, T)) == full and last()["active"] is None

    summary.reply, summary.boom = "不会用到", RuntimeError("connection reset by peer")
    failed = _c().compact_now(seeded, T, "manual")
    # 前缀只留前端那一个「压缩未完成：」（单 33 第二步返修 a）：后端回的就是原因那一句，认不出的是「模型返回错误。」。变异点：前缀照旧加。
    assert failed["outcome"] == "failed" and failed["detail"] == "模型返回错误。"
    assert len(collab_module.load_history_rounds(seeded, T)) == full and last()["last"]["outcome"] == "failed"

    summary.boom = None
    summary.reply = "第 2 轮提了 00000000-0000-4000-8000-000000000000；第 3 轮谈过章「没有这一章」。"
    wrong = _c().compact_now(seeded, T, "manual")
    assert wrong["outcome"] == "mismatch" and "没有这一章" in wrong["detail"]
    assert len(collab_module.load_history_rounds(seeded, T)) == full


def test_reading_earlier_rounds_gives_back_the_original_words(seeded: Path, script: _Script, summary: _Summary,
                                                              monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：读前面原话的工具回的是原文（存下的、不瘦身）：作者的话、AI 的话、调了哪些工具；按轮号、一次最多 5 轮。走产品入口调这个工具。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    _say(seeded, script, "第一轮说了什么", [[("read_earlier_rounds", {"from_round": 1, "to_round": 3})], "看过了。"])
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        [result] = [json.loads(row[0]) for row in conn.execute("SELECT result_json FROM tool_call WHERE tool_name='read_earlier_rounds'")]
    first, second, third = result["rounds"]
    assert (first["round"], first["author"], first["assistant"]) == (1, "第一轮原话：先读第一章", "第一轮回答记号 A1")
    assert first["tools"] == [{"name": "read_chapter", "args": {"chapter_id": "c1"}}]
    assert second["tools"][0]["name"] == "propose_time_point" and third["author"].endswith("雨水顺着伞骨往下淌。")
    assert result["total_rounds"] == 6 - 1  # 这一轮自己还没存
    assert _c().earlier_rounds(seeded, T, 1, 99)["rounds"][-1]["round"] == 5
    assert "error" in _c().earlier_rounds(seeded, T, 9, 9)


def test_deleting_a_compressed_round_voids_the_summary(seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：删掉已压进去的一轮 → 那份摘要作废：下一轮整段发（显示中的轮次全部），撤回删除也不会再用它。变异点：删了压进去的一轮不作废。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    second = _ids(client)[1]
    assert client.delete(f"/agent/threads/{T}/rounds/{second}").status_code == 200
    assert client.get(f"/agent/threads/{T}/length").json()["compaction"]["active"] is None
    assert len(collab_module.load_history_rounds(seeded, T)) == 4
    assert client.post(f"/agent/manage/threads/{T}/rounds/{second}/restore").status_code == 200
    assert len(collab_module.load_history_rounds(seeded, T)) == 5
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        assert [row[0] for row in conn.execute("SELECT status FROM thread_summary")] == ["invalid"]


def test_undoing_a_compression_sends_everything_again(seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch) -> None:
    """撤回压缩：下一轮又整段发；再撤一次 409；查看摘要 404。变异点：撤回不生效。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    assert client.post(f"/agent/threads/{T}/compress/undo").json() == {"undone": True}
    assert len(collab_module.load_history_rounds(seeded, T)) == 5
    assert client.post(f"/agent/threads/{T}/compress/undo").json()["error"] == "not_compressed"
    assert client.get(f"/agent/threads/{T}/summary").status_code == 404


def test_compressing_again_extends_the_range_and_writes_on_after_the_last_ai_block(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """再压：程序块每次从原始记录重算（管的范围往后延，第 1 轮作者原话还在）；AI 块在上一份后面补写新的几轮（模型只看到新压进去的那几轮 + 上一份），
    不做摘要的摘要。变异点：AI 块不补写（整份换掉）。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    first_ai = summary.reply
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    # 新说的第 6 轮贴了一大段（再压时它被压进去、作者原话只留头尾），第 7 轮一句话；控制线只装得下第 7 轮。
    _say(seeded, script, "第六轮原话：" + "灯在走廊尽头一闪一闪。" * 300, ["第六轮回答记号 A6"])
    _say(seeded, script, "第七轮原话", ["第七轮回答记号 A7"])
    from backend.context_length import estimate_messages
    last = estimate_messages(collab_module.load_history_rounds(seeded, T, with_summary=False)[-1])
    monkeypatch.setenv(LINES, f"{10**9},{10**9},{last + 5}")
    summary.reply = "第 6 轮：作者贴了走廊那一段。"
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    view = client.get(f"/agent/threads/{T}/summary").json()
    assert (view["firstRound"], view["lastRound"]) == (1, 6)
    assert view["aiBlock"] == f"{first_ai}\n{summary.reply}"
    assert "第一轮原话：先读第一章" in view["programBlock"] and "第五轮原话：再说一句" in view["programBlock"]
    assert "要看全文用 read_earlier_rounds 读第 6 轮" in view["programBlock"]
    asked = summary.asked[-1]
    assert "上一份" in asked and first_ai in asked and "第四轮回答记号 A4" in asked and "第六轮回答记号 A6" in asked
    assert "第一轮回答记号 A1" not in asked
    assert len(collab_module.load_history_rounds(seeded, T)) == 1
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        assert sorted(row[0] for row in conn.execute("SELECT status FROM thread_summary")) == ["active", "replaced"]


def test_an_author_message_during_compression_keeps_the_full_history(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """压的期间作者又发了一句（这里在 AI 那一块生成时存进一轮）→ 这次不换，照旧整段发，最近一次的结果说为什么。变异点：期间作者又发了也照换。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    summary.during = lambda: collab_module.save_round(seeded, thread_id=T, round_id="late", focus={}, user_message="压的时候又说了一句",
                                                      context_text="", messages=[ModelResponse(parts=[TextPart("嗯")])], tool_calls=[])
    outcome = _c().compact_now(seeded, T, "manual")
    assert outcome["outcome"] == "interrupted" and outcome["detail"] == "压缩期间有新消息，已保留原对话。"
    assert client.get(f"/agent/threads/{T}/length").json()["compaction"]["active"] is None
    assert len(collab_module.load_history_rounds(seeded, T)) == 6


def test_a_round_over_the_auto_line_is_compressed_in_the_background_after_it_ends(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """一轮说完、这条对话过了自动线 → 后台压（reason auto），这一轮收尾不等它；压完下一轮发的是摘要。过不了线的不压。变异点：过自动线不自动压。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    assert _c().wait_idle(seeded, T)
    assert client.get(f"/agent/threads/{T}/length").json()["compaction"]["active"] is None  # 缺省的线：远没到
    rounds = collab_module.load_history_rounds(seeded, T, with_summary=False)
    from backend.context_length import estimate_messages
    keep = estimate_messages(rounds[-1]) + 200  # 下一轮说完：留得下第 4–6 轮（都是一两句），第 3 轮（贴的大段）往前都压掉
    monkeypatch.setenv(LINES, f"1,1,{keep}")
    _say(seeded, script, "第六轮原话：过线了", ["第六轮回答"])
    assert _c().wait_idle(seeded, T)
    active = client.get(f"/agent/threads/{T}/length").json()["compaction"]["active"]
    assert active is not None and active["reason"] == "auto"


def test_compress_route_refuses_while_the_thread_is_answering(seeded: Path, script: _Script, summary: _Summary) -> None:
    client = TestClient(create_app(seeded))
    _say(seeded, script, "第一句")
    collab_module.mark_round_running(seeded, T, "r-running", "run-x")
    try:
        refused = client.post(f"/agent/threads/{T}/compress")
        assert refused.status_code == 409 and refused.json()["error"] == "round_running"
    finally:
        collab_module.clear_round_running(seeded, T, "r-running")
    assert client.post(f"/agent/threads/{T}/compress").json()["status"] in ("started", "running")
    assert _c().wait_idle(seeded, T)
    assert client.get(f"/agent/threads/{T}/length").json()["compaction"]["last"]["outcome"] == "nothing"
    assert client.post("/agent/threads/nope/compress").status_code == 404


def test_too_long_because_of_the_thread_says_so_and_compresses_right_away(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：一轮因为对话本身太长失败 → 那一句新的话（thread_too_long：不叫作者缩小范围），后端马上在后台压；压完前端重发那一句，发出去的是摘要 +
    尾巴；重发还是太长 → 还是那一句。变异点：太长失败不说新话。"""
    client = TestClient(create_app(seeded))
    # 先把自动线调到够不着，再说那三轮大段话：缺省的线（128k 的 70%）下第三轮说完就过线，后台会按 auto 自己先压一次，和后面「太长」那一下抢
    # （gate 满负载时 auto 那一下先压完，这一条看到的 reason 是 auto；EXPICK gate-2 红过一次）。
    monkeypatch.setenv(LINES, f"{10**9},{10**9},{10**9}")
    for index in range(3):
        _say(seeded, script, f"第 {index + 1} 轮原话：" + "长段落。" * 8_000, [f"第 {index + 1} 轮回答"])
    assert _c().wait_idle(seeded, T)
    rounds = collab_module.load_history_rounds(seeded, T, with_summary=False)
    from backend.context_length import estimate_messages
    monkeypatch.setenv(LINES, f"{10**9},{10**9},{estimate_messages(rounds[-1]) + 10}")

    def too_long(*_args: Any) -> FunctionModel:
        async def stream(_messages: Any, _info: Any) -> AsyncIterator[str]:
            raise RuntimeError("This model's maximum context length is 8192 tokens.")
            yield ""  # pragma: no cover
        return FunctionModel(stream_function=stream)

    monkeypatch.setattr(agent_module, "configured_model", too_long)
    _, body = run_agui_dispatch(seeded, T, "run-long", "第四轮原话：接着写")
    assert '"code":"thread_too_long"' in body.replace(" ", "") and "对话长度已超出模型的上下文窗口。" in body
    assert _c().wait_idle(seeded, T)
    state = client.get(f"/agent/threads/{T}/length").json()["compaction"]
    assert state["active"] is not None and state["active"]["reason"] == "too_long"

    monkeypatch.setattr(agent_module, "configured_model", script.model)
    _say(seeded, script, "第四轮原话：接着写", ["这次接住了"])
    assert "已压缩" in script.seen[-1] and "第 1 轮回答" not in script.seen[-1]


def test_a_summary_led_block_merges_with_the_authors_words_on_the_relay_path() -> None:
    """中转那条路（OpenAI 兼容）：摘要那一段（没有开场盘点时开头是 SUMMARY_LEAD）和紧跟着的作者那一条合成一条 user，不留两条挨着的 user。"""
    from backend.history_pointers import SUMMARY_LEAD
    from backend.settings import AUTHOR_WORDS_LEAD, opening_with_first_words
    merged = opening_with_first_words([{"role": "user", "content": f"{SUMMARY_LEAD}\n摘要"}, {"role": "user", "content": "作者的话"}])
    assert merged == [{"role": "user", "content": f"{SUMMARY_LEAD}\n摘要\n\n{AUTHOR_WORDS_LEAD}\n作者的话"}]


def test_the_routes_match_the_contract(seeded: Path) -> None:
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def fields(method: str, path: str) -> set[str]:
        schema = spec["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]
        return set(schemas[schema["$ref"].rsplit("/", 1)[-1]]["properties"])

    for key in ("compress", "undo", "summary"):
        one = CONTRACT[key]
        assert fields(one["method"], one["path"]) == set(one["response"]), key
    for key in ("compress", "undo"):
        assert "409" in spec["paths"][CONTRACT[key]["path"]]["post"]["responses"], key
    assert set(schemas["CompactionState"]["properties"]) == set(CONTRACT["length"]["compaction"]["fields"])
    assert set(schemas["ActiveSummary"]["properties"]) == set(CONTRACT["length"]["compaction"]["active"])
    assert set(schemas["CompactionAttempt"]["properties"]) == set(CONTRACT["length"]["compaction"]["last"])
    assert set(schemas["CompactionAttempt"]["properties"]["outcome"]["enum"]) == set(CONTRACT["length"]["compaction"]["outcomes"])
    assert set(schemas["ChatLines"]["properties"]) == set(CONTRACT["length"]["lines"]["fields"])
    # 那一句挪进了 contracts/run-errors.json 的 backend（CONTROL 11-11，同 RUN_ERROR_SENTENCES 那一张，test_run_errors 逐字比）；这里只比 code。
    from backend.run_errors import RUN_ERROR_SENTENCES, THREAD_TOO_LONG
    assert THREAD_TOO_LONG == CONTRACT["tooLong"]["code"] and THREAD_TOO_LONG in RUN_ERROR_SENTENCES and "sentence" not in CONTRACT["tooLong"]
    from backend.agent import READ_BUDGET_TOOLS
    assert CONTRACT["newTool"]["name"] in READ_BUDGET_TOOLS


# —— LENFIX（CONTROL 11-11）：「现在多长」读成同一刻的，压完以后任何时候读都是压过的数 ——

def test_after_a_compression_the_length_is_the_compressed_one(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：压完（不插时序）读 length → active 有了，roundTokens 只剩留下的那两轮（第一轮里带着摘要），tokens 比压之前小。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    assert _c().wait_idle(seeded, T)
    _lines_keeping_two(seeded, monkeypatch)
    before = client.get(f"/agent/threads/{T}/length").json()
    assert before["compaction"]["active"] is None and len(before["roundTokens"]) == 5
    assert client.post(f"/agent/threads/{T}/compress").json()["status"] in ("started", "running")
    assert _c().wait_idle(seeded, T)
    after = client.get(f"/agent/threads/{T}/length").json()
    assert after["compaction"]["active"] is not None and after["compaction"]["last"]["outcome"] == "replaced"
    from backend.context_length import estimate_messages
    assert after["roundTokens"] == [estimate_messages(one) for one in collab_module.load_history_rounds(seeded, T)]
    assert len(after["roundTokens"]) == 2 and after["tokens"] < before["tokens"]


def test_a_compression_landing_between_the_reads_still_gives_one_snapshot(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：读轮次和读压缩状态之间正好压完（第一次读轮次之后当场压一次）→ 回包还是同一刻的：active 有了，roundTokens / tokens 也是压过的，
    和压完以后再读一次一样。变异点：只读一次（轮次压之前、状态压之后）。"""
    from backend import context_length

    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    assert _c().wait_idle(seeded, T)
    _lines_keeping_two(seeded, monkeypatch)
    real = collab_module.load_history_rounds
    landed: list[str] = []

    def rounds_then_compress(package: Any, thread_id: str, **kwargs: Any) -> Any:
        rounds = real(package, thread_id, **kwargs)
        if not landed:
            landed.append(_c().compact_now(package, thread_id, "manual")["outcome"])
        return rounds

    monkeypatch.setattr(collab_module, "load_history_rounds", rounds_then_compress)
    length = context_length.thread_length(seeded, T)
    assert landed == ["replaced"]
    monkeypatch.setattr(collab_module, "load_history_rounds", real)
    assert length["compaction"]["active"] is not None and len(length["roundTokens"]) == 2
    assert {key: value for key, value in length.items() if key != "compaction"} == {
        key: value for key, value in context_length.thread_length(seeded, T).items() if key != "compaction"}


def test_the_background_check_does_not_compress_again_when_someone_just_did(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """自动那一路拿到「正在压」以后再量一次：量的时候还过线、真要压时别处已经压完了（这里在再量之前先手动压一次）→ 不再压第二次。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    assert _c().wait_idle(seeded, T)
    _lines_keeping_two(seeded, monkeypatch)
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    asked = len(summary.asked)
    from backend.context_length import thread_length

    def still() -> bool:  # 同 `after_round` 给的那一个：再量一次；已经压过，不再过线
        return bool(thread_length(seeded, T)["tokens"] >= 10 ** 12)

    assert _c().compact_now(seeded, T, "auto", still_needed=still)["outcome"] == "not_needed"
    assert len(summary.asked) == asked and client.get(f"/agent/threads/{T}/length").json()["compaction"]["active"]["reason"] == "manual"


def test_what_the_compaction_says_back_is_plain_and_has_no_prefix() -> None:
    """单 33 第二步返修 a（作者 11-11 批，右边那一列照原句落）：`compaction.py` 回给前端的那几句里没有「压缩没做成」「作者」「这次没换」
    （前缀只留前端那一个「压缩未完成：」）；超时、认不出的错各是那一句，认得出的照 run_errors 那一句。不查注释、测试名：只看字串常量。"""
    import ast
    from pathlib import Path as _Path

    from backend.run_errors import RUN_ERROR_SENTENCES

    source = (_Path(__file__).parents[1] / "compaction.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    # 回给前端的就这两处：`_record(package, thread_id, outcome, reason, detail)` 的 detail，和 `_failure_sentence` 回的那一句。写给摘要模型的
    # 提示（`SUMMARY_INSTRUCTIONS` 里有「作者」）不算。
    spots: list[ast.AST] = [node.args[4] for node in ast.walk(tree)
                            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "_record" and len(node.args) >= 5]
    spots += [ret.value for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name == "_failure_sentence"
              for ret in ast.walk(node) if isinstance(ret, ast.Return) and ret.value is not None]
    said = [leaf.value for spot in spots for leaf in ast.walk(spot) if isinstance(leaf, ast.Constant) and isinstance(leaf.value, str)]
    assert len(said) >= 8, said
    assert said and not [one for one in said if any(word in one for word in ("压缩没做成", "作者", "这次没换"))]
    assert _c()._failure_sentence(TimeoutError()) == "模型响应超时。"
    assert _c()._failure_sentence(RuntimeError("boom")) == "模型返回错误。"
    from pydantic_ai.exceptions import ModelHTTPError
    assert _c()._failure_sentence(ModelHTTPError(503, "m", {"error": "x"})) == RUN_ERROR_SENTENCES["provider_unavailable"]


def test_auto_compression_that_failed_waits_for_the_thread_to_grow_and_stops_after_two_failures(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据（AITRUST 第 4 条）：~~过了自动线、压缩失败，下一轮收尾又起一次~~（实测 7 轮发了 6 次）。现在：失败一次，下一轮只说一句不再压；对话又长了一截
    （一条控制线那么长）再试一次；连续两次失败就停，再长也不自动压，作者看得见最近那一句「压缩未完成」的原因；记在库里（重启不清零）；作者手动压
    不受限制，成功一次清零。变异点：失败了照旧每轮重压；失败次数只记在进程里。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    assert _c().wait_idle(seeded, T)
    rounds = collab_module.load_history_rounds(seeded, T, with_summary=False)
    from backend.context_length import estimate_messages
    keep = estimate_messages(rounds[-1]) + 200
    monkeypatch.setenv(LINES, f"1,1,{keep}")
    summary.boom = RuntimeError("connection reset by peer")
    long_words = "她推门进来，雨水顺着伞骨往下淌，灯影在墙上晃了一下。" * 120

    _say(seeded, script, "第六轮原话：过线了", ["第六轮回答"])
    assert _c().wait_idle(seeded, T) and len(summary.asked) == 1
    _say(seeded, script, "第七轮原话：再说一句", ["第七轮回答"])
    assert _c().wait_idle(seeded, T) and len(summary.asked) == 1  # 同一段内容失败过：不再压
    _say(seeded, script, "第八轮原话：" + long_words, ["第八轮回答"])
    assert _c().wait_idle(seeded, T) and len(summary.asked) == 2  # 又长了一截：再试一次
    for words in ("第九轮原话：" + long_words, "第十轮原话：" + long_words):
        _say(seeded, script, words, ["回答"])
        assert _c().wait_idle(seeded, T) and len(summary.asked) == 2  # 连着两次失败：停，等作者手动压
    compaction = client.get(f"/agent/threads/{T}/length").json()["compaction"]
    assert compaction["last"]["outcome"] == "failed" and compaction["last"]["detail"] == "模型返回错误。"
    assert _c()._auto_failures(seeded, T)[0] == 2  # 在协作库里：重启程序照旧是 2

    summary.boom = None
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    assert _c()._auto_failures(seeded, T) == (0, None)


def _spend_rows(package: Path, kind: str) -> list[sqlite3.Row]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute("SELECT * FROM spend_record WHERE kind = ? ORDER BY id", (kind,)).fetchall()
    finally:
        conn.close()


def test_every_compaction_that_asked_the_model_is_counted_in_usage_even_when_it_is_not_used(
    seeded: Path, script: _Script, summary: _Summary, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """用量（EXPORTUSE）：问了模型就记一行（`spend_record`），换没换上都算；没问到（报错）不记。变异点：只有换上的那一次才记。"""
    client = TestClient(create_app(seeded))
    _five_rounds(seeded, script, client)
    _lines_keeping_two(seeded, monkeypatch)
    summary.reply = "很长的归纳。" * 20_000
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "not_shorter"
    summary.reply, summary.boom = "不会用到", RuntimeError("connection reset by peer")
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "failed"
    summary.boom, summary.reply = None, "第 2 轮：作者要第一章收得更冷。"
    assert _c().compact_now(seeded, T, "manual")["outcome"] == "replaced"
    rows = _spend_rows(seeded, "compaction")
    assert len(rows) == 2
    assert all(row["calls"] == 1 and row["input_tokens"] and row["output_tokens"] for row in rows)
    assert {row["model"] for row in rows} == {"function:answer:"}
