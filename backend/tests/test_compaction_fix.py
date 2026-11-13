"""压缩只按能压的那几轮判断（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」；单子 orders/order-compaction-fix.md，
合同 contracts/long-chat-2.json 的 length.compactionFix；起因 worker-out/compaction-hint-be/report.md）。

对话走产品入口（`run_agui_dispatch`：真 agent、真量请求、真瘦身），普通的一轮照 COMPACTHINT 的 probe：作者问一句、带焦点那一章的开场上下文清单，
模型先读一章、再回两条建议。窗口按档案里这个模型填的（`contextWindows`）/ 撞过「太长」记下的（`learnedContextWindows`）。脚本模型自己估的用量没意义，
校准一律 1（同 test_compaction）。

判据（单子 be 第 7 条）：
1. 4 轮普通对话：窗口 128k / 64k / 32k、撞过一次「太长」以后（连新开的对话）都不提示压缩、不自动压；撞过以后（和 32k）回 `tightWindow`。
2. 历史真的长：提示、`compressibleRounds` > 0，点压缩真压掉了那几轮。
3. 恒等式：凡是该提示 / 该自动压的，`choose_cut` > 0（参数化扫窗口 × 历史大小）；`tightWindow` 时都不。
4. 系统提示进 `fixed_tokens`。
5. 压不了时那一句是「暂无可压缩的轮次：之前的对话内容还不多。」（只有一轮也是）。
"""
from __future__ import annotations

import json
import math
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import first_request_size, load_history_rounds, save_round
from backend.context_length import TIGHT_SHARE, estimate_messages, estimate_request, estimate_tokens
from backend.tests.conftest import run_agui_dispatch

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = json.loads((ROOT / "contracts" / "long-chat-2.json").read_text(encoding="utf-8"))
T, T2 = "fix-thread", "fix-thread-new"
PROFILE, MODEL = "p-fix", "relay-model"
LENGTH = "/agent/threads/{}/length"
REPLY = ("读完了。两点建议：\n1. 开头三段都在交代背景，节奏偏慢。可以把「夜巡」那一段提到最前面，先让人物动起来，背景放到第二场再补。\n"
         "2. 中段对话来回太多，读者容易走神。建议删掉两三轮寒暄，留下推进线索的那几句；结尾那句可以更短，留个悬念。\n要不要我照第一点给你拟一版开头？")
ROUNDS = [("看看第一章的节奏，哪里拖了？", "c1"), ("第二章人物出场是不是太密了？", "c2"), ("第三章结尾的钩子够不够？", "c3"),
          ("前三章整体看，有什么最该先改的？", "c1")]
LONG_LINE = "她推门进来，雨水顺着伞骨往下淌，灯影在墙上晃了一晃。"


def _c() -> Any:
    from backend import compaction
    return compaction


@pytest.fixture(autouse=True)
def no_calibration(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend import context_length
    monkeypatch.setattr(context_length, "calibration", lambda _record: 1.0)
    monkeypatch.setattr(_c(), "calibration", lambda _record: 1.0)


@pytest.fixture
def summary(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    asked: list[str] = []

    def model(_choice: Any) -> FunctionModel:
        def answer(messages: Any, _info: Any) -> ModelResponse:
            asked.append("asked")
            return ModelResponse(parts=[TextPart("第 1 轮：作者想先看节奏（不确定是不是全书都这样）。")])
        return FunctionModel(function=answer)

    monkeypatch.setattr(_c(), "summary_model", model)
    return asked


def _settings(client: TestClient, **windows: Any) -> None:
    """档案 `PROFILE` 里只有 `MODEL`；`windows` 是档案里那两格（`contextWindows` / `learnedContextWindows`）。选它当对话模型：每一轮记下它。"""
    path = Path(os.environ["NAVELSTAR_CONFIG_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    (path / "settings.json").write_text(json.dumps({"version": 3, "profiles": [{
        "id": PROFILE, "name": "中转", "baseUrl": "http://relay.invalid", "apiKey": "k", "enabled": True,
        "enabledModels": [MODEL], "availableModels": [MODEL], **windows}]}, ensure_ascii=False), encoding="utf-8")
    assert client.put("/settings/agent", json={"profileId": PROFILE, "model": MODEL, "reasoningEffort": None}).status_code == 200


