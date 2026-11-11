"""锁定（作者 10-21）的 AI 那一侧：写入、提议一律挡，读的时候看得到「定版」。

> 落锁后ai工具将在这些内容上面只读，ai工具能够看到这些已经定版不能修改（只有用户本人通过前端能修改），并且ai工具在这些修改上的尝试都会回报错误。

- 名单从登记处算（`agent._register_tools`）：每一个登记的工具要么只读、要么写的东西不在能锁的那几种里、要么在下面的 `BLOCKED` 里有对着锁着
  的目标的调用——新加一个工具三样都不在就红。
- 每一个写入 / 提议工具、每一种 action 对锁着的目标都回那一句中文（普通的工具错误，`invalid_target`，不抛 `ModelRetry`）、不记提议、书不变。
- 正文提议：章锁着就挡；只锁了节拍的，改动范围碰到锁着的节拍那一截就挡、不碰放行。锁着的上一级里新增也挡。
- 读工具给锁着的那几样带 `locked`、「定版，只读」；开场那一段里那一句在。
"""
from __future__ import annotations

import asyncio
import inspect
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend import agent_tools
from backend.auto_step import pending_proposals
from backend.card_categories import update_category
from backend.handoff_store import list_handoffs
from backend.locks import LOCKED_NOTE, OPENING_LOCKS_LINE, PROPOSAL_TOUCHES, toggle_lock
from backend.materials import create_material
from backend.storage import load_work, new_ulid

from .conftest import run_agui_dispatch

ROOT = Path(__file__).resolve().parents[2]
THREAD = "locks-thread"

# 样例书《巡夜录》里锁上的那几样（各在各的一支上，互不规整掉）：第 3 章、卷二（第 7、8 章继承）、第 1 章的节拍「夜试」、故事线「北衙旧案」、
# 计划节点「青绫私信」（「南市放火」继承）、分组「青绫案发」（三个时间点继承）、设定卡「沈砚」整张、设定卡「青绫纸」「青绫抵司」那一版、
# 关系卡「沈砚—巡夜司」、参考资料「唐代巡夜职掌摘录」。
LOCKS: tuple[tuple[str, str, str | None], ...] = (
    ("chapter", "c3", None), ("volume", "v2", None), ("beat", "b1", None), ("story_line", "l2", None), ("plan_node", "n3", None),
    ("time_point", "sf3", None), ("card", "k1", None), ("card_version", "k3", "t3"), ("card", "rel2", None), ("material", "m1", None),
)

# 只读：不记提议、不改书。
READ_ONLY = {
    "offer_directions", "search_manuscript", "list_chapters", "list_story_lines", "list_card_categories", "read_timeline",
    "read_chapter", "read_card", "read_plan_node", "read_material", "read_note", "read_context_list", "read_writing_rules",
    "read_skill", "check_draft", "find_style_examples",
    # 读索引（第 1b 步，作者 10-26）：锁着的章照样给、标「定版，只读」。
    "read_chapter_index",
    # 查名字（第 2a 步）：只读名字表，不改书。
    "lookup_name",
    # 全书地图、未回收事项账（第 2b 步）：只读派生库，不改书。
    "read_book_map", "read_open_threads",
    # 同一处的每一版（单子 order-be-ai-sees-versions）：只读这条对话里的提议，不改书、不记提议。
    "read_proposal_versions",
    # 按轮号读这条对话前面的原话（单 33 第二步）：只读协作库，不改书、不记提议。
    "read_earlier_rounds",
}
# 记提议，但动的东西不在能锁的那几种里（单子：写作守则、笔记这一单不锁；书名也不在）。
NOT_LOCKABLE = {"propose_writing_rule", "propose_note", "propose_work_title"}

CHAPTER3 = "第3章「青绫纸」"
VOLUME2 = "卷「卷二 · 未名」"
SF3 = "分组「青绫案发」"

