from __future__ import annotations

import importlib
import json
import sqlite3
from pathlib import Path
from typing import Any, cast, get_args
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

import backend.agent_tools as agent_tools_module
import backend.change_set as change_set_module
from backend.agent_tools import (
    propose_description_change,
    propose_plan_node_add,
    propose_plan_node_move,
    propose_plan_node_remove,
    propose_relation_add,
    propose_relation_remove,
    propose_text_change,
)
from backend.app import create_app
from backend.change_set import (
    STATUSES,
    STRUCTURE_PROPOSAL_KINDS,
    ChangeStatus,
    append_item,
    get_item,
    list_change_sets,
    list_items,
    list_thread_items,
    update_payload,
    update_status,
)
from backend.response_models import ChangeItemView
from backend.routes.proposals import ChangeStatusBody
from backend.storage import closed_after, load_work


def _work_revision(package: Path) -> tuple[int, dict[str, object]]:
    work = load_work(package)
    # 读完就关（`closed_after`）：~~`with sqlite3.connect(...)`~~ 只提交不关，连接活到循环 GC；GC 落在「拍书目录字节」和「比字节」之间，最后一条连接
    # 一关、SQLite 删掉 -wal / -shm，前后字节就对不上（be-sec1 全量 pytest 偶发红过一次，CONTROL 11-03 定改）。
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as conn:
        revision = int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
    return revision, work


def test_change_statuses_are_derived_from_one_literal_source() -> None:
    assert STATUSES == frozenset(get_args(ChangeStatus))
    assert isinstance(STATUSES, frozenset)


def test_route_status_model_uses_the_same_runtime_status_values() -> None:
    schema = ChangeStatusBody.model_json_schema()
    route_values = frozenset(schema["properties"]["status"]["enum"])
    assert route_values == STATUSES


def test_derived_from_item_id_is_optional_in_change_item_view() -> None:
    schema = ChangeItemView.model_json_schema()
    assert "derivedFromItemId" in schema["properties"]
    assert "derivedFromItemId" not in schema["required"]
    assert {variant.get("type") for variant in schema["properties"]["derivedFromItemId"]["anyOf"]} == {
        "string", "null",
    }


def test_outcome_note_is_optional_in_the_status_request_and_view() -> None:
    request_schema = ChangeStatusBody.model_json_schema()
    assert "outcomeNote" in request_schema["properties"]
    assert "outcomeNote" not in request_schema["required"]
    request_note = request_schema["properties"]["outcomeNote"]
    assert {variant.get("type") for variant in request_note["anyOf"]} == {"string", "null"}
    view_schema = ChangeItemView.model_json_schema()
    assert view_schema["properties"]["outcomeNote"]["anyOf"]
    assert "outcomeNote" not in view_schema["required"]


def test_change_applications_contract_matches_backend() -> None:
    contract_path = Path(__file__).parents[2] / "contracts" / "change-applications.json"
    kinds = json.loads(contract_path.read_text(encoding="utf-8"))["kinds"]

    assert set(kinds) == change_set_module._APPLICATION_KINDS
    for kind, entry in kinds.items():
        fields = entry["fields"]
        assert fields == sorted(fields), kind
        assert set(fields) == change_set_module.APPLICATION_FIELDS[kind]
        assert entry["proposalKind"] == change_set_module.APPLICATION_TO_PROPOSAL_KIND.get(kind)
        # 可带可不带的那几格（`OPTIONAL_APPLICATION_FIELDS`，今天只有 timePointMove.swapped）：合同里写了几格就是几格，没写的一类没有。
        optional = entry.get("optionalFields", [])
        assert optional == sorted(optional), kind
        assert set(optional) == change_set_module.OPTIONAL_APPLICATION_FIELDS.get(kind, frozenset()), kind
    assert set(change_set_module.OPTIONAL_APPLICATION_FIELDS) <= set(kinds)


def test_change_status_source_has_no_second_status_literal_in_app() -> None:
    app_module = importlib.import_module(ChangeStatusBody.__module__)
    assert app_module.__file__ is not None
    app_source = Path(app_module.__file__)
    literal = 'Literal["pending", "adopted", "rejected", "superseded", "stale"]'
    assert literal not in app_source.read_text(encoding="utf-8")
    source = Path(change_set_module.__file__).read_text(encoding="utf-8")
    assert "ChangeStatus = Literal[" in source
    assert 'STATUSES: frozenset[str] = frozenset(get_args(ChangeStatus))' in source


