"""`e2e_fixture.py` is a second entry point, and it owes the same registrations.

`cards.py` registers its aggregate loader at import time (`aggregate_assembler.
register(_load_cards)`), so `backend.app` — the composition root — carries an
explicit `from . import cards as _cards`. `backend.e2e_fixture` reaches the
same product code without ever going through `app.py`, and it was missing that
import: `load_work` then kept `storage.py`'s placeholder loader and reported
zero concepts and zero relations, so a card proposal built through the fixture
was built against an empty world.

Why a subprocess. `sys.modules` is shared by the whole pytest process, and this
suite imports `backend.app` in a dozen other modules. Whichever module gets
imported first puts `backend.cards` in `sys.modules` for everybody, so an
in-process assertion here would be green no matter what `e2e_fixture.py`
contains. The check is only meaningful in an interpreter that imports
`backend.e2e_fixture` and nothing else — hence the child below, which also
installs a meta-path finder that refuses `backend.app` outright rather than
merely hoping nobody imports it.
"""
from __future__ import annotations

import json
import os
import re
import site
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import e2e_fixture
from backend.e2e_fixture import _all_kinds_calls
from backend.storage import sample_seed

REPO_ROOT = Path(__file__).resolve().parents[2]

# Runs in a fresh interpreter. It must not import `backend.app`, directly or by
# any transitive route, or the registration it is testing for would arrive from
# the wrong place and the guard would pass while `e2e_fixture.py` stays broken.
CHILD = """
import json, sys


class RefuseApp:
    \"\"\"Make importing the composition root impossible, not merely unlikely.\"\"\"

    def find_spec(self, fullname, path=None, target=None):
        if fullname == "backend.app" or fullname.startswith("backend.app."):
            raise AssertionError(
                "backend.app was imported; this guard would then prove nothing"
            )
        return None


sys.meta_path.insert(0, RefuseApp())

import backend.e2e_fixture  # noqa: F401  (the only entry point under test)

from backend.storage import load_work

work = load_work(sys.argv[1])
assert "backend.app" not in sys.modules, sorted(sys.modules)
print(json.dumps({
    "concepts": len(work["concepts"]),
    "relations": len(work["relations"]),
    "cards_imported": "backend.cards" in sys.modules,
    "app_imported": "backend.app" in sys.modules,
}))
"""


def test_e2e_fixture_registers_cards_without_the_composition_root(seeded: Path) -> None:
    inherited_pythonpath = os.environ.get("PYTHONPATH")
    # The fixture deliberately runs with the test's isolated HOME.  Preserve
    # the interpreter's already-installed user packages explicitly; otherwise
    # openai is found in the interpreter site while its typing_extensions
    # dependency disappears when Python recomputes the user-site path.
    user_site = site.getusersitepackages()
    paths = [str(REPO_ROOT), user_site]
    if inherited_pythonpath:
        paths.append(inherited_pythonpath)
    environment = {**os.environ, "PYTHONPATH": os.pathsep.join(paths)}
    finished = subprocess.run(
        [sys.executable, "-c", CHILD, str(seeded)],
        cwd=REPO_ROOT, env=environment, capture_output=True, text=True, check=False, encoding="utf-8",
    )
    assert finished.returncode == 0, finished.stderr
    loaded = json.loads(finished.stdout)

    assert loaded["app_imported"] is False
    assert loaded["cards_imported"] is True, (
        "backend.e2e_fixture must import backend.cards for its registrations"
    )
    # The expected counts are read out of the seed rather than written down, so
    # a richer sample cannot quietly turn this into an assertion about nothing.
    seed = sample_seed()
    assert loaded["concepts"] == len(seed["concepts"]) > 0
    assert loaded["relations"] == len(seed["relations"]) > 0


def _proposal_kinds_from_contract() -> set[str]:
    contract = json.loads(
        (REPO_ROOT / "contracts/change-applications.json").read_text(encoding="utf-8")
    )
    return {
        value["proposalKind"]
        for value in contract["kinds"].values()
        if value["proposalKind"] is not None
    }