# (工具, 参数, 报错里该点到的那一样)。参数都是合规的：锁拿掉，这一条就记得进清单。
BLOCKED: list[tuple[str, dict[str, Any], str]] = [
    ("propose_text_change", {"chapter_id": "c3", "action": "replace_exact", "exact_text": "雨落到第三更才停", "new_text": "雨停了"}, CHAPTER3),
    ("propose_text_change", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 0, "head": "", "new_text": "开头。"}, CHAPTER3),
    # 起草交接单（作者 10-26 再改，单子 order-be-writer-model）：锁在存下来之前就查，挡下来什么都不存。
    ("draft_handoff", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 0, "head": "", "goal": "开头补一段",
                     "notes": {"approach": "接着写", "details": ["沈砚在场"]}}, CHAPTER3),
    ("draft_handoff", {"action": "new_chapter", "volume_id": "v2", "title": "新章", "goal": "写新的一章",
                     "notes": {"approach": "接着写", "details": ["沈砚在场"]}}, VOLUME2),
    ("propose_outline", {"scope": "chapter", "id": "c3", "outline": "改过的章纲"}, CHAPTER3),
    ("propose_outline", {"scope": "volume", "id": "v2", "outline": "改过的卷纲"}, VOLUME2),
    ("propose_chapter", {"action": "rename", "id": "c3", "title": "新名"}, CHAPTER3),
    ("propose_chapter", {"action": "move", "id": "c1", "volume_id": "v2", "after_id": None}, VOLUME2),
    ("propose_chapter", {"action": "remove", "id": "c8"}, "第8章「认纸」"),
    ("propose_chapter", {"action": "add", "volume_id": "v2", "title": "新章"}, VOLUME2),
    ("propose_chapter_structure", {"action": "split", "ids": ["c3"], "split_at_text": "「大人。」值夜的伍长", "new_title": "下半"}, CHAPTER3),
    ("propose_chapter_structure", {"action": "merge", "ids": ["c7", "c8"], "keep_id": "c7"}, "第7章「旧档重启」"),
    ("propose_volume", {"action": "rename", "id": "v2", "title": "新卷名"}, VOLUME2),
    ("propose_volume", {"action": "move", "id": "v2", "after_id": None}, VOLUME2),
    ("propose_beat", {"action": "add", "chapter_id": "c3", "title": "新节拍"}, CHAPTER3),
    ("propose_beat", {"action": "rename", "id": "b4", "title": "新标题"}, "节拍「雨停」"),
    ("propose_beat", {"action": "set_color", "id": "b1", "color": "#123456"}, "节拍「夜试」"),
    ("propose_beat", {"action": "set_range", "id": "b1", "range_text": None}, "节拍「夜试」"),
    ("propose_beat", {"action": "remove", "id": "b1"}, "节拍「夜试」"),
    ("propose_beat_structure", {"action": "split", "ids": ["b6"], "split_at_text": "「报。」沈砚把信收进袖里", "new_title": "后半"}, "节拍「南市火光」"),
    ("propose_beat_structure", {"action": "merge", "ids": ["b4", "b5"], "keep_id": "b4"}, "节拍「雨停」"),
    ("propose_story_line", {"action": "rename", "id": "l2", "title": "新线名"}, "故事线「北衙旧案」"),
    ("propose_story_line", {"action": "move", "id": "l2", "after_id": None}, "故事线「北衙旧案」"),
    ("propose_story_line", {"action": "set_description", "id": "l2", "description": "新描述"}, "故事线「北衙旧案」"),
    ("propose_story_line", {"action": "set_template", "id": "l2", "template": "情绪折线"}, "故事线「北衙旧案」"),
    ("propose_plan_node", {"action": "add", "line_id": "l2", "title": "新节点", "body": "正文"}, "故事线「北衙旧案」"),
    ("propose_plan_node", {"action": "add", "line_id": "l1", "parent_id": "n3", "title": "新子节点", "body": "正文"}, "计划节点「青绫私信」"),
    ("propose_plan_node", {"action": "edit_body", "id": "n4", "body": "新正文"}, "计划节点「南市放火」"),
    ("propose_plan_node", {"action": "set_title", "id": "n3", "title": "新标题"}, "计划节点「青绫私信」"),
    ("propose_plan_node", {"action": "set_time", "id": "n3", "time_point_id": "t1"}, "计划节点「青绫私信」"),
    ("propose_plan_node", {"action": "move", "id": "n3", "after_id": None}, "计划节点「青绫私信」"),
    ("propose_plan_node", {"action": "indent", "id": "n6"}, "计划节点「青绫私信」"),
    ("propose_plan_node", {"action": "outdent", "id": "n4"}, "计划节点「南市放火」"),
    ("propose_plan_node", {"action": "relocate", "id": "n1", "line_id": "l2"}, "故事线「北衙旧案」"),
    ("propose_plan_node", {"action": "remove", "id": "n4"}, "计划节点「南市放火」"),
    ("propose_text_ref", {"action": "add", "node_id": "n3", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "计划节点「青绫私信」"),
    ("propose_text_ref", {"action": "update", "node_id": "n3", "ref_id": "ref-n3-1", "from_chapter_id": "c3", "to_chapter_id": "c4"}, "计划节点「青绫私信」"),
    ("propose_text_ref", {"action": "remove", "node_id": "n3", "ref_id": "ref-n3-1"}, "计划节点「青绫私信」"),
    ("propose_time_point", {"action": "edit", "id": "t4", "title": "新名"}, "时间点「南市火后」"),
    ("propose_time_point", {"action": "move", "id": "t4", "parent_id": "sf2", "after_id": None}, "时间点「南市火后」"),
    ("propose_time_point", {"action": "move", "id": "t1", "parent_id": "sf3", "after_id": None}, SF3),
    ("propose_time_point", {"action": "add", "parent_id": "sf3", "title": "新时刻"}, SF3),
    ("propose_time_point", {"action": "add_folder", "parent_id": "sf3", "title": "新分组"}, SF3),
    ("propose_time_point", {"action": "remove", "id": "t5"}, "时间点「结案前夜」"),
    ("propose_time_point", {"action": "dissolve", "id": "sf3"}, SF3),
    ("propose_card", {"action": "rename", "id": "k1", "title": "沈砚之"}, "设定卡「沈砚」"),
    ("propose_card", {"action": "set_description", "id": "k1", "at": "origin", "description": "新描述"}, "设定卡「沈砚」最初那一版"),
    ("propose_card", {"action": "set_existence", "id": "k1", "at": "t2", "exists_from": "t2", "exists_until": "unchanged"}, "设定卡「沈砚」"),
    ("propose_card", {"action": "set_type", "id": "k1", "card_type": "势力"}, "设定卡「沈砚」"),
    ("propose_card", {"action": "set_aliases", "id": "k1", "aliases": ["砚"]}, "设定卡「沈砚」"),
    ("propose_card", {"action": "remove", "id": "k1"}, "设定卡「沈砚」"),
    ("propose_card", {"action": "set_description", "id": "k3", "at": "t3", "description": "新的那一版"}, "设定卡「青绫纸」「青绫抵司」那一版"),
    ("propose_card", {"action": "remove", "id": "k2"}, "关系卡「沈砚—巡夜司」"),
    ("propose_relation", {"action": "set_value", "id": "rel2", "value": "隶属于"}, "关系卡「沈砚—巡夜司」"),
    ("propose_relation", {"action": "set_aliases", "id": "rel2", "aliases": ["上下级"]}, "关系卡「沈砚—巡夜司」"),
    ("propose_relation", {"action": "set_ends", "id": "rel2", "a_id": "k1", "b_id": "k4"}, "关系卡「沈砚—巡夜司」"),
    ("propose_relation", {"action": "remove", "id": "rel2"}, "关系卡「沈砚—巡夜司」"),
    ("propose_card_category", {"action": "rename", "id": "<人物>", "name": "角色"}, "设定卡「沈砚」"),
    ("propose_card_category", {"action": "set_fields", "id": "<人物>", "fields": [agent_module.TemplateFieldArg(name="籍贯", type="text")]},
     "设定卡「沈砚」"),
    ("propose_material", {"action": "edit", "id": "m1", "title": "新名"}, "参考资料「唐代巡夜职掌摘录」"),
    ("propose_material", {"action": "move", "id": "m1", "after_id": "m2"}, "参考资料「唐代巡夜职掌摘录」"),
    # 样例书自带的那两份资料本来就不提议删（删了撤回建不回同一份），删的那一条对着作者自己建的一份。
    ("propose_material", {"action": "remove", "id": "<作者自己的资料>"}, "参考资料「作者自己的资料」"),
]

