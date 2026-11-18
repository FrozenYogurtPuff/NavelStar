"""单删一轮以后，沾了那一轮的交接单整张藏起来（作者 11-18 选「整张藏起来」；单子 order-handoff-hide-deleted-rounds，EXPORTLEFT 报告第 4 节口径甲）。

- 「沾了」同导出包那一条（`package_transfer._drop_handoffs`）：起草的那一轮、最近一次 AI 改的那一轮、原话里记着的任一轮（起草、改、批准时作者说的话）单删了。
- 藏起来：每一轮开场给对话模型的那一段里没有它；协作栏那两个接口（`GET /agent/threads/{id}`、`GET …/handoffs`）不返回它；按 id 的那几条路
  （改、放弃、撤回放弃、加入提议列表、批准、对话模型带 `handoff_id` 改、起草了就写）都照「没有这一张」回。「协作对话管理」照旧全带。
- 读的时候滤、不动行：撤回删除以后都回来。

走产品入口（`POST /agent/chat`）、真存储、真路由，模型类是产品的 `EffortRetryModel`，只在最底层（httpx 的 transport）截：用 `test_writer_handoff`
那两个假服务商，另把每一次请求的原始字节记下来（`Recording.raw`）。被删那一轮作者的话、那一轮 AI 改出来的那一版都带一个只用 ASCII 的记号串，
按原始字节搜（请求体里的汉字可能被写成转义序列，搜汉字会白搜）；删之前先核一遍它们确实发出去过，免得「搜不到」是白搜。
"""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

from backend import writer as writer_module
from backend.agent import APPROVAL_REFUSED_LINE
from backend.app import create_app
from backend.collab import load_thread, set_ai_mode
from backend.locks import toggle_lock
from backend.storage import closed_after

from .test_writer_handoff import (
    APPROVE,
    FIRST,
    THREAD,
    Providers,
    Reply,
    _block,
    _handoff,
    _handoffs,
    _post,
    _results,
    _sent,
    _settings,
    fresh_provider_memory,
    make_book,
)

NOT_FOUND = "这条对话里没有这一张交接单"


def mark(name: str) -> str:
    return f"{name}-Q7ZK"


W1, W2, W3 = mark("R1-WORDS"), mark("R2-WORDS"), mark("R3-WORDS")
GOAL2, GOAL_D, GOAL_K = mark("R2-GOAL"), mark("R2-NEW-GOAL"), mark("R3-GOAL")


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


class Recording(Providers):
    """`Providers` 再把每一次请求（对话那几轮、交给正文模型的那一次）的原始字节记下来。"""

    def __init__(self, script: list[Reply], prose: list[str] | None = None) -> None:
        super().__init__(script, prose or [])
        self.raw: list[bytes] = []

    def chat_handler(self, request: httpx2.Request) -> httpx2.Response:
        self.raw.append(bytes(request.content))
        return super().chat_handler(request)

    def pen_handler(self, request: httpx2.Request) -> httpx2.Response:
        self.raw.append(bytes(request.content))
        return super().pen_handler(request)

    def next(self, *replies: Reply) -> None:
        """下一轮起对话模型怎么回：从下一次请求起照 `replies` 回（前面那几次已经回过，占个位）；最后一样是一句话，再多的请求都回它。"""
        answered: list[Reply] = ["好的。"] * len(self.chat)
        self.script = [*answered, *replies]

    def sent_since(self, since: int) -> list[bytes]:
        return self.raw[since:]


def _client(book: Path) -> TestClient:
    return TestClient(create_app(book))


def _ids(handoffs: list[dict[str, Any]]) -> list[str]:
    return [one["id"] for one in handoffs]


def _round_ids(book: Path) -> list[str]:
    thread = load_thread(book, THREAD)
    assert thread is not None
    return [one["id"] for one in thread["rounds"]]


def _sidebar(book: Path) -> tuple[list[str], list[str]]:
    """协作栏那两个接口各返回哪几张。"""
    client = _client(book)
    thread = client.get(f"/agent/threads/{THREAD}")
    assert thread.status_code == 200, thread.text
    return _ids(_handoffs(book)), _ids(thread.json()["handoffs"])


def _managed(book: Path) -> dict[str, dict[str, Any]]:
    """「协作对话管理」那一路（全带）：id → 那一张。"""
    response = _client(book).get(f"/agent/manage/threads/{THREAD}")
    assert response.status_code == 200, response.text
    return {one["id"]: one for one in response.json()["handoffs"]}


