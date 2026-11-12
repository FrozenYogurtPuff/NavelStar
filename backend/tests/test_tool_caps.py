"""AI 工具在长书上有界、够快（单子 order-be-tool-caps，EXP-BATCH2 单 3 · H6 / M5，作者 11-03 批）。

- 一（H6）：`read_card(include=["appearances"])` 查长篇主角的出场——最多列 30 处（同 `lookup_name`），给一共几处、`truncated`、别的章怎么看；
  去重用集合，400 章、1.6 万处的书一次不到 1 秒；`first` / `latest`（此刻之前最早 / 最近那一次）按全部出场算，不是按列出来的那几处。
  ~~每一处都带摘录、不设上限、去重逐条比~~：exp 子代理量过 400 章 15.7k 处、6.8 秒；main 6d224db 上 4.0 秒、回包 346 万字。
- 二（M5）：`read_context_list` 一次调用只建一次叙事先后——608 章、3606 个节拍的书看最后一章不到 1 秒。~~每看一章都重建一遍全书次序~~：
  exp 子代理在 b0f3444 上量过 86.5 秒，线程里跑、停止也停不下；单 15 的 `StoryTimes` 之后（main 6d224db）还剩每章两次、一共 1213 次重建。

两条「不到 1 秒」量的都是这条线程用掉的 CPU 时间（`time.thread_time()`），1 秒照旧（CONTROL 11-12）。~~墙钟（`time.perf_counter()`）~~：全量
`-n auto` 会把 10 个核挤到 load 115，worker 排队等核的时间也算进墙钟——fe-integ5 gate-1 上 608 章那一条墙钟 1.10 秒红过一次，单跑是 10 毫秒，
同一棵树再跑一遍全量是 22.6 毫秒（worker-out/integ5/perf-608.md）。CPU 时间不算排队，真变慢照样算进去（刀：计时那段里空转 1.2 秒，两条都红）；
代价是这一路以后要是加了读盘、等锁，等的那一段不算。

书都在手上现造（样例书读进来，再往第二卷后面接几百回；不写盘），照 exp-batch2-evidence/b/probe_big_book.py 的造法：每回 40 段、6 个节拍，
每段都有「沈砚」。工具都走注册的那个工具函数（`agent.*_tool`）。
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import backend.agent as agent_module
from backend import context_list
from backend.storage import load_work

PARAGRAPH = "沈砚把那封信翻过来又看了一遍，青绫纸的浆色在灯下泛着冷光，他想起三年前在北衙抄档时摸过的那一批，指腹上仿佛还留着那种涩。"
LIMIT = agent_module.APPEARANCE_LIMIT


def _long_book(seeded: Path, extra: int) -> dict[str, Any]:
    """样例书（8 章，沈砚出场 4 处）接上 `extra` 回：每回 40 段、每段一处沈砚，6 个节拍。"""
    work = load_work(seeded)
    for number in range(extra):
        paragraphs = [f"{number}-{index}：{PARAGRAPH}" for index in range(40)]
        offset, starts = 0, []
        for paragraph in paragraphs:
            starts.append(offset)
            offset += len(paragraph) + 1
        beats = [{"id": f"big{number}-b{beat}", "position": beat, "title": f"节拍{beat}",
                  "range": {"start": starts[beat * 6], "end": (starts[beat * 6 + 6] - 1) if beat < 5 else offset - 1},
                  "color": "#64748b", "tailFollowing": False} for beat in range(6)]
        work["chapters"].append({"id": f"big{number}", "volumeId": "v2", "position": 10 + number, "title": f"第{number}回",
                                 "text": "\n".join(paragraphs), "timePointId": None, "outline": "", "beats": beats})
    return work


def _ctx(seeded: Path, work: dict[str, Any], now: str | None = "t3") -> Any:
    deps = agent_module.AgentDeps(work=work, now_time_id=now, focus={}, package=str(seeded), thread_id="tool-caps", round_id="tool-caps")
    return cast(Any, SimpleNamespace(deps=deps))


def _appearances(ctx: Any, card: str = "k1") -> dict[str, Any]:
    return cast(dict[str, Any], agent_module.read_card_tool(ctx, card, "now", ["appearances"], None)["appearances"])


# ---------------------------------------------------------------------------
# 一（H6）：人物出场
# ---------------------------------------------------------------------------
def test_appearances_on_a_long_book_come_back_bounded_with_a_total_and_where_to_look_next(seeded: Path) -> None:
    """400 章（样例书 8 章 + 392 回）：一共 4 + 392 × 40 处，回包只列 30 处、几千字，说清一共几处、别的章怎么看。"""
    work = _long_book(seeded, 392)
    ctx = _ctx(seeded, work)
    total = 4 + 392 * 40
    found = _appearances(ctx)
    # 变异点：照旧不封顶——1.5 万多处、回包几百万字。
    assert len(found["hits"]) == LIMIT
    assert len(json.dumps(found, ensure_ascii=False)) < 20_000
    assert (found["total"], found["truncated"]) == (total, True)
    assert str(total) in found["truncation_note"] and "search_manuscript" in found["truncation_note"]
    # 列出来的是按故事里的先后排在最前面的那几处：第一条就是最早那一次，不重。
    assert found["hits"][0] == found["first"]
    assert len({(hit["chapter_id"], hit["position"]) for hit in found["hits"]}) == LIMIT
    # 不截的时候不说「还有」：样例书本身只有 4 处。
    small = _appearances(_ctx(seeded, load_work(seeded)))
    assert (small["total"], len(small["hits"]), small["truncated"]) == (4, 4, False) and "truncation_note" not in small


def test_appearances_on_a_400_chapter_book_take_under_a_second(seeded: Path) -> None:
    """去重用集合（同 `search.concept_mentions`）。变异点：去重照旧逐条比——1.6 万处要比上亿次，十几秒。计时量 CPU 时间，见文件开头。"""
    work = _long_book(seeded, 392)
    ctx = _ctx(seeded, work)
    started = time.thread_time()
    found = _appearances(ctx)
    spent = time.thread_time() - started
    assert found["total"] == 4 + 392 * 40
    assert spent < 1.0, f"{spent:.2f} s"


def test_first_and_latest_are_counted_over_every_appearance_not_just_the_listed_ones() -> None:
    """一百章、每章十处：前五十章挂 t1、后五十章挂 t3，此刻 t2——此刻之前 500 处，最近一次在第 50 章（ch49）最后一处，不在列出来的 30 处里。"""
    chapter_text = "\n".join(f"第{index}段，沈砚在灯下。" for index in range(10))
    work: dict[str, Any] = {
        "timeNodes": [{"id": f"t{n}", "kind": "point", "parentId": None, "position": n, "title": f"t{n}"} for n in (1, 2, 3)],
        "concepts": [{"id": "k1", "title": "沈砚", "aliases": []}],
        "chapters": [{"id": f"ch{n}", "volumeId": None, "position": n, "title": f"第{n + 1}章", "text": chapter_text,
                      "timePointId": "t1" if n < 50 else "t3"} for n in range(100)],
    }
    deps = agent_module.AgentDeps(work=work, now_time_id="t2", focus={}, package="unused", thread_id="tool-caps", round_id="tool-caps")
    ctx = cast(Any, SimpleNamespace(deps=deps))
    last_position = chapter_text.rfind("沈砚")
    found = _appearances(ctx)
    assert (found["total"], found["before_now_count"], found["after_now_count"]) == (1000, 500, 500)
    assert (found["first"]["chapter_id"], found["first"]["position"]) == ("ch0", chapter_text.find("沈砚"))
    # 变异点：first / latest 照截下来的那 30 处算——latest 成了列出来的最后一条（ch2）。
    assert (found["latest"]["chapter_id"], found["latest"]["position"], found["latest"]["status"]) == ("ch49", last_position, "before_now")
    assert found["hits"][0].get("first") is True
    assert [hit for hit in found["hits"] if hit.get("latest")] == []
    # 最近那一次落在列出来的那几处里时（此刻之前只有前两章、20 处），它照旧标着 latest，和顶上那一格是同一条。
    for chapter in work["chapters"][2:50]:
        chapter["timePointId"] = "t3"
    near = _appearances(ctx)
    assert near["before_now_count"] == 20
    marked = [hit for hit in near["hits"] if hit.get("latest")]
    assert marked == [near["latest"]] and (near["latest"]["chapter_id"], near["latest"]["position"]) == ("ch1", last_position)


# ---------------------------------------------------------------------------
# 二（M5）：上下文清单
# ---------------------------------------------------------------------------
def test_context_list_on_the_last_chapter_of_a_608_chapter_book_takes_under_a_second(seeded: Path, monkeypatch: Any) -> None:
    """608 章、3606 个节拍：看最后一章（big599），不到 1 秒；一次调用只建一次叙事先后（同前端 `orderCache`），不随章数涨。

    变异点：每看一章照旧重建一遍全书次序。exp 在 b0f3444 上量的是 86.5 秒；单 15 的 `StoryTimes` 之后（main 6d224db）还剩每章两次、一共 1213
    次重建，0.65 秒——光看 1 秒那一句挡不住它，所以同一条里数重建了几次，刀红在那一句。"""
    work = _long_book(seeded, 600)
    ctx = _ctx(seeded, work)
    built: list[int] = []
    real = context_list._narrative

    def counted(book: Any) -> Any:
        built.append(1)
        return real(book)

    monkeypatch.setattr(context_list, "_narrative", counted)
    # 计时量 CPU 时间，见文件开头。
    started = time.thread_time()
    listing = agent_module.read_context_list_tool(ctx, chapter_id="big599")
    spent = time.thread_time() - started
    text = next(section for section in listing["sections"] if section["id"] == "text")
    assert text["entries"][0]["title"] == "第608章 第599回（当前章）"
    assert len(built) == 1, f"叙事先后建了 {len(built)} 次"
    assert spent < 1.0, f"{spent:.2f} s"