def _thread_list(package: Path) -> list[dict[str, Any]]:
    with TestClient(e2e_fixture._agent_app(str(package))) as client:
        response = client.get("/agent/threads")
        assert response.status_code == 200, response.text
        return response.json()


def _frontend_change_kinds() -> set[str]:
    source = (REPO_ROOT / "frontend" / "src" / "changeList.ts").read_text(encoding="utf-8")
    block = source.split("const CHANGE_KINDS =", 1)[1].split("export function shapeOf", 1)[0]
    return set(re.findall(r'^\s+"([a-z_.]+)",$', block, re.MULTILINE))


def test_t7_merged_tools_keep_their_registered_change_kinds(seed: dict[str, Any]) -> None:
    calls = _all_kinds_calls(seed)
    by_tool: dict[str, set[str]] = {}
    for call in calls:
        by_tool.setdefault(str(call["tool"]), set()).add(str(call["kind"]))
    # 参考资料挪 / 删、时间轴新建 / 解散分组（H 单，10-15）。
    assert by_tool["propose_material"] == {"material.add", "material.edit", "material.move", "material.remove"}
    assert by_tool["propose_relation"] == {"relation.add", "relation.remove"}
    assert by_tool["propose_time_point"] == {
        "time.point.add", "time.point.move", "time.point.rename", "time.point.remove", "time.folder.add", "time.folder.dissolve",
    }
    source = (Path(__file__).parents[2] / "frontend/src/changeList.ts").read_text(encoding="utf-8")
    registered = set(re.findall(r'"([^"\\]+)"\s*,\n\s*\{\s*shape:', source))
    merged = by_tool["propose_material"] | by_tool["propose_relation"] | by_tool["propose_time_point"]
    assert merged <= registered
    # 写作守则改正文 / 删、改书名（F 单，10-15）。
    assert by_tool["propose_writing_rule"] == {"writing.rule.add", "writing.rule.edit", "writing.rule.remove"}
    assert by_tool["propose_work_title"] == {"work.title"}


def test_all_kinds_call_script_covers_all_change_list_kinds(seed: dict[str, Any]) -> None:
    calls = e2e_fixture._all_kinds_calls(seed)
    actual_kinds = {str(call["kind"]) for call in calls}
    assert actual_kinds == _frontend_change_kinds()
    # ~~47~~：10-15 G 单加了笔记、笔记文件夹那八类（note.*）；~~55~~：D 单加了设定卡分类那五类；~~60~~：H 单加了参考资料挪 / 删、节拍改一格、
    # 时间轴新建 / 解散分组那五类；~~65~~：E 单加了删概念卡；~~66~~：F 单加了写作守则改一格 / 删、改书名那三类。
    assert len(calls) == 69
    assert [call["kind"] for call in calls].count("card.add") == 1
    # 挪计划节点这一轮只有同层换先后那一条；跨线连子树那一条另起一轮（同一轮同一类会合成一行，见 `CROSS_LINE_MOVE_CALL`）。
    assert [call["args"]["action"] for call in calls if call["kind"] == "plan.node.move"] == ["move"]
    assert (e2e_fixture.CROSS_LINE_MOVE_CALL["kind"], e2e_fixture.CROSS_LINE_MOVE_CALL["args"]["action"]) == ("plan.node.move", "relocate")


