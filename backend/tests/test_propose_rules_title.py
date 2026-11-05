"""AI 能提议改写作守则的正文、停用 / 启用一条、删一条，能提议改书名（F 单，作者 10-15：「建议做的全做」）。

~~propose_writing_rule 只收 text、只能加一条；read_writing_rules 只回启用的；书名 AI 没有工具~~。现在 propose_writing_rule 加了 action
（不填是 add，兼容只给 text 的调法），另加 propose_work_title；read_writing_rules 停用的另列在 disabled 里。照参考资料那几样：只记进变更清单；
作者点「应用」时前端照作者界面那几条路写（`PATCH /writing-rules/{id}`、`DELETE /writing-rules/{id}`、`PATCH /work`），再把采纳记录 PATCH
上来，这里逐格核；撤回 = 前端照记录写回去（删守则的撤回走 `POST /writing-rules` 带原 id / 启用 / 两个时刻 / sourceChangeItemId）、再
`POST /change-items/{id}/revert`。下面每个动作走一遍「提 → 照作者那条路写 → 采纳 → 写回去 → 撤回」，每一步对一次书里的样子。

判据里的刀（共用规矩「每张单子至少三把」，单子点了前三把）：
- 删守则撤回不放回（建守则不照给的 createdAt / enabled 写）：`test_remove_a_rule_then_undo_puts_it_back_in_place` 红；
- 停用的守则混进开场清单（上下文清单 / read_skill 那一处不滤停用的）：`test_disabled_rules_stay_out_of_the_opening_list_and_read_skill` 红；
- 改书名撤回不回去（绑定不核 after）：`test_every_field_of_the_undo_record_is_checked[workTitle]` 红在 after is not the proposal 那一句。
- 另加（CONTROL 10-15，all-kinds e2e 逐字段比红出来的）：改守则一格撤回不照给的 updatedAt 写——`test_edit_a_rule_text_then_undo`、
  `test_set_enabled_then_undo[*]` 红在六格对账那一句。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import load_work, package_db_path

# 三条守则，按建的时间排：A（启用）、B（停用，来自一条提议）、C（启用）。B 排在中间：删了撤回要回到 A、C 之间。
RULE_A = "01JF00000000000000000000RA"
RULE_B = "01JF00000000000000000000RB"
RULE_C = "01JF00000000000000000000RC"
RULES: tuple[tuple[str, str, int, str, str, str | None], ...] = (
    (RULE_A, "第三人称叙事。", 1, "2026-01-01T00:00:00.000001Z", "2026-01-02T00:00:00.000001Z", None),
    (RULE_B, "不写心理独白。", 0, "2026-01-03T00:00:00.000001Z", "2026-01-04T00:00:00.000001Z", "item-earlier"),
    (RULE_C, "对白不加引号。", 1, "2026-01-05T00:00:00.000001Z", "2026-01-05T00:00:00.000001Z", None),
)
MISSING = "01JF00000000000000000000Z9"


@pytest.fixture
def book(seeded: Path) -> Path:
    # 直接写库，不走 `POST /writing-rules`：删守则撤回放回原样靠的正是那条路收 createdAt / enabled，刀要红在那一条上，不红在夹具上。
    with sqlite3.connect(package_db_path(seeded)) as conn:
        # 按列名插：第 14 版起多一列 `scope`（适用范围），不写它就是默认的全部。
        conn.executemany(
            "INSERT INTO writing_rule(id,text,enabled,created_at,updated_at,source_change_item_id) VALUES (?,?,?,?,?,?)", RULES,
        )
        conn.commit()
    assert [rule["id"] for rule in _rules(seeded)] == [RULE_A, RULE_B, RULE_C]
    return seeded


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


_EMPTY: dict[str, dict[str, Any]] = {
    "propose_writing_rule": {"id": None, "text": None, "enabled": None},
    "propose_work_title": {},
}


def _call(package: Path, tool_name: str, thread: str = "f", **arguments: Any) -> tuple[dict[str, Any], Any]:
    """打注册的那一个工具（不打底下的函数）。"""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools[tool_name]
    ctx = _ctx(package, thread)
    result = tool.function(ctx, **{**_EMPTY[tool_name], "rationale": "r", **arguments})
    assert ctx.deps.tool_calls[-1]["name"] == tool_name
    return cast(dict[str, Any], result), ctx


def _propose(package: Path, tool_name: str, thread: str = "f", **arguments: Any) -> dict[str, Any]:
    return _call(package, tool_name, thread, **arguments)[0]


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _revert(client: TestClient, item: dict[str, Any]) -> None:
    response = client.post(f"/change-items/{item['id']}/revert")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "pending"


def _status(package: Path, item: dict[str, Any]) -> str:
    stored = get_item(package, item["id"])
    assert stored is not None
    return str(stored["status"])


def _rules(package: Path) -> list[dict[str, Any]]:
    """全书的守则，按书里的先后（`created_at, id`），每一格都在：id、正文、启用、两个时刻、来自哪一条提议。"""
    return [dict(rule) for rule in load_work(package)["writingRules"]]


def _without_updated_at(rules: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """作者自己改一格（`PATCH /writing-rules/{id}` 不带 updatedAt）最后修改时间记成现在：比别的每一格和先后。"""
    return [{key: value for key, value in rule.items() if key != "updatedAt"} for rule in rules]


def _updated_at(package: Path, rule_id: str) -> str:
    return str(next(rule["updatedAt"] for rule in _rules(package) if rule["id"] == rule_id))


def _title(package: Path) -> str:
    return str(load_work(package)["title"])


# ---------------------------------------------------------------------------
# 每个动作：提 → 采 → 撤
# ---------------------------------------------------------------------------


def test_add_without_an_action_still_adds_a_rule(book: Path) -> None:
    """不填 action 是 add：老的调法（只给 text、rationale）照旧。"""
    item = _propose(book, "propose_writing_rule", text="  少用成语。 ")["item"]
    assert item["kind"] == "writing.rule.add"
    assert item["target"]["text"] == "少用成语。"


def test_edit_a_rule_text_then_undo(book: Path) -> None:
    before = _rules(book)
    item = _propose(book, "propose_writing_rule", action="edit", id=RULE_A, text="  第一人称叙事。 ")["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "writing.rule.edit", {"ruleId": RULE_A},
        # 前后两侧都是 strip 过的那一串，同库里存的样子（前端撤回时拿 after 和现在的正文比相等）。
        {"ruleId": RULE_A, "before": {"text": "第三人称叙事。"}, "after": {"text": "第一人称叙事。"}},
        {"exists": True, "text": "第三人称叙事。", "enabled": True},
    )
    assert _rules(book) == before, "提议只记进清单，不写进作品"

    client = TestClient(create_app(book))
    # 采纳：先记下那条守则采纳之前的最后修改时间（采纳记录的 updatedAt），再照作者那条路写。
    updated_at = _updated_at(book, RULE_A)
    assert client.patch(f"/writing-rules/{RULE_A}", json={"text": "第一人称叙事。"}).status_code == 200
    application = {"kind": "writingRuleEdit", "ruleId": RULE_A, "before": {"text": "第三人称叙事。"}, "after": {"text": "第一人称叙事。"},
                   "updatedAt": updated_at}
    assert _adopt(client, item, application).status_code == 200
    assert _rules(book)[0]["text"] == "第一人称叙事。"
    assert _rules(book)[0]["updatedAt"] != updated_at

    # 撤回：写回 before，连同采纳记录里那个最后修改时间——守则六格和采纳之前逐格一样。
    assert client.patch(f"/writing-rules/{RULE_A}", json={"text": "第三人称叙事。", "updatedAt": application["updatedAt"]}).status_code == 200
    _revert(client, item)
    assert _rules(book) == before


@pytest.mark.parametrize(
    ("rule_id", "enabled"),
    [pytest.param(RULE_A, False, id="停用一条启用的"), pytest.param(RULE_B, True, id="启用一条停用的")],
)
def test_set_enabled_then_undo(book: Path, rule_id: str, enabled: bool) -> None:
    before = _rules(book)
    text = next(rule["text"] for rule in before if rule["id"] == rule_id)
    item = _propose(book, "propose_writing_rule", action="set_enabled", id=rule_id, enabled=enabled)["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "writing.rule.edit", {"ruleId": rule_id},
        {"ruleId": rule_id, "before": {"enabled": not enabled}, "after": {"enabled": enabled}},
        {"exists": True, "text": text, "enabled": not enabled},
    )

    client = TestClient(create_app(book))
    updated_at = _updated_at(book, rule_id)
    assert client.patch(f"/writing-rules/{rule_id}", json={"enabled": enabled}).status_code == 200
    application = {"kind": "writingRuleEdit", "ruleId": rule_id, "before": {"enabled": not enabled}, "after": {"enabled": enabled},
                   "updatedAt": updated_at}
    assert _adopt(client, item, application).status_code == 200
    after = _rules(book)
    assert [rule["enabled"] for rule in after if rule["id"] == rule_id] == [enabled]
    assert _without_updated_at([rule for rule in after if rule["id"] != rule_id]) == _without_updated_at(
        [rule for rule in before if rule["id"] != rule_id]
    ), "只动这一条的启用"

    assert client.patch(f"/writing-rules/{rule_id}", json={"enabled": not enabled, "updatedAt": application["updatedAt"]}).status_code == 200
    _revert(client, item)
    assert _rules(book) == before


def test_remove_a_rule_then_undo_puts_it_back_in_place(book: Path) -> None:
    before = _rules(book)
    item = _propose(book, "propose_writing_rule", action="remove", id=RULE_B)["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("writing.rule.remove", {"ruleId": RULE_B}, {"ruleId": RULE_B})
    assert item["base"] == {
        "exists": True, "text": "不写心理独白。", "enabled": False, "createdAt": "2026-01-03T00:00:00.000001Z",
        "updatedAt": "2026-01-04T00:00:00.000001Z", "sourceChangeItemId": "item-earlier",
        # 适用范围（作者 10-21 使用意见第 8 条）：撤回时照它一样不少地建回来。
        "scope": [],
    }

    client = TestClient(create_app(book))
    assert client.delete(f"/writing-rules/{RULE_B}").status_code == 200
    application = {
        "kind": "writingRuleRemove", "ruleId": RULE_B, "text": "不写心理独白。", "enabled": False,
        "createdAt": "2026-01-03T00:00:00.000001Z", "updatedAt": "2026-01-04T00:00:00.000001Z", "sourceChangeItemId": "item-earlier",
    }
    assert _adopt(client, item, application).status_code == 200
    assert [rule["id"] for rule in _rules(book)] == [RULE_A, RULE_C]

    # 撤回：照采纳记录一样不少地建回来——同 id、同正文、同启用（停用的）、同两个时刻、同来自哪一条提议；回到 A、C 之间。
    restored = client.post("/writing-rules", json={
        "id": RULE_B, "text": application["text"], "enabled": application["enabled"], "createdAt": application["createdAt"],
        "updatedAt": application["updatedAt"], "sourceChangeItemId": application["sourceChangeItemId"],
    })
    assert restored.status_code == 200, restored.text
    _revert(client, item)
    assert _rules(book) == before


def test_rename_the_work_then_undo(book: Path) -> None:
    item = _propose(book, "propose_work_title", title="  夜巡录  ")["item"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "work.title", {}, {"title": "夜巡录"}, {"exists": True, "title": "巡夜录"},
    )
    assert _title(book) == "巡夜录", "提议只记进清单，不写进作品"

    client = TestClient(create_app(book))
    assert client.patch("/work", json={"title": "夜巡录"}).status_code == 200
    application = {"kind": "workTitle", "before": "巡夜录", "after": "夜巡录"}
    assert _adopt(client, item, application).status_code == 200
    assert _title(book) == "夜巡录"

    assert client.patch("/work", json={"title": "巡夜录"}).status_code == 200
    _revert(client, item)
    assert _title(book) == "巡夜录"


# ---------------------------------------------------------------------------
# 建守则那条路收 enabled / createdAt / updatedAt（撤回删守则用）
# ---------------------------------------------------------------------------


def test_create_rule_takes_enabled_and_both_times_only_when_given(book: Path) -> None:
    client = TestClient(create_app(book))
    assert client.post("/writing-rules", json={"id": "plain", "text": "新守则"}).status_code == 200
    plain = next(rule for rule in _rules(book) if rule["id"] == "plain")
    assert plain["enabled"] is True and plain["createdAt"] == plain["updatedAt"] and plain["createdAt"] > RULES[-1][3]

    revision = load_work(book)["revision"]
    for body in (
        {"id": "bad-1", "text": "坏时间", "createdAt": "昨天"},
        {"id": "bad-2", "text": "坏时间", "updatedAt": "2026-13-01"},
    ):
        response = client.post("/writing-rules", json=body)
        assert response.status_code == 422, response.text
    assert load_work(book)["revision"] == revision, "一笔都不写"


def test_patch_rule_takes_updated_at_only_when_given(book: Path) -> None:
    """`PATCH /writing-rules/{id}` 收可选的 updatedAt（撤回改一格用）：不给照旧是现在；不是时间 422、一笔不写；只给它不给正文 / 启用是空更新。"""
    client = TestClient(create_app(book))
    assert client.patch(f"/writing-rules/{RULE_C}", json={"text": "对白加引号。"}).status_code == 200
    assert _updated_at(book, RULE_C) > RULES[-1][4], "不给 updatedAt 照旧记成现在"

    rules, revision = _rules(book), load_work(book)["revision"]
    for body in (
        {"text": "坏时间", "updatedAt": "昨天"},
        {"enabled": False, "updatedAt": "2026-13-01"},
        {"updatedAt": "2026-01-02T00:00:00.000001Z"},
    ):
        response = client.patch(f"/writing-rules/{RULE_A}", json=body)
        assert response.status_code == 422, (body, response.text)
    assert (_rules(book), load_work(book)["revision"]) == (rules, revision), "一笔都不写"


# ---------------------------------------------------------------------------
# 读：停用的另列；开场清单、read_skill 照旧只带启用的
# ---------------------------------------------------------------------------


def test_read_writing_rules_lists_the_disabled_ones_apart(book: Path) -> None:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["read_writing_rules"]
    ctx = _ctx(book, "read")
    read = tool.function(ctx, at=None)
    assert [(rule["id"], rule["enabled"]) for rule in read["rules"]] == [(RULE_A, True), (RULE_C, True)]
    assert read["disabled"] == [
        {"id": RULE_B, "text": "不写心理独白。", "enabled": False, "source": "item-earlier", "updated_at": "2026-01-04T00:00:00.000001Z",
         "scope": [], "scope_label": "全部", "included": False},  # 停用的不进开场清单（单子 order-be-unticked-rules）
    ]
    assert "disabled" in tool.function_schema.description and "set_enabled" in tool.function_schema.description


def test_disabled_rules_stay_out_of_the_opening_list_and_read_skill(book: Path) -> None:
    """开场清单（上下文清单的「写作守则」那一段）和 read_skill 读「写作守则」是给模型照着写的：停用的不能混进去。"""
    ctx = _ctx(book, "opening")
    listed = agent_module.read_context_list_tool(ctx, chapter_id="c1")
    [rule_section] = [section for section in listed["sections"] if section["id"] == "rule"]
    assert [entry["detail"]["ruleId"] for entry in rule_section["entries"]] == [RULE_A, RULE_C]
    skill = agent_module.read_skill_tool(ctx, skill="写作守则")
    assert skill["found"] is True
    assert skill["body"].split("\n")[1:] == [f"{RULE_A} · 第三人称叙事。", f"{RULE_C} · 对白不加引号。"]
    assert "不写心理独白" not in skill["body"]


# ---------------------------------------------------------------------------
# 提议那一刻就拒
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tool", "arguments", "fragment"),
    [
        pytest.param("propose_writing_rule", {"action": "edit", "id": MISSING, "text": "新"}, f"找不到写作守则「{MISSING}」", id="edit 查不到"),
        pytest.param("propose_writing_rule", {"action": "set_enabled", "id": MISSING, "enabled": False}, "找不到写作守则", id="set_enabled 查不到"),
        pytest.param("propose_writing_rule", {"action": "remove", "id": MISSING}, "找不到写作守则", id="remove 查不到"),
        pytest.param("propose_writing_rule", {"action": "edit", "id": RULE_A, "text": "   "}, "守则正文不能为空", id="edit 正文空白"),
        pytest.param("propose_writing_rule", {"action": "edit", "id": RULE_A, "text": "\n 第三人称叙事。  "}, "改完和现在一样（空白不算）",
                     id="edit 只差空白"),
        pytest.param("propose_writing_rule", {"action": "edit", "id": RULE_A}, "edit 要填 text", id="edit 没给 text"),
        pytest.param("propose_writing_rule", {"action": "edit", "id": RULE_A, "text": "新", "enabled": False}, "edit 只改正文",
                     id="edit 带了 enabled"),
        pytest.param("propose_writing_rule", {"action": "set_enabled", "id": RULE_B, "enabled": False}, "「不写心理独白。」已经是停用的",
                     id="set_enabled 已经停用"),
        pytest.param("propose_writing_rule", {"action": "set_enabled", "id": RULE_A, "enabled": True}, "已经是启用的", id="set_enabled 已经启用"),
        pytest.param("propose_writing_rule", {"action": "set_enabled", "id": RULE_A}, "set_enabled 要填 enabled", id="set_enabled 没给"),
        pytest.param("propose_writing_rule", {"action": "set_enabled", "id": RULE_A, "enabled": False, "text": "新"}, "set_enabled 只改启用",
                     id="set_enabled 带了 text"),
        pytest.param("propose_writing_rule", {"action": "remove"}, "remove 要填 id", id="remove 没给 id"),
        pytest.param("propose_writing_rule", {"action": "remove", "id": RULE_A, "text": "x"}, "remove 只要 id", id="remove 带了 text"),
        pytest.param("propose_writing_rule", {"action": "edit", "text": "新"}, "edit 要填 id", id="edit 没给 id"),
        pytest.param("propose_writing_rule", {"text": "   "}, "守则正文不能为空", id="add 正文空白"),
        pytest.param("propose_writing_rule", {"text": "新", "id": RULE_A}, "新增守则不接受 id", id="add 给了 id"),
        pytest.param("propose_writing_rule", {"text": "新", "enabled": False}, "新增守则不填 enabled", id="add 给了 enabled"),
        pytest.param("propose_writing_rule", {"action": "disable", "id": RULE_A}, "「disable」不认识", id="action 不认识"),
        pytest.param("propose_work_title", {"title": "   "}, "书名不能为空", id="书名空白"),
        pytest.param("propose_work_title", {"title": " 巡夜录 "}, "书名已经是「巡夜录」了", id="书名没改"),
    ],
)
def test_refusals_say_what_is_wrong(book: Path, tool: str, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(book, tool, **arguments)
    assert result.get("error") == "invalid_target", result
    assert fragment in result["message"], result["message"]
    assert list_items(book) == []


def test_a_rule_proposed_but_not_adopted_cannot_be_used_yet(book: Path) -> None:
    """改 / 停用 / 删这一轮刚提议的新守则：说清是清单第几条、先请作者采纳那一条，不做链。"""
    new_rule_id = _propose(book, "propose_writing_rule", thread="pending", text="少用成语。")["item"]["payload"]["ruleId"]
    for arguments in (
        {"action": "edit", "id": new_rule_id, "text": "不用成语。"},
        {"action": "set_enabled", "id": new_rule_id, "enabled": False},
        {"action": "remove", "id": new_rule_id},
    ):
        result = _propose(book, "propose_writing_rule", thread="pending", **arguments)
        assert result.get("error") == "invalid_target", arguments
        assert "清单第 1 条「新增写作守则：少用成语。」" in result["message"] and "先请作者采纳那一条" in result["message"], (arguments, result)
    assert [item["kind"] for item in list_items(book)] == ["writing.rule.add"]


def test_candidates_for_the_same_place_replace_each_other(book: Path) -> None:
    """同一条守则改正文的两版互为替代，改正文和停用不是；删一条一组；两个书名提议互为候选。"""
    first = _propose(book, "propose_writing_rule", thread="groups", action="edit", id=RULE_A, text="甲")["item"]
    second = _propose(book, "propose_writing_rule", thread="groups", action="edit", id=RULE_A, text="乙")["item"]
    toggle = _propose(book, "propose_writing_rule", thread="groups", action="set_enabled", id=RULE_A, enabled=False)["item"]
    other = _propose(book, "propose_writing_rule", thread="groups", action="edit", id=RULE_C, text="丙")["item"]
    titles = [_propose(book, "propose_work_title", thread="groups", title=name)["item"] for name in ("夜巡录", "长安夜")]
    assert first["variantGroup"] == second["variantGroup"]
    assert len({first["variantGroup"], toggle["variantGroup"], other["variantGroup"]}) == 3
    assert titles[0]["variantGroup"] == titles[1]["variantGroup"]


# ---------------------------------------------------------------------------
# 采纳记录逐格核
# ---------------------------------------------------------------------------


def _cases() -> dict[str, tuple[str, dict[str, Any], dict[str, Any], list[tuple[str, dict[str, Any]]]]]:
    """每一类：工具、提议的参数、对的采纳记录、一串错的（各错一格）。对的那一条最后也要过——错的被拒是因为那一格，不是因为别的。"""
    removed = {
        "kind": "writingRuleRemove", "ruleId": RULE_B, "text": "不写心理独白。", "enabled": False,
        "createdAt": "2026-01-03T00:00:00.000001Z", "updatedAt": "2026-01-04T00:00:00.000001Z", "sourceChangeItemId": "item-earlier",
    }
    return {
        "writingRuleEdit-text": (
            "propose_writing_rule", {"action": "edit", "id": RULE_A, "text": "第一人称叙事。"},
            {"kind": "writingRuleEdit", "ruleId": RULE_A, "before": {"text": "第三人称叙事。"}, "after": {"text": "第一人称叙事。"},
             "updatedAt": "2026-01-02T00:00:00.000001Z"},
            [
                ("another rule", {"ruleId": RULE_C}),
                ("updatedAt not a time", {"updatedAt": "昨天"}),
                ("updatedAt empty", {"updatedAt": ""}),
                ("updatedAt of a wrong type", {"updatedAt": None}),
                ("after is not the proposal", {"after": {"text": "别的"}}),
                ("after is the other cell", {"before": {"enabled": True}, "after": {"enabled": False}}),
                ("two cells", {"before": {"text": "第三人称叙事。", "enabled": True}, "after": {"text": "第一人称叙事。", "enabled": True}}),
                ("before another cell", {"before": {"enabled": True}}),
                ("blank text", {"after": {"text": "  "}}),
                ("an unknown cell", {"before": {"title": "x"}, "after": {"title": "y"}}),
            ],
        ),
        "writingRuleEdit-enabled": (
            "propose_writing_rule", {"action": "set_enabled", "id": RULE_B, "enabled": True},
            {"kind": "writingRuleEdit", "ruleId": RULE_B, "before": {"enabled": False}, "after": {"enabled": True},
             "updatedAt": "2026-01-04T00:00:00.000001Z"},
            [
                ("another rule", {"ruleId": RULE_A}),
                ("after is not the proposal", {"after": {"enabled": False}}),
                ("enabled not a bool", {"after": {"enabled": 1}}),
            ],
        ),
        "writingRuleRemove": (
            "propose_writing_rule", {"action": "remove", "id": RULE_B},
            removed,
            [
                ("another rule", {"ruleId": RULE_A}),
                ("enabled not a bool", {"enabled": 0}),
                ("blank text", {"text": " "}),
                ("createdAt not a time", {"createdAt": "昨天"}),
                ("updatedAt empty", {"updatedAt": ""}),
                ("source of a wrong type", {"sourceChangeItemId": 3}),
            ],
        ),
        "workTitle": (
            "propose_work_title", {"title": "夜巡录"},
            {"kind": "workTitle", "before": "巡夜录", "after": "夜巡录"},
            [
                # 刀「改书名撤回不回去」：记录写的不是提议的书名，绑定要拒。
                ("after is not the proposal", {"after": "长安夜"}),
                ("blank after", {"after": "  "}),
                ("before of a wrong type", {"before": None}),
            ],
        ),
    }


@pytest.mark.parametrize("kind", list(_cases()))
def test_every_field_of_the_undo_record_is_checked(book: Path, kind: str) -> None:
    tool, arguments, good, wrongs = _cases()[kind]
    item = _propose(book, tool, **arguments)["item"]
    other_kind = (
        {"kind": "workTitle", "before": "巡夜录", "after": "夜巡录"}
        if not kind.startswith("workTitle")
        else {"kind": "writingRuleEdit", "ruleId": RULE_A, "before": {"text": "a"}, "after": {"text": "b"}}
    )
    missing_key = next(key for key in good if key != "kind")
    client = TestClient(create_app(book))
    for label, application in [
        *((label, {**good, **change}) for label, change in wrongs),
        ("extra field", {**good, "chapterId": "c1"}),
        ("missing field", {key: value for key, value in good.items() if key != missing_key}),
        # 改守则一格少了采纳之前的最后修改时间（CONTROL 10-15）：撤回写不回原样。
        *((("missing updatedAt", {key: value for key, value in good.items() if key != "updatedAt"}),) if "updatedAt" in good else ()),
        ("other kind", other_kind),
    ]:
        response = _adopt(client, item, application)
        assert response.status_code == 422, (label, response.text)
        assert response.json()["error"] == "bad_application", label
        assert _status(book, item) == "pending", label
    adopted = _adopt(client, item, good)
    assert adopted.status_code == 200, adopted.text
    assert _status(book, item) == "adopted"


@pytest.mark.parametrize(
    ("arguments", "application"),
    [
        pytest.param(
            {"action": "edit", "id": RULE_A, "text": "新"},
            {"kind": "writingRuleEdit", "ruleId": RULE_A, "before": {"text": "第三人称叙事。"}, "after": {"text": "新"},
             "updatedAt": "2026-01-02T00:00:00.000001Z"},
            id="改正文的守则被作者删了",
        ),
        pytest.param(
            {"action": "set_enabled", "id": RULE_A, "enabled": False},
            {"kind": "writingRuleEdit", "ruleId": RULE_A, "before": {"enabled": True}, "after": {"enabled": False},
             "updatedAt": "2026-01-02T00:00:00.000001Z"},
            id="停用的守则被作者删了",
        ),
    ],
)
def test_adopting_when_the_rule_is_gone_is_refused(book: Path, arguments: dict[str, Any], application: dict[str, Any]) -> None:
    item = _propose(book, "propose_writing_rule", **arguments)["item"]
    client = TestClient(create_app(book))
    assert client.delete(f"/writing-rules/{RULE_A}").status_code == 200
    refused = _adopt(client, item, application)
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"] == "writing_rule_missing"
    assert _status(book, item) == "pending"


# ---------------------------------------------------------------------------
# 下一轮按名字听得到
# ---------------------------------------------------------------------------


def test_next_round_hears_them_by_name(book: Path) -> None:
    _propose(book, "propose_writing_rule", thread="names", action="edit", id=RULE_A, text="第一人称叙事。")
    _propose(book, "propose_writing_rule", thread="names", action="set_enabled", id=RULE_B, enabled=True)
    removed = _propose(book, "propose_writing_rule", thread="names", action="remove", id=RULE_C)["item"]
    _propose(book, "propose_work_title", thread="names", title="夜巡录")
    client = TestClient(create_app(book))
    assert client.delete(f"/writing-rules/{RULE_C}").status_code == 200
    application = {
        "kind": "writingRuleRemove", "ruleId": RULE_C, "text": "对白不加引号。", "enabled": True,
        "createdAt": "2026-01-05T00:00:00.000001Z", "updatedAt": "2026-01-05T00:00:00.000001Z", "sourceChangeItemId": None,
    }
    assert _adopt(client, removed, application).status_code == 200
    text = agent_module._proposal_outcomes(load_work(book), str(book), "names")
    assert text is not None
    for line in (
        "writing.rule.edit｜写作守则「第三人称叙事。」｜还在待定", "writing.rule.edit｜写作守则「不写心理独白。」｜还在待定",
        "writing.rule.remove｜写作守则「对白不加引号。」｜已采纳", "work.title｜书名「巡夜录」改成「夜巡录」｜还在待定",
    ):
        assert line in text, text