# 锁着的旁边、没锁的：照旧记得进清单（挡的只是锁着的那一样）。
ALLOWED: list[tuple[str, dict[str, Any]]] = [
    ("propose_chapter", {"action": "rename", "id": "c1", "title": "入司之夜"}),  # 第 1 章里锁着一个节拍，改章名不碰它
    ("propose_beat", {"action": "move", "id": "b2", "after_id": None}),  # 同一章里没锁的那一个节拍
    ("propose_card", {"action": "set_description", "id": "k3", "at": "origin", "description": "最初那一版改一改"}),  # 只锁了 t3 那一版
    ("propose_relation", {"action": "add", "a_id": "k1", "b_id": "k4", "value": "常去"}),  # 新关系卡不在锁里，哪怕一端锁着
    ("propose_card_category", {"action": "set_template", "id": "<人物>", "template": "籍贯："}),  # 正文模板只管新建的卡
    ("propose_time_point", {"action": "edit", "id": "t1", "title": "入司那一夜"}),
    ("propose_material", {"action": "edit", "id": "m2", "title": "笺纸笔记"}),
    ("propose_writing_rule", {"action": "add", "text": "不写心理独白"}),
]


class _Registry:
    """记下 `_register_tools` 登记了哪几个工具、各是不是 sequential（写清单的那几个按先后跑）。"""

    def __init__(self) -> None:
        self.tools: dict[str, tuple[Any, bool]] = {}

    def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
        self.tools[name] = (function, sequential)


def _registered() -> dict[str, tuple[Any, bool]]:
    registry = _Registry()
    agent_module._register_tools(registry)
    return registry.tools


def test_every_registered_tool_is_read_only_unlockable_or_has_a_call_against_a_locked_target() -> None:
    """名单从登记处算：新加一个工具，三样都不在就红（它对锁着的东西会不会被挡，得在 `BLOCKED` 里写一条证明）。"""
    tools = _registered()
    blocked = {tool for tool, _, _ in BLOCKED} | {"decide_proposals"}
    assert not (READ_ONLY & NOT_LOCKABLE) and not (READ_ONLY & blocked) and not (NOT_LOCKABLE & blocked)
    assert set(tools) == READ_ONLY | NOT_LOCKABLE | blocked
    # 再拿登记处自己那一格对一遍：写清单的都登记成 sequential，只读的都不是。
    assert {name for name, (_, sequential) in tools.items() if sequential} == NOT_LOCKABLE | blocked


def test_every_kind_of_proposal_has_a_row_saying_what_it_touches() -> None:
    """69 类提议各有一行（`locks.PROPOSAL_TOUCHES`）；新加一类提议不进这张表就红。"""
    kinds = json.loads((ROOT / "contracts" / "proposal-payloads.json").read_text(encoding="utf-8"))["kinds"]
    assert set(PROPOSAL_TOUCHES) == set(kinds)


