"""名字索引（作者 10-26 定 0–3 都做，第 2a 步，单子 order-be-step2a-names）。

章索引直接写进派生库（`organizer_store.save_digest`，同 1a 的索引器存的那一份）；并叫法那一次换成 `FunctionModel`（换的是
`settings.build_model` 那一层，认哪个模型照真的走），由后台那一个（`Organizer.step`，时间注入）去问。
"""
from __future__ import annotations

import asyncio
import json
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
from backend import name_index, organizer, organizer_store
from backend import settings as settings_module
from backend.agent_tools import _addressable_paragraphs, without_marker
from backend.app import create_app
from backend.manuscript import save_chapter_text
from backend.organizer import Organizer, text_hash
from backend.settings import user_settings_path
from backend.storage import closed_after, connect, create_package, load_work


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


def _book(tmp_path: Path, texts: dict[str, str], cards: list[dict[str, Any]] | None = None) -> Path:
    package = tmp_path / "巡夜录.navelstar"
    create_package(package, {
        "title": "巡夜录", "volumes": [],
        "chapters": [{"id": chapter_id, "volumeId": None, "position": index, "title": f"第{index + 1}回", "text": text}
                     for index, (chapter_id, text) in enumerate(texts.items())],
        "concepts": [{"description": "", **card} for card in cards or []],
    })
    return package


def _index(package: Path, chapter_id: str, text: str, names: list[tuple[str, str]]) -> None:
    """照现在的正文存一份章索引（对得上，后台那一个不会再去索引这一章），名字是 `[(名字, 种类)]`。"""
    organizer_store.save_digest(
        package, chapter_id, text_hash=text_hash(text), paragraph_count=len(_addressable_paragraphs(text)),
        digest={"summary": "摘要", "key_events": [], "names": [{"name": name, "kind": kind} for name, kind in names],
                "opened": [], "resolved": []},
        model="a:tidy", built_at="2026-10-26T00:00:00+00:00", at_epoch=organizer_store.epoch(package),
    )


class _Grouper:
    """假的索引模型（并叫法那一次）：回 `groups`；`errors` 依次抛；记下每次的输入。"""

    def __init__(self, groups: list[dict[str, Any]] | None = None) -> None:
        self.groups = groups or []
        self.prompts: list[str] = []
        self.errors: list[Exception] = []

    def __call__(self, messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        self.prompts.append("".join(str(part.content) for part in request.parts if isinstance(part, UserPromptPart)))
        if self.errors:
            raise self.errors.pop(0)
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args={"groups": self.groups})])


@pytest.fixture(autouse=True)
def no_map_or_ledger(monkeypatch: pytest.MonkeyPatch) -> None:
    """这一份测并叫法（2a）；第 2b 步起空闲了还会做段摘要、记未回收事项账（`book_map`、`open_threads`），那两路的判据在
    `test_threads_map.py`。这里把它们关掉，不然只会回并叫法的假模型会被问到段摘要、记错退避，「都归过了不再问」那几步也对不上。"""
    async def off(*_args: Any, **_kwargs: Any) -> bool:
        return False

    monkeypatch.setattr(Organizer, "_map_step", off)
    monkeypatch.setattr(Organizer, "_ledger_step", off)


@pytest.fixture
def grouper(monkeypatch: pytest.MonkeyPatch) -> _Grouper:
    model = _Grouper()
    monkeypatch.setattr(settings_module, "build_model", lambda _provider, _name: FunctionModel(function=model))
    return model


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _step(worker: Organizer) -> bool:
    return asyncio.run(worker.step())


def _ctx(package: Path, **extra: Any) -> Any:
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package),
                                  thread_id="names-thread", round_id="names-round", **extra)
    return cast(Any, SimpleNamespace(deps=deps))


def _lookup(package: Path, name: str) -> dict[str, Any]:
    return agent_module.lookup_name_tool(_ctx(package), name)


# ---------------------------------------------------------------- 名字表


