"""自动模式（作者 10-21）的后端那一半：「替作者走下一步」，`POST /agent/threads/{thread_id}/auto-step`。

> 开启、并让用户在输入框输入需要实现的内容后，ai将会在当前对话中自驱开发，也就是能够自动充当作者本人，继续回复气泡内容、选择或回复direction、
> 自动处理live mode提议等，通过ai协作对话继续润色、撰写、修改文章，类似于codex的goal模式。

循环在前端（页面开着才跑）：每一轮正常收尾，前端问这里一次，拿回「还待处理的那几条怎么拍板」和「接下来作者说什么 / 停下」，照作者采纳的同一条路
（`adoptForAi` → `adopt()`）拍板，再把那句话当一轮发出去（`forwardedProps.auto`）。这里只问一次模型、不循环、不重试。

- 交给模型的：「你现在替作者本人回话」那一段说明（`auto_step_instructions.md`，不写死在代码里），加一份这一步的简报（`brief`）——后端自己从
  协作记录里读，不收前端拼的上下文：目标、最近几轮作者 / AI 说的话（截短，见下面几个常数）、最后一轮 AI 给的方向、这条对话里还待处理的提议
  （锁着的标出来，口径同 `locks.item_lock_message`）、第几步 / 最多几步。
- 回来的那一份（`AutoStepOutput`，结构化输出）：模型回得不合格（缺格子、`next.kind` 不认识）就是 pydantic-ai 那一种错（`retries=0`：第一次不合格
  就抛，不再问），照「出错说人话」那一套（`run_errors`）认 `code`、给那一句。枚举写成 `json_schema_extra` 的 enum，不用 `Literal`。
- 拍板先滤一道（`settle`）：不在这条对话待处理清单里的、锁着的、拍板不是 adopt / reject 的、同一条拍了两次的，挪进 `dropped`，各说为什么。
  `say` 的话是空的按停下算（「替身没说话」）；点的方向不是上一轮 AI 给的那几个，当没点。
- 每一步记一行（`collab.auto_step`，挂在这一刻最后一轮上），读对话时带回去：拍板了什么、滤掉了什么、下一步 / 为什么停、出错。
"""
from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from . import auto_retry, auto_stop, spend

INSTRUCTIONS_PATH = Path(__file__).with_name("auto_step_instructions.md")

# 简报里放几轮、每一样截多少（报告里写清）：最近 4 轮；作者的话留前 300 字，AI 的回复留最后 1200 字（结尾通常是它问作者的、给的下一步）；
# 提议的理由留前 80 字。目标不截（请求里最长 4000 字，`GOAL_LIMIT`）。
RECENT_ROUNDS = 4
AUTHOR_LIMIT = 300
AI_LIMIT = 1200
RATIONALE_LIMIT = 80
# 每条提议实际改了什么（AITRUST 第 3 条，作者 12-22「全部修改。」）：~~只有类别、动哪里、AI 自己写的理由~~——指示却要替身「写坏的放弃」「前后自相矛盾就放弃」，
# 它看不见内容。现在给改前改后，新写的正文给全文（`proposal_contents`，同 `read_proposal_versions` 那一套 `agent._version_content`，不截）。
# 整份简报里这一块总共不超过 `CONTENT_LIMIT` 字（照发出去的 JSON 数）；放不下的那一条标「内容没有全部给出」，**没看全的不许采纳**（`adopt_on_backend`
# 后端自己挡）。3 万字：一段交接写回来的正文 3000–5000 字，加上改前改后那几段，待处理的几条一般放得下；再多就该分几步拍板。
CONTENT_LIMIT = 30_000
CONTENT_NOT_SHOWN = "内容没有全部给出"
CONTENT_NOT_SHOWN_WHY = "这一条的改动内容没有全部给出，全自动模式不采纳，留给作者定。"
GOAL_LIMIT = 4000

