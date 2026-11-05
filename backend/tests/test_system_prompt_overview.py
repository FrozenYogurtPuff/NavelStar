"""The system prompt opens with the big picture: what the assistant is, and how a work is built.

Author 2026-09-24: 「目前系统提示词中缺少对 overview 情况的说明……缺少层次感和大局观，如
大纲、计划节点是什么，计划节点和时间轴的关系，节拍是什么，设定卡是什么……系统可以做什么」.
Each concept is pinned as the whole sentence that explains it, not as a keyword that
happens to appear somewhere.
"""
from __future__ import annotations

import pytest

from backend import agent as agent_module

EXPLAINED = {
    "卷纲": "卷：把章分成几大段，每卷有卷纲，写这一卷要讲什么；书也可以不分卷。",
    "章纲": "章纲是作者写的「这一章要写什么」，动笔前先看。",
    "节拍": "节拍：一章里的节奏段落，每个节拍标出一段连续的正文，标题说这一段起什么作用，如铺垫、冲突、转折。",
    "故事线": "故事线：贯穿全书的一条情节线，如主线、一条感情线、一桩旧案。",
    "计划节点": "计划节点：挂在故事线上的情节安排，可以一层层往下细分，也可以挂到时间点上；写进正文的会标出写在哪几章，没写进的只是计划，不当成已经发生的事。",
    "时间点": "时间轴：故事内部的先后顺序，由时间点组成，可以分组；章、计划节点、设定卡的变化都挂在时间点上。",
    "此刻": "此刻：作者正在写的那个时间点。此刻之后的事还没发生，不许当成既成事实来写。",
    # 作者 10-06：删称谓（~~「别人怎么称呼他」~~）；关系线上的字（值）和卡上的分类分开，分类可带正文模板。
    "设定卡": "设定卡：概念卡（人物、地点、物件、势力……）和关系卡（两张概念卡之间的关系，线上写着值，如怀疑）；卡上可标一个分类（可带正文模板）。设定卡随故事时间变化：某一刻的描述、出场和退场的时刻都可能不同，所以读卡、改卡都要写明是哪一刻。",
    "参考资料": "参考资料：不随故事时间变化的写作参考，如风俗、职官制度、地图说明，每份写明什么时候该拿出来用。",
    # ~~「……动笔前先读。」~~：写作守则映射成一项常驻技能之后（`docs/skills-design.md` §3），每一轮整段带在开场清单里，
    # 和「可用技能」那一段、read_writing_rules 的说明是同一套说法（`test_skills.py` 钉着「别两套说法」）。~~每一轮都整段带在开场清单的
    # 【写作守则】那一段里~~：作者在上下文里取消勾选的那一条这一轮不带（单子 order-be-unticked-rules，CONTROL 11-06 定那一句；这一段有 1500 字的
    # 上限，比 read_writing_rules 那一句少「在上下文里」四个字）。
    "写作守则": "写作守则：作者给全书定的规矩，如人称、用词、禁忌。它是一项常驻技能：作者这一轮勾着的那几条带在开场清单的【写作守则】那一段里，每一条都要照做。",
}

WORKFLOWS = [
    "通读或拆书：先 list_chapters 列目录（全书的卷和卷纲在回包的 volumes 里），再按需 read_chapter；要补章纲就读完一章、用 propose_outline 提这一章的章纲；大范围的事不要只看一章就下结论。",
    "搭计划：先 list_story_lines 看有哪些故事线；一条都没有就先用 propose_story_line 提一条，再用 propose_plan_node 往线上挂计划节点，需要时挂到时间点上。",
    # 读前文先看章索引（第 1b 步，CONTROL 10-26 定的那一句）。
    "审稿、续写要读前文：先用 read_chapter_index 看摘要和关键事件定位，再按段号用 read_chapter 读原文。",
    # 长段新正文交接写（作者 10-26，单子 order-be-writer-model）：~~「……对照写作守则，再用 propose_text_change 提正文。」~~——超过 800 字的
    # 新正文 propose_text_change 不收了，照旧这么说会先撞一次退回；10-26 再改：先起草交接单、作者批准才写。
    "续写或改一段：read_chapter 读要改之处的前后几段，按此刻查会出场的人和物，对照写作守则；超过 800 字的新正文先用 draft_handoff 写交接单和交接笔记，作者批准后交给正文模型写，改一句、删几段用 propose_text_change。",
    "分卷：用 propose_volume 建卷（也能改名、排序），再用 propose_chapter 的 move 带 volume_id 把章移进去。",
    # 作者 09-27：「给一章划分节拍的时候，AI提议有可能会有空缺……上下之间不要留空隙，从开始到结尾占满」。
    "给一章划节拍：先 read_chapter 读完整章，再从第一段开始按正文先后逐个用 propose_beat 提。相邻两个节拍首尾相接，中间不留没有归属的段落；第一个节拍从这一章第一段开始，最后一个到这一章最后一段结束。每个节拍的 range_text 从它第一段的段首抄到最后一段的段尾。章里已经有节拍时，按 read_chapter 回包里的 beat_coverage 只给还空着的段落补节拍，或用 set_range 调已有节拍的范围；提完看返回里的提醒，还有空着的就接着补。",
]


def _prompts() -> list[str]:
    agent_module._agent = None
    return list(agent_module._get_agent()._system_prompts)


@pytest.mark.parametrize("concept", sorted(EXPLAINED))
def test_overview_explains_each_concept_in_a_whole_sentence(concept: str) -> None:
    assert EXPLAINED[concept] in _prompts()[0]


@pytest.mark.parametrize("workflow", WORKFLOWS)
def test_overview_sketches_the_common_workflows(workflow: str) -> None:
    assert workflow in _prompts()[0]


def test_overview_comes_first_says_what_the_assistant_does_and_stays_short() -> None:
    overview = _prompts()[0]
    assert overview.startswith(
        "你是 NavelStar 的写作协作助手，帮作者写长篇小说：读作品、找内容、出主意，"
        "把改动提成一条条提议记进变更清单，作者逐条采纳后才落进作品。"
    )
    assert len(overview) <= 1500


def test_prompt_names_tools_that_exist() -> None:
    agent_module._agent = None
    registered = set(agent_module._get_agent()._function_toolset.tools)
    prompt = "\n".join(_prompts())
    assert "semantic_search" not in prompt
    mentioned = {name for name in registered if name in prompt}
    assert {
        "list_chapters", "list_story_lines", "read_chapter", "propose_plan_node", "propose_text_change",
        "propose_story_line", "propose_outline", "propose_volume", "propose_chapter",
    } <= mentioned


def test_plan_restructuring_guidance_moved_out_of_the_overview_word_for_word() -> None:
    """调整大纲那一句（作者 10-07）：10-26 为了给「读前文先看章索引」腾地方、守住总说明 1500 字，从「常见的几种做法」挪到后面那一段系统提示，
    字一个没改。挪走的是位置，不是这句话：它还得在模型每一轮看到的系统提示里。"""
    sentence = (
        "调整大纲：propose_plan_node 的 indent、outdent、relocate 缩进、提级、换上级或换线，set_title、set_time 改标题、时间，"
        "edit_body 改正文；节点对上正文用 propose_text_ref。"
    )
    prompts = _prompts()
    assert sentence not in prompts[0]
    assert sentence in "\n".join(prompts[1:])