def test_card_names_stay_together_and_the_model_cannot_split_or_merge_cards(tmp_path: Path, grouper: _Grouper) -> None:
    _settings()
    texts = {"c1": "沈砚提着灯进了巡夜司。\n林照在廊下等他。", "c2": "沈大人把名册合上。\n小林递上一盏茶。\n老周在门口打盹。"}
    package = _book(tmp_path, texts, [
        {"id": "k1", "title": "沈砚", "type": "人物", "aliases": ["沈大人", "砚哥儿"]},
        {"id": "k2", "title": "林照", "type": "人物", "aliases": ["林姑娘"]},
    ])
    _index(package, "c1", texts["c1"], [("沈砚", "人物"), ("林照", "人物")])
    _index(package, "c2", texts["c2"], [("沈大人", "人物"), ("小林", "人物"), ("老周", "人物"), ("砚哥儿", "人物")])
    # 模型想把两张卡并成一个、把卡的别名拆出去单列、把「老周」挂到卡「沈砚」的一个叫法上。
    grouper.groups = [
        {"canonical": "林照", "names": ["林照", "沈砚", "小林"], "kind": "人物"},
        {"canonical": "沈大人", "names": ["沈大人"], "kind": "人物"},
        {"canonical": "老周", "names": ["老周", "砚哥儿"], "kind": "人物"},
    ]
    assert _step(Organizer(package, clock=_Clock()))
    # 送去问的只有没被卡占住的那两个；卡的名字不送。
    assert len(grouper.prompts) == 1
    batch = [line for line in grouper.prompts[0].splitlines() if line[:2] in ("1.", "2.", "3.")]
    assert [line.split("（")[0] for line in batch] == ["1. 小林", "2. 老周"]

    shen, lin = _lookup(package, "沈大人")["name"], _lookup(package, "林照")["name"]
    assert (shen["canonical"], shen["has_card"], shen["card_id"]) == ("沈砚", True, "k1")
    assert shen["aliases"][:3] == ["沈砚", "沈大人", "砚哥儿"]  # 卡的叫法一个都没被拆走
    assert "老周" in shen["aliases"]                          # 别的叫法可以挂到卡上
    assert (lin["canonical"], lin["aliases"]) == ("林照", ["林照", "林姑娘"])  # 两张卡没被并成一个
    small = _lookup(package, "小林")["name"]
    assert (small["canonical"], small["has_card"]) == ("小林", False)  # 那一组碰到两张卡，不并


def test_model_merged_aliases_count_the_occurrences_of_every_alias(tmp_path: Path, grouper: _Grouper) -> None:
    _settings()
    texts = {"c1": "沈砚提着灯进了巡夜司。\n门房没抬头。\n沈大人回头看了一眼。", "c2": "第二天沈大人来得很早。"}
    package = _book(tmp_path, texts)
    _index(package, "c1", texts["c1"], [("沈砚", "人物"), ("沈大人", "人物")])
    _index(package, "c2", texts["c2"], [("沈大人", "人物")])
    before = _lookup(package, "沈大人")
    assert (before["name"]["canonical"], before["count"]) == ("沈大人", 2)

    grouper.groups = [{"canonical": "沈砚", "names": ["沈砚", "沈大人"], "kind": "人物"}]
    assert _step(Organizer(package, clock=_Clock()))
    after = _lookup(package, "沈大人")
    assert after["name"]["canonical"] == "沈砚" and sorted(after["name"]["aliases"]) == ["沈大人", "沈砚"]
    assert after["count"] == 3 and after["chapter_count"] == 2
    assert [(one["number"], one["paragraph_no"]) for one in after["occurrences"]] == [(1, 1), (1, 3), (2, 1)]
    assert (after["first"]["number"], after["last"]["number"]) == (1, 2)
    assert _lookup(package, "沈砚")["name"]["id"] == after["name"]["id"]


