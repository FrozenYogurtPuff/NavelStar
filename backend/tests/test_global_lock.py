"""全局锁定（只读模式）（作者 10-21 20:55：「只审不改干脆叫全局锁定（只读模式）吧……只不过全局锁定不会更改现在的锁定条目」；最早是转来的使用
意见第 6 条「审稿模式：这一轮只给读工具、不给 `propose_*`」。单子 order-be-review-only-mode 末尾那一节）。

整本书、所有对话一个开关，存在书里（协作库 `global_lock` 那一行，`collab.read_global_lock` / `set_global_lock`）。10-26 起是三个模式里的只读锁定那一档，
接口是 `GET` / `PUT /ai-mode`（`test_ai_modes.py`）；~~`GET` / `PUT /global-lock`~~ 10-27 随下拉拿掉（单子 order-fe-ai-modes）。
开着时：

- `/agent/chat` 每一轮交给模型的工具清单只留登记时带 `GLOBAL_LOCK_OK` 的（`agent._global_lock_tools`），开场多一句 `GLOBAL_LOCK_LINE`；
- `change_set.append_item` 记每一条之前那一道（`locks.check_proposal`）什么都不放行，回 `GLOBAL_LOCK_MESSAGE`；
- 作品库的 `content_lock` 一行不动，开、关前后一字不变。

**名单一律从登记处算，不手抄**：「登记了哪几个」从 `_get_agent()` 的函数工具集读；「哪几个会改书」= 登记了的减去锁着也给的。新加一个写入工具，
它自动进「不许出现」那一份；漏标成锁着也给的，第一条（两种分法对不上）当场红；兜底那一条再要求每个写入工具都有一条被挡下的证明。
"""

from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import read_global_lock, set_global_lock
from backend.locks import GLOBAL_LOCK_MESSAGE, toggle_lock
from backend.materials import create_material
from backend.storage import LOCK_TABLE, load_work, new_ulid, open_package

from .conftest import run_agui_dispatch
from .test_locks_ai import ALLOWED, BLOCKED, _book, _call, _items


def _registered() -> dict[str, Any]:
    """登记处那一份：工具名 → 登记的那个工具（带 `metadata`、`sequential`）。"""
    return dict(agent_module._get_agent()._function_toolset.tools)


def _lock_ok() -> set[str]:
    return {name for name, tool in _registered().items() if (tool.metadata or {}).get(agent_module.GLOBAL_LOCK_OK_KEY) is True}


def _round(package: Path, monkeypatch: pytest.MonkeyPatch, thread_id: str, forwarded: dict[str, Any] | None = None) -> dict[str, Any]:
    """真走一轮 `/agent/chat`（产品的 dispatch），交回模型那一侧收到的：工具名单、这一轮开场那一段。"""
    seen: dict[str, Any] = {}

    async def stream_function(messages: list[Any], info: Any):
        seen["tools"] = sorted(tool.name for tool in info.function_tools)
        latest = next((message for message in reversed(messages) if isinstance(message, ModelRequest)), None)
        seen["instructions"] = (latest.instructions or "") if latest is not None else ""
        yield "看过了。"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_args, **_kwargs: FunctionModel(stream_function=stream_function))
    status, body = run_agui_dispatch(package, thread_id, f"run-{thread_id}", "帮我看看这一章哪里写得不好", forwarded=forwarded)
    assert status == 200, body[:300]
    assert "tools" in seen, f"模型那一侧没被叫到：{body[:300]}"
    return seen


def _lock_rows(package: Path) -> list[tuple[Any, ...]]:
    with open_package(package) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT * FROM {LOCK_TABLE} ORDER BY kind, target_id, version_key")]


# ---------------------------------------------------------------------------
# 开关存在书里
# ---------------------------------------------------------------------------