def test_gated_model_waits_for_release_between_two_proposals(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading
    import time

    gate = tmp_path / "gate"
    monkeypatch.setattr(e2e_fixture._agent, "configured_model", lambda: e2e_fixture._gated_model(gate))
    result: dict[str, Any] = {}

    def request() -> None:
        with TestClient(e2e_fixture._agent_app(str(seeded))) as client:
            result["response"] = client.post(
                "/agent/chat",
                headers={"x-agent-thread-id": "gated", "x-agent-focus": "{}", "x-agent-now-time-id": "t1"},
                json={
                    "threadId": "gated", "runId": "gated-run",
                    "messages": [{"id": "gated-user", "role": "user", "content": "中途停住"}],
                    "tools": [], "context": [], "forwardedProps": {"contextText": ""},
                },
            )

    worker = threading.Thread(target=request)
    worker.start()
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (gate / "paused").exists():
        time.sleep(0.01)
    assert (gate / "paused").is_file()
    assert worker.is_alive()
    (gate / "release").write_text("release", encoding="utf-8")
    worker.join(timeout=10)
    assert not worker.is_alive()
    assert result["response"].status_code == 200
    with TestClient(e2e_fixture._agent_app(str(seeded))) as client:
        items = client.get("/change-items", params={"threadId": "gated"}).json()
    assert [item["payload"]["description"] for item in items] == [
        "闸前的第一条提议。", "放行后的第二条提议。",
    ]


def test_all_kinds_fixture_creates_one_pending_item_per_proposal_kind(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    config_home = tmp_path / "isolated-config"
    config_home.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config_home))
    before = _thread_list(seeded)

    result = e2e_fixture.create_all_kinds_fixture(seeded)

    expected_kinds = {
        "chapter.rename", "chapter.move", "chapter.add", "chapter.remove", "chapter.split", "chapter.merge",
        "beat.add", "beat.remove", "beat.move", "beat.range", "beat.split", "beat.merge",
        "material.edit", "material.add", "writing.rule.add",
        "plan.node.add", "plan.node.remove", "plan.node.move", "plan.node.body",
        "time.point.add", "time.point.move", "time.point.rename", "time.point.remove",
        "card.add", "card.description", "card.existence", "card.fields", "card.field_values", "relation.add", "relation.remove",
        "text.replace", "text.insert", "chapter.outline", "volume.outline",
        "story_line.add", "story_line.rename", "story_line.move", "story_line.remove", "story_line.settings",
        "volume.add", "volume.rename", "volume.move", "volume.remove",
        "plan.node.ref.add", "plan.node.ref.update", "plan.node.ref.remove",
        "plan.node.fields",
        # 笔记、笔记文件夹（G 单，10-15）。
        "note.add", "note.edit", "note.move", "note.remove",
        "note.folder.add", "note.folder.rename", "note.folder.move", "note.folder.remove",
        # 设定卡的分类（作者 10-14）。
        "card_category.add", "card_category.rename", "card_category.move", "card_category.remove", "card_category.settings",
        # 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组（H 单，10-15）。
        "material.move", "material.remove", "beat.fields", "time.folder.add", "time.folder.dissolve",
        # 删概念卡（E 单，10-15）。
        "card.remove",
        # 写作守则改一格 / 删、改书名（F 单，10-15）。
        "writing.rule.edit", "writing.rule.remove", "work.title",
    }
    assert len(expected_kinds) == 69
    assert {item["kind"] for item in result["items"]} == expected_kinds
    # 多出来的两条：在此基础上修改出来的第二版守则（第二轮）、跨线挪计划节点那一条（第三轮）。
    assert len(result["items"]) == len(expected_kinds) + 2
    assert {item["status"] for item in result["items"]} == {"pending"}
    assert sum(item["kind"] == "writing.rule.add" for item in result["items"]) == 2

    after = _thread_list(seeded)
    assert len(after) == len(before) + 1
    created = [item for item in after if item["threadId"] == result["thread_id"]]
    assert len(created) == 1
    assert created[0]["roundCount"] == 3

    with TestClient(e2e_fixture._agent_app(str(seeded))) as client:
        items_response = client.get(
            "/change-items", params={"threadId": result["thread_id"]},
        )
        assert items_response.status_code == 200, items_response.text
        items = items_response.json()
        thread_response = client.get(f"/agent/threads/{result['thread_id']}")
        assert thread_response.status_code == 200, thread_response.text
        thread = thread_response.json()
    assert len(thread["rounds"]) == 3
    assert {round_item["id"] for round_item in thread["rounds"]} == set(result["round_ids"])
    assert [len(round_item["toolCalls"]) for round_item in thread["rounds"]] == [69, 1, 1]

    by_kind = {item["kind"]: item for item in items}
    assert set(by_kind) == expected_kinds
    # 两条挪动都记成具体落点三格，base 是记提议那一刻在哪：同层那一条 n6 排到 n1 后面；跨线那一条（第三轮）n3（连同 n4）挪到北衙旧案、n5 后面。
    moves = {item["target"]["id"]: (item["payload"], item["base"]) for item in items if item["kind"] == "plan.node.move"}
    assert moves == {
        "n6": ({"line_id": "l1", "parent_id": None, "after_id": "n1"}, {"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n3"}),
        "n3": ({"line_id": "l2", "parent_id": None, "after_id": "n5"}, {"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n1"}),
    }
    # 两条不在同一轮：同一轮同一类会合成一行，逐类找卡、数「应用」都会少一张（`CROSS_LINE_MOVE_CALL`）。
    assert len({item["setId"] for item in items if item["kind"] == "plan.node.move"}) == 2
    assert (by_kind["plan.node.fields"]["target"], by_kind["plan.node.fields"]["payload"]) == (
        {"id": "n1"}, {"title": "沈砚入巡夜司（T11）"},
    )
    # Add proposals intentionally have no prior object.  Their product tools
    # therefore record {}, while every other proposal has a real old state.
    assert by_kind["chapter.add"]["base"] == {}
    assert by_kind["beat.add"]["base"] == {}
    for kind, item in by_kind.items():
        if kind not in {"chapter.add", "beat.add", "card.add"}:
            assert item["base"], kind
    for kind in ("chapter.split", "chapter.merge", "beat.split", "beat.merge"):
        assert by_kind[kind]["base"] == by_kind[kind]["payload"]["preview"]["before"]
    assert set(by_kind["chapter.remove"]["base"]) == {"title", "volumeId"}
    assert set(by_kind["beat.remove"]["base"]) == {"chapterId", "title"}

    # The fixture derives targets from the current seed.  Direct proposal
    # targets are all distinct; split/merge calls also use disjoint members.
    direct_target_ids = [
        by_kind[kind]["target"][key]
        for kind, key in {
            "chapter.rename": "chapterId",
            "chapter.move": "chapterId",
            "chapter.remove": "chapterId",
            "chapter.split": "chapterId",
            "beat.remove": "beatId",
            "beat.move": "beatId",
            "beat.range": "beatId",
            "beat.split": "beatId",
            "material.edit": "materialId",
        }.items()
    ]
    assert len(direct_target_ids) == len(set(direct_target_ids))
    direct_chapter_ids = {
        by_kind[kind]["target"]["chapterId"]
        for kind in ("chapter.rename", "chapter.move", "chapter.remove", "chapter.split")
    }
    merge_chapter_ids = set(by_kind["chapter.merge"]["payload"]["chapterIds"])
    assert len(merge_chapter_ids) == 2
    assert direct_chapter_ids.isdisjoint(merge_chapter_ids)
    direct_beat_ids = {
        by_kind[kind]["target"]["beatId"]
        for kind in ("beat.remove", "beat.move", "beat.range", "beat.split")
    }
    merge_beat_ids = set(by_kind["beat.merge"]["payload"]["beatIds"])
    assert len(merge_beat_ids) == 2
    assert direct_beat_ids.isdisjoint(merge_beat_ids)