def test_without_an_index_model_names_group_only_by_cards_and_spelling(tmp_path: Path, grouper: _Grouper) -> None:
    _settings(index_model=False)
    texts = {"c1": "沈砚进了巡夜司。\n沈大人回头。\n小林递茶。"}
    package = _book(tmp_path, texts, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": ["沈大人"]}])
    _index(package, "c1", texts["c1"], [("沈砚", "人物"), ("小林", "人物"), ("巡夜司", "其他")])
    assert not _step(Organizer(package, clock=_Clock()))
    assert grouper.prompts == []
    shen = _lookup(package, "沈大人")
    assert (shen["name"]["canonical"], shen["count"]) == ("沈砚", 2)
    assert _lookup(package, "小林")["name"]["canonical"] == "小林"
    assert organizer_store.read_grouping(package) == {}


def test_single_character_aliases_do_not_count_two_character_ones_do(tmp_path: Path) -> None:
    _settings(index_model=False)
    texts = {"c1": "砚把灯放下。\n沈砚抬头。\n小月亮挂在檐角。"}
    package = _book(tmp_path, texts, [
        {"id": "k1", "title": "沈砚", "type": "人物", "aliases": ["砚"]},
        {"id": "k2", "title": "小月", "type": "人物", "aliases": []},
    ])
    shen = _lookup(package, "砚")
    assert shen["name"]["canonical"] == "沈砚"
    assert [one["paragraph_no"] for one in shen["occurrences"]] == [2]  # 只有一个字「砚」的那一段不算
    # 两个字的照算：「小月」在「小月亮」里也算一次（误命中，报告里写明）。
    assert [one["paragraph_no"] for one in _lookup(package, "小月")["occurrences"]] == [3]


# ---------------------------------------------------------------- 出现位置只重算变了的


def test_editing_a_chapter_rescans_only_that_chapter_and_a_new_alias_scans_only_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _settings(index_model=False)
    texts = {f"c{n}": f"第{n}回里沈砚出了门。\n林照没有来。" for n in range(1, 9)}
    package = _book(tmp_path, texts, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": []}])
    scanned: list[tuple[str, tuple[str, ...]]] = []
    real = name_index.Matcher.scan

    def counting(self: name_index.Matcher, chapter: Any) -> list[tuple[str, int]]:
        scanned.append((chapter.id, tuple(sorted(alias for group in self.by_first.values() for alias in group))))
        return real(self, chapter)

    monkeypatch.setattr(name_index.Matcher, "scan", counting)
    first = name_index.update(package)
    assert sorted(first.rescanned_chapters) == sorted(texts) and len(scanned) == 8
    scanned.clear()
    assert name_index.update(package).rescanned_chapters == [] and scanned == []  # 什么都没变：一章都不扫

    save_chapter_text(str(package), "c4", "第4回改过了，沈砚没出门。")
    again = name_index.update(package)
    assert again.rescanned_chapters == ["c4"]
    assert scanned == [("c4", ("沈砚",))]
    assert [one["number"] for one in _lookup(package, "沈砚")["occurrences"]] == list(range(1, 9))

    # 多了一张卡（一个新叫法）：别的章只拿这一个新叫法扫，不重扫「沈砚」。
    scanned.clear()
    with closed_after(connect(package)) as conn:
        conn.execute("INSERT INTO concept(id, title, type, description, aliases_json) VALUES ('k2', '林照', '人物', '', '[]')")
    added = name_index.update(package)
    assert added.rescanned_chapters == [] and added.new_aliases == ["林照"]
    assert {aliases for _, aliases in scanned} == {("林照",)} and len(scanned) == 8
    assert _lookup(package, "林照")["count"] == 7  # 第 4 回改过以后没有林照


# ---------------------------------------------------------------- lookup_name


def test_lookup_paragraph_numbers_read_back_the_same_paragraph_through_read_chapter(tmp_path: Path) -> None:
    _settings(index_model=False)
    texts = {"c1": "雨落到第三更才停。\n沈砚站在廊下，手里那封未拆的信已经被潮气浸透一角。\n\n门房说沈大人该回去了。",
             "c2": "第二天。\n沈砚把信放进袖子里，又拿出来看了一眼，最后还是没有拆开它，转身走进了雨里，"
                   "雨下得很大，巷子里一个人都没有，只有巡夜司门口那盏灯还亮着，照着湿透的石阶。"}
    package = _book(tmp_path, texts, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": ["沈大人"]}])
    ctx = _ctx(package)
    result = agent_module.lookup_name_tool(ctx, "沈砚")
    assert [(one["number"], one["paragraph_no"], one["read_from"], one["read_to"]) for one in result["occurrences"]] == [
        (1, 2, 1, 2), (1, 3, 2, 3), (2, 2, 1, 2),
    ]
    for one in result["occurrences"]:
        read = asyncio.run(agent_module.read_chapter_tool(ctx, one["chapter_id"], paragraph_start=one["read_from"],
                                                          paragraph_end=one["read_to"]))
        (marked,) = read["paragraphs"]
        assert marked.startswith(f"[{one['read_to']}] ")
        paragraph = without_marker(marked)
        assert paragraph[:name_index.EXCERPT_LENGTH] == one["excerpt"]
        assert any(alias in paragraph for alias in result["name"]["aliases"])
    assert len(result["occurrences"][2]["excerpt"]) == name_index.EXCERPT_LENGTH  # 长的那一段只给前 60 字
    assert "read_chapter" in result["usage_note"]


def test_lookup_of_an_unknown_name_says_so_and_offers_similar_ones(tmp_path: Path) -> None:
    _settings(index_model=False)
    texts = {"c1": "沈砚和沈青在巡夜司。"}
    package = _book(tmp_path, texts, [
        {"id": "k1", "title": "沈砚", "type": "人物", "aliases": []},
        {"id": "k2", "title": "沈青", "type": "人物", "aliases": []},
        {"id": "k3", "title": "巡夜司", "type": "势力", "aliases": []},
    ])
    missing = _lookup(package, "沈")
    assert missing["found"] is False and "名字表里没有「沈」" in missing["message"]
    assert set(missing["similar"]) >= {"沈砚", "沈青"} and "巡夜司" not in missing["similar"]
    assert _lookup(package, "巡夜所")["similar"][0] == "巡夜司"
    assert _lookup(package, "巡夜司")["name"]["kind"] == "其他"  # 分类「势力」认不出，算其他
    assert agent_module.lookup_name_tool(_ctx(package), "  ")["error"] == "invalid_target"


def test_a_frequent_name_without_a_card_says_so(tmp_path: Path) -> None:
    _settings(index_model=False)
    lines = "\n".join(f"老周第{n}次打盹。" for n in range(1, name_index.NO_CARD_HINT_MIN + 1))
    texts = {"c1": lines, "c2": "沈砚来了。"}
    package = _book(tmp_path, texts, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": []}])
    _index(package, "c1", texts["c1"], [("老周", "人物")])
    zhou = _lookup(package, "老周")
    assert zhou["count"] == name_index.NO_CARD_HINT_MIN
    assert zhou["no_card_note"] == f"这个名字出现了 {name_index.NO_CARD_HINT_MIN} 次，还没有设定卡"
    assert "no_card_note" not in _lookup(package, "沈砚")


def test_lookup_caps_occurrences_at_thirty(tmp_path: Path) -> None:
    _settings(index_model=False)
    texts = {"c1": "\n".join(f"沈砚第{n}次出门。" for n in range(1, 36))}
    package = _book(tmp_path, texts, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": []}])
    result = _lookup(package, "沈砚")
    assert (result["count"], len(result["occurrences"]), result["truncated"]) == (35, name_index.OCCURRENCE_LIMIT, True)
    assert result["last"]["paragraph_no"] == 35 and "前 30 处" in result["truncation_note"]


def test_lookup_name_is_a_read_tool_given_under_the_global_lock(tmp_path: Path) -> None:
    _settings(index_model=False)
    package = _book(tmp_path, {"c1": "沈砚。"}, [{"id": "k1", "title": "沈砚", "type": "人物", "aliases": []}])
    registered = agent_module._get_agent()._function_toolset.tools["lookup_name"]
    assert (registered.metadata or {}).get(agent_module.GLOBAL_LOCK_OK_KEY) is True
    assert "lookup_name" in agent_module.READ_BUDGET_TOOLS
    ctx = _ctx(package, global_lock=True)
    assert agent_module.lookup_name_tool(ctx, "沈砚")["found"] is True
    assert ctx.deps.read_chars > 0 and ctx.deps.tool_calls[-1]["name"] == "lookup_name"


# ---------------------------------------------------------------- 并叫法那一次


def test_a_grouping_batch_carries_names_and_short_contexts_not_whole_chapters(tmp_path: Path, grouper: _Grouper) -> None:
    _settings()
    long_paragraph = "前面很长很长的一段铺垫" * 10 + "丁大夫" + "后面也是很长很长的一段" * 10
    names = [f"名{n:03d}" for n in range(1, 251)]
    texts = {"c1": long_paragraph + "\n" + "，".join(names)}
    package = _book(tmp_path, texts)
    _index(package, "c1", texts["c1"], [("丁大夫", "人物"), *((name, "人物") for name in names)])
    worker = Organizer(package, clock=_Clock())
    assert _step(worker)
    prompt = grouper.prompts[0]
    batch = [line for line in prompt.splitlines() if line[:1].isdigit()]
    assert len(batch) == name_index.GROUP_MAX
    assert long_paragraph not in prompt and texts["c1"] not in prompt
    ding = next(line for line in batch if line.split(". ", 1)[1].startswith("丁大夫"))
    # 只给名字前后各 CONTEXT_RADIUS 个字（两头的省略号各两个字）。
    assert len(ding.split("：", 1)[1]) <= 2 * name_index.CONTEXT_RADIUS + len("丁大夫") + 4
    assert _step(worker)  # 剩下的 51 个第二批
    assert len([line for line in grouper.prompts[1].splitlines() if line[:1].isdigit()]) == 51
    assert not _step(worker)  # 都归过了
    assert name_index.pending(name_index.update(package)) == []


def test_grouping_failures_back_off_stop_after_three_and_retry_when_new_names_come(tmp_path: Path, grouper: _Grouper) -> None:
    _settings()
    texts = {"c1": "沈砚进门。\n沈大人坐下。"}
    package = _book(tmp_path, texts)
    _index(package, "c1", texts["c1"], [("沈砚", "人物"), ("沈大人", "人物")])
    broken = ModelHTTPError(500, "tidy", {"error": {"message": "upstream exploded"}})
    grouper.errors = [broken, broken, broken]
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    assert _step(worker)
    assert not _step(worker)  # 退避中
    for _ in range(2):
        clock.now += organizer.BACKOFF_MAX_SECONDS + 1
        assert _step(worker)
    assert len(grouper.prompts) == 3
    clock.now += organizer.BACKOFF_MAX_SECONDS + 1
    assert not _step(worker)  # 同一串连错三次：不再问
    # 有了新名字（那一串变了）：再问。
    texts["c2"] = "砚哥儿笑了。"
    with closed_after(connect(package)) as conn:
        conn.execute("INSERT INTO chapter(id, volume_id, position, title, text) VALUES ('c2', NULL, 1, '第2回', ?)", (texts["c2"],))
    _index(package, "c2", texts["c2"], [("砚哥儿", "人物")])
    clock.now += organizer.BACKOFF_MAX_SECONDS + 1
    assert _step(worker) and len(grouper.prompts) == 4
    assert set(organizer_store.read_grouping(package)) == {"沈砚", "沈大人", "砚哥儿"}


def test_a_grouping_failure_logs_no_manuscript_text_and_no_names(tmp_path: Path, grouper: _Grouper, caplog: pytest.LogCaptureFixture) -> None:
    """出错那一行日志只到类型、状态码、出在哪；错误文字（可能引着交给模型的原文、名字）不进日志（`logging-guidelines.md`）。"""
    import logging

    _settings()
    texts = {"c1": "沈砚站在廊下，手里那封信没拆。\n沈大人回头看了一眼。"}
    package = _book(tmp_path, texts)
    _index(package, "c1", texts["c1"], [("沈砚", "人物"), ("沈大人", "人物")])
    grouper.errors = [RuntimeError("上游说：沈砚站在廊下，手里那封信没拆；沈大人不认得")]
    with caplog.at_level(logging.DEBUG):
        assert _step(Organizer(package, clock=_Clock()))
    assert "names grouping failed" in caplog.text and "error=RuntimeError" in caplog.text
    for fragment in ("沈砚", "沈大人", "廊下", "那封信"):
        assert fragment not in caplog.text


# ---------------------------------------------------------------- 接口


def test_name_routes_shapes(tmp_path: Path) -> None:
    _settings(index_model=False)
    texts = {"c1": "沈砚进了巡夜司。\n沈大人回头。", "c2": "巡夜司的灯灭了。\n沈砚没回来。\n老周打盹。"}
    package = _book(tmp_path, texts, [
        {"id": "k1", "title": "沈砚", "type": "人物", "aliases": ["沈大人"]},
        {"id": "k2", "title": "巡夜司", "type": "势力", "aliases": []},
    ])
    _index(package, "c2", texts["c2"], [("老周", "人物")])
    client = TestClient(create_app(package))
    listing = client.get("/organizer/names").json()
    assert (listing["total"], listing["offset"], listing["limit"]) == (3, 0, 50)
    first = listing["names"][0]
    assert first == {
        "id": "card-k1", "canonical": "沈砚", "aliases": ["沈砚", "沈大人"], "kind": "人物", "cardId": "k1",
        "count": 3, "chapterCount": 2,
        "first": {"chapterNumber": 1, "chapterId": "c1", "title": "第1回", "paragraphNo": 1},
        "last": {"chapterNumber": 2, "chapterId": "c2", "title": "第2回", "paragraphNo": 2},
    }
    assert [one["canonical"] for one in listing["names"]] == ["沈砚", "巡夜司", "老周"]
    assert [one["canonical"] for one in client.get("/organizer/names", params={"kind": "人物"}).json()["names"]] == ["沈砚", "老周"]
    assert [one["canonical"] for one in client.get("/organizer/names", params={"q": "大人"}).json()["names"]] == ["沈砚"]
    page = client.get("/organizer/names", params={"offset": 1, "limit": 1}).json()
    assert (page["total"], [one["canonical"] for one in page["names"]]) == (3, ["巡夜司"])
    assert client.get("/organizer/names", params={"kind": "妖怪"}).status_code == 422

    detail = client.get("/organizer/names/card-k1", params={"offset": 1, "limit": 1}).json()
    assert {key: detail[key] for key in ("id", "count", "offset", "limit")} == {"id": "card-k1", "count": 3, "offset": 1, "limit": 1}
    assert detail["occurrences"] == [{"chapterNumber": 1, "chapterId": "c1", "title": "第1回", "paragraphNo": 2, "excerpt": "沈大人回头。"}]
    missing = client.get("/organizer/names/nobody")
    assert missing.status_code == 404