def test_the_switch_is_stored_in_the_book_and_still_on_after_reopening(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.get("/ai-mode").json()["mode"] == "review"
    revision = load_work(seeded)["revision"]
    put = client.put("/ai-mode", json={"mode": "readonly"})
    assert put.status_code == 200, put.text
    assert put.json()["mode"] == "readonly"
    assert load_work(seeded)["revision"] == revision
    # 重开这本书（另起一个 app、另读一遍库）：还开着。
    assert TestClient(create_app(seeded)).get("/ai-mode").json()["mode"] == "readonly"
    assert read_global_lock(seeded) is True
    assert TestClient(create_app(seeded)).put("/ai-mode", json={"mode": "review"}).json()["mode"] == "review"
    assert read_global_lock(seeded) is False


def test_reading_the_switch_of_a_book_that_never_talked_creates_nothing(seeded: Path) -> None:
    assert not (seeded / "collab.sqlite3").exists()
    assert read_global_lock(seeded) is False
    assert not (seeded / "collab.sqlite3").exists()


def test_the_switch_never_touches_content_lock(seeded: Path) -> None:
    """开 / 关前后 `content_lock` 行数和内容一字不变（全局锁定是另一道「或」，不是给全书上锁）；`GET /work` 的 `locks` 也一样。"""
    toggle_lock(seeded, "chapter", "c3")
    toggle_lock(seeded, "beat", "b1")
    rows = _lock_rows(seeded)
    locks = load_work(seeded)["locks"]
    assert len(rows) == 2
    client = TestClient(create_app(seeded))
    assert client.put("/ai-mode", json={"mode": "readonly"}).status_code == 200
    assert _lock_rows(seeded) == rows
    assert load_work(seeded)["locks"] == locks
    assert client.put("/ai-mode", json={"mode": "review"}).status_code == 200
    assert _lock_rows(seeded) == rows
    assert load_work(seeded)["locks"] == locks


# ---------------------------------------------------------------------------
# 工具清单：登记处两种分法对得上；开着只给不改书的那几个
# ---------------------------------------------------------------------------


def test_lock_ok_is_exactly_the_tools_that_never_write() -> None:
    """锁着也给的（`GLOBAL_LOCK_OK`）= 不是 sequential 的（不写清单的）= 读预算那十五个 + `offer_directions`。写入的（`propose_*`、`decide_proposals`）一个都不带。"""
    registered = _registered()
    lock_ok = _lock_ok()
    assert lock_ok == {name for name, tool in registered.items() if not tool.sequential}
    assert lock_ok == agent_module.READ_BUDGET_TOOLS | {"offer_directions"}
    writers = set(registered) - lock_ok
    assert "decide_proposals" in writers, "decide_proposals 让前端去采纳，也算改书"
    assert {name for name in registered if name.startswith("propose_")} <= writers


def test_a_round_under_global_lock_gives_the_model_no_writing_tool(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """开着：交给模型的工具清单里没有一个写入类工具，锁着也给的一个不少；开场有那一句。照书里的开关，不看前端带不带。"""
    set_global_lock(seeded, True)
    seen = _round(seeded, monkeypatch, "locked-round")
    writers = set(_registered()) - _lock_ok()
    assert set(seen["tools"]) & writers == set(), f"只读锁定那一轮模型手上还有：{sorted(set(seen['tools']) & writers)}"
    assert seen["tools"] == sorted(_lock_ok())
    assert agent_module.GLOBAL_LOCK_LINE == "只读锁定中：这本书只读，只给意见，不要提议任何修改。"
    assert agent_module.GLOBAL_LOCK_LINE in seen["instructions"]


@pytest.mark.parametrize("forwarded", [None, {"reviewOnly": True}, {"globalLock": True}], ids=["没带", "前端带 reviewOnly", "前端带 globalLock"])
def test_with_the_switch_off_the_tool_list_is_the_whole_registry(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, forwarded: dict[str, Any] | None,
) -> None:
    """关着：工具清单和登记处逐个一致（同改之前），开场没有那一句——前端在请求里带什么都不算数，后端只认书里那一格。"""
    seen = _round(seeded, monkeypatch, "open-round", forwarded)
    assert seen["tools"] == sorted(_registered())
    assert agent_module.GLOBAL_LOCK_LINE not in seen["instructions"]


# ---------------------------------------------------------------------------
# append_item 那一道兜底：工具清单漏了也记不进来
# ---------------------------------------------------------------------------


def _one_call_per_writer() -> dict[str, dict[str, Any]]:
    """每个记提议的工具一条合规的调用（锁拿掉就记得进清单）：先取 `test_locks_ai` 那两张表里的，那两张没有的（锁管不到的笔记、书名）这里补。"""
    calls: dict[str, dict[str, Any]] = {}
    for tool, kwargs, _name in BLOCKED:
        calls.setdefault(tool, kwargs)
    for tool, kwargs in ALLOWED:
        calls.setdefault(tool, kwargs)
    calls.setdefault("propose_note", {"action": "add", "body": "一条新笔记\n记一下"})
    calls.setdefault("propose_work_title", {"title": "巡夜录（新）"})
    return calls


@pytest.fixture
def with_material(seeded: Path) -> Path:
    """`BLOCKED` 里那一条「删作者自己的资料」要的那一份资料（同 `test_locks_ai` 的 `locked`），不上锁。"""
    create_material(str(seeded), {"id": new_ulid(), "position": 2, "title": "作者自己的资料", "useWhen": "", "body": "自己记的"})
    return seeded


def test_every_writer_has_a_call_to_prove_the_guard() -> None:
    """名单从登记处算：记提议的每一个（sequential 的，`decide_proposals` 不记提议、另算）都要在下面那一条里被挡一次。"""
    writers = {name for name, tool in _registered().items() if tool.sequential} - {"decide_proposals"}
    assert set(_one_call_per_writer()) == writers


@pytest.mark.parametrize(("tool", "kwargs"), sorted(_one_call_per_writer().items()), ids=sorted(_one_call_per_writer()))
def test_under_global_lock_every_writer_is_refused_and_nothing_is_recorded(
    with_material: Path, tool: str, kwargs: dict[str, Any],
) -> None:
    set_global_lock(with_material, True)
    before = _book(with_material)
    result = _call(with_material, tool, kwargs)
    assert result.get("error") == "invalid_target", result
    assert result["message"] == GLOBAL_LOCK_MESSAGE
    assert _items(with_material) == []
    assert _book(with_material) == before


@pytest.mark.parametrize("tool", ["propose_chapter", "propose_note", "propose_writing_rule"])
def test_with_the_switch_off_the_same_calls_are_recorded(with_material: Path, tool: str) -> None:
    set_global_lock(with_material, True)
    set_global_lock(with_material, False)
    result = _call(with_material, tool, _one_call_per_writer()[tool])
    assert "error" not in result, result
    assert len(_items(with_material)) == 1


def test_the_switch_lives_in_one_row_of_the_collab_database(seeded: Path) -> None:
    set_global_lock(seeded, True)
    set_global_lock(seeded, True)
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        assert conn.execute("SELECT id, enabled FROM global_lock").fetchall() == [(1, 1)]
