"""本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口，选中的话会默认本轮直接注入这个skill」）。

走产品入口（`agent.dispatch`），用产品的模型类，只在最底层（`/chat/completions` 那一下）把发出去的请求原样记下来（同 `test_prompt_cache.py`）：
- 点名的技能正文在「这一轮的那一段」里——整段历史之后、作者这一轮的话正前面；固定段（系统提示、工具、「可用技能」）和不点名时逐字一样；
- 带不上的（关着、认不出、不存在、写作守则、超过 3 项）整轮 422、话是给作者的，模型一次都没被调；
- 内置和作者的同名时带的是作者那份；正文就是 `read_skill` 读到的那一份（同一个函数）；
- 这一轮存下的记录里记着带了哪几项，下一轮不点名就没有。
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

import backend.agent as agent_module
import backend.skills as skills_module
from backend.collab import delete_round, load_thread
from backend.settings import (
    AUTHOR_WORDS_LEAD,
    OPENING_LEAD,
    ROUND_TEXT_LEAD,
    app_data_dir,
    set_skill_disabled,
)
from backend.skills import FORCED_SKILLS_LEAD, READ_LIMIT
from backend.tests.test_prompt_cache import _main, _model

THREAD = "forced-thread"
ROUND_MARK = "本轮开场上下文清单"


def _put(root: Path, folder: str, name: str, body: str, description: str = "看这个") -> None:
    skill = root / folder
    skill.mkdir(parents=True, exist_ok=True)
    (skill / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {description}\n---\n{body}", encoding="utf-8")


@pytest.fixture
def skills() -> Path:
    root = app_data_dir() / "skills"
    _put(root, "volume-plan", "卷纲规划", "先定这一卷的主线冲突，再排三幕。")
    _put(root, "review", "审稿", "逐段看节奏和人设有没有走样。")
    return root


def _round(package: Path, run_id: str, forced: list[str] | None, user: str | None = None) -> None:
    """走产品入口发一轮（焦点在第 3 章），把回包读完。`forced` 为 `None` 时 `forwardedProps` 里没有这一格。"""
    from starlette.requests import Request

    forwarded: dict[str, Any] = {"contextText": f"【当前章】第3章 青绫纸（{run_id}）", "includeRecap": False}
    if forced is not None:
        forwarded["forcedSkillIds"] = forced
    body = json.dumps({
        "threadId": THREAD, "runId": run_id,
        "messages": [{"id": run_id, "role": "user", "content": user or f"{run_id}：排一下这一卷"}],
        "tools": [], "context": [], "forwardedProps": forwarded,
    }, ensure_ascii=False).encode()
    count = 0

    async def receive() -> dict[str, object]:
        nonlocal count
        count += 1
        if count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> None:
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t3",
                                               focus={"kind": "chapter", "id": "c3"})
        chunks = [chunk async for chunk in response.body_iterator]
        assert "RUN_ERROR" not in "".join(c.decode() if isinstance(c, bytes) else c for c in chunks)

    asyncio.run(run())


def _is_round_text(message: dict[str, Any]) -> bool:
    """这一轮那一段：和作者这一轮的话合成的那一条 user，开头写明 `ROUND_TEXT_LEAD`（~~一条 system~~，作者 10-11；~~单独一条 user~~，
    CONTROL 10-12；`test_cache_cross_round.py`）。第 1 轮那一条前面是开场盘点（合成了一条，单子 order-be-request-shape I5）。"""
    content = str(message.get("content"))
    opens = content.startswith(ROUND_TEXT_LEAD) or (content.startswith(OPENING_LEAD) and f"\n\n{ROUND_TEXT_LEAD}" in content)
    return message["role"] == "user" and opens and ROUND_MARK in content


def _round_text(messages: list[dict[str, Any]]) -> tuple[int, str]:
    """那一条、和它从「本轮开场」起的那一截（第 1 轮那一条前面的开场盘点不算）。"""
    [where] = [index for index, one in enumerate(messages) if _is_round_text(one)]
    content = str(messages[where]["content"])
    return where, content[content.index(ROUND_TEXT_LEAD):]


def _block(name: str, body: str) -> str:
    return f"【技能：{name}】\n{body}\n【技能「{name}」完】"


def test_forced_skill_bodies_sit_right_before_this_rounds_words_and_the_fixed_part_is_unchanged(
    seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", None)
    _round(seeded, "run-2", ["volume-plan", "review"])
    _round(seeded, "run-3", [])
    first, second, third = _main(requests)
    raw_first, raw_second, raw_third = [request for request in requests if "tools" in request]

    # —— 第 2 轮：那一段里有引导那句 + 两项正文（按点名的先后），紧挨着作者这一轮的话 ——
    where, said = _round_text(second)
    assert said.endswith(f"\n\n{AUTHOR_WORDS_LEAD}\nrun-2：排一下这一卷")
    assert where == len(second) - 1
    expected = "\n".join([FORCED_SKILLS_LEAD, _block("卷纲规划", "先定这一卷的主线冲突，再排三幕。"), _block("审稿", "逐段看节奏和人设有没有走样。")])
    assert expected in said
    assert said.index(ROUND_MARK) < said.index(FORCED_SKILLS_LEAD)

    # —— 固定段（系统提示、「可用技能」、工具）和不点名那一轮逐字一样；正文只出现在那一段里 ——
    def fixed(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [one for one in messages if one["role"] == "system" and ROUND_MARK not in str(one.get("content"))]

    assert fixed(second) == fixed(first) == fixed(third)
    assert raw_second["tools"] == raw_first["tools"]
    for one in second[:where]:
        assert "先定这一卷的主线冲突" not in str(one.get("content")), one
        assert FORCED_SKILLS_LEAD not in str(one.get("content")), one
    # 历史照旧：第 2 轮开头那一串就是第 1 轮发出去的（第 1 轮自己那一段不在，合成的那一条换回作者原话）。
    def replayed(one: dict[str, Any]) -> dict[str, Any]:
        content = str(one["content"])
        words = content.split(f"\n\n{AUTHOR_WORDS_LEAD}\n", 1)[1]
        if content.startswith(OPENING_LEAD):
            # 第 1 轮那一条和开场盘点合成了一条（单子 order-be-request-shape I5）：重放时盘点还在，后面是「作者这一轮的话：」那一行和原话。
            opening = content.split("\n\n" + ROUND_TEXT_LEAD, 1)[0]
            return {"role": "user", "content": f"{opening}\n\n{AUTHOR_WORDS_LEAD}\n{words}"}
        return {"role": "user", "content": words}

    kept = [replayed(one) if _is_round_text(one) else one for one in first]
    assert second[:len(kept)] == kept

    # —— 第 3 轮不点名（空的也算没点名）：哪儿都没有 ——
    for one in third:
        assert FORCED_SKILLS_LEAD not in str(one.get("content"))
        assert "先定这一卷的主线冲突" not in str(one.get("content"))
    assert raw_third["tools"] == raw_first["tools"]


@pytest.mark.parametrize(("forced", "detail"), [
    (["off"], "技能「关掉的」作者关掉了"),
    (["broken"], "技能「broken」认不出来（缺少说明（description））"),
    (["nope"], "没有叫「nope」的技能"),
    (["managed:writing-rules"], "写作守则每一轮都已整段带上，不用再选"),
    (["volume-plan", "review", "off-limits-1", "off-limits-2"], "一轮最多带 3 项技能"),
])
def test_a_skill_that_cannot_be_forced_is_422_in_plain_words_and_the_model_is_never_called(
    seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch, forced: list[str], detail: str,
) -> None:
    _put(skills, "off", "关掉的", "不该被带上。")
    set_skill_disabled("off", True)
    (skills / "broken").mkdir()
    (skills / "broken" / "SKILL.md").write_text("---\nname: broken\n---\n正文", encoding="utf-8")
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    with pytest.raises(HTTPException) as caught:
        _round(seeded, "run-refused", forced)
    assert (caught.value.status_code, caught.value.detail) == (422, detail)
    assert requests == []
    assert load_thread(seeded, THREAD) is None  # 一轮都没存


def test_malformed_forced_skill_ids_are_422(seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    for bad in ("volume-plan", [""], [1]):
        with pytest.raises(HTTPException) as caught:
            _round(seeded, "run-bad", bad)  # type: ignore[arg-type]
        assert caught.value.status_code == 422
        assert caught.value.detail == "forwardedProps.forcedSkillIds must be a list of non-empty strings"
    assert requests == []


def test_a_same_named_data_folder_is_the_one_forced_over_the_builtin(
    seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    builtin = Path(os.environ["NAVELSTAR_BUILTIN_SKILLS"])
    _put(builtin, "volume-plan", "内置卷纲", "内置那一份的正文。")
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", ["volume-plan"])
    _, said = _round_text(_main(requests)[0])
    assert _block("卷纲规划", "先定这一卷的主线冲突，再排三幕。") in said
    assert "内置那一份的正文" not in said


def test_the_forced_body_is_what_read_skill_gives_the_same_function_with_its_limit(
    seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """正文走 `read_skill`（不带 path）那一个函数：探针换掉它，带上的就是探针给的；长正文带着同样的截断说明。"""
    _put(skills, "long", "长技能", "字" * (READ_LIMIT + 7))
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", ["long"])
    _, said = _round_text(_main(requests)[0])
    assert f"（只给了前 {READ_LIMIT} 字：这个文件太长，后面还有 7 字没给。）" in said
    assert "字" * (READ_LIMIT + 1) not in said

    real = skills_module.read_skill
    calls: list[tuple[Any, ...]] = []

    def probe(*args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append(args)
        found = real(*args, **kwargs)
        return {**found, "body": f"探针给的：{found.get('name')}"} if found.get("found") else found

    monkeypatch.setattr(skills_module, "read_skill", probe)
    _round(seeded, "run-2", ["review"])
    _, said = _round_text(_main(requests)[1])
    assert _block("审稿", "探针给的：审稿") in said
    assert calls == [(None, "review")]


def test_the_round_record_names_the_forced_skills_and_deleting_the_round_keeps_them(
    seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", ["review", "volume-plan", "review"])
    _round(seeded, "run-2", None)
    thread = load_thread(seeded, THREAD)
    assert thread is not None
    first, second = thread["rounds"]
    # 按点名的先后，重复的只算一次（正文也只带一份）。
    assert first["forcedSkills"] == [{"id": "review", "name": "审稿"}, {"id": "volume-plan", "name": "卷纲规划"}]
    assert second["forcedSkills"] == []
    _, said = _round_text(_main(requests)[0])
    assert said.count("【技能：审稿】") == 1

    # 删这一轮：~~记着的那几项跟着删~~——单 35 起删一轮是挪进「已删除」，一样不删（撤回删除时原样回来）；协作栏里看不见这一轮。
    import sqlite3

    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        kept = conn.execute("SELECT COUNT(*) FROM round_forced_skill").fetchone()
    delete_round(seeded, THREAD, first["id"])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM round_forced_skill").fetchone() == kept != (0,)
    shown = load_thread(seeded, THREAD)
    assert shown is not None and [one["id"] for one in shown["rounds"]] == [second["id"]]


def test_the_thread_endpoint_gives_forced_skills_per_round(seeded: Path, skills: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from backend.app import create_app

    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", ["volume-plan"])
    with TestClient(create_app(seeded)) as client:
        rounds = client.get(f"/agent/threads/{THREAD}").json()["rounds"]
    assert [one["forcedSkills"] for one in rounds] == [[{"id": "volume-plan", "name": "卷纲规划"}]]
