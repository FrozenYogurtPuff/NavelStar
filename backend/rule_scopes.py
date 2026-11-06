"""写作守则的「适用范围」（作者 10-21 使用意见第 8 条：「可以加一个适用范围字段，然后定向注入」；四档由 CONTROL 定）。

每条守则可以勾几档（多选），一档都不勾就是「全部」（默认，旧书升上来的每一条都是它）。四档的键和对作者说的名字只认这里：

- `text` 正文
- `outline` 大纲：卷纲、章纲、节拍
- `plan` 故事计划：故事线、计划节点、时间轴
- `setting` 设定：设定卡、关系卡、参考资料

库里存键（`writing_rule.scope`，JSON 数组，按上面的先后、不重复）；空数组 = 全部。
"""
from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from typing import Any

RULE_SCOPES: tuple[str, ...] = ("text", "outline", "plan", "setting")
RULE_SCOPE_LABELS: dict[str, str] = {"text": "正文", "outline": "大纲", "plan": "故事计划", "setting": "设定"}
ALL_SCOPES_LABEL = "全部"


class RuleScopeError(ValueError):
    """范围里有不认识的档。"""


def normalize_scope(value: Iterable[Any] | None) -> list[str]:
    """收进来的范围：只认四档的键，去重、按 `RULE_SCOPES` 的先后排；`None` / 空 = 全部（`[]`）。不认识的抛 `RuleScopeError`。"""
    if value is None:
        return []
    picked = set()
    for one in value:
        if not isinstance(one, str) or one not in RULE_SCOPES:
            raise RuleScopeError(f"适用范围只能是 {'、'.join(RULE_SCOPES)}（{'、'.join(RULE_SCOPE_LABELS.values())}），不认识「{one}」")
        picked.add(one)
    return [scope for scope in RULE_SCOPES if scope in picked]


def rule_scope(rule: Mapping[str, Any]) -> list[str]:
    """一条守则（`GET /work` 那一行）的范围；读不出来的当「全部」。"""
    value = rule.get("scope")
    if not isinstance(value, Sequence) or isinstance(value, str):
        return []
    return [scope for scope in RULE_SCOPES if scope in value]


def scope_label(scope: Sequence[str]) -> str:
    """对作者 / 模型说的那几个字：「全部」，或「正文、大纲」。"""
    return "、".join(RULE_SCOPE_LABELS[one] for one in scope) if scope else ALL_SCOPES_LABEL


# ---------------------------------------------------------------------------
# 定向带给 AI（CONTROL 10-22 定：按作者发这一轮时在哪一页定，前端算好、发 `forwardedProps.ruleScopes`）
# ---------------------------------------------------------------------------
#
# `rule_scopes` 是这一轮开场清单里「带全文」的那几档：创作页 → text、outline；故事计划页 → plan（卷那一栏 → outline）；世界观页 → setting；
# 空书 → 一档都没有。`None` = 前端没说（老前端、curl、夹具直接打）：照旧每一条都带全文，工具返回里也不再附。
#
# 一条守则在开场清单里：「全部」的照旧全文；有范围、和 `rule_scopes` 有交集的全文（前面标只对哪几类）；没交集的只列一行开头。
# 写那一类内容的工具调用成功时，没在开场带全文的那几条附在返回里（`agent.AgentDeps.call`），同一轮同一档只附一次。一条守则一轮里全文最多
# 出现一次（CONTROL 10-22）：前面别的档那一段已经附过全文的，后面那一段只列一行开头、标「前面已附」——那一段照样知道它也要照做。

BRIEF_HEAD_LIMIT = 24


def rule_is_ticked(rule: Mapping[str, Any], included_rule_ids: Collection[str] | None) -> bool:
    """作者这一轮在上下文清单里勾没勾这一条（`forwardedProps.includedRuleIds`，单子 order-be-unticked-rules，`contracts/context-ticks.json`）。
    `None` = 前端没说（老前端、curl、夹具直接打）：都当勾着。"""
    return included_rule_ids is None or str(rule.get("id")) in included_rule_ids


def rule_in_full(scope: Sequence[str], rule_scopes: Sequence[str] | None) -> bool:
    """这一条在这一轮开场清单里带不带全文。"""
    return rule_scopes is None or not scope or any(one in rule_scopes for one in scope)