def _stored_words(book: Path, handoff_id: str) -> list[dict[str, Any]]:
    """库里那一行存着的原话（按 id 的那几条路都拦了，直接读行）。"""
    with closed_after(sqlite3.connect(book / "collab.sqlite3")) as conn:
        row = conn.execute("SELECT author_words_json FROM handoff WHERE id=?", (handoff_id,)).fetchone()
    return list(json.loads(row[0]))


def _opening(providers: Recording) -> str:
    """最近一次对话请求里发给对话模型的那几条消息（开场那一段在里面）。"""
    return json.dumps(providers.chat[-1]["messages"], ensure_ascii=False)


def _by_id(book: Path, handoff_id: str) -> dict[str, Any]:
    """接口上按 id 的那几条路各打一次：改（照现在那一份、现在那一版原样回）、放弃、撤回放弃、加入提议列表。"""
    current = _managed(book)[handoff_id]
    client = _client(book)
    base = f"/agent/threads/{THREAD}/handoffs/{handoff_id}"
    return {
        "patch": client.patch(base, json={"version": current["version"], "handoff": current["handoff"]}),
        "discard": client.post(f"{base}/discard"),
        "restore": client.post(f"{base}/restore"),
        "record": client.post(f"{base}/record"),
    }


def _assert_not_found(book: Path, handoff_id: str) -> None:
    before = _managed(book)[handoff_id]
    for name, response in _by_id(book, handoff_id).items():
        assert (response.status_code, response.json().get("detail")) == (404, NOT_FOUND), (name, response.text)
    assert _managed(book)[handoff_id] == before


def _never_sent(providers: Recording, since: int, *marks: str) -> None:
    later = providers.sent_since(since)
    assert later, "删了以后没有再发过请求"
    for one in marks:
        assert not any(one.encode() in body for body in later), one


@dataclass
class Revised:
    providers: Recording
    rounds: list[str]
    revised: str  # 第 1 轮起草、第 2 轮 AI 改过（`updated_round_id` 是第 2 轮）
    drafted: str  # 第 2 轮起草（原来就藏的那一种）
    kept: str  # 第 3 轮起草，没沾第 2 轮
    deleted_at: int  # 单删第 2 轮那一刻记到第几次请求


def _revised_then_deleted(book: Path, monkeypatch: pytest.MonkeyPatch) -> Revised:
    """第 1 轮起草 H；第 2 轮 AI 改 H（第 2 版）、另起一张 D；第 3 轮起一张 K。单删第 2 轮。"""
    _settings()
    providers = Recording([[("draft_handoff", _handoff())], "起草好了。"])
    providers.install(monkeypatch)
    _post(book, f"接着写。{W1}", run="run-1")
    revised = _results(book, "draft_handoff")[0]["handoff_id"]
    providers.next([("draft_handoff", _handoff(handoff_id=revised, goal=f"改成收在推门那一下。{GOAL2}"))],
                   [("draft_handoff", _handoff(goal=f"另起一张。{GOAL_D}"))], "改好了，又起了一张。")
    _post(book, f"改一下，再另起一张。{W2}", run="run-2")
    providers.next([("draft_handoff", _handoff(goal=f"第三轮起的。{GOAL_K}"))], "起草好了。")
    _post(book, f"再起一张。{W3}", run="run-3")
    results = _results(book, "draft_handoff")
    assert [(one["handoff_id"], one["version"]) for one in results[:2]] == [(revised, 1), (revised, 2)], results
    drafted, kept = results[2]["handoff_id"], results[3]["handoff_id"]
    rounds = _round_ids(book)
    assert len(rounds) == 3
    # 删之前：第 2 轮作者的话、AI 改出来的那一版确实发出去过（第 3 轮的历史、开场里），按原始字节搜得到。
    assert any(W2.encode() in body for body in providers.raw) and any(GOAL2.encode() in body for body in providers.raw)
    assert _sidebar(book) == ([revised, drafted, kept], [revised, drafted, kept])
    assert _client(book).delete(f"/agent/threads/{THREAD}/rounds/{rounds[1]}").status_code == 200
    return Revised(providers, rounds, revised, drafted, kept, len(providers.raw))