@pytest.fixture
def locked(seeded: Path) -> Path:
    material_id = new_ulid()
    create_material(str(seeded), {"id": material_id, "position": 2, "title": "作者自己的资料", "useWhen": "", "body": "自己记的"})
    for kind, target_id, version in (*LOCKS, ("material", material_id, None)):
        toggle_lock(seeded, kind, target_id, version)
    assert len(load_work(seeded)["locks"]) == len(LOCKS) + 1
    return seeded


def _deps(package: Path) -> agent_module.AgentDeps:
    return agent_module.AgentDeps(work=load_work(package), now_time_id="t2", focus={"kind": "chapter", "id": "c3"},
                                  package=str(package), thread_id=THREAD, round_id="round-1", can_decide=True)


def _items(package: Path) -> list[dict[str, Any]]:
    path = package / "collab.sqlite3"
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path)) as conn:
        conn.row_factory = sqlite3.Row
        if conn.execute("SELECT 1 FROM sqlite_master WHERE name='change_item'").fetchone() is None:
            return []
        return [dict(row) for row in conn.execute("SELECT kind, status FROM change_item")]


def _resolved(package: Path, kwargs: dict[str, Any]) -> dict[str, Any]:
    """`<人物>` 换成那一类分类的 id、`<作者自己的资料>` 换成那一份资料的 id（都是现铸的）。"""
    work = load_work(package)
    named = {row["name"]: row["id"] for row in work["cardCategories"] if row["kind"] == "concept"}
    named.update({row["title"]: row["id"] for row in work["materials"]})
    return {key: named[value[1:-1]] if isinstance(value, str) and value.startswith("<") else value for key, value in kwargs.items()}


def _call(package: Path, tool: str, kwargs: dict[str, Any]) -> dict[str, Any]:
    function, _ = _registered()[tool]
    context = cast(Any, SimpleNamespace(deps=_deps(package)))
    if tool == "propose_text_change" and "chapter_id" in kwargs:
        # 同真模型：按段号换 / 删之前这一轮先读过那一章（这一轮没读过的那几段退回，CONTROL 11-03 堵 H1 口子 1）。
        asyncio.run(_registered()["read_chapter"][0](context, kwargs["chapter_id"]))
    result = function(context, **{"rationale": "测试", **_resolved(package, kwargs)})
    # 万一登记的是 async 的工具（`decide_proposals` 那种）。
    if inspect.iscoroutine(result):
        result = asyncio.run(result)
    return cast(dict[str, Any], result)


def _book(package: Path) -> dict[str, Any]:
    work = load_work(package)
    work.pop("revision")
    return work


@pytest.mark.parametrize(("tool", "kwargs", "name"), BLOCKED, ids=[f"{tool}:{kwargs['action']}" if "action" in kwargs else f"{tool}:{kwargs.get('scope')}" for tool, kwargs, _ in BLOCKED])
def test_each_write_tool_refuses_a_locked_target_with_the_sentence_and_records_nothing(
    locked: Path, tool: str, kwargs: dict[str, Any], name: str,
) -> None:
    before = _book(locked)
    result = _call(locked, tool, kwargs)
    # 变异点：这一类不查锁，这里是「已记入清单第 1 条」；用 ModelRetry 报，这里直接抛出来。
    assert result.get("error") == "invalid_target", result
    message = str(result["message"])
    assert "定版" in message and f"『{name}』" in message and "别再对它提议" in message, message
    assert _items(locked) == []
    assert _book(locked) == before


@pytest.mark.parametrize(("tool", "kwargs"), ALLOWED, ids=[f"{tool}:{kwargs['action']}" for tool, kwargs in ALLOWED])
def test_what_is_not_locked_is_still_proposed(locked: Path, tool: str, kwargs: dict[str, Any]) -> None:
    result = _call(locked, tool, kwargs)
    assert "error" not in result, result
    assert len(_items(locked)) == 1


@pytest.fixture
def beat_locked(seeded: Path) -> Path:
    """只锁第 3 章的节拍「未拆的信」（第 2 段）。第 3 章：第 1 段是「雨停」，第 2 段「未拆的信」，第 3–5 段「南市火光」，第 6、7 段不在节拍里。"""
    toggle_lock(seeded, "beat", "b5")
    return seeded


def _head(package: Path, number: int) -> str:
    chapter = next(item for item in load_work(package)["chapters"] if item["id"] == "c3")
    paragraphs = [part for part in str(chapter["text"]).split("\n\n") if part]
    return "" if number == 0 else paragraphs[number - 1][:12]