def rule_head(text: str) -> str:
    """只列一行时的开头：空白压成一个，前 24 个字（多的接「…」）。前端 `contextList.ts` 的 `ruleHead` 一字不差。"""
    flat = " ".join(text.split())
    return flat if len(flat) <= BRIEF_HEAD_LIMIT else flat[:BRIEF_HEAD_LIMIT] + "…"


def rule_entry(rule: Mapping[str, Any], rule_scopes: Sequence[str] | None) -> dict[str, Any]:
    """开场清单「写作守则」那一段里的一条（前端 `contextList.ts` 的 `ruleSection` 同一个样子，`contracts/context-list-golden.json` 对拍）。

    「全部」那几条和加这一格之前一字不差：`detail` 里没有 `scope` / `brief`，`badge` 是空的。"""
    text = str(rule.get("text", ""))
    scope = rule_scope(rule)
    label = scope_label(scope)
    detail: dict[str, Any] = {"kind": "rule", "ruleId": rule["id"], "text": text}
    if scope:
        detail["scope"] = list(scope)
        if not rule_in_full(scope, rule_scopes):
            detail["brief"] = True
    return {
        "id": f"rule:{rule['id']}", "section": "rule", "title": text, "sendTitle": text, "badge": label if scope else "",
        "included": True, "available": True, "pinned": False, "note": "",
        "reason": f"只对{label}" if scope else "全书写作守则", "detail": detail,
    }


def attached_rules(rules: Iterable[Mapping[str, Any]], scope: str, rule_scopes: Sequence[str] | None,
                   included_rule_ids: Collection[str] | None = None) -> list[Mapping[str, Any]]:
    """写 `scope` 那一类内容时要附上全文的守则：启用的、范围里有这一档的、这一轮开场里只列了一行的、作者这一轮在上下文里勾着的
    （`rule_is_ticked`，单子 order-be-unticked-rules：~~取消勾选的照样附、还说「开场清单里只列了开头」~~——它在开场里根本没列）。按书里的先后。
    附上的每一条都是开场里列了开头的那种，`attached_rules_text` 抬头那一句照实。"""
    if rule_scopes is None:
        return []
    return [rule for rule in rules
            if rule.get("enabled") and scope in rule_scope(rule) and not rule_in_full(rule_scope(rule), rule_scopes)
            and rule_is_ticked(rule, included_rule_ids)]


def attached_rules_text(scope: str, rules: Sequence[Mapping[str, Any]], given: Iterable[str] = ()) -> str:
    """附在工具返回里的那一段（`writing_rules` 那一格）。`given` 是这一轮前面已经附过全文的那几条的 id：只列一行开头、标「前面已附」。
    一条都没有附过的，和加「前面已附」之前一字不差。"""
    label = RULE_SCOPE_LABELS[scope]
    seen = set(given)
    lines = [f"{rule['id']} · （前面已附）{rule_head(str(rule.get('text', '')))}" if rule["id"] in seen else f"{rule['id']} · {rule.get('text', '')}"
             for rule in rules]
    if not any(rule["id"] in seen for rule in rules):
        return f"写{label}要照做的写作守则（开场清单里只列了开头，这里是全文，每一条都要照做）：\n" + "\n".join(lines)
    return (f"写{label}要照做的写作守则（开场清单里只列了开头，这里是全文；标「前面已附」的这一轮前面已经附过全文，这里只列开头。"
            "每一条都要照做）：\n" + "\n".join(lines))


def rule_line(rule: Mapping[str, Any], rule_scopes: Sequence[str] | None) -> str:
    """开场清单里这一条的那一行（前端 `contextList.ts` `renderEntry` 的 `case "rule"` 一字不差）：

    - 全部：`wr1 · 正文`（和加这一格之前一样）；
    - 有范围、带全文：`wr2 · （只对正文、大纲）正文`；
    - 有范围、只列开头：`wr3 · （只对设定，写到这一类内容时会附上全文）开头……`。
    """
    text = str(rule.get("text", ""))
    scope = rule_scope(rule)
    if not scope:
        return f"{rule['id']} · {text}"
    label = scope_label(scope)
    if rule_in_full(scope, rule_scopes):
        return f"{rule['id']} · （只对{label}）{text}"
    return f"{rule['id']} · （只对{label}，写到这一类内容时会附上全文）{rule_head(text)}"
