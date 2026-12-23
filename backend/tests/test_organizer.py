"""后台整理器（作者 10-26，单子 order-be-step1a-organizer；方案见 `docs/调研-分层索引替换上下文检索-20261025.md` 第四、七节）。

索引模型换成 `FunctionModel`：换的是 `settings.build_model` 那一层（档案 + 模型名 → 模型对象），**认哪一档、哪个模型照真的走**
（`settings.organizer_selection`），所以「没指定索引模型时拿对话模型顶」这种错在这里看得出来。时间注入（`Organizer(clock=…)`），
一步一步驱动（`step()`），不睡；只有最后跟着开书 / 换书的那一条走真的后台任务。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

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

from backend import organizer, organizer_store
from backend import settings as settings_module
from backend.agent_tools import _addressable_paragraphs
from backend.app import create_app
from backend.history import create_version, restore_version
from backend.manuscript import save_chapter_text
from backend.organizer import Organizer, organizer_status
from backend.settings import user_settings_path, write_organizer
from backend.storage import closed_after, connect, create_package

KEY = "sk-a-0123456789"
TEXTS = {
    # 空行和单个换行混着：段号照 `_addressable_paragraphs`（一个换行一段，空行不算一段）。
    "k1": "沈砚站在廊下。\n信没拆。\n\n\n雨停了。",
    "k2": "名册上第三十七行被墨点过。\n沈砚把名册合上。",
    "k3": "南市起了火。\n火班赶到时只剩灰。\n有人看见青绫纸。",
    "k4": "",
}
TITLES = {"k1": "雨夜", "k2": "名册", "k3": "南市", "k4": "空章"}


def _seed(prefix: str = "") -> dict[str, Any]:
    return {
        "title": "小书",
        "volumes": [{"id": "v1", "position": 0, "title": "卷一"}, {"id": "v2", "position": 1, "title": "卷二"}],
        "chapters": [
            {"id": "k1", "volumeId": "v1", "position": 0, "title": prefix + TITLES["k1"], "text": TEXTS["k1"]},
            {"id": "k2", "volumeId": "v1", "position": 1, "title": prefix + TITLES["k2"], "text": TEXTS["k2"]},
            {"id": "k3", "volumeId": "v2", "position": 0, "title": prefix + TITLES["k3"], "text": TEXTS["k3"]},
            {"id": "k4", "volumeId": "v2", "position": 1, "title": prefix + TITLES["k4"], "text": TEXTS["k4"]},
        ],
    }


def _settings(*, organizer_model: bool = True) -> None:
    """档案甲开着 `chat`（对话模型，选着）和 `tidy`；`organizer_model` 为真时索引模型指定成 `a:tidy`。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, Any] = {
        "version": 3,
        "profiles": [{"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": KEY,
                      "enabled": True, "enabledModels": ["chat", "tidy"]}],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": "chat", "reasoningEffort": "high"},
    }
    if organizer_model:
        value["organizer"] = {"profileId": "a", "profileName": "档案甲", "model": "tidy", "reasoningEffort": None}
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _title_of(prompt: str) -> str:
    first = prompt.splitlines()[0]
    assert first.startswith("章标题："), prompt
    return first.removeprefix("章标题：")


class _Tidy:
    """假的索引模型：记下每一次的输入；`errors` 依次抛（`None` 是这一次不抛）；`bad_for` 里的那几章回一份空摘要（格式不对）。"""

    def __init__(self) -> None:
        self.prompts: list[str] = []
        self.instructions: list[str | None] = []
        self.errors: list[Exception | None] = []
        self.bad_for: set[str] = set()

    def titles(self) -> list[str]:
        return [_title_of(prompt) for prompt in self.prompts]

    def __call__(self, messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        prompt = "".join(str(part.content) for part in request.parts if isinstance(part, UserPromptPart))
        self.prompts.append(prompt)
        self.instructions.append(request.instructions)
        if self.errors:
            error = self.errors.pop(0)
            if error is not None:
                raise error
        title = _title_of(prompt)
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args={
            "summary": "" if title in self.bad_for else f"「{title}」这一章的摘要",
            "key_events": [
                {"from_paragraph": 1, "to_paragraph": 2, "text": f"{title}的头一件事"},
                {"from_paragraph": 2, "to_paragraph": 1, "text": "倒着写的区间"},
                {"from_paragraph": 9, "to_paragraph": 9, "text": "段号越界"},
            ],
            "names": [{"name": "沈砚", "kind": "人物"}, {"name": "巡夜司", "kind": "组织"}, {"name": "沈砚", "kind": "人物"}],
            "opened": [{"text": "信没拆", "paragraph": 2}, {"text": "越界", "paragraph": 0}],
            "resolved": [{"text": "雨停了", "paragraph": 1}],
        })])


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture(autouse=True)
def no_name_grouping(monkeypatch: pytest.MonkeyPatch) -> None:
    """这一份测的是索引一章（1a）；第 2a 步起索引闲下来还会拿名字去问模型并叫法（`name_index`），那一路的判据在 `test_name_index.py`。
    这里把它关掉（`next_batch` 总说「不用问」），不然下面这个只会回章索引的假模型会被问到并叫法、记错退避，数的调用次数也对不上。"""
    from backend import name_index

    monkeypatch.setattr(name_index, "next_batch", lambda *_args, **_kwargs: None)