@pytest.mark.parametrize(("change", "blocked"), [
    ({"action": "replace_range", "from_paragraph": 2, "to_paragraph": 2}, True),
    ({"action": "replace_range", "from_paragraph": 1, "to_paragraph": 3}, True),
    ({"action": "delete_range", "from_paragraph": 2, "to_paragraph": 2}, True),
    ({"action": "insert_after", "after_paragraph": 1}, True),  # 插在第 1、2 段之间：挨着锁着的那一截
    ({"action": "insert_after", "after_paragraph": 2}, True),
    ({"action": "replace_exact", "exact_text": "这种纸只在北衙内库里有"}, True),
    ({"action": "replace_range", "from_paragraph": 3, "to_paragraph": 3}, False),
    ({"action": "replace_range", "from_paragraph": 6, "to_paragraph": 7}, False),
    ({"action": "delete_range", "from_paragraph": 1, "to_paragraph": 1}, False),
    ({"action": "insert_after", "after_paragraph": 3}, False),
    ({"action": "insert_after", "after_paragraph": 7}, False),
    ({"action": "replace_exact", "exact_text": "巡夜司不查文官私信"}, False),
], ids=lambda value: json.dumps(value, ensure_ascii=False) if isinstance(value, dict) else str(value))
def test_a_text_change_is_refused_only_where_it_touches_a_locked_beat(beat_locked: Path, change: dict[str, Any], blocked: bool) -> None:
    number = change.get("from_paragraph", change.get("after_paragraph"))
    args: dict[str, Any] = {"chapter_id": "c3", "new_text": "改过的一段。", **change}
    if number is not None:
        args["head"] = _head(beat_locked, int(number))
    if change["action"] == "delete_range":
        args["new_text"] = ""
    result = _call(beat_locked, "propose_text_change", args)
    if blocked:
        assert result.get("error") == "invalid_target" and "『节拍「未拆的信」』" in str(result["message"]), result
        assert _items(beat_locked) == []
    else:
        assert "error" not in result, result
        assert len(_items(beat_locked)) == 1


# 段号是叠完那一份的（read_chapter 给 AI 的那一份，叠着这条对话里还没采纳的提议；单子 order-be-merged-paragraph-proposals）、锁按书量：
# 记提议之前换算回书里的段再量（`agent_tools.book_lock_target`）。
BLOCK = "块一甲。\n块一乙。\n块一丙。"


def _merged_head(package: Path, chapter_id: str, number: int) -> str:
    result = agent_tools.read_chapter(load_work(package), chapter_id, None, package=str(package), thread_id=THREAD)
    return str(result["paragraphs"][number - 1])[:12]


def _first_block(package: Path) -> None:
    """第一块插在第 3 章最前（碰到书里第 1 段「雨停」，不在锁里，照记）：叠完以后书里第 n 段是第 n+3 段。"""
    first = _call(package, "propose_text_change", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 0, "head": "", "new_text": BLOCK})
    assert "error" not in first, first


@pytest.mark.parametrize(("change", "blocked"), [
    ({"action": "replace_range", "from_paragraph": 5, "to_paragraph": 5}, True),  # 叠完的第 5 段 = 书里第 2 段（锁着的那一拍）
    ({"action": "insert_after", "after_paragraph": 4}, True),  # 叠完的第 4、5 段之间 = 书里第 1、2 段之间：挨着锁着的那一截
    ({"action": "replace_range", "from_paragraph": 2, "to_paragraph": 2}, False),  # 第一块写的：在书里第 1 段前面，碰到的是第 1 段
    ({"action": "replace_range", "from_paragraph": 6, "to_paragraph": 8}, False),  # 书里第 3–5 段
], ids=lambda value: json.dumps(value, ensure_ascii=False) if isinstance(value, dict) else str(value))
def test_a_paragraph_numbered_after_a_pending_block_is_measured_against_the_book(beat_locked: Path, change: dict[str, Any], blocked: bool) -> None:
    """只锁了第 3 章的节拍「未拆的信」（书里第 2 段），整章没锁。第一块插在最前以后，第二块的段号照叠完那一份给：落在锁里挡、落在锁外照记
    （刀：不换算、直接拿叠完的段号量书 → 前三条都红）。"""
    _first_block(beat_locked)
    number = int(change.get("from_paragraph") or change["after_paragraph"])
    result = _call(beat_locked, "propose_text_change",
                   {"chapter_id": "c3", "new_text": "改过的一段。", "head": _merged_head(beat_locked, "c3", number), **change})
    if blocked:
        assert result.get("error") == "invalid_target" and "『节拍「未拆的信」』" in str(result["message"]), result
        assert len(_items(beat_locked)) == 1
    else:
        assert "error" not in result, result
        assert len(_items(beat_locked)) == 2


def test_a_handoff_numbered_after_a_pending_block_is_measured_against_the_book(beat_locked: Path) -> None:
    """起草交接单（check_spot）那一道同一个量法：叠完的第 4、5 段之间挨着锁着的那一拍 → 挡，什么都不存。"""
    _first_block(beat_locked)
    result = _call(beat_locked, "draft_handoff", {
        "chapter_id": "c3", "action": "insert_after", "after_paragraph": 4, "head": _merged_head(beat_locked, "c3", 4), "goal": "补一段",
        "notes": {"approach": "接着写", "details": ["沈砚在场"]}})
    assert result.get("error") == "invalid_target" and "『节拍「未拆的信」』" in str(result["message"]), result
    assert list_handoffs(beat_locked, THREAD) == [] and len(_items(beat_locked)) == 1


