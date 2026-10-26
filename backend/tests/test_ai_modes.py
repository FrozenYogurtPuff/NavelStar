"""三个模式（作者 10-26，`docs/调研-正文模型与交接-20261026.md` 第十一节；单子 order-be-ai-modes）：只读锁定 / 允许修改·复核 / 允许修改·连贯存在书里，
全自动模式是「跑一次」（请求里带 `forwardedProps.auto`）。

- 存：`GET` / `PUT /ai-mode`；没换过档的书照 `global_lock` 升上来；换档时 `global_lock` 跟着写（旧版本程序只认它）；~~`/global-lock` 两条留着当兼容~~
  （10-27 随下拉拿掉，单子 order-fe-ai-modes；书里那一格照旧写）。
- 放行：只读锁定只给不改书的工具、批准那一轮不写；复核要作者批准才写；连贯起草了就在同一轮里写（`approvedBy: continuous`）；换档不让还在等批准的
  自己开写；全自动那几轮不管书里存的是哪一档都照连贯放行（`approvedBy: auto`）。
- 记：一轮的回包、meta 带 `mode`；对话顶层带这条对话那段时间里的换档（`modeChanges`）。

走产品入口（`POST /agent/chat`），只在 httpx 那一层截（同 `test_writer_handoff.py` 的假服务商）。
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.auto_step import brief
from backend.change_set import list_thread_items
from backend.collab import load_thread, read_ai_mode, read_global_lock, set_ai_mode, set_global_lock

from .test_writer_handoff import (
    APPROVE,
    AUTHOR,
    CONTEXT,
    FIRST,
    FOCUS,
    PEN_WRITER,
    THREAD,
    Providers,
    _handoff,
    _results,
    _sent,
    _settings,
    fresh_provider_memory,
    make_book,
)


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


AUTO = {"runId": "auto-run-1", "step": 1}


def _post(package: Path, words: str = AUTHOR, run: str = "run-1", *, approve: dict[str, Any] | None = None,
          auto: dict[str, Any] | None = None) -> Any:
    forwarded: dict[str, Any] = {"contextText": CONTEXT}
    if approve is not None:
        forwarded["approveHandoff"] = approve
    if auto is not None:
        forwarded["auto"] = auto
    response = TestClient(create_app(package)).post(
        "/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
              "tools": [], "context": [], "forwardedProps": forwarded},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]
    return response


def _api(package: Path) -> TestClient:
    return TestClient(create_app(package))


def _handoffs(package: Path) -> list[dict[str, Any]]:
    response = _api(package).get(f"/agent/threads/{THREAD}/handoffs")
    assert response.status_code == 200, response.text
    return list(response.json())


def _thread(package: Path) -> dict[str, Any]:
    response = _api(package).get(f"/agent/threads/{THREAD}")
    assert response.status_code == 200, response.text
    return dict(response.json())


def _global_lock_row(package: Path) -> tuple[int, str] | None:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        row = conn.execute("SELECT enabled, updated_at FROM global_lock WHERE id = 1").fetchone()
    return None if row is None else (int(row[0]), str(row[1]))


def _round_tools(package: Path) -> list[list[str]]:
    thread = load_thread(package, THREAD)
    assert thread is not None
    return [[call["name"] for call in one["toolCalls"]] for one in thread["rounds"]]


# ---------------------------------------------------------------------------
# 存在书里：升上来、换档、旧版本程序
# ---------------------------------------------------------------------------


def test_a_book_without_collaboration_reads_review_and_creates_nothing(tmp_path: Path) -> None:
    package = make_book(tmp_path)
    assert read_ai_mode(package) == {"mode": "review", "editMode": "review", "updatedAt": None}
    assert _api(package).get("/ai-mode").json() == {"mode": "review", "editMode": "review", "updatedAt": None}
    assert not (package / "collab.sqlite3").exists()


def test_a_book_locked_by_the_old_switch_reads_readonly_and_switching_writes_the_old_switch_too(book: Path) -> None:
    """升上来：`global_lock.enabled = 1`、没有 `ai_mode` 那一行的书是只读锁定；换到 review 以后 `global_lock` 是 0、换回 readonly 又是 1（刀：设 readonly
    不同步 `global_lock` → 这一条红）。`read_global_lock` / `set_global_lock` 读写的是同一份。"""
    client = _api(book)
    set_global_lock(book, True)
    with closing(sqlite3.connect(book / "collab.sqlite3")) as conn:
        conn.execute("DELETE FROM ai_mode")
        conn.execute("DELETE FROM mode_change")
        conn.commit()
    locked_at = _global_lock_row(book)
    assert locked_at is not None and locked_at[0] == 1
    assert client.get("/ai-mode").json() == {"mode": "readonly", "editMode": "review", "updatedAt": locked_at[1]}

    changed = client.put("/ai-mode", json={"mode": "review"}).json()
    assert (changed["mode"], changed["editMode"]) == ("review", "review")
    assert _global_lock_row(book) == (0, changed["updatedAt"])
    assert read_global_lock(book) is False

    client.put("/ai-mode", json={"mode": "continuous"})
    locked = client.put("/ai-mode", json={"mode": "readonly"}).json()
    assert (locked["mode"], locked["editMode"]) == ("readonly", "continuous")
    assert _global_lock_row(book) == (1, locked["updatedAt"])
    assert read_global_lock(book) is True
    # 关掉只读锁定 = 回到上一次选的「允许修改」子选项。
    set_global_lock(book, False)
    assert client.get("/ai-mode").json()["mode"] == "continuous"


def test_the_old_global_lock_endpoints_are_gone(book: Path) -> None:
    """~~`GET` / `PUT /global-lock`~~：10-27 随下拉拿掉（单子 order-fe-ai-modes），换档只有 `/ai-mode` 这一条；书里那一格 `global_lock` 照旧跟着写。"""
    client = _api(book)
    assert client.get("/global-lock").status_code == 404
    assert client.put("/global-lock", json={"on": True}).status_code in {404, 405}
    assert read_ai_mode(book)["mode"] == "review"


def test_the_old_program_switching_the_lock_later_wins(book: Path) -> None:
    """旧版本程序只认 `global_lock`：它在换档之后又开 / 关过（时间更新），照它。"""
    set_ai_mode(book, "continuous")
    with closing(sqlite3.connect(book / "collab.sqlite3")) as conn:
        conn.execute("UPDATE global_lock SET enabled = 1, updated_at = '9999-01-01T00:00:00+00:00' WHERE id = 1")
        conn.commit()
    assert read_ai_mode(book)["mode"] == "readonly"
    with closing(sqlite3.connect(book / "collab.sqlite3")) as conn:
        conn.execute("UPDATE global_lock SET enabled = 0, updated_at = '9999-01-02T00:00:00+00:00' WHERE id = 1")
        conn.commit()
    assert read_ai_mode(book) == {"mode": "continuous", "editMode": "continuous", "updatedAt": "9999-01-02T00:00:00+00:00"}


@pytest.mark.parametrize("mode", ["auto", "write", ""])
def test_only_the_three_stored_modes_are_accepted(book: Path, mode: str) -> None:
    response = _api(book).put("/ai-mode", json={"mode": mode})
    assert response.status_code == 422, response.text


# ---------------------------------------------------------------------------
# 每一档放行什么
# ---------------------------------------------------------------------------


def test_readonly_offers_only_reading_tools_and_an_approval_writes_nothing(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只读锁定：发给服务商的工具清单里没有 `draft_handoff`、没有一个 `propose_*`；作者点批准那一轮正文模型一个请求都没收到，交接单还待批准。"""
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "只读，不改。", "只读，没写。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    set_ai_mode(book, "readonly")
    _post(book, "随便看看", run="run-2")
    _post(book, APPROVE, run="run-3", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    readonly_lists = providers.tool_names()[2:]
    assert readonly_lists and all("draft_handoff" not in names and not any(name.startswith("propose_") for name in names)
                                  for names in readonly_lists)
    assert all("read_chapter" in names for names in readonly_lists)
    assert providers.handoffs == []
    [stored] = _handoffs(book)
    assert (stored["status"], stored["approvedBy"]) == ("pending", None)
    assert "只读锁定中" in json.dumps(providers.chat[-1]["messages"], ensure_ascii=False)


def test_review_drafts_without_writing_and_writes_once_approved(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """允许修改·复核：起草那一轮不写；作者批准那一轮写一次，交接单 `approvedBy: author`。"""
    _settings()
    set_ai_mode(book, "review")
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    assert providers.handoffs == []
    drafted = _results(book, "draft_handoff")[0]
    assert drafted["status"] == "pending"
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    assert len(providers.handoffs) == 1
    [stored] = _handoffs(book)
    assert (stored["status"], stored["approvedBy"]) == ("written", "author")


def test_continuous_writes_in_the_drafting_round_from_the_stored_version(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """允许修改·连贯：起草的那一轮里正文模型恰好被调一次，交接包是存下的那一版原样（交接单那一块里有起草时那几格的字）；写成是提议，交接单
    `approvedBy: continuous`；过程里接着记成一次 `write_prose`；对话模型拿到写回来的结果再说话（刀：连贯不接着写 → 这一条红）。服务商收到的工具清单
    里从来没有 `write_prose`。"""
    _settings()
    set_ai_mode(book, "continuous")
    providers = Providers([[("draft_handoff", _handoff(goal="连贯：沈砚出门巡夜。"))], "写好了，我核过一遍。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    assert len(providers.handoffs) == 1
    assert "连贯：沈砚出门巡夜。" in _sent(providers.handoffs[0])
    assert _round_tools(book) == [["draft_handoff", "write_prose"]]
    drafted = _results(book, "draft_handoff")[0]
    assert drafted["status"] == "writing" and "不等作者批准" in drafted["message"]
    written = _results(book, "write_prose")[0]
    assert written["item"]["kind"] == "text.insert"
    assert [item["payload"]["text"] for item in list_thread_items(book, THREAD)] == [FIRST]
    [stored] = _handoffs(book)
    assert (stored["status"], stored["approvedBy"], stored["proposalItemId"]) == ("written", "continuous", written["item"]["id"])
    assert all("write_prose" not in names for names in providers.tool_names())
    # 第二次对话请求里有写回来的那一段（对话模型照常核一遍再回复）。
    assert len(providers.chat) == 2 and FIRST.split("\n")[0] in json.dumps(providers.chat[1]["messages"], ensure_ascii=False)
    assert "这一轮是允许修改·连贯" in json.dumps(providers.chat[0]["messages"], ensure_ascii=False)


def test_a_continuous_write_that_fails_puts_the_handoff_back_unapproved(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """连贯起草了就写，正文模型那一次出错：交接单回到待批准、`approvedBy` 清掉（还没写成就不算谁批过），记下那句话；清单里没有提议。"""
    _settings()
    set_ai_mode(book, "continuous")
    providers = Providers([[("draft_handoff", _handoff())], "没写成，我跟作者说一声。"], [])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    assert len(providers.handoffs) == 1
    assert "error" in _results(book, "write_prose")[0]
    [stored] = _handoffs(book)
    assert (stored["status"], stored["approvedBy"]) == ("pending", None) and stored["lastError"] is not None
    assert list_thread_items(book, THREAD) == []


@pytest.mark.parametrize("case", ["writer-disabled", "writer-deleted"])
@pytest.mark.parametrize("mode", ["continuous", "auto"])
def test_a_chosen_writer_that_cannot_be_used_is_not_swapped_for_the_chat_model(
    book: Path, monkeypatch: pytest.MonkeyPatch, mode: str, case: str,
) -> None:
    """连贯、全自动起草了就写，可选了正文模型、那个档案停用了 / 删了：不写，**不悄悄换成对话模型写**（作者 10-15「看似生效实则还在用之前模型」；复核那一路
    批准时同一道，`test_writer_handoff.py` 的 writer-unusable / writer-deleted）。起草那一轮正文模型、对话模型都一个写正文的请求没收到，正文模型也没建；
    交接单待批准、`approvedBy` 是 `null`；`draft_handoff` 的回包那一句说为什么、去哪里换（刀 M2：用不了时换成对话模型写 → 这一条红）。"""
    _settings(writer={**PEN_WRITER, "profileId": "gone"} if case == "writer-deleted" else PEN_WRITER,
              pen_enabled=case != "writer-disabled")
    set_ai_mode(book, "review" if mode == "auto" else mode)
    providers = Providers([[("draft_handoff", _handoff())], "没写成，跟作者说一声。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1", auto=AUTO if mode == "auto" else None)
    assert providers.handoffs == [] and providers.built == []
    drafted = _results(book, "draft_handoff")[0]
    assert drafted["status"] == "pending"
    assert drafted["message"].startswith(f"交接单存下了（{drafted['handoff_id']}，第 1 版），可这一次没有交给正文模型写：")
    assert "去「项目设置 · 模型」换一个正文模型" in drafted["message"] and "交接单还在等作者批准" in drafted["message"]
    [stored] = _handoffs(book)
    assert (stored["status"], stored["approvedBy"]) == ("pending", None)
    assert _round_tools(book) == [["draft_handoff"]] and list_thread_items(book, THREAD) == []


def test_continuous_writes_at_most_once_per_round(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一轮里起草两张：第一张接着写，第二张存下、不写（回包里说为什么），正文模型只被调一次。"""
    _settings()
    set_ai_mode(book, "continuous")
    second = _handoff(action="new_chapter", chapter_id=None, after_paragraph=None, head=None, after_id="c3", title="夜巡")
    providers = Providers([[("draft_handoff", _handoff())], [("draft_handoff", second)], "两张都起草了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    assert len(providers.handoffs) == 1
    results = _results(book, "draft_handoff")
    assert results[1]["status"] == "pending" and "这一张这一轮不接着写" in results[1]["message"]
    assert [one["status"] for one in _handoffs(book)] == ["written", "pending"]


def test_switching_to_continuous_does_not_start_a_pending_handoff(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """复核时起草的那一张，换到连贯以后下一轮正文模型一个请求都没收到（刀：换档以后待批准的自己开写 → 这一条红）；作者批准了才写，`approvedBy: author`。"""
    _settings()
    set_ai_mode(book, "review")
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "还在等你批准。", "写好了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    set_ai_mode(book, "continuous")
    _post(book, "换成连贯了", run="run-2")
    assert providers.handoffs == []
    assert [(one["status"], one["approvedBy"]) for one in _handoffs(book)] == [("pending", None)]
    _post(book, APPROVE, run="run-3", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    assert len(providers.handoffs) == 1
    assert [(one["status"], one["approvedBy"]) for one in _handoffs(book)] == [("written", "author")]


@pytest.mark.parametrize("stored", ["review", "readonly"])
def test_an_auto_round_writes_like_continuous_whatever_is_stored(book: Path, monkeypatch: pytest.MonkeyPatch, stored: str) -> None:
    """全自动模式：书里存的是复核、只读锁定，带着 `auto` 的那一轮都照连贯写，交接单 `approvedBy: auto`，记下的那一轮是 `auto`；书里存的档不变
    （刀：`auto` 那几轮不放行 → 这一条红）。"""
    _settings()
    set_ai_mode(book, stored)
    providers = Providers([[("draft_handoff", _handoff())], "写好了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1", auto=AUTO)
    assert "draft_handoff" in providers.tool_names()[0]
    assert len(providers.handoffs) == 1
    [stored_handoff] = _handoffs(book)
    assert (stored_handoff["status"], stored_handoff["approvedBy"]) == ("written", "auto")
    assert [item["payload"]["text"] for item in list_thread_items(book, THREAD)] == [FIRST]
    assert _thread(book)["rounds"][0]["mode"] == "auto"
    assert read_ai_mode(book)["mode"] == stored


def test_the_auto_brief_no_longer_says_read_only(book: Path) -> None:
    """全自动模式跑的时候不再是只读：替身的简报里没有「只读锁定中」那一句（~~`GLOBAL_LOCK_BRIEF_LINE`~~）。"""
    set_ai_mode(book, "readonly")
    text = brief(goal="写完第三回", step=1, max_steps=None, rounds=[], directions=[], pending=[])
    assert "只读锁定" not in text


# ---------------------------------------------------------------------------
# 每一轮记下当时是哪一档；换档记一行
# ---------------------------------------------------------------------------


def test_each_round_records_its_mode_and_the_thread_carries_its_mode_changes(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一轮的回包（整条对话里）、meta 里的 `mode` 是那一轮开跑时的（全自动那一轮是 auto）；`modeChanges` 按时间、只带这条对话第一轮到最后一轮之间的
    （第一轮之前、最后一轮之后换的不带）（刀：记档位记成书里存的、不认 auto → 这一条红）。"""
    _settings()
    providers = Providers(["一。", "二。", "三。", "四。"], [])
    providers.install(monkeypatch)
    set_ai_mode(book, "continuous")
    set_ai_mode(book, "review")
    _post(book, run="run-1")
    set_ai_mode(book, "continuous")
    _post(book, run="run-2", auto=AUTO)
    set_ai_mode(book, "readonly")
    set_ai_mode(book, "readonly")
    _post(book, run="run-3")
    set_ai_mode(book, "review")
    _post(book, run="run-4")
    set_ai_mode(book, "continuous")
    thread = _thread(book)
    assert [one["mode"] for one in thread["rounds"]] == ["review", "auto", "readonly", "review"]
    assert [(one["from"], one["to"]) for one in thread["modeChanges"]] == [
        ("review", "continuous"), ("continuous", "readonly"), ("readonly", "review"),
    ]
    ats = [one["at"] for one in thread["modeChanges"]]
    assert ats == sorted(ats) and thread["rounds"][0]["createdAt"] <= ats[0] and ats[-1] <= thread["rounds"][-1]["createdAt"]
    for run, mode in (("run-1", "review"), ("run-2", "auto"), ("run-3", "readonly")):
        meta = _api(book).get(f"/agent/threads/{THREAD}/runs/{run}/meta")
        assert meta.status_code == 200 and meta.json()["mode"] == mode, meta.text