@pytest.fixture(autouse=True)
def no_map_or_ledger(monkeypatch: pytest.MonkeyPatch) -> None:
    """同上：第 2b 步起空闲了还会做段摘要、记未回收事项账（`book_map`、`open_threads`），判据在 `test_threads_map.py`；这里关掉。"""
    async def off(*_args: Any, **_kwargs: Any) -> bool:
        return False

    monkeypatch.setattr(Organizer, "_map_step", off)
    monkeypatch.setattr(Organizer, "_ledger_step", off)


@pytest.fixture
def tidy(monkeypatch: pytest.MonkeyPatch) -> tuple[_Tidy, list[tuple[str, str]]]:
    """`build_model` 换成假的索引模型；`builds` 记下整理器要的是哪一档、哪个模型。"""
    model = _Tidy()
    builds: list[tuple[str, str]] = []

    def build(provider: dict[str, Any], model_name: str) -> FunctionModel:
        builds.append((str(provider.get("id")), model_name))
        return FunctionModel(function=model)

    monkeypatch.setattr(settings_module, "build_model", build)
    return model, builds


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "小书.navelstar"
    create_package(package, _seed())
    return package


def _step(worker: Organizer) -> bool:
    return asyncio.run(worker.step())


def _drain(worker: Organizer, clock: _Clock, *, wait: float = 0.0, limit: int = 40) -> int:
    """一直走，走到这一步什么都没做为止（`wait`：每一步之前先把钟拨过这么久，用来跨过退避）。回做了几步。"""
    for done in range(limit):
        clock.advance(wait)
        if not _step(worker):
            return done
    raise AssertionError("整理器停不下来")


def _digests(package: Path) -> dict[str, organizer_store.Digest]:
    return organizer_store.read_digests(package)


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_without_an_organizer_model_nothing_is_organized_not_even_with_the_chat_model(book: Path, tidy) -> None:
    model, builds = tidy
    _settings(organizer_model=False)
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    for _ in range(3):
        assert not _step(worker)
        clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert model.prompts == []
    assert builds == []
    assert not organizer_store.path_of(book).exists()

    status = TestClient(create_app(book)).get("/organizer/status").json()
    assert status["modelConfigured"] is False
    assert status["reason"] == "还没指定索引模型"
    assert status["modelStatus"] == {"usable": False, "reason": "还没指定索引模型"}
    assert (status["chapters"], status["done"], status["pending"], status["empty"]) == (4, 0, 3, 1)
    assert status["progress"] == "已索引 0 / 3 章"


def test_a_small_book_is_organized_once_in_book_order_with_the_organizer_model(book: Path, tidy) -> None:
    model, builds = tidy
    _settings()
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    assert _drain(worker, clock) == 3
    # 一次一章、按书序；空章不问模型。要的是索引模型那一档那一个，不是对话模型。
    assert model.titles() == ["雨夜", "名册", "南市"]
    assert builds and set(builds) == {("a", "tidy")}
    assert model.instructions == [organizer.instructions()] * 3
    assert organizer.instructions().startswith("你是这部小说的整理员")

    digests = _digests(book)
    assert set(digests) == {"k1", "k2", "k3"}
    first = digests["k1"]
    assert first.text_hash == _sha(TEXTS["k1"])
    assert first.paragraph_count == 3
    assert first.summary == "「雨夜」这一章的摘要"
    # 段号越界的扔掉、倒着的区间顺过来；不认识的种类算「其他」；同名只留一次。
    assert first.key_events == [
        {"from_paragraph": 1, "to_paragraph": 2, "text": "雨夜的头一件事"},
        {"from_paragraph": 1, "to_paragraph": 2, "text": "倒着写的区间"},
    ]
    assert first.names == [{"name": "沈砚", "kind": "人物"}, {"name": "巡夜司", "kind": "其他"}]
    assert first.opened == [{"text": "信没拆", "paragraph": 2}]
    assert first.resolved == [{"text": "雨停了", "paragraph": 1}]
    assert first.model == "a:tidy"
    assert first.built_at is not None and first.error is None and first.attempts == 0

    # 正文没变：哈希对得上，过多久都不再问。
    clock.advance(organizer.DEBOUNCE_SECONDS * 10)
    assert _drain(worker, clock) == 0
    assert _drain(Organizer(book, clock=clock), clock) == 0
    assert len(model.prompts) == 3