def test_a_recorded_paragraph_proposal_after_a_pending_block_is_measured_against_the_book_when_decided(seeded: Path) -> None:
    """记下来以后作者才锁（单子 order-be-chained-paragraph-ui 第 3 条）：没锁时先记三条——第一块插在第 3 章最前（三段），第二条换掉叠完的第 5 段
    （= 书里第 2 段），第三条换掉叠完的第 2 段（第一块写的）。然后作者锁了节拍「未拆的信」（书里第 2 段）。AI 拍板（`decide_proposals`）、
    自动模式列待处理那一张表，第二条说锁着、第三条说没锁（刀：拿叠完的段号直接量书 → 两条都说反）。"""
    _first_block(seeded)
    second = _call(seeded, "propose_text_change", {"chapter_id": "c3", "action": "replace_range", "from_paragraph": 5, "to_paragraph": 5,
                                                   "head": _merged_head(seeded, "c3", 5), "new_text": "换掉书里第二段。"})["item"]
    third = _call(seeded, "propose_text_change", {"chapter_id": "c3", "action": "replace_range", "from_paragraph": 2, "to_paragraph": 2,
                                                  "head": _merged_head(seeded, "c3", 2), "new_text": "换掉第一块的第二段。"})["item"]
    # 第四条又插在叠完的第 1 段后面：叠完整张清单以后，书里第 2 段往后挪了一段——第二条的段号只对着排在它前面的那几条（刀：量的时候把后面的
    # 也叠上 → 第二条说没锁）。不插在最前：和第一块同一个落点（同一轮），两条会并成候选、谁都不叠。
    fourth = _call(seeded, "propose_text_change", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 1,
                                                   "head": _merged_head(seeded, "c3", 1), "new_text": "开头再补一段。"})
    assert "error" not in fourth, fourth
    toggle_lock(seeded, "beat", "b5")
    work = load_work(seeded)
    assert "『节拍「未拆的信」』" in str(agent_tools.thread_item_lock_message(work, str(seeded), THREAD, second))
    assert agent_tools.thread_item_lock_message(work, str(seeded), THREAD, third) is None
    listed = {one["id"]: one["locked"] for one in pending_proposals(str(seeded), THREAD)}
    assert "『节拍「未拆的信」』" in str(listed[second["id"]]) and listed[third["id"]] is None
    decided = asyncio.run(agent_module._decide_one(_deps(seeded), "call-1", agent_module.DecisionArg(item_id=second["id"], decision="reject"), set()))
    assert decided["outcome"] == "skipped" and "『节拍「未拆的信」』" in decided["message"], decided
    rejected = asyncio.run(agent_module._decide_one(_deps(seeded), "call-2", agent_module.DecisionArg(item_id=third["id"], decision="reject"), set()))
    assert rejected["outcome"] == "rejected", rejected


def test_after_a_pending_change_by_quoted_text_the_numbers_cannot_be_mapped_and_a_locked_beat_refuses(beat_locked: Path) -> None:
    """这一章先有一条老写法（抄原文当锚点）的待定提议：叠完的段号换算不回书里的段。这一章有锁着的节拍 → 不管落在哪都挡，那一句说实话（是换算
    不出来才挡的）；没有锁着节拍的那一章照记。刀：老写法也当换算得出（照原位量）→ 第一处红。"""
    quoted = _call(beat_locked, "propose_text_change",
                   {"chapter_id": "c3", "action": "replace_exact", "exact_text": "巡夜司不查文官私信", "new_text": "巡夜司从不查文官私信"})
    assert "error" not in quoted, quoted
    result = _call(beat_locked, "propose_text_change", {"chapter_id": "c3", "action": "replace_range", "from_paragraph": 7, "to_paragraph": 7,
                                                        "head": _merged_head(beat_locked, "c3", 7), "new_text": "改过的一段。"})
    assert result.get("error") == "invalid_target", result
    message = str(result["message"])
    assert "『节拍「未拆的信」』" in message and "抄原文当锚点" in message and "换算不回书里的位置" in message, message
    assert len(_items(beat_locked)) == 1
    other = _call(beat_locked, "propose_text_change", {"chapter_id": "c1", "action": "replace_exact", "exact_text": "没有月亮", "new_text": "月亮被云遮了"})
    after = _call(beat_locked, "propose_text_change", {"chapter_id": "c1", "action": "insert_after", "after_paragraph": 1,
                                                       "head": _merged_head(beat_locked, "c1", 1), "new_text": "接着一段。"})
    assert "error" not in other and "error" not in after, (other, after)
    assert len(_items(beat_locked)) == 3


# ---------------------------------------------------------------------------
# 锁的两个洞（fe 做锁定界面时读代码看出来的，CONTROL 10-21 派单按类查全）：锁着的父级挡不住「往里加新的」、删父级漏看底下锁着的
# ---------------------------------------------------------------------------

