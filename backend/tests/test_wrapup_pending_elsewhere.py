"""同一章收尾第二次（单子 WRAPUP 第 4 条）：上一次还没处理的提议要看得到、不重复提。

- **同一条对话**：现有的机制就够——开场「还在待定的提议」那一段每一轮都列着（带 id、哪一类、改的是谁），作者也在同一条对话里看得见那几张卡。
- **换了一条对话**：那两样都看不见。`read_chapter` 回包多一格 `pending_elsewhere`：别的对话里还待处理、动到这一章的提议（目标里写着这一章；设定卡写在这一章的
  故事时间那一刻；新卡的名字在这一章正文里；动已有的卡，那张卡的名字或别名在这一章正文里——没有时间点的书更新都提在 `origin`，靠的就是这一条）。
  同一条对话里改同一样东西的几条合成一行。一条都没有整格不出。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import backend.agent as agent_module
from backend.cards import create_concept
from backend.change_set import list_thread_items, reject_if_pending
from backend.storage import load_work, new_ulid

from .test_locks_ai import _registered

EARLIER = "thread-earlier-wrapup"
NOW = "thread-second-wrapup"


def _ctx(package: Path, thread_id: str) -> Any:
    return cast(Any, SimpleNamespace(deps=agent_module.AgentDeps(
        work=load_work(package), now_time_id="t3", focus={"kind": "chapter", "id": "c3"},
        package=str(package), thread_id=thread_id, round_id=f"round-{thread_id}",
    )))


def _propose(package: Path, thread_id: str, tool: str, **kwargs: Any) -> dict[str, Any]:
    function, _ = _registered()[tool]
    result = function(_ctx(package, thread_id), rationale="测试", **kwargs)
    assert "item" in result, result
    return cast(dict[str, Any], result)


def _read(package: Path, thread_id: str, chapter_id: str = "c3") -> dict[str, Any]:
    function, _ = _registered()["read_chapter"]
    return cast(dict[str, Any], asyncio.run(function(_ctx(package, thread_id), chapter_id)))


def _earlier_wrapup(package: Path) -> None:
    """上一次收尾（另一条对话）留下的六条：四条算动到 c3（沈砚两条描述、c3 章纲、新卡伍长），两条不算。"""
    _propose(package, EARLIER, "propose_outline", scope="chapter", id="c3", outline="雨夜收到青绫纸私信，南市起火。")
    _propose(package, EARLIER, "propose_card", action="set_description", id="k1", at="t3", description="沈砚：认出青绫纸。")
    _propose(package, EARLIER, "propose_card", action="add", title="伍长")
    # 不动 c3 的：别的章的章纲、正文里没出现的新卡。别的时刻那一条描述改的是沈砚（第 3 章里出场），同一张卡有一条算上它就算上（修 2）。
    _propose(package, EARLIER, "propose_outline", scope="chapter", id="c2", outline="名册被点。")
    _propose(package, EARLIER, "propose_card", action="set_description", id="k1", at="t2", description="沈砚：看名册。")
    _propose(package, EARLIER, "propose_card", action="add", title="陆九")


def test_another_thread_reading_the_chapter_sees_what_the_earlier_wrapup_left_pending(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    result = _read(seeded, NOW)
    assert result["time"]["id"] == "t3"
    listed = result["pending_elsewhere"]
    # 动到 c3 的三条，加上沈砚那张卡别的待处理提议（t2 那一刻的描述）：一张卡有一条算上，别的全都算上（修 2）。
    assert result["pending_elsewhere_total"] == 4
    assert sorted(kind for one in listed for kind in one["kinds"]) == ["card.add", "card.description", "card.description", "chapter.outline"]
    assert {one["target"] for one in listed} >= {"伍长"}
    assert all(one["thread"] for one in listed)
    assert result["pending_elsewhere_note"] == agent_module.PENDING_ELSEWHERE_NOTE


def test_the_same_thread_sees_them_through_the_existing_mechanism_not_this_field(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    result = _read(seeded, EARLIER)
    assert "pending_elsewhere" not in result
    # 开场那一段列着全部六条（带 id、类、改的是谁）：模型照它认得出哪几样已经提过。
    opening = agent_module._pending_with_ids(load_work(seeded), str(seeded), EARLIER)
    assert opening is not None and opening.count("id：") == 6


def test_nothing_pending_elsewhere_adds_nothing(seeded: Path) -> None:
    assert "pending_elsewhere" not in _read(seeded, NOW)
    # 别的对话里只有第 2 章的章纲：读第 1 章（t1、正文里没有那几样）一条都没动到，整格不出。
    # ~~读 c4（空章）~~：c4 的故事时间顺延到 t3，t3 那一刻的设定卡更新照「这一章那一刻」真算动到它。
    _propose(seeded, EARLIER, "propose_outline", scope="chapter", id="c2", outline="名册被点。")
    assert "pending_elsewhere" not in _read(seeded, NOW, "c1"), "c1 一条都没动到：整格不出"


def test_a_handled_proposal_drops_out(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    outline = next(item for item in list_thread_items(str(seeded), EARLIER) if item["kind"] == "chapter.outline"
                   and item["target"].get("chapter_id") == "c3")
    assert reject_if_pending(str(seeded), outline["id"])[0] is True
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 3
    assert "chapter.outline" not in {kind for one in result["pending_elsewhere"] for kind in one["kinds"]}


def test_updates_at_origin_count_when_the_card_is_named_in_the_chapter(seeded: Path) -> None:
    """没有时间点的书（作者的真书）：更新都提在 `origin`，不在这一章那一刻。改描述、补别名、关系卡改线上的字、新建关系卡各一条，名字（两头的名字）在这一章
    正文里出现的列出来；名字没在这一章出现的（程录事那几条）不列。"""
    _propose(seeded, EARLIER, "propose_card", action="set_description", id="k1", at="origin", description="沈砚：认得青绫纸。")
    _propose(seeded, EARLIER, "propose_card", action="set_aliases", id="k4", aliases=["北衙内库"])
    _propose(seeded, EARLIER, "propose_relation", action="set_value", id="rel2", value="隶属，夜巡")
    _propose(seeded, EARLIER, "propose_relation", action="add", a_id="k3", b_id="k4", value="出处")
    # 不列的：程录事不在第 3 章；沈砚—程录事那条关系的另一头不在。
    _propose(seeded, EARLIER, "propose_card", action="set_description", id="k5", at="origin", description="程录事：管档。")
    _propose(seeded, EARLIER, "propose_relation", action="set_value", id="rel1", value="起疑")
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 4
    # 关系卡改线上的字记成 `card.fields`（同补别名、改字段），新建关系卡是 `relation.add`。
    kinds = sorted(kind for one in result["pending_elsewhere"] for kind in one["kinds"])
    assert kinds == ["card.description", "card.fields", "card.fields", "relation.add"], kinds
    targets = " ".join(one["target"] for one in result["pending_elsewhere"])
    assert "程录事" not in targets


def test_a_field_change_on_a_named_card_counts(seeded: Path) -> None:
    """改字段（分类有字段才提得出，样书没有）：直接拿那一条的形状判，名字在正文里就算；不在不算。"""
    work = load_work(seeded)
    chapter = next(one for one in work["chapters"] if one["id"] == "c3")
    named = {"kind": "card.fields", "target": {"id": "k2", "kind": "concept"}, "payload": {"fields": {"品级": "从六品"}}}
    absent = {"kind": "card.fields", "target": {"id": "k5", "kind": "concept"}, "payload": {"fields": {"品级": "九品"}}}
    assert agent_module._touches_chapter(work, named, chapter, None) is True
    assert agent_module._touches_chapter(work, absent, chapter, None) is False


def test_several_changes_to_one_card_share_one_row(seeded: Path) -> None:
    """同一条对话里改同一张卡的几条合成一行（`kinds` 列着），总数照条数算：一张卡改得多，不占满 20 行的名额。"""
    _propose(seeded, EARLIER, "propose_card", action="set_description", id="k1", at="origin", description="沈砚：认得青绫纸。")
    _propose(seeded, EARLIER, "propose_card", action="set_aliases", id="k1", aliases=["沈大人"])
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 2
    [row] = result["pending_elsewhere"]
    assert sorted(row["kinds"]) == ["card.description", "card.fields"]


def _rows(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {one["target"]: one for one in result["pending_elsewhere"]}


def test_full_name_absent_short_name_from_a_pending_alias_lists_both_and_says_what_changes(seeded: Path) -> None:
    """照第二次真跑的形状（CONTROL 12-23 修 2）：没有时间点（都提在 `origin`）；卡名是全名「值夜伍长周七」，正文只叫「伍长」；一条补别名（带着「伍长」）
    + 一条改描述。补别名那一条靠新加的别名认上；改描述那一条正文里认不上卡名，但同一张卡有一条算上了，它也算上。`changes` 里看得见别名和描述新加的那一句开头。"""
    card = new_ulid()
    create_concept(seeded, {"id": card, "title": "值夜伍长周七", "type": "", "description": "巡夜司值夜的伍长。"})
    _propose(seeded, EARLIER, "propose_card", action="set_aliases", id=card, aliases=["伍长", "周伍长"])
    _propose(seeded, EARLIER, "propose_card", action="set_description", id=card, at="origin",
             description="巡夜司值夜的伍长。按旧例先报火班，再报沈砚。")
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 2
    row = _rows(result)["值夜伍长周七"]
    assert sorted(row["kinds"]) == ["card.description", "card.fields"]
    assert "别名：伍长、周伍长" in row["changes"]
    # 描述：只给新加的那几句（原来那一句不重复），开头约 60 字。
    assert "描述：按旧例先报火班，再报沈砚。" in row["changes"]
    assert len(row["changes"]) <= agent_module.PENDING_ELSEWHERE_CHANGE_LIMIT


def test_changes_say_what_each_kind_changes(seeded: Path) -> None:
    """章纲、新卡、关系线上的字各一句人话；说明那一句带「同一张卡、同一样已经在里面的不要再提」。"""
    _earlier_wrapup(seeded)
    _propose(seeded, EARLIER, "propose_relation", action="set_value", id="rel2", value="隶属，夜巡")
    result = _read(seeded, NOW)
    changes = " | ".join(one["changes"] for one in result["pending_elsewhere"])
    assert "章纲：雨夜收到青绫纸私信，南市起火。" in changes
    assert "新卡（未分类）：" in changes
    assert "线上的字：隶属，夜巡" in changes
    assert "同一张卡、同一样" in agent_module.PENDING_ELSEWHERE_NOTE


def test_a_long_row_stays_under_the_limit(seeded: Path) -> None:
    """一张卡改得多、描述很长：那一行 `changes` 截在 200 字以内。"""
    for index in range(6):
        _propose(seeded, EARLIER, "propose_card", action="set_description", id="k1", at="origin",
                 description=f"沈砚第{index}版：" + "认得青绫纸的浆色。" * 20)
    [row] = _read(seeded, NOW)["pending_elsewhere"]
    assert len(row["changes"]) <= agent_module.PENDING_ELSEWHERE_CHANGE_LIMIT
    assert row["changes"].endswith("…")


def test_a_card_counts_through_the_chapters_moment_and_brings_its_other_changes_along(seeded: Path) -> None:
    """程录事不在第 3 章正文里：它在第 3 章那一刻（t3）的描述更新照「这一章那一刻」算上；同一张卡另一条补别名（「程大人」也不在正文里）单看认不上，
    一张卡有一条算上、别的都算上，跟着列出来（修 2 第 1 条）。两条合一行。"""
    _propose(seeded, EARLIER, "propose_card", action="set_description", id="k5", at="t3", description="程录事：这一夜在北衙值房。")
    _propose(seeded, EARLIER, "propose_card", action="set_aliases", id="k5", aliases=["程大人"])
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 2
    [row] = result["pending_elsewhere"]
    assert row["target"] == "程录事"
    assert sorted(row["kinds"]) == ["card.description", "card.fields"]
    assert "别名：程大人" in row["changes"]

