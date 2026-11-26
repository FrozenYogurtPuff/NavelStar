"""外面的 AI 工具经 MCP 连进来时，程序交给它的那几段话（作者 11-25：「这些原有的提示词或者流程仍然能被harness所明确并遵从，不要让它们看不懂随便
乱搞」；设计 docs/ai-decide/design-mcp.md 原则 P3、第七节）。

- **MCP 说明**（`INSTRUCTIONS`，握手 / discover 时交出去，三家都放进它的系统提示）：Claude Code 只留前 4096 字、Codex 要「前 512 字自成一体」，
  所以前 512 字是那四条（`HEAD`），全文不超过 4096 字（`test_mcp.py` 钉住）。中间「作品怎么组织、常见几种做法」那一段**从网页那一路的
  `agent.SYSTEM_OVERVIEW` 照搬**，只换外面那一路说法不同的两行（`OVERVIEW_SWAPS`，每一处原文必须恰好出现一次，不然这里一导入就报错）：两份
  共用的话不会漂。
- **工具说明里的「见系统提示」**（`DESCRIPTION_SWAPS`）：外面的模型看不到我们的系统提示，那 19 处换成能单独读懂的原文（P3）。
"""
from __future__ import annotations

from .agent import SYSTEM_OVERVIEW

HEAD = """你接的是 NavelStar（长篇小说写作程序）里这本书的工具。先守这四条：
1. 作者每说一句话，先调 start_turn，把作者这句话原样交上来；它回的 turn 填进这一轮之后的每一个工具。
2. 你只能提议：propose_* 只记进变更清单，作者采纳才改书；不许说「已经改好了」。
3. 工具退回（回包里有 error，或者说没采纳 / 没记进去）就照那句话做、告诉作者，不换别的路再试。
4. 不要用你自己的读写文件、跑命令去碰作品文件夹（*.navelstar）、程序的 data 文件夹和网页用的接口；这本书只经这些工具读、提、采纳。"""

# 网页那一路的总说明里，说法和外面那一路不一样的两行：原文 → 外面那一路的那一行。
OVERVIEW_SWAPS: tuple[tuple[str, str], ...] = (
    (
        "- 写作守则：作者给全书定的规矩，如人称、用词、禁忌。它是一项常驻技能：作者这一轮勾着的那几条带在开场清单的【写作守则】那一段里，每一条都要照做。",
        "- 写作守则：作者给全书定的规矩，如人称、用词、禁忌。它是一项常驻技能：start_turn 回包里列着启用的那几条，每一条都要照做。",
    ),
    (
        "超过 800 字的新正文先用 draft_handoff 写交接单和交接笔记，作者批准后交给正文模型写，改一句、删几段用 propose_text_change。",
        "改一句、删几段、补一小段用 propose_text_change（一次新正文最多 800 字）；更长的新正文要走交接单，这一版还没开：先跟作者说，请作者到网页里起交接单。",
    ),
)


def _swapped(text: str, swaps: tuple[tuple[str, str], ...]) -> str:
    for old, new in swaps:
        if text.count(old) != 1:
            raise RuntimeError(f"MCP 说明照搬的那一段对不上网页那一路的总说明了：{old[:30]}…")
        text = text.replace(old, new)
    return text


OVERVIEW = _swapped(SYSTEM_OVERVIEW, OVERVIEW_SWAPS)

RULES = """外面这一路的几条：
- 采纳：作者明确说了采纳 / 拒绝哪几条，才调 decide_proposals；author_words 原样抄作者这一轮原话里说采纳 / 拒绝的那一句。采纳前作者那边会弹一个框确认，作者没确认就是没采纳。回 needs_web 的那几类要作者在网页上点「应用」，照实告诉作者。结果里没写「已采纳」的一律当没采纳。
- 模式：start_turn 回包里写着这本书现在是哪一档；只读锁定时只给意见、不提议。
- 正文：说第几段照 read_chapter 每段行首的 [N]（[N] 不是正文）；改正文前，这一轮先用 read_chapter 读过要改的那几段（每一轮都要重读，上一轮读的不算）。
- 改法见仁见智时，先给作者两三个方向、问作者选哪一个，选定了再提。
- 每一轮做完调 end_turn，留一两句给作者看：做了什么、为什么这样提、有没有不确定；不是复述工具参数。
- 不许拿 propose_* 试参数——参数不确定先看工具说明或报错里列出的合法值。propose_* 共用的几格：rationale 是给作者看的一句话，说为什么这样提；version_of 只在作者要你在某一版的基础上改、或者把几版融合成一版时填；参数说明写着「X 用：」的那一格只在那几种 action 里填，别的 action 不填。改已有章节 / 卷的章纲、卷纲用 propose_outline；propose_chapter 的 outline 只在新增章节时用。
- 需要事实时使用工具，严格依据工具返回，不猜测不存在的内容。要知道有哪些章节先调 list_chapters；任一工具返回 truncated=true 时按提示继续翻页或缩小范围，不能把当前页当成全书。
- 动笔前先读要改之处的前后几段，按此刻查一遍会出场的人和物，核清连续性细节（时间点、物件在哪、数字账目、人物此刻的状态与能力边界），避免前后穿帮、重复解释前文交代过的背景。
- id 只写在工具参数里，对作者一律说名字。不硬查字数。不确定时明确说出不确定，不编造。"""