def _reading(chapter: str, reply: str = REPLY) -> Any:
    def model(*_args: Any) -> FunctionModel:
        turn = 0

        async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
            nonlocal turn
            turn += 1
            if turn == 1:
                yield {0: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": chapter}), tool_call_id=f"read-{chapter}")}
                return
            yield reply
        return FunctionModel(stream_function=stream)
    return model


def _context_text(package: Path, chapter: str) -> str:
    from backend.context_list import _current_story_time, build_context_list, render_context_list
    from backend.storage import load_work
    book = load_work(package)
    at = {"chapterId": chapter, "beatId": None}
    return render_context_list(build_context_list(book, {"at": at}, _current_story_time(book, at)["id"]))


def _round(package: Path, monkeypatch: pytest.MonkeyPatch, words: str, chapter: str, run: str, thread: str = T, reply: str = REPLY) -> None:
    monkeypatch.setattr(agent_module, "configured_model", _reading(chapter, reply))
    status, body = run_agui_dispatch(package, thread, run, words, context_text=_context_text(package, chapter))
    assert status == 200, body


def _four_rounds(package: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for number, (words, chapter) in enumerate(ROUNDS, start=1):
        _round(package, monkeypatch, words, chapter, f"run-{number}")
    assert _c().wait_idle(package, T)


def _open_history(package: Path, thread: str = T) -> list[int]:
    """能压的那几轮各多大（没压过：全部重发的轮次）。"""
    return [estimate_messages(one) for one in load_history_rounds(package, thread, with_summary=False)]


# ---------------------------------------------------------------------------
# 判据 1：4 轮普通对话不提示
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("window", [None, 64_000, 32_000])
def test_four_ordinary_rounds_never_suggest_compressing_whatever_the_window(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, window: int | None,
) -> None:
    """4 轮普通对话（每轮读一章、回两条建议）：「对话多长」只是这 4 轮重发的历史（瘦身后几百一轮），线按窗口 − 固定那一截算；不提示、不自动压。
    32k 比固定那一截还小：留给历史的空间是 0，回 `tightWindow`。变异点：固定那一截又算回「对话多长」；线的基数还是整个窗口。"""
    client = TestClient(create_app(seeded))
    _settings(client, **({"contextWindows": {MODEL: window}} if window else {}))
    _four_rounds(seeded, monkeypatch)
    length = client.get(LENGTH.format(T)).json()
    fixed, limit = length["fixedTokens"], window or 128_000
    # 前提：32k 那一种快占满（32k − 固定那一截 < 32k 的 20%，固定那一截 > 25,600）、64k 那一种不算（< 51,200）。COMPACTHINT 量的是约 3.7 万，
    # 工具说明瘦身（单子 order-tool-slim，be-toolslim e6ed436）以后约 3.1 万，两头都还在。~~30_000 < fixed~~：瘦身以后贴着线，按道理的范围写。
    assert 0.8 * 32_000 < fixed < 0.8 * 64_000, fixed
    assert (length["limit"], length["historySpace"]) == (limit, max(0, limit - fixed))
    assert length["lines"] == _c().lines_for(max(0, limit - fixed))
    history = _open_history(seeded)
    assert len(history) == 4 and length["tokens"] == sum(history) < 4_000
    assert length["requestTokens"] == fixed + sum(length["roundTokens"])
    assert length["suggestCompress"] is False
    tight = limit - fixed < TIGHT_SHARE * limit
    assert (length["tightWindow"] is not None) is tight is (window == 32_000)
    if tight:
        assert length["tightWindow"] == {"limit": limit, "fixed": fixed, "limitSource": "setting"}
    else:
        assert length["compressibleRounds"] == 0
    assert length["compaction"]["active"] is None and length["compaction"]["last"] is None  # 也没自动压过


def test_after_a_too_long_hit_the_window_is_tight_and_nothing_is_suggested_even_in_a_new_thread(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """朋友那种（COMPACTHINT）：4 轮以后撞一次「太长」→ 窗口记成撞的那一次请求有多大（约等于固定那一截 + 一点历史）。之后这条对话、新开的对话：
    回 `tightWindow`（limitSource learned），不提示、不自动压。变异点：tightWindow 时照旧提示；照旧自动压。"""
    client = TestClient(create_app(seeded))
    _settings(client)
    _four_rounds(seeded, monkeypatch)

    def too_long(*_args: Any) -> FunctionModel:
        async def stream(_messages: Any, _info: Any) -> AsyncIterator[str]:
            raise RuntimeError("This model's maximum context length is 32768 tokens. Please reduce the length of the messages.")
            yield ""  # pragma: no cover
        return FunctionModel(stream_function=stream)

    monkeypatch.setattr(agent_module, "configured_model", too_long)
    run_agui_dispatch(seeded, T, "run-5", "再看看第二章。", context_text=_context_text(seeded, "c2"))
    assert _c().wait_idle(seeded, T)
    stored = json.loads((Path(os.environ["NAVELSTAR_CONFIG_HOME"]) / "settings.json").read_text(encoding="utf-8"))
    learned = stored["profiles"][0]["learnedContextWindows"][MODEL]
    for thread in (T, T2):
        if thread == T2:
            _round(seeded, monkeypatch, "看看第一章。", "c1", "run-new-1", thread=T2)
            assert _c().wait_idle(seeded, T2)
        length = client.get(LENGTH.format(thread)).json()
        assert (length["limit"], length["limitSource"]) == (learned, "learned")
        assert length["tightWindow"] == {"limit": learned, "fixed": length["fixedTokens"], "limitSource": "learned"}, thread
        assert length["suggestCompress"] is False, thread
        assert length["compaction"]["active"] is None and length["compaction"]["last"] is None, thread
        assert not _c().worth_auto(length), thread


# ---------------------------------------------------------------------------
# 判据 2：历史真的长 → 提示、真压掉
# ---------------------------------------------------------------------------


def test_a_really_long_history_is_suggested_and_compressing_removes_those_rounds(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, summary: list[str],
) -> None:
    """窗口 64k：一轮一轮往下聊、每轮回一大段（留给历史的空间的 8% 左右），直到能压的那几轮过了提示线（还没到自动线）：提示、`compressibleRounds` > 0；
    点「压缩」→ 真压掉了那几轮（摘要管到第 compressibleRounds 轮），之后不再提示。变异点：线的基数还是整个窗口（钉在 `lines` 那一句：这一条
    按回包的线找过线的那一轮，光看「提示了、压掉了」挡不住它——刀 K3 第一跑时这里没红）；压缩那一下切的和长度回包说的不是同一处。"""
    client = TestClient(create_app(seeded))
    _settings(client, contextWindows={MODEL: 64_000})
    _round(seeded, monkeypatch, *ROUNDS[0], "run-1")
    space = client.get(LENGTH.format(T)).json()["historySpace"]
    chunk = LONG_LINE * max(1, int(0.08 * space) // len(LONG_LINE))
    length: dict[str, Any] = {}
    for number in range(2, 20):
        _round(seeded, monkeypatch, f"第 {number} 轮：接着说", "c2", f"run-{number}", reply=f"第 {number} 轮的分析。\n{chunk}")
        assert _c().wait_idle(seeded, T)
        length = client.get(LENGTH.format(T)).json()
        if length["tokens"] >= length["lines"]["prompt"]:
            break
    lines = length["lines"]
    assert length["historySpace"] == 64_000 - length["fixedTokens"] and lines == _c().lines_for(length["historySpace"])
    assert lines["prompt"] <= length["tokens"] < lines["auto"], (length["tokens"], lines)
    assert length["compaction"]["last"] is None  # 还没到自动线，没自动压过
    assert length["tightWindow"] is None and length["suggestCompress"] is True
    cut = length["compressibleRounds"]
    assert cut > 0 and cut == _c().choose_cut(_open_history(seeded), lines["control"])
    assert client.post(f"/agent/threads/{T}/compress").json() == {"status": "started"}
    assert _c().wait_idle(seeded, T)
    after = client.get(LENGTH.format(T)).json()
    assert after["compaction"]["last"]["outcome"] == "replaced" and summary == ["asked"]
    assert (after["compaction"]["active"]["firstRound"], after["compaction"]["active"]["lastRound"]) == (1, cut)
    assert after["tokens"] < length["tokens"] and after["suggestCompress"] is False


# ---------------------------------------------------------------------------
# 判据 3：恒等式
# ---------------------------------------------------------------------------


def _thread_of(package: Path, sizes: list[int], fixed: int) -> None:
    """按给的大小造几轮（每轮回一段 `字` × 大小，按字估就是那么多 + 作者那一句），最近那一轮记下第一次请求：不是历史的那一截 = `fixed`。"""
    for index, size in enumerate(sizes):
        history = sum(sizes[:index]) + 4 * index
        save_round(package, thread_id=T, round_id=f"r{index}", focus={}, user_message="接着", context_text="",
                   messages=[ModelResponse(parts=[TextPart("字" * size)])], tool_calls=[],
                   model_record={"source": "settings", "profileId": PROFILE, "model": MODEL},
                   first_request={"estimatedTokens": fixed + history, "historyTokens": history, "fixedTokens": fixed,
                                  "inputTokens": None, "outputTokens": None} if index == len(sizes) - 1 else None)


HISTORIES = {
    "none": [],
    "one-small": [5_000],
    "one-huge": [90_000],            # 只有一轮、比提示线还大（1M 窗口提示线封顶 8 万）：最新一轮一定留，压不了
    "newest-huge": [2_000, 60_000],  # 最新那一轮一轮就超控制线：前面那一轮能压
    "four-short": [800] * 4,
    "six-mid": [8_000] * 6,
    "many-small": [600] * 30,
    "old-big": [40_000, 3_000, 3_000],
}


@pytest.mark.parametrize("window", [24_000, 40_000, 64_000, 128_000, 1_000_000])
@pytest.mark.parametrize("history", list(HISTORIES))
def test_whatever_suggests_or_auto_compresses_can_really_cut_rounds(
    seeded: Path, window: int, history: str,
) -> None:
    """恒等式：`suggestCompress` 或后台自动压（`worth_auto`）成立的，`choose_cut` 一定 > 0；`tightWindow` 时两样都不成立；`compressibleRounds` 就是
    照控制线切的那个数。固定那一截 2 万（窗口 24k、40k 时快占满 / 不算满）。变异点：去掉 `compressibleRounds > 0` 这一道（只有一轮、比提示线还大
    时照旧提示）。"""
    client = TestClient(create_app(seeded))
    _settings(client, contextWindows={MODEL: window})
    sizes = HISTORIES[history]
    _thread_of(seeded, sizes, 20_000)
    if not sizes:
        return
    length = client.get(LENGTH.format(T)).json()
    open_sizes = _open_history(seeded)
    assert length["tokens"] == sum(open_sizes)
    assert length["fixedTokens"] == 20_000 and length["historySpace"] == max(0, window - 20_000)
    assert length["compressibleRounds"] == _c().choose_cut(open_sizes, length["lines"]["control"])
    if length["suggestCompress"] or _c().worth_auto(length):
        assert length["compressibleRounds"] > 0 and length["tightWindow"] is None
    if length["tightWindow"] is not None:
        assert not length["suggestCompress"] and not _c().worth_auto(length)
    if history == "one-huge":
        assert length["tokens"] >= length["lines"]["prompt"] and length["compressibleRounds"] == 0 and not length["suggestCompress"]


def test_a_thread_without_a_first_request_record_counts_the_fixed_part_estimated_now(seeded: Path) -> None:
    """最近那一轮没记第一次请求（这一格出现之前的旧轮次）：固定那一截按这一刻估一份（系统提示 + 技能 + 全部工具说明），留给历史的空间照它扣；
    窗口只比这一份大 15% 时就快占满了 → `tightWindow`。变异点：没记录就当固定那一截是 0（那个窗口还当宽裕，照旧提示）。~~窗口写死 4 万~~：工具说明
    瘦身（单子 order-tool-slim）以后这一份约 3.1 万，4 万就不算快占满了，窗口按这一份定。"""
    window = int(agent_module.current_fixed_tokens() * 1.15)
    client = TestClient(create_app(seeded))
    _settings(client, contextWindows={MODEL: window})
    for index, size in enumerate([9_000, 9_000, 9_000]):
        save_round(seeded, thread_id=T, round_id=f"old{index}", focus={}, user_message="接着", context_text="",
                   messages=[ModelResponse(parts=[TextPart("字" * size)])], tool_calls=[],
                   model_record={"source": "settings", "profileId": PROFILE, "model": MODEL})
    assert first_request_size(seeded, T) is None
    length = client.get(LENGTH.format(T)).json()
    now = agent_module.current_fixed_tokens()
    assert length["fixedTokens"] == now > 20_000
    assert length["historySpace"] == max(0, window - now) and length["tightWindow"] == {"limit": window, "fixed": now, "limitSource": "setting"}
    assert length["suggestCompress"] is False and not _c().worth_auto(length)


# ---------------------------------------------------------------------------
# 判据 4：系统提示进固定那一截
# ---------------------------------------------------------------------------


def test_the_system_prompt_is_counted_in_the_fixed_tokens(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """agent 那两段系统提示（约 2.5k）每一次请求都真发了，记下的第一次请求的 `fixedTokens` 里有它们：不少于系统提示 + 可用技能 + 全部工具说明。
    没有记录时按这一刻估的那一份（`current_fixed_tokens`）正好是这三样。变异点：`estimate_request` 漏了系统提示（COMPACTHINT 那时）。"""
    from backend.skills import skills_prompt_section
    agent = agent_module._get_agent()
    system = sum(estimate_tokens(str(prompt)) for prompt in agent._system_prompts)
    assert system > 2_000
    tools = estimate_request([], [], [tool.tool_def for tool in agent._function_toolset.tools.values()]).fixed
    skills = estimate_tokens(skills_prompt_section() or "")
    assert agent_module.current_fixed_tokens() == system + skills + tools
    client = TestClient(create_app(seeded))
    _settings(client)
    assert client.get(LENGTH.format(T)).status_code == 404  # 还没有这条对话
    _round(seeded, monkeypatch, *ROUNDS[0], "run-1")
    record = first_request_size(seeded, T)
    assert record is not None and record["fixedTokens"] >= system + skills + tools
    assert estimate_request([], [], [], ["中" * 10]).fixed == 10


# ---------------------------------------------------------------------------
# 判据 5：压不了时那一句
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("rounds", [1, 4])
def test_compressing_with_nothing_to_cut_says_so_plainly(seeded: Path, monkeypatch: pytest.MonkeyPatch, summary: list[str], rounds: int) -> None:
    """作者点「压缩」、压不了（只有一轮 / 4 轮普通对话，前面几轮加起来远不到控制线）：outcome nothing，detail 就是这一整句（前缀由前端按 outcome 加，
    nothing 不加）。不请 AI 写摘要。变异点：照旧说「对话较短」。"""
    client = TestClient(create_app(seeded))
    _settings(client)
    for number, (words, chapter) in enumerate(ROUNDS[:rounds], start=1):
        _round(seeded, monkeypatch, words, chapter, f"run-{number}")
    assert _c().wait_idle(seeded, T)
    assert client.get(LENGTH.format(T)).json()["compressibleRounds"] == 0
    assert client.post(f"/agent/threads/{T}/compress").json() == {"status": "started"}
    assert _c().wait_idle(seeded, T)
    last = client.get(LENGTH.format(T)).json()["compaction"]["last"]
    assert (last["outcome"], last["reason"], last["detail"]) == ("nothing", "manual", "暂无可压缩的轮次：之前的对话内容还不多。")
    assert _c().NOTHING_TO_COMPRESS == last["detail"] and summary == []


def test_the_length_shape_matches_the_contracts(seeded: Path) -> None:
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    fix = CONTRACT["length"]["compactionFix"]
    assert set(fix["fields"]) <= set(schemas["ThreadLength"]["properties"])
    assert set(schemas["TightWindow"]["properties"]) == set(fix["tightWindow"]["fields"])
    assert "tightWindow" in schemas["ThreadLength"]["required"] and "suggestCompress" in schemas["ThreadLength"]["required"]
    assert math.isclose(TIGHT_SHARE, 0.2)
