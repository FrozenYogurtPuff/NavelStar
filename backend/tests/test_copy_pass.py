"""单 COPYA A 段 be 的判据（`orders/order-copy-pass.md`，底稿 `worker-out/copy-pass/be-strings.md`）：

1. 拿不回的原因按墓碑的种类挑句子（`tombstone.plain_reasons(kind, …)`）：同一个英文短语在不同种类下「它」说的不是同一样东西。每一种按种类另写
   的句子各造一个真的拿不回，走真路由，比 409 的 `detail`、时间线上那一条的 `why`；提议卡那条路（`undo-check` 的 `plain`）也按种类。
2. 「墓碑」是内部词，回给前端的字串里一处都没有。
3. 只拿回这一样勾了用不到的东西：说屏幕上的名字，不说内部类名和 id。
"""
from __future__ import annotations

import ast
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _why(client: TestClient, tombstone_id: str) -> Any:
    entries = _ok(client.get("/history/timeline", params={"show": "deleted"}))["entries"]
    return next(one for one in entries if one["tombstoneId"] == tombstone_id)["why"]


def _deleted(client: TestClient, path: str) -> str:
    return str(_ok(client.delete(f"{path}?tombstone=1"))["tombstoneId"])


Step = Callable[[TestClient], Any]

# 名字：（删的那一样（带墓碑）, 删之前做的, 删之后作者又做的, 拿回时那一句）。样书里：故事线 l2 上的节点 n5 定在 t0、它的对应正文也定在 t0；
# k1 在 t3 有一版描述；rel2 是 k1 — k2；c1 有对应正文 ref-n1-1（节点 n1）。
CASES: dict[str, tuple[str, Step | None, Step, str]] = {
    # 单子点名的三种。
    "story-line": (
        "/story-lines/l2", None, lambda c: _ok(c.delete("/time-nodes/t0")),
        "故事线上节点所在的时间点已被删除。故事线上节点的对应正文所在的时间点已被删除。",
    ),
    "card-version": (
        "/cards/concept/k1/snapshots/t3", None, lambda c: _ok(c.delete("/time-nodes/t3")),
        "这个版本所在的时间点已被删除。",
    ),
    "relation-deleted-on-its-own": (
        "/relations/rel2", None, lambda c: _ok(c.delete("/concepts/k2")),
        "这张关系卡另一端的设定卡已被删除。",
    ),
    # 同一条规矩（「它」原来说错了东西），CONTROL 11-12 留着的那几种。
    "chapter-whose-text-ref-node-is-gone": (
        "/chapters/c1", None, lambda c: _ok(c.delete("/plan-nodes/n1")),
        "这一章的对应正文所属的计划节点已被删除。",
    ),
    "text-ref-whose-chapter-is-gone": (
        "/text-refs/ref-n1-1", None, lambda c: _ok(c.delete("/chapters/c1")),
        "这一处对应正文指向的章已被删除。",
    ),
    # k4 没有关系卡、没有哪一刻的描述：删了它，没了的只有「存在时间设在 t3 上的那张卡」这一样（k5 也从 t3 起，但它还在）。
    "time-point-whose-card-is-gone": (
        "/time-nodes/t3", lambda c: _ok(c.patch("/cards/concept/k4/existence", json={"existsFrom": "t3"})),
        lambda c: _ok(c.delete("/concepts/k4")),
        "登场或退场设在此时间点的设定卡已被删除。",
    ),
}


@pytest.mark.parametrize("case", list(CASES))
def test_a_refusal_reads_in_the_words_of_what_was_deleted(client: TestClient, case: str) -> None:
    """判据（A 段 1）：拿不回时那一句按删的是哪一种挑——故事线说线上节点、清掉的那一版说这一版、直接删的关系卡不说「连带删掉的」、删章说这一章
    的对应正文、删一条对应正文说它自己、删时间点说存在时间设在它上面的卡（~~还多一句「存在时间后来改过」~~）。409 的 `detail` 和时间线上的
    `why` 是同一句。变异点：先查通用那张（单子那一刀，红在故事线那一格）；时间线不传种类；删时间点卡没了还报「改过」。"""
    path, before_delete, after_delete, words = CASES[case]
    if before_delete is not None:
        before_delete(client)
    tombstone_id = _deleted(client, path)
    after_delete(client)
    refused = client.post(f"/tombstones/{tombstone_id}/restore")
    assert (refused.status_code, refused.json()["error"], refused.json()["detail"]) == (409, "already_modified", words)
    assert _why(client, tombstone_id) == words