def test_paragraph_numbers_start_at_one_and_match_read_chapter(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    clock = _Clock()
    _drain(Organizer(book, clock=clock), clock)
    for prompt, chapter in zip(model.prompts, ("k1", "k2", "k3")):
        # 段号同 read_chapter 的写法：行首 `[N] `（~~【N】~~，单子 order-be-paragraph-markers）。
        numbered = [line for line in prompt.splitlines() if re.match(r"\[\d+\] ", line)]
        assert numbered == [f"[{n}] {text}" for n, text in enumerate(_addressable_paragraphs(TEXTS[chapter]), start=1)]
        assert _digests(book)[chapter].paragraph_count == len(numbered)
        assert f"正文（共 {len(numbered)} 段" in prompt
    assert [line for line in model.prompts[0].splitlines() if re.match(r"\[\d+\] ", line)] == ["[1] 沈砚站在廊下。", "[2] 信没拆。", "[3] 雨停了。"]
    # 衔接：上一章的摘要跟着来；第一章没有上一章。
    assert "上一章的摘要（衔接用）：（没有：这是全书第一章）" in model.prompts[0]
    assert "上一章的摘要（衔接用）：「雨夜」这一章的摘要" in model.prompts[1]


def test_an_edited_chapter_waits_for_the_debounce_then_only_it_is_redone(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock)
    before = _digests(book)

    save_chapter_text(str(book), "k2", "名册上第三十七行被墨点过。\n沈砚把名册合上，又打开。")
    assert not _step(worker)  # 看见它变了，记下时刻
    clock.advance(organizer.DEBOUNCE_SECONDS - 1)
    assert not _step(worker)
    # 还在改：又存了一次，重新等满。
    save_chapter_text(str(book), "k2", "名册上第三十七行被墨点过。\n沈砚把名册合上，又打开，又合上。")
    assert not _step(worker)
    clock.advance(organizer.DEBOUNCE_SECONDS - 1)
    assert not _step(worker)
    assert len(model.prompts) == 3
    clock.advance(2)
    assert _drain(worker, clock) == 1

    assert model.titles()[3:] == ["名册"]
    assert "[2] 沈砚把名册合上，又打开，又合上。" in model.prompts[3]
    after = _digests(book)
    assert after["k2"].text_hash == _sha("名册上第三十七行被墨点过。\n沈砚把名册合上，又打开，又合上。")
    assert after["k1"] == before["k1"] and after["k3"] == before["k3"]


def test_changing_a_chapter_back_to_its_organized_text_does_not_redo_it(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock)

    save_chapter_text(str(book), "k3", "南市起了火。")
    assert not _step(worker)
    status = organizer_status(book, worker)
    assert (status["done"], status["stale"]) == (2, 1)
    save_chapter_text(str(book), "k3", TEXTS["k3"])
    # 先让它看见「又变了」（改回去本身也是一次变化，防抖从这一刻重新算），再等满防抖：这时还不重做，靠的才是哈希对得上，
    # 不是防抖还没到（「比的是开书以来变没变过、不比记录的哈希」那种写法，原来这一条拦不住）。
    assert not _step(worker)
    clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert _drain(worker, clock) == 0
    assert len(model.prompts) == 3
    status = organizer_status(book, worker)
    assert (status["done"], status["stale"], status["pending"]) == (3, 0, 0)


def test_three_failures_stop_a_chapter_until_its_text_changes(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    model.bad_for = {"雨夜"}
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert model.titles() == ["雨夜", "雨夜", "雨夜", "名册", "南市"]

    row = _digests(book)["k1"]
    assert (row.text_hash, row.error, row.attempts) == (None, "bad_output", 3)
    assert row.error_hash == _sha(TEXTS["k1"])
    listing = organizer.organizer_chapters(book, 1, 1, worker)["chapters"][0]
    assert listing["state"] == "failed"
    assert listing["error"]["message"] == "索引模型交回的格式不对。"
    assert listing["error"]["attempts"] == 3
    # 停了就是停了：不自己再试。
    clock.advance(organizer.DEBOUNCE_SECONDS * 10)
    assert _drain(worker, clock) == 0

    # 正文再变，等满防抖，重新来；这一次成了，错和次数一起清掉。
    model.bad_for = set()
    save_chapter_text(str(book), "k1", TEXTS["k1"] + "\n天亮了。")
    assert not _step(worker)
    clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert _drain(worker, clock) == 1
    row = _digests(book)["k1"]
    assert (row.paragraph_count, row.error, row.attempts) == (4, None, 0)


def test_a_rate_limit_backs_off_instead_of_hammering(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    limited = ModelHTTPError(429, "tidy", {"error": {"message": "rate limited"}})
    model.errors = [limited, limited]
    clock = _Clock()
    worker = Organizer(book, clock=clock)

    assert _step(worker)
    row = _digests(book)["k1"]
    assert (row.error, row.attempts) == ("provider_rate_limit", 1)
    assert organizer_status(book, worker)["retryInSeconds"] == organizer.BACKOFF_FIRST_SECONDS
    assert not _step(worker)
    clock.advance(organizer.BACKOFF_FIRST_SECONDS - 1)
    assert not _step(worker)
    assert len(model.prompts) == 1
    clock.advance(1)
    assert _step(worker)  # 第二次又被限流：等两倍
    assert len(model.prompts) == 2
    clock.advance(organizer.BACKOFF_FIRST_SECONDS * 2 - 1)
    assert not _step(worker)
    clock.advance(1)
    assert _drain(worker, clock) == 3
    assert model.titles() == ["雨夜", "雨夜", "雨夜", "名册", "南市"]
    assert _digests(book)["k1"].attempts == 0


def test_a_rejected_key_stops_organizing_until_resume_or_the_settings_change(book: Path, tidy, caplog) -> None:
    model, _ = tidy
    _settings()
    rejected = ModelHTTPError(401, "tidy", {"error": {"message": f"invalid api key {KEY}"}})
    model.errors = [rejected]
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    with caplog.at_level(logging.DEBUG):
        assert _step(worker)
    assert worker.blocked is not None and worker.blocked["code"] == "provider_auth"
    clock.advance(organizer.BACKOFF_MAX_SECONDS * 10)
    assert _drain(worker, clock) == 0
    assert len(model.prompts) == 1

    status = organizer_status(book, worker)
    assert status["blocked"]["code"] == "provider_auth"
    assert status["blocked"]["message"].startswith("服务商拒绝了索引请求")
    assert status["reason"] == status["blocked"]["message"]
    assert status["lastError"]["code"] == "provider_auth"
    assert status["lastError"]["chapterId"] == "k1"
    # 打了码：key 不进状态、不进日志。
    assert KEY not in json.dumps(status, ensure_ascii=False)
    assert KEY not in caplog.text
    assert "status=401" in status["lastError"]["detail"]

    worker.resume()
    assert _drain(worker, clock) == 3

    # 再挡一次；这一次作者去改了索引模型的设置（换了思考深度），不点继续也接着来。
    save_chapter_text(str(book), "k2", TEXTS["k2"] + "\n又一段。")
    model.errors = [rejected]
    _step(worker)
    clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert _step(worker)
    assert worker.blocked is not None
    assert _drain(worker, clock) == 0
    write_organizer("a", "tidy", "low")
    assert _drain(worker, clock) == 1
    assert worker.blocked is None


def test_two_chapters_failing_in_a_row_stops_the_organizer(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    model.bad_for = {"雨夜", "名册"}
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert model.titles() == ["雨夜"] * 3 + ["名册"] * 3
    assert worker.blocked is not None and worker.blocked["code"] == "halted"
    assert organizer_status(book, worker)["reason"] == "连着两章都索引失败，先停下了。改了索引模型的设置或者点「继续」，再接着来。"


def test_pause_resume_and_rebuild_through_the_routes(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    client = TestClient(create_app(book))
    clock = _Clock()
    worker = Organizer(book, clock=clock)

    paused = client.post("/organizer/pause")
    assert paused.status_code == 200
    assert paused.json()["paused"] is True
    assert paused.json()["reason"] == "索引已暂停"
    assert _drain(worker, clock) == 0
    assert model.prompts == []
    # 按书记：换一个整理器（重开程序）照样是暂停着的。
    assert _drain(Organizer(book, clock=clock), clock) == 0

    resumed = client.post("/organizer/resume")
    assert resumed.json()["paused"] is False
    assert _drain(worker, clock) == 3

    rebuilt = client.post("/organizer/rebuild").json()
    assert (rebuilt["done"], rebuilt["pending"]) == (0, 3)
    assert _digests(book) == {}
    assert _drain(worker, clock) == 3
    assert model.titles() == ["雨夜", "名册", "南市"] * 2


def test_restoring_history_keeps_the_organizer_results(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock)
    version = create_version(book, label="整理完")
    save_chapter_text(str(book), "k2", "改坏了。")
    assert not _step(worker)
    derived = book / "derived"
    (derived / "index.sqlite3").write_bytes(b"vector index")
    (derived / "cache").mkdir()

    restore_version(book, version["id"])
    # 别的派生物照旧清掉，整理结果留着：还原以后正文和整理时一样，对得上的不重整。
    assert not (derived / "index.sqlite3").exists() and not (derived / "cache").exists()
    assert organizer_store.path_of(book).is_file()
    assert set(_digests(book)) == {"k1", "k2", "k3"}
    # 同上：先看见第二章（还原成了原文）又变了，再等满防抖。
    assert not _step(worker)
    clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert _drain(worker, clock) == 0
    assert _drain(Organizer(book, clock=clock), clock) == 0
    assert len(model.prompts) == 3
    assert organizer_status(book, worker)["done"] == 3


def test_chapters_around_the_one_being_written_go_first(tmp_path: Path, tidy) -> None:
    """顺序：最近一次看到正文变了的那一章，它前面 `FOCUS_BEFORE` 章到后面 `FOCUS_AFTER` 章按书序先来，剩下的按书序。"""
    model, _ = tidy
    _settings()
    package = tmp_path / "长书.navelstar"
    create_package(package, {
        "title": "长书",
        "volumes": [],
        "chapters": [{"id": f"c{n:02d}", "volumeId": None, "position": n - 1, "title": f"章{n:02d}",
                      "text": f"第{n}章头一段。\n第{n}章第二段。"} for n in range(1, 16)],
    })
    clock = _Clock()
    worker = Organizer(package, clock=clock)
    assert _drain(worker, clock) == 15
    assert model.titles() == [f"章{n:02d}" for n in range(1, 16)]

    for n in (1, 2):
        save_chapter_text(str(package), f"c{n:02d}", f"第{n}章改过。")
    assert not _step(worker)
    clock.advance(10)
    for n in (13, 14):
        save_chapter_text(str(package), f"c{n:02d}", f"第{n}章改过。")
    assert not _step(worker)  # 作者此刻在第 14 章
    clock.advance(organizer.DEBOUNCE_SECONDS + 1)
    assert _drain(worker, clock) == 4
    assert model.titles()[15:] == ["章13", "章14", "章01", "章02"]


def test_status_and_chapter_list_shapes(book: Path, tidy) -> None:
    model, _ = tidy
    _settings()
    model.bad_for = {"南市"}
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    edited = TEXTS["k2"] + "\n再写一段。"
    save_chapter_text(str(book), "k2", edited)
    _step(worker)
    client = TestClient(create_app(book))

    status = client.get("/organizer/status").json()
    last_error = status.pop("lastError")
    assert status == {
        "modelConfigured": True,
        "modelStatus": {"usable": True, "reason": None},
        "paused": False,
        "running": False,
        "blocked": None,
        "retryInSeconds": None,
        "reason": None,
        "chapters": 4, "done": 1, "stale": 1, "pending": 0, "failed": 1, "empty": 1,
        "progress": "已索引 1 / 3 章",
        "current": None,
        "pendingChars": len(edited.replace("\n", "")),
        # 第 2b 步：这里把记账、段摘要关了（`no_map_or_ledger`），所以账停在第 1 章、两卷两段都还没做。
        "threads": {"through": None, "stoppedAt": {"chapterNumber": 1, "chapterId": "k1", "title": "雨夜", "reason": "not_recorded"},
                    "open": 0, "resolved": 0, "progress": "账还没开始记", "lastError": None},
        "map": {"done": 0, "stale": 0, "pending": 2, "total": 2, "progress": "地图做了 0 / 2 段"},
    }
    assert last_error["chapterId"] == "k3" and last_error["title"] == "南市"
    assert last_error["code"] == "bad_output" and last_error["message"] == "索引模型交回的格式不对。"
    assert set(last_error) == {"chapterId", "title", "code", "message", "detail", "at"}

    page = client.get("/organizer/chapters", params={"from": 2, "to": 3}).json()
    assert (page["total"], page["first"], page["last"]) == (4, 2, 3)
    stale, failed = page["chapters"]
    assert (stale["index"], stale["chapterId"], stale["title"], stale["state"]) == (2, "k2", "名册", "stale")
    # 过期的照旧给出上一版整理（段号是那一版正文的）。
    assert stale["summary"] == "「名册」这一章的摘要"
    assert stale["paragraphCount"] == 2
    assert stale["keyEvents"][0] == {"fromParagraph": 1, "toParagraph": 2, "text": "名册的头一件事"}
    assert stale["names"][0] == {"name": "沈砚", "kind": "人物"}
    assert stale["opened"] == [{"text": "信没拆", "paragraph": 2}]
    assert stale["resolved"] == [{"text": "雨停了", "paragraph": 1}]
    assert stale["model"] == "a:tidy" and stale["builtAt"] and stale["error"] is None and stale["working"] is False
    assert (failed["state"], failed["summary"], failed["keyEvents"]) == ("failed", None, [])
    assert failed["error"]["code"] == "bad_output" and failed["error"]["attempts"] == 3

    whole = client.get("/organizer/chapters").json()
    assert [(one["index"], one["state"]) for one in whole["chapters"]] == [
        (1, "done"), (2, "stale"), (3, "failed"), (4, "empty"),
    ]
    assert client.get("/organizer/chapters", params={"from": 0}).status_code == 422


def test_locks_do_not_stop_it_and_it_never_writes_the_book(book: Path, tidy) -> None:
    _settings()
    client = TestClient(create_app(book))
    assert client.put("/ai-mode", json={"mode": "readonly"}).status_code == 200
    with closed_after(connect(book)) as conn:
        before = conn.execute("SELECT revision FROM work").fetchone()[0]
        summaries = conn.execute("SELECT COUNT(*) FROM chapter_summary").fetchone()[0]
    clock = _Clock()
    assert _drain(Organizer(book, clock=clock), clock) == 3
    with closed_after(connect(book)) as conn:
        assert conn.execute("SELECT revision FROM work").fetchone()[0] == before
        assert conn.execute("SELECT COUNT(*) FROM chapter_summary").fetchone()[0] == summaries


def test_no_manuscript_text_reaches_the_log(book: Path, tidy, caplog) -> None:
    model, _ = tidy
    _settings()
    model.errors = [ModelHTTPError(500, "tidy", {"error": {"message": "upstream exploded"}})]
    clock = _Clock()
    with caplog.at_level(logging.DEBUG):
        _drain(Organizer(book, clock=clock), clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    assert len(model.prompts) == 4
    assert "organizer" in caplog.text
    for text in TEXTS.values():
        for paragraph in _addressable_paragraphs(text):
            assert paragraph not in caplog.text
    assert "这一章的摘要" not in caplog.text


def test_every_connection_it_opens_is_closed(book: Path, tidy, monkeypatch: pytest.MonkeyPatch) -> None:
    """不等垃圾回收：Windows 上开着的库不能改名、删除（`test_sqlite_connections_close` 那一条的行为闸，照它的做法记下每个连接）。"""
    import sqlite3

    model, _ = tidy
    _settings()
    model.bad_for = {"南市"}
    real = sqlite3.connect
    made: list[sqlite3.Connection] = []

    def tracking(*args: Any, **kwargs: Any) -> sqlite3.Connection:
        conn = real(*args, **kwargs)
        made.append(conn)
        return conn

    monkeypatch.setattr(sqlite3, "connect", tracking)
    clock = _Clock()
    worker = Organizer(book, clock=clock)
    _drain(worker, clock, wait=organizer.BACKOFF_MAX_SECONDS + 1)
    client = TestClient(create_app(book))
    for call in (lambda: client.get("/organizer/status"), lambda: client.get("/organizer/chapters"),
                 lambda: client.post("/organizer/pause"), lambda: client.post("/organizer/resume"),
                 lambda: client.post("/organizer/rebuild")):
        assert call().status_code == 200
    assert made
    still_open = []
    for conn in made:
        try:
            conn.total_changes  # noqa: B018 - 关掉的连接一碰就抛
        except sqlite3.ProgrammingError:
            continue
        still_open.append(conn)
    assert still_open == []


def _zip_names(payload: bytes) -> list[str]:
    import io
    import zipfile

    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return sorted(archive.namelist())


def _without_index(payload: bytes) -> bytes:
    """同一份作品包去掉索引库：旧版程序导出的就是这样（那时 `derived/` 一样都不带）。"""
    import io
    import zipfile

    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(payload)) as source, zipfile.ZipFile(out, "w") as target:
        for name in source.namelist():
            if not name.startswith("derived/"):
                target.writestr(name, source.read(name))
    return out.getvalue()


def test_a_package_exported_and_imported_keeps_its_index(tmp_path: Path, tidy) -> None:
    """CONTROL 10-26 替作者定：作品包带上索引库（只有字、重做要花额度），向量索引照旧不带。导入后照样按哈希认：对得上的不重做，改过的过期。"""
    from backend.package_transfer import export_package, import_package

    model, _ = tidy
    _settings()
    source = tmp_path / "源.navelstar"
    create_package(source, _seed())
    clock = _Clock()
    assert _drain(Organizer(source, clock=clock), clock) == 3
    # 索引完以后又改了第二章（还没重做），导出：到了那边它该是过期的。
    save_chapter_text(str(source), "k2", TEXTS["k2"] + "\n导出前改的。")
    (source / "derived" / "index.sqlite3").write_bytes(b"vector index")
    artifact = export_package(source)
    payload = artifact.read_bytes()
    artifact.unlink()
    assert [name for name in _zip_names(payload) if name.startswith("derived/")] == ["derived/organizer.sqlite3"]

    target = tmp_path / "目标.navelstar"
    create_package(target, {"title": "旧书", "volumes": [], "chapters": []})
    assert import_package(target, payload) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    assert set(_digests(target)) == {"k1", "k2", "k3"}
    status = organizer_status(target, None)
    assert (status["done"], status["stale"], status["pending"]) == (2, 1, 0)

    clock.advance(organizer.DEBOUNCE_SECONDS * 10)
    assert _drain(Organizer(target, clock=clock), clock) == 1
    assert model.titles() == ["雨夜", "名册", "南市", "名册"]
    assert "[3] 导出前改的。" in model.prompts[-1]


def test_a_package_without_the_index_still_imports_and_is_indexed_from_scratch(tmp_path: Path, tidy) -> None:
    from backend.package_transfer import export_package, import_package

    model, _ = tidy
    _settings()
    source = tmp_path / "源.navelstar"
    create_package(source, _seed())
    clock = _Clock()
    _drain(Organizer(source, clock=clock), clock)
    artifact = export_package(source)
    old_style = _without_index(artifact.read_bytes())
    artifact.unlink()
    assert not any(name.startswith("derived/") for name in _zip_names(old_style))

    # 目标书自己原来有一份索引库：导入换掉整本书，它跟着旧书进备份，不留在新书里。
    target = tmp_path / "目标.navelstar"
    create_package(target, _seed())
    _drain(Organizer(target, clock=clock), clock)
    assert import_package(target, old_style) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    assert not organizer_store.path_of(target).exists()
    assert organizer_status(target, None)["pending"] == 3
    assert _drain(Organizer(target, clock=clock), clock) == 3
    assert len(model.prompts) == 9


def test_a_broken_index_neither_blocks_export_nor_import(tmp_path: Path, tidy) -> None:
    """坏了的索引库：导出时不带它，导入时不装它（照第 8 条：派生的，删了重建）。书照样导、照样进。"""
    from backend.package_transfer import export_package, import_package

    _settings()  # `tidy`：模型换成假的，最后那一步从头索引用
    source = tmp_path / "源.navelstar"
    create_package(source, _seed())
    organizer_store.path_of(source).write_bytes(b"not a database")
    artifact = export_package(source)
    payload = artifact.read_bytes()
    artifact.unlink()
    assert "work.sqlite3" in _zip_names(payload)
    assert not any(name.startswith("derived/") for name in _zip_names(payload))

    # 包里那一份坏了（比如传的时候坏的）：照样导入，只是不装它。
    import io
    import zipfile

    broken = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(payload)) as good, zipfile.ZipFile(broken, "w") as out:
        for name in good.namelist():
            out.writestr(name, good.read(name))
        out.writestr("derived/organizer.sqlite3", b"not a database either")
    target = tmp_path / "目标.navelstar"
    create_package(target, {"title": "旧书", "volumes": [], "chapters": []})
    assert import_package(target, broken.getvalue()) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    assert not organizer_store.path_of(target).exists()
    clock = _Clock()
    assert _drain(Organizer(target, clock=clock), clock) == 3


def _wait_for(check: Callable[[], bool], what: str, seconds: float = 20.0) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.02)
    raise AssertionError(f"等不到：{what}")


def test_the_organizer_follows_the_open_book(tmp_path: Path, tidy, monkeypatch: pytest.MonkeyPatch) -> None:
    """真的后台任务：开书起、换书换、关程序停（`app.state.organizer`，挂在 lifespan 上）。"""
    model, _ = tidy
    _settings()
    monkeypatch.setattr(organizer, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(organizer, "SUPERVISE_SECONDS", 0.01)
    monkeypatch.setattr(organizer, "DEBOUNCE_SECONDS", 0.0)
    monkeypatch.setattr(organizer, "BACKOFF_FIRST_SECONDS", 0.0)
    root = tmp_path / "works"  # conftest 的 NAVELSTAR_WORKS_HOME
    root.mkdir(exist_ok=True)
    create_package(root / "甲.navelstar", _seed("甲·"))
    create_package(root / "乙.navelstar", _seed("乙·"))
    # 甲第一章头一次被拒（401）：整理器停下，作者点「继续」接着来——走的是路由，交给跑着的那一个。
    model.errors = [ModelHTTPError(401, "tidy", {"error": {"message": "invalid api key"}})]
    app = create_app()
    with TestClient(app) as client:
        assert client.post("/packages/select", json={"name": "甲.navelstar"}).status_code == 200
        _wait_for(lambda: (client.get("/organizer/status").json()["blocked"] or {}).get("code") == "provider_auth",
                  "甲停在 401 上")
        assert client.get("/organizer/status").json()["running"] is True
        assert client.post("/organizer/resume").json()["blocked"] is None
        _wait_for(lambda: client.get("/organizer/status").json()["done"] == 3, "甲整理完")

        assert client.post("/packages/select", json={"name": "乙.navelstar"}).status_code == 200
        _wait_for(lambda: client.get("/organizer/status").json()["done"] == 3, "乙整理完")
        assert {title.split("·")[0] for title in model.titles()} == {"甲", "乙"}

        # 换了书，甲那一个就停了：甲再改也没人管；乙改了照样重整。
        calls = len(model.prompts)
        save_chapter_text(str(root / "甲.navelstar"), "k1", "甲改过。")
        save_chapter_text(str(root / "乙.navelstar"), "k1", "乙改过。")
        _wait_for(lambda: client.get("/organizer/status").json()["done"] == 3 and len(model.prompts) > calls,
                  "乙重整第一章")
        assert [title for title in model.titles()[calls:]] == ["乙·雨夜"]
        supervisor = app.state.organizer
        assert supervisor.worker is not None and supervisor.worker.package == (root / "乙.navelstar").resolve()
    # 关程序：后台那一个停了。
    assert app.state.organizer.worker is None


def test_every_organizer_call_is_counted_in_the_book_s_usage_not_in_derived(book: Path, tidy) -> None:
    """用量（EXPORTUSE）：整理层问一次模型记一行，记在这本书的协作库（`spend_record`），不记进 `derived/`。变异点：章摘要那一次不记。"""
    import sqlite3

    model, _ = tidy
    _settings()
    clock = _Clock()
    assert _drain(Organizer(book, clock=clock), clock) == 3
    conn = sqlite3.connect(book / "collab.sqlite3")
    try:
        rows = conn.execute("SELECT kind, model, profile_id, calls, input_tokens, output_tokens FROM spend_record ORDER BY id").fetchall()
    finally:
        conn.close()
    assert [row[:4] for row in rows] == [("organizer_digest", "tidy", "a", 1)] * len(model.prompts) == [("organizer_digest", "tidy", "a", 1)] * 3
    assert all(row[4] > 0 and row[5] > 0 for row in rows)
