"""采纳搬到后端的对拍合同（设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1；单子 order-be-adopt-b1 判据「合同」）。

`contracts/adopt-cases.json` 由前端的生成脚本冻住（`frontend/src/adoptCases.generate.test.ts`，期望值是前端现在的判定跑出来的，**不许手改**）；
前端 `adoptCases.contract.test.ts` 和这里各拿同一份逐条比：

- `cases`：后端 `adopt_judge.judge(item, work)` 的 `{outcome, apply}` 逐条等于期望；
- `records`：后端 `adopt_record.application_of(apply, before, after, receipt)` 逐字等于期望（过渡期两边拼的记录要能互相撤）；
- `chapterWrites`：正文两类（第 4 批）每一条能写的 `apply` 写完以后那一章整组节拍范围，`adopt_text.ranges_after` 逐条等于前端
  `shiftBeatRangesAtEdits` 现算冻住的那一份（CONTROL 11-26 定 B）；
- `groupOrders`：挪动那七种整组写法（第 5 批）每一条能写的 `apply` 挪完以后整组的新先后，`adopt_moves` 写事务里现拼的那一份逐条等于前端
  `chapterOrderFor` / `beatOrderFor` / `orderAfter` / `slotFor` + `planTimeMove` 现算冻住的那一份（单子 order-adopt-b5）；
- `undo`：后端 `adopt_undo.assess` 的 `{outcome, apply}` 逐条等于期望。后端判撤不撤得回是对着一本真库（`tombstone.validate`），所以拿用例里的
  `now`（`GET /work` 的形状）建一本临时书再判。

覆盖：名单（`contracts/adopt-on-backend.json`）= 后端登记表 = 判定表；名单里每一类至少一条 `ready`、一条采纳不了的；判定函数里写着的每一种
`outcome`（`adopt_judge.OUTCOMES`）在合同里都有用例；撤回那一段每一类撤得回、撤不回各至少一条。
"""
from __future__ import annotations

import copy
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from backend import adopt, adopt_judge, adopt_moves, adopt_record, adopt_text, adopt_undo, locks
from backend.storage import create_package, load_work, open_package

ROOT = Path(__file__).resolve().parents[2]
CASES: dict[str, Any] = json.loads((ROOT / "contracts" / "adopt-cases.json").read_text(encoding="utf-8"))
LISTED: list[str] = json.loads((ROOT / "contracts" / "adopt-on-backend.json").read_text(encoding="utf-8"))["kinds"]


def _ids(section: str) -> list[str]:
    # 参数 id 用 ASCII（按名判红认得出），用例名在断言信息里。
    return [f"{section}-{index:03d}" for index in range(len(CASES[section]))]


@pytest.mark.parametrize("case", CASES["cases"], ids=_ids("cases"))
def test_judge_matches_the_frontend(case: dict[str, Any]) -> None:
    got = adopt_judge.judge(case["item"], case["work"])
    assert got == {"outcome": case["expect"]["outcome"], "apply": case["expect"]["apply"]}, case["name"]


@pytest.mark.parametrize("case", CASES["records"], ids=_ids("records"))
def test_record_matches_the_frontend_word_for_word(case: dict[str, Any]) -> None:
    got = adopt_record.application_of(case["apply"], case["before"], case["after"], case["receipt"])
    assert json.dumps(got, ensure_ascii=False, sort_keys=True) == json.dumps(case["expect"], ensure_ascii=False, sort_keys=True), case["name"]