def test_undoing_an_ai_deleted_relation_reads_in_its_own_words(seeded: Path, client: TestClient) -> None:
    """提议卡那条路（`GET /change-items/{id}/undo-check` 的 `plain`，协作对话管理「已无法撤回」那一句）也按种类挑：AI 删的关系卡不是「连带删掉的」。
    变异点：undo-check 不传种类。"""
    from backend.change_set import append_item, update_status

    tombstone_id = _deleted(client, "/relations/rel2")
    item = append_item(seeded, thread_id="copy-pass", round_id="round-1", kind="relation.remove", target={"id": "rel2"}, payload={},
                       rationale="r", base={})
    update_status(seeded, item["id"], "adopted", {"kind": "relationRemove", "targetId": "rel2", "tombstoneId": tombstone_id})
    _ok(client.delete("/concepts/k2"))
    check = _ok(client.get(f"/change-items/{item['id']}/undo-check"))
    assert (check["canUndo"], check["reasons"], check["plain"]) == (False, ["relation endpoint is missing"], "这张关系卡另一端的设定卡已被删除。")


def _screen_strings_with(word: str) -> list[str]:
    """后端回给前端的字串里带 `word` 的（AST：跳过文档字符串、赋值下面那一句说明、日志、`Field(description=…)`——那几样不上屏）。"""
    root = Path(__file__).resolve().parents[1]
    found: list[str] = []
    # 接口按区域拆进了 backend/routes/（SPLITROUTES）：一起扫。报相对 backend/ 的路径，`routes/history.py` 不会被当成 B_FILES 里的 `history.py`。
    for path in sorted([*root.glob("*.py"), *root.glob("routes/*.py")]):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        parents = {id(child): node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Constant) and isinstance(node.value, str) and word in node.value):
                continue
            if isinstance(parents.get(id(node)), ast.Expr):  # 文档字符串、赋值下面那一句说明
                continue
            up: ast.AST = node
            skip = False
            while id(up) in parents:
                up = parents[id(up)]
                if isinstance(up, ast.keyword) and up.arg == "description":
                    skip = True
                if isinstance(up, ast.Call):
                    func = up.func
                    name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
                    owner = getattr(func, "value", None)
                    owner_name = str(getattr(owner, "id", getattr(owner, "attr", "")))
                    if name == "Field" or re.search(r"(?i)log", owner_name) or name in ("debug", "info", "warning", "error", "exception"):
                        skip = True
            if not skip:
                found.append(f"{path.relative_to(root).as_posix()}:{node.lineno} {node.value[:40]}")
    return found


def test_the_word_tombstone_never_reaches_the_screen(client: TestClient) -> None:
    """判据（A 段 2）：「墓碑」是内部词。撤回一条不存在的删除记录 404 说「这条删除记录不存在。」；全后端回给前端的字串里「墓碑」0 处。
    变异点：404 改回「没有这一份墓碑」。"""
    missing = client.post("/tombstones/no-such-record/restore")
    assert (missing.status_code, missing.json()) == (404, {"error": "not_found", "detail": "这条删除记录不存在。"})
    assert _screen_strings_with("墓碑") == []
    # 守卫自己认得出：同一套扫法扫一个确实上屏的词，扫得到。
    assert any(one.startswith("routes/proposals.py:") for one in _screen_strings_with("这条删除记录不存在"))


# 文案单 B 段（作者 11-12 采纳的叫法表）管的那几份：历史、撤回删除、只恢复当前项、每小时自动保存、模型出错那几句。
B_FILES = ("tombstone.py", "tombstone_more.py", "history.py", "history_compare.py", "history_item.py", "history_labels.py", "history_timeline.py",
           "autosave.py", "run_errors.py")