def test_all_kinds_fixture_builds_the_two_rules_with_fixed_ids_and_times(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """写作守则那两类（F 单）落在夹具先建的两条守则上：id、正文、启用、两个时刻写死（e2e 按它们认、撤回删守则要放回原位）。"""
    config_home = tmp_path / "isolated-config"
    config_home.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config_home))
    from backend.storage import load_work

    result = e2e_fixture.create_all_kinds_fixture(seeded)

    rules = [
        {key: rule[key] for key in ("id", "text", "enabled", "createdAt", "updatedAt")}
        for rule in load_work(seeded)["writingRules"]
    ]
    assert rules == [dict(rule) for rule in e2e_fixture.ALL_KINDS_RULES]
    assert [rule["enabled"] for rule in rules] == [False, True], "删的那一条停用着、排在前面；改的那一条启用"
    by_kind = {item["kind"]: item for item in result["items"]}
    assert by_kind["writing.rule.edit"]["payload"] == {
        "ruleId": e2e_fixture.RULE_TO_EDIT_ID, "before": {"text": "T11要改的守则：对白不加引号。"},
        "after": {"text": e2e_fixture.RULE_EDITED_TEXT},
    }
    assert by_kind["writing.rule.remove"]["target"] == {"ruleId": e2e_fixture.RULE_TO_REMOVE_ID}
    assert by_kind["work.title"]["payload"] == {"title": e2e_fixture.WORK_NEW_TITLE}


