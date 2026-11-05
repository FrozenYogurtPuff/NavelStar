"""作者在上下文里取消勾选的守则不给 AI（单子 order-be-unticked-rules，EXP-BATCH4 单 16 · I2，作者 11-03「按建议派」）——后端那一半。

前端每一轮带 `forwardedProps.includedRuleIds`（勾着的守则 id）和 `forwardedProps.contextIncluded`（守则以外每一条带没带进开场）。走产品入口
（`POST /agent/chat`），只在最底层（httpx 的 transport）截服务商收到的请求体（同 exp 的 `probe_e2e_unticked_rule.py`）。这里的名字写死、不读合同
（只动合同红在 `test_context_ticks_contract.py`，只动代码两边都红）。

- (a) 取消勾选一条设定守则、让 AI 改设定卡：工具回给模型的那一条里没有它，勾着的那一条照旧附。
- (b) 取消一条「全部」守则、批准交接单：正文模型那一份【写正文的守则】里没有它。照批准那一轮勾着的算（同一份里的开场清单也是批准那一轮的）：
  起草时取消、批准时又勾上的，照样有。
- (c) `read_context_list` 照实报 `included`：没勾的守则、作者取消的那一条设定 `false`，别的照旧。
- 不带这两格的老请求照旧：守则都当勾着、照旧附，`read_context_list` 照旧。
- 管守则用的 `read_writing_rules` / `read_skill`（写作守则）照旧回全部启用的，每条说清这一轮勾没勾（CONTROL 11-06 定）；老请求一律勾着。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.writer as writer_module
from backend.app import create_app
from backend.context_list import build_context_list
from backend.skills import writing_rules_body
from backend.storage import load_work
from backend.writing_rules import create_writing_rule

from .test_writer_handoff import (
    APPROVE,
    AUTHOR,
    CONTEXT,
    FIRST,
    FOCUS,
    THREAD,
    Providers,
    _block,
    _handoff,
    _results,
    _sent,
    _settings,
    fresh_provider_memory,
    make_book,
)


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


# 两条只对设定的守则：作者勾着一条、取消了一条。创作页（开场带正文、大纲两档全文）上改设定卡，这两条在开场都只列开头。
SET_ON = ("wr-set-on", "设定卡描述只写看得见的事。")
SET_OFF = ("wr-set-off", "设定卡描述一律不超过五十字，不写人物结局。")
WRITING_PAGE = ["text", "outline"]
CARD = {"action": "set_description", "id": "k1", "at": "origin", "description": "巡夜司夜官，沉默寡言。",
        "exists_from": "unchanged", "exists_until": "unchanged", "rationale": "补一句"}
READ_LIST = {"chapter_id": "c3"}
CARD_THREAD = "work~01CONTEXTTICKS0000000001"
CARD_FOCUS = {"kind": "chapter", "id": "c3"}


def _setting_rules(package: Path) -> None:
    for rule_id, text in (SET_ON, SET_OFF):
        create_writing_rule(str(package), text, rule_id, scope=["setting"])


def _round(package: Path, *, thread: str, focus: dict[str, Any], words: str, run: str, context: str, forwarded: dict[str, Any]) -> None:
    response = TestClient(create_app(package)).post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps(focus)}, json={
        "threadId": thread, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
        "tools": [], "context": [], "forwardedProps": {"contextText": context, **forwarded},
    })
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _tool_returns(providers: Providers) -> dict[str, dict[str, Any]]:
    """对话模型调了工具以后，服务商收到的下一次请求里那几条 tool 消息（按工具名）：原样就是回给模型的字。"""
    calls = {call["id"]: call["function"]["name"] for message in providers.chat[1]["messages"] if message["role"] == "assistant"
             for call in message.get("tool_calls") or []}
    return {calls[message["tool_call_id"]]: json.loads(message["content"]) for message in providers.chat[1]["messages"]
            if message["role"] == "tool"}


def _card_and_list_round(package: Path, monkeypatch: pytest.MonkeyPatch, forwarded: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """一轮：对话模型同时调 propose_card（改 k1 的描述）和 read_context_list（c3），交回两条工具回给模型的原样。"""
    providers = Providers([[("propose_card", CARD), ("read_context_list", READ_LIST)], "好了。"], [])
    providers.install(monkeypatch)
    _round(package, thread=CARD_THREAD, focus=CARD_FOCUS, words="给沈砚的卡补一句描述", run="run-1", context="【正在写的位置】\n章 c3",
           forwarded=forwarded)
    returns = _tool_returns(providers)
    assert set(returns) == {"propose_card", "read_context_list"}, returns
    assert "error" not in returns["propose_card"], returns["propose_card"]
    return returns


def _rule_ticks(listing: dict[str, Any]) -> dict[str, bool]:
    return {entry["detail"]["ruleId"]: entry["included"] for section in listing["sections"] for entry in section["entries"]
            if entry["detail"].get("kind") == "rule"}


def _baseline(package: Path) -> dict[str, Any]:
    """后端自己算的那一份 c3 的清单（read_context_list 不带 at、这一轮没有此刻：照 origin 算），条目 id 是原样的（工具回包里换成了卡 id 等）。"""
    return build_context_list(load_work(package), {"at": {"chapterId": "c3", "beatId": None}}, None, {"ruleScopes": WRITING_PAGE})


# —— (a) 写入工具返回里附的守则 ——

def test_a_rule_the_author_unticked_is_not_attached_to_the_card_tool_result(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _setting_rules(seeded)
    returns = _card_and_list_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE, "includedRuleIds": [SET_ON[0]]})
    attached = str(returns["propose_card"].get("writing_rules", ""))
    # 变异点：`_attach_rules` 不过滤，取消了的那一条照样附、还说「每一条都要照做」。
    assert SET_OFF[1] not in attached and SET_OFF[0] not in attached, attached
    # 勾着的照旧附，抬头照旧（附上的这一条开场里确实只列了开头）。
    assert attached.splitlines() == ["写设定要照做的写作守则（开场清单里只列了开头，这里是全文，每一条都要照做）：", f"{SET_ON[0]} · {SET_ON[1]}"]


def test_with_every_setting_rule_unticked_nothing_is_attached(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _setting_rules(seeded)
    returns = _card_and_list_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE, "includedRuleIds": []})
    assert "writing_rules" not in returns["propose_card"], returns["propose_card"]


# —— (c) read_context_list 报的 included ——

def test_read_context_list_reports_what_the_author_unticked_as_not_included(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _setting_rules(seeded)
    baseline = _baseline(seeded)
    # 守则以外、后端自己算是勾着的第一条（c3 那一份清单里）：作者把它取消了。
    spot = next((s, e) for s, section in enumerate(baseline["sections"]) for e, entry in enumerate(section["entries"])
                if entry["section"] != "rule" and entry["included"])
    unticked = baseline["sections"][spot[0]]["entries"][spot[1]]
    returns = _card_and_list_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE, "includedRuleIds": [SET_ON[0]],
                                                          "contextIncluded": {unticked["id"]: False}})
    listing = returns["read_context_list"]
    # 变异点：read_context_list 照旧一律 included: true，这两处是 true。
    assert _rule_ticks(listing) == {SET_ON[0]: True, SET_OFF[0]: False}
    assert listing["sections"][spot[0]]["entries"][spot[1]]["included"] is False
    # 别的每一条照后端自己算的。
    for s, section in enumerate(baseline["sections"]):
        for e, entry in enumerate(section["entries"]):
            if entry["section"] != "rule" and (s, e) != spot:
                assert listing["sections"][s]["entries"][e]["included"] == entry["included"], entry["id"]


# —— 不带那两格的老请求 ——

def test_a_request_without_the_two_cells_keeps_every_rule_as_before(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """老前端、curl、夹具直接打：守则都当勾着——两条设定守则照旧都附；read_context_list 每一条照后端自己算的（守则都 included）。"""
    _setting_rules(seeded)
    returns = _card_and_list_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE})
    attached = str(returns["propose_card"].get("writing_rules", ""))
    # 变异点：不带那一格当一条都没勾，这里什么都不附。
    assert f"{SET_ON[0]} · {SET_ON[1]}" in attached and f"{SET_OFF[0]} · {SET_OFF[1]}" in attached, attached
    assert _rule_ticks(returns["read_context_list"]) == {SET_ON[0]: True, SET_OFF[0]: True}
    baseline = _baseline(seeded)
    assert [[entry["included"] for entry in section["entries"]] for section in returns["read_context_list"]["sections"]] == \
        [[entry["included"] for entry in section["entries"]] for section in baseline["sections"]]


# —— (b) 正文模型那一份 ——

# 交接那本书（`test_writer_handoff.make_book`）的四条守则：wr-all（全部）、wr-text（只对正文）、wr-outline（只对大纲）、wr-off（停用）。
ALL_RULE = "人物对话不加引号以外的标点。"
TEXT_RULE = "正文里不写心理独白，用动作和对白带出来。"
WITHOUT_ALL = CONTEXT.replace(f"【写作守则】\nwr-all · {ALL_RULE}\n", "")


@pytest.mark.parametrize(("drafted_with", "approved_with", "has_all"), [
    (["wr-all", "wr-text", "wr-outline"], ["wr-text", "wr-outline"], False),
    (["wr-text", "wr-outline"], ["wr-all", "wr-text", "wr-outline"], True),
], ids=["unticked-at-approval", "ticked-again-at-approval"])
def test_the_writer_gets_only_the_rules_ticked_in_the_approval_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, drafted_with: list[str], approved_with: list[str], has_all: bool,
) -> None:
    book = make_book(tmp_path)
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "交接单起草好了，请看一眼。", "写好了，请看。"], [FIRST])
    providers.install(monkeypatch)
    _round(book, thread=THREAD, focus=FOCUS, words=AUTHOR, run="run-1", context=CONTEXT if "wr-all" in drafted_with else WITHOUT_ALL,
           forwarded={"includedRuleIds": drafted_with})
    drafted = _results(book, "draft_handoff")[0]
    assert drafted["status"] == "pending", drafted
    opening = CONTEXT if has_all else WITHOUT_ALL
    _round(book, thread=THREAD, focus=FOCUS, words=APPROVE, run="run-2", context=opening,
           forwarded={"includedRuleIds": approved_with, "approveHandoff": {"id": drafted["handoff_id"], "version": drafted["version"]}})
    assert len(providers.handoffs) == 1
    sent = _sent(providers.handoffs[0])
    rules = _block(sent, writer_module.RULES_LABEL)
    # 变异点：正文模型那一份不过滤，「unticked-at-approval」这里照样有「全部」那一条。
    assert (ALL_RULE in rules) is has_all, rules
    assert TEXT_RULE in rules
    # 同一份里的开场清单是批准那一轮发的：两块对得上（取消了的那一条两块里都没有）。
    assert _block(sent, writer_module.OPENING_LABEL) == opening.strip()
    assert (ALL_RULE in _block(sent, writer_module.OPENING_LABEL)) is has_all


# —— 管守则用的两条读工具（CONTROL 11-06 定）：照旧回全部启用的，每条说清这一轮勾没勾 ——

DISABLED = ("wr-set-dis", "停用的这一条从来不进开场清单。")


def _rules_round(package: Path, monkeypatch: pytest.MonkeyPatch, forwarded: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """一轮：对话模型同时调 read_writing_rules 和 read_skill（写作守则），交回两条工具回给模型的原样。"""
    _setting_rules(package)
    create_writing_rule(str(package), DISABLED[1], DISABLED[0], scope=["setting"], enabled=False)
    providers = Providers([[("read_writing_rules", {}), ("read_skill", {"skill": "写作守则"})], "好了。"], [])
    providers.install(monkeypatch)
    _round(package, thread=CARD_THREAD, focus=CARD_FOCUS, words="看看全书的守则", run="run-1", context="【正在写的位置】\n章 c3",
           forwarded=forwarded)
    returns = _tool_returns(providers)
    assert set(returns) == {"read_writing_rules", "read_skill"}, returns
    return returns


def test_the_rule_readers_still_show_every_rule_and_say_which_ones_the_author_left_out(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _rules_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE, "includedRuleIds": [SET_ON[0]]})
    listed = returns["read_writing_rules"]
    # 变异点：照旧不带 included、或者一律 true——没勾的那一条看着和勾着的一样。
    assert {rule["id"]: rule["included"] for rule in listed["rules"]} == {SET_ON[0]: True, SET_OFF[0]: False}
    assert [(rule["id"], rule["included"]) for rule in listed["disabled"]] == [(DISABLED[0], False)]
    lines = str(returns["read_skill"]["body"]).splitlines()
    # 变异点：read_skill 不标，没勾的那一行和勾着的一样。
    assert f"{SET_OFF[0]} · （作者这一轮在上下文里没勾，这一轮不用照做）（只对设定）{SET_OFF[1]}" in lines, lines
    assert f"{SET_ON[0]} · （只对设定）{SET_ON[1]}" in lines


def test_an_old_request_reads_every_enabled_rule_as_ticked(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """不带 includedRuleIds：启用的一律 included: true（停用的照旧 false），read_skill 那一段和这一笔之前一字不差。"""
    returns = _rules_round(seeded, monkeypatch, {"ruleScopes": WRITING_PAGE})
    listed = returns["read_writing_rules"]
    # 变异点：不带那一格当一条都没勾，这里是 false。
    assert {rule["id"]: rule["included"] for rule in listed["rules"]} == {SET_ON[0]: True, SET_OFF[0]: True}
    assert [(rule["id"], rule["included"]) for rule in listed["disabled"]] == [(DISABLED[0], False)]
    assert returns["read_skill"]["body"] == writing_rules_body(load_work(seeded)["writingRules"])
    assert "没勾" not in str(returns["read_skill"]["body"])
