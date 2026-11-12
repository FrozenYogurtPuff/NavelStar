"""「应用变更前」「撤回变更前」那一份的名字带上这一次动的是哪几条提议（`history_labels`，CONTROL 09-30）。

前端只给条目 id（`POST /history` 的 `itemIds`），名字由后端去协作记录里查真实的条目、按现在的书翻出来拼。判据（单子第 2 件）：

- 应用一条改第 3 章正文的提议之前打的那一份：「应用变更前 · 第3章 …」；
- 三条一起应用：带「等 3 条」；
- 不带 id / id 查不到：「应用变更前」；
- 前端传文字标签照旧 422。

变异「后端不查条目、照旧写死」：前两条红。
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import history_labels
from backend.agent_tools import propose_text_change
from backend.app import create_app
from backend.change_set import append_item
from backend.history import before_apply, list_versions
from backend.history_labels import LABEL_LIMIT, NAME_LIMIT, SUBJECTS
from backend.storage import create_package

REPO_ROOT = Path(__file__).resolve().parents[2]
THREAD = "thread-1"
ROUND = "round-1"


def book(tmp_path: Path) -> Path:
    path = tmp_path / "labels.navelstar"
    create_package(path, {
        "title": "巡夜录",
        "volumes": [{"id": "v1", "title": "第一卷"}],
        "chapters": [
            {"id": "c1", "volumeId": "v1", "title": "开头", "text": "第一章的正文。"},
            {"id": "c2", "volumeId": "v1", "title": "中段", "text": "第二章的正文。"},
            {
                "id": "c3", "volumeId": "v1", "title": "青绫纸", "text": "青绫纸落在案上。",
                "beats": [
                    {"id": "b1", "title": "夜巡", "range": {"start": 0, "end": 3}},
                    {"id": "b2", "title": "落纸", "range": {"start": 3, "end": 8}},
                ],
            },
        ],
        "timeNodes": [{"id": "t1", "kind": "point", "title": "青绫抵司"}],
        "lines": [{"id": "l1", "title": "主线"}],
        "nodes": [{"id": "n1", "lineId": "l1", "title": "查案"}],
        "concepts": [
            {"id": "k1", "title": "青绫纸", "type": "物品"},
            {"id": "k2", "title": "沈砚", "type": "人物"},
        ],
        "relations": [{"id": "r1", "aId": "k2", "bId": "k1", "type": "持有", "directed": True}],
        "materials": [{"id": "m1", "title": "官制表"}],
        # 笔记、笔记文件夹（G 单，10-15）：笔记没有标题，名字是正文第一行。
        "noteFolders": [{"id": "f1", "title": "旧稿"}],
        "notes": [{"id": "note1", "body": "旧案线索\n内库那一夜。", "folderId": "f1",
                   "createdAt": "2026-10-01T08:00:00.000000Z", "updatedAt": "2026-10-01T08:00:00.000000Z"}],
    })
    return path


def propose(path: Path, kind: str, target: dict[str, Any], payload: dict[str, Any] | None = None,
            base: dict[str, Any] | None = None) -> str:
    """直接记一条提议（形状照 `agent_tools.py` 各个 `propose_*` 记下的）。"""
    item = append_item(path, thread_id=THREAD, round_id=ROUND, kind=kind, target=target,
                       payload=payload or {}, rationale="", base=base or {})
    return str(item["id"])


def text_change(path: Path, chapter_id: str, anchored: str, new: str) -> str:
    """走真的提议工具记一条改正文的——名字要查的那几格（`chapter_id`）就是它写下的。"""
    result = propose_text_change(str(path), THREAD, ROUND, chapter_id, anchored_text=anchored, new_text=new)
    return str(result["item"]["id"])


def point(client: TestClient, source: str, item_ids: list[str] | None) -> dict[str, Any]:
    body: dict[str, Any] = {"source": source}
    if item_ids is not None:
        body["itemIds"] = item_ids
    response = client.post("/history", json=body)
    assert response.status_code == 200, response.text
    return response.json()


# ---------------------------------------------------------------------------
# 判据
# ---------------------------------------------------------------------------


def test_one_proposal_on_chapter_three_names_it(tmp_path: Path) -> None:
    path = book(tmp_path)
    item = text_change(path, "c3", "青绫纸", "青绫笺")
    client = TestClient(create_app(path))

    created = point(client, "before-apply", [item])

    assert created["label"] == "应用变更前 · 第3章 正文"
    # 列表里读回来的也是这一句（存进索引的就是它，不是回包现拼的）。
    listed = next(row for row in client.get("/history").json() if row["id"] == created["id"])
    assert (listed["source"], listed["label"]) == ("before-apply", "应用变更前 · 第3章 正文")


def test_three_proposals_applied_together_say_how_many(tmp_path: Path) -> None:
    path = book(tmp_path)
    card = propose(path, "card.description", {"id": "k1", "kind": "concept", "at": None}, {"description": "新描述"},
                   {"exists": True, "kind": "concept", "id": "k1", "description": "", "at": None})
    text = text_change(path, "c3", "落在案上", "压在砚下")
    rule = propose(path, "writing.rule.add", {"ruleId": "w1", "text": "不写现代词"}, {"ruleId": "w1", "text": "不写现代词"})
    client = TestClient(create_app(path))

    # 头一条是这一批里最先的那一条（前端按提议次序给）。
    assert point(client, "before-apply", [card, text, rule])["label"] == "应用变更前 · 设定卡「青绫纸」等 3 条"
    assert point(client, "before-apply", [text, card, rule])["label"] == "应用变更前 · 第3章 正文 等 3 条"


def test_no_ids_or_unknown_ids_keep_the_plain_name(tmp_path: Path) -> None:
    path = book(tmp_path)
    client = TestClient(create_app(path))

    assert point(client, "before-apply", None)["label"] == "应用变更前"
    assert point(client, "before-apply", [])["label"] == "应用变更前"
    # 查不到的 id（写法像一句话也一样）：id 本身永远不进名字。
    assert point(client, "before-apply", ["第9章 伪造", "missing"])["label"] == "应用变更前"


def test_unknown_ids_are_not_counted(tmp_path: Path) -> None:
    """「等 N 条」数的是查得到的那几条。"""
    path = book(tmp_path)
    item = text_change(path, "c3", "青绫纸", "青绫笺")
    assert before_apply(path, ["missing", item, "gone"])["label"] == "应用变更前 · 第3章 正文"


def test_client_labels_are_still_rejected(tmp_path: Path) -> None:
    path = book(tmp_path)
    item = text_change(path, "c3", "青绫纸", "青绫笺")
    client = TestClient(create_app(path))
    for source in ("before-apply", "before-revert"):
        response = client.post("/history", json={"source": source, "label": "应用变更前 · 自编", "itemIds": [item]})
        assert response.status_code == 422
    assert list_versions(path) == []


def test_item_ids_only_ride_on_apply_and_revert(tmp_path: Path) -> None:
    path = book(tmp_path)
    client = TestClient(create_app(path))
    for body in (
        {"source": "manual", "label": "手动", "itemIds": ["a"]},
        {"source": "session", "label": "当天第一次改动前", "itemIds": ["a"]},
        {"source": "before-import", "itemIds": ["a"]},
        {"source": "before-restore", "itemIds": ["a"]},
    ):
        assert client.post("/history", json=body).status_code == 422, body
    assert list_versions(path) == []


def test_item_ids_are_bounded(tmp_path: Path) -> None:
    """只是拿去查的：空串、太长的 id、一次太多条都 422，不逐个去查。"""
    path = book(tmp_path)
    client = TestClient(create_app(path))
    for item_ids in ([""], ["x" * 65], [f"id{index}" for index in range(501)]):
        response = client.post("/history", json={"source": "before-apply", "itemIds": item_ids})
        assert response.status_code == 422
    assert client.post("/history", json={"source": "before-apply", "itemIds": ["x" * 64]}).status_code == 200


def test_revert_point_names_the_item_too(tmp_path: Path) -> None:
    path = book(tmp_path)
    item = text_change(path, "c3", "青绫纸", "青绫笺")
    client = TestClient(create_app(path))
    assert point(client, "before-revert", [item])["label"] == "撤回变更前 · 第3章 正文"
    assert point(client, "before-revert", None)["label"] == "撤回变更前"


def test_label_lookup_failure_never_blocks_the_point(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """查条目的途中出错：照样打这一份，名字退回「应用变更前」。打不成这一份，采纳就停在第一步。"""
    path = book(tmp_path)
    item = text_change(path, "c3", "青绫纸", "青绫笺")

    def broken(*_: object) -> list[dict[str, Any]]:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(history_labels, "get_items", broken)
    created = before_apply(path, [item])
    assert created["label"] == "应用变更前"
    assert (path / "history" / f"{created['id']}.sqlite3").is_file()


def test_long_names_are_clipped(tmp_path: Path) -> None:
    path = book(tmp_path)
    long_title = "一张写满了密密麻麻小字的青绫纸，边角还烧焦了"
    item = propose(path, "card.add", {"kind": "concept", "id": "k9"}, {"id": "k9", "title": long_title, "type": "物品"})
    others = [text_change(path, "c1", "第一章", "头一章"), text_change(path, "c2", "第二章", "次一章")]
    label = before_apply(path, [item, *others])["label"]
    assert label == f"应用变更前 · 新设定卡「{long_title[:NAME_LIMIT]}…」等 3 条"
    assert len(label) <= LABEL_LIMIT


def test_multiline_names_use_their_first_line(tmp_path: Path) -> None:
    path = book(tmp_path)
    item = propose(path, "writing.rule.add", {"ruleId": "w1", "text": "x"}, {"ruleId": "w1", "text": "\n  少用\n  形容词\n"})
    assert before_apply(path, [item])["label"] == "应用变更前 · 新写作守则「少用」"


# ---------------------------------------------------------------------------
# 四十类各怎么说
# ---------------------------------------------------------------------------

# (kind, target, payload, base, 说法)。形状照 `agent_tools.py` / `agent.py` 里各个 `propose_*` 记下的。
CASES: list[tuple[str, dict[str, Any], dict[str, Any], dict[str, Any], str]] = [
    ("text.replace", {"chapter_id": "c3", "anchor": "青绫纸"}, {"text": "青绫笺"}, {}, "第3章 正文"),
    ("text.insert", {"chapter_id": "c3", "anchor": ""}, {"text": "又一段"}, {}, "第3章 正文"),
    ("chapter.outline", {"chapter_id": "c3"}, {"outline": "纲"}, {}, "第3章 章纲"),
    ("chapter.rename", {"chapterId": "c3"}, {"chapterId": "c3", "title": "新名"}, {"title": "青绫纸"}, "第3章 章名"),
    ("chapter.move", {"chapterId": "c3"}, {"chapterId": "c3"}, {}, "第3章 移动"),
    ("chapter.remove", {"chapterId": "c3"}, {"chapterId": "c3"}, {"title": "青绫纸"}, "第3章 删除"),
    ("chapter.split", {"chapterId": "c3"}, {"chapterId": "c3"}, {}, "第3章 拆分"),
    ("chapter.merge", {"chapterIds": ["c2", "c3"]}, {}, {}, "第2章 合并"),
    ("chapter.add", {"volumeId": "v1", "afterId": "c3"}, {"chapterId": "c9", "title": "尾声"}, {}, "新章「尾声」"),
    ("volume.outline", {"volume_id": "v1"}, {"outline": "纲"}, {}, "卷「第一卷」卷纲"),
    ("volume.rename", {"volumeId": "v1"}, {"volumeId": "v1", "title": "上卷"}, {"title": "第一卷"}, "卷「第一卷」"),
    ("volume.move", {"volumeId": "v1"}, {"volumeId": "v1", "afterId": None}, {}, "卷「第一卷」"),
    ("volume.remove", {"volumeId": "v1"}, {"volumeId": "v1"}, {"title": "第一卷"}, "卷「第一卷」"),
    ("volume.add", {"afterId": "v1"}, {"volumeId": "v9", "title": "第二卷"}, {}, "新卷「第二卷」"),
    ("beat.range", {"beatId": "b1"}, {}, {"title": "夜巡"}, "节拍「夜巡」"),
    ("beat.move", {"beatId": "b1"}, {}, {}, "节拍「夜巡」"),
    ("beat.remove", {"beatId": "b1"}, {}, {"title": "夜巡"}, "节拍「夜巡」"),
    ("beat.split", {"beatId": "b1"}, {}, {}, "节拍「夜巡」"),
    ("beat.merge", {"beatIds": ["b1", "b2"]}, {}, {}, "节拍「夜巡」"),
    ("beat.add", {"chapterId": "c3", "afterId": None}, {"title": "收尾"}, {}, "新节拍「收尾」"),
    ("story_line.rename", {"id": "l1"}, {"title": "明线"}, {"title": "主线"}, "故事线「主线」"),
    ("story_line.move", {"id": "l1"}, {"after_id": None}, {}, "故事线「主线」"),
    ("story_line.remove", {"id": "l1"}, {}, {"title": "主线"}, "故事线「主线」"),
    ("story_line.add", {"after_id": None}, {"id": "l9", "title": "支线"}, {}, "新故事线「支线」"),
    # 改故事线的设置（C2 B 步）：改作用描述、改节点模板是两条，说哪条线的哪一样。
    ("story_line.settings", {"id": "l1"}, {"description": "管主案"}, {"title": "主线"}, "故事线「主线」作用描述"),
    ("story_line.settings", {"id": "l1"}, {"fields": []}, {"title": "主线"}, "故事线「主线」节点模板"),
    # 设定卡的分类（作者 10-14）：历史对比里没有分类，名字照提议记下的。
    ("card_category.add", {"card_kind": "concept", "after_id": None}, {"id": "g9", "name": "门派"}, {"siblings": []}, "新分类「门派」"),
    ("card_category.rename", {"id": "g1", "card_kind": "concept"}, {"name": "角色"}, {"name": "人物"}, "分类「人物」"),
    ("card_category.move", {"id": "g1", "card_kind": "concept"}, {"after_id": None}, {"name": "人物"}, "分类「人物」"),
    ("card_category.remove", {"id": "g1", "card_kind": "concept"}, {}, {"name": "人物"}, "分类「人物」"),
    ("card_category.settings", {"id": "g1", "card_kind": "concept"}, {"template": "出身："}, {"name": "人物"}, "分类「人物」正文模板"),
    ("card_category.settings", {"id": "g1", "card_kind": "concept"}, {"fields": []}, {"name": "人物"}, "分类「人物」字段"),
    ("card_category.settings", {"id": "g1", "card_kind": "concept"}, {"description": "人"}, {"name": "人物"}, "分类「人物」描述"),
    ("plan.node.body", {"id": "n1", "type": "plan.node"}, {"body": "新"}, {"title": "查案"}, "计划节点「查案」"),
    ("plan.node.move", {"id": "n1", "after_id": None}, {"after_id": None}, {}, "计划节点「查案」"),
    # 作者 10-07 起新记的挪动（落点三格，可以跨层、跨线）：说的还是挪的是哪个节点。
    ("plan.node.move", {"id": "n1"}, {"line_id": "l2", "parent_id": None, "after_id": None},
     {"exists": True, "line_id": "l1", "parent_id": None, "after_id": None}, "计划节点「查案」"),
    # 改计划节点的几格：一条只改一格，说哪个节点的哪一格。
    ("plan.node.fields", {"id": "n1"}, {"title": "夜审"}, {"exists": True, "title": "查案", "timePointId": None}, "计划节点「查案」标题"),
    ("plan.node.fields", {"id": "n1"}, {"timePointId": None}, {"exists": True, "title": "查案", "timePointId": "t1"}, "计划节点「查案」时间"),
    ("plan.node.fields", {"id": "n1"}, {"values": {"f1": "o1"}}, {"exists": True, "title": "查案", "timePointId": None, "values": {}}, "计划节点「查案」字段"),
    ("plan.node.remove", {"id": "n1"}, {}, {"title": "查案"}, "计划节点「查案」"),
    # 对应正文那三类：动的是那个节点的「对应正文」那一格。
    ("plan.node.ref.add", {"node_id": "n1"}, {"id": "r9", "from_chapter_id": "c1", "to_chapter_id": "c1"}, {"title": "查案"}, "计划节点「查案」对应正文"),
    ("plan.node.ref.update", {"node_id": "n1", "ref_id": "r1"}, {"from_chapter_id": "c1", "to_chapter_id": "c2"}, {"title": "查案"}, "计划节点「查案」对应正文"),
    ("plan.node.ref.remove", {"node_id": "n1", "ref_id": "r1"}, {}, {"title": "查案"}, "计划节点「查案」对应正文"),
    ("plan.node.add", {"line_id": "l1", "parent_id": None, "after_id": None}, {"id": "n9", "title": "结案"}, {},
     "新计划节点「结案」"),
    ("time.point.rename", {"id": "t1"}, {"title": "抵司"}, {"title": "青绫抵司"}, "时间点「青绫抵司」"),
    ("time.point.move", {"id": "t1"}, {"parent_id": None, "after_id": None}, {}, "时间点「青绫抵司」"),
    ("time.point.remove", {"id": "t1"}, {}, {"title": "青绫抵司"}, "时间点「青绫抵司」"),
    ("time.point.add", {"parent_id": None, "after_id": None}, {"id": "t9", "title": "天明"}, {}, "新时间点「天明」"),
    ("card.description", {"id": "k1", "kind": "concept", "at": None}, {"description": "新"},
     {"kind": "concept", "id": "k1"}, "设定卡「青绫纸」"),
    ("card.existence", {"id": "r1"}, {}, {"kind": "relation", "id": "r1"}, "关系卡「沈砚 → 青绫纸」"),
    # 改设定卡的几格（换分类 / 改关系线上的字，作者 10-06）：同描述、在场区间，说的是哪一张卡。
    ("card.fields", {"kind": "concept", "id": "k1"}, {"cardType": "物件"}, {"kind": "concept", "id": "k1"}, "设定卡「青绫纸」"),
    # 从某一刻起改字段值（C2）：说的是哪一张卡的「字段」那一格。
    ("card.field_values", {"kind": "concept", "id": "k1"}, {"at": "t3", "values": {"01JC2A00000000000000000002": "金丹"}},
     {"kind": "concept", "id": "k1"}, "设定卡「青绫纸」字段"),
    ("card.add", {"kind": "concept", "id": "k9"}, {"id": "k9", "title": "铜镜", "type": "物品"}, {}, "新设定卡「铜镜」"),
    ("relation.add", {"a_id": "k2", "b_id": "k1"}, {"id": "r9", "type": "", "value": "认得", "directed": False}, {},
     "新关系卡「沈砚 — 青绫纸」"),
    ("relation.remove", {"id": "r1"}, {}, {"exists": True, "id": "r1", "a_id": "k2", "b_id": "k1"}, "关系卡「沈砚 → 青绫纸」"),
    # 删概念卡（E 单）：书里还有就照现在的名字；采纳了、书里没了，用提议那一刻记下的 base.title。
    ("card.remove", {"kind": "concept", "id": "k1"}, {}, {"exists": True, "id": "k1", "title": "旧名"}, "设定卡「青绫纸」"),
    ("card.remove", {"kind": "concept", "id": "k8"}, {}, {"exists": True, "id": "k8", "title": "许捕头"}, "设定卡「许捕头」"),
    ("material.edit", {"materialId": "m1", "fields": ["body"]}, {"materialId": "m1"}, {}, "参考资料「官制表」"),
    ("material.add", {"materialId": "m9"}, {"materialId": "m9", "title": "舆图"}, {}, "新参考资料「舆图」"),
    ("writing.rule.add", {"ruleId": "w1", "text": "少用形容词"}, {"ruleId": "w1", "text": "少用形容词"}, {},
     "新写作守则「少用形容词」"),
    # 笔记、笔记文件夹（G 单，10-15）：笔记的名字是正文第一行，按现在的书翻；书里没有了用提议那一刻记下的正文。
    ("note.add", {"noteId": "note9"}, {"noteId": "note9", "body": "南市火起\n去查城门。", "folderId": None},
     {"exists": False, "noteId": "note9"}, "新笔记「南市火起」"),
    ("note.edit", {"noteId": "note1"}, {"noteId": "note1", "before": {"body": "旧案线索\n内库那一夜。"}, "after": {"body": "改"}},
     {"noteId": "note1", "before": {"body": "旧案线索\n内库那一夜。"}}, "笔记「旧案线索」"),
    ("note.move", {"noteId": "note1"}, {"noteId": "note1", "folderId": None}, {"exists": True, "noteId": "note1", "folderId": "f1"},
     "笔记「旧案线索」"),
    ("note.remove", {"noteId": "note1"}, {}, {"exists": True, "noteId": "note1", "body": "旧案线索\n内库那一夜。"}, "笔记「旧案线索」"),
    ("note.remove", {"noteId": "note-gone"}, {}, {"exists": True, "noteId": "note-gone", "body": "\n已删的笔记\n正文"}, "笔记「已删的笔记」"),
    ("note.folder.add", {"folderId": "f9"}, {"folderId": "f9", "title": "南市", "parentId": None}, {"exists": False, "folderId": "f9"},
     "新笔记文件夹「南市」"),
    ("note.folder.rename", {"folderId": "f1"}, {"folderId": "f1", "before": {"title": "旧稿"}, "after": {"title": "新稿"}},
     {"folderId": "f1", "before": {"title": "旧稿"}}, "笔记文件夹「旧稿」"),
    ("note.folder.move", {"folderId": "f1"}, {"folderId": "f1", "parentId": None}, {"exists": True, "folderId": "f1", "parentId": None},
     "笔记文件夹「旧稿」"),
    ("note.folder.remove", {"folderId": "f-gone"}, {}, {"exists": True, "folderId": "f-gone", "title": "删掉的文件夹", "parentId": None},
     "笔记文件夹「删掉的文件夹」"),
    # 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组（H 单，10-15）：删的资料、解散的分组书里没有了，用提议那一刻记下的名字；
    # 改节拍说的是哪个节拍的哪一格。
    ("material.move", {"materialId": "m1"}, {"materialId": "m1", "afterId": None}, {"exists": True, "siblings": ["m1"]},
     "参考资料「官制表」"),
    ("material.remove", {"materialId": "m1"}, {"materialId": "m1"}, {"exists": True, "title": "官制表", "body": "", "useWhen": "", "position": 0},
     "参考资料「官制表」"),
    ("material.remove", {"materialId": "m-gone"}, {"materialId": "m-gone"},
     {"exists": True, "title": "删掉的资料", "body": "", "useWhen": "", "position": 1}, "参考资料「删掉的资料」"),
    ("beat.fields", {"beatId": "b1"}, {"beatId": "b1", "before": {"title": "夜巡"}, "after": {"title": "夜行"}},
     {"chapterId": "c3", "before": {"title": "夜巡"}}, "节拍「夜巡」标题"),
    ("beat.fields", {"beatId": "b2"}, {"beatId": "b2", "before": {"color": "#5b8def"}, "after": {"color": "#d4679a"}},
     {"chapterId": "c3", "before": {"color": "#5b8def"}}, "节拍「落纸」颜色"),
    ("beat.fields", {"beatId": "b2"}, {"beatId": "b2", "before": {"tailFollowing": False}, "after": {"tailFollowing": True}},
     {"chapterId": "c3", "before": {"tailFollowing": False}}, "节拍「落纸」接着写"),
    ("time.folder.add", {"parentId": None, "afterId": None},
     {"folderId": "tf9", "parentId": None, "afterId": None, "title": "卷三", "description": ""},
     {"exists": False, "folderId": "tf9", "siblings": ["t1"]}, "新时间文件夹「卷三」"),
    ("time.folder.dissolve", {"folderId": "tf-gone"}, {"folderId": "tf-gone"},
     {"exists": True, "title": "解散的分组", "description": "", "parentId": None, "position": 0, "childIds": ["t1"],
      "children": [{"id": "t1", "title": "青绫抵司"}]}, "时间文件夹「解散的分组」"),
    # 写作守则改一格 / 删、改书名（F 单，10-15）：样书里没有守则，这几条说的是书里没有了的那一条——用提议那一刻记下的正文（base）；
    # 改的说是哪一样（正文 / 停用 / 启用）。书里还在的按现在的正文叫，见 `test_a_rule_is_named_by_its_text_now`。
    ("writing.rule.edit", {"ruleId": "wr-gone"}, {"ruleId": "wr-gone", "before": {"text": "第三人称叙事。"}, "after": {"text": "第一人称叙事。"}},
     {"exists": True, "text": "第三人称叙事。", "enabled": True}, "写作守则「第三人称叙事。」正文"),
    ("writing.rule.edit", {"ruleId": "wr-gone"}, {"ruleId": "wr-gone", "before": {"enabled": True}, "after": {"enabled": False}},
     {"exists": True, "text": "第三人称叙事。", "enabled": True}, "写作守则「第三人称叙事。」停用"),
    ("writing.rule.edit", {"ruleId": "wr-gone"}, {"ruleId": "wr-gone", "before": {"enabled": False}, "after": {"enabled": True}},
     {"exists": True, "text": "第三人称叙事。", "enabled": False}, "写作守则「第三人称叙事。」启用"),
    ("writing.rule.remove", {"ruleId": "wr-gone"}, {"ruleId": "wr-gone"},
     {"exists": True, "text": "不写心理独白。", "enabled": False, "createdAt": "2026-10-01T08:00:00.000000Z",
      "updatedAt": "2026-10-01T08:00:00.000000Z", "sourceChangeItemId": None}, "写作守则「不写心理独白。」"),
    ("work.title", {}, {"title": "夜巡录"}, {"exists": True, "title": "巡夜录"}, "作品名"),
]


def test_every_proposal_kind_has_a_way_to_be_named() -> None:
    """表里就是清单上那~~四十七~~ ~~五十五~~ ~~六十~~ ~~六十五~~ ~~六十六~~ 六十九类（`contracts/proposal-payloads.json`；10-15 G 单加了笔记那八类，D 单加了设定卡分类
    那五类，H 单加了参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组那五类，E 单加了删概念卡，F 单加了写作守则改一格 / 删、改书名那三类）：多一类提议
    忘了在这里说，这一条红。"""
    kinds = json.loads((REPO_ROOT / "contracts/proposal-payloads.json").read_text(encoding="utf-8"))["kinds"]
    assert set(SUBJECTS) == set(kinds)
    assert {case[0] for case in CASES} == set(kinds)


@pytest.mark.parametrize(("kind", "target", "payload", "base", "expected"), CASES, ids=[case[0] for case in CASES])
def test_each_kind_names_what_it_touches(
    tmp_path: Path, kind: str, target: dict[str, Any], payload: dict[str, Any], base: dict[str, Any], expected: str,
) -> None:
    path = book(tmp_path)
    item = propose(path, kind, target, payload, base)
    assert before_apply(path, [item])["label"] == f"应用变更前 · {expected}"


def test_a_rule_is_named_by_its_text_now(tmp_path: Path) -> None:
    """书里还在的守则按现在的正文叫（作者中间自己改过也是），不按提议那一刻记下的（F 单）。"""
    from backend.writing_rules import create_writing_rule
    path = book(tmp_path)
    create_writing_rule(str(path), "现在的正文。", "wr1")
    item = propose(path, "writing.rule.edit", {"ruleId": "wr1"},
                   {"ruleId": "wr1", "before": {"text": "当时的正文。"}, "after": {"text": "新正文。"}},
                   {"exists": True, "text": "当时的正文。", "enabled": True})
    assert before_apply(path, [item])["label"] == "应用变更前 · 写作守则「现在的正文。」正文"


def test_names_come_from_the_book_now_not_the_id(tmp_path: Path) -> None:
    """已有的东西按现在的书翻名字；书里没有了退回提议那一刻记下的名字；两边都没有就说不出（交给下一条 / 只写头）。"""
    path = book(tmp_path)
    gone_with_name = propose(path, "plan.node.remove", {"id": "n-gone"}, {}, {"title": "旧节点"})
    gone_without = propose(path, "time.point.move", {"id": "t-gone"}, {}, {})
    assert before_apply(path, [gone_with_name])["label"] == "应用变更前 · 计划节点「旧节点」"
    assert before_apply(path, [gone_without])["label"] == "应用变更前"
    # 头一条说不出，名字跟着下一条说得出的那一条；数还是两条都数。
    text = text_change(path, "c3", "青绫纸", "青绫笺")
    assert before_apply(path, [gone_without, text])["label"] == "应用变更前 · 第3章 正文 等 2 条"