def _book_of(work: dict[str, Any], where: Path) -> Path:
    """用例里那一份作品（`GET /work` 的形状）建成一本临时书：`storage.create_package` 收的就是这个形状。

    同一组里有重复位置的（「卷没了」那一条：卷删掉以后两章同在「无卷」、位置都是 0，真库里到不了）按 `(position, id)` 重新编号——同
    `tombstone.validate` 读兄弟次序的 `ORDER BY position, id`，不改它看到的先后；没有重复的那一组原样不动（删章不重排对应正文，挪了就判错）。
    """
    seed = copy.deepcopy(work)

    def renumber(rows: list[dict[str, Any]], group: Callable[[dict[str, Any]], Any]) -> None:
        groups: dict[Any, list[dict[str, Any]]] = {}
        for row in rows:
            groups.setdefault(group(row), []).append(row)
        for members in groups.values():
            if len({row.get("position", 0) for row in members}) == len(members):
                continue
            for index, row in enumerate(sorted(members, key=lambda row: (row.get("position", 0), row["id"]))):
                row["position"] = index

    renumber(seed.get("volumes", []), lambda row: None)
    renumber(seed["chapters"], lambda row: row.get("volumeId"))
    for chapter in seed["chapters"]:
        renumber(chapter.get("beats", []), lambda row: None)
    renumber(seed["timeNodes"], lambda row: row.get("parentId"))
    renumber(seed.get("lines", []), lambda row: None)
    renumber(seed["nodes"], lambda row: (row["lineId"], row.get("parentId")))
    for node in seed["nodes"]:
        renumber(node.get("textRefs", []), lambda row: None)
    renumber(seed.get("materials", []), lambda row: None)
    renumber(seed.get("cardCategories", []), lambda row: row.get("kind"))
    package = where / "case.navelstar"
    create_package(package, seed)
    return package


@pytest.mark.parametrize("case", CASES["undo"], ids=_ids("undo"))
def test_undo_matches_the_frontend(case: dict[str, Any], tmp_path: Path) -> None:
    package = _book_of(case["now"], tmp_path)
    with open_package(package) as conn:
        got = adopt_undo.assess(case["item"], conn, case["tombstone"])
    assert {"outcome": got["outcome"], "apply": got["apply"]} == case["expect"], (case["name"], got["reasons"])


@pytest.mark.parametrize("case", CASES["chapterWrites"], ids=_ids("chapterWrites"))
def test_beat_ranges_after_a_chapter_write_match_the_frontend(case: dict[str, Any]) -> None:
    assert adopt_text.ranges_after(case["work"], case["apply"]) == case["expect"], case["name"]


def _ordered_ids(rows: Any, **where: Any) -> list[str]:
    return [str(row["id"]) for row in sorted((row for row in rows if all(row.get(key) == value for key, value in where.items())),
                                             key=lambda row: (row["position"], row["id"]))]


def _group_after_move(work: dict[str, Any], apply: dict[str, Any]) -> dict[str, Any]:
    to = apply["to"]
    if to == "chapterMove":
        return {"group": _ordered_ids(work["chapters"], volumeId=apply["volumeId"])}
    if to == "beatMove":
        chapter = next(one for one in work["chapters"] if one["id"] == apply["chapterId"])
        return {"group": [beat["id"] for beat in sorted(chapter["beats"], key=lambda one: one["position"])]}
    if to in ("volumeMove", "storyLineMove", "materialMove"):
        return {"group": _ordered_ids(work[{"volumeMove": "volumes", "storyLineMove": "lines", "materialMove": "materials"}[to]])}
    if to == "cardCategoryMove":
        kind = next(one["kind"] for one in work["cardCategories"] if one["id"] == apply["id"])
        return {"group": _ordered_ids(work["cardCategories"], kind=kind)}
    assert to == "timePointMove", to
    return {"group": _ordered_ids(work["timeNodes"], parentId=apply["parentId"])}


@pytest.mark.parametrize("case", CASES["groupOrders"], ids=_ids("groupOrders"))
def test_group_orders_built_in_the_write_transaction_match_the_frontend(case: dict[str, Any], tmp_path: Path) -> None:
    import backend.app  # noqa: F401 — 卡、分类的读法随 app 登记（load_work 要它们）

    package = _book_of(case["work"], tmp_path)
    old_parent = next((one["parentId"] for one in case["work"]["timeNodes"] if one["id"] == case["apply"].get("id")), None)
    adopt_moves.UNDO_WRITES[case["apply"]["to"]](str(package), case["apply"], load_work(package))
    work = load_work(package)
    got = _group_after_move(work, case["apply"])
    if "vacated" in case["expect"]:
        got["vacated"] = _ordered_ids(work["timeNodes"], parentId=old_parent)
    assert got == case["expect"], case["name"]


