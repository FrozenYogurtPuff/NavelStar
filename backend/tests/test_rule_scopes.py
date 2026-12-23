"""写作守则的「适用范围」（作者 10-21 使用意见第 8 条：「可以加一个适用范围字段，然后定向注入」；四档、怎么带由 CONTROL 定）。

- 存：第 14 版给 `writing_rule` 加一列 `scope`，旧书升上来每一条都是「全部」；接口收发、读守则、提议守则（add 带 / 不带、set_scope）。
- 定向带：这一轮开场带全文的那几档由前端按作者在哪一页算好（`forwardedProps.ruleScopes`）。写那一类内容的工具调用成功时，开场只列了开头的
  那几条附上全文（同一轮同一档一次；一条守则一轮里全文最多一次，前面附过的标「前面已附」）；`read_context_list` 和开场一样只给开头。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic_ai.messages import ModelMessage, ModelRequest, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from starlette.testclient import TestClient

import backend.agent as agent_module
from backend.agent_tools import read_context_list, read_writing_rules
from backend.app import create_app
from backend.storage import CURRENT_SCHEMA_VERSION, load_work
from backend.writing_rules import create_writing_rule

THREAD = "rule-scope-thread"

# 五条守则：一条全部、一条只对正文、一条只对设定、一条对故事计划和正文、一条只对正文但停用了。
RULES: list[tuple[str, str, list[str] | None, bool]] = [
    ("wr-all", "人物对话不加引号。", None, True),
    ("wr-text", "正文里不写心理独白，用动作和对白带出来，一段不超过三百字。", ["text"], True),
    ("wr-setting", "设定卡的描述只写可见的事实。", ["setting"], True),
    ("wr-plan-text", "时间一律用十二时辰。", ["plan", "text"], True),
    ("wr-off", "停用的这一条不该出现。", ["text"], False),
]


def _with_rules(package: Path) -> None:
    for rule_id, text, scope, enabled in RULES:
        create_writing_rule(str(package), text, rule_id, scope=scope, enabled=enabled)


# ---------------------------------------------------------------------------
# 存
# ---------------------------------------------------------------------------


def _as_version_13(package: Path, rules: list[tuple[str, str]]) -> None:
    """把一本新书退回第 13 版的样子：`writing_rule` 没有 `scope` 这一列，再照第 13 版的写法放进几条守则。"""
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        conn.execute("ALTER TABLE writing_rule DROP COLUMN scope")
        conn.execute("DELETE FROM schema_migration WHERE version = 14")
        conn.execute("UPDATE work SET schema_version = 13 WHERE id = 1")
        conn.executemany(
            "INSERT INTO writing_rule VALUES (?,?,1,'2026-10-01T00:00:00Z','2026-10-01T00:00:00Z',NULL)", rules,
        )
        conn.commit()


def test_an_old_book_upgrades_with_every_rule_applying_everywhere(seeded: Path) -> None:
    # 第 15 版（章节状态）之后这里升到的是最新那一版；钉的是第 14 版这一列。
    assert CURRENT_SCHEMA_VERSION >= 14
    _as_version_13(seeded, [("old-1", "旧书里的一条。"), ("old-2", "旧书里的另一条。")])
    work = load_work(seeded)
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == CURRENT_SCHEMA_VERSION
        assert "scope" in {row[1] for row in conn.execute("PRAGMA table_info(writing_rule)")}
    assert [(rule["id"], rule["scope"]) for rule in work["writingRules"]] == [("old-1", []), ("old-2", [])]
    # 开场清单那一段和加这一格之前一字不差：没有 scope / brief，badge 是空的，哪一页都一样（变异点：迁移把旧守则改成某一档，这里红）。
    from backend.context_list import build_context_list
    focus = {"at": {"chapterId": "c1", "beatId": None}}
    before = [{"id": f"rule:{rule_id}", "section": "rule", "title": text, "sendTitle": text, "badge": "", "included": True,
               "available": True, "pinned": False, "note": "", "reason": "全书写作守则",
               "detail": {"kind": "rule", "ruleId": rule_id, "text": text}}
              for rule_id, text in (("old-1", "旧书里的一条。"), ("old-2", "旧书里的另一条。"))]
    every: list[dict[str, Any] | None] = [None, {"ruleScopes": []}, {"ruleScopes": ["setting"]}, {"ruleScopes": ["text", "outline"]}]
    for options in every:
        assert build_context_list(work, focus, "t1", options)["sections"][0]["entries"] == before, options


def test_the_scope_is_stored_and_read_back_through_the_api(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/writing-rules", json={"id": "r1", "text": "第一条", "scope": ["setting", "text", "text"]}).status_code == 200
    assert client.post("/writing-rules", json={"id": "r2", "text": "第二条"}).status_code == 200
    rules = {rule["id"]: rule for rule in client.get("/work").json()["writingRules"]}
    # 按四档的先后、去重；不给是全部（空）。
    assert rules["r1"]["scope"] == ["text", "setting"] and rules["r2"]["scope"] == []
    assert client.patch("/writing-rules/r2", json={"scope": ["plan"]}).status_code == 200
    assert client.patch("/writing-rules/r1", json={"scope": []}).status_code == 200
    rules = {rule["id"]: rule for rule in client.get("/work").json()["writingRules"]}
    assert rules["r1"]["scope"] == [] and rules["r2"]["scope"] == ["plan"]
    for bad in ({"scope": ["正文"]}, {"scope": ["everything"]}):
        response = client.patch("/writing-rules/r1", json=bad)
        assert response.status_code == 422 and "适用范围只能是" in response.json()["detail"], response.text
    assert client.post("/writing-rules", json={"id": "r3", "text": "坏的", "scope": ["x"]}).status_code == 422


def test_read_writing_rules_says_each_rules_scope(seeded: Path) -> None:
    _with_rules(seeded)
    result = read_writing_rules(load_work(seeded))
    assert [(rule["id"], rule["scope"], rule["scope_label"]) for rule in result["rules"]] == [
        ("wr-all", [], "全部"), ("wr-text", ["text"], "正文"), ("wr-setting", ["setting"], "设定"),
        ("wr-plan-text", ["text", "plan"], "正文、故事计划"),
    ]
    assert [(rule["id"], rule["scope"]) for rule in result["disabled"]] == [("wr-off", ["text"])]


# ---------------------------------------------------------------------------
# 提议守则带范围
# ---------------------------------------------------------------------------


class _Registry:
    def __init__(self) -> None:
        self.tools: dict[str, Any] = {}

    def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
        self.tools[name] = function


def _call(package: Path, tool: str, kwargs: dict[str, Any], *, rule_scopes: tuple[str, ...] | None = None,
          deps: agent_module.AgentDeps | None = None) -> tuple[dict[str, Any], agent_module.AgentDeps]:
    registry = _Registry()
    agent_module._register_tools(registry)
    deps = deps or agent_module.AgentDeps(work=load_work(package), now_time_id="t2", focus={"kind": "chapter", "id": "c3"},
                                          package=str(package), thread_id=THREAD, round_id="round-1", rule_scopes=rule_scopes)
    result = registry.tools[tool](cast(Any, SimpleNamespace(deps=deps)), **{"rationale": "测试", **kwargs})
    return cast(dict[str, Any], result), deps


def test_proposing_a_rule_with_and_without_a_scope(seeded: Path) -> None:
    with_scope, _ = _call(seeded, "propose_writing_rule", {"action": "add", "text": "只对正文的一条", "scope": ["text"]})
    assert with_scope["item"]["payload"]["scope"] == ["text"]
    everywhere, _ = _call(seeded, "propose_writing_rule", {"action": "add", "text": "全书的一条"})
    # 不带就是全部：payload 里没有这一格（和加这一格之前的提议一个样）。
    assert "scope" not in everywhere["item"]["payload"]
    bad, _ = _call(seeded, "propose_writing_rule", {"action": "add", "text": "坏的", "scope": ["正文"]})
    assert bad.get("error") == "invalid_target" and "适用范围只能是" in str(bad), bad


def test_set_scope_changes_only_the_scope(seeded: Path) -> None:
    _with_rules(seeded)
    result, _ = _call(seeded, "propose_writing_rule", {"action": "set_scope", "id": "wr-text", "scope": ["text", "outline"]})
    item = result["item"]
    assert (item["kind"], item["payload"]) == (
        "writing.rule.edit", {"ruleId": "wr-text", "before": {"scope": ["text"]}, "after": {"scope": ["text", "outline"]}},
    )
    assert item["base"]["scope"] == ["text"]
    back_to_all, _ = _call(seeded, "propose_writing_rule", {"action": "set_scope", "id": "wr-setting", "scope": []})
    assert back_to_all["item"]["payload"]["after"] == {"scope": []}
    for kwargs, said in (
        ({"action": "set_scope", "id": "wr-text", "scope": ["text"]}, "没有改动"),
        ({"action": "set_scope", "id": "wr-text"}, "set_scope 要填 scope"),
        ({"action": "set_scope", "id": "wr-text", "scope": ["plan"], "text": "顺手改字"}, "只改适用范围"),
        ({"action": "edit", "id": "wr-text", "text": "改过的", "scope": ["plan"]}, "改适用范围用 set_scope"),
    ):
        refused, _ = _call(seeded, "propose_writing_rule", kwargs)
        assert refused.get("error") == "invalid_target" and said in str(refused), (kwargs, refused)


def test_removing_a_rule_keeps_its_scope_for_undo(seeded: Path) -> None:
    _with_rules(seeded)
    result, _ = _call(seeded, "propose_writing_rule", {"action": "remove", "id": "wr-plan-text"})
    assert result["item"]["base"]["scope"] == ["text", "plan"]


# ---------------------------------------------------------------------------
# 写那一类内容的工具：开场只列了开头的守则附全文
# ---------------------------------------------------------------------------

TEXT_CALL = ("propose_text_change", {"chapter_id": "c3", "action": "replace_exact", "exact_text": "雨落到第三更才停", "new_text": "雨停了"})
TEXT_CALL_2 = ("propose_text_change", {"chapter_id": "c3", "action": "replace_exact", "exact_text": "这种纸只在北衙内库里有", "new_text": "内库才有"})
CARD_CALL = ("propose_card", {"action": "set_description", "id": "k3", "at": "origin", "description": "改一改最初那一版"})
OUTLINE_CALL = ("propose_chapter", {"action": "rename", "id": "c1", "title": "入司之夜"})


def _attached(result: dict[str, Any]) -> list[str]:
    """附上的那一段里是哪几条（按行首的 id）。"""
    text = result.get(agent_module.WRITING_RULES_KEY)
    if text is None:
        return []
    return [line.split(" · ", 1)[0] for line in str(text).splitlines()[1:]]


def test_on_the_world_page_a_text_proposal_gets_the_text_rules_once(seeded: Path) -> None:
    """世界观页（开场只带设定那一档全文）：提正文时附上只对正文的那几条（含「正文、故事计划」那一条），全部的、设定的、停用的不附；
    同一轮第二次提正文不再附；提设定卡什么都不附（设定那几条开场已经带了全文）。"""
    _with_rules(seeded)
    first, deps = _call(seeded, *TEXT_CALL, rule_scopes=("setting",))
    assert "error" not in first, first
    # 变异点：工具返回不附，这里是空的。
    assert _attached(first) == ["wr-text", "wr-plan-text"]
    assert str(first[agent_module.WRITING_RULES_KEY]).startswith("写正文要照做的写作守则")
    assert "正文里不写心理独白，用动作和对白带出来，一段不超过三百字。" in str(first[agent_module.WRITING_RULES_KEY])
    second, _ = _call(seeded, *TEXT_CALL_2, deps=deps)
    assert "error" not in second and _attached(second) == []
    card, _ = _call(seeded, *CARD_CALL, deps=deps)
    assert "error" not in card and _attached(card) == []


def test_on_the_writing_page_a_card_proposal_gets_the_setting_rules(seeded: Path) -> None:
    _with_rules(seeded)
    text, deps = _call(seeded, *TEXT_CALL, rule_scopes=("text", "outline"))
    assert "error" not in text and _attached(text) == []
    outline, _ = _call(seeded, *OUTLINE_CALL, deps=deps)
    assert "error" not in outline and _attached(outline) == []
    card, _ = _call(seeded, *CARD_CALL, deps=deps)
    assert _attached(card) == ["wr-setting"]


def test_without_rule_scopes_nothing_is_attached_and_a_failed_call_does_not_use_up_the_once(seeded: Path) -> None:
    _with_rules(seeded)
    for tool, kwargs in (TEXT_CALL, CARD_CALL, OUTLINE_CALL):
        result, _ = _call(seeded, tool, kwargs, rule_scopes=None)
        assert _attached(result) == [], tool
    failed, deps = _call(seeded, "propose_text_change", {**TEXT_CALL[1], "exact_text": "书里没有这一句"}, rule_scopes=("setting",))
    assert failed.get("error") and _attached(failed) == []
    after, _ = _call(seeded, *TEXT_CALL, deps=deps)
    assert _attached(after) == ["wr-text", "wr-plan-text"]


PLAN_CALL = ("propose_story_line", {"action": "rename", "id": "l1", "title": "新主线", "color": None, "after_id": None})
PLAN_TEXT_RULE = "时间一律用十二时辰。"


def _given_before(result: dict[str, Any]) -> list[str]:
    """附上的那一段里标「前面已附」、只列开头的那几条。"""
    text = result.get(agent_module.WRITING_RULES_KEY)
    if text is None:
        return []
    return [line.split(" · ", 1)[0] for line in str(text).splitlines()[1:] if " · （前面已附）" in line]


def test_a_rule_in_two_scopes_gets_its_full_text_once_a_round(seeded: Path) -> None:
    """一条守则一轮里全文最多出现一次（CONTROL 10-22）：世界观页上「正文、故事计划」那一条，先写故事计划那一段附了全文，再写正文那一段里
    只列开头、标「前面已附」（那一段照样知道它也要照做）；只对正文那一条照旧全文。先写正文、再写故事计划也一样。"""
    _with_rules(seeded)
    create_writing_rule(str(seeded), "故事线的名字不超过六个字。", "wr-plan", scope=["plan"])

    plan, deps = _call(seeded, *PLAN_CALL, rule_scopes=("setting",))
    assert "error" not in plan, plan
    assert set(_attached(plan)) == {"wr-plan-text", "wr-plan"} and _given_before(plan) == []
    text, _ = _call(seeded, *TEXT_CALL, deps=deps)
    assert "error" not in text, text
    section = str(text[agent_module.WRITING_RULES_KEY])
    # 变异点：按档去重（同一条在两段里各附一次全文），这里红。
    assert _attached(text) == ["wr-text", "wr-plan-text"] and _given_before(text) == ["wr-plan-text"], section
    assert f"wr-plan-text · （前面已附）{PLAN_TEXT_RULE}" in section and "标「前面已附」" in section.splitlines()[0]
    assert "正文里不写心理独白，用动作和对白带出来，一段不超过三百字。" in section
    assert sum(str(one.get(agent_module.WRITING_RULES_KEY, "")).count(PLAN_TEXT_RULE) for one in (plan, text)) == 2  # 全文一次 + 开头一次

    text_first, deps = _call(seeded, *TEXT_CALL, rule_scopes=("setting",))
    assert _given_before(text_first) == [] and "标「前面已附」" not in str(text_first[agent_module.WRITING_RULES_KEY])
    plan_after, _ = _call(seeded, *PLAN_CALL, deps=deps)
    assert "error" not in plan_after, plan_after
    assert set(_attached(plan_after)) == {"wr-plan-text", "wr-plan"} and _given_before(plan_after) == ["wr-plan-text"]
    assert "故事线的名字不超过六个字。" in str(plan_after[agent_module.WRITING_RULES_KEY])


def test_read_context_list_gives_only_the_head_of_rules_this_page_leaves_out(seeded: Path) -> None:
    _with_rules(seeded)
    work = load_work(seeded)
    def rules_of(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
        return {entry["detail"]["ruleId"]: entry for entry in result["sections"][0]["entries"]}
    world = rules_of(read_context_list(work, "c1", rule_scopes=("setting",)))
    assert world["wr-text"]["detail"] == {"kind": "rule", "ruleId": "wr-text", "text": "正文里不写心理独白，用动作和对白带出来，一段不超…",
                                         "scope": ["text"], "brief": True}
    assert world["wr-setting"]["detail"]["text"] == "设定卡的描述只写可见的事实。" and "brief" not in world["wr-setting"]["detail"]
    assert world["wr-all"]["detail"] == {"kind": "rule", "ruleId": "wr-all", "text": "人物对话不加引号。"}
    assert "wr-off" not in world
    unknown = rules_of(read_context_list(work, "c1"))
    assert not any(entry["detail"].get("brief") for entry in unknown.values())


# ---------------------------------------------------------------------------
# 一轮真的协作：forwardedProps.ruleScopes
# ---------------------------------------------------------------------------


def _chat(client: TestClient, run_id: str, forwarded: dict[str, Any]) -> Any:
    body = {"threadId": THREAD, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": "改一改那张卡"}],
            "tools": [], "context": [], "forwardedProps": {"contextText": "", **forwarded}}
    headers = {"x-agent-thread-id": THREAD, "x-agent-focus": '{"id":"c3","kind":"chapter"}', "content-type": "application/json"}
    return client.post("/agent/chat", headers=headers, content=json.dumps(body, ensure_ascii=False).encode())


def test_a_round_reads_rule_scopes_and_the_model_sees_the_attached_rules(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _with_rules(seeded)
    returned: list[Any] = []

    async def stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[Any]:
        parts = [part for message in messages if isinstance(message, ModelRequest) for part in message.parts
                 if isinstance(part, ToolReturnPart)]
        if not parts:
            yield {0: DeltaToolCall(name=CARD_CALL[0], json_args=json.dumps({**CARD_CALL[1], "rationale": "测试"}, ensure_ascii=False),
                                    tool_call_id="call-card")}
            return
        returned.extend(part.content for part in parts)
        yield "好了"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    client = TestClient(create_app(seeded))
    response = _chat(client, "run-1", {"ruleScopes": ["text", "outline"]})
    assert response.status_code == 200, response.text
    assert len(returned) == 1 and _attached(cast(dict[str, Any], returned[0])) == ["wr-setting"]
    for bad in ("setting", ["settings"], None):
        refused = _chat(client, "run-bad", {"ruleScopes": bad})
        assert refused.status_code == 422 and "forwardedProps.ruleScopes" in refused.json()["detail"], (bad, refused.text)


# ---------------------------------------------------------------------------
# 开场清单那一段：和前端同一份对拍用例
# ---------------------------------------------------------------------------

GOLDEN: dict[str, Any] = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "context-list-golden.json").read_text(encoding="utf-8"))
RULE_SCOPE_CASES: list[dict[str, Any]] = GOLDEN["ruleScopeCases"]["cases"]


@pytest.mark.parametrize("case", RULE_SCOPE_CASES, ids=[case["id"] for case in RULE_SCOPE_CASES])
def test_the_rule_section_matches_the_shared_golden(case: dict[str, Any]) -> None:
    """`contracts/context-list-golden.json` 的 `ruleScopeCases`：「写作守则」那一段的条目、小字、发出去的字（前端 `contextList.golden.test.ts` 读同一份）。"""
    from backend.context_list import build_context_list
    from backend.rule_scopes import rule_line
    from backend.skills import WRITING_RULES_HEADING, _join_blocks

    work = {**GOLDEN["work"], "writingRules": case["rules"]}
    options = None if case["ruleScopes"] is None else {"ruleScopes": case["ruleScopes"]}
    section = build_context_list(work, {"at": {"chapterId": "c1", "beatId": None}}, "t1", options)["sections"][0]
    assert (section["id"], section["hint"], section["entries"]) == ("rule", case["expect"]["hint"], case["expect"]["entries"])
    lines = [rule_line(rule, case["ruleScopes"]) for rule in case["rules"] if rule["enabled"]]
    assert f"{WRITING_RULES_HEADING}\n{_join_blocks(lines)}" == case["expect"]["text"]


def test_the_golden_covers_every_page_and_an_old_book() -> None:
    covered = [case["ruleScopes"] for case in RULE_SCOPE_CASES]
    assert ["setting"] in covered and ["text", "outline"] in covered and [] in covered and None in covered
    assert any(all(not rule["scope"] for rule in case["rules"]) for case in RULE_SCOPE_CASES)
