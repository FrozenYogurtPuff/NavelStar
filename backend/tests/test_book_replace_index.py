"""全书替换别让整本书重新索引（CONTROL 11-10 补，EXP-BATCH14 R12；`backend/book_replace_index.py`）。

一本三章的书，三章正文都有「沈砚」（第 2 段）；章索引照现在的正文直接写进派生库（`organizer_store.save_digest`），摘要、关键事件、出场名字、
埋下 / 回收里都有「沈砚」：第 1 章第 2 段埋下「沈砚欠下的人情」，第 3 章第 4 段回收它。账、段摘要交给后台那一个（`Organizer.step`）去问假的索引
模型，记下问了几次；章索引被重做（输入头一行「章标题：」）也记下来。名字并法那一路关掉（同 `test_organizer`），并法那几行另造。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

from backend import book_replace_index, name_index, organizer_store
from backend import settings as settings_module
from backend.agent_tools import _addressable_paragraphs
from backend.app import create_app
from backend.index_reading import STALE_PREFIX
from backend.organizer import Organizer, text_hash
from backend.storage import create_package
from backend.tests.test_threads_map import _Clock, _ctx, _drain, _Index, _settings, _threads

OLD, NEW = "沈砚", "沈言"
DEBT = f"{OLD}欠下的人情"


def _text(chapter_id: str) -> str:
    return f"{chapter_id} 第 1 段。\n{chapter_id} 第 2 段，{OLD}来了。\n\n{chapter_id} 第 3 段。\n{chapter_id} 第 4 段，雨停了。\n{chapter_id} 第 5 段。"


class _Everything(_Index):
    """账、段摘要照 `_Index`；章索引被重做（「章标题：」）的也接住，记下是哪一章。"""

    def __init__(self) -> None:
        super().__init__()
        self.digest_prompts: list[str] = []

    def __call__(self, messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        prompt = "".join(str(part.content) for part in request.parts if isinstance(part, UserPromptPart))
        if prompt.startswith("章标题："):
            self.digest_prompts.append(prompt.splitlines()[0].removeprefix("章标题："))
            return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args={
                "summary": "重做的摘要", "key_events": [], "names": [], "opened": [], "resolved": []})])
        return super().__call__(messages, info)

    def calls(self) -> int:
        return len(self.digest_prompts) + len(self.ledger_prompts) + len(self.segment_prompts)


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> _Everything:
    fake = _Everything()
    monkeypatch.setattr(settings_module, "build_model", lambda _provider, _name: FunctionModel(function=fake))
    monkeypatch.setattr(name_index, "next_batch", lambda *_args, **_kwargs: None)
    return fake


def _save(package: Path, chapter_id: str, *, opened: list[dict[str, Any]], resolved: list[dict[str, Any]]) -> None:
    body = _text(chapter_id)
    organizer_store.save_digest(
        package, chapter_id, text_hash=text_hash(body), paragraph_count=len(_addressable_paragraphs(body)),
        digest={"summary": f"{chapter_id}：{OLD}进了巡夜司。", "key_events": [{"from_paragraph": 2, "to_paragraph": 2, "text": f"{OLD}来了"}],
                "names": [{"name": OLD, "kind": "人物"}], "opened": opened, "resolved": resolved},
        model="a:tidy", built_at="2026-11-11T00:00:00+00:00", at_epoch=organizer_store.epoch(package))


@pytest.fixture
def package(tmp_path: Path, model: _Everything) -> Path:
    _settings()
    path = tmp_path / "巡夜录.navelstar"
    create_package(path, {"title": "巡夜录", "volumes": [], "chapters": [
        {"id": chapter_id, "volumeId": None, "position": index, "title": f"第{index + 1}章", "text": _text(chapter_id)}
        for index, chapter_id in enumerate(("c1", "c2", "c3"))]})
    _save(path, "c1", opened=[{"text": DEBT, "paragraph": 2}], resolved=[])
    _save(path, "c2", opened=[], resolved=[])
    _save(path, "c3", opened=[], resolved=[{"text": DEBT, "paragraph": 4}])
    assert _drain(Organizer(path, clock=_Clock())) > 0
    assert model.digest_prompts == [] and model.calls() > 0  # 账、段摘要都做好了
    return path


def _replace(package: Path, find: str = OLD, replace: str = NEW) -> dict[str, Any]:
    client = TestClient(create_app(package))
    query = {"find": find, "replace": replace, "caseSensitive": True, "parts": ["text"]}
    preview = client.post("/book-replace/preview", json=query).json()
    done = client.post("/book-replace", json={**query, "revision": preview["revision"], "excluded": [], "lockedIncluded": []})
    assert done.status_code == 200, done.text
    return done.json()


def _flat(package: Path) -> str:
    """派生库里三章章索引的全部字（摘要、事件、名字、埋下 / 回收）。"""
    return json.dumps([organizer_store.read_digests(package)[one].__dict__ for one in ("c1", "c2", "c3")], ensure_ascii=False)


def test_a_rename_across_three_indexed_chapters_costs_no_index_calls(package: Path, model: _Everything) -> None:
    """判据：三章都已索引、都有「沈砚」→ 全书替换「沈砚」→「沈言」→ 0 次索引调用；三章 digest 里都是「沈言」、没有「沈砚」；text_hash = 新正文的
    哈希；未回收账照常记到第 3 章、事里是新名字；前情提要（read_chapter_index）不带 STALE_PREFIX。变异点：不改索引（调用次数 = 改到的章数）。"""
    before = model.calls()
    _replace(package)
    _drain(Organizer(package, clock=_Clock()))  # 后台那一个照常走（扫名字那一路不花额度），数的是问了模型几次
    assert model.calls() == before and model.digest_prompts == []
    flat = _flat(package)
    assert OLD not in flat and flat.count(NEW) >= 9
    digests = organizer_store.read_digests(package)
    for chapter_id in ("c1", "c2", "c3"):
        assert digests[chapter_id].text_hash == text_hash(_text(chapter_id).replace(OLD, NEW))
    at_two = _threads(package, 2)
    assert at_two["recorded_through"]["number"] == 3
    assert [one["text"] for one in at_two["open"]] == [f"{NEW}欠下的人情"]
    from backend import agent as agent_module
    from backend.index_reading import STATE_WORDS, summary_reader
    from backend.storage import load_work

    index = agent_module.read_chapter_index_tool(_ctx(package), 1, 3)
    assert [one["state"] for one in index["chapters"]] == [STATE_WORDS["done"]] * 3
    summary = summary_reader(str(package))  # 前情提要那一路：过期的章前面带 STALE_PREFIX
    summaries = [summary(chapter) for chapter in load_work(package)["chapters"]]
    assert all(one is not None and not one.startswith(STALE_PREFIX) and NEW in one for one in summaries), summaries


def test_a_replacement_across_a_line_break_reindexes_only_that_chapter(package: Path, model: _Everything) -> None:
    """判据：替换串跨换行的那一章（段数变了）→ 那一章照旧重新索引（1 次章索引），别的章不动。"""
    _replace(package, find="c2 第 4 段，雨停了。\nc2 第 5 段", replace="c2 第 4 段，雨停了，c2 第 5 段")
    _drain(Organizer(package, clock=_Clock()))
    assert model.digest_prompts == ["第2章"]


def test_undoing_the_replacement_puts_the_old_index_back_with_no_calls(package: Path, model: _Everything) -> None:
    """判据：撤回替换 → 回到原名，0 次调用；索引行（连同原来的 text_hash）放回去。变异点：撤回不放回原行。"""
    original = _flat(package)
    done = _replace(package)
    _drain(Organizer(package, clock=_Clock()))
    before = model.calls()
    assert TestClient(create_app(package)).post(f"/book-replace/{done['replaceId']}/undo").status_code == 200
    _drain(Organizer(package, clock=_Clock()))
    assert model.calls() == before and model.digest_prompts == []
    assert _flat(package) == original
    assert _threads(package, 2)["recorded_through"]["number"] == 3 and [one["text"] for one in _threads(package, 2)["open"]] == [DEBT]


def test_a_broken_index_update_still_replaces_and_the_chapters_requeue(package: Path, model: _Everything,
                                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：改索引那一步出错 → 替换照样成功，那几章照旧排队重新索引（一章一次）。变异点：改索引失败让替换回滚。"""
    def broken(*_args: Any) -> Any:
        raise RuntimeError("索引库坏了")

    monkeypatch.setattr(book_replace_index, "_refingerprint", broken)
    original = _flat(package)
    _replace(package)
    assert _flat(package) == original  # 一行都没动：那几章此刻是过期的
    _drain(Organizer(package, clock=_Clock()))
    assert sorted(model.digest_prompts) == ["第1章", "第2章", "第3章"]


def test_name_groupings_get_a_row_for_the_new_name(package: Path, model: _Everything) -> None:
    """并过的名字里有那个串的，新名字补一条同样的决定（规范名也换）；旧的留着。"""
    with organizer_store._opened(package, create=False) as conn:
        assert conn is not None
        conn.execute("INSERT INTO name_grouping(name, canonical, kind, decided_at, model) VALUES (?,?,?,?,?)",
                     (f"{OLD}大人", OLD, "人物", "2026-11-11", "a:tidy"))
        conn.commit()
    _replace(package)
    with organizer_store._opened(package, create=False) as conn:
        assert conn is not None
        rows = sorted(tuple(row) for row in conn.execute("SELECT name, canonical FROM name_grouping"))
    assert rows == [(f"{OLD}大人", OLD), (f"{NEW}大人", NEW)]