# —— 覆盖 ——

def test_the_list_equals_the_registry_and_the_judges() -> None:
    assert sorted(LISTED) == sorted(adopt.ADOPT_KINDS), "contracts/adopt-on-backend.json 的 kinds 要等于 adopt.ADOPT_KINDS 的键"
    assert sorted(adopt_judge.JUDGES) == sorted(adopt.ADOPT_KINDS)
    assert sorted(adopt_judge.OUTCOMES) == sorted(adopt.ADOPT_KINDS)
    # 第 6 批收官（order-adopt-b6）：69 类全量覆写，名单 = 前端 69 类 = locks.PROPOSAL_TOUCHES，防未来第 70 类漏接后端。
    assert sorted(LISTED) == sorted(CASES["kinds"]), "contracts/adopt-on-backend.json 必须覆盖前端认得的全部 69 类"
    assert sorted(LISTED) == sorted(locks.PROPOSAL_TOUCHES), "contracts/adopt-on-backend.json 必须与 locks.PROPOSAL_TOUCHES 全部提议类一致"
    # 一种记录对得上几类的（正文两类共用 `chapter`）列在 `UNDO_PROPOSAL_KINDS` 里：并起来正好是后端登记表的键。
    assert {kind for kinds in adopt_undo.UNDO_PROPOSAL_KINDS.values() for kind in kinds} == set(adopt.ADOPT_KINDS)


@pytest.mark.parametrize("kind", sorted(json.loads((ROOT / "contracts" / "adopt-on-backend.json").read_text(encoding="utf-8"))["kinds"]))
def test_every_listed_kind_has_a_case_for_every_outcome_its_judge_writes(kind: str) -> None:
    written = adopt_judge.OUTCOMES[kind]
    covered = {case["expect"]["outcome"] for case in CASES["cases"] if case["item"]["kind"] == kind}
    assert "ready" in covered, f"{kind} 没有一条能采纳的用例"
    assert covered - {"ready", "drifted"}, f"{kind} 没有一条采纳不了的用例"
    assert covered == written, f"{kind}：判定函数写着 {sorted(written)}，合同里有用例的是 {sorted(covered)}"
    records = {case["apply"]["to"] for case in CASES["records"] if case["expect"] is not None}
    assert any(kind in adopt_undo.UNDO_PROPOSAL_KINDS.get(to, ()) for to in records), f"{kind} 没有一条记录用例"
    undo = {case["expect"]["outcome"] for case in CASES["undo"] if case["item"]["kind"] == kind}
    assert undo == {"revertible", "modified"}, f"{kind} 的撤回用例要撤得回、撤不回各至少一条，现在是 {sorted(undo)}"


def test_every_text_kind_has_chapter_writes_for_judged_and_undone_applies() -> None:
    """正文两类：判定交出来的、撤回交出来的写法都有写完以后的节拍范围用例（插在节拍交界、两个码元的字、整章删光、空章那几种也在）。"""
    names = [case["name"] for case in CASES["chapterWrites"]]
    for kind in adopt_text.TEXT_KINDS:
        assert any(name.startswith(kind) and "撤得回" not in name for name in names), kind
        assert any(name.startswith(kind) and "撤得回" in name for name in names), kind


def test_every_group_writing_has_a_group_order_case() -> None:
    """挪动七种整组写法：每一种都在合同 `groupOrders` 里有前端现算的整组先后用例（单子 order-adopt-b5）。"""
    assert {case["apply"]["to"] for case in CASES["groupOrders"]} == {
        "chapterMove", "beatMove", "volumeMove", "storyLineMove", "materialMove", "cardCategoryMove", "timePointMove",
    }