DECISIONS = ("adopt", "reject")
NEXT_KINDS = ("say", "stop")
SILENT_REASON = "替身没说话"
DRIFTED_LINE = "原文已变（作者在提议之后改过这一处，采纳了也不会写，留给作者）"
NEEDS_AUTHOR_LINE = "要作者自己定（替作者按了采纳也不会写，留给作者）：{why}"
"""「原文已变」以外要作者自己定的那几种（H1 跟进单）：挪了会让在场区间颠倒（单 10）、会清掉作者填的值（单 11），后端现算的或前端那一格
（`AutoStepBody.needsAuthor`）报的；`why` 是后端那一句或卡上那一句。原文已变的照旧 `DRIFTED_LINE`，前端那一格带了那一句的接在后面。"""
NeedsAuthorMarks = Sequence[tuple[str, str]]
"""前端那一格（`AutoStepBody.needsAuthor`）：`(条目 id, 卡上那一句)`，按请求里的先后。"""
NO_REASON = "替身没说为什么停"
# ~~全局锁定开着：简报里多一句「只读锁定中：……也不要采纳」、采纳的一律滤掉（why「只读锁定中」）~~：10-27 起全自动模式是三个模式里的一档（作者 10-26，
# 调研报告第十一节；单子 order-be-ai-modes），它跑的那几轮不管书里存的是哪一档都照允许修改·连贯放行（`agent.dispatch` 的 `mode == "auto"`），不再
# 是只读——「自动 + 只读」这个组合没了，替身照常拍板。逐条的锁（章、节拍定版）照旧滤（`pending_proposals` 的 `locked`）。

_LOG = logging.getLogger("uvicorn.error")


class AutoDecisionOutput(BaseModel):
    itemId: str = Field(description="待处理清单里那一条的 id，照抄")
    decision: str = Field(description="adopt 采纳 / reject 放弃", json_schema_extra={"enum": list(DECISIONS)})


class AutoNextOutput(BaseModel):
    kind: str = Field(description="say 继续，说下一句；stop 停下", json_schema_extra={"enum": list(NEXT_KINDS)})
    text: str | None = Field(default=None, description="kind 是 say：作者要说的那一句")
    chosenDirectionId: str | None = Field(default=None, description="kind 是 say、点了 AI 上一轮给的某个方向：那个方向的 id；没点是 null")
    reason: str | None = Field(default=None, description="kind 是 stop：为什么停")


class AutoStepOutput(BaseModel):
    decisions: list[AutoDecisionOutput] = Field(default_factory=list, description="待处理的提议怎么拍板；没有要拍的给 []")
    next: AutoNextOutput


class AutoStepThreadMissing(Exception):
    """没有这条对话（一轮都没存下）。路由回 404。"""


class AutoStepModelMissing(Exception):
    """模型没配好 / 用不了：`error` 同 `/agent/chat` 那两种（`model_not_configured` / `model_unavailable`），路由回 503。"""

    def __init__(self, error: str, detail: str) -> None:
        super().__init__(detail)
        self.error = error
        self.detail = detail


class AutoStepFailed(Exception):
    """替身那一次调用出错（服务商报错、回得不合格）：`failure` 是 `{code, message, detail}`，路由回 502。"""

    def __init__(self, failure: dict[str, Any]) -> None:
        super().__init__(failure["detail"])
        self.failure = failure