# (只上这一把锁, 工具, 参数, 报错里该点到的那一样)。每条一本新的样例书。参数都合规：锁的是别的东西时，这一条记得进清单（下一条测试钉着）。
HOLES: list[tuple[tuple[str, str, str | None], str, dict[str, Any], str]] = [
    # 往锁着的父级里加新的：整张卡锁着，给它加它还没有的那一版。沈砚只有最初那一版和「青绫抵司」那一版，没有「入司夜」那一版；
    # 关系卡「沈砚—巡夜司」只有最初那一版。
    (("card", "k1", None), "propose_card", {"action": "set_description", "id": "k1", "at": "t1", "description": "入司那夜的沈砚"}, "设定卡「沈砚」"),
    (("card", "k1", None), "propose_card", {"action": "set_fields", "id": "k1", "at": "t1", "fields": {"身份": "巡夜人"}}, "设定卡「沈砚」"),
    (("card", "rel2", None), "propose_card", {"action": "set_description", "id": "rel2", "at": "t2", "description": "名册被点之后"},
     "关系卡「沈砚—巡夜司」"),
    # 删父级连带删掉底下的：删分组，分组底下「青绫抵司」上「青绫纸」那一版锁着（分组「青绫案发」、它的上一级「卷一 · 青绫」都没锁）。
    (("card_version", "k3", "t3"), "propose_time_point", {"action": "remove", "id": "sf3"}, "设定卡「青绫纸」「青绫抵司」那一版"),
    (("card_version", "k3", "t3"), "propose_time_point", {"action": "remove", "id": "sf2"}, "设定卡「青绫纸」「青绫抵司」那一版"),
    # 同一类：删时间点，采纳时（`timeline.delete_time_node`）把锁着的东西上指着这一刻的那一格清掉。
    (("plan_node", "n3", None), "propose_time_point", {"action": "remove", "id": "t3"}, "计划节点「青绫私信」"),  # 节点的时间点是这一刻
    (("chapter", "c3", None), "propose_time_point", {"action": "remove", "id": "t3"}, "第3章「青绫纸」"),  # 章的时间点是这一刻
    (("card", "k5", None), "propose_time_point", {"action": "remove", "id": "t3"}, "设定卡「程录事」"),  # 程录事在这一刻登场
    (("plan_node", "n8", None), "propose_time_point", {"action": "remove", "id": "t4"}, "计划节点「核心诡计 · 青绫辨伪」"),  # 它第 4 段对应正文记着这一刻
    # 同一类：删章，采纳时（`manuscript.delete_chapter`）计划节点上指着这一章的对应正文跟着删。
    (("plan_node", "n8", None), "propose_chapter", {"action": "remove", "id": "c6"}, "计划节点「核心诡计 · 青绫辨伪」"),
]
HOLE_IDS = [f"{lock[0]}:{tool}:{kwargs['action']}:{kwargs['id']}" for lock, tool, kwargs, _ in HOLES]


def _with_identity_field(package: Path) -> None:
    """「人物」那一类加一格「身份」（样例书的分类都没有字段），set_fields 那一条才写得进去。"""
    people = next(row for row in load_work(package)["cardCategories"] if row["kind"] == "concept" and row["name"] == "人物")
    update_category(package, str(people["id"]), {"fields": [{"id": new_ulid(), "name": "身份", "type": "text", "options": []}]})


@pytest.mark.parametrize(("lock", "tool", "kwargs", "name"), HOLES, ids=HOLE_IDS)
def test_a_proposal_that_adds_under_or_cascades_into_something_locked_is_refused(
    seeded: Path, lock: tuple[str, str, str | None], tool: str, kwargs: dict[str, Any], name: str,
) -> None:
    _with_identity_field(seeded)
    toggle_lock(seeded, *lock)
    before = _book(seeded)
    result = _call(seeded, tool, kwargs)
    # 变异点：新的一版只查那一版自己、删分组只查分组自己那一刻，这里是「已记入清单第 1 条」。
    assert result.get("error") == "invalid_target", result
    message = str(result["message"])
    assert "定版" in message and f"『{name}』" in message and "别再对它提议" in message, message
    assert _items(seeded) == []
    assert _book(seeded) == before


@pytest.mark.parametrize(("lock", "tool", "kwargs", "name"), HOLES, ids=HOLE_IDS)
def test_the_same_proposals_go_through_when_only_something_else_is_locked(
    seeded: Path, lock: tuple[str, str, str | None], tool: str, kwargs: dict[str, Any], name: str,
) -> None:
    _with_identity_field(seeded)
    toggle_lock(seeded, "material", "m1")
    result = _call(seeded, tool, kwargs)
    assert "error" not in result, result
    assert len(_items(seeded)) == 1