def test_a_handoff_revised_in_a_deleted_round_is_gone_from_the_sidebar_and_the_opening(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """第 1 轮起草、第 2 轮 AI 改过的那一张（刀：只看 `created_round_id` → 这一条红）和第 2 轮起草的那一张：协作栏那两个接口都不返回，下一轮开场里
    没有它们；第 3 轮起的那一张照常（刀：这条对话有删过的轮次就全藏 → 这一条红）。「协作对话管理」照旧三张都在。之后发出去的请求里，第 2 轮
    作者的话、那一轮改出来的那一版、那一轮起的那一张一个字都没有。"""
    case = _revised_then_deleted(book, monkeypatch)
    assert _sidebar(book) == ([case.kept], [case.kept])
    assert list(_managed(book)) == [case.revised, case.drafted, case.kept]
    _post(book, "看看现在怎样。", run="run-4")
    opening = _opening(case.providers)
    assert f"【交接单 {case.kept} · 第 1 版 · 最后是你改的】" in opening and GOAL_K in opening
    assert f"【交接单 {case.revised} · " not in opening and f"【交接单 {case.drafted} · " not in opening
    _never_sent(case.providers, case.deleted_at, W2, GOAL2, GOAL_D)


def test_every_by_id_path_answers_as_if_there_were_no_such_handoff(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """按 id 的那几条路（刀：`_row` 不拦 → 这一条红）：接口上改、放弃、撤回放弃、加入提议列表都是 404「这条对话里没有这一张交接单」，那一行一个字不动；
    作者点批准（`_approve`）开场里告诉对话模型的就是这一句、一个正文模型请求都不发；对话模型带 `handoff_id` 改它回 `invalid_target`。第 2 轮起草的
    那一张（原来按 id 照样能改、能批）一样。第 3 轮起的那一张照常能改。"""
    case = _revised_then_deleted(book, monkeypatch)
    for handoff_id in (case.revised, case.drafted):
        _assert_not_found(book, handoff_id)
    kept = _by_id(book, case.kept)
    assert kept["patch"].status_code == 200 and kept["patch"].json()["version"] == 2, kept["patch"].text
    for run, handoff_id, version in (("run-4", case.revised, 2), ("run-5", case.drafted, 1)):
        _post(book, APPROVE, run=run, approve={"id": handoff_id, "version": version})
        assert APPROVAL_REFUSED_LINE.format(id=handoff_id, version=version, reason=f"{NOT_FOUND}。") in _opening(case.providers)
    case.providers.next([("draft_handoff", _handoff(handoff_id=case.revised, goal="再改一次。"))], "改不了。")
    _post(book, "再改一下那一张。", run="run-6")
    result = _results(book, "draft_handoff")[-1]
    assert result["error"] == "invalid_target" and result["message"].startswith(NOT_FOUND), result
    assert case.providers.handoffs == []
    managed = _managed(book)
    assert [(managed[one]["status"], managed[one]["version"]) for one in (case.revised, case.drafted)] == [("pending", 2), ("pending", 1)]
    assert [one["roundId"] for one in _stored_words(book, case.revised)] == case.rounds[:2]
    _never_sent(case.providers, case.deleted_at, W2, GOAL2, GOAL_D)


def test_writing_on_draft_never_reaches_a_hidden_handoff(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """「允许修改·连贯」起草了就写那一条路（`_write_on_draft`）：对话模型带被藏起来那一张的 id 起草，存不进去（`invalid_target`），走不到开写，
    正文模型一次都没被调，原话里不多记一轮。"""
    case = _revised_then_deleted(book, monkeypatch)
    set_ai_mode(book, "continuous")
    case.providers.next([("draft_handoff", _handoff(handoff_id=case.revised, goal="连贯模式下再改一次。"))], "改不了。")
    _post(book, "照这张写。", run="run-4")
    result = _results(book, "draft_handoff")[-1]
    assert result["error"] == "invalid_target" and result["message"].startswith(NOT_FOUND), result
    assert case.providers.handoffs == [] and case.providers.built == []
    assert _managed(book)[case.revised]["status"] == "pending"
    assert [one["roundId"] for one in _stored_words(book, case.revised)] == case.rounds[:2]
    _never_sent(case.providers, case.deleted_at, W2, GOAL2, GOAL_D)


def test_restoring_the_deleted_round_brings_the_handoffs_back_everywhere(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """撤回删除第 2 轮（刀：删的时候把那几张整行去掉、不是读的时候滤 → 这一条红）：协作栏、开场、按 id 三处都回来；批准第 2 轮改过的那一张，
    交给正文模型的那一份里第 1、2 轮作者的话都在。"""
    case = _revised_then_deleted(book, monkeypatch)
    assert _client(book).post(f"/agent/manage/threads/{THREAD}/rounds/{case.rounds[1]}/restore").status_code == 200
    every = [case.revised, case.drafted, case.kept]
    assert _sidebar(book) == (every, every)
    _post(book, "看看现在怎样。", run="run-4")
    opening = _opening(case.providers)
    assert all(f"【交接单 {one} · " in opening for one in every) and GOAL2 in opening and GOAL_D in opening
    back = _by_id(book, case.drafted)
    assert [back[name].status_code for name in ("discard", "restore")] == [200, 200], {name: one.text for name, one in back.items()}
    case.providers.prose = [FIRST]
    _post(book, APPROVE, run="run-5", approve={"id": case.revised, "version": 2})
    assert len(case.providers.handoffs) == 1
    author = _block(_sent(case.providers.handoffs[0]), writer_module.AUTHOR_LABEL)
    assert W1 in author and W2 in author and APPROVE in author
    assert _managed(book)[case.revised]["status"] == "written"


@dataclass
class Approved:
    providers: Recording
    rounds: list[str]
    handoff: str  # 第 1 轮起草，第 2 轮作者批准了、没写成：`updated_round_id` 还是第 1 轮，第 2 轮只在原话里
    deleted_at: int


def _toggle_c3(book: Path) -> None:
    toggle_lock(str(book), "chapter", "c3")


def _approved_then_deleted(book: Path, monkeypatch: pytest.MonkeyPatch) -> Approved:
    """第 1 轮起草；第 2 轮作者批准，正文模型写的这一阵第 3 回锁上了，加不进提议列表：回到待批准、正文留在卡上；第 3 轮随便说一句。单删第 2 轮。"""
    _settings()
    providers = Recording([[("draft_handoff", _handoff())], "起草好了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, f"接着写。{W1}", run="run-1")
    handoff_id = _results(book, "draft_handoff")[0]["handoff_id"]
    providers.before_prose = lambda: _toggle_c3(book)
    providers.next("没写成。")
    _post(book, f"就照这一版写。{W2}", run="run-2", approve={"id": handoff_id, "version": 1})
    providers.before_prose = None
    _toggle_c3(book)
    providers.next("好。")
    _post(book, f"先这样。{W3}", run="run-3")
    rounds = _round_ids(book)
    [card] = _handoffs(book)
    assert (card["id"], card["status"], card["unrecordedProse"], card["createdRoundId"], card["updatedRoundId"]) == (
        handoff_id, "pending", FIRST, rounds[0], rounds[0])
    assert [(one["roundId"], one["kind"]) for one in _stored_words(book, handoff_id)] == [(rounds[0], "draft"), (rounds[1], "approve")]
    assert any(W2.encode() in body for body in providers.raw)
    assert _client(book).delete(f"/agent/threads/{THREAD}/rounds/{rounds[1]}").status_code == 200
    return Approved(providers, rounds, handoff_id, len(providers.raw))


def test_a_handoff_approved_in_a_deleted_round_is_hidden_too(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只有原话里记着被删那一轮（第 2 轮作者批准过，`updated_round_id` 还是第 1 轮）的那一张也藏（刀：只看 `updated_round_id`、不看原话 → 这一条红）：
    协作栏不返回、开场里没有、按 id 全回「没有」（原来「加入提议列表」照样能加）；再批准它不交给正文模型，第 2 轮作者的话不进任何一次请求。"""
    case = _approved_then_deleted(book, monkeypatch)
    assert _sidebar(book) == ([], [])
    assert _managed(book)[case.handoff]["unrecordedProse"] == FIRST
    _assert_not_found(book, case.handoff)
    _post(book, APPROVE, run="run-4", approve={"id": case.handoff, "version": 1})
    opening = _opening(case.providers)
    assert APPROVAL_REFUSED_LINE.format(id=case.handoff, version=1, reason=f"{NOT_FOUND}。") in opening
    assert f"【交接单 {case.handoff} · " not in opening
    assert len(case.providers.handoffs) == 1  # 只有第 2 轮那一次
    assert [one["roundId"] for one in _stored_words(book, case.handoff)] == case.rounds[:2]
    _never_sent(case.providers, case.deleted_at, W2)


def test_restoring_the_approving_round_brings_that_handoff_back(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """撤回删除第 2 轮：那一张回到协作栏、开场里，「加入提议列表」又能加（写成、挂上提议）。"""
    case = _approved_then_deleted(book, monkeypatch)
    assert _client(book).post(f"/agent/manage/threads/{THREAD}/rounds/{case.rounds[1]}/restore").status_code == 200
    assert _sidebar(book) == ([case.handoff], [case.handoff])
    _post(book, "看看现在怎样。", run="run-4")
    assert f"【交接单 {case.handoff} · 第 1 版 · " in _opening(case.providers)
    recorded = _client(book).post(f"/agent/threads/{THREAD}/handoffs/{case.handoff}/record")
    assert recorded.status_code == 200 and recorded.json()["status"] == "written", recorded.text