# 表里换掉的叫法和顺手改掉的口语：复原 / 拿回 → 撤回删除、恢复；一份 / 那一份 → 版本；存档 → 保存；时间段 / 分组 → 时间文件夹；存在时间 → 登场 / 退场；
# 书里 → 作品中；已经没了 → 已被删除；再问一次 / 看一眼 / 没能 / 这一样 / 删掉 → 常见软件的说法。
RETIRED = ("复原", "拿回", "拿不回", "那一份", "这一份", "存档", "时间段", "分组", "存在时间", "书里", "已经没了", "再问一次", "看一眼", "没能", "这一样", "删掉")


def test_the_retired_words_are_gone_from_what_these_files_put_on_screen() -> None:
    """判据（B 段）：这几份回给前端的字串里，表里换掉的叫法一处都没有（同 A 段那条守卫的扫法，只扫 B 段管的这几份）；撤回删除那一路不带动作前缀。
    变异点：任一句改回原话；`plain_reasons` 又加回「撤回删除失败：」。"""
    found = {word: [one for one in _screen_strings_with(word) if one.split(":", 1)[0] in B_FILES] for word in RETIRED}
    assert {word: hits for word, hits in found.items() if hits} == {}
    # 撤回删除、只恢复当前项这两路只回原因句、不带动作前缀（CONTROL 11-12：前缀一律前端加）：拿不回的原因、时间线、404 / 409、预览里
    # 恢复不了的那一句、cannot_take_back / needs_more 的 detail 里没有「…失败：」。
    restore_files = ("tombstone.py", "tombstone_more.py", "history_timeline.py", "history_item.py")
    assert [one for one in _screen_strings_with("失败：") if one.split(":", 1)[0] in restore_files] == []
    from backend.tombstone import plain_reasons
    assert plain_reasons("relationRemove", ["relation endpoint is missing", "relation still exists"]) == (
        "这张关系卡另一端的设定卡已被删除。这张关系卡的 id 已被其他关系卡占用。")
    # 守卫自己认得出：同一套扫法扫新话，几份里都扫得到。
    assert any(one.startswith("tombstone.py:") for one in _screen_strings_with("已被删除。"))
    assert any(one.startswith("history_item.py:") for one in _screen_strings_with("不是恢复当前项所需的。"))
    assert any(one.startswith("autosave.py:") for one in _screen_strings_with("每小时自动保存"))


def test_ticking_something_not_needed_says_its_name_not_its_id(client: TestClient) -> None:
    """判据（A 段 3）：只拿回这一样，勾了它用不到的东西——说屏幕上的名字（同牵连清单），不说内部类名和 id；有一样找不到名字就只说几项。
    变异点：改回「…：concept k2」。"""
    version = str(_ok(client.post("/history", json={"label": "早上那一份", "source": "manual"}))["id"])
    _ok(client.delete("/concepts/k2"))
    preview = _ok(client.get(f"/history/{version}/take-back", params={"kind": "relation", "id": "rel2"}))
    needed = [{"kind": str(one["kind"]), "id": str(one["id"])} for one in preview["needs"]]
    chapter = _ok(client.get("/history/compare/entry", params={"from": "current", "to": version, "kind": "chapter", "id": "c1"}))["name"]
    assert chapter

    def take_back(also: list[dict[str, str]]) -> Any:
        return client.post(f"/history/{version}/take-back", json={"kind": "relation", "id": "rel2", "also": also})

    named = take_back([*needed, {"kind": "chapter", "id": "c1"}])
    assert (named.status_code, named.json()["error"], named.json()["detail"]) == (409, "cannot_take_back", f"勾选的「{chapter}」不是恢复当前项所需的。")
    unnamed = take_back([*needed, {"kind": "chapter", "id": "c1"}, {"kind": "chapter", "id": "no-such-chapter"}])
    assert (unnamed.status_code, unnamed.json()["detail"]) == (409, "勾选的 2 项不是恢复当前项所需的。")
    for refused in (named, unnamed):
        assert not re.search(r"[A-Za-z]", str(refused.json()["detail"]).replace(str(chapter), ""))