INSTRUCTIONS = f"{HEAD}\n\n{OVERVIEW}\n\n{RULES}"

# 工具说明里写着「见系统提示」的那两种原文（`version_of` 那一格 18 个工具共用；`read_skill` 一处）→ 能单独读懂的那一句。
DESCRIPTION_SWAPS: dict[str, str] = {
    "同一处的新版本才填（见系统提示）。": (
        "同一处的新版本才填：作者要你在某一版的基础上改、或者把几版融合成一版时，填其中一版的提议 id，新的这一条成为同一处的下一个版本、"
        "和前面几版并列给作者挑；要和那一版是同一种改动、改同一处（正文是同一章同一处）。不是哪一条的新版本就不填。"
    ),
    "要读的技能：系统提示「可用技能」里列的名字，或者它的 id（技能文件夹名）。写作守则那一项写「写作守则」。": (
        "要读的技能：start_turn 回包里「可用技能」列的名字，或者它的 id（技能文件夹名）。写作守则那一项写「写作守则」。"
    ),
}

# 工具说明里网页那一路才有的说法（外面没有开场清单）：整段说明里的原文 → 外面那一路的说法。
TOOL_DESCRIPTION_SWAPS: dict[str, tuple[tuple[str, str], ...]] = {
    "read_context_list": (
        ("换一个焦点或时刻，重算上下文清单（这一处相关的设定卡、计划节点、参考资料、前后文）。开场清单已经够用时不必重算。",
         "要知道这一处相关的设定卡、计划节点、参考资料、前后文，用它（外面这一路没有开场清单，要上下文就读这个）。"),
    ),
}

TURN_FIELD = "turn"
TURN_DESCRIPTION = "这一轮的编号：start_turn 回给你的 turn，原样填。作者说了新的一句话就先调 start_turn 拿新的。"
AUTHOR_WORDS_FIELD = "author_words"
AUTHOR_WORDS_DESCRIPTION = "作者这一轮原话里说采纳 / 拒绝的那一句，原样抄（start_turn 交上来的那句话里要找得到）。"

NO_TURN = "先调 start_turn，把作者这一句原话原样交上来；它回的 turn 填进这个工具。"
TURN_GONE = "这一轮已经收尾了（作者说了新的一句、留过话、或者太久没动）：先调 start_turn，把作者这一句原话原样交上来，用它回的新 turn。"
BOOK_SWITCHED = "作者在网页上换了一本书，这一轮停下了。先跟作者确认，再调 start_turn 开新的一轮。"
READONLY_REFUSED = "只读锁定中：这本书只读，只给意见，不要提议任何修改。（作者在网页上把模式换回「允许修改」以后才能提议。）"
NEEDS_WEB = "没采纳：这一类现在只能由作者在网页上点「应用」（外面的工具替不了），提议已经在清单里了，请告诉作者去网页上点。"
AUTHOR_WORDS_MISSING = "author_words 要原样抄作者这一轮原话里说采纳 / 拒绝的那一句：start_turn 交上来的那句话里找不到它，一条都没动。作者没明确说，就先问作者。"
CONFIRM_DECLINED = "作者在确认框里没同意采纳，这一次一条都没动；提议还在清单里。问作者要怎么办。"
CONFIRM_TITLE = "采纳"
CONFIRM_FIELD = "confirm"

START_PROMPT_NAME = "start"
START_PROMPT_DESCRIPTION = "把 NavelStar 的完整工作说明放进对话（作者手动用；说明本身已经在连接时给过）。"
