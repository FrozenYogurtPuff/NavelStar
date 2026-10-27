"""未回收事项账、卷 / 十章一段的摘要、全书地图（作者 10-26 定 0–3 都做，第 2b 步，单子 order-be-step2b-threads-map）。

章索引直接写进派生库（`organizer_store.save_digest`，同 1a 的索引器存的那一份，正文对得上，后台那一个不会再去索引）；记账、做段摘要那两次换成
`FunctionModel`（换的是 `settings.build_model` 那一层，认哪个模型照真的走），由后台那一个（`Organizer.step`，时间注入）去问。
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Callable, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

import backend.agent as agent_module
from backend import book_map, open_threads, organizer, organizer_store
from backend import settings as settings_module
from backend.agent_tools import _addressable_paragraphs
from backend.app import create_app
from backend.organizer import Organizer, chapter_text, text_hash
from backend.organizer_store import SegmentRow
from backend.settings import user_settings_path
from backend.storage import create_package, load_work


def _settings(*, index_model: bool = True) -> None:
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, Any] = {
        "version": 3,
        "profiles": [{"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "sk-a-0123456789",
                      "enabled": True, "enabledModels": ["chat", "tidy"]}],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": "chat", "reasoningEffort": "high"},
    }
    if index_model:
        value["organizer"] = {"profileId": "a", "profileName": "档案甲", "model": "tidy", "reasoningEffort": None}
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _text(chapter_id: str, paragraphs: int = 5) -> str:
    """一章的正文：每段带着章 id 和段号（「c3 第 2 段……」），读回来认得出是哪一段；中间夹一行空行（空行不算一段）。"""
    lines = [f"{chapter_id} 第 {number} 段，正文暗号{chapter_id}x{number}。" for number in range(1, paragraphs + 1)]
    return "\n".join(lines[:2] + [""] + lines[2:])


def _book(tmp_path: Path, chapter_ids: Sequence[str], *, volumes: dict[str, list[str]] | None = None,
          empty: Sequence[str] = ()) -> Path:
    """一本书：`chapter_ids` 按书序，章名「第N章」；`volumes` 是卷 id → 那几章（按顺序，卷名「卷<id>」）；没进卷的章排在最后（同 `read_book`）。"""
    package = tmp_path / "巡夜录.navelstar"
    in_volume = {chapter_id: volume_id for volume_id, ids in (volumes or {}).items() for chapter_id in ids}
    positions: dict[str | None, int] = {}
    chapters = []
    for number, chapter_id in enumerate(chapter_ids, start=1):
        volume_id = in_volume.get(chapter_id)
        positions[volume_id] = positions.get(volume_id, -1) + 1
        chapters.append({"id": chapter_id, "volumeId": volume_id, "position": positions[volume_id], "title": f"第{number}章",
                         "text": "" if chapter_id in empty else _text(chapter_id)})
    create_package(package, {
        "title": "巡夜录",
        "volumes": [{"id": volume_id, "position": index, "title": f"卷{volume_id}"} for index, volume_id in enumerate(volumes or {})],
        "chapters": chapters,
    })
    return package


def _index(package: Path, chapter_id: str, *, opened: Sequence[tuple[str, int]] = (), resolved: Sequence[tuple[str, int]] = (),
           summary: str | None = None, text: str | None = None) -> None:
    """照现在的正文存一份章索引（对得上，后台那一个不会再去索引这一章）。"""
    body = text if text is not None else _text(chapter_id)
    organizer_store.save_digest(
        package, chapter_id, text_hash=text_hash(body), paragraph_count=len(_addressable_paragraphs(body)),
        digest={"summary": summary or f"{chapter_id}的章摘要", "key_events": [], "names": [],
                "opened": [{"text": one, "paragraph": paragraph} for one, paragraph in opened],
                "resolved": [{"text": one, "paragraph": paragraph} for one, paragraph in resolved]},
        model="a:tidy", built_at="2026-10-26T00:00:00+00:00", at_epoch=organizer_store.epoch(package),
    )


_OPEN_LINE = re.compile(r"^- \[(t\d+)\] (.*)（第 \d+ 章第 \d+ 段埋下）$")
_PREVIOUS_LINE = re.compile(r"^- \[(t\d+)\] (.*)（第 \d+ 段）$")
_ITEM_LINE = re.compile(r"^- (.*)（第 (\d+) 段）$")
_PREVIOUS_HEAD = "这一章原来记下的"


class _Index:
    """假的索引模型。
    - 记账那一次（输入头一行「这一章：」）：照抄——这一章索引里埋下的都记成新的事（不填 `same_as`）；回收的，候选里有一样的那一句就回收它。
      `script[第几章]` 给了就照它回（拿到「一句话 → id」：候选和「这一章原来记下的」那几件都在里面，回那一份）。
    - 做段摘要那一次（「这一段：」）：回「<标签>的摘要」，后面再接 `padding` 个字。
    `errors` 依次抛（`None` 是这一次不抛）。"""

    def __init__(self) -> None:
        self.ledger_prompts: list[str] = []
        self.segment_prompts: list[str] = []
        self.script: dict[int, Callable[[dict[str, str]], dict[str, Any]]] = {}
        self.errors: list[Exception | None] = []
        self.padding = 0
        self.schemas: list[dict[str, Any]] = []

    def chapters(self) -> list[int]:
        return [int(re.match(r"这一章：第 (\d+) 章", prompt).group(1)) for prompt in self.ledger_prompts]  # type: ignore[union-attr]

    def __call__(self, messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        prompt = "".join(str(part.content) for part in request.parts if isinstance(part, UserPromptPart))
        first = prompt.splitlines()[0]
        self.schemas.append(info.output_tools[0].parameters_json_schema)
        if first.startswith("这一章："):
            self.ledger_prompts.append(prompt)
        elif first.startswith("这一段："):
            self.segment_prompts.append(prompt)
        else:
            raise AssertionError(f"没想到的输入：{first}")
        if self.errors:
            error = self.errors.pop(0)
            if error is not None:
                raise error
        if first.startswith("这一段："):
            args: dict[str, Any] = {"summary": first.removeprefix("这一段：").split("（共")[0] + "的摘要" + "长" * self.padding}
        else:
            args = self._ledger(prompt)
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=args)])

    def _ledger(self, prompt: str) -> dict[str, Any]:
        number = int(re.match(r"这一章：第 (\d+) 章", prompt).group(1))  # type: ignore[union-attr]
        ids = {match.group(2): match.group(1) for line in prompt.splitlines() if (match := _OPEN_LINE.match(line))}
        if number in self.script:
            _, _, rest = prompt.partition(_PREVIOUS_HEAD)
            listed = rest.split("\n\n")[0] if rest else ""
            previous = {match.group(2): match.group(1) for line in listed.splitlines() if (match := _PREVIOUS_LINE.match(line))}
            return self.script[number]({**ids, **previous})
        section = None
        opened: list[dict[str, Any]] = []
        resolved: list[dict[str, Any]] = []
        for line in prompt.splitlines():
            if line.startswith(("埋下的：", "回收的：")):
                section = line[:3]
                continue
            match = _ITEM_LINE.match(line)
            if match is None or section is None:
                continue
            text, paragraph = match.group(1), int(match.group(2))
            if section == "埋下的":
                opened.append({"text": text, "paragraph": paragraph})
            elif text in ids:
                resolved.append({"id": ids[text], "paragraph": paragraph})
        return {"opened": opened, "resolved": resolved}


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> _Index:
    fake = _Index()
    monkeypatch.setattr(settings_module, "build_model", lambda _provider, _name: FunctionModel(function=fake))
    return fake


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _step(worker: Organizer) -> bool:
    return asyncio.run(worker.step())


def _drain(worker: Organizer, clock: _Clock | None = None, *, wait: float = 0.0, limit: int = 200) -> int:
    """一直走，走到这一步什么都没做为止（`wait`：每一步之前先把钟拨过这么久，用来跨过退避）。回做了几步。"""
    for done in range(limit):
        if clock is not None:
            clock.advance(wait)
        if not _step(worker):
            return done
    raise AssertionError("后台那一个停不下来")


def _ctx(package: Path, **extra: Any) -> Any:
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package),
                                  thread_id="threads-thread", round_id="threads-round", **extra)
    return cast(Any, SimpleNamespace(deps=deps))


def _threads(package: Path, up_to: int | None = None, recent: int | None = None) -> dict[str, Any]:
    return agent_module.read_open_threads_tool(_ctx(package), up_to, recent)


def _open_texts(result: dict[str, Any]) -> list[str]:
    return [one["text"] for one in result["open"]]


# ---------------------------------------------------------------- 账


def test_threads_are_kept_in_book_order_opened_in_three_and_resolved_in_seven(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 10)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c3", opened=[("玉佩是谁留下的", 2)])
    _index(package, "c7", resolved=[("玉佩是谁留下的", 4)])
    assert _drain(Organizer(package, clock=_Clock())) > 0

    at_five = _threads(package, 5)
    assert at_five["recorded_through"] == {"number": 9, "chapter_id": "c9", "title": "第9章"}
    assert _open_texts(at_five) == ["玉佩是谁留下的"]
    (opened,) = at_five["open"]
    assert opened["opened"] == {"number": 3, "chapter_id": "c3", "title": "第3章", "paragraph_no": 2, "read_from": 1, "read_to": 2}
    assert at_five["as_of"]["number"] == 5 and at_five["open_count"] == 1
    assert _open_texts(_threads(package, 6)) == ["玉佩是谁留下的"]
    at_eight = _threads(package, 8, recent=5)
    assert at_eight["open"] == [] and at_eight["open_count"] == 0
    (done,) = at_eight["recently_resolved"]
    assert done["text"] == "玉佩是谁留下的" and done["resolved"]["number"] == 7 and done["resolved"]["paragraph_no"] == 4
    # 一章一次：只有索引里埋下 / 回收了事的那两章问了模型，别的章直接记一行；输入里没有正文。
    assert model.chapters() == [3, 7]
    for prompt in model.ledger_prompts + model.segment_prompts:
        assert "正文暗号" not in prompt
    assert "[t1] 玉佩是谁留下的（第 3 章第 2 段埋下）" in model.ledger_prompts[1]


def test_a_chapter_whose_index_is_not_ready_stops_the_ledger_right_before_it(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 7)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id, opened=[(f"{chapter_id}埋下的事", 1)])
    # 第 4 章索引失败了（这一份正文连错三次，后台那一个不再试它）。
    organizer_store.clear_digests(package)
    for chapter_id in ("c1", "c2", "c3", "c5", "c6"):
        _index(package, chapter_id, opened=[(f"{chapter_id}埋下的事", 1)])
    for _ in range(organizer.MAX_ATTEMPTS):
        organizer_store.save_failure(package, "c4", text_hash=text_hash(_text("c4")), code="bad_output", detail="x", at="t",
                                     at_epoch=organizer_store.epoch(package))
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    result = _threads(package)
    assert result["recorded_through"]["number"] == 3
    assert _open_texts(result) == ["c1埋下的事", "c2埋下的事", "c3埋下的事"]
    assert "停在第 4 章" in result["ledger_note"] and "索引还没做好" in result["ledger_note"]
    # 要第 6 章的也只给到第 3 章，说清楚。
    asked = _threads(package, 6)
    assert asked["as_of"]["number"] == 3 and "账只记到第 3 章" in asked["as_of_note"]
    assert model.chapters() == [1, 2, 3]
    status = TestClient(create_app(package)).get("/organizer/status").json()["threads"]
    assert status["progress"] == "账记到第 3 章"
    assert status["stoppedAt"] == {"chapterNumber": 4, "chapterId": "c4", "title": "第4章", "reason": "index_not_ready"}
    # 第 4 章索引好了：接着往后记。
    _index(package, "c4", opened=[("c4埋下的事", 1)])
    _drain(worker, clock)
    assert _threads(package)["recorded_through"]["number"] == 6
    assert model.chapters() == [1, 2, 3, 4, 5, 6]


def test_a_stale_index_also_stops_the_ledger_before_that_chapter(tmp_path: Path) -> None:
    """正文改过、索引还没重做（过期）：同没做好，账停在它前一章（只看判定，不跑后台）。"""
    package = _book(tmp_path, ["c1", "c2", "c3"])
    for chapter_id in ("c1", "c3"):
        _index(package, chapter_id)
    _index(package, "c2", text=_text("c2") + "\n改之前多一段。")
    book = organizer.read_book(package, migrate=False) or []
    digests = organizer_store.read_digests(package)
    # 第 1、2 章都记过（第 2 章记的是改之前那一份索引），第 2 章的正文后来改了。
    entries = {"c1": organizer_store.LedgerEntry(chapter_id="c1", fingerprint=open_threads.fingerprint(book[0], digests["c1"], []),
                                                 recorded_at=None, model=None),
               "c2": organizer_store.LedgerEntry(chapter_id="c2", fingerprint="改之前那一份", recorded_at=None, model=None)}
    ledger = open_threads.state(book, digests, organizer_store.Ledger(entries=entries, threads=[], resolutions=[]))
    assert (ledger.valid, ledger.reason, ledger.stopped_at.number if ledger.stopped_at else None) == (1, open_threads.INDEX_NOT_READY, 2)
    assert ledger.through is not None and ledger.through.number == 1


def test_changing_chapter_five_rerecords_from_five_on_and_leaves_one_to_four_alone(tmp_path: Path, model: _Index) -> None:
    """第 2b-2 步改了期待：不另等，只重记输入真变了的章。第 5 章那件换成了不相干的一件（不同段、字面不像，不沿用）：第 6–8 章的候选里
    原来有它（「c<n>埋下的事」彼此字面像），候选变了，跟着重记；前 4 章一次不问。"""
    _settings()
    ids = [f"c{number}" for number in range(1, 9)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id, opened=[(f"{chapter_id}埋下的事", 2)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    assert model.chapters() == list(range(1, 9))
    before = {one["text"]: one["id"] for one in _threads(package)["open"]}

    _index(package, "c5", opened=[("c5另起的一件事", 3)])
    model.ledger_prompts.clear()
    assert _threads(package)["recorded_through"]["number"] == 4
    assert _step(worker) and model.chapters() == [5]  # 不等：下一步就重记
    _drain(worker, clock)
    assert model.chapters() == [5, 6, 7, 8]
    after = {one["text"]: one["id"] for one in _threads(package)["open"]}
    kept = [f"c{number}埋下的事" for number in (1, 2, 3, 4, 6, 7, 8)]
    assert {text: after[text] for text in kept} == {text: before[text] for text in kept}
    assert "c5埋下的事" not in after and after["c5另起的一件事"] not in before.values()
    assert _threads(package)["recorded_through"]["number"] == 8


def test_editing_the_last_chapters_rerecords_at_once_without_waiting(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 7)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id, opened=[(f"{chapter_id}埋下的事", 1)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    _index(package, "c6", opened=[("最后一章改过", 1)])
    model.ledger_prompts.clear()
    _drain(worker, clock)
    assert model.chapters() == [6]


# ---------------------------------------------------------------- 第 2b-2 步：候选按字面找、按章认行、往后接着核、id 沿用


def _candidate_lines(prompt: str) -> list[str]:
    return [line for line in prompt.splitlines() if _OPEN_LINE.match(line)]


def _rewrite(package: Path, chapter_id: str, text: str, **index: Any) -> None:
    """改一章的正文、照新正文重做它的索引（同作者改完、索引器重做了那一章）。"""
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(package), chapter_id, text)
    _index(package, chapter_id, text=text, **index)


def test_a_thread_opened_in_three_is_found_by_chapter_three_hundred_after_400_others(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 301)]
    package = _book(tmp_path, ids)
    _index(package, "c1")
    _index(package, "c2")
    _index(package, "c3", opened=[("玉佩是谁留下的", 2)])
    # 第 4–299 章一共埋下 400 件别的事，都不回收（前 104 章各两件，后面各一件）。
    others = iter(range(1, 401))
    for number in range(4, 300):
        _index(package, f"c{number}", opened=[(f"第{next(others)}号库房的账本少了一页", 1) for _ in range(2 if number < 108 else 1)])
    assert next(others, None) is None
    _index(package, "c300", resolved=[("玉佩是谁留下的", 4)])
    _drain(Organizer(package, clock=_Clock()), limit=1000)

    assert _threads(package, 299)["open_count"] == 401
    done = _threads(package, 300, recent=5)["recently_resolved"]
    assert [(one["id"], one["text"], one["opened"]["number"], one["resolved"]["number"], one["resolved"]["paragraph_no"]) for one in done] == [
        ("t1", "玉佩是谁留下的", 3, 300, 4)]
    # 第 300 章那一次的候选只有它：埋得最早，字面一样；那 400 件和这一句一个二元组都不共有，没列。
    asked = model.ledger_prompts[model.chapters().index(300)]
    assert _candidate_lines(asked) == ["- [t1] 玉佩是谁留下的（第 3 章第 2 段埋下）"]


def test_rewording_chapter_ten_asks_only_chapter_ten_and_later_resolutions_keep_their_ids(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 31)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c10", opened=[("林照的玉佩是谁给的", 2)])
    _index(package, "c12", opened=[("南市的火是谁放的", 1)])
    _index(package, "c20", resolved=[("林照的玉佩是谁给的", 3)])
    _index(package, "c25", resolved=[("南市的火是谁放的", 2)], opened=[("火班里有人通风报信", 4)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    before = _threads(package, recent=10)
    assert [(one["text"], one["resolved"]["number"]) for one in before["recently_resolved"]] == [("林照的玉佩是谁给的", 20), ("南市的火是谁放的", 25)]

    # 第 10 章正文改了、索引重做：埋下的还是那件事，换了说法（字面只有 0.4 像）。第 2b-3 步起是模型认：重记那一次列着「这一章原来记下的」，
    # 模型填 same_as 指向原来那件，才沿用。
    _rewrite(package, "c10", _text("c10") + "\n改过以后多出来的一段。", opened=[("那块玉佩到底是谁送给林照的", 2)])
    model.script[10] = lambda ids: {"opened": [{"text": "那块玉佩到底是谁送给林照的", "paragraph": 2, "same_as": ids.get("林照的玉佩是谁给的", "")}],
                                    "resolved": []}
    model.ledger_prompts.clear()
    _drain(worker, clock)
    assert model.chapters() == [10]
    after = _threads(package, recent=10)
    assert after["recently_resolved"] == before["recently_resolved"]
    assert after["open"] == before["open"]
    assert _threads(package, 10)["open"][0]["text"] == "林照的玉佩是谁给的"  # 沿用原来那一句


def test_a_reworded_thread_keeps_its_id_when_the_model_says_same_as(tmp_path: Path, model: _Index) -> None:
    """换了说法、字面只有 0.19 像：重记那一次把这一章原来记下的那件列给模型，模型填 same_as 指它，就沿用 id 和原来那一句，只问这一章。
    第一次记这一章时没有那一段。"""
    _settings()
    ids = [f"c{number}" for number in range(1, 31)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c10", opened=[("沈砚没拆的那封信是谁写的", 2)])
    # 第 20 章回收它，自己也埋一件（候选一变就得问模型，调用数看得出来）。
    _index(package, "c20", resolved=[("沈砚没拆的那封信是谁写的", 3)], opened=[("火班里有人通风报信", 1)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    assert model.chapters() == [10, 20]
    assert all(_PREVIOUS_HEAD not in prompt for prompt in model.ledger_prompts)  # 第一次记：没有「原来记下的」
    before = _threads(package, recent=10)
    (done,) = before["recently_resolved"]
    assert (done["id"], done["resolved"]["number"]) == ("t1", 20)

    _rewrite(package, "c10", _text("c10") + "\n改过以后多出来的一段。", opened=[("那封没拆开的信出自谁手", 2)])
    model.script[10] = lambda ids: {"opened": [{"text": "那封没拆开的信出自谁手", "paragraph": 2, "same_as": ids.get("沈砚没拆的那封信是谁写的", "")}],
                                    "resolved": []}
    model.ledger_prompts.clear()
    model.schemas.clear()
    _drain(worker, clock)
    assert model.chapters() == [10]
    assert _threads(package, recent=10) == before
    assert _threads(package, 10)["open"][0]["text"] == "沈砚没拆的那封信是谁写的"
    (asked,) = model.ledger_prompts
    assert f"{_PREVIOUS_HEAD}" in asked and "- [t1] 沈砚没拆的那封信是谁写的（第 2 段）" in asked
    # same_as 的枚举加上原来那几件；回收的枚举只有候选（这一章前面没有开着的，没有候选，也就没有枚举）。
    schema = json.dumps(model.schemas[-1], ensure_ascii=False)
    assert '"enum": ["", "t1"]' in schema and '"enum": ["t1"]' not in schema


def test_two_new_lines_pointing_at_the_same_old_thread_keep_only_the_first(tmp_path: Path, model: _Index) -> None:
    """重记一章，模型回两条不同说法、same_as 都填同一件原来的：只沿用头一条（id 不变、段号是头一条的），第二条当这一章自己说重复了，不另记
    （`reuse` 一件只沿用一次；2b-3 报告七节第 3 条）。两条段号不一样，第二条要是也沿用了，那件的段号会被改成它的。"""
    _settings()
    ids = [f"c{number}" for number in range(1, 21)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c10", opened=[("沈砚没拆的那封信是谁写的", 2)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    (before,) = _threads(package)["open"]
    assert (before["id"], before["opened"]["paragraph_no"]) == ("t1", 2)

    _index(package, "c10", opened=[("那封没拆开的信出自谁手", 3), ("那封信到底是谁写的", 4)])
    model.script[10] = lambda ids: {"opened": [
        {"text": "那封没拆开的信出自谁手", "paragraph": 3, "same_as": ids.get("沈砚没拆的那封信是谁写的", "")},
        {"text": "那封信到底是谁写的", "paragraph": 4, "same_as": ids.get("沈砚没拆的那封信是谁写的", "")},
    ], "resolved": []}
    model.ledger_prompts.clear()
    _drain(worker, clock)
    assert model.chapters() == [10]
    (after,) = _threads(package)["open"]
    assert (after["id"], after["text"]) == ("t1", "沈砚没拆的那封信是谁写的")
    assert after["opened"]["paragraph_no"] == 3  # 头一条的段号
    assert [one.id for one in organizer_store.read_ledger(package).threads] == [1]  # 第二条没另记


def test_an_unrelated_thread_in_the_same_paragraph_is_new_and_the_old_one_is_gone(tmp_path: Path, model: _Index) -> None:
    """原来那件删了、同一段新写了不相干的一件：模型不填 same_as，就是新的一件；原来那件不在了，回收它的那一章重问，不再算回收它。"""
    _settings()
    ids = [f"c{number}" for number in range(1, 31)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c10", opened=[("那封信是谁写的", 2)])
    _index(package, "c20", resolved=[("那封信是谁写的", 3)], opened=[("火班里有人通风报信", 1)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    assert [one["text"] for one in _threads(package, recent=5)["recently_resolved"]] == ["那封信是谁写的"]

    _index(package, "c10", opened=[("南市的火是谁放的", 2)])
    model.ledger_prompts.clear()
    _drain(worker, clock)
    assert model.chapters() == [10, 20]
    assert "- [t1] 那封信是谁写的（第 2 段）" in model.ledger_prompts[0]  # 原来那件列给了模型，模型没认
    result = _threads(package, recent=5)
    assert result["recently_resolved"] == [] and _open_texts(result) == ["南市的火是谁放的", "火班里有人通风报信"]
    assert "t1" not in {one["id"] for one in result["open"]}
    assert "开着的事里，和这一章索引里说的字面像的：（没有）" in model.ledger_prompts[1]


def test_adding_a_thread_in_chapter_ten_asks_ten_and_only_the_chapters_that_list_it(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 51)]
    package = _book(tmp_path, ids)
    for number, chapter_id in enumerate(ids, start=1):
        _index(package, chapter_id, opened=[(f"第{number}章的门房说了谎", 1)])
    _index(package, "c10", opened=[("沈砚没拆的那封信", 2)])
    _index(package, "c15", opened=[("青绫纸铺子的掌柜不见了", 1)])
    _index(package, "c40", resolved=[("青绫纸原来是城南铺子买的", 3)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    before = {one["id"]: one["text"] for one in _threads(package)["open"]}

    # 第 10 章新埋一件、从没回收：字面像它的只有第 15 章埋下的、第 40 章回收的那两句。
    _index(package, "c10", opened=[("沈砚没拆的那封信", 2), ("青绫纸是从哪家铺子买的", 4)])
    model.ledger_prompts.clear()
    _drain(worker, clock)
    assert model.chapters() == [10, 15, 40]
    after = {one["id"]: one["text"] for one in _threads(package)["open"]}
    (added,) = set(after) - set(before)
    assert after[added] == "青绫纸是从哪家铺子买的" and {ident: after[ident] for ident in before} == before
    assert f"[{added}] 青绫纸是从哪家铺子买的" in model.ledger_prompts[2]


def test_removing_a_thread_that_chapter_two_hundred_resolves_rerecords_two_hundred(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 201)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    _index(package, "c10", opened=[("那封信是谁写的", 2), ("门房知道些什么", 3)])
    _index(package, "c200", resolved=[("那封信是谁写的", 4)], opened=[("新来的门房是谁派的", 1)])
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock, limit=400)
    assert [one["text"] for one in _threads(package, recent=5)["recently_resolved"]] == ["那封信是谁写的"]

    # 第 10 章拿掉那一件：第 200 章的候选少了它，重记；那一句不再算回收它。
    _index(package, "c10", opened=[("门房知道些什么", 3)])
    model.ledger_prompts.clear()
    _drain(worker, clock, limit=400)
    assert model.chapters() == [10, 200]
    result = _threads(package, recent=5)
    assert result["recently_resolved"] == [] and _open_texts(result) == ["门房知道些什么", "新来的门房是谁派的"]
    # 「门房知道些什么」和第 200 章那两句都只共有一个二元组（不到 SIMILAR_MIN）：这一次一件候选都没有。
    assert "开着的事里，和这一章索引里说的字面像的：（没有）" in model.ledger_prompts[1]


def test_an_old_format_ledger_is_dropped_and_recorded_again(tmp_path: Path, model: _Index) -> None:
    """2b 那一版的账（按 seq 认的 `thread_ledger` / `thread`）：库里有 `thread_ledger` 这张表就整个丢掉，连同账那一路的出错，从头重记。"""
    import sqlite3

    _settings()
    package = _book(tmp_path, ["c1"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    path = organizer_store.path_of(package)
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE thread_ledger (seq INTEGER PRIMARY KEY, chapter_id TEXT NOT NULL, input_key TEXT NOT NULL, recorded_at TEXT,"
                     " model TEXT)")
        conn.execute("CREATE TABLE thread (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, opened_seq INTEGER NOT NULL,"
                     " opened_chapter_id TEXT NOT NULL, opened_paragraph INTEGER NOT NULL, resolved_seq INTEGER, resolved_chapter_id TEXT,"
                     " resolved_paragraph INTEGER)")
        conn.execute("INSERT INTO thread_ledger VALUES (0, 'c1', 'old', 't', 'a:tidy')")
        conn.execute("INSERT INTO thread(text, opened_seq, opened_chapter_id, opened_paragraph) VALUES ('旧账上的事', 0, 'c1', 1)")
        conn.execute("INSERT INTO meta VALUES ('ledger_key', '0:c1:old'), ('ledger_error', 'bad_output')")
    conn.close()
    assert organizer_store.read_ledger(package) == organizer_store.EMPTY_LEDGER
    assert organizer_store.ledger_failure(package) == organizer_store.NO_FAILURE
    with sqlite3.connect(path) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    conn.close()
    assert not {"thread_ledger", "thread"} & tables and {"ledger_entry", "ledger_thread", "ledger_resolution"} <= tables
    _drain(Organizer(package, clock=_Clock()))
    assert _open_texts(_threads(package)) == ["那封信是谁写的"] and model.chapters() == [1]


def test_the_same_thread_said_twice_is_one_thread(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1", "c2", "c3"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    _index(package, "c2", opened=[("信到底是谁写的", 1), ("玉佩丢了", 3)])
    _index(package, "c3", opened=[("那封信是谁写的。", 4)])
    # 第 2 章：模型说头一条和开着的「那封信是谁写的」是同一件；「玉佩丢了」这一章自己说了两遍。
    model.script[2] = lambda ids: {"opened": [
        {"text": "信到底是谁写的", "paragraph": 1, "same_as": ids["那封信是谁写的"]},
        {"text": "玉佩丢了", "paragraph": 3},
        {"text": " 玉佩丢了 ", "paragraph": 4},
    ], "resolved": []}
    _drain(Organizer(package, clock=_Clock()))
    result = _threads(package)
    assert _open_texts(result) == ["那封信是谁写的", "玉佩丢了"]
    assert [one["opened"]["number"] for one in result["open"]] == [1, 2]
    # 交给模型的枚举：这一次的候选（`json_schema_extra`，只是提示）。第 3 章那一句只和 t1 字面像，「玉佩丢了」（t2）不在里面。
    schema = json.dumps(model.schemas[-1], ensure_ascii=False)
    assert '"enum": ["t1"]' in schema and '"enum": ["", "t1"]' in schema


def test_unknown_ids_and_out_of_range_paragraphs_are_dropped(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1", "c2"])
    _index(package, "c1", opened=[("门房知道些什么", 1)])
    _index(package, "c2", opened=[("新的事", 2)], resolved=[("门房知道些什么", 2)])
    model.script[2] = lambda ids: {"resolved": [{"id": "t99", "paragraph": 2}, {"id": ids["门房知道些什么"], "paragraph": 99}],
                                   "opened": [{"text": "越界的段号", "paragraph": 0}, {"text": "新的事", "paragraph": 2}]}
    _drain(Organizer(package, clock=_Clock()))
    assert _open_texts(_threads(package)) == ["门房知道些什么", "新的事"]


def test_without_an_index_model_nothing_is_recorded_or_summarized(tmp_path: Path, model: _Index) -> None:
    _settings(index_model=False)
    package = _book(tmp_path, ["c1", "c2"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    _index(package, "c2")
    assert not _step(Organizer(package, clock=_Clock()))
    assert model.ledger_prompts == [] and model.segment_prompts == []
    assert organizer_store.read_ledger(package) == organizer_store.EMPTY_LEDGER and organizer_store.read_segments(package) == {}
    result = _threads(package)
    assert result["recorded_through"] is None and result["open"] == [] and "还没指定索引模型" in result["index_note"]
    assert "还没指定索引模型" in agent_module.read_book_map_tool(_ctx(package))["index_note"]


def test_ledger_failures_back_off_stop_after_three_and_go_on_when_that_index_changes(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1", "c2"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    _index(package, "c2", opened=[("玉佩丢了", 1)])
    # 段摘要先做（一段），不出错；之后记账那两次照规矩出错。
    model.errors = [None, *[ModelHTTPError(status_code=503, model_name="tidy", body="busy")] * 3]
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    assert _step(worker) and model.segment_prompts
    assert _step(worker) and worker.retry_in() == int(organizer.BACKOFF_FIRST_SECONDS)
    assert not _step(worker)  # 退避中
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert len(model.ledger_prompts) == organizer.MAX_ATTEMPTS
    status = TestClient(create_app(package)).get("/organizer/status").json()["threads"]
    assert status["stoppedAt"]["reason"] == "failed" and status["lastError"]["code"] == "provider_unavailable"
    assert status["lastError"]["attempts"] == organizer.MAX_ATTEMPTS
    # 给界面摆的那一句人话，格名同章索引那一格（第 2b-2 步），句子是账自己的（第 2b-3 步）。
    assert status["lastError"]["message"] == organizer.ledger_error_sentence("provider_unavailable")
    assert "记账" in status["lastError"]["message"]
    # 那一章的索引变了：接着来，成了就把错清掉。
    _index(package, "c1", opened=[("那封信是谁写的，改过", 2)])
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    status = TestClient(create_app(package)).get("/organizer/status").json()["threads"]
    assert status["progress"] == "账记到第 2 章" and status["lastError"] is None


def test_ledger_and_map_errors_speak_of_recording_and_the_map(tmp_path: Path, model: _Index) -> None:
    """账、地图出错各用自己的一句（第 2b-3 步）：说「记账」「做地图」，不借章索引那一份（那一份的「认不出的错」是「索引这一章时出错了」）。"""
    for table, word in ((organizer.LEDGER_ERROR_SENTENCES, "账"), (organizer.MAP_ERROR_SENTENCES, "地图")):
        assert set(table) == set(organizer.ERROR_SENTENCES)
        for code, sentence in table.items():
            assert word in sentence and "索引这一章" not in sentence and sentence != organizer.ERROR_SENTENCES[code]
    # 真走一遍地图那一路：段摘要连错三次（不再试它），认不出的错。
    _settings()
    package = _book(tmp_path, ["c1"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    model.errors.extend([RuntimeError("段摘要那边炸了")] * organizer.MAX_ATTEMPTS)
    clock = _Clock()
    _drain(Organizer(package, clock=clock), clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    (segment,) = TestClient(create_app(package)).get("/organizer/map").json()["segments"]
    assert segment["error"]["code"] == "unknown" and segment["error"]["attempts"] == organizer.MAX_ATTEMPTS
    assert segment["error"]["message"] == organizer.MAP_ERROR_SENTENCES["unknown"]


def test_the_ledger_cell_says_recording_failed_not_indexing(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    model.errors.extend([None, RuntimeError("记账那边炸了")])  # 段摘要成了，记账那一次认不出的错
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    assert _step(worker) and _step(worker)
    status = TestClient(create_app(package)).get("/organizer/status").json()["threads"]
    assert status["lastError"]["code"] == "unknown"
    assert status["lastError"]["message"] == organizer.LEDGER_ERROR_SENTENCES["unknown"]
    assert "索引这一章" not in status["lastError"]["message"]


def test_a_rejected_key_while_recording_stops_everything(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1"])
    _index(package, "c1", opened=[("那封信是谁写的", 2)])
    model.errors = [None, ModelHTTPError(status_code=401, model_name="tidy", body="bad key")]
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert worker.blocked is not None and worker.blocked["code"] == "provider_auth"
    assert len(model.ledger_prompts) == 1


def test_a_ledger_failure_logs_no_index_text(tmp_path: Path, model: _Index, caplog: pytest.LogCaptureFixture) -> None:
    """出错那一行日志只到类型、状态码、出在哪；错误文字（可能引着交给模型的那一份）不进日志（`logging-guidelines.md`）。"""
    _settings()
    package = _book(tmp_path, ["c1"])
    _index(package, "c1", opened=[("沈砚没拆的那封信", 2)], summary="沈砚站在廊下")
    # 段摘要连错三次（不再试它），再轮到记账错一次。
    model.errors.extend([RuntimeError("上游说：沈砚站在廊下")] * organizer.MAX_ATTEMPTS)
    model.errors.append(RuntimeError("上游说：沈砚没拆的那封信"))
    clock = _Clock()
    with caplog.at_level(logging.DEBUG):
        _drain(Organizer(package, clock=clock), clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert "map segment=-:0 failed" in caplog.text and "ledger chapter=c1 failed" in caplog.text
    assert "error=RuntimeError" in caplog.text
    for fragment in ("沈砚", "廊下", "那封信"):
        assert fragment not in caplog.text


# ---------------------------------------------------------------- 段和地图


def _fake_book(volume_of: Sequence[str | None], empty: Sequence[int] = ()) -> tuple[list[Any], dict[str, tuple[str | None, str | None]]]:
    """不建书，只拼 `segments` 要的：第 n 章（1 起）在 `volume_of[n-1]` 那一卷（`None` 是没分卷）；`empty` 里的章号是空章。"""
    book = [chapter_text(f"c{number}", f"第{number}章", "" if number in empty else f"第{number}章的正文。")
            for number in range(1, len(volume_of) + 1)]
    return book, {f"c{number}": (volume, f"卷{volume}" if volume else None) for number, volume in enumerate(volume_of, start=1)}


def _spans(found: Sequence[book_map.Segment]) -> list[tuple[str | None, int, int, int]]:
    return [(segment.volume_id, segment.first, segment.last, len(segment.chapters)) for segment in found]


def test_segments_follow_volumes_or_ten_chapters_and_a_35_chapter_volume_is_cut_10_10_10_5() -> None:
    # 有卷：两卷各一段（12 章、30 章都不超过上限）。
    book, volumes = _fake_book(["v1"] * 12 + ["v2"] * 30)
    assert _spans(book_map.segments(book, volumes)) == [("v1", 1, 12, 12), ("v2", 13, 42, 30)]
    assert [segment.id for segment in book_map.segments(book, volumes)] == ["v1:all", "v2:all"]
    # 没分卷：从头每 10 章一段，最后一段是剩下的。
    book, volumes = _fake_book([None] * 25)
    assert _spans(book_map.segments(book, volumes)) == [(None, 1, 10, 10), (None, 11, 20, 10), (None, 21, 25, 5)]
    # 一卷 35 章：10、10、10、5；它后面那一卷照旧整卷一段。
    book, volumes = _fake_book(["v1"] * 35 + ["v2"] * 3)
    found = book_map.segments(book, volumes)
    assert _spans(found) == [("v1", 1, 10, 10), ("v1", 11, 20, 10), ("v1", 21, 30, 10), ("v1", 31, 35, 5), ("v2", 36, 38, 3)]
    assert [segment.label for segment in found][-2:] == ["第 31–35 章 · 卷v1", "第 36–38 章 · 卷v2"]
    # 只数有正文的章，章号照书序（空章也算号）：第 3 章是空章，第一段到第 11 章。
    book, volumes = _fake_book([None] * 12, empty=[3])
    assert _spans(book_map.segments(book, volumes)) == [(None, 1, 11, 10), (None, 12, 12, 1)]


def test_one_changed_chapter_summary_only_makes_its_own_segment_stale(tmp_path: Path, model: _Index) -> None:
    _settings()
    ids = [f"c{number}" for number in range(1, 26)]
    package = _book(tmp_path, ids)
    for chapter_id in ids:
        _index(package, chapter_id)
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    _drain(worker, clock)
    assert len(model.segment_prompts) == 3
    assert "第 11 章「第11章」：c11的章摘要" in model.segment_prompts[1]
    client = TestClient(create_app(package))
    assert [one["state"] for one in client.get("/organizer/map").json()["segments"]] == ["done", "done", "done"]

    _index(package, "c14", summary="c14改过的章摘要")
    shown = client.get("/organizer/map").json()["segments"]
    assert [one["state"] for one in shown] == ["done", "stale", "done"]
    assert shown[1]["summary"] == "第 11–20 章 · 没分卷的摘要"  # 过期的照旧给上一版
    model.segment_prompts.clear()
    _drain(worker, clock)
    assert len(model.segment_prompts) == 1 and "c14改过的章摘要" in model.segment_prompts[0]
    assert [one["state"] for one in client.get("/organizer/map").json()["segments"]] == ["done", "done", "done"]


def _rows(found: Sequence[book_map.Segment], digests: dict[str, Any], summary: Callable[[int], str]) -> dict[str, SegmentRow]:
    return {segment.id: SegmentRow(segment_id=segment.id, input_key=book_map.input_key(segment, digests), summary=summary(segment.number),
                                   model="a:tidy", built_at="t", error=None, error_detail=None, error_key=None, error_at=None, attempts=0)
            for segment in found}


def _digests_for(book: Sequence[Any]) -> dict[str, Any]:
    return {chapter.id: organizer_store.Digest(chapter_id=chapter.id, text_hash=chapter.hash, paragraph_count=1, summary="摘要")
            for chapter in book}


def test_the_map_never_exceeds_its_limit_long_segments_give_way_first() -> None:
    book, volumes = _fake_book([None] * 600)
    found = book_map.segments(book, volumes)
    digests = _digests_for(book)
    # 60 段，第 1 段很短，别的都 300 字：整份超过 6000，长的截到同一个长度，短的一个字不少。
    made = book_map.book_map(found, _rows(found, digests, lambda number: "短" if number == 1 else "长" * 300), digests)
    assert made["total_chars"] <= book_map.MAP_MAX_CHARS and made["total_chars"] == len(made["text"])
    assert made["entries"][0]["summary"] == "短" and made["entries"][0]["cut"] is False
    cut = [entry["summary"] for entry in made["entries"][1:]]
    assert all(entry["cut"] for entry in made["entries"][1:]) and len({len(one) for one in cut}) == 1
    assert cut[0].endswith("…") and len(cut[0]) == made["cap"]
    # 截长取放得下的最大那个：再长一个字就超了。
    assert made["total_chars"] + len(cut) > book_map.MAP_MAX_CHARS
    # 不超就不截。
    small = book_map.book_map(found[:5], _rows(found[:5], digests, lambda _number: "长" * 150), digests)
    assert small["cap"] is None and not any(entry["cut"] for entry in small["entries"])
    # 几千章：连标签都放不下，从后往前整段省掉，说一句。
    book, volumes = _fake_book([None] * 6000)
    found = book_map.segments(book, volumes)
    digests = _digests_for(book)
    huge = book_map.book_map(found, _rows(found, digests, lambda _number: "长" * 150), digests)
    assert huge["total_chars"] <= book_map.MAP_MAX_CHARS and huge["omitted"] > 0
    assert huge["text"].endswith(f"（后面还有 {huge['omitted']} 段，地图放不下）")


def test_tool_paragraph_and_chapter_numbers_read_back_through_read_chapter(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1", "c2", "c3", "c4"], empty=["c2"])
    _index(package, "c1", opened=[("c1 第 4 段埋下的事", 4)])
    _index(package, "c3", resolved=[("c1 第 4 段埋下的事", 3)])
    _index(package, "c4")
    _drain(Organizer(package, clock=_Clock()))
    ctx = _ctx(package)
    result = agent_module.read_open_threads_tool(ctx, None, 3)
    (done,) = result["recently_resolved"]
    for place, expected in ((done["opened"], "c1 第 4 段"), (done["resolved"], "c3 第 3 段")):
        read = asyncio.run(agent_module.read_chapter_tool(ctx, place["chapter_id"], paragraph_start=place["read_from"],
                                                          paragraph_end=place["read_to"]))
        (paragraph,) = read["paragraphs"]
        assert paragraph.startswith(f"[{place['read_to']}] {expected}")
    # 地图的章号就是 read_chapter_index 的章号（空章也算号）。
    (segment,) = agent_module.read_book_map_tool(ctx)["segments"]
    assert (segment["from_chapter"], segment["to_chapter"], segment["chapter_count"]) == (1, 4, 3)
    index = agent_module.read_chapter_index_tool(ctx, segment["from_chapter"], segment["to_chapter"])
    assert [(one["number"], one["chapter_id"]) for one in index["chapters"]] == [(1, "c1"), (2, "c2"), (3, "c3"), (4, "c4")]


def test_both_tools_are_read_tools_given_under_the_global_lock(tmp_path: Path) -> None:
    _settings(index_model=False)
    package = _book(tmp_path, ["c1"])
    tools = agent_module._get_agent()._function_toolset.tools
    for name in ("read_book_map", "read_open_threads"):
        assert (tools[name].metadata or {}).get(agent_module.GLOBAL_LOCK_OK_KEY) is True
        assert name in agent_module.READ_BUDGET_TOOLS
    ctx = _ctx(package, global_lock=True)
    assert "segments" in agent_module.read_book_map_tool(ctx)
    assert "open" in agent_module.read_open_threads_tool(ctx, None, None)
    assert ctx.deps.read_chars > 0 and [one["name"] for one in ctx.deps.tool_calls] == ["read_book_map", "read_open_threads"]
    assert agent_module.read_open_threads_tool(ctx, 0, None)["error"] == "invalid_target"
    for name in ("read_book_map", "read_open_threads"):
        description = tools[name].description or ""
        assert "派生" in description and "read_chapter" in description
    assert "期待卡" in (tools["read_open_threads"].description or "")


# ---------------------------------------------------------------- 接口


def test_threads_and_map_routes_shapes(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _book(tmp_path, ["c1", "c2", "c3", "c4"], volumes={"v1": ["c1", "c2"]})
    _index(package, "c1", opened=[("那封信是谁写的", 2), ("玉佩丢了", 3)])
    _index(package, "c2", resolved=[("玉佩丢了", 1)])
    _index(package, "c3", opened=[("门房知道些什么", 4)])
    _index(package, "c4")
    _drain(Organizer(package, clock=_Clock()))
    client = TestClient(create_app(package))

    page = client.get("/organizer/threads").json()
    assert page == {
        "recordedThrough": {"chapterNumber": 4, "chapterId": "c4", "title": "第4章"},
        "stoppedAt": None,
        "progress": "账记到第 4 章",
        "asOf": {"chapterNumber": 4, "chapterId": "c4", "title": "第4章"},
        "status": "open", "openCount": 2, "resolvedCount": 1, "total": 2, "offset": 0, "limit": 50,
        "threads": [
            {"id": "t1", "text": "那封信是谁写的", "state": "open",
             "opened": {"chapterNumber": 1, "chapterId": "c1", "title": "第1章", "paragraphNo": 2}, "resolved": None},
            {"id": "t3", "text": "门房知道些什么", "state": "open",
             "opened": {"chapterNumber": 3, "chapterId": "c3", "title": "第3章", "paragraphNo": 4}, "resolved": None},
        ],
    }
    everything = client.get("/organizer/threads", params={"status": "all"}).json()
    assert [(one["id"], one["state"]) for one in everything["threads"]] == [("t1", "open"), ("t2", "resolved"), ("t3", "open")]
    assert everything["threads"][1]["resolved"] == {"chapterNumber": 2, "chapterId": "c2", "title": "第2章", "paragraphNo": 1}
    resolved = client.get("/organizer/threads", params={"status": "resolved"}).json()
    assert [one["id"] for one in resolved["threads"]] == ["t2"]
    # before：到第几章为止（含）。到第 1 章为止，玉佩还开着、门房的事还没埋。
    early = client.get("/organizer/threads", params={"before": 1}).json()
    assert [one["id"] for one in early["threads"]] == ["t1", "t2"] and early["asOf"]["chapterNumber"] == 1
    paged = client.get("/organizer/threads", params={"status": "all", "offset": 1, "limit": 1}).json()
    assert [one["id"] for one in paged["threads"]] == ["t2"] and paged["total"] == 3
    for bad in ({"status": "closed"}, {"before": 0}, {"limit": 0}, {"offset": -1}):
        assert client.get("/organizer/threads", params=bad).status_code == 422

    shown = client.get("/organizer/map").json()
    segments = shown.pop("segments")
    assert shown == {"done": 2, "stale": 0, "pending": 0, "total": 2, "omitted": 0,
                     "totalChars": len("第 1–2 章 · 卷v1：第 1–2 章 · 卷v1的摘要\n第 3–4 章 · 没分卷：第 3–4 章 · 没分卷的摘要"),
                     "maxChars": book_map.MAP_MAX_CHARS, "progress": "地图做了 2 / 2 段"}
    built_at = segments[0].pop("builtAt")
    assert built_at and segments[1].pop("builtAt")
    assert segments == [
        {"id": "v1:all", "number": 1, "volumeId": "v1", "volumeTitle": "卷v1", "fromChapter": 1, "toChapter": 2, "chapterCount": 2,
         "state": "done", "summary": "第 1–2 章 · 卷v1的摘要", "cut": False, "error": None},
        {"id": "-:0", "number": 2, "volumeId": None, "volumeTitle": None, "fromChapter": 3, "toChapter": 4, "chapterCount": 2,
         "state": "done", "summary": "第 3–4 章 · 没分卷的摘要", "cut": False, "error": None},
    ]
    status = client.get("/organizer/status").json()
    assert status["threads"] == {"through": {"chapterNumber": 4, "chapterId": "c4", "title": "第4章"}, "stoppedAt": None,
                                 "open": 2, "resolved": 1, "progress": "账记到第 4 章", "lastError": None}
    assert status["map"] == {"done": 2, "stale": 0, "pending": 0, "total": 2, "progress": "地图做了 2 / 2 段"}