def test_all_kinds_fixture_adds_same_target_derived_writing_rule_pair(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    config_home = tmp_path / "isolated-config"
    config_home.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config_home))

    result = e2e_fixture.create_all_kinds_fixture(seeded)

    writing_rules = [item for item in result["items"] if item["kind"] == "writing.rule.add"]
    assert len(writing_rules) == 2
    first = next(item for item in writing_rules if item["derivedFromItemId"] is None)
    second = next(item for item in writing_rules if item["derivedFromItemId"] is not None)
    assert second["derivedFromItemId"] == first["id"]
    assert second["target"]["text"] != first["target"]["text"]
    assert second["variantGroup"] != first["variantGroup"]
    assert result["round_ids"] == [result["round_id"], result["derived_round_id"], result["layout_round_id"]]

    with TestClient(e2e_fixture._agent_app(str(seeded))) as client:
        items = client.get(
            "/change-items", params={"threadId": result["thread_id"]},
        ).json()
        # ~~49~~：10-15 G 单多了笔记那八类、D 单多了设定卡分类那五类（~~60~~ 类各一条，外加第二版守则、跨线挪动那两条）；~~62~~：H 单又多了
        # 五类；~~67~~：E 单又多了删概念卡；~~68~~：F 单又多了三类（69 类各一条 + 那两条）。
        assert len(items) == 71
        by_id = {item["id"]: item for item in items}
        assert by_id[second["id"]]["derivedFromItemId"] == first["id"]
        response = client.patch(
            f"/change-items/{second['id']}/status",
            json={"status": "adopted", "application": {
                "kind": "writingRuleAdd",
                "ruleId": second["payload"]["ruleId"],
                "text": second["payload"]["text"],
            }},
        )
        assert response.status_code == 200, response.text
        adopted_items = client.get(
            "/change-items", params={"threadId": result["thread_id"]},
        ).json()
    adopted_by_id = {item["id"]: item for item in adopted_items}
    # ~~superseded~~：作者 10-28 起采纳同一家里的一版，别的待处理版本自动拒绝。
    assert (adopted_by_id[first["id"]]["status"], adopted_by_id[first["id"]]["outcomeNote"]) == ("rejected", "选了版本 2，自动拒绝")
    assert adopted_by_id[second["id"]]["status"] == "adopted"


def test_all_kinds_fixture_refuses_repo_data_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_data = tmp_path / "repository-data"
    fake_package = fake_data / "author-book.navelstar"
    fake_package.mkdir(parents=True)
    isolated_config = tmp_path / "isolated-config"
    isolated_config.mkdir()
    monkeypatch.setattr(e2e_fixture, "REPO_DATA_DIR", fake_data)
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(isolated_config))

    with pytest.raises(RuntimeError, match="这是作者的书，只许对副本用"):
        e2e_fixture.create_all_kinds_fixture(fake_package)


def test_all_kinds_fixture_refuses_without_isolated_config(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)

    with pytest.raises(RuntimeError, match="必须设置 NAVELSTAR_CONFIG_HOME"):
        e2e_fixture.create_all_kinds_fixture(seeded)