def instructions() -> str:
    """「你现在替作者本人回话」那一段，每一次现读（改了文件不用重启）。首尾空白去掉（pydantic-ai 发出去时也去掉）。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


def _head(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[:limit] + "…"


def _tail(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else "…" + text[-limit:]


def last_directions(rounds: Sequence[Mapping[str, Any]]) -> list[dict[str, str]]:
    """最后一轮 AI 给的方向（`offer_directions` 成了的那一次，一轮里给了几次取最后一次）：`[{id, title, note}]`。"""
    if not rounds:
        return []
    offered: list[dict[str, str]] = []
    for call in rounds[-1].get("toolCalls") or []:
        result = call.get("result")
        args = call.get("args")
        if call.get("name") != "offer_directions" or not isinstance(args, Mapping) or (isinstance(result, Mapping) and "error" in result):
            continue
        offered = [
            {"id": str(one.get("id")), "title": str(one.get("title") or "").strip(), "note": str(one.get("note") or "").strip()}
            for one in args.get("directions") or [] if isinstance(one, Mapping) and one.get("id")
        ]
    return offered


def _drifted(package: str, thread_id: str, item: Mapping[str, Any], work: Mapping[str, Any]) -> bool | None:
    """这一条此刻是不是「原文已变」（作者在提议之后改过它动的那一处）：名单里的类照后端判的（`adopt_judge.judge`，同采纳那一道）；记了原文那一格的
    段号类照逐段比（`agent_tools.paragraph_drift`）；别的后端判不了，`None`。"""
    from . import adopt as adopt_module
    from .adopt_judge import judge
    from .agent_tools import paragraph_drift

    if str(item["kind"]) in adopt_module.ADOPT_KINDS:
        return judge(item, work)["outcome"] == "drifted"
    return paragraph_drift(work, package, thread_id, item)


def _move_inverts(package: str, item: Mapping[str, Any], work: Mapping[str, Any]) -> bool:
    """挪时间点那一条（`time.point.move`）照现在的书挪过去，会不会让几张卡的在场区间颠倒（单 10 · T6）：照提议给的上一级、排在谁后面，拼出目标那一层
    的完整先后，问 `timeline.location_impact`（同采纳那一刻后端 409 那一道，挪了、量了、回滚，不写）。上一级、排在后面的那一个已经不在了、挪不过去的：
    判不了，`False`（采纳那一刻自有它的结局）。"""
    from .storage import PackageError
    from .timeline import location_impact

    target, payload = item.get("target"), item.get("payload")
    if not isinstance(target, Mapping) or not isinstance(payload, Mapping):
        return False
    node_id, parent_id, after_id = target.get("id"), payload.get("parent_id"), payload.get("after_id")
    nodes = [one for one in work.get("timeNodes") or [] if isinstance(one, Mapping)]
    if not isinstance(node_id, str) or not any(one.get("id") == node_id for one in nodes):
        return False
    siblings = [str(one.get("id")) for one in sorted((one for one in nodes if one.get("parentId") == parent_id and one.get("id") != node_id),
                                                    key=lambda one: one.get("position", 0))]
    if after_id is not None and after_id not in siblings:
        return False
    at = 0 if after_id is None else siblings.index(str(after_id)) + 1
    try:
        impact = location_impact(package, node_id, parent_id=parent_id, ordered_sibling_ids=[*siblings[:at], node_id, *siblings[at:]])
    except (PackageError, ValueError, sqlite3.OperationalError):
        # 挪不过去（上一级不是文件夹、挪进自己底下……），或者量的那一下撞上作者正在写（试挪要拿一下写锁）：判不了，照不标。
        return False
    return bool(impact["invertedCards"])


def _backend_needs_author(package: str, item: Mapping[str, Any], work: Mapping[str, Any]) -> str | None:
    """后端自己现算得了的「要作者自己定」（H1 跟进单，替作者按的那只手会挡下、报 needs_author 的那两种，回的是那一刻回给模型的同一句）：
    - 挪时间点会让在场区间颠倒（单 10）：`timeline.INVERTED_NEEDS_AUTHOR`；
    - 改故事线节点模板 / 分类字段表会清掉作者填的值（单 11）：`adopt._fields_drop_why` 那一句。
    别的回 None（原文已变那一种在 `_drifted`）。"""
    from . import adopt as adopt_module

    kind = str(item.get("kind"))
    if kind == "time.point.move" and _move_inverts(package, item, work):
        from .timeline import INVERTED_NEEDS_AUTHOR

        return INVERTED_NEEDS_AUTHOR
    if kind in adopt_module.FIELDS_KINDS:
        return adopt_module._fields_drop_why(package, item)
    return None


def pending_proposals(package: str, thread_id: str, needs_author: NeedsAuthorMarks | None = None) -> list[dict[str, Any]]:
    """这条对话里还待处理的提议：`[{id, kind, subject, rationale, locked, version, drifted, needsAuthor}]`，`locked` 是锁着时那一句（`agent_tools.thread_item_lock_message`：
    说段号的正文提议换算回书里的段再量，别的同 `locks.item_lock_message`），没锁是 `None`。`version`：同一家有几版时（继续抽卡出来的，
    作者 10-28 起几版并行）是「版本 N / 共 M 版」，只有一版是 `None`。`drifted`：「原文已变」（`_drifted`；判不了是 `None`）——这种替身按了采纳
    也不会写（`adopt._writes`，作者 11-03 定 D-1），留给作者。

    `needsAuthor`：要作者自己定的那一句，没有是 `None`（H1 跟进单）。后端自己现算得了的照后端（`_backend_needs_author`：单 10、单 11 那两种）；
    别的照前端那一格（`needs_author`，`AutoStepBody.needsAuthor`）报的卡上那一句。**只能加标、不能去标**：前端那一格不碰 `drifted`，也盖不掉后端
    现算的那一句；那一格里没有的条目，后端判的照旧。不在这条对话待处理清单里的 id 不认（只按清单里的条目去查那一格）；同一个 id 来几次认第一次。"""
    from .agent_tools import thread_item_lock_message
    from .change_set import list_pending_thread_items, version_label, versions_of
    from .history_compare import load_current_state
    from .history_labels import subject_of
    from .storage import load_work

    items = list_pending_thread_items(package, thread_id)
    if not items:
        return []
    marked: dict[str, str] = {}
    for item_id, why in needs_author or ():
        marked.setdefault(item_id, why)
    work = load_work(package)
    state = load_current_state(package)
    versions = versions_of(package, [str(item["id"]) for item in items])
    contents = proposal_contents(package, thread_id, work, items)
    return [{
        "id": str(item["id"]), "kind": str(item["kind"]),
        "subject": subject_of(item, state),
        "content": contents.get(str(item["id"])),
        "shownInFull": str(item["id"]) in contents,
        # 交接写回来没写完的那一段（AITRUST 第 2 条，理由末尾也写着；理由只留前 `RATIONALE_LIMIT` 字，那一句可能被截掉，这里单列）。
        "proseCut": _prose_cut_sentence(package, str(item["id"])),
        "rationale": _head(str(item.get("rationale") or ""), RATIONALE_LIMIT),
        "locked": thread_item_lock_message(work, package, thread_id, item),
        "version": version_label(versions[str(item["id"])][1], versions[str(item["id"])][2]) if versions[str(item["id"])][2] > 1 else None,
        "drifted": _drifted(package, thread_id, item, work),
        "needsAuthor": _backend_needs_author(package, item, work) or marked.get(str(item["id"])),
    } for item in items]


def _prose_cut_sentence(package: str, item_id: str) -> str | None:
    from .handoff_store import prose_cut_of
    from .writer import CUT_SENTENCES

    cut = prose_cut_of(package, item_id)
    return None if cut is None else CUT_SENTENCES.get(cut, cut)


def proposal_contents(package: str, thread_id: str, work: Mapping[str, Any], items: Sequence[Mapping[str, Any]]) -> dict[str, str]:
    """待处理的每一条实际改了什么（见 `CONTENT_LIMIT` 上面那段）：`{条目 id: 那一条的内容（JSON）}`，放不下、取不出的不在里面（= 没看全）。
    正文类：新写的全文 + 和书里比的改前改后那几段（`agent_tools.version_text_changes`，按同一家还原的那一份比，`family_text_views`）；别的类：改前
    （提议记下时那一样的样子，`base`）和改后（提议里的那几格）。一条一条按清单先后放，放不下那一条跳过、后面短的照放。"""
    from .agent import _version_content
    from .agent_tools import family_text_views
    from .change_set import family_items

    out: dict[str, str] = {}
    used = 0
    for item in items:
        try:
            family = family_items(package, thread_id, str(item["id"])) or [dict(item)]
            views = family_text_views(work, package, thread_id, family)
            content = _version_content(dict(work), dict(item), views, clip=False)
        except Exception as error:  # noqa: BLE001 - 取不出来就是没看全：不采纳，留给作者
            _LOG.warning("auto step: content of item=%s not shown reason=%s", item["id"], type(error).__name__)
            continue
        if not str(item["kind"]).startswith("text."):
            content = {"before": item.get("base"), "after": content.get("fields")}
        text = json.dumps(content, ensure_ascii=False, default=str)
        if used + len(text) > CONTENT_LIMIT:
            continue
        used += len(text)
        out[str(item["id"])] = text
    return out


def brief(*, goal: str, step: int, max_steps: int | None, rounds: Sequence[Mapping[str, Any]],
          directions: Sequence[Mapping[str, str]], pending: Sequence[Mapping[str, Any]]) -> str:
    """这一步交给模型的简报（模型那一侧的「作者这一轮的话」）。"""
    lines = ["目标（作者开自动模式时写下的）：", goal.strip(), "",
             f"现在是第 {step} 步，{'不限步数' if max_steps is None else f'最多 {max_steps} 步'}。", ""]
    recent = list(rounds)[-RECENT_ROUNDS:]
    first = len(rounds) - len(recent) + 1
    lines.append(f"最近 {len(recent)} 轮（先早后晚；作者的话只留前 {AUTHOR_LIMIT} 字，AI 的回复只留最后 {AI_LIMIT} 字）：")
    for number, one in enumerate(recent, start=first):
        auto = one.get("auto")
        who = "作者" if not isinstance(auto, Mapping) else f"作者（AI 自动第 {auto.get('step')} 步）"
        lines.append(f"【第 {number} 轮 · {who}】{_head(str(one.get('userMessage') or ''), AUTHOR_LIMIT)}")
        reply = _tail(str(one.get("assistantText") or ""), AI_LIMIT)
        ended = {"stopped": "（这一轮被停掉了，没说完）", "failed": "（这一轮出错了，没说完）"}.get(str(one.get("ended")), "")
        lines.append(f"【第 {number} 轮 · AI】{reply or '（这一轮 AI 没有说话）'}{ended}")
    lines.append("")
    if directions:
        lines.append("AI 上一轮给的方向：")
        lines.extend(f"- id={one['id']}：{one['title']}" + (f"——{one['note']}" if one.get("note") else "") for one in directions)
    else:
        lines.append("AI 上一轮没有给方向。")
    lines.append("")
    if pending:
        lines.append(f"这条对话里还待处理的提议（{len(pending)} 条）：")
        for one in pending:
            lock = f"锁着（不能采纳、也不能放弃）：{one['locked']}" if one.get("locked") else "没锁"
            parts = [f"id={one['id']}", f"类：{one['kind']}", f"动的是：{one.get('subject') or '（说不出）'}"]
            if one.get("version"):
                parts.append(f"{one['version']}（同一处的几个版本，只采纳其中一版）")
            if one.get("rationale"):
                parts.append(f"理由：{one['rationale']}")
            if one.get("drifted"):
                parts.append(DRIFTED_LINE + (f"：{one['needsAuthor']}" if one.get("needsAuthor") else ""))
            elif one.get("needsAuthor"):
                parts.append(NEEDS_AUTHOR_LINE.format(why=one["needsAuthor"]))
            if one.get("proseCut"):
                parts.append(f"正文没写完（{one['proseCut']}），不要采纳")
            lines.append("- " + "；".join([*parts, lock]))
            if one.get("content"):
                lines.append(f"  改动内容：{one['content']}")
            elif "shownInFull" in one:
                lines.append(f"  （{CONTENT_NOT_SHOWN}：这一条太长或取不出来，不要采纳；可以放弃，或者留给作者）")
    else:
        lines.append("这条对话里没有待处理的提议。")
    return "\n".join(lines)


def settle(output: AutoStepOutput, pending: Sequence[Mapping[str, Any]], directions: Sequence[Mapping[str, str]],
           ) -> tuple[list[dict[str, str]], list[dict[str, str]], dict[str, Any]]:
    """模型回来的那一份滤一道：`(decisions, dropped, next)`，回包、记账都照它。逐条锁着的挪进 `dropped`、报它自己那一句。"""
    locks = {str(one["id"]): one.get("locked") for one in pending}
    decisions: list[dict[str, str]] = []
    dropped: list[dict[str, str]] = []
    seen: set[str] = set()
    for one in output.decisions:
        if one.itemId in seen:
            dropped.append({"itemId": one.itemId, "why": "同一条拍了两次，只认第一次"})
            continue
        seen.add(one.itemId)
        if one.decision not in DECISIONS:
            dropped.append({"itemId": one.itemId, "why": f"拍板只能是 adopt 或 reject，回的是「{one.decision}」"})
        elif one.itemId not in locks:
            dropped.append({"itemId": one.itemId, "why": "不在这条对话的待处理清单里"})
        elif locks[one.itemId]:
            dropped.append({"itemId": one.itemId, "why": str(locks[one.itemId])})
        else:
            decisions.append({"itemId": one.itemId, "decision": one.decision})
    step = output.next
    if step.kind == "stop":
        return decisions, dropped, {"kind": "stop", "reason": (step.reason or "").strip() or NO_REASON}
    text = (step.text or "").strip()
    if not text:
        return decisions, dropped, {"kind": "stop", "reason": SILENT_REASON}
    offered = {one["id"] for one in directions}
    chosen = step.chosenDirectionId if step.chosenDirectionId in offered else None
    return decisions, dropped, {"kind": "say", "text": text, "chosenDirectionId": chosen}


async def run_auto_step(package: str, thread_id: str, *, goal: str, run_id: str, step: int, max_steps: int | None,
                        choice: dict[str, Any] | None, still_open: Callable[[], bool] | None = None,
                        needs_author: NeedsAuthorMarks | None = None) -> dict[str, Any]:
    """替作者走下一步：问一次模型，回 `{runId, step, decisions, dropped, next}`，同一份记进 `collab.auto_step`（记进去的那一份不带 `result`）。

    名单内的采纳回包之前就做了（`adopt_on_backend`），`still_open` 是端点给的「开着的还是不是这本书」（同 `decide_proposals`）。`needs_author` 是
    前端那一格（`AutoStepBody.needsAuthor`），只并进简报（`pending_proposals`）：拍板照旧不滤它，挡还是原来那几道（`adopt._writes`、前端那只手）。

    作者点了停止（`auto_stop`，单子 order-be-auto-stop）：这一步从一进来到收尾都登记着（`auto_stop.begin` / `end`），`stop` 等它收完。三处看停没停：
    一进来（不问模型）、模型回来以后写书之前（一条不写，连采纳那一趟都不进）、每写一条之前（接在 `adopt_items` 的 `still_open` 上）。停下的那一步
    记成 `author_stopped`（`_halted`）。"""
    flight = auto_stop.begin(package, thread_id, run_id)
    try:
        return await _run_step(package, thread_id, goal=goal, run_id=run_id, step=step, max_steps=max_steps, choice=choice,
                               still_open=still_open, flight=flight, needs_author=needs_author)
    finally:
        auto_stop.end(package, thread_id, run_id, flight)


def _halted_why(done: Mapping[str, Any] | None) -> str:
    """停下的那一步里没写进书的一条为什么：自己先被拒了的（锁着、要动的那一处不在了……）照它自己那一句；没轮到、被停下挡住的说停了。"""
    from .adopt import PACKAGE_SWITCHED

    if done is None or (done.get("code") == "package_switched" and done.get("why") == PACKAGE_SWITCHED):
        return auto_stop.STOPPED_WHY
    return str(done.get("why") or auto_stop.STOPPED_WHY)


async def _run_step(package: str, thread_id: str, *, goal: str, run_id: str, step: int, max_steps: int | None,
                    choice: dict[str, Any] | None, still_open: Callable[[], bool] | None, flight: auto_stop.Flight,
                    needs_author: NeedsAuthorMarks | None = None) -> dict[str, Any]:
    from pydantic_ai import Agent, ModelRetry

    from . import agent as agent_module
    from .collab import last_round_id, load_thread, record_auto_step
    from .run_errors import RUN_ERROR_SENTENCES, run_error_code
    from .settings import ModelUnavailableError, reset_package, set_package

    # 上一轮还在存（作者刚停掉、前端当场就来问）：等它存完再读，不然读不到它（同 `dispatch`）。
    await agent_module._settle_previous_rounds(package, thread_id)
    after = last_round_id(package, thread_id)
    if after is None:
        raise AutoStepThreadMissing("thread not found")

    def record(decisions: Sequence[Mapping[str, Any]], dropped: Sequence[Mapping[str, Any]],
               next_step: Mapping[str, Any] | None, error: Mapping[str, Any] | None = None) -> None:
        record_auto_step(package, thread_id=thread_id, after_round_id=after, run_id=run_id, step=step, goal=goal,
                         decisions=decisions, dropped=dropped, next_step=next_step, error=error)

    def stopped() -> bool:
        return auto_stop.is_stopped(package, thread_id, run_id)

    def _halted(decisions: Sequence[Mapping[str, Any]], dropped: Sequence[Mapping[str, Any]],
                done: Mapping[str, Mapping[str, Any]]) -> dict[str, Any]:
        """作者点了停止：这一步记成 `author_stopped`。`decisions` 只留停下生效之前已经写进书的那几条（回包带 `result`，记进去的不带），替身拍了
        没做的挪进 `dropped`；条目照旧待处理（没写的本来就没动）。"""
        written = [one for one in decisions if done.get(str(one["itemId"]), {}).get("outcome") == "adopted"]
        left = [{"itemId": one["itemId"], "why": _halted_why(done.get(str(one["itemId"])))}
                for one in decisions if one not in written]
        halted = {"kind": auto_stop.STOPPED_KIND, "reason": auto_stop.STOPPED_REASON}
        record(written, [*dropped, *left], halted)
        answered = [{**one, "result": done[str(one["itemId"])]} for one in written]
        return {"runId": run_id, "step": step, "decisions": answered, "dropped": [*dropped, *left], "next": halted}

    # 一进来：作者已经点了停止（停下以后同一个 runId 又来问，或者停止比这一步先到）：不问模型，照停下了记一行。
    if stopped():
        return _halted([], [], {})
    if max_steps is not None and step > max_steps:
        # 前端到了最大步数本来就不会再来问；来了也不问模型，照停下回。
        full = {"kind": "stop", "reason": f"已经走满 {max_steps} 步"}
        record([], [], full)
        return {"runId": run_id, "step": step, "decisions": [], "dropped": [], "next": full}
    token = set_package(package)
    try:
        model = agent_module.configured_model() if choice is None else agent_module.configured_model(choice)
    except ModelUnavailableError as exc:
        raise AutoStepModelMissing("model_unavailable", str(exc)) from exc
    finally:
        reset_package(token)
    if not model:
        raise AutoStepModelMissing("model_not_configured", "未配置模型；请前往「设置 · 模型」配置模型")
    def read_step() -> tuple[list[dict[str, str]], list[dict[str, Any]], str]:
        thread = load_thread(package, thread_id) or {"rounds": []}
        rounds = thread["rounds"]
        directions = last_directions(rounds)
        pending = pending_proposals(package, thread_id, needs_author)
        return directions, pending, brief(goal=goal, step=step, max_steps=max_steps, rounds=rounds, directions=directions, pending=pending)

    # 读整条对话、读整本书核待处理的那几条，在线程里做（EXP-BATCH2 单 7 · L7）：~~直接在事件循环上读~~——书大、对话长时这期间整个服务都停着。
    directions, pending, text = await asyncio.to_thread(read_step)
    # 读的这一阵作者点了停止：不问模型，照停下了记一行（这里到建好模型那个任务之间不再有 await，见下面那一段）。
    if stopped():
        return _halted([], [], {})
    stand_in = Agent(model, output_type=AutoStepOutput, instructions=instructions(), retries=0)

    @stand_in.output_validator
    def known_kind(output: AutoStepOutput) -> AutoStepOutput:
        if output.next.kind not in NEXT_KINDS:
            raise ModelRetry(f"next.kind 只能是 say 或 stop，回的是「{output.next.kind}」")
        return output

    # 模型那一次另起一个任务跑：作者点了停止时 `stop` 当场取消它（省一次调用，`Flight.model_call`）。这一段到建好任务之间没有 await：一进来那一道
    # 看过以后来的停止，一定看得见这个任务。
    call = asyncio.ensure_future(stand_in.run(
        text, model_settings=agent_module.chat_model_settings(package, cache_key=f"{thread_id}:auto", choice=choice),
    ))
    flight.model_call = call
    try:
        result = await call
    except asyncio.CancelledError:
        # 是 `stop` 取消的那一次：照停下了记一行、回包。这一个请求自己被取消（别的原因）照旧往外抛。
        task = asyncio.current_task()
        if not (call.cancelled() and stopped()) or (task is not None and task.cancelling()):
            raise
        return _halted([], [], {})
    except Exception as error:
        # 服务商报的错、回得不合格的，一律照「出错说人话」那一套说给作者（记一行、回 502），不往外抛。
        secrets = tuple(one for one in (getattr(getattr(model, "client", None), "api_key", None), goal, text) if isinstance(one, str))
        code = run_error_code(error)
        failure = {"code": code, "message": None if code is None else RUN_ERROR_SENTENCES[code],
                   "detail": agent_module.describe_run_error(error, secrets)}
        _LOG.warning("auto step failed: thread=%s run=%s step=%s %s", thread_id, run_id, step, failure["detail"])
        record([], [], None, failure)
        # 回包多一格：这一次失败之前已经自动重试过一次没有（`auto_retry`）。记进对话的那一份不带（读对话那一路的形状不动）。
        raise AutoStepFailed({**failure, "autoRetried": auto_retry.was_retried(error)}) from error
    finally:
        flight.model_call = None
    # 用量（EXPORTUSE）：模型回来了就记一行（花出去了，停不停、采不采纳都算）。
    await asyncio.to_thread(spend.record, package, "auto_step", spend.model_name_of(model), result.all_messages(),
                            profile_id=_profile_of(choice))
    decisions, dropped, next_step = settle(result.output, pending, directions)
    # 模型回来以后、写书之前：作者点了停止（模型那一次取消不了、照样回来了），一条不写。
    if stopped():
        return _halted(decisions, dropped, {})

    def going() -> bool:
        # 每写一条之前（`adopt_items` 的 `_gate` 每一条都过一次）：停了后面的就不写；开着的还是不是这本书照旧。
        return not stopped() and (still_open is None or still_open())

    done = await asyncio.to_thread(adopt_on_backend, package, thread_id, decisions, pending, going, flight.adopted)
    if stopped():
        return _halted(decisions, dropped, done)
    record(decisions, dropped, next_step)
    answered = [{**one, "result": done[one["itemId"]]} if one["itemId"] in done else one for one in decisions]
    return {"runId": run_id, "step": step, "decisions": answered, "dropped": dropped, "next": next_step}


def _profile_of(choice: Mapping[str, Any] | None) -> str | None:
    """`choice["model"]` 是「档案 id:模型名」：取档案 id；没带选择（用设置里那一个）不知道是哪一档，`None`。"""
    qualified = str((choice or {}).get("model") or "")
    return qualified.split(":", 1)[0] if ":" in qualified else None


PROSE_INCOMPLETE = "prose_incomplete"
CONTENT_NOT_SHOWN_CODE = "content_not_shown"
PROSE_INCOMPLETE_WHY = "这一段正文没写完，全自动模式不采纳，留给作者定。"


def adopt_on_backend(package: str, thread_id: str, decisions: Sequence[Mapping[str, Any]], pending: Sequence[Mapping[str, Any]],
                     still_open: Callable[[], bool] | None, adopted: list[str] | None = None) -> dict[str, dict[str, Any]]:
    """替身拍了「采纳」的每一条都在回包之前直接在后端做（全部 69 类收官，order-adopt-b6；老库未知类由 `adopt_items` 立即回 `not_on_backend`）：
    `adopt.adopt_items(by="auto")`，一条一条调（同 `decide_proposals`：一条没成不挡后面那几条）。回 `{条目 id: 那一条的结局（AdoptResult 的形状）}`。

    `adopted`：每写成一条就把它的 id 加进去（作者点了停止时 `auto_stop.stop` 回的就是这一份，`Flight.adopted`）。"""
    from . import adopt as adopt_module
    from . import handoff_store

    shown = {str(one["id"]): one.get("shownInFull") for one in pending}
    mine = [str(one["itemId"]) for one in decisions if one["decision"] == "adopt"]
    done: dict[str, dict[str, Any]] = {}
    for index, item_id in enumerate(mine):
        # 交接写回来、没写完的那一段（AITRUST 第 2 条）：全自动模式不采纳，留给作者定（后端自己挡，不只写在提示词里）。
        if handoff_store.prose_cut_of(package, item_id) is not None:
            done[item_id] = adopt_module.AdoptOne(item_id=item_id, outcome="refused", code=PROSE_INCOMPLETE, why=PROSE_INCOMPLETE_WHY).public()
            continue
        # 简报里没给全内容的那一条（AITRUST 第 3 条）：替身没看全，不采纳（同上，后端自己挡）。
        if shown.get(item_id) is False:
            done[item_id] = adopt_module.AdoptOne(item_id=item_id, outcome="refused", code=CONTENT_NOT_SHOWN_CODE, why=CONTENT_NOT_SHOWN_WHY).public()
            continue
        outcome = adopt_module.adopt_items(package, thread_id, [item_id], by="auto", batch=mine[index:], still_open=still_open)
        done[item_id] = outcome.results[0].public()
        if adopted is not None and outcome.results[0].outcome == "adopted":
            adopted.append(item_id)
    return done