def test_deciding_a_pending_proposal_whose_target_got_locked_leaves_it_pending(seeded: Path) -> None:
    """已经记下的待处理提议，目标后来被锁了：AI 采纳、拒绝都不动它，照那一句说为什么（前端那一侧「应用」灰掉是下一单）。"""
    first = _call(seeded, "propose_chapter", {"action": "rename", "id": "c3", "title": "新名"})
    second = _call(seeded, "propose_material", {"action": "edit", "id": "m1", "title": "新名"})
    toggle_lock(seeded, "chapter", "c3")
    toggle_lock(seeded, "material", "m1")
    function, _ = _registered()["decide_proposals"]
    decisions = [agent_module.DecisionArg(item_id=first["item"]["id"], decision="adopt"),
                 agent_module.DecisionArg(item_id=second["item"]["id"], decision="reject")]
    result = asyncio.run(function(cast(Any, SimpleNamespace(deps=_deps(seeded), tool_call_id="call-1")), decisions))
    outcomes = result["results"]
    assert [one["outcome"] for one in outcomes] == ["skipped", "skipped"], outcomes
    assert f"『{CHAPTER3}』" in outcomes[0]["message"] and "定版" in outcomes[0]["message"]
    assert "『参考资料「唐代巡夜职掌摘录」』" in outcomes[1]["message"]
    assert [item["status"] for item in _items(seeded)] == ["pending", "pending"]


# ---------------------------------------------------------------------------
# 读的时候看得到
# ---------------------------------------------------------------------------


def _read(package: Path, tool: str, **kwargs: Any) -> dict[str, Any]:
    function, _ = _registered()[tool]
    result = function(cast(Any, SimpleNamespace(deps=_deps(package))), **kwargs)
    return cast(dict[str, Any], asyncio.run(result) if inspect.iscoroutine(result) else result)


MARK = {"locked": True, "locked_note": LOCKED_NOTE}


def _marked(entry: dict[str, Any]) -> bool:
    if "locked" not in entry:
        return False
    assert {key: entry[key] for key in MARK} == MARK, entry
    return True


def test_read_tools_mark_what_is_locked_and_leave_the_rest_as_it_was(locked: Path) -> None:
    listed = _read(locked, "list_chapters")
    assert {item["id"] for item in listed["items"] if _marked(item)} == {"c3", "c7", "c8"}
    assert {volume["id"] for volume in listed["volumes"] if _marked(volume)} == {"v2"}

    chapter = _read(locked, "read_chapter", chapter_id="c3")
    assert _marked(chapter) and all(_marked(beat) for beat in chapter["beats"])
    chapter = _read(locked, "read_chapter", chapter_id="c1")
    assert not _marked(chapter)
    assert {beat["id"] for beat in chapter["beats"] if _marked(beat)} == {"b1"}

    card = _read(locked, "read_card", id="k1", at="now", include=["current", "versions"])
    assert _marked(card) and all(_marked(version) for version in card["versions"])
    card = _read(locked, "read_card", id="k3", at="now", include=["current", "versions"], version_at_ids=["origin", "t3"])
    assert not _marked(card)
    assert [version["at"]["id"] for version in card["versions"] if _marked(version)] == ["t3"]
    versions = _read(locked, "read_card", id="k1", at="now", include=["versions"], version_at_ids=["origin", "t3"])
    assert _marked(versions) and all(_marked(version) for version in versions["versions"])

    assert _marked(_read(locked, "read_material", title_or_id="m1"))
    assert not _marked(_read(locked, "read_material", title_or_id="m2"))

    lines = {line["id"]: line for line in _read(locked, "list_story_lines")["lines"]}
    assert _marked(lines["l2"]) and not _marked(lines["l1"])
    assert {node["id"] for node in lines["l1"]["top_nodes"] if _marked(node)} == {"n3"}
    assert all(_marked(node) for node in lines["l2"]["top_nodes"])

    timeline = _read(locked, "read_timeline")
    assert {entry["id"] for entry in timeline["timeline"] if _marked(entry)} == {"sf3", "t3", "t4", "t5"}
    assert _marked(_read(locked, "read_timeline", at="t4")["at"])

    assert _marked(_read(locked, "read_plan_node", title_or_id="n4"))
    assert not _marked(_read(locked, "read_plan_node", title_or_id="n1"))


def test_without_locks_the_read_tools_say_nothing_about_locks(seeded: Path) -> None:
    for tool, kwargs in (("list_chapters", {}), ("read_chapter", {"chapter_id": "c3"}), ("read_material", {"title_or_id": "m1"}),
                         ("read_card", {"id": "k1", "at": "now", "include": ["current", "versions"]}), ("list_story_lines", {}),
                         ("read_timeline", {}), ("read_plan_node", {"title_or_id": "n4"})):
        assert "locked" not in json.dumps(_read(seeded, tool, **kwargs), ensure_ascii=False), tool


def _instructions(package: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    seen: list[Any] = []

    async def stream_function(messages: list[Any], _info: Any):
        seen.extend(messages)
        yield "好"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, _ = run_agui_dispatch(package, THREAD, f"run-{len(seen)}", "问", "", {"kind": "chapter", "id": "c3"})
    assert status == 200
    return [message for message in seen if isinstance(message, ModelRequest)][-1].instructions or ""


def test_the_round_opening_says_what_locked_means_only_when_the_book_has_locks(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert OPENING_LOCKS_LINE not in _instructions(seeded, monkeypatch)
    toggle_lock(seeded, "chapter", "c3")
    assert OPENING_LOCKS_LINE in _instructions(seeded, monkeypatch)