def test_expanded_sets_read_one_snapshot_without_queries_per_card(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from backend import change_set
    from backend.response_models import ChangeSetView

    for index in range(24):
        append_item(
            seeded, thread_id="t" if index < 23 else "other", round_id=f"r-{index // 2:02d}" if index < 23 else "other",
            kind="text.replace", target={"chapter_id": "c1", "anchor": str(index)}, payload={"text": str(index)},
            rationale="why", base={"text": str(index)},
        )
    expected = [item for group in list_change_sets(seeded, "t") for item in list_items(seeded, group["id"])]
    reads: list[str] = []
    original = change_set._open

    def traced(package: str | Path) -> sqlite3.Connection:
        conn = original(package)
        conn.set_trace_callback(reads.append)
        return conn

    monkeypatch.setattr(change_set, "_open", traced)
    groups = list_change_sets(seeded, "t", include_items=True)
    assert len([sql for sql in reads if sql.startswith("SELECT")]) <= 4
    assert len(groups) == 12
    for group in groups:
        ChangeSetView.model_validate(group)
    assert [item for group in groups for item in group["items"]] == [dict(item, batchId=None, batchSize=0) for item in expected]


def test_thread_outcome_items_default_limit_is_twenty(seeded: Path) -> None:
    for index in range(21):
        append_item(
            seeded, thread_id="default-limit", round_id=f"r-{index:02d}", kind="text.replace",
            target={"chapter_id": "c1", "anchor": str(index)}, payload={"text": str(index)},
            rationale="why", base={"text": str(index)},
        )

    items = list_thread_items(seeded, "default-limit")

    assert [item["payload"]["text"] for item in items] == [str(index) for index in range(1, 21)]


def test_thread_outcome_items_are_limited_to_newest_twenty_in_creation_order(seeded: Path) -> None:
    for index in range(22):
        append_item(
            seeded, thread_id="long-outcome", round_id=f"r-{index:02d}", kind="text.replace",
            target={"chapter_id": "c1", "anchor": str(index)}, payload={"text": str(index)},
            rationale="why", base={"text": str(index)},
        )

    items = list_thread_items(seeded, "long-outcome", limit=20)

    assert [item["payload"]["text"] for item in items] == [str(index) for index in range(2, 22)]


def test_status_outcome_note_is_stored_and_returned_by_all_read_routes(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="note-thread", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    client = TestClient(create_app(seeded))
    response = client.patch(
        f"/change-items/{item['id']}/status", json={"status": "rejected", "outcomeNote": "太直白了"},
    )
    assert response.status_code == 200
    assert response.json()["outcomeNote"] == "太直白了"
    assert client.get(f"/change-items/{item['id']}").json()["outcomeNote"] == "太直白了"
    assert client.get("/change-items?status=rejected").json()[0]["outcomeNote"] == "太直白了"
    assert client.get(f"/change-sets/{item['setId']}/items").json()[0]["outcomeNote"] == "太直白了"


def test_status_outcome_note_is_nullable_and_overwrites_without_silent_clear(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="note-thread", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    client = TestClient(create_app(seeded))
    path = f"/change-items/{item['id']}/status"
    assert client.patch(path, json={"status": "rejected", "outcomeNote": "第一次"}).json()["outcomeNote"] == "第一次"
    # 11-02 起 `PATCH …/status` 只认待处理的（CONTROL：改结论拿采纳锁、只认 pending）：已经拒了再 PATCH 是 409，什么都不动。
    assert client.patch(path, json={"status": "rejected", "outcomeNote": "第二次"}).json() == {"error": "not_pending", "detail": "已经有结论了（已拒绝）"}
    assert client.get(f"/change-items/{item['id']}").json()["outcomeNote"] == "第一次"
    # 理由那一格的规矩（给了才写、`null` 是清掉、不给不动）在函数那一层照旧，接着直接调它。
    assert update_status(seeded, item["id"], "rejected", outcome_note="第二次")["outcomeNote"] == "第二次"
    assert update_status(seeded, item["id"], "pending")["outcomeNote"] == "第二次"
    assert update_status(seeded, item["id"], "pending", outcome_note=None)["outcomeNote"] is None


def test_old_change_item_table_adds_nullable_derived_from_item_id(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="old-derived", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        # 那时候的库也没有这一列上的索引（10-28 几版并行才加，`_ensure_schema` 补完列之后建）：先删索引才删得掉列。
        conn.execute("DROP INDEX ix_change_item_derived")
        conn.execute("ALTER TABLE change_item DROP COLUMN derived_from_item_id")
        conn.commit()

    reopened = get_item(seeded, item["id"])

    assert reopened is not None
    assert reopened["derivedFromItemId"] is None
    assert (reopened["versionRootId"], reopened["versionNumber"]) == (item["id"], 1)
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert "derived_from_item_id" in {
            row[1] for row in conn.execute("PRAGMA table_info(change_item)")
        }
        # 补完列以后索引跟着建上（建在 `_create_tables` 里的话，开这种旧库在补列之前就报 no such column）。
        assert "ix_change_item_derived" in {row[1] for row in conn.execute("PRAGMA index_list(change_item)")}


def test_old_change_item_table_adds_nullable_outcome_note(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="old", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("ALTER TABLE change_item DROP COLUMN outcome_note")
        conn.commit()

    reopened = get_item(seeded, item["id"])

    assert reopened is not None
    assert reopened["outcomeNote"] is None
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert "outcome_note" in {row[1] for row in conn.execute("PRAGMA table_info(change_item)")}


def test_status_check_migration_preserves_existing_derived_from_item_id(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = append_item(
        seeded, thread_id="old-derived", round_id="source", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "source"},
        rationale="why", base={"text": "x"},
    )
    with change_set_module.derived_from_item(source["id"]):
        derived = append_item(
            seeded, thread_id="old-derived", round_id="derived", kind="text.replace",
            target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "derived"},
            rationale="why", base={"text": "x"},
        )
    monkeypatch.setattr(change_set_module, "STATUSES", set(STATUSES) | {"archived"})

    migrated = get_item(seeded, derived["id"])

    assert migrated is not None
    assert migrated["derivedFromItemId"] == source["id"]


def test_status_check_migration_preserves_existing_outcome_note(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = append_item(
        seeded, thread_id="old-note", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    update_status(seeded, item["id"], "rejected", outcome_note="太直白了")
    monkeypatch.setattr(change_set_module, "STATUSES", set(STATUSES) | {"archived"})

    migrated = get_item(seeded, item["id"])

    assert migrated is not None
    assert migrated["outcomeNote"] == "太直白了"


def test_old_change_tables_migrate_without_losing_rows(
    seeded: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = append_item(
        seeded, thread_id="t", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    before_set = list_change_sets(seeded, None)
    assert len(before_set) == 1
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("ALTER TABLE change_item RENAME TO change_item_current")
        conn.execute("ALTER TABLE change_set RENAME TO change_set_current")
        conn.executescript("""
          CREATE TABLE change_set (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, round_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending','adopted','rejected','superseded','stale'))
          );
          CREATE TABLE change_item (
            id TEXT PRIMARY KEY, set_id TEXT NOT NULL REFERENCES change_set(id) ON DELETE CASCADE,
            position INTEGER NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL,
            payload_json TEXT NOT NULL, rationale TEXT NOT NULL, base_json TEXT NOT NULL,
            variant_group TEXT NOT NULL, variant_index INTEGER NOT NULL,
            edited_by_author INTEGER NOT NULL DEFAULT 0 CHECK(edited_by_author IN (0,1)),
            status TEXT NOT NULL CHECK(status IN ('pending','adopted','rejected','superseded','stale')),
            UNIQUE(set_id, position)
          );
        """)
        conn.execute("INSERT INTO change_set SELECT * FROM change_set_current")
        conn.execute(
            "INSERT INTO change_item SELECT id,set_id,position,kind,target_json,payload_json,"
            "rationale,base_json,variant_group,variant_index,edited_by_author,status "
            "FROM change_item_current"
        )
        conn.execute("DROP TABLE change_item_current")
        conn.execute("DROP TABLE change_set_current")
        conn.commit()
    finally:
        conn.close()
    monkeypatch.setattr(change_set_module, "STATUSES", set(STATUSES) | {"archived"})
    migrated_sets = list_change_sets(seeded, None)
    assert migrated_sets == before_set
    migrated = get_item(seeded, first["id"])
    assert migrated == first
    with sqlite3.connect(seeded / "collab.sqlite3") as check:
        assert "outcome_note" in {row[1] for row in check.execute("PRAGMA table_info(change_item)")}
        assert check.execute("SELECT outcome_note FROM change_item WHERE id=?", (first["id"],)).fetchone()[0] is None
    with sqlite3.connect(seeded / "collab.sqlite3") as check:
        check.execute("UPDATE change_item SET status='reverted' WHERE id=?", (first["id"],))
        check.commit()
        assert check.execute("SELECT status FROM change_item WHERE id=?", (first["id"],)).fetchone()[0] == "reverted"
        assert check.execute("SELECT application_json FROM change_item WHERE id=?", (first["id"],)).fetchone()[0] is None
    with sqlite3.connect(seeded / "collab.sqlite3") as check:
        sql_rows = check.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('change_set','change_item')"
        ).fetchall()
    assert len(sql_rows) == 2
    assert all("pending" in row[0] and "archived" in row[0] for row in sql_rows)


def test_proposal_tools_only_append_and_use_required_wording(seeded: Path) -> None:
    before_revision, before_work = _work_revision(seeded)
    text_result = propose_text_change(
        str(seeded), "thread-1", "round-1", "c1", "沈砚", "新文字", "理由",
    )
    description_result = propose_description_change(
        str(seeded), "thread-1", "round-1", {"type": "concept", "kind": "concept", "id": "k1"},
        "新描述", "理由", at="origin",
    )
    after_revision, after_work = _work_revision(seeded)
    assert after_revision == before_revision
    assert after_work == before_work
    assert "已记入清单第 1 条" in text_result["message"]
    assert "已修改" not in text_result["message"]
    assert "已记入清单第 2 条" in description_result["message"]
    assert len(list_items(seeded, "round-1")) == 2


def test_manuscript_paragraph_contract_matches_backend_splitter() -> None:
    contract = json.loads(
        (Path(__file__).parents[2] / "contracts" / "manuscript-paragraph-cases.json").read_text(encoding="utf-8")
    )

    assert contract["headLength"] == agent_tools_module.TEXT_PROPOSAL_HEAD_LENGTH
    for case in contract["cases"]:
        assert agent_tools_module._addressable_paragraphs(case["text"]) == case["paragraphs"], case["id"]


@pytest.mark.parametrize(
    ("address", "new_text", "expected_kind", "expected_target"),
    [
        (
            {"after_paragraph": 2, "head": "第二段现在的开头足够长，"},
            "插入的新段落。",
            "text.insert",
            {
                "chapter_id": "c1", "anchor": "", "after_paragraph": 2,
                "head": "第二段现在的开头足够长，",
            },
        ),
        (
            {"replace_from": 1, "replace_to": 2, "head": "第一段现在的开头足够长，"},
            "替换后的正文。",
            "text.replace",
            # 替换 / 删除第 N–M 段的另记这几段每一段的原文（`paragraph_texts`，作者 11-03 定 D-1）；插入那一种不记。
            {
                "chapter_id": "c1", "anchor": "", "replace_from": 1,
                "replace_to": 2, "head": "第一段现在的开头足够长，",
                "paragraph_texts": ["第一段现在的开头足够长，后面继续。", "第二段现在的开头足够长，后面继续。"],
            },
        ),
        (
            {"delete_from": 2, "delete_to": 3, "head": "第二段现在的开头足够长，"},
            "",
            "text.replace",
            {
                "chapter_id": "c1", "anchor": "", "delete_from": 2,
                "delete_to": 3, "head": "第二段现在的开头足够长，",
                "paragraph_texts": ["第二段现在的开头足够长，后面继续。", "第三段现在的开头足够长。"],
            },
        ),
    ],
    ids=["insert-after", "replace-range", "delete-range"],
)
def test_text_proposal_accepts_paragraph_addresses_and_stores_target(
    seeded: Path,
    address: dict[str, Any],
    new_text: str,
    expected_kind: str,
    expected_target: dict[str, Any],
) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(
        str(seeded), "c1",
        "第一段现在的开头足够长，后面继续。\n第二段现在的开头足够长，后面继续。\n第三段现在的开头足够长。",
    )

    result = propose_text_change(
        str(seeded), "thread-paragraph", f"round-{expected_kind}", "c1",
        "", new_text, "按段落定位", **address,
    )

    assert result["item"]["kind"] == expected_kind
    assert result["item"]["target"] == expected_target
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["target"] == expected_target


def test_insert_after_final_paragraph_is_valid(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段\n第二段")
    result = propose_text_change(
        str(seeded), "thread-paragraph", "after-final", "c1", "", "第三段", "按段定位",
        after_paragraph=2, head="第二段",
    )
    assert result["item"]["target"] == {
        "chapter_id": "c1", "anchor": "", "after_paragraph": 2, "head": "第二段",
    }


def test_text_proposal_rejects_stale_or_out_of_range_paragraph_address_without_append(
    seeded: Path,
) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段现在的开头足够长，后面继续。\n第二段现在的开头足够长，后面继续。")
    before = len(list_items(seeded))

    out_of_range = propose_text_change(
        str(seeded), "thread-paragraph", "bad-range", "c1", "", "改稿", "按段定位",
        after_paragraph=3, head="",
    )
    assert out_of_range["error"] == "invalid_target"
    assert out_of_range["message"] == "这一章只有 2 段，先重读这一章"
    assert len(list_items(seeded)) == before

    stale = propose_text_change(
        str(seeded), "thread-paragraph", "bad-head", "c1", "", "改稿", "按段定位",
        replace_from=1, replace_to=2, head="旧的第一个前缀",
    )
    assert stale["error"] == "invalid_target"
    # 开头对不上（段号挪了）也给这几段现在的全文（作者 11-03 定 D-1）：~~只说现在的开头、叫它先重读~~，AI 照抄那个开头再提一次，旧稿的改写就记到
    # 另一段字上了。开头那半句不动（`writer.author_reason` 照它认）。
    assert stale["message"] == (
        "第 1 段现在开头是『第一段现在的开头足够长，』，"
        "和你给的『旧的第一个前缀』不一样，没记。第 1–2 段现在是：\n"
        "[1] 第一段现在的开头足够长，后面继续。\n[2] 第二段现在的开头足够长，后面继续。\n"
        "照现在的这几段重写再提一次（段号、head 照上面的），或者先重读这一章"
    )
    assert len(list_items(seeded)) == before


def test_text_proposal_rejects_reverse_range_without_append(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段\n第二段\n第三段")
    before = len(list_items(seeded))
    result = propose_text_change(
        str(seeded), "thread-paragraph", "reverse", "c1", "", "改稿", "按段定位",
        replace_from=3, replace_to=1, head="第三段",
    )
    assert result == {
        "error": "invalid_target",
        "message": "这一章的段落范围倒置了，先重读这一章",
    }
    assert len(list_items(seeded)) == before


@pytest.mark.parametrize(
    ("replace_from", "replace_to", "head"),
    [
        (0, 1, ""),
        (1, 999, "第一段"),
    ],
    ids=["lower-bound", "upper-bound"],
)
def test_text_proposal_rejects_replace_range_out_of_bounds_without_append(
    seeded: Path, replace_from: int, replace_to: int, head: str,
) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段\n第二段")
    before = len(list_items(seeded))
    result = propose_text_change(
        str(seeded), "thread-paragraph", "bad-replace-range", "c1", "", "改稿", "按段定位",
        replace_from=replace_from, replace_to=replace_to, head=head,
    )
    assert result == {
        "error": "invalid_target",
        "message": "这一章只有 2 段，先重读这一章",
    }
    assert len(list_items(seeded)) == before


def test_text_proposal_rejects_multiple_or_incomplete_paragraph_actions_without_append(
    seeded: Path,
) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段\n第二段")
    before = len(list_items(seeded))
    cases = (
        {"after_paragraph": 1, "replace_from": 1, "replace_to": 1, "head": "第一段"},
        {"after_paragraph": 1},
    )
    for address in cases:
        result = propose_text_change(
            str(seeded), "thread-paragraph", "invalid-actions", "c1", "", "改稿", "按段定位",
            **address,
        )
        assert result == {
            "error": "invalid_target",
            "message": "段落定位只能写一种动作，并且必须带 head",
        }
        assert len(list_items(seeded)) == before


def test_legacy_text_anchor_must_match_exactly_once_without_append(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "重复锚点\n中间\n重复锚点")
    before = len(list_items(seeded))
    for anchor in ("不存在", "重复锚点"):
        result = propose_text_change(
            str(seeded), "thread-legacy", "bad", "c1", anchor, "改稿", "旧锚点",
        )
        assert result["error"] == "invalid_target"
        assert "先重读这一章" in result["message"]
        assert len(list_items(seeded)) == before


def test_insert_before_first_paragraph_uses_zero_address(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "第一段现在的开头足够长，后面继续。")
    result = propose_text_change(
        str(seeded), "thread-paragraph", "before", "c1", "", "新开头", "按段定位",
        after_paragraph=0, head="",
    )
    assert result["item"]["target"] == {
        "chapter_id": "c1", "anchor": "", "after_paragraph": 0, "head": "",
    }


def test_text_proposal_draft_issue_contract_names_both_public_paths() -> None:
    contract = json.loads(
        (Path(__file__).parents[2] / "contracts" / "text-proposal-draft-issues.json").read_text(encoding="utf-8")
    )

    assert contract["toolResultField"] == "draftIssues"
    assert contract["storedFieldPath"] == ["item", "payload", "draftIssues"]
    assert contract["issue"]["required"] == ["kind", "target", "message", "evidence"]


def test_text_proposal_returns_and_stores_the_same_temporal_draft_issues(seeded: Path) -> None:
    checked = agent_tools_module.check_draft(load_work(seeded), "c1", "程录事推门进来。")

    result = propose_text_change(
        str(seeded), "thread-draft", "round-temporal", "c1", "", "程录事推门进来。", "续写",
    )

    assert checked["at"] == "t1"
    assert checked["issues"] == [{
        "kind": "not_yet_present",
        "target": {"id": "k5", "name": "程录事"},
        "message": "此刻尚未登场",
        "evidence": {"text": "程录事", "start": 0, "end": 3},
    }]
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert result["draftIssues"] == checked["issues"]
    assert result["item"]["payload"]["draftIssues"] == checked["issues"]
    assert stored["payload"]["draftIssues"] == checked["issues"]


def test_text_proposal_checks_at_chapter_time_instead_of_origin(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    work = {
        "timeNodes": [
            {"id": "t1", "kind": "point", "position": 0},
            {"id": "t3", "kind": "point", "position": 2},
        ],
        "chapters": [{"id": "c1", "timePointId": "t1", "text": "正文"}],
        "concepts": [{"id": "arrived", "title": "来客", "aliases": [], "existsFrom": "t3"}],
    }
    monkeypatch.setattr(agent_tools_module, "load_work", lambda _package: work)

    result = propose_text_change(
        str(seeded), "thread-draft", "round-chapter-time", "c1", "", "来客进门。", "续写",
        now_time_id="t3",
    )

    assert agent_tools_module.check_draft(
        work, "c1", "来客进门。", now_time_id="t3",
    )["at"] == "t1"
    assert agent_tools_module.check_draft(work, "c1", "来客进门。", at="t3")["issues"] == []
    assert result["draftIssues"] == [{
        "kind": "not_yet_present",
        "target": {"id": "arrived", "name": "来客"},
        "message": "此刻尚未登场",
        "evidence": {"text": "来客", "start": 0, "end": 2},
    }]


def test_text_proposal_uses_round_now_when_chapter_has_no_time_point(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    work = {
        "timeNodes": [
            {"id": "t2", "kind": "point", "position": 1},
            {"id": "t3", "kind": "point", "position": 2},
        ],
        "chapters": [{"id": "c1", "text": "正文"}],
        "concepts": [
            {"id": "arrived", "title": "已到客", "aliases": [], "existsFrom": "t2"},
            {"id": "future", "title": "迟来客", "aliases": [], "existsFrom": "t3"},
        ],
    }
    monkeypatch.setattr(agent_tools_module, "load_work", lambda _package: work)
    original = agent_tools_module.check_draft
    observed: list[str | None] = []

    def wrapped(work: Any, chapter_id: str, draft_text: str, *args: Any, **kwargs: Any) -> dict[str, Any]:
        observed.append(kwargs.get("now_time_id"))
        return original(work, chapter_id, draft_text, *args, **kwargs)

    monkeypatch.setattr(agent_tools_module, "check_draft", wrapped)
    result = propose_text_change(
        str(seeded), "thread-draft", "round-now-fallback", "c1", "", "已到客和迟来客敲门。", "续写",
        now_time_id="t2",
    )

    assert observed == ["t2"]
    assert result["draftIssues"] == [{
        "kind": "not_yet_present",
        "target": {"id": "future", "name": "迟来客"},
        "message": "此刻尚未登场",
        "evidence": {"text": "迟来客", "start": 4, "end": 7},
    }]


def test_text_proposal_keeps_empty_draft_issue_lists_in_result_and_storage(seeded: Path) -> None:
    result = propose_text_change(
        str(seeded), "thread-draft", "round-clean", "c1", "", "雨停了。", "续写",
    )

    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert result["draftIssues"] == []
    assert result["item"]["payload"]["draftIssues"] == []
    assert stored["payload"]["draftIssues"] == []


def test_text_proposal_returns_and_stores_the_same_draft_issue(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """提议正文时自动检查出来的问题：回给模型的、存进提议的、`check_draft` 直接查的，是同一份。

    ~~拿称谓那一项（`address_mismatch`）当例子~~：作者 10-06 删了称谓，换成「这一刻还没登场」。
    """
    work = {
        "timeNodes": [{"id": "t1", "kind": "point", "position": 0}, {"id": "t2", "kind": "point", "position": 1}],
        "chapters": [{"id": "c1", "timePointId": "t1", "text": "正文"}],
        "concepts": [
            {"id": "shen", "title": "沈砚", "aliases": [], "existsFrom": None, "existsUntil": None},
            {"id": "lin", "title": "林照", "aliases": [], "existsFrom": "t2", "existsUntil": None},
        ],
    }
    draft = '沈砚说：“林照，你来了。”'
    checked = agent_tools_module.check_draft(work, "c1", draft)
    monkeypatch.setattr(agent_tools_module, "load_work", lambda _package: work)

    result = propose_text_change(
        str(seeded), "thread-draft", "round-address", "c1", "", draft, "续写",
    )

    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert [issue["kind"] for issue in checked["issues"]] == ["not_yet_present"]
    assert result["draftIssues"] == checked["issues"]
    assert stored["payload"]["draftIssues"] == checked["issues"]


def test_text_proposal_calls_shared_check_draft_once_per_variant(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    original = agent_tools_module.check_draft
    calls: list[tuple[str, str]] = []

    def wrapped(work: Any, chapter_id: str, draft_text: str, *args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append((chapter_id, draft_text))
        return original(work, chapter_id, draft_text, *args, **kwargs)

    monkeypatch.setattr(agent_tools_module, "check_draft", wrapped)
    clean = propose_text_change(
        str(seeded), "thread-draft", "round-variants", "c1", "沈砚", "雨停了。", "版本一",
    )
    warned = propose_text_change(
        str(seeded), "thread-draft", "round-variants", "c1", "沈砚", "程录事来了。", "版本二",
    )

    assert calls == [("c1", "雨停了。"), ("c1", "程录事来了。")]
    assert clean["draftIssues"] == []
    assert [issue["kind"] for issue in warned["draftIssues"]] == ["not_yet_present"]
    assert clean["item"]["variantGroup"] == warned["item"]["variantGroup"]


def test_card_description_at_is_stored_in_target_and_reports_range(seeded: Path) -> None:
    result = propose_description_change(
        str(seeded), "t", "r", {"kind": "concept", "id": "k1"},
        "时点描述", "because", at="t3",
    )
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["target"]["at"] == "t3"
    assert "at" not in stored["payload"]
    item = result["item"]
    assert item is not None
    assert item["effective_range"]["from"]["id"] == "t3"
    assert item["covers"] == ["t3", "t4", "t5"]


def test_card_description_requires_at_for_cards_but_not_plan_nodes(seeded: Path) -> None:
    before = len(list_items(seeded))
    with pytest.raises(change_set_module.InvalidTarget, match='请写明要改哪一刻'):
        propose_description_change(
            str(seeded), "t", "missing-at", {"kind": "concept", "id": "k1"},
            "不应写入", "because",
        )
    assert len(list_items(seeded)) == before
    plan = propose_description_change(
        str(seeded), "t", "plan-no-at", {"type": "plan.node", "id": "n1"},
        "计划正文", "because",
    )
    assert plan["item"]["kind"] == "plan.node.body"


def test_card_description_at_origin_is_explicit_initial(seeded: Path) -> None:
    explicit = propose_description_change(
        str(seeded), "t", "origin", {"kind": "concept", "id": "k1"},
        "初始明确", "because", at="origin",
    )
    explicit_item = get_item(seeded, explicit["item"]["id"])
    assert explicit_item is not None
    assert explicit_item["target"]["at"] is None


def test_card_description_now_uses_current_projection_for_target_and_base(seeded: Path) -> None:
    from backend.change_set import proposal_base

    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE concept SET description=? WHERE id='k1'", ("初始描述",))
        conn.execute("DELETE FROM card_snapshot WHERE card_id='k1' AND card_kind='concept'")
        conn.execute(
            "INSERT INTO card_snapshot(card_id, card_kind, time_point_id, text) VALUES (?, ?, ?, ?)",
            ("k1", "concept", "t3", "t3时刻描述"),
        )
        conn.commit()
    result = propose_description_change(
        str(seeded), "t", "now-t3", {"kind": "concept", "id": "k1"},
        "新的 t3 描述", "because", at="now", now_time_id="t3",
    )
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["target"]["at"] == "t3"
    assert stored["base"]["description"] == "t3时刻描述"
    assert stored["base"]["description"] != "初始描述"
    assert proposal_base(seeded, "card.description", stored["target"])["description"] == "t3时刻描述"


def test_card_description_now_without_current_time_targets_origin(seeded: Path) -> None:
    result = propose_description_change(
        str(seeded), "t", "now-origin", {"kind": "concept", "id": "k1"},
        "新的初始描述", "because", at="now", now_time_id=None,
    )
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["target"]["at"] is None
    initial = next(card["description"] for card in load_work(seeded)["concepts"] if card["id"] == "k1")
    assert stored["base"]["description"] == initial


def test_card_description_rejects_unknown_at(seeded: Path) -> None:
    with pytest.raises(ValueError, match="查不到要写入的时间点"):
        propose_description_change(str(seeded), "t", "r", {"kind": "concept", "id": "k1"},
                                  "x", "because", at="missing-time")


def test_card_description_resolves_kind_from_id_and_rejects_mismatch_or_collision(seeded: Path) -> None:
    with pytest.raises(ValueError, match="已知的设定卡和计划节点里都查不到这个 id"):
        propose_description_change(str(seeded), "t", "missing", {"kind": "concept", "id": "missing"}, "x", "r")
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("INSERT INTO relation(id, a_id, b_id, type, directed, description) VALUES (?, ?, ?, ?, ?, ?)",
                     ("k1", "k1", "k5", "撞名", 1, "x"))
        conn.commit()
    with pytest.raises(ValueError, match="不敢替你选"):
        propose_description_change(str(seeded), "t", "collision", {"kind": "concept", "id": "k1"}, "x", "r")
    with pytest.raises(ValueError, match="不一致"):
        propose_description_change(str(seeded), "t", "mismatch", {"kind": "relation", "id": "k5"}, "x", "r")


@pytest.mark.parametrize(
    ("snapshots", "at", "expected"),
    [
        ({"t3": "三时描述"}, "t3", "三时描述"),
        ({"t2": "二时描述", "t4": "四时描述"}, "t3", "二时描述"),
        ({"t2": "二时描述", "t4": "四时描述"}, None, "初始描述"),
    ],
)
def test_proposal_base_card_description_uses_description_at_target_time(
    seeded: Path, snapshots: dict[str, str], at: str | None, expected: str,
) -> None:
    from backend.change_set import proposal_base

    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE concept SET description=? WHERE id='k1'", ("初始描述",))
        conn.execute("DELETE FROM card_snapshot WHERE card_id='k1' AND card_kind='concept'")
        conn.executemany(
            "INSERT INTO card_snapshot(card_id, card_kind, time_point_id, text) VALUES (?, ?, ?, ?)",
            [("k1", "concept", time_id, text) for time_id, text in snapshots.items()],
        )
    base = proposal_base(seeded, "card.description", {"kind": "concept", "id": "k1", "at": at})
    assert base["description"] == expected
    assert base["at"] == at


def test_structural_add_remove_move_proposals_capture_base_and_merge(seeded: Path) -> None:
    from backend.agent_tools import _merged_work
    from backend.change_set import proposal_base

    added = propose_plan_node_add(str(seeded), "struct", "r1", "l1", None, "n1", "新节点", "初稿", "r")
    new_id = added["item"]["payload"]["id"]
    append_item(
        seeded, thread_id="struct", round_id="r2", kind="plan.node.body",
        target={"id": new_id, "type": "plan.node"}, payload={"description": "后来补写"},
        rationale="r", base={"exists": False},
    )
    propose_plan_node_move(str(seeded), "move", "move-round", "n6", "n1", "r")
    propose_plan_node_remove(str(seeded), "remove", "remove-round", "n1", "r")
    relation = propose_relation_add(str(seeded), "relation", "relation-round", "k1", "k5", "", "师徒", "旧日师徒", "r", True)
    relation_id = relation["item"]["payload"]["id"]
    propose_relation_remove(str(seeded), "relation-remove", "relation-remove-round", "rel1", "r")

    merged, view = _merged_work(load_work(seeded), str(seeded), "struct")
    created = next(node for node in merged["nodes"] if node["id"] == new_id)
    assert created["body"] == "后来补写"
    assert len(view["applied"]) == 2

    removed, _ = _merged_work(load_work(seeded), str(seeded), "remove")
    assert next(node for node in removed["nodes"] if node["id"] == "n1")["removed"] is True
    assert next(node for node in removed["nodes"] if node["id"] == "n7")["removed"] is True

    moved, _ = _merged_work(load_work(seeded), str(seeded), "move")
    siblings = sorted((node for node in moved["nodes"] if node.get("lineId") == "l1" and node.get("parentId") is None), key=lambda node: node["position"])
    assert [node["id"] for node in siblings][:3] == ["n1", "n6", "n3"]

    relation_merged, _ = _merged_work(load_work(seeded), str(seeded), "relation")
    created_relation = next(item for item in relation_merged["relations"] if item["id"] == relation_id)
    # 分类（`type`）和线上的字（`value`）分开两格（作者 10-06）。
    assert (created_relation["type"], created_relation["value"], created_relation["directed"]) == ("", "师徒", True)
    relation_removed, _ = _merged_work(load_work(seeded), str(seeded), "relation-remove")
    assert next(item for item in relation_removed["relations"] if item["id"] == "rel1")["removed"] is True

    remove_base = proposal_base(seeded, "plan.node.remove", {"id": "n1"})
    assert remove_base["descendants"] == [
        {"id": "n2", "title": "名册第三十七行"},
        {"id": "n7", "title": "墨点是谁点的"},
    ]
    assert remove_base["text_ref_count"] == 3


def test_time_point_move_base_captures_current_previous_sibling(seeded: Path) -> None:
    from backend.change_set import proposal_base

    assert proposal_base(seeded, "time.point.move", {"id": "sf2"}) == {
        "exists": True,
        "parent_id": None,
        "after_id": "sf1",
    }
    assert proposal_base(seeded, "time.point.move", {"id": "sf1"})["after_id"] is None
    assert proposal_base(seeded, "time.point.move", {"id": "t5"}) == {
        "exists": True,
        "parent_id": "sf3",
        "after_id": "t4",
    }
    assert proposal_base(seeded, "time.point.move", {"id": "t3"}) == {
        "exists": True,
        "parent_id": "sf3",
        "after_id": None,
    }


def test_plan_node_move_base_captures_current_previous_sibling_in_same_line(seeded: Path) -> None:
    from backend.change_set import proposal_base

    # 作者 10-07 起挪动可以跨层、跨线：base 是记提议那一刻节点在哪——哪条线、哪个上级底下、排在谁后面。
    assert proposal_base(seeded, "plan.node.move", {"id": "n6"}) == {
        "exists": True,
        "line_id": "l1",
        "parent_id": None,
        "after_id": "n3",
    }
    assert proposal_base(seeded, "plan.node.move", {"id": "n1"})["after_id"] is None
    assert proposal_base(seeded, "plan.node.move", {"id": "n2"}) == {
        "exists": True,
        "line_id": "l1",
        "parent_id": "n1",
        "after_id": None,
    }
    assert proposal_base(seeded, "plan.node.move", {"id": "n4"}) == {
        "exists": True,
        "line_id": "l1",
        "parent_id": "n3",
        "after_id": None,
    }
    assert proposal_base(seeded, "plan.node.move", {"id": "n8"}) == {
        "exists": True,
        "line_id": "l2",
        "parent_id": None,
        "after_id": "n5",
    }
    assert proposal_base(seeded, "plan.node.move", {"id": "gone"}) == {
        "exists": False, "line_id": None, "parent_id": None, "after_id": None,
    }


def test_structural_merge_view_recognises_all_new_kinds(seeded: Path) -> None:
    from backend.agent_tools import _merged_work

    for kind, target, payload in [
        ("plan.node.add", {"line_id": "l1", "parent_id": None, "after_id": None}, {"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "title": "新", "body": ""}),
        ("plan.node.remove", {"id": "n1"}, {}),
        ("plan.node.move", {"id": "n6", "after_id": "wrong-target-value"}, {"after_id": "n1"}),
        # 迁移之前记下的老形状（没有 `value`，`type` 是线上的字）：叠加时照迁移的规矩读，照样认得。
        ("relation.add", {"a_id": "k1", "b_id": "k5"}, {"id": "01ARZ3NDEKTSV4RRFFQ69G5FAW", "type": "师徒", "description": "", "directed": False}),
        ("relation.remove", {"id": "rel1"}, {}),
        ("card.fields", {"kind": "concept", "id": "k1"}, {"cardType": "官员"}),
    ]:
        thread = f"recognise-{kind}"
        append_item(seeded, thread_id=thread, round_id=f"round-{kind}", kind=kind,
                    target=cast(dict[str, Any], target), payload=cast(dict[str, Any], payload), rationale="r", base={})
        _merged, view = _merged_work(load_work(seeded), str(seeded), thread)
        assert view["applied"], (kind, view)


def test_plan_node_add_rejects_invalid_landing_targets_at_proposal_time(seeded: Path) -> None:
    cases = [
        ("c1", None, None, "是章 id，不是故事线 id"),
        ("missing-line", None, None, "书里没有这个故事线"),
        ("l1", "n5", None, "子节点要和上级在同一条线上"),
        ("l1", None, "n5", "after_id 要填同一个上级底下排在前面的那个兄弟"),
        ("l1", "n1", "n3", "after_id 要填同一个上级底下排在前面的那个兄弟"),
    ]
    for line_id, parent_id, after_id, message in cases:
        with pytest.raises(change_set_module.InvalidTarget, match=message):
            propose_plan_node_add(str(seeded), "bad-plan-add", f"r-{line_id}-{parent_id}-{after_id}", line_id, parent_id, after_id, "新节点", "正文", "r")
    assert list_items(seeded) == []


def test_plan_node_add_accepts_same_line_parent_and_previous_sibling(seeded: Path) -> None:
    result = propose_plan_node_add(str(seeded), "good-plan-add", "r", "l1", "n1", "n2", "新节点", "正文", "r")
    assert result["item"]["target"] == {"line_id": "l1", "parent_id": "n1", "after_id": "n2"}
    assert len(list_items(seeded)) == 1


def test_plan_node_add_adoption_rechecks_landing_without_side_effect(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="adopt-plan-add", round_id="r", kind="plan.node.add",
        target={"line_id": "l1", "parent_id": "n1", "after_id": "n3"},
        payload={"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "title": "新节点", "body": "正文"},
        rationale="r", base={},
    )
    application = {
        "kind": "planNodeAdd", "planNodeId": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "lineId": "l1", "parentId": "n1", "afterId": "n3",
        "title": "新节点", "body": "正文",
    }
    with pytest.raises(change_set_module.ChangeApplicationError, match="same parent"):
        update_status(seeded, item["id"], "adopted", application)
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"
    assert len(list_items(seeded, status="pending")) == 1


def test_plan_node_add_adoption_is_refused_after_its_story_line_was_deleted(seeded: Path) -> None:
    """The line existed at proposal time and was deleted before adoption."""
    from backend.plan import delete_story_line

    proposed = propose_plan_node_add(str(seeded), "line-gone", "r", "l1", None, None, "新节点", "正文", "r")
    item = proposed["item"]
    delete_story_line(seeded, "l1")
    application = {
        "kind": "planNodeAdd", "planNodeId": item["payload"]["id"],
        "lineId": "l1", "parentId": None, "afterId": None,
        "title": "新节点", "body": "正文",
    }
    with pytest.raises(change_set_module.ChangeApplicationError, match="story line"):
        update_status(seeded, item["id"], "adopted", application)
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


def test_plan_node_add_adoption_compares_every_field_strictly(seeded: Path) -> None:
    """A record that never named its landing is not waved through by the application."""
    item = append_item(
        seeded, thread_id="strict-plan-add", round_id="r", kind="plan.node.add",
        target={}, payload={"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "title": "新节点", "body": "正文"},
        rationale="r", base={},
    )
    application = {
        "kind": "planNodeAdd", "planNodeId": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "lineId": "l1", "parentId": None, "afterId": None,
        "title": "新节点", "body": "正文",
    }
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, item["id"], "adopted", application)


def test_plan_node_add_adoption_does_not_turn_a_storage_failure_into_a_bad_application(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only the two landing errors blame the proposal; a locked package surfaces as itself."""
    item = append_item(
        seeded, thread_id="locked-plan-add", round_id="r", kind="plan.node.add",
        target={"line_id": "l1", "parent_id": None, "after_id": None},
        payload={"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "title": "新节点", "body": "正文"},
        rationale="r", base={},
    )

    def locked(*_: object) -> None:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(change_set_module, "validate_plan_node_landing", locked)
    application = {
        "kind": "planNodeAdd", "planNodeId": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "lineId": "l1", "parentId": None, "afterId": None,
        "title": "新节点", "body": "正文",
    }
    with pytest.raises(sqlite3.OperationalError):
        update_status(seeded, item["id"], "adopted", application)


def test_plan_node_add_proposal_does_not_turn_a_storage_failure_into_invalid_target(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    def locked(*_: object) -> None:
        raise sqlite3.OperationalError("database is locked")

    # 核落点先读书（`PlanLandings` 里的 `load_work`）：读书出了存储层的错，照原样往上抛，不说成模型落点填错了。
    monkeypatch.setattr(agent_tools_module, "load_work", locked)
    with pytest.raises(sqlite3.OperationalError):
        propose_plan_node_add(str(seeded), "locked", "r", "l1", None, None, "新节点", "正文", "r")


def test_plan_node_add_wrong_line_tells_the_model_what_to_pass(seeded: Path) -> None:
    with pytest.raises(change_set_module.InvalidTarget) as caught:
        propose_plan_node_add(str(seeded), "chapter-as-line", "r", "c1", None, None, "新节点", "正文", "r")
    message = str(caught.value)
    assert "line_id 填的「c1」是章 id，不是故事线 id" in message
    assert "list_story_lines" in message


def test_plan_node_add_null_line_keeps_actionable_agent_error(seeded: Path) -> None:
    from types import SimpleNamespace

    from backend.agent import AgentDeps, propose_plan_node_tool
    from backend.storage import load_work

    deps = AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="null-line", round_id="r")
    result = propose_plan_node_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, line_id=None, parent_id=None, after_id=None, title="标题", body="正文", rationale="r")
    assert result["message"] == "新增计划节点需要 line_id、title、body，且不接受 id"


def test_relation_add_rejects_non_concept_and_same_endpoint_at_proposal_time(seeded: Path) -> None:
    with pytest.raises(change_set_module.InvalidTarget, match="概念卡"):
        propose_relation_add(str(seeded), "bad", "r", "r1", "k1", "", "师徒", "", "r")
    with pytest.raises(change_set_module.InvalidTarget, match="不能是同一张"):
        propose_relation_add(str(seeded), "same", "r", "k1", "k1", "", "师徒", "", "r")
    assert list_items(seeded) == []


def test_card_description_does_not_add_at_to_plan_target(seeded: Path) -> None:
    result = propose_description_change(str(seeded), "t", "plan", {"type": "plan.node", "id": "n1"}, "x", "r", at="t3")
    assert "at" not in result["item"]["target"]


def test_card_description_merge_rechecks_kind_by_id_and_reports_three_reasons(seeded: Path) -> None:
    from backend.agent_tools import _merged_work

    def run(target: dict[str, object]) -> dict[str, object]:
        append_item(package=seeded, thread_id="reasons", round_id=str(target), kind="card.description",
                    target=cast(dict[str, Any], target), payload={"description": "合并"}, rationale="r", base={})
        _merged, view = _merged_work(load_work(seeded), str(seeded), "reasons")
        return cast(dict[str, object], view["skipped"][-1])

    missing = run({"kind": "concept", "id": "does-not-exist"})
    assert missing["reason"] == "missing"
    assert missing["detail"] == "已知的卡片里查不到这个 id"

    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("INSERT INTO relation(id, a_id, b_id, type, directed, description) VALUES (?, ?, ?, ?, ?, ?)",
                     ("k1", "k1", "k5", "撞名", 1, "x"))
        conn.commit()
    ambiguous = run({"kind": "concept", "id": "k1"})
    assert ambiguous["reason"] == "ambiguous"
    assert ambiguous["detail"] == "这个 id 在概念卡和关系卡里都存在，不敢替你选"

    mismatch = run({"kind": "relation", "id": "k5"})
    assert mismatch["reason"] == "unrecognised"
    assert mismatch["detail"] == "target.kind 与 id 不一致：k5 是概念卡，但你传的是 relation"


def test_all_skip_details_are_pinned_by_kind_and_reason(seeded: Path) -> None:
    from backend.agent_tools import _merged_work
    cases = [
        ("unknown.thing", {"id": "x"}, {}, "unrecognised", "这条提议的 kind（unknown.thing）我不认识"),
        ("text.replace", {"chapter_id": "no-such", "anchor": "x"}, {"text": "y"}, "missing", "这一条要改的章节（no-such）在当前作品里找不到"),
        ("text.replace", {"chapter_id": "c1", "anchor": ""}, {"text": "y"}, "unrecognised", "这一条没说要改哪一句（anchor 是空的）"),
        ("text.replace", {"chapter_id": "c1", "anchor": 7}, {"text": "y"}, "unrecognised", "这一条的 anchor 或 text 不是文本，形状不认识"),
        ("text.replace", {"chapter_id": "c1", "anchor": "x"}, {"text": 7}, "unrecognised", "这一条的 anchor 或 text 不是文本，形状不认识"),
        ("text.replace", {"chapter_id": "c1", "anchor": "missing"}, {"text": "y"}, "missing", "要改的那一句，叠到这里的时候已经找不到了"),
        ("text.replace", {"chapter_id": "c1", "anchor": "甲"}, {"text": "y"}, "ambiguous", "这一句在当前内容里不止一处，不敢替你挑"),
        ("text.insert", {"chapter_id": "c1"}, {"text": 7}, "unrecognised", "这一条的 text 或 chapter_id 不是文本，形状不认识"),
        ("text.insert", {"chapter_id": 7}, {"text": "y"}, "missing", "这一条要改的章节（7）在当前作品里找不到"),
        ("plan.node.body", {"id": "no-node"}, {"description": "x"}, "missing", "这一条要改的计划节点（no-node）在当前作品里找不到"),
        ("plan.node.body", {"id": "n1"}, {}, "unrecognised", "这一条的 payload 里没有 description，形状不认识"),
        ("card.description", {"kind": "concept", "id": "k1"}, {}, "unrecognised", "这一条的 payload 里没有 description，形状不认识"),
    ]
    for index, (kind, target, payload, reason, detail) in enumerate(cases):
        assert isinstance(target, dict) and isinstance(payload, dict)
        thread = f"detail-{index}"
        append_item(package=seeded, thread_id=thread, round_id=thread, kind=kind,
                    target=target, payload=payload, rationale="r", base={})
        work = load_work(seeded)
        if kind == "text.replace":
            work["chapters"] = [{"id": "c1", "text": "甲甲"}]
        _merged, view = _merged_work(work, str(seeded), thread)
        item = view["skipped"][-1]
        assert (item["kind"], item["reason"], item["detail"]) == (kind, reason, detail)


def test_card_description_collision_never_modifies_either_card(seeded: Path) -> None:
    from backend.agent_tools import _merged_work

    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("INSERT INTO relation(id, a_id, b_id, type, directed, description) VALUES (?, ?, ?, ?, ?, ?)",
                     ("k1", "k1", "k5", "撞名", 1, "关系原文"))
        conn.commit()
    before = load_work(seeded)
    append_item(package=seeded, thread_id="collision", round_id="r", kind="card.description",
                target={"kind": "concept", "id": "k1"}, payload={"description": "不应写入"},
                rationale="r", base={})
    merged, view = _merged_work(before, str(seeded), "collision")
    assert merged["concepts"][0]["description"] == before["concepts"][0]["description"]
    assert next(item for item in merged["relations"] if item["id"] == "k1")["description"] == "关系原文"
    assert view["skipped"][0]["reason"] == "ambiguous"


def test_card_description_rechecks_kind_when_merging_pending_view(seeded: Path) -> None:
    item = append_item(package=seeded, thread_id="merge-kind", round_id="round", kind="card.description",
                       target={"kind": "concept", "id": "k1"}, payload={"description": "合并"},
                       rationale="r", base={})
    from backend.agent_tools import _merged_work
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE change_item SET target_json=? WHERE id=?", (json.dumps({"kind": "relation", "id": "k1"}), item["id"]))
        conn.commit()
    merged, view = _merged_work(load_work(seeded), str(seeded), "merge-kind")
    assert merged["concepts"][0]["description"] == load_work(seeded)["concepts"][0]["description"]
    assert view["skipped"][0]["reason"] == "unrecognised"


def test_card_description_rejects_unknown_kind_without_reading_relations(seeded: Path) -> None:
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE concept SET description=? WHERE id='k1'", ("概念描述",))
        conn.execute("UPDATE relation SET description=? WHERE id='k1'", ("关系描述",))
        conn.commit()
    try:
        propose_description_change(
            str(seeded), "t", "r", {"type": "concept", "kind": "材料卡", "id": "k1"},
            "新描述", "because", at="origin",
        )
    except (KeyError, TypeError, ValueError) as exc:
        error = str(exc)
        assert "target.kind" in error and "concept" in error and "材料卡" in error
        assert "概念描述" not in error and "关系描述" not in error
    else:
        pytest.fail("unknown target.kind must be rejected")
    assert list_items(seeded) == []


def test_id_only_targets_resolve_card_and_plan_node(seeded: Path) -> None:
    card = propose_description_change(str(seeded), "t", "r1", {"id": "k1"}, "新描述", "r", at="origin")
    plan = propose_description_change(str(seeded), "t", "r2", {"id": "n1"}, "新正文", "r")
    assert card["item"]["kind"] == "card.description"
    assert card["item"]["target"]["kind"] == "concept"
    assert plan["item"]["kind"] == "plan.node.body"


def test_card_description_allows_missing_kind(seeded: Path) -> None:
    result = propose_description_change(
        str(seeded), "t", "r", {"id": "k1"}, "新描述", "because", at="origin",
    )
    assert result["item"]["target"]["kind"] == "concept"


def test_base_json_is_captured_before_target_changes(seeded: Path) -> None:
    before = load_work(seeded)["chapters"][0]["text"]
    result = propose_text_change(
        str(seeded), "t", "r", "c1", "沈砚", "替换", "because",
    )
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c1'", ("作者后来改过",))
        conn.commit()
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["base"]["text"] == before


def test_adopting_variant_supersedes_only_pending_variants(seeded: Path) -> None:
    common = {"chapter_id": "c1", "anchor": "same"}
    first = append_item(seeded, thread_id="t", round_id="r1", kind="text.replace", target=common,
                        payload={"text": "one"}, rationale="r", base={"text": "base"})
    second = append_item(seeded, thread_id="t", round_id="r2", kind="text.replace", target=common,
                         payload={"text": "two"}, rationale="r", base={"text": "base"})
    third = append_item(seeded, thread_id="t", round_id="r3", kind="text.replace", target=common,
                        payload={"text": "three"}, rationale="r", base={"text": "base"})
    assert [item["variantIndex"] for item in list_items(seeded)] == [1, 2, 3]
    update_status(seeded, first["id"], "rejected")
    update_status(seeded, second["id"], "adopted")
    first_stored = get_item(seeded, first["id"])
    second_stored = get_item(seeded, second["id"])
    third_stored = get_item(seeded, third["id"])
    assert first_stored is not None and first_stored["status"] == "rejected"
    assert second_stored is not None and second_stored["status"] == "adopted"
    assert third_stored is not None and third_stored["status"] == "superseded"


@pytest.mark.parametrize(
    "application",
    [
        {"kind": "chapter", "chapterId": "c1", "before": "a", "after": "b", "contextBefore": "", "contextAfter": ""},
        {"kind": "node", "nodeId": "n1", "before": "a", "after": "b"},
        {"kind": "card", "cardKind": "concept", "cardId": "k1", "at": None, "hadOwnVersion": False, "before": None, "after": "b"},
        {"kind": "timePointEdit", "timeNodeId": "t1", "before": {"title": "a"}, "after": {"title": "b"}},
        {"kind": "cardExistence", "cardKind": "relation", "cardId": "rel1", "before": {"existsFrom": None}, "after": {"existsFrom": "t1"}},
        {"kind": "timePointAdd", "timeNodeId": "t9", "parentId": None, "afterId": "t1", "title": "x", "description": "y"},
        {"kind": "planNodeAdd", "planNodeId": "n9", "lineId": "l1", "parentId": None, "afterId": "n1", "title": "x", "body": "y"},
        {"kind": "relationAdd", "relationId": "r9", "aId": "k1", "bId": "k2", "type": "x", "value": "z", "directed": True, "description": "y"},
        {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1", "before": {"cardType": "", "description": ""}, "after": {"cardType": "人物关系", "description": "模板"}},
        {"kind": "timePointMove", "timeNodeId": "t1", "before": {"parentId": None, "siblings": ["t1"]}, "after": {"parentId": "t2", "siblings": ["t1"]}},
        {"kind": "planNodeMove", "planNodeId": "n1", "parentId": None, "before": {"siblings": ["n1", "n2"]}, "after": {"siblings": ["n2", "n1"]}},
        {"kind": "timePointRemove", "targetId": "t1", "tombstoneId": "stone"},
        {"kind": "planNodeRemove", "targetId": "n1", "tombstoneId": "stone"},
        {"kind": "relationRemove", "targetId": "rel1", "tombstoneId": "stone"},
    ],
)
def test_application_union_accepts_each_exact_kind_and_rejects_extra_or_bad_types(
    application: dict[str, object],
) -> None:
    assert change_set_module._validate_application(application) == application
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        change_set_module._validate_application({**application, "unexpected": True})
    broken = dict(application)
    string_key = next(
        key for key, value in application.items() if key != "kind" and isinstance(value, str)
    )
    broken[string_key] = 7
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        change_set_module._validate_application(broken)



def test_tool_application_binding_does_not_reject_collaboration_kinds(seeded: Path) -> None:
    cases = [
        ("time.point.add", {"kind": "timePointAdd", "timeNodeId": "t9", "parentId": None, "afterId": None, "title": "x", "description": "y"}),
        ("text.replace", {"kind": "chapter", "chapterId": "c1", "before": "a", "after": "b", "contextBefore": "", "contextAfter": ""}),
    ]
    for index, (kind, application) in enumerate(cases):
        item = append_item(seeded, thread_id="t", round_id=f"r{index}", kind=kind, target={}, payload={}, rationale="r", base={})
        result = update_status(seeded, item["id"], "adopted", application)
        assert result["status"] == "adopted"

def test_non_adopted_status_rejects_application(seeded: Path) -> None:
    item = append_item(
        seeded, thread_id="t", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={}, rationale="r", base={},
    )
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(
            seeded, item["id"], "rejected",
            {"kind": "chapter", "chapterId": "c1", "before": "a", "after": "b", "contextBefore": "", "contextAfter": ""},
        )


def test_revert_changes_only_the_selected_card_add_item(seeded: Path) -> None:
    from backend.change_set import append_item, revert_status
    first = append_item(seeded, thread_id="card-revert", round_id="r", kind="card.add", target={"kind": "concept", "id": "card-a"}, payload={"id": "card-a", "title": "甲", "type": "人物", "description": "", "exists_from": None, "exists_until": None}, rationale="r", base={})
    second = append_item(seeded, thread_id="card-revert", round_id="r", kind="card.add", target={"kind": "concept", "id": "card-b"}, payload={"id": "card-b", "title": "乙", "type": "地点", "description": "", "exists_from": None, "exists_until": None}, rationale="r", base={})
    application = {"kind": "cardAdd", "cardKind": "concept", "cardId": "card-a", "cardType": "人物", "title": "甲", "description": "", "existsFrom": None, "existsUntil": None, "afterId": None}
    update_status(seeded, first["id"], "adopted", application)
    revert_status(seeded, first["id"])
    first_item = get_item(seeded, first["id"])
    second_item = get_item(seeded, second["id"])
    assert first_item is not None and first_item["status"] == "pending"
    assert second_item is not None and second_item["status"] == "pending"


_CHAPTER_APPLICATION = {
    "kind": "chapter", "chapterId": "c1", "before": "old", "after": "new",
    "contextBefore": "", "contextAfter": "",
}


def test_revert_returns_the_item_to_pending_and_it_can_be_adopted_again(seeded: Path) -> None:
    # 作者 2026-09-23：「撤销后可以再应用，这个没关系的。」撤回 = 回到采纳之前：当前状态回
    # `pending`，`revertedAt` 留着当「撤回过」的记录；那份采纳记录（写进去的那一笔）清掉——
    # 作品已经改回去了，它不再描述任何活着的写入。
    from backend.change_set import revert_status
    item = append_item(
        seeded, thread_id="t", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={}, rationale="r", base={},
    )
    update_status(seeded, item["id"], "adopted", _CHAPTER_APPLICATION)
    client = TestClient(create_app(seeded))
    direct = client.patch(f"/change-items/{item['id']}/status", json={"status": "reverted"})
    assert direct.status_code == 422
    reverted = client.post(f"/change-items/{item['id']}/revert")
    assert reverted.status_code == 200
    body = reverted.json()
    assert body["status"] == "pending"
    assert body["application"] is None
    assert body["revertedAt"] is not None
    again = client.patch(
        f"/change-items/{item['id']}/status",
        json={"status": "adopted", "application": _CHAPTER_APPLICATION},
    )
    assert again.status_code == 200
    assert again.json()["status"] == "adopted"
    assert again.json()["application"] == _CHAPTER_APPLICATION
    # 再撤一次照样回待处理；没采纳着的再撤是 409 `not_adopted`，不是悄悄成功。
    revert_status(seeded, item["id"])
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"
    twice = client.post(f"/change-items/{item['id']}/revert")
    assert twice.status_code == 409
    assert twice.json()["error"] == "not_adopted"


def test_revert_returns_the_group_siblings_its_adoption_superseded(seeded: Path) -> None:
    from backend.change_set import revert_status
    chosen, sibling, dropped = (
        append_item(
            seeded, thread_id="t-group", round_id="r", kind="chapter",
            target={"chapterId": "c1"}, payload={"v": index}, rationale="r", base={},
        )
        for index in range(3)
    )
    assert chosen["variantGroup"] == sibling["variantGroup"] == dropped["variantGroup"]
    update_status(seeded, dropped["id"], "rejected")
    update_status(seeded, chosen["id"], "adopted", _CHAPTER_APPLICATION)
    superseded = get_item(seeded, sibling["id"])
    assert superseded is not None and superseded["status"] == "superseded"

    revert_status(seeded, chosen["id"])

    back = get_item(seeded, sibling["id"])
    assert back is not None and back["status"] == "pending", "被这一次采纳顶掉的同组那一条要一起回到待处理"
    still_rejected = get_item(seeded, dropped["id"])
    assert still_rejected is not None and still_rejected["status"] == "rejected", "作者自己放弃的不跟着复活"
    client = TestClient(create_app(seeded))
    assert client.patch(
        f"/change-items/{sibling['id']}/status",
        json={"status": "adopted", "application": _CHAPTER_APPLICATION},
    ).status_code == 200
    after = get_item(seeded, chosen["id"])
    assert after is not None and after["status"] == "superseded", "回到待处理的那一条照常会被同组新采纳的顶掉"


def test_revert_leaves_a_sibling_out_of_pending_while_another_adoption_still_holds_it(seeded: Path) -> None:
    from backend.change_set import derived_from_item, revert_status

    sibling = append_item(
        seeded, thread_id="t-held", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={"v": 0}, rationale="r", base={},
    )
    chosen = append_item(
        seeded, thread_id="t-held", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={"v": 1}, rationale="r", base={},
    )
    with derived_from_item(sibling["id"]):
        holder = append_item(
            seeded, thread_id="t-held", round_id="r", kind="chapter",
            target={"chapterId": "c2"}, payload={"v": 2}, rationale="r", base={},
        )
    update_status(seeded, holder["id"], "adopted", _CHAPTER_APPLICATION)
    update_status(seeded, chosen["id"], "adopted", _CHAPTER_APPLICATION)

    revert_status(seeded, chosen["id"])

    held = get_item(seeded, sibling["id"])
    # ~~superseded~~：holder 是它重新抽卡出来的那一版，作者 10-28 起采纳 holder 时它是自动拒绝（holder 是这一家的第 2 版）；撤销的是 chosen，不是 holder。
    assert held is not None and (held["status"], held["outcomeNote"]) == ("rejected", "选了版本 2，自动拒绝"), "它的另一版还采纳着，不能回到待处理"


def test_legacy_reverted_rows_stay_terminal(seeded: Path) -> None:
    # 改规矩之前撤回的那几条库里还是 `reverted`：不迁、不复活，PATCH 照旧 409。
    item = append_item(
        seeded, thread_id="t", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={}, rationale="r", base={},
    )
    update_status(seeded, item["id"], "adopted", _CHAPTER_APPLICATION)
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE change_item SET status='reverted' WHERE id=?", (item["id"],))
        conn.commit()
    from backend.change_set import revert_status
    with pytest.raises(RuntimeError, match="already_reverted"):
        revert_status(seeded, item["id"])
    with pytest.raises(RuntimeError, match="already_reverted"):
        update_status(seeded, item["id"], "pending")
    with pytest.raises(RuntimeError, match="already_reverted"):
        update_status(seeded, item["id"], "adopted", _CHAPTER_APPLICATION)
    client = TestClient(create_app(seeded))
    response = client.patch(
        f"/change-items/{item['id']}/status", json={"status": "pending"}
    )
    assert response.status_code == 409
    assert response.json()["error"] == "already_reverted"


def _status_of(package: Path, item_id: str) -> str:
    stored = get_item(package, item_id)
    assert stored is not None
    return str(stored["status"])


def _package_bytes(package: Path) -> dict[str, bytes]:
    """作品那几份文件（协作库之外）逐字节。撤回一次拒绝不该碰它们。"""
    return {
        path.name: path.read_bytes()
        for path in sorted(package.iterdir())
        if path.is_file() and not path.name.startswith("collab.")
    }


def test_revert_of_a_rejection_returns_it_to_pending_and_leaves_the_work_alone(seeded: Path) -> None:
    # 作者 10-11 问「那撤销按钮是干什么的」：已拒绝的也能撤回，回到待处理，之后同已应用撤回一样能再应用 / 放弃。
    # 拒绝从来不碰作品，也没有采纳记录要撤：作品逐字节不变，`revertedAt` 照记；那句放弃理由跟着这次拒绝一起撤掉
    # （它不分状态喂给下一轮当「作者理由」，再采纳时卡上会写成「你写的」）。
    item = append_item(
        seeded, thread_id="t-unreject", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={}, rationale="r", base={},
    )
    client = TestClient(create_app(seeded))
    assert client.patch(
        f"/change-items/{item['id']}/status", json={"status": "rejected", "outcomeNote": "太直白了"},
    ).status_code == 200
    # 先读修订号、再拍字节：读作品那一下自己会动 WAL 文件，拍完之后到比完之前不许再读。
    revision_before, work_before = _work_revision(seeded)
    before = _package_bytes(seeded)

    reverted = client.post(f"/change-items/{item['id']}/revert")

    assert reverted.status_code == 200, reverted.text
    body = reverted.json()
    assert body["status"] == "pending"
    assert body["application"] is None
    assert body["revertedAt"] is not None
    assert body["outcomeNote"] is None
    assert _package_bytes(seeded) == before
    assert _work_revision(seeded) == (revision_before, work_before)
    # 回到待处理之后就是一条普通的待处理：能再应用，也能再放弃。
    again = client.patch(
        f"/change-items/{item['id']}/status",
        json={"status": "adopted", "application": _CHAPTER_APPLICATION},
    )
    assert again.status_code == 200
    assert again.json()["status"] == "adopted"
    assert again.json()["outcomeNote"] is None


def test_revert_of_a_rejection_leaves_the_group_alone(seeded: Path) -> None:
    # 拒绝不顶掉同组别的版（`update_status` 只在采纳时顶），所以撤回拒绝不用恢复同组：同组那几条一条不动。
    rejected, sibling, other = (
        append_item(
            seeded, thread_id="t-unreject-group", round_id="r", kind="chapter",
            target={"chapterId": "c1"}, payload={"v": index}, rationale="r", base={},
        )
        for index in range(3)
    )
    update_status(seeded, other["id"], "rejected")
    update_status(seeded, rejected["id"], "rejected")
    assert _status_of(seeded, sibling["id"]) == "pending"

    change_set_module.revert_status(seeded, rejected["id"])

    assert _status_of(seeded, rejected["id"]) == "pending"
    assert _status_of(seeded, sibling["id"]) == "pending"
    assert _status_of(seeded, other["id"]) == "rejected", "同组另一条作者自己放弃的不跟着回来"


def test_revert_of_a_rejection_while_another_version_is_adopted_lands_superseded(seeded: Path) -> None:
    # 拒绝了 A、后来采纳了从 A 改出来的 B：此刻撤回 A 的拒绝，回到「没拒绝过」的样子就是被 B 顶掉，不是和 B 并排的第二条待处理。
    from backend.change_set import derived_from_item
    first = append_item(
        seeded, thread_id="t-unreject-held", round_id="r", kind="chapter",
        target={"chapterId": "c1"}, payload={"v": 0}, rationale="r", base={},
    )
    with derived_from_item(first["id"]):
        second = append_item(
            seeded, thread_id="t-unreject-held", round_id="r2", kind="chapter",
            target={"chapterId": "c1"}, payload={"v": 1}, rationale="r", base={},
        )
    update_status(seeded, first["id"], "rejected")
    update_status(seeded, second["id"], "adopted", _CHAPTER_APPLICATION)

    back = change_set_module.revert_status(seeded, first["id"])

    assert back["status"] == "superseded"
    assert _status_of(seeded, second["id"]) == "adopted"


def test_payload_edit_sets_author_flag_but_status_change_does_not(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="card.description",
                       target={"kind": "concept", "id": "k1"}, payload={"description": "x"},
                       rationale="r", base={"description": "old"})
    initial = get_item(seeded, item["id"])
    assert initial is not None and initial["editedByAuthor"] is False
    # 先改后拒：10-15 起只有待处理的能改（已拒的改了是 409 not_pending，见 test_edit_proposal_payload）。
    update_payload(seeded, item["id"], {"description": "author"})
    edited = get_item(seeded, item["id"])
    assert edited is not None and edited["editedByAuthor"] is True
    assert edited["payload"] == {"description": "author"}
    untouched = append_item(seeded, thread_id="t", round_id="r2", kind="card.description",
                            target={"kind": "concept", "id": "k2"}, payload={"description": "y"},
                            rationale="r", base={"description": "old"})
    update_status(seeded, untouched["id"], "rejected")
    after_status = get_item(seeded, untouched["id"])
    assert after_status is not None and after_status["editedByAuthor"] is False


def test_variant_group_crosses_change_sets_but_changes_with_target(seeded: Path) -> None:
    target = {"chapter_id": "c1", "anchor": "same"}
    first = append_item(seeded, thread_id="t", round_id="r1", kind="text.replace", target=target,
                        payload={"text": "one"}, rationale="r", base={})
    second = append_item(seeded, thread_id="t", round_id="r2", kind="text.replace", target=target,
                         payload={"text": "two"}, rationale="r", base={})
    other = append_item(seeded, thread_id="t", round_id="r3", kind="text.replace",
                        target={"chapter_id": "c1", "anchor": "other"}, payload={"text": "x"},
                        rationale="r", base={})
    assert first["variantGroup"] == second["variantGroup"]
    assert [first["variantIndex"], second["variantIndex"]] == [1, 2]
    assert other["variantGroup"] != first["variantGroup"]


def _append_beat_variant(
    seeded: Path, *, round_id: str, kind: str, beat_id: str, payload: dict[str, Any],
) -> dict[str, Any]:
    return append_item(
        seeded,
        thread_id="beat-variant-groups",
        round_id=round_id,
        kind=kind,
        target={"beatId": beat_id},
        payload=payload,
        rationale="r",
        base={},
    )


@pytest.mark.parametrize(
    "kind,first_payload,second_payload",
    [
        pytest.param(
            "beat.move",
            {"beatId": "b1", "chapterId": "c1", "afterId": "b2"},
            {"beatId": "b3", "chapterId": "c1", "afterId": "b2"},
            id="move",
        ),
        pytest.param(
            "beat.range",
            {"beatId": "b1", "rangeStart": 0, "rangeEnd": 1},
            {"beatId": "b3", "rangeStart": 2, "rangeEnd": 3},
            id="range",
        ),
    ],
)
def test_beat_variant_groups_change_with_beat(
    seeded: Path,
    kind: str,
    first_payload: dict[str, Any],
    second_payload: dict[str, Any],
) -> None:
    first = _append_beat_variant(
        seeded, round_id="first", kind=kind, beat_id="b1", payload=first_payload,
    )
    second = _append_beat_variant(
        seeded, round_id="second", kind=kind, beat_id="b3", payload=second_payload,
    )
    assert first["variantGroup"] != second["variantGroup"]

    update_status(seeded, first["id"], "adopted")

    stored = get_item(seeded, second["id"])
    assert stored is not None and stored["status"] == "pending"


def test_beat_move_variants_for_same_beat_share_group(seeded: Path) -> None:
    first = _append_beat_variant(
        seeded,
        round_id="first",
        kind="beat.move",
        beat_id="b1",
        payload={"beatId": "b1", "chapterId": "c1", "afterId": None},
    )
    second = _append_beat_variant(
        seeded,
        round_id="second",
        kind="beat.move",
        beat_id="b1",
        payload={"beatId": "b1", "chapterId": "c1", "afterId": "b2"},
    )
    assert first["variantGroup"] == second["variantGroup"]

    update_status(seeded, first["id"], "adopted")

    stored = get_item(seeded, second["id"])
    assert stored is not None and stored["status"] == "superseded"


def test_change_items_route_lists_all_statuses_across_threads(seeded: Path) -> None:
    items = []
    for thread_id, statuses in (("thread-a", ("pending", "adopted")), ("thread-b", ("pending", "rejected", "superseded"))):
        for index, status in enumerate(statuses):
            item = append_item(
                seeded, thread_id=thread_id, round_id=f"round-{thread_id}-{index}",
                kind="text.replace", target={"chapter_id": "c1", "anchor": f"{thread_id}-{index}"},
                payload={"text": status}, rationale="why", base={"text": "x"},
            )
            if status != "pending":
                update_status(seeded, item["id"], status)
            items.append(item["id"])
    client = TestClient(create_app(seeded))
    response = client.get("/change-items", params={"status": "pending"})
    assert response.status_code == 200
    assert {item["id"] for item in response.json()} == {items[0], items[2]}
    assert {item["setId"] for item in response.json()} == {"round-thread-a-0", "round-thread-b-0"}
    assert {item["id"] for item in client.get("/change-items").json()} == set(items)
    assert client.get("/change-items", params={"status": "bogus"}).status_code == 422
    assert client.get(f"/change-items/{items[0]}").json()["id"] == items[0]


# ~~"chapter.rename"~~：10-16 起作者能改新章名那一格（`PAYLOAD_EDITABLE_ONLY`，测试在 `test_edit_proposal_payload.py`）。
STRUCTURE_PROPOSAL_KINDS_EXPECTED = frozenset(
    {
        "chapter.move",
        "chapter.add",
        "chapter.remove",
        "chapter.split",
        "chapter.merge",
        "beat.add",
        "beat.remove",
        "beat.move",
        "beat.range",
        "beat.split",
        "beat.merge",
    }
)


def test_structure_proposal_kinds_are_exactly_eleven() -> None:
    assert STRUCTURE_PROPOSAL_KINDS == STRUCTURE_PROPOSAL_KINDS_EXPECTED
    assert len(STRUCTURE_PROPOSAL_KINDS) == 11


@pytest.mark.parametrize("kind", sorted(STRUCTURE_PROPOSAL_KINDS_EXPECTED))
def test_structure_proposal_payload_is_not_editable(seeded: Path, kind: str) -> None:
    original_payload = {"original": "payload"}
    item = append_item(
        seeded,
        thread_id="t",
        round_id=f"r-{kind}",
        kind=kind,
        target={},
        payload=original_payload,
        rationale="why",
        base={},
    )
    client = TestClient(create_app(seeded))

    response = client.patch(
        f"/change-items/{item['id']}/payload",
        json={"payload": {"edited": "payload"}},
    )

    assert response.status_code == 422
    assert response.json() == {
        "error": "payload_not_editable",
        "detail": kind,
    }
    stored = get_item(seeded, item["id"])
    assert stored is not None
    assert stored["payload"] == original_payload
    assert stored["editedByAuthor"] is False


def test_change_set_routes_have_minimal_shapes(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="text.replace",
                       target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
                       rationale="why", base={"text": "x"})
    client = TestClient(create_app(seeded))
    assert client.get("/change-sets", params={"threadId": "t"}).status_code == 200
    assert client.get("/change-sets/r/items").json()[0]["id"] == item["id"]
    assert client.get(f"/change-items/{item['id']}").json()["id"] == item["id"]
    assert client.patch(f"/change-items/{item['id']}/payload", json={"payload": {"text": "z"}}).status_code == 200
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "rejected"}).status_code == 200
    assert client.get(f"/change-items/{item['id']}").json()["status"] == "rejected"

@pytest.mark.parametrize("application, expected", [
    ({"kind":"writingRuleAdd","ruleId":"r1","text":"少写心理独白"}, 200),
    ({"kind":"writingRuleAdd","ruleId":"r2","text":"少写心理独白"}, 422),
    ({"kind":"writingRuleAdd","ruleId":"r1","text":"另一句话"}, 422),
    ({"kind":"writingRuleAdd","ruleId":"r1","text":"  少写心理独白  "}, 200),
])
def test_writing_rule_application_must_match_proposal(seeded: Path, application: dict[str, Any], expected: int) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="writing.rule.add", target={}, payload={"ruleId":"r1","text":"少写心理独白"}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":application})
    assert response.status_code == expected
    if expected == 422:
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending"

@pytest.mark.parametrize("application, expected", [
    ({"kind":"materialAdd","materialId":"m-new","title":"标题","body":"正文","useWhen":"提示","afterId":None}, 200),
    ({"kind":"materialAdd","materialId":"other","title":"标题","body":"正文","useWhen":"提示","afterId":None}, 422),
    ({"kind":"materialAdd","materialId":"m-new","title":"别的","body":"正文","useWhen":"提示","afterId":None}, 422),
])
def test_material_add_application_must_match_proposal(seeded: Path, application: dict[str, Any], expected: int) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="material.add", target={}, payload={"materialId":"m-new","title":"标题","body":"正文","useWhen":"提示","afterId":None}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":application})
    assert response.status_code == expected
    if expected == 422:
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending"

@pytest.mark.parametrize("application, expected", [
    ({"kind":"materialEdit","materialId":"m1","before":{"body":"旧"},"after":{"body":"新"}}, 200),
    ({"kind":"materialEdit","materialId":"other","before":{"body":"旧"},"after":{"body":"新"}}, 422),
    ({"kind":"materialEdit","materialId":"m1","before":{"body":"旧"},"after":{"body":"别的"}}, 422),
])
def test_material_edit_application_must_match_proposal(seeded: Path, application: dict[str, Any], expected: int) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="material.edit", target={}, payload={"materialId":"m1","after":{"body":"新"}}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":application})
    assert response.status_code == expected
    if expected == 422:
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending"

def test_adoption_matches_the_payload_the_author_edited(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="writing.rule.add", target={}, payload={"ruleId":"r1","text":"原句"}, rationale="r", base={})
    update_payload(seeded, item["id"], {"ruleId":"r1","text":"改过的句子"})
    client = TestClient(create_app(seeded))
    assert client.patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":{"kind":"writingRuleAdd","ruleId":"r1","text":"原句"}}).status_code == 422
    assert client.patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":{"kind":"writingRuleAdd","ruleId":"r1","text":"改过的句子"}}).status_code == 200

@pytest.mark.parametrize("kind, application", [
    ("materialAdd", {"kind":"writingRuleAdd","ruleId":"r1","text":"x"}),
    ("writing.rule.add", {"kind":"materialEdit","materialId":"m1","before":{"body":"旧"},"after":{"body":"新"}}),
])
def test_tool_application_on_the_wrong_proposal_kind_is_rejected(seeded: Path, kind: str, application: dict[str, Any]) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind=kind, target={}, payload={}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status":"adopted","application":application})
    assert response.status_code == 422

@pytest.mark.parametrize(
    ("kind", "payload", "application"),
    [
        ("chapter.rename", {"chapterId": "c1", "title": "新章名"}, {"kind": "chapterRename", "chapterId": "c1", "before": {}, "after": {"title": "新章名"}}),
        ("chapter.rename", {"chapterId": "c1", "title": "新章名"}, {"kind": "chapterRename", "chapterId": "c1", "before": {"title": 7}, "after": {"title": "新章名"}}),
        ("chapter.move", {"chapterId": "c1", "volumeId": "v1", "afterId": None}, {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1"}, "after": {"volumeId": "v1", "siblings": ["c1", "c2"]}}),
        ("chapter.move", {"chapterId": "c1", "volumeId": "v1", "afterId": None}, {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1", "siblings": ["c2"]}, "after": {"volumeId": "v1", "siblings": ["c1", "c2"]}}),
        ("chapter.move", {"chapterId": "c1", "volumeId": "v1", "afterId": None}, {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1", "siblings": ["c1", "c1"]}, "after": {"volumeId": "v1", "siblings": ["c1", "c2"]}}),
        ("chapter.move", {"chapterId": "c1", "volumeId": "v1", "afterId": None}, {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": 7, "siblings": ["c1"]}, "after": {"volumeId": "v1", "siblings": ["c1", "c2"]}}),
    ],
)
def test_chapter_applications_reject_one_shape_error_and_remain_pending(
    seeded: Path, kind: str, payload: dict[str, Any], application: dict[str, Any],
) -> None:
    item = append_item(seeded, thread_id="chapter-shapes", round_id="round", kind=kind,
        target={"chapterId": "c1"}, payload=payload, rationale="r", base={})
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, item["id"], "adopted", application)
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


@pytest.mark.parametrize(
    ("kind", "payload", "application"),
    [
        ("chapter.rename", {"chapterId": "c1", "title": "新章名"}, {"kind": "chapterRename", "chapterId": "c1", "before": {"title": "旧章名"}, "after": {"title": "新章名"}}),
        ("chapter.move", {"chapterId": "c1", "volumeId": "v1", "afterId": None}, {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1", "siblings": ["c1"]}, "after": {"volumeId": "v1", "siblings": ["c1", "c2"]}}),
    ],
)
def test_chapter_applications_valid_shape_is_adopted(seeded: Path, kind: str, payload: dict[str, Any], application: dict[str, Any]) -> None:
    item = append_item(seeded, thread_id="chapter-valid", round_id="round", kind=kind,
        target={"chapterId": "c1"}, payload=payload, rationale="r", base={})
    assert update_status(seeded, item["id"], "adopted", application)["status"] == "adopted"


def test_chapter_move_application_chapter_id_mismatch_is_bad_application(seeded: Path) -> None:
    application = {
        "kind": "chapterMove", "chapterId": "c2",
        "before": {"volumeId": "v1", "siblings": ["c1", "c2"]},
        "after": {"volumeId": "v1", "siblings": ["c1", "c2"]},
    }
    item = append_item(
        seeded, thread_id="chapter-bind", round_id="round", kind="chapter.move",
        target={"chapterId": "c1"}, payload={"chapterId": "c1", "volumeId": "v1", "afterId": None},
        rationale="r", base={},
    )
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, item["id"], "adopted", application)
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


def test_application_to_proposal_kind_chapter_pairs(seeded: Path) -> None:
    valid = {"kind": "chapterRename", "chapterId": "c1", "before": {"title": "旧"}, "after": {"title": "新章名"}}
    item = append_item(seeded, thread_id="kind", round_id="r1", kind="chapter.rename", target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "新章名"}, rationale="r", base={})
    assert update_status(seeded, item["id"], "adopted", valid)["status"] == "adopted"
    other = append_item(seeded, thread_id="kind", round_id="r2", kind="chapter.move", target={"chapterId": "c1"}, payload={"chapterId": "c1", "volumeId": "v1", "afterId": None}, rationale="r", base={})
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, other["id"], "adopted", valid)


def test_chapter_kinds_group_by_chapter(seeded: Path) -> None:
    one = append_item(seeded, thread_id="g", round_id="1", kind="chapter.rename", target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "a"}, rationale="r", base={})
    two = append_item(seeded, thread_id="g", round_id="2", kind="chapter.rename", target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "b"}, rationale="r", base={})
    three = append_item(seeded, thread_id="g", round_id="3", kind="chapter.rename", target={"chapterId": "c2"}, payload={"chapterId": "c2", "title": "c"}, rationale="r", base={})
    assert one["variantGroup"] == two["variantGroup"]
    assert one["variantGroup"] != three["variantGroup"]


def test_chapter_rename_adoption_binds_title(seeded: Path) -> None:
    item = append_item(seeded, thread_id="rename-bind", round_id="r", kind="chapter.rename",
        target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "新章名"}, rationale="r", base={})
    application = {"kind": "chapterRename", "chapterId": "c1", "before": {"title": "旧章名"}, "after": {"title": "别的名"}}
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, item["id"], "adopted", application)
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


@pytest.mark.parametrize(
    ("after_id", "siblings"),
    [("c2", ["c1", "c2"]), (None, ["c2", "c1"])],
)
def test_chapter_move_adoption_binds_placement(seeded: Path, after_id: str | None, siblings: list[str]) -> None:
    payload = {"chapterId": "c1", "volumeId": "v1", "afterId": after_id}
    item = append_item(seeded, thread_id="move-bind", round_id=str(after_id), kind="chapter.move",
        target={"chapterId": "c1"}, payload=payload, rationale="r", base={})
    application = {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1", "siblings": ["c2", "c1"]}, "after": {"volumeId": "v1", "siblings": siblings}}
    with pytest.raises(change_set_module.ChangeApplicationError, match="bad_application"):
        update_status(seeded, item["id"], "adopted", application)
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


def test_t5_chapter_rename_dotted_proposal_adopts_with_camel_application(seeded: Path) -> None:
    from backend.agent_tools import propose_chapter_rename
    result = propose_chapter_rename(str(seeded), "t5", "r1", "c1", "跨层新章", "r")
    item = result["item"]
    client = TestClient(create_app(seeded))
    assert client.patch("/chapters/c1", json={"title": item["payload"]["title"]}).status_code == 200
    application = {"kind": "chapterRename", "chapterId": "c1", "before": {"title": item["base"]["title"]}, "after": {"title": item["payload"]["title"]}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200
    assert response.json()["application"] == application


def test_t5_chapter_rename_application_on_wrong_proposal_kind_is_rejected(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t5", round_id="r", kind="chapter.move", target={"chapterId": "c1"}, payload={"chapterId": "c1", "volumeId": "v1", "afterId": None}, rationale="r", base={})
    application = {"kind": "chapterRename", "chapterId": "c1", "before": {"title": "旧"}, "after": {"title": "新"}}
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 422
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


@pytest.mark.parametrize(("volume_id", "after_id"), [("v1", "c2"), ("v2", None)])
def test_t5_chapter_move_dotted_proposal_adopts_with_camel_application(seeded: Path, volume_id: str, after_id: str | None) -> None:
    from backend.agent_tools import propose_chapter_move
    result = propose_chapter_move(str(seeded), "t5", f"r-{volume_id}", "c1", volume_id, after_id, "r")
    item = result["item"]
    work = load_work(seeded)
    siblings = [c["id"] for c in work["chapters"] if c.get("volumeId") == volume_id and c["id"] != "c1"]
    index = 0 if after_id is None else siblings.index(after_id) + 1
    ordered = [*siblings[:index], "c1", *siblings[index:]]
    client = TestClient(create_app(seeded))
    assert client.put("/chapters/c1/location", json={"volumeId": volume_id, "orderedSiblingIds": ordered}).status_code == 200
    application = {"kind": "chapterMove", "chapterId": "c1", "before": item["base"], "after": {"volumeId": volume_id, "siblings": ordered}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200
    assert response.json()["application"] == application


def test_t5_chapter_move_application_on_wrong_proposal_kind_is_rejected(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t5", round_id="r", kind="chapter.rename", target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "新"}, rationale="r", base={})
    application = {"kind": "chapterMove", "chapterId": "c1", "before": {"volumeId": "v1", "siblings": ["c1"]}, "after": {"volumeId": "v1", "siblings": ["c1"]}}
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 422
    row = get_item(seeded, item["id"])
    assert row is not None
    assert row["status"] == "pending"


@pytest.mark.parametrize(("kind", "application"), [
    ("text.replace", {"kind": "chapter", "chapterId": "c1", "before": "旧", "after": "新", "contextBefore": "", "contextAfter": ""}),
    ("text.insert", {"kind": "chapter", "chapterId": "c1", "before": "", "after": "插入", "contextBefore": "", "contextAfter": ""}),
    ("plan.node.body", {"kind": "node", "nodeId": "n1", "before": "旧", "after": "新"}),
    ("card.description", {"kind": "card", "cardKind": "concept", "cardId": "k1", "at": None, "hadOwnVersion": False, "before": None, "after": "新描述"}),
    ("card.existence", {"kind": "cardExistence", "cardKind": "concept", "cardId": "k1", "before": {"existsFrom": None}, "after": {"existsFrom": "t1"}}),
    ("time.point.add", {"kind": "timePointAdd", "timeNodeId": "t-new", "parentId": None, "afterId": None, "title": "新时刻", "description": ""}),
    ("time.point.rename", {"kind": "timePointEdit", "timeNodeId": "t1", "before": {"title": "旧"}, "after": {"title": "新"}}),
    ("time.point.move", {"kind": "timePointMove", "timeNodeId": "t1", "before": {"siblings": ["t1", "t2"], "parentId": None}, "after": {"siblings": ["t2", "t1"], "parentId": None}}),
    ("plan.node.add", {"kind": "planNodeAdd", "planNodeId": "n-new", "lineId": "l1", "parentId": None, "afterId": None, "title": "新节点", "body": ""}),
    ("plan.node.move", {"kind": "planNodeMove", "planNodeId": "n1", "parentId": None, "before": {"siblings": ["n1", "n2"]}, "after": {"siblings": ["n2", "n1"]}}),
    ("relation.add", {"kind": "relationAdd", "relationId": "r-new", "aId": "k1", "bId": "k2", "type": "", "value": "师徒", "directed": True, "description": ""}),
    ("writing.rule.add", {"kind": "writingRuleAdd", "ruleId": "r1", "text": "守则"}),
    ("material.edit", {"kind": "materialEdit", "materialId": "m1", "before": {"body": "旧"}, "after": {"body": "新"}}),
    ("material.add", {"kind": "materialAdd", "materialId": "m-new", "title": "标题", "body": "正文", "useWhen": "提示", "afterId": None}),
])
def test_collab_and_t6_kinds_still_adopt(seeded: Path, kind: str, application: dict[str, Any]) -> None:
    payload = application.copy()
    if kind == "writing.rule.add":
        payload = {"ruleId": application["ruleId"], "text": application["text"]}
    elif kind == "material.edit":
        payload = {"materialId": application["materialId"], "after": application["after"]}
    elif kind == "plan.node.add":
        # The shape `propose_plan_node_add` has written since the tool landed:
        # adoption now compares every field strictly, so a copy of the
        # application (camelCase, no `id`) is no longer a stand-in for it.
        payload = {"id": application["planNodeId"], "title": application["title"], "body": application["body"]}
    target = {"line_id": "l1", "parent_id": None, "after_id": None} if kind == "plan.node.add" else {}
    item = append_item(seeded, thread_id="cross", round_id=kind, kind=kind, target=target, payload=payload, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200

@pytest.mark.parametrize(("kind", "path", "target_id"), [
    ("timePointRemove", "/time-nodes/sf2", "sf2"),
    ("planNodeRemove", "/plan-nodes/n1", "n1"),
    ("relationRemove", "/relations/rel1", "rel1"),
])
def test_collab_delete_kinds_adopt_with_real_tombstone(
    seeded: Path, kind: str, path: str, target_id: str,
) -> None:
    client = TestClient(create_app(seeded))
    deleted = client.delete(f"{path}?tombstone=1")
    assert deleted.status_code == 200
    tombstone_id = deleted.json().get("tombstoneId")
    assert tombstone_id

    item = append_item(
        seeded, thread_id="cross-delete", round_id=kind, kind={
            "timePointRemove": "time.point.remove",
            "planNodeRemove": "plan.node.remove",
            "relationRemove": "relation.remove",
        }[kind], target={"id": target_id}, payload={}, rationale="r", base={},
    )
    application = {"kind": kind, "targetId": target_id, "tombstoneId": tombstone_id}
    response = client.patch(
        f"/change-items/{item['id']}/status",
        json={"status": "adopted", "application": application},
    )
    assert response.status_code == 200


def _beat_proposal_application(seeded: Path, kind: str) -> tuple[dict[str, Any], dict[str, Any]]:
    payload: dict[str, Any]
    if kind == "beatMove":
        payload = {"beatId": "b1", "chapterId": "c1", "afterId": "b2"}
        application = {"kind": kind, "beatId": "b1", "chapterId": "c1", "before": {"siblings": ["b1", "b2", "b3"]}, "after": {"siblings": ["b2", "b1", "b3"]}}
        proposal = "beat.move"
    else:
        payload = {"beatId": "b1", "rangeStart": 4, "rangeEnd": 7}
        application = {"kind": kind, "beatId": "b1", "before": {"rangeStart": None, "rangeEnd": None}, "after": {"rangeStart": 4, "rangeEnd": 7}}
        proposal = "beat.range"
    item = append_item(seeded, thread_id="t5-3", round_id=kind, kind=proposal, target={"beatId": "b1"}, payload=payload, rationale="r", base={})
    return item, application


def _assert_beat_application_rejected(seeded: Path, item: dict[str, Any], application: dict[str, Any]) -> None:
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 422, response.json()
    assert "bad_application" in response.text
    assert "is not in list" not in response.json().get("detail", "")
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


@pytest.mark.parametrize("after_id,bad_order", [("b2", ["b2", "b3", "b1"]), (None, ["b2", "b1", "b3"])])
def test_beat_move_adoption_binds_placement(seeded: Path, after_id: str | None, bad_order: list[str]) -> None:
    payload = {"beatId": "b1", "chapterId": "c1", "afterId": after_id}
    item = append_item(seeded, thread_id="t5-3", round_id="move", kind="beat.move", target={"beatId": "b1"}, payload=payload, rationale="r", base={})
    application = {"kind": "beatMove", "beatId": "b1", "chapterId": "c1", "before": {"siblings": ["b1", "b2", "b3"]}, "after": {"siblings": bad_order}}
    _assert_beat_application_rejected(seeded, item, application)


def test_beat_range_adoption_binds_both_ends(seeded: Path) -> None:
    item, application = _beat_proposal_application(seeded, "beatRange")
    application["after"]["rangeEnd"] = 8
    _assert_beat_application_rejected(seeded, item, application)


@pytest.mark.parametrize("side,bad_shape", [
    pytest.param("before", {"siblings": ["b1", "b2", "b3"], "extra": 0}, id="before-extra-key"),
    pytest.param("after", {}, id="after-missing-siblings"),
    pytest.param("after", {"siblings": ["b2", "b1", 3]}, id="after-non-string-id"),
    pytest.param("after", {"siblings": ["b2", "b1", "b3", "b3"]}, id="after-duplicate-id"),
    pytest.param("after", {"siblings": ["b2", "b3"]}, id="after-missing-beat-id"),
])
def test_beat_move_application_shape(seeded: Path, side: str, bad_shape: dict[str, Any]) -> None:
    item, application = _beat_proposal_application(seeded, "beatMove")
    # 保持 b1 紧跟 b2；只破坏形状，不让落点绑定代替形状守卫拒绝请求。
    application[side] = bad_shape
    _assert_beat_application_rejected(seeded, item, application)


def test_beat_range_application_shape(seeded: Path) -> None:
    item, application = _beat_proposal_application(seeded, "beatRange")
    application["before"]["extra"] = 0
    _assert_beat_application_rejected(seeded, item, application)


@pytest.mark.parametrize("kind", ["beatMove", "beatRange"])
def test_t5_beat_application_on_wrong_proposal_kind_is_rejected(seeded: Path, kind: str) -> None:
    _, application = _beat_proposal_application(seeded, kind)
    payload = {"beatId": "b1", "chapterId": "c1", "afterId": "b2", "rangeStart": 4, "rangeEnd": 7}
    item = append_item(seeded, thread_id="wrong", round_id=kind, kind="beat.range" if kind == "beatMove" else "beat.move", target={"beatId": "b1"}, payload=payload, rationale="r", base={})
    _assert_beat_application_rejected(seeded, item, application)


def test_t5_beat_move_dotted_proposal_adopts_with_camel_application(seeded: Path) -> None:
    from backend.agent_tools import propose_beat_move
    client = TestClient(create_app(seeded))
    new_id = "01J00000000000000000000009"
    assert client.post("/chapters/c1/beats", json={"id": new_id, "position": 1, "title": "下一拍"}).status_code == 200
    before = next(c for c in load_work(seeded)["chapters"] if c["id"] == "c1")
    order = [b["id"] for b in before["beats"]]
    # move 只收没定范围的节拍：挪 b2（没范围）到 b1 后面，b1 有范围挪不动。
    item = propose_beat_move(str(seeded), "t5-3", "move", "b2", "b1", "r")["item"]
    assert item["kind"] == "beat.move"
    assert item["base"] == {"chapterId": "c1", "siblings": order}
    after = [x for x in order if x != "b2"]
    after.insert(after.index("b1") + 1, "b2")
    response = client.put("/chapters/c1/beats/order", json={"beatIds": after})
    assert response.status_code == 200, response.json()
    chapter = next(c for c in load_work(seeded)["chapters"] if c["id"] == "c1")
    assert [b["id"] for b in chapter["beats"]] == after
    application = {"kind": "beatMove", "beatId": "b2", "chapterId": "c1", "before": {"siblings": order}, "after": {"siblings": after}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200, response.json()
    assert response.json()["application"] == application


def test_t5_beat_range_dotted_proposal_adopts_with_camel_application(seeded: Path) -> None:
    from backend.agent_tools import propose_beat_range
    from backend.manuscript import save_chapter_text
    save_chapter_text(str(seeded), "c1", "甲段一\n乙段二\n丙段三")
    client = TestClient(create_app(seeded))
    assert client.patch("/beats/b1", json={"range": None}).status_code == 200
    item = propose_beat_range(str(seeded), "t5-3", "range", "b1", "乙段二", "r")["item"]
    assert item["kind"] == "beat.range"
    assert item["base"] == {"chapterId": "c1", "rangeStart": None, "rangeEnd": None}
    response = client.patch("/beats/b1", json={"range": {"start": 4, "end": 7}})
    assert response.status_code == 200, response.json()
    chapter = next(c for c in load_work(seeded)["chapters"] if c["id"] == "c1")
    assert chapter["beats"][0]["range"] == {"start": 4, "end": 7}
    application = {"kind": "beatRange", "beatId": "b1", "before": {"rangeStart": None, "rangeEnd": None}, "after": {"rangeStart": 4, "rangeEnd": 7}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200, response.json()
    assert response.json()["application"] == application

# T5-5b-3: structure-bearing applications for chapter/beat split.
def _chapter_split_structure(*, after: bool) -> dict[str, Any]:
    chapters = [{"id": "c1", "volumeId": "v1", "position": 0, "title": "一章", "text": "甲乙", "outline": "", "timePointId": None}]
    siblings = ["c1"]
    if after:
        chapters.append({"id": "c-new", "volumeId": "v1", "position": 1, "title": "二章", "text": "", "outline": "", "timePointId": None})
        siblings.append("c-new")
    return {"volumeId": "v1", "siblings": siblings, "chapters": chapters, "beats": [], "textRefs": []}


def _beat_split_structure(*, after: bool) -> dict[str, Any]:
    beats = [{"id": "b1", "chapterId": "c1", "position": 0, "title": "一拍", "rangeStart": 0, "rangeEnd": 2, "color": "#123456", "tailFollowing": False}]
    if after:
        beats.append({"id": "b-new", "chapterId": "c1", "position": 1, "title": "二拍", "rangeStart": 2, "rangeEnd": 4, "color": "#123456", "tailFollowing": False})
    return {"chapterId": "c1", "beats": beats, "textRefs": []}


def _chapter_split_application() -> dict[str, Any]:
    return {"kind": "chapterSplit", "chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章", "before": _chapter_split_structure(after=False), "after": _chapter_split_structure(after=True)}


def _beat_split_application() -> dict[str, Any]:
    return {"kind": "beatSplit", "beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍", "before": _beat_split_structure(after=False), "after": _beat_split_structure(after=True)}


def _split_item(seeded: Path, kind: str, payload: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
    return append_item(seeded, thread_id="split", round_id=str(uuid4()), kind=kind, target=target, payload=payload, rationale="r", base={})


def _assert_application_rejected(seeded: Path, item: dict[str, Any], application: dict[str, Any]) -> None:
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 422, response.json()
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


def test_chapter_split_application_after_shape(seeded: Path) -> None:
    payload = {"chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章"}
    valid = _chapter_split_application()
    assert update_status(seeded, _split_item(seeded, "chapter.split", payload, {"chapterId": "c1"})["id"], "adopted", valid)["status"] == "adopted"
    for mutate in (lambda app: app["after"].update(extra=0), lambda app: app["after"].pop("textRefs"), lambda app: app["after"]["chapters"][0].update(extra=0)):
        application = _chapter_split_application()
        mutate(application)
        _assert_application_rejected(seeded, _split_item(seeded, "chapter.split", payload, {"chapterId": "c1"}), application)


def test_beat_split_application_after_shape(seeded: Path) -> None:
    payload = {"beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍"}
    valid = _beat_split_application()
    assert update_status(seeded, _split_item(seeded, "beat.split", payload, {"beatId": "b1"})["id"], "adopted", valid)["status"] == "adopted"
    application = _beat_split_application()
    application["after"]["beats"][0]["extra"] = 0
    _assert_application_rejected(seeded, _split_item(seeded, "beat.split", payload, {"beatId": "b1"}), application)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda app: app["after"]["chapters"][0].update(title=7),
        lambda app: app["after"]["chapters"][0].update(position=-1),
        lambda app: app["after"]["chapters"][0].update(volumeId="v-other"),
        lambda app: app["after"].update(
            beats=[
                {
                    "id": "b-other",
                    "chapterId": "c-missing",
                    "position": 0,
                    "title": "别拍",
                    "rangeStart": None,
                    "rangeEnd": None,
                    "color": "#123456",
                    "tailFollowing": False,
                }
            ]
        ),
        lambda app: app["after"].update(
            textRefs=[
                {
                    "id": "tr1",
                    "nodeId": 7,
                    "position": 0,
                    "fromChapterId": "c1",
                    "fromBeatId": None,
                    "toChapterId": "c-new",
                    "toBeatId": None,
                    "timePointId": None,
                }
            ]
        ),
    ],
    ids=["chapter-title-type", "chapter-position", "chapter-volume", "beat-chapter", "text-ref-node-type"],
)
def test_chapter_split_application_rejects_invalid_structure_rows(seeded: Path, mutate: Any) -> None:
    payload = {"chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章"}
    application = _chapter_split_application()
    mutate(application)
    _assert_application_rejected(seeded, _split_item(seeded, "chapter.split", payload, {}), application)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda app: app["after"]["beats"][0].update(title=7),
        lambda app: app["after"]["beats"][0].update(chapterId="c-other"),
    ],
    ids=["beat-title-type", "beat-chapter"],
)
def test_beat_split_application_rejects_invalid_structure_rows(seeded: Path, mutate: Any) -> None:
    payload = {"beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍"}
    application = _beat_split_application()
    mutate(application)
    _assert_application_rejected(seeded, _split_item(seeded, "beat.split", payload, {}), application)


def test_chapter_split_application_structure_ids(seeded: Path) -> None:
    payload = {"chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章"}
    for mutate in (lambda app: app["before"].update(chapters=[]), lambda app: app["after"].update(chapters=list(reversed(app["after"]["chapters"]))), lambda app: app["after"].update(chapters=app["after"]["chapters"][:1])):
        application = _chapter_split_application()
        mutate(application)
        _assert_application_rejected(seeded, _split_item(seeded, "chapter.split", payload, {}), application)


def test_beat_split_application_structure_ids(seeded: Path) -> None:
    payload = {"beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍"}
    for mutate in (lambda app: app["before"].update(beats=[]), lambda app: app["before"]["beats"].append(app["after"]["beats"][1].copy()), lambda app: app["after"].update(beats=app["after"]["beats"][:1])):
        application = _beat_split_application()
        mutate(application)
        _assert_application_rejected(seeded, _split_item(seeded, "beat.split", payload, {}), application)


@pytest.mark.parametrize("offset", [0, True, "3"])
def test_split_application_offset_is_positive_int(seeded: Path, offset: Any) -> None:
    cases = [("chapter.split", _chapter_split_application(), {"chapterId": "c1"}, {"chapterId": "c1", "newChapterId": "c-new", "offset": offset, "newTitle": "二章"}), ("beat.split", _beat_split_application(), {"beatId": "b1"}, {"beatId": "b1", "newBeatId": "b-new", "offset": offset, "newTitle": "二拍"})]
    for kind, application, target, payload in cases:
        application["offset"] = offset
        _assert_application_rejected(seeded, _split_item(seeded, kind, payload, target), application)


@pytest.mark.parametrize("field", ["newChapterId", "offset", "newTitle"])
def test_chapter_split_adoption_binds_payload(seeded: Path, field: str) -> None:
    payload = {"chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章"}
    application = _chapter_split_application()
    application[field] = {"newChapterId": "other", "offset": 3, "newTitle": "别章"}[field]
    _assert_application_rejected(seeded, _split_item(seeded, "chapter.split", payload, {}), application)
    application = _chapter_split_application()
    application["before"]["chapters"][0]["text"] = "改过的 before"
    item = _split_item(seeded, "chapter.split", payload, {})
    assert update_status(seeded, item["id"], "adopted", application)["status"] == "adopted"


@pytest.mark.parametrize("field", ["newBeatId", "offset", "newTitle"])
def test_beat_split_adoption_binds_payload(seeded: Path, field: str) -> None:
    payload = {"beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍"}
    application = _beat_split_application()
    application[field] = {"newBeatId": "other", "offset": 3, "newTitle": "别拍"}[field]
    _assert_application_rejected(seeded, _split_item(seeded, "beat.split", payload, {}), application)
    application = _beat_split_application()
    application["before"]["beats"][0]["title"] = "改过的 before"
    item = _split_item(seeded, "beat.split", payload, {})
    assert update_status(seeded, item["id"], "adopted", application)["status"] == "adopted"


def test_split_application_on_wrong_proposal_kind_is_rejected(seeded: Path) -> None:
    cases = [
        (
            _chapter_split_application(),
            "beat.split",
            {"beatId": "b1"},
            {"chapterId": "c1", "newChapterId": "c-new", "offset": 2, "newTitle": "二章"},
        ),
        (
            _beat_split_application(),
            "chapter.split",
            {"chapterId": "c1"},
            {"beatId": "b1", "newBeatId": "b-new", "offset": 2, "newTitle": "二拍"},
        ),
    ]
    for application, proposal, target, payload in cases:
        _assert_application_rejected(seeded, _split_item(seeded, proposal, payload, target), application)


def test_split_proposals_group_by_target(seeded: Path) -> None:
    cases: list[tuple[str, dict[str, Any]]] = [
        ("chapter.split", {"chapterId": "c1", "ignored": 1}),
        ("chapter.split", {"chapterId": "c1", "ignored": 2}),
        ("chapter.split", {"chapterId": "c2"}),
        ("beat.split", {"beatId": "b1", "ignored": 1}),
        ("beat.split", {"beatId": "b1", "ignored": 2}),
        ("beat.split", {"beatId": "b2"}),
    ]
    items = [_split_item(seeded, kind, {}, target) for kind, target in cases]
    assert items[0]["variantGroup"] == items[1]["variantGroup"] != items[2]["variantGroup"]
    assert items[3]["variantGroup"] == items[4]["variantGroup"] != items[5]["variantGroup"]

# T5-6c: structure-bearing applications for chapter/beat merge.
def _chapter_merge_structure(chapter_ids: list[str]) -> dict[str, Any]:
    return {"volumeId": "v1", "siblings": list(chapter_ids), "chapters": [{"id": cid, "volumeId": "v1", "position": i, "title": f"第{i + 1}章", "text": f"正文-{cid}", "outline": "", "timePointId": None} for i, cid in enumerate(chapter_ids)], "beats": [], "textRefs": []}


def _beat_merge_structure(beat_ids: list[str]) -> dict[str, Any]:
    return {"chapterId": "c1", "beats": [{"id": bid, "chapterId": "c1", "position": i, "title": f"第{i + 1}拍", "rangeStart": i * 2, "rangeEnd": i * 2 + 2, "color": "#123456", "tailFollowing": False} for i, bid in enumerate(beat_ids)], "textRefs": []}


def _chapter_merge_application(chapter_ids: Any = None, keep_chapter_id: str = "c2") -> dict[str, Any]:
    ids = ["c1", "c2"] if chapter_ids is None else chapter_ids
    structure_ids = ids if isinstance(ids, list) and all(isinstance(item, str) for item in ids) else ["c1", "c2"]
    return {"kind": "chapterMerge", "chapterIds": ids, "keepChapterId": keep_chapter_id, "before": _chapter_merge_structure(structure_ids), "after": _chapter_merge_structure([keep_chapter_id])}


def _beat_merge_application(beat_ids: Any = None, keep_beat_id: str = "b2") -> dict[str, Any]:
    ids = ["b1", "b2"] if beat_ids is None else beat_ids
    structure_ids = ids if isinstance(ids, list) and all(isinstance(item, str) for item in ids) else ["b1", "b2"]
    return {"kind": "beatMerge", "beatIds": ids, "keepBeatId": keep_beat_id, "before": _beat_merge_structure(structure_ids), "after": _beat_merge_structure([keep_beat_id])}


def _merge_item(seeded: Path, kind: str, payload: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
    return append_item(seeded, thread_id="merge", round_id=str(uuid4()), kind=kind, target=target, payload=payload, rationale="r", base={})


def test_chapter_merge_application_after_shape(seeded: Path) -> None:
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    valid = _chapter_merge_application()
    assert update_status(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]})["id"], "adopted", valid)["status"] == "adopted"
    for mutate in (lambda app: app["after"].update(extra=0), lambda app: app["after"].pop("textRefs"), lambda app: app["after"]["chapters"][0].update(extra=0)):
        application = _chapter_merge_application()
        mutate(application)
        _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), application)


def test_beat_merge_application_after_shape(seeded: Path) -> None:
    payload = {"beatIds": ["b1", "b2"], "keepBeatId": "b2"}
    valid = _beat_merge_application()
    assert update_status(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]})["id"], "adopted", valid)["status"] == "adopted"
    for mutate in (lambda app: app["after"].update(extra=0), lambda app: app["after"].pop("textRefs"), lambda app: app["after"]["beats"][0].update(extra=0)):
        application = _beat_merge_application()
        mutate(application)
        _assert_application_rejected(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]}), application)


@pytest.mark.parametrize("kind,ids", [("chapterMerge", ["c1"]), ("chapterMerge", ["c1", "c1"]), ("chapterMerge", ["c1", 2]), ("chapterMerge", "c1,c2"), ("chapterMerge", ["c1", "c3"]), ("beatMerge", ["b1"]), ("beatMerge", ["b1", "b1"]), ("beatMerge", ["b1", 2]), ("beatMerge", "b1,b2"), ("beatMerge", ["b1", "b3"])])
def test_merge_application_ids_list_rules(seeded: Path, kind: str, ids: Any) -> None:
    is_chapter = kind == "chapterMerge"
    application = _chapter_merge_application(ids) if is_chapter else _beat_merge_application(ids)
    proposal = "chapter.merge" if is_chapter else "beat.merge"
    field = "chapterIds" if is_chapter else "beatIds"
    keep = "c2" if is_chapter else "b2"
    payload = {field: ids, "keepChapterId" if is_chapter else "keepBeatId": keep}
    _assert_application_rejected(seeded, _merge_item(seeded, proposal, payload, {field: ids}), application)


def test_chapter_merge_application_structure_ids(seeded: Path) -> None:
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    for mutate in (lambda app: app["before"].update(chapters=list(reversed(app["before"]["chapters"]))), lambda app: app["before"].update(chapters=app["before"]["chapters"][:1]), lambda app: app["after"].update(chapters=_chapter_merge_structure(["c1", "c2"])["chapters"])):
        application = _chapter_merge_application()
        mutate(application)
        _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), application)


def test_beat_merge_application_structure_ids(seeded: Path) -> None:
    payload = {"beatIds": ["b1", "b2"], "keepBeatId": "b2"}
    for mutate in (lambda app: app["before"].update(beats=app["before"]["beats"][:1]), lambda app: app["after"].update(beats=[]), lambda app: app["after"].update(beats=_beat_merge_structure(["b1", "b2"])["beats"])):
        application = _beat_merge_application()
        mutate(application)
        _assert_application_rejected(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]}), application)


def test_chapter_merge_adoption_binds_order(seeded: Path) -> None:
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    application = _chapter_merge_application(["c2", "c1"])
    _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), application)


def test_chapter_merge_adoption_binds_payload(seeded: Path) -> None:
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), _chapter_merge_application(keep_chapter_id="c1"))
    application = _chapter_merge_application()
    application["before"]["chapters"][0]["text"] = "改过的 before"
    item = _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]})
    assert update_status(seeded, item["id"], "adopted", application)["status"] == "adopted"


def test_beat_merge_adoption_binds_payload(seeded: Path) -> None:
    payload = {"beatIds": ["b1", "b2"], "keepBeatId": "b2"}
    _assert_application_rejected(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]}), _beat_merge_application(["b2", "b1"]))
    _assert_application_rejected(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]}), _beat_merge_application(keep_beat_id="b1"))
    application = _beat_merge_application()
    application["before"]["beats"][0]["title"] = "改过的 before"
    item = _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]})
    assert update_status(seeded, item["id"], "adopted", application)["status"] == "adopted"


def test_merge_application_on_wrong_proposal_kind_is_rejected(seeded: Path) -> None:
    cases: list[tuple[dict[str, Any], str, dict[str, Any], dict[str, Any]]] = [(_chapter_merge_application(), "beat.merge", {"beatIds": ["c1", "c2"]}, {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}), (_beat_merge_application(), "chapter.merge", {"chapterIds": ["b1", "b2"]}, {"beatIds": ["b1", "b2"], "keepBeatId": "b2"}), (_chapter_merge_application(), "chapter.split", {"chapterId": "c1"}, {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"})]
    for application, proposal, target, payload in cases:
        _assert_application_rejected(seeded, _merge_item(seeded, proposal, payload, target), application)


def test_merge_proposals_group_by_ordered_ids(seeded: Path) -> None:
    cases: list[tuple[str, dict[str, Any]]] = [("chapter.merge", {"chapterIds": ["c1", "c2"], "ignored": 1}), ("chapter.merge", {"chapterIds": ["c1", "c2"], "ignored": 2}), ("chapter.merge", {"chapterIds": ["c2", "c1"]}), ("beat.merge", {"beatIds": ["b1", "b2"], "ignored": 1}), ("beat.merge", {"beatIds": ["b1", "b2"], "ignored": 2}), ("beat.merge", {"beatIds": ["b2", "b1"]})]
    items = [_merge_item(seeded, kind, {}, target) for kind, target in cases]
    assert items[0]["variantGroup"] == items[1]["variantGroup"] != items[2]["variantGroup"]
    assert items[3]["variantGroup"] == items[4]["variantGroup"] != items[5]["variantGroup"]


@pytest.mark.parametrize(
    "kind,application,payload,target",
    [
        (
            "chapterMerge",
            _chapter_merge_application(["c1"], keep_chapter_id="c1"),
            {"chapterIds": ["c1"], "keepChapterId": "c1"},
            {"chapterIds": ["c1"]},
        ),
        (
            "beatMerge",
            _beat_merge_application(["b1"], keep_beat_id="b1"),
            {"beatIds": ["b1"], "keepBeatId": "b1"},
            {"beatIds": ["b1"]},
        ),
    ],
    ids=["chapter-single-id", "beat-single-id"],
)
def test_merge_application_single_id_rejected(
    seeded: Path, kind: str, application: dict[str, Any], payload: dict[str, Any], target: dict[str, Any]
) -> None:
    proposal = "chapter.merge" if kind == "chapterMerge" else "beat.merge"
    _assert_application_rejected(seeded, _merge_item(seeded, proposal, payload, target), application)


def test_chapter_merge_application_duplicate_ids_rejected(seeded: Path) -> None:
    application = _chapter_merge_application(["c1", "c1"], keep_chapter_id="c1")
    application["before"]["siblings"] = ["c1"]
    application["before"]["chapters"] = _chapter_merge_structure(["c1", "c1"])["chapters"]
    payload = {"chapterIds": ["c1", "c1"], "keepChapterId": "c1"}
    _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), application)


def test_beat_merge_application_duplicate_ids_rejected(seeded: Path) -> None:
    application = _beat_merge_application(["b1"], keep_beat_id="b1")
    application["beatIds"] = ["b1", "b1"]
    payload = {"beatIds": ["b1", "b1"], "keepBeatId": "b1"}
    _assert_application_rejected(seeded, _merge_item(seeded, "beat.merge", payload, {"beatIds": payload["beatIds"]}), application)


def test_chapter_merge_application_after_must_be_only_keep(seeded: Path) -> None:
    application = _chapter_merge_application()
    application["after"] = _chapter_merge_structure(["c1", "c2"])
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    _assert_application_rejected(seeded, _merge_item(seeded, "chapter.merge", payload, {"chapterIds": payload["chapterIds"]}), application)


@pytest.mark.parametrize("proposal,payload,target", [("chapter.merge", {"chapterIds": ["c1", "c2"], "keepChapterId": "c2", "chapterId": "c1"}, {"chapterIds": ["c1", "c2"], "chapterId": "c1"}), ("beat.merge", {"beatIds": ["b1", "b2"], "keepBeatId": "b2", "chapterId": "c1"}, {"beatIds": ["b1", "b2"], "chapterId": "c1"})], ids=["chapter-merge", "beat-merge"])
def test_merge_proposal_rejects_collab_application(seeded: Path, proposal: str, payload: dict[str, Any], target: dict[str, Any]) -> None:
    application = {"kind": "chapter", "chapterId": "c1", "before": "甲", "after": "乙", "contextBefore": "", "contextAfter": ""}
    _assert_application_rejected(seeded, _merge_item(seeded, proposal, payload, target), application)
