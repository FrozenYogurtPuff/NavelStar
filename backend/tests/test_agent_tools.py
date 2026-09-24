from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

# Importing the card module registers its aggregate loader, as the application does.
from backend import cards as _cards  # noqa: F401
from backend.agent_tools import (
    proposal_base,
    propose_card_existence,
    propose_description_change,
    read_aliases_terms,
    read_card_versions,
    read_chapter,
    read_context_list,
    read_material,
    read_plan_node,
    read_setting_card,
    read_timeline,
    search_text,
)
from backend.cards import set_card_existence
from backend.change_set import list_items
from backend.storage import connect, load_work
from backend.structural_change import merge


def test_agent_tool_non_docstring_literals_never_expose_forbidden_time_word() -> None:
    source_path = Path(__file__).parents[1] / "agent_tools.py"
    tree = ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    docstring_nodes: set[int] = set()
    for node in ast.walk(tree):
        body = getattr(node, "body", None)
        if (
            isinstance(body, list)
            and body
            and isinstance(body[0], ast.Expr)
            and isinstance(body[0].value, ast.Constant)
            and isinstance(body[0].value.value, str)
        ):
            docstring_nodes.add(id(body[0].value))
    leaked = [
        (node.lineno, node.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and "时刻" in node.value
        and id(node) not in docstring_nodes
    ]
    assert leaked == []


def _aliases_terms_work() -> dict[str, object]:
    return {
        "timeNodes": [
            {"id": "t1", "kind": "point", "title": "初见", "position": 0},
            {"id": "t2", "kind": "point", "title": "重逢", "position": 1},
        ],
        "concepts": [
            {"id": "k1", "title": "沈砚", "aliases": ["阿砚"],
             "existsFrom": "t2", "addressForms": [
                 {"speakerCardId": "k1", "addresseeCardId": "k2", "form": "师兄", "note": "正查"},
             ]},
            {"id": "k2", "title": "林照", "aliases": ["照姐"],
             "addressForms": [
                 {"speakerCardId": "k2", "addresseeCardId": "k1", "form": "小师弟", "note": "反查"},
             ]},
        ],
        "relations": [], "chapters": [], "nodes": [],
    }


def test_read_aliases_terms_supports_alias_lookup_and_both_directions() -> None:
    result = read_aliases_terms(_aliases_terms_work(), "阿砚", "t1")
    assert result["found"] is True
    assert result["aliases"] == ["阿砚"]
    assert {item["form"] for item in result["terms"]} == {"师兄", "小师弟"}
    assert {tuple(item["speaker"].items()) for item in result["terms"]} == {
        (("id", "k1"), ("title", "沈砚")), (("id", "k2"), ("title", "林照"))
    }
    assert {tuple(item["addressee"].items()) for item in result["terms"]} == {
        (("id", "k1"), ("title", "沈砚")), (("id", "k2"), ("title", "林照"))
    }
    assert {item["source_card_id"] for item in result["terms"]} == {"k1", "k2"}


def test_read_aliases_terms_marks_card_not_yet_and_reports_missing() -> None:
    work = _aliases_terms_work()
    result = read_aliases_terms(work, "k1", "t1")
    assert result["state"] == "not-yet"
    assert "尚未" in result["message"]
    missing = read_aliases_terms(work, "不存在", "t1")
    assert missing["found"] is False
    assert "找不到" in missing["reason"]


def test_read_aliases_terms_uses_asymmetric_direction() -> None:
    work = _aliases_terms_work(); work["concepts"] = [{"id":"k1","title":"甲","aliases":[],"addressForms":[]},{"id":"k2","title":"乙","aliases":[],"addressForms":[{"speakerCardId":"k2","addresseeCardId":"k1","form":"尊称"}]}]
    result = read_aliases_terms(work, "k1", "t1")
    assert result["terms"] == [{"speaker":{"id":"k2","title":"乙"},"addressee":{"id":"k1","title":"甲"},"form":"尊称","note":"","source_card_id":"k2"}]


def test_read_aliases_terms_relation_alias_lookup() -> None:
    work = _aliases_terms_work(); work["relations"] = [{"id":"r1","title":"甲乙关系","aliases":["旧称"]}]
    for query in ("r1", "旧称"):
        result = read_aliases_terms(work, query, "t1")
        assert result["found"] and result["kind"] == "relation" and result["aliases"] == ["旧称"] and result["terms"] == []


def test_read_aliases_terms_omitted_at_uses_now() -> None:
    work = _aliases_terms_work()
    concepts = work["concepts"]
    assert isinstance(concepts, list)
    concepts[0]["existsFrom"] = "t2"
    result = read_aliases_terms(work, "k1", None, "t2")
    assert result["state"] == "active"


def test_setting_card_kind_round_trips_into_description_proposal_base(seeded) -> None:
    work = load_work(seeded)
    checked = 0
    not_found = 0
    for collection in ("concepts", "relations", "nodes"):
        for item in work.get(collection, []):
            result = read_setting_card(work, item["id"], "t3")
            if collection == "nodes":
                assert result["found"] is False
                assert "kind" not in result
                not_found += 1
                continue
            assert result["found"] is True
            read_kind = result["kind"]
            base = proposal_base(
                seeded, "card.description",
                {"id": item["id"], "kind": read_kind, "at": "t3"},
            )
            assert base["kind"] == read_kind
            checked += 1
    assert checked == 7
    assert not_found == 8


def test_card_existence_proposal_does_not_cache_impact_counts(seeded) -> None:
    item = propose_card_existence(str(seeded), "thread", "round", "k1", "t2", None, "r")["item"]
    assert "snapshots_outside_range" not in item
    assert "snapshotsOutsideRange" not in item
    assert "impact" not in item
    assert "count" not in item


def test_read_context_list_omitted_at_uses_current_projection_and_entries(seeded) -> None:
    work = load_work(seeded)
    omitted = read_context_list(work, "c6", now_time_id="t5")
    explicit = read_context_list(work, "c6", at="t5", now_time_id="t5")

    def entries(result: dict[str, Any]) -> set[tuple[str, str]]:
        return {
            (str(section.get("title")), str(entry.get("title")))
            for section in result["sections"]
            for entry in section["entries"]
        }

    assert omitted["now"] == {"id": "t5", "title": "结案前夜"}
    assert entries(omitted) == entries(explicit)
    assert ("关联设定与关系", "程录事") in entries(omitted)
    assert ("关联设定与关系", "沈砚 →怀疑→ 程录事") in entries(omitted)


def test_read_context_list_omitted_unknown_now_falls_back_to_origin_with_warning(seeded) -> None:
    work = load_work(seeded)
    result = read_context_list(work, "c1", now_time_id="gone")
    assert "found" not in result
    assert result["now"] == {"id": "gone", "title": "⚠ 查不到这个时间点", "order": None}
    assert result["sections"] == read_context_list(work, "c1", at="origin")["sections"]


def test_read_context_list_resolves_now_to_the_current_projection_and_rejects_unknown(seeded) -> None:
    work = load_work(seeded)
    context_now = read_context_list(work, "c1", at="now", now_time_id="t3")
    context_t3 = read_context_list(work, "c1", at="t3", now_time_id="t3")
    assert context_now == context_t3
    assert any(
        entry.get("badge") == "◷ 初始+青绫抵司"
        for section in context_now["sections"]
        for entry in section["entries"]
        if entry.get("id") == "k1"
    )
    missing = read_context_list(work, "c1", at="gone", now_time_id="t3")
    assert missing["found"] is False
    assert missing["message"] == "查不到：时间轴上的时间点"


def test_read_card_versions_resolves_now_and_rejects_the_named_unknown_id(seeded) -> None:
    work = load_work(seeded)
    assert read_card_versions(work, "k1", ["now"], "t3") == read_card_versions(work, "k1", ["t3"], "t3")
    unknown = read_card_versions(work, "k1", ["t1", "gone", "t3"], "t3")
    assert unknown["found"] is False
    assert "gone" in unknown["message"]


def test_read_timeline_resolves_now_and_retains_unknown_moment_guard(seeded) -> None:
    work = load_work(seeded)
    assert read_timeline(work, "now", "t3") == read_timeline(work, "t3", "t3")
    missing = read_timeline(work, "gone", "t3")
    assert missing["found"] is False
    assert missing["message"] == "查不到：时间轴上的时间点"


def test_temporal_tools_use_origin_when_now_has_no_current_moment(seeded) -> None:
    work = load_work(seeded)
    assert read_timeline(work, "now", None) == read_timeline(work, "origin", None)
    assert read_context_list(work, "c1", at="now", now_time_id=None) == read_context_list(work, "c1", at="origin")
    assert read_card_versions(work, "k1", ["now"], None) == read_card_versions(work, "k1", ["origin"], None)
    assert read_card_versions(work, "k1", ["origin"], None)["versions"]
    before = len(list_items(seeded))
    now_origin = propose_card_existence(str(seeded), "thread", "no-now", "k1", "now", None, "r", None)
    explicit_origin = propose_card_existence(str(seeded), "thread", "origin", "k1", "origin", None, "r", None)
    assert now_origin["item"]["payload"] == explicit_origin["item"]["payload"] == {"exists_from": None}
    assert len(list_items(seeded)) == before + 2


def test_propose_description_change_resolves_now_for_direct_call(seeded) -> None:
    result = propose_description_change(
        str(seeded), "thread", "description-now", {"kind": "concept", "id": "k1"},
        "此刻描述", "because", at="now", now_time_id="t3",
    )
    stored = result["item"]
    assert stored["target"]["at"] == "t3"
    assert stored["base"]["description"] == (
        "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。"
    )


def test_propose_card_existence_resolves_and_rejects_temporal_aliases(seeded) -> None:
    resolved = propose_card_existence(str(seeded), "thread", "now-existence", "k1", "now", None, "r", "t3")
    explicit = propose_card_existence(str(seeded), "thread", "explicit-existence", "k1", "t3", None, "r")
    assert resolved["item"]["payload"] == explicit["item"]["payload"] == {"exists_from": "t3"}
    with pytest.raises(ValueError, match="真实时间点"):
        propose_card_existence(str(seeded), "thread", "bad-existence", "k1", "unknown", None, "r", "t3")
    origin = propose_card_existence(str(seeded), "thread", "origin-existence", "k1", "origin", None, "r", "t3")
    assert origin["item"]["payload"] == {"exists_from": None}
    forever = propose_card_existence(str(seeded), "thread", "forever-existence", "k1", None, "forever", "r", "t3")
    assert forever["item"]["payload"] == {"exists_until": None}
    with pytest.raises(ValueError, match="origin"):
        propose_card_existence(str(seeded), "thread", "bad-forever", "k1", "forever", None, "r", "t3")
    with pytest.raises(ValueError, match="forever"):
        propose_card_existence(str(seeded), "thread", "bad-origin", "k1", None, "origin", "r", "t3")


def test_card_existence_sentinels_preserve_explicit_none_keys_and_apply_to_card(seeded) -> None:
    mixed = propose_card_existence(
        str(seeded), "thread", "mixed-existence", "k1", "origin", "t4", "r", "t3",
    )
    payload = mixed["item"]["payload"]
    assert payload == {"exists_from": None, "exists_until": "t4"}
    merged = merge(
        "card.existence", {"id": "k1", "exists_from": "t3", "exists_until": "t4"}, payload,
        {"id": "k1", "exists_from": "t3", "exists_until": "t4"},
    )
    assert merged["exists_from"] is None
    assert merged["exists_until"] == "t4"
    set_card_existence(str(seeded), "concept", "k1", {"existsFrom": "t3"})
    set_card_existence(str(seeded), "concept", "k1", {"existsFrom": None})
    assert next(card for card in load_work(seeded)["concepts"] if card["id"] == "k1").get("existsFrom") is None


def test_card_existence_rejects_empty_and_crossed_sentinels_without_appending(seeded) -> None:
    before = len(list_items(seeded))
    with pytest.raises(ValueError, match="origin"):
        propose_card_existence(str(seeded), "thread", "bad-forever", "k1", "forever", None, "r", "t3")
    with pytest.raises(ValueError, match="forever"):
        propose_card_existence(str(seeded), "thread", "bad-origin", "k1", None, "origin", "r", "t3")
    with pytest.raises(ValueError, match="什么都没改"):
        propose_card_existence(str(seeded), "thread", "empty-existence", "k1", None, None, "r", "t3")
    assert len(list_items(seeded)) == before


@pytest.mark.anyio
async def test_chapter_summary_prompt_pins_soft_200_character_length_without_hard_truncation(monkeypatch) -> None:
    from backend.agent_tools import generate_chapter_summary

    class Result:
        output = "摘要"

    class FakeAgent:
        def __init__(self, **kwargs):
            self.prompt = kwargs["system_prompt"]
        class Stream:
            async def __aenter__(self):
                return self
            async def __aexit__(self, *_args):
                return None
            async def stream_text(self):
                assert "约 200 字" in self.outer.prompt
                assert "不要硬截断" in self.outer.prompt
                yield "摘要"
        def run_stream(self, request):
            assert "《入司》" in request
            assert "c1" in request
            stream = self.Stream()
            stream.outer = self
            return stream

    monkeypatch.setattr("pydantic_ai.Agent", FakeAgent)
    assert await generate_chapter_summary(
        chapter_id="c1", chapter_title="入司", chapter_text="正文", model="same",
    ) == "摘要"


@pytest.mark.anyio
async def test_read_chapter_summary_is_generated_on_first_model_use_and_persisted(seeded) -> None:
    import backend.agent as agent_module

    calls: list[str] = []
    async def generate(**kwargs):
        calls.append(kwargs["chapter_id"])
        return "这一章的摘要。"
    deps = agent_module.AgentDeps(
        package=str(seeded), thread_id="summary", round_id="summary", now_time_id=None,
        focus={}, work=load_work(seeded), summary_generator=generate,
    )
    result = await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1")
    assert result["chapter_summary"] == "这一章的摘要。"
    assert calls == ["c1"]
    with connect(seeded) as conn:
        assert conn.execute("SELECT count(*) FROM chapter_summary").fetchone()[0] == 1


@pytest.mark.anyio
async def test_read_chapter_summary_reuses_same_version_without_regenerating(seeded) -> None:
    import backend.agent as agent_module

    calls: list[str] = []
    async def generate(**kwargs):
        calls.append(kwargs["chapter_id"])
        return "固定摘要。"
    deps = agent_module.AgentDeps(
        package=str(seeded), thread_id="summary", round_id="summary", now_time_id=None,
        focus={}, work=load_work(seeded), summary_generator=generate,
    )
    assert (await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))["chapter_summary"] == "固定摘要。"
    assert (await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))["chapter_summary"] == "固定摘要。"
    assert calls == ["c1"]


@pytest.mark.anyio
async def test_read_chapter_summary_regenerates_after_chapter_version_changes(seeded) -> None:
    import backend.agent as agent_module
    from backend.storage import connect

    calls: list[str] = []
    async def generate(**kwargs):
        calls.append(kwargs["chapter_id"])
        return f"摘要 {len(calls)}"
    deps = agent_module.AgentDeps(
        package=str(seeded), thread_id="summary", round_id="summary", now_time_id=None,
        focus={}, work=load_work(seeded), summary_generator=generate,
    )
    assert (await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))["chapter_summary"] == "摘要 1"
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text = text || '改', version = version + 1 WHERE id = 'c1'")
        conn.commit()
    deps.work = load_work(seeded)
    assert (await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))["chapter_summary"] == "摘要 2"
    with connect(seeded) as conn:
        stored_version = conn.execute(
            "SELECT summary_of_version FROM chapter_summary WHERE chapter_id = 'c1'"
        ).fetchone()[0]
    assert stored_version == load_work(seeded)["chapters"][0]["version"]
    assert calls == ["c1", "c1"]


@pytest.mark.anyio
async def test_changing_another_chapter_does_not_regenerate_this_summary(seeded) -> None:
    import backend.agent as agent_module
    from backend.storage import connect

    calls: list[str] = []
    async def generate(**kwargs):
        calls.append(kwargs["chapter_id"])
        return f"摘要 {len(calls)}"
    deps = agent_module.AgentDeps(
        package=str(seeded), thread_id="summary", round_id="summary", now_time_id=None,
        focus={}, work=load_work(seeded), summary_generator=generate,
    )
    await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1")
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text = text || '改', version = version + 1 WHERE id = 'c2'")
        conn.execute("UPDATE work SET revision = revision + 1")
        conn.commit()
    deps.work = load_work(seeded)
    await agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1")
    assert calls == ["c1"]


def test_read_chapter_summary_is_not_in_author_visible_loaded_chapter(seeded) -> None:
    from backend.storage import load_work

    chapter = next(ch for ch in load_work(seeded)["chapters"] if ch["id"] == "c1")
    assert "chapter_summary" not in chapter


def test_read_chapter_accepts_exact_title_and_resolves_id(seeded) -> None:
    result = read_chapter(load_work(seeded), "入司", None)
    assert result["found"] is True
    assert result["chapter_id"] == "c1"


def test_read_chapter_duplicate_title_is_ambiguous_with_ids(seeded) -> None:
    work = load_work(seeded)
    work["chapters"].append({"id": "duplicate", "title": "入司", "text": ""})
    result = read_chapter(work, "入司", None)
    assert result["ambiguous"] is True
    assert {item["id"] for item in result["candidates"]} == {"c1", "duplicate"}


def test_read_chapter_prefers_id_over_title(seeded) -> None:
    work = load_work(seeded)
    work["chapters"].append({"id": "第一章 入司", "title": "别的章", "text": "别的内容"})
    result = read_chapter(work, "第一章 入司", None)
    assert result["found"] is True
    assert result["chapter_id"] == "第一章 入司"
    assert result["chapter_title"] == "别的章"


def _assert_no_snapshots(value: object) -> None:
    if isinstance(value, dict):
        assert "snapshots" not in value
        for item in value.values():
            _assert_no_snapshots(item)
    elif isinstance(value, list):
        for item in value:
            _assert_no_snapshots(item)


def test_merged_read_view_applies_pending_proposals_in_created_order_and_does_not_write_work(seeded) -> None:
    from backend.change_set import append_item

    before = (seeded / "work.sqlite3").read_bytes()
    append_item(seeded, thread_id="merged", round_id="round-z", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "那个晚上"}, payload={"text": "那个寒夜"},
                rationale="a", base={})
    append_item(seeded, thread_id="merged", round_id="round-a", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "那个寒夜"}, payload={"text": "那个暴雪夜"},
                rationale="b", base={})
    result = read_chapter(load_work(seeded), "c1", None, package=str(seeded), thread_id="merged")
    assert "那个暴雪夜" in result["paragraphs"][0]
    assert [item["position"] for item in result["view"]["applied"]] == [0, 0]
    assert result["view"]["merged"] is True
    assert (seeded / "work.sqlite3").read_bytes() == before


def test_merged_read_view_skips_variants_and_preserves_failure_reasons(seeded) -> None:
    from backend.change_set import append_item

    append_item(seeded, thread_id="merged", round_id="r1", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "沈砚"}, payload={"text": "甲"},
                rationale="a", base={})
    append_item(seeded, thread_id="merged", round_id="r2", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "沈砚"}, payload={"text": "乙"},
                rationale="b", base={})
    result = read_chapter(load_work(seeded), "c1", None, package=str(seeded), thread_id="merged")
    assert result["view"]["applied"] == []
    assert result["view"]["skipped"][0]["reason"] == "variants"


def test_search_text_reads_merged_text_and_reports_view(seeded) -> None:
    from backend.change_set import append_item

    append_item(seeded, thread_id="search", round_id="r1", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "沈砚"}, payload={"text": "夜巡使"},
                rationale="a", base={})
    result = search_text(load_work(seeded), "夜巡使", None, package=str(seeded), thread_id="search")
    assert result["found"] is True
    assert result["view"]["merged"] is True


def test_merged_view_only_applies_pending_items(seeded) -> None:
    from backend.change_set import append_item, update_status

    adopted = append_item(seeded, thread_id="states", round_id="adopted", kind="text.insert",
                          target={"chapter_id": "c1"}, payload={"text": "采用"},
                          rationale="a", base={})
    rejected = append_item(seeded, thread_id="states", round_id="rejected", kind="text.replace",
                           target={"chapter_id": "c1", "anchor": "沈砚"}, payload={"text": "拒绝"},
                           rationale="b", base={})
    update_status(seeded, adopted["id"], "adopted")
    update_status(seeded, rejected["id"], "rejected")
    work = load_work(seeded)
    chapter = next(item for item in work["chapters"] if item["id"] == "c1")
    chapter["text"] += "采用"  # adopted 已经落进 T；误合会出现两遍。
    result = read_chapter(work, "c1", None, package=str(seeded), thread_id="states")
    text = "".join(result["paragraphs"])
    assert text.count("采用") == 1
    assert "拒绝" not in text
    assert result["view"] == {"merged": False, "applied": [], "skipped": []}


def test_merged_view_preserves_transform_skip_reasons(seeded) -> None:
    from backend.change_set import append_item

    append_item(seeded, thread_id="skip", round_id="missing", kind="text.replace",
                target={"chapter_id": "c1", "anchor": "不存在"}, payload={"text": "X"},
                rationale="a", base={})
    append_item(seeded, thread_id="skip", round_id="ambiguous", kind="text.replace",
                target={"chapter_id": "c3", "anchor": "沈砚"}, payload={"text": "X"},
                rationale="b", base={})
    append_item(seeded, thread_id="skip", round_id="unknown", kind="not.a.registered.kind",
                target={"time_id": "t1"}, payload={"title": "X"}, rationale="c", base={})
    result = read_chapter(load_work(seeded), "c1", None, package=str(seeded), thread_id="skip")
    assert [item["reason"] for item in result["view"]["skipped"]] == [
        "missing", "ambiguous", "unrecognised",
    ]
    assert all(item["detail"] for item in result["view"]["skipped"])


def test_merged_view_reports_new_writing_kind_as_pending_but_unmerged(seeded) -> None:
    from backend.change_set import append_item

    append_item(
        seeded, thread_id="new-writing", round_id="r", kind="chapter.rename",
        target={"chapterId": "c1"}, payload={"chapterId": "c1", "title": "新章名"},
        rationale="why", base={"title": "入司"},
    )
    result = read_chapter(
        load_work(seeded), "c1", None, package=str(seeded), thread_id="new-writing",
    )
    assert "沈砚入司" in "".join(result["paragraphs"])
    assert "新章名" not in "".join(result["paragraphs"])
    assert result["view"]["applied"] == []
    assert result["view"]["skipped"] == [{
        "item_id": list_items(seeded)[0]["id"], "position": 0,
        "kind": "chapter.rename", "reason": "unrecognised",
        "detail": "这条提议的 kind（chapter.rename）我不认识",
    }]


def test_merged_view_has_false_provenance_when_thread_has_no_pending(seeded) -> None:
    result = read_chapter(load_work(seeded), "c1", None, package=str(seeded), thread_id="empty")
    assert "view" in result
    assert result["view"]["merged"] is False
    assert result["view"]["applied"] == [] and result["view"]["skipped"] == []


def test_merged_view_keeps_each_variant_visible_as_skipped(seeded) -> None:
    from backend.change_set import append_item

    for round_id, text in (("v1", "甲"), ("v2", "乙")):
        append_item(seeded, thread_id="variants", round_id=round_id, kind="text.replace",
                    target={"chapter_id": "c1", "anchor": "沈砚"}, payload={"text": text},
                    rationale=text, base={})
    result = read_chapter(load_work(seeded), "c1", None, package=str(seeded), thread_id="variants")
    skipped = result["view"]["skipped"]
    assert len(skipped) == 2
    assert {item["reason"] for item in skipped} == {"variants"}


@pytest.mark.parametrize("shape, expected_found", [
    ("search_hit", True), ("chapter_hit", True), ("setting_hit", True),
    ("plan_hit", True), ("material_hit", True), ("search_missing", False),
    ("chapter_missing", False), ("setting_missing", False), ("plan_missing", False),
    ("material_missing", False), ("setting_ambiguous", False),
])
def test_every_return_shape_has_current_time_and_safe_missing_or_ambiguous_result(
    seeded, shape: str, expected_found: bool,
) -> None:
    work = load_work(seeded)
    results = {
        "search_hit": search_text(work, "青绫", "t3"),
        "chapter_hit": read_chapter(work, "c1", "t3"),
        "setting_hit": read_setting_card(work, "k1", "t3"),
        "plan_hit": read_plan_node(work, "n1", "t3"),
        "material_hit": read_material(work, "m1", "t3"),
        "search_missing": search_text(work, "不存在", "t3"),
        "chapter_missing": read_chapter(work, "gone", "t3"),
        "setting_missing": read_setting_card(work, "missing", "t3"),
        "plan_missing": read_plan_node(work, "missing", "t3"),
        "material_missing": read_material(work, "missing", "t3"),
        "setting_ambiguous": read_setting_card({
            "concepts": [{"id": "a", "title": "同名", "snapshots": {"t": "secret"}},
                         {"id": "b", "title": "同名"}]}, "同名", "t3"),
    }
    assert len(results) >= 11
    result = results[shape]
    expected_now = (
        {"id": "t3", "title": "⚠ 查不到这个时间点", "order": None}
        if shape == "setting_ambiguous"
        else {"id": "t3", "title": "青绫抵司", "order": 4}
    )
    assert result["now"] == expected_now
    assert result["found"] is expected_found
    if expected_found is False:
        assert "查不到" in result.get("message", "") or result.get("ambiguous") is True
    _assert_no_snapshots(result)


def test_not_found_catalogs_are_substring_first_and_report_truncation() -> None:
    work = {
        "chapters": [{"id": f"c{i}", "title": "目标章" if i == 37 else f"章{i}"} for i in range(50)],
        "concepts": [{"id": f"k{i}", "title": f"概念{i}"} for i in range(10)],
        "relations": [{"id": f"r{i}", "aId": f"k{i}", "bId": f"k{i+1}", "type": "关联"} for i in range(29)],
        "nodes": [{"id": f"n{i}", "title": f"节点{i}"} for i in range(30)],
        "materials": [{"id": f"m{i}", "title": f"资料{i}"} for i in range(30)],
    }
    chapter = read_chapter(work, "目标", None)
    assert chapter["candidates_total"] == 50
    assert chapter["candidates_note"] == "共 50 项，其中 1 项与「目标」相关"
    assert chapter["candidates_matched"] == 1
    assert {item["id"] for item in chapter["candidates"]} == {"c37"}
    truncated = read_chapter(work, "不存在", None)
    assert truncated["candidates_note"] == "共 50 项，仅显示前 20 项，已截断"
    assert "candidates_matched" not in truncated
    cards = read_setting_card(work, "完全没有", None)
    assert cards["candidates_total"] == 39
    assert "candidates_matched" not in cards
    assert {item["kind"] for item in cards["candidates"]} == {"concept", "relation"}
    plan = read_plan_node(work, "目标", None)
    assert plan["candidates_total"] == 30 and len(plan["candidates"]) == 20
    material = read_material(work, "不存在", None)
    assert material["candidates_total"] == 30 and "已截断" in material["candidates_note"]


def test_catalog_note_distinguishes_all_four_selection_cases() -> None:
    work = {
        "chapters": [{"id": f"c{i}", "title": "目标章" if i < 3 else f"章{i}"} for i in range(50)],
    }
    matched = read_chapter(work, "目标", None)
    assert matched["candidates_note"] == "共 50 项，其中 3 项与「目标」相关"
    assert matched["candidates_matched"] == 3

    fallback = read_chapter(work, "不存在", None)
    assert fallback["candidates_note"] == "共 50 项，仅显示前 20 项，已截断"
    assert "candidates_matched" not in fallback

    many_matches = read_chapter(
        {"chapters": [{"id": f"c{i}", "title": "目标章"} for i in range(25)]}, "目标", None,
    )
    assert many_matches["candidates_note"] == "共 25 项，其中 25 项与「目标」相关，仅显示前 20 项，已截断"
    assert many_matches["candidates_matched"] == 25

    small_fallback = read_chapter(
        {"chapters": [{"id": "c1", "title": "第一章"}]}, "不存在", None,
    )
    assert small_fallback["candidates_note"] == "共 1 项"
    assert "candidates_matched" not in small_fallback


def test_paragraph_range_missing_reports_actual_count_not_chapter_catalog() -> None:
    work = {"chapters": [{"id": "c", "title": "章", "text": "\n\n".join(f"段{i}" for i in range(3))}]}
    result = read_chapter(work, "c", None, (9, 10))
    assert result["found"] is False
    assert result["paragraphs_total"] == 3
    assert "实际有 3 段" in result["paragraphs_note"]
    assert "candidates" not in result


def test_read_timeline_entries_include_bounded_items_without_replacing_counts() -> None:
    work = {
        "timeNodes": [{"id": "t1", "kind": "point", "title": "时刻"}],
        "chapters": [{"id": f"c{i}", "title": f"章{i}", "timePointId": "t1"} for i in range(150)],
        "concepts": [{"id": f"k{i}", "title": f"概念{i}", "existsFrom": "t1"} for i in range(150)],
        "relations": [], "nodes": [],
    }
    entry = read_timeline(work)["timeline"][0]
    assert entry["counts"]["chapters"] == 150
    assert len(entry["items"]["chapters"]) == 20
    assert entry["items"]["chapters"][0] == {"id": "c0", "title": "章0"}
    assert len(entry["items"]["card_changes"]) == 20


def test_timeline_card_changes_are_typed_and_split_when_same_moment() -> None:
    work = {
        "timeNodes": [{"id": "t1", "kind": "point", "title": "一刻"}],
        "chapters": [], "nodes": [],
        "concepts": [
            {"id": "appear", "title": "出现", "existsFrom": "t1", "description": ""},
            {"id": "end", "title": "消失", "existsUntil": "t1", "description": ""},
            {"id": "edit", "title": "改版", "snapshots": {"t1": "新"}, "description": ""},
            {"id": "both", "title": "两者", "existsFrom": "t1", "snapshots": {"t1": "新"}, "description": ""},
        ],
        "relations": [],
    }
    changes = read_timeline(work)["timeline"][0]["items"]["card_changes"]
    assert {item["change"] for item in changes} == {"出现", "消失", "改版"}
    assert sum(item["id"] == "both" for item in changes) == 2


def test_timeline_overview_reports_truncation_only_when_needed() -> None:
    work = {"timeNodes": [{"id": "t1", "kind": "point", "title": "一刻"}],
            "chapters": [{"id": f"c{i}", "title": f"章{i}", "timePointId": "t1"} for i in range(25)],
            "nodes": [], "concepts": [], "relations": []}
    entry = read_timeline(work)["timeline"][0]
    assert entry["items_note"] == "chapters 共 25 项，仅显示前 20 项，已截断"
    small = dict(work, chapters=work["chapters"][:2])
    assert "items_note" not in read_timeline(small)["timeline"][0]


def test_timeline_catalog_boundaries_and_change_totals_are_exact() -> None:
    def work_with(count: int) -> dict[str, object]:
        result: dict[str, object] = {"timeNodes": [{"id": "t1", "kind": "point", "title": "时刻"}],
                                     "chapters": [{"id": f"c{i}", "title": f"章{i}", "timePointId": "t1"} for i in range(count)],
                                     "nodes": [], "concepts": [], "relations": []}
        return result
    for count in (19, 20, 21):
        work = work_with(count)
        overview = read_timeline(work)["timeline"][0]
        drill = read_timeline(work, "t1")
        assert len(overview["items"]["chapters"]) == min(count, 20)
        assert ("items_note" in overview) is (count > 20)
        assert drill["chapters_total"] == count
        assert ("已截断" in drill["chapters_note"]) is (count > 20)
    cards: list[dict[str, object]] = [{"id": f"a{i}", "title": f"a{i}", "existsFrom": "t1"} for i in range(10)]
    cards += [{"id": f"b{i}", "title": f"b{i}", "existsUntil": "t1"} for i in range(7)]
    cards += [{"id": f"c{i}", "title": f"c{i}", "snapshots": {"t1": "新版"}} for i in range(8)]
    work = work_with(0)
    work["concepts"] = cards
    entry = read_timeline(work)["timeline"][0]
    assert entry["counts"]["cards_appear"] == 10
    assert entry["counts"]["cards_end"] == 7
    assert entry["counts"]["versions"] == 8
    assert entry["items_note"] == "card_changes 共 25 项，仅显示前 20 项，已截断"


def test_timeline_drilldown_has_bounded_lists_totals_and_notes() -> None:
    work = {"timeNodes": [{"id": "t1", "kind": "point", "title": "一刻"}],
            "chapters": [{"id": f"c{i}", "title": f"章{i}", "timePointId": "t1"} for i in range(75)],
            "nodes": [{"id": f"n{i}", "title": f"节点{i}", "timePointId": "t1"} for i in range(3)],
            "concepts": [{"id": f"k{i}", "title": f"卡{i}", "existsFrom": "t1", "description": ""} for i in range(120)],
            "relations": []}
    result = read_timeline(work, "t1")
    assert len(result["cards"]) == 20 and result["cards_total"] == 120
    assert result["cards_note"] == "共 120 项，仅显示前 20 项，已截断"
    assert len(result["chapters"]) == 20 and result["chapters_total"] == 75
    assert len(result["plan_nodes"]) == 3 and result["plan_nodes_total"] == 3
    assert result["plan_nodes_note"] == "共 3 项，全部列出"


def test_limits_apply_to_explicit_ranges_and_empty_half_open_range_is_valid() -> None:
    paragraphs = [f"段落{i}" for i in range(500)]
    work = {"chapters": [{"id": "long", "title": "长章", "text": "\n\n".join(paragraphs)}]}
    default = read_chapter(work, "long", "t1")
    assert len(default["paragraphs"]) == 100
    assert default["total"] == 500 and default["truncated"] is True
    whole = read_chapter(work, "long", "t1", (0, 500))
    assert len(whole["paragraphs"]) == 100
    assert whole["total"] == 500 and whole["truncated"] is True
    assert whole["paragraph_range"] == {"start": 0, "end": 100}
    tail = read_chapter(work, "long", "t1", (450, 550))
    assert tail["found"] is True and len(tail["paragraphs"]) == 50
    assert tail["paragraph_range"] == {"start": 450, "end": 500}
    empty = read_chapter(work, "long", "t1", (0, 0))
    assert empty["found"] is True and empty["paragraphs"] == []
    assert empty["paragraph_range"] == {"start": 0, "end": 0}


def test_chapter_tool_start_only_reads_to_chapter_end(seeded) -> None:
    work = {"chapters": [{"id": "short", "text": "\n\n".join(f"段落{i}" for i in range(5))}]}
    result = read_chapter(work, "short", "t1", (3, 103))
    assert result["found"] is True
    assert result["paragraphs"] == ["段落3", "段落4"]
    assert result["paragraph_range"] == {"start": 3, "end": 5}


def test_search_limit_is_bounded_and_marks_truncation() -> None:
    work = {"chapters": [{"id": "c", "text": "\n\n".join(["关键词"] * 150)}]}
    result = search_text(work, "关键词", "t1")
    assert len(result["hits"]) == 100 and result["truncated"] is True


def test_search_text_returns_hit_and_current_time(seeded) -> None:
    work = load_work(seeded)
    result = search_text(work, "青绫", "t3")
    assert result["found"] is True
    assert result["now"] == {"id": "t3", "title": "青绫抵司", "order": 4}
    assert result["hits"]
    assert "snapshots" not in result


def test_search_text_explicitly_reports_missing() -> None:
    result = search_text({"chapters": []}, "不存在", "t1")
    assert result["found"] is False
    assert "查不到" in result["message"]
    assert result["now"] == {"id": "t1", "title": "⚠ 查不到这个时间点", "order": None}


def test_read_chapter_supports_frontend_paragraph_ranges_and_missing() -> None:
    work = {"chapters": [{"id": "c", "title": "章", "text": "\n\n第一段\n\n第二段"}]}
    result = read_chapter(work, "c", "t2", (0, 1))
    assert result["paragraphs"] == ["第一段"]
    assert result["now"] == {"id": "t2", "title": "⚠ 查不到这个时间点", "order": None}
    assert result["total"] == 2
    assert read_chapter(work, "c", "t2", (-1, 1))["found"] is False
    assert read_chapter(work, "c", "t2", (1, 0))["found"] is False
    assert read_chapter(work, "c", "t2", (9, 10))["found"] is False
    assert read_chapter(work, "gone", "t2")["found"] is False


def test_empty_chapter_has_no_fake_paragraph_but_whitespace_is_addressable() -> None:
    assert read_chapter({"chapters": [{"id": "c", "text": ""}]}, "c", None)["paragraphs"] == []
    # A lone newline is only a separator (contracts/manuscript-paragraph-cases.json,
    # "leading-trailing"): propose_text_change counts 0 paragraphs, so reading must too.
    newline = read_chapter({"chapters": [{"id": "c", "text": "\n"}]}, "c", None, (0, 1))
    assert newline["found"] is True
    assert newline["paragraphs"] == [] and newline["total"] == 0
    spaces = read_chapter({"chapters": [{"id": "c", "text": "  "}]}, "c", None, (0, 1))
    assert spaces["paragraphs"] == ["  "] and spaces["total"] == 1


def test_setting_card_projects_and_exposes_not_yet_context(seeded) -> None:
    work = load_work(seeded)
    result = read_setting_card(work, "k5", "t1")
    assert result["state"] == "not-yet"
    assert "此刻尚未出现" in result["message"]
    assert result["now"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert result["text"] == "北衙录事。名册第三十七行的墨点出自他手。"
    assert result["exists_from"] == {"id": "t3", "title": "青绫抵司", "order": 4}
    relation = read_setting_card(work, "沈砚 →怀疑→ 程录事", "t5")
    assert relation["found"] is True
    assert relation["title"] == "沈砚 →怀疑→ 程录事"
    next(relation for relation in work["relations"] if relation["id"] == "rel2")["directed"] = False
    undirected = read_setting_card(work, "沈砚 —隶属— 巡夜司", "t5")
    assert undirected["found"] is True
    assert undirected["title"] == "沈砚 —隶属— 巡夜司"
    assert "snapshots" not in relation
    assert read_setting_card(work, "no-card", "t1")["found"] is False


def test_read_plan_node_returns_none_for_missing_parent() -> None:
    work = {"nodes": [{"id": "n1", "title": "孤儿", "body": "", "parentId": "gone"}], "lines": []}
    result = read_plan_node(work, "n1", None)
    assert result["parent"] is None


def test_plan_node_message_lists_referenced_chapters_once_in_book_order() -> None:
    work = {
        "chapters": [
            {"id": "c3", "title": "第3章 名册"},
            {"id": "c1", "title": "第1章 入司"},
        ],
        "nodes": [{
            "id": "n1",
            "title": "入司",
            "textRefs": [
                {"from": {"chapterId": "c1"}, "to": {"chapterId": "c1"}},
                {"from_": {"chapter_id": "c3"}, "to": {"chapter_id": "deleted"}},
            ],
        }],
    }

    result = read_plan_node(work, "n1", None)

    assert result["message"] == "已经写进正文：第3章 名册、第1章 入司、已删除的章"


@pytest.mark.parametrize(
    ("node_time_id", "now_time_id", "expected"),
    [
        (None, "t1", "还没写进正文，也还没对上时间点：这是计划里的安排"),
        ("deleted", "t1", "还没写进正文；它原来对应的时间点已经删掉了"),
        ("t2", "t1", "在次日，比当前写到的入司夜晚：正文里还没发生"),
        ("t1", "t1", "在入司夜，当前已经写到入司夜，但正文里还没写到它"),
        ("t1", "t2", "在入司夜，当前已经写到次日，但正文里还没写到它"),
        ("t1", None, "在入司夜，比当前写到的初始晚：正文里还没发生"),
    ],
)
def test_plan_node_message_describes_unwritten_timing(
    node_time_id: str | None, now_time_id: str | None, expected: str,
) -> None:
    work = {
        "timeNodes": [
            {"id": "t1", "kind": "point", "title": "入司夜", "position": 0},
            {"id": "t2", "kind": "point", "title": "次日", "position": 1},
        ],
        "nodes": [{"id": "n1", "title": "安排", "timePointId": node_time_id}],
    }

    assert read_plan_node(work, "n1", now_time_id)["message"] == expected


def test_plan_node_message_is_specific_for_each_ambiguous_candidate(seeded) -> None:
    work = load_work(seeded)
    result = read_plan_node(work, "n1", "t1")
    assert result["message"] == "已经写进正文：入司"
    assert result["now"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert read_plan_node(work, "青绫", "t1")["found"] is False
    ambiguous = read_plan_node(
        {
            "timeNodes": [
                {"id": "t1", "kind": "point", "title": "入司夜", "position": 0},
                {"id": "t2", "kind": "point", "title": "次日", "position": 1},
            ],
            "nodes": [
                {"id": "n-a", "title": "同名"},
                {"id": "n-b", "title": "同名", "timePointId": "t2"},
            ],
        },
        "同名",
        "t1",
    )
    assert ambiguous["ambiguous"] is True
    assert [candidate["id"] for candidate in ambiguous["candidates"]] == ["n-a", "n-b"]
    assert [candidate["message"] for candidate in ambiguous["candidates"]] == [
        "还没写进正文，也还没对上时间点：这是计划里的安排",
        "在次日，比当前写到的入司夜晚：正文里还没发生",
    ]
    assert "有多条同名" in ambiguous["message"]
    assert read_plan_node(work, "n1", None)["now"] == {"id": "origin", "title": "初始", "order": 0}
    assert read_plan_node(work, "missing", "t1")["found"] is False


def test_setting_card_reports_ambiguous_title_and_deleted_endpoint_label() -> None:
    work = {
        "concepts": [{"id": "a", "title": "同名"}, {"id": "b", "title": "同名"}],
        "relations": [{"id": "r", "aId": "gone", "bId": "a", "type": "关联", "directed": True,
                       "description": "", "snapshots": {}}],
    }
    ambiguous = read_setting_card(work, "同名", None)
    assert ambiguous["ambiguous"] is True
    assert [candidate["id"] for candidate in ambiguous["candidates"]] == ["a", "b"]
    deleted_endpoint = read_setting_card(work, "已失效的概念 →关联→ 同名", None)
    assert deleted_endpoint["found"] is True
    assert deleted_endpoint["title"] == "已失效的概念 →关联→ 同名"


def test_setting_card_uses_projected_snapshot_and_reports_all_states(seeded) -> None:
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == "k1")
    card["description"] = "初始列，不能出现在此刻读取结果"
    card["snapshots"] = {"t3": "第三章覆盖列，必须返回这一份"}
    active = read_setting_card(work, "k1", "t3")
    assert active["state"] == "active"
    assert active["text"] == "第三章覆盖列，必须返回这一份"
    assert active["written_at"] == {"id": "t3", "title": "青绫抵司", "order": 4}
    assert active["now"] == {"id": "t3", "title": "青绫抵司", "order": 4}

    future = read_setting_card(work, "k5", "t1")
    assert future["state"] == "not-yet"
    assert "此刻尚未出现" in future["message"]
    assert future["text"] == "北衙录事。名册第三十七行的墨点出自他手。"

    card["existsUntil"] = "t1"
    ended = read_setting_card(work, "k1", "t3")
    assert ended["state"] == "ended"
    assert ended["message"] == "此刻已经结束"
    assert ended["text"] == "初始列，不能出现在此刻读取结果"


def test_setting_card_ended_keeps_full_temporal_context(seeded) -> None:
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == "k1")
    card["existsUntil"] = "t1"
    card["snapshots"] = {"t1": "不应泄露"}
    result = read_setting_card(work, "k1", "t3")
    assert result["state"] == "ended"
    assert result["text"] == "不应泄露"
    assert result["now"] == {"id": "t3", "title": "青绫抵司", "order": 4}


def test_read_side_returns_first_class_temporal_context(seeded) -> None:
    work = load_work(seeded)
    card = read_setting_card(work, "k1", "t5")
    assert card["exists_from"] == {"id": "origin", "title": "初始", "order": 0}
    assert card["written_at"] == {"id": "t3", "title": "青绫抵司", "order": 4}
    assert [version["at"]["id"] for version in card["versions"]] == ["origin", "t3"]
    assert card["versions"][1]["at"]["title"] == "青绫抵司"

    relation = read_setting_card(work, "rel1", "t3")
    assert relation["aId"] == "k1" and relation["bId"] == "k5"
    assert relation["a_title"] == "沈砚" and relation["b_title"] == "程录事"
    concept = read_setting_card(work, "k1", "t3")
    assert {item["id"] for item in concept["relations"]} == {"rel1", "rel2"}

    node = read_plan_node(work, "n5", "t3")
    assert node["time_point_id"] == {"id": "t0", "title": "三年前", "order": 1}
    assert node["story_line"]["id"] == "l2"
    assert node["parent"] is None
    assert node["text_refs"][0]["time_point"] == {"id": "t0", "title": "三年前", "order": 1}

    chapter = read_chapter(work, "c1", "t3")
    assert chapter["time"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert chapter["beats"][0]["id"] == "b1"
    hit = search_text(work, "青绫", "t3")["hits"][0]
    assert hit["time"] == {"id": "t3", "title": "青绫抵司", "order": 4}

    material = read_material(work, "m1", "t3")
    assert material["time_behavior"] == "不随时间变化"


def test_read_setting_card_keeps_full_context_when_not_yet_or_ended(seeded) -> None:
    work = load_work(seeded)
    future = read_setting_card(work, "k5", "t1")
    assert future["text"] == "北衙录事。名册第三十七行的墨点出自他手。"
    assert future["versions"]
    assert future["message"] == "此刻尚未出现；它在 青绫抵司 出现"
    card = next(item for item in work["concepts"] if item["id"] == "k1")
    card["existsUntil"] = "t1"
    ended = read_setting_card(work, "k1", "t3")
    assert ended["state"] == "ended" and ended["text"]
    assert ended["versions"]


def test_read_setting_card_reports_orphan_time_without_changing_projection_state() -> None:
    work = {"concepts": [{"id": "k", "title": "孤儿", "description": "内容",
                           "existsFrom": "deleted-time", "snapshots": {}}],
            "relations": [], "timeNodes": []}
    result = read_setting_card(work, "k", "origin")
    assert result["state"] == "active"
    assert result["exists_from"] == {"id": "deleted-time", "title": "⚠ 查不到这个时间点", "order": None}
    assert result["exists_from"] != {"id": "origin", "title": "初始", "order": 0}


def test_read_tools_use_honest_title_or_id_parameters(seeded) -> None:
    work = load_work(seeded)
    assert read_plan_node(work, "名册", "t1")["found"] is False
    assert read_material(work, "巡夜", "t1")["found"] is False


def test_material_returns_body_use_when_and_missing(seeded) -> None:
    work = load_work(seeded)
    result = read_material(work, "m1", "t1")
    assert result["found"] is True
    assert result["use_when"]
    assert result["now"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert read_material(work, "missing", "t1")["found"] is False
    ambiguous = read_material(
        {"materials": [{"id": "a", "title": "同名", "useWhen": "甲"},
                       {"id": "b", "title": "同名", "useWhen": "乙"}]}, "同名", "t1",
    )
    assert ambiguous["ambiguous"] is True
    assert "有多条同名" in ambiguous["message"]
    assert ambiguous["candidates"] == [
        {"id": "a", "title": "同名", "use_when": "甲"},
        {"id": "b", "title": "同名", "use_when": "乙"},
    ]


def test_read_timeline_exposes_preorder_counts_details_and_time_shapes() -> None:
    work = {
        "timeNodes": [
            {"id": "t2", "parentId": "folder", "position": 1, "kind": "point", "title": "第二刻"},
            {"id": "folder", "parentId": None, "position": 0, "kind": "folder", "title": "卷一"},
            {"id": "folder-2", "parentId": None, "position": 1, "kind": "folder", "title": "卷二"},
            {"id": "t1", "parentId": "folder", "position": 0, "kind": "point", "title": "第一刻"},
            {"id": "t3", "parentId": None, "position": 2, "kind": "point", "title": "第三刻"},
        ],
        "concepts": [{"id": "k", "title": "概念", "existsFrom": "t1", "snapshots": {"t2": "第二版"}}],
        "relations": [],
        "nodes": [{"id": "n", "title": "计划", "timePointId": "t2"}],
        "chapters": [{"id": "c", "title": "章节", "timePointId": "t1"}],
    }

    timeline = read_timeline(work, now_time_id=None)
    assert timeline["now"] == {"id": "origin", "title": "初始", "order": 0}
    assert [entry["id"] for entry in timeline["timeline"]] == ["folder", "t1", "t2", "folder-2", "t3"]
    assert timeline["timeline"][0]["time"] is None
    assert timeline["timeline"][3]["time"] is None
    assert timeline["timeline"][1]["time"] == {"id": "t1", "title": "第一刻", "order": 1}
    assert timeline["timeline"][1]["counts"] == {
        "cards_appear": 1, "cards_end": 0, "versions": 0, "plan_nodes": 0, "chapters": 1,
    }
    assert timeline["timeline"][2]["counts"]["versions"] == 1
    assert timeline["timeline"][2]["parent_id"] == "folder"

    details = read_timeline(work, at="t1", now_time_id="t1")
    assert details["found"] is True
    assert details["at"] == {"id": "t1", "title": "第一刻", "order": 1}
    assert details["cards"] == [{"id": "k", "kind": "concept", "title": "概念"}]
    assert details["plan_nodes"] == []
    assert details["chapters"] == [{"id": "c", "title": "章节"}]
    assert read_timeline(work, at="gone", now_time_id="t1")["at"] == {
        "id": "gone", "title": "⚠ 查不到这个时间点", "order": None,
    }


@pytest.fixture
def multi_moment_changes() -> dict[str, object]:
    return {
        "timeNodes": [
            {"id": f"t{i}", "kind": "point", "title": f"时刻{i}", "position": i}
            for i in range(1, 4)
        ],
        "concepts": [
            {"id": "跨刻存在", "existsFrom": "t1", "existsUntil": "t3"},
            {"id": "同刻生灭", "existsFrom": "t2", "existsUntil": "t2"},
            {"id": "同刻灭且改版", "existsUntil": "t2", "snapshots": {"t2": "新版"}},
            {"id": "同刻三变", "existsFrom": "t3", "existsUntil": "t3", "snapshots": {"t3": "新版"}},
        ],
        "relations": [],
        "chapters": [{"id": f"c{i}", "timePointId": f"t{i}"} for i in range(1, 4)],
        "nodes": [{"id": f"n{i}", "timePointId": f"t{i}"} for i in range(1, 4)],
    }


def test_timeline_changes_are_not_standing_state(multi_moment_changes: dict[str, object]) -> None:
    entries = {entry["id"]: entry for entry in read_timeline(multi_moment_changes)["timeline"]}
    t2_changes = entries["t2"]["items"]["card_changes"]
    # 总览说这一刻的变化，钻取说这一刻的在场状态；这两个口径不能统一。
    assert len([item for item in t2_changes if item["id"] == "跨刻存在"]) == 0
    assert "跨刻存在" in {item["id"] for item in read_timeline(multi_moment_changes, "t2")["cards"]}
    expected = [
        ("t1", "跨刻存在", ["出现"]),
        ("t3", "跨刻存在", ["消失"]),
        ("t2", "同刻生灭", ["出现", "消失"]),
        ("t2", "同刻灭且改版", ["消失", "改版"]),
        ("t3", "同刻三变", ["出现", "消失", "改版"]),
    ]
    for time_id, card_id, changes in expected:
        actual = [item["change"] for item in entries[time_id]["items"]["card_changes"] if item["id"] == card_id]
        assert actual == changes, (time_id, card_id, actual, changes)
        assert len(actual) == len(changes)


def test_timeline_untruncated_counts_match_items_each_moment(multi_moment_changes: dict[str, object]) -> None:
    entries = read_timeline(multi_moment_changes)["timeline"]
    assert [entry["id"] for entry in entries] == ["t1", "t2", "t3"]
    for entry in entries:
        counts, items = entry["counts"], entry["items"]
        assert "items_note" not in entry
        assert counts["cards_appear"] + counts["cards_end"] + counts["versions"] == len(items["card_changes"]), entry["id"]
        assert counts["chapters"] == len(items["chapters"])
        assert counts["plan_nodes"] == len(items["plan_nodes"])


@pytest.fixture
def neighbour_work() -> dict[str, object]:
    return {
        "nodes": [
            {"id": "n1", "title": "父", "body": "不能泄露的父正文", "position": 0},
            {"id": "n2", "title": "子二", "parentId": "n1", "position": 2,
             "textRefs": [{"from_": {"chapter_id": "c1"}, "to": {"chapter_id": "c2"}},
                          {"from_": {"chapter_id": "c2"}}]},
            {"id": "n9", "title": "子一", "parentId": "n1", "position": 1},
            {"id": "n7", "title": "孙", "parentId": "n2", "position": 0},
        ],
        "chapters": [{"id": "c1", "title": "章一", "text": "正文"},
                     {"id": "c2", "title": "章二", "text": "正文"}],
        "concepts": [{"id": "k1", "title": "人一"}, {"id": "k2", "title": "人二"}],
        "relations": [{"id": "r1", "aId": "k1", "bId": "k2", "type": "认识"}],
    }


def test_plan_neighbours_are_direct_ordered_and_slim(neighbour_work: dict[str, object]) -> None:
    root = read_plan_node(neighbour_work, "n1", None)
    assert [child["id"] for child in root["children"]] == ["n9", "n2"]
    assert "n7" not in {child["id"] for child in root["children"]}
    assert root["children_total"] == 2
    assert root["children_note"] == "共 2 项，全部列出"
    assert root["parent"] is None
    child = read_plan_node(neighbour_work, "n2", None)
    assert set(child["parent"]) == {"id", "title"}
    assert child["parent"] == {"id": "n1", "title": "父"}
    assert child["children"] == [{"id": "n7", "title": "孙"}]


def test_chapter_neighbours_follow_both_endpoints_once(neighbour_work: dict[str, object]) -> None:
    # c1 只在 from_，c2 同时在 to 和另一条 ref 中，同一计划节点仍只列一次。
    for chapter_id in ("c1", "c2"):
        result = read_chapter(neighbour_work, chapter_id, None)
        assert result["referenced_by_plan_nodes"] == [{"id": "n2", "title": "子二"}]
        assert result["referenced_by_plan_nodes_total"] == 1
        assert result["referenced_by_plan_nodes_note"] == "共 1 项，全部列出"
    only_to = dict(neighbour_work, nodes=[{
        "id": "n2", "title": "子二", "textRefs": [
            {"from_": {"chapter_id": "c1"}, "to": {"chapter_id": "c2"}},
        ],
    }])
    assert read_chapter(only_to, "c2", None)["referenced_by_plan_nodes_total"] == 1


def test_concept_neighbours_report_all_relations(neighbour_work: dict[str, object]) -> None:
    result = read_setting_card(neighbour_work, "k1", None)
    assert [item["id"] for item in result["relations"]] == ["r1"]
    assert result["relations_total"] == 1
    assert result["relations_note"] == "共 1 项，全部列出"


@pytest.mark.parametrize("surface", ["children", "referenced_by_plan_nodes", "relations"])
def test_each_neighbour_list_is_bounded(surface: str) -> None:
    work: dict[str, object] = {
        "nodes": [{"id": "root", "title": "父"}] + [
            {"id": f"n{i}", "parentId": "root", "position": i,
             "textRefs": [{"to": {"chapter_id": "c1"}}]} for i in range(21)
        ],
        "chapters": [{"id": "c1", "text": "正文"}],
        "concepts": [{"id": "k1", "title": "人"}],
        "relations": [{"id": f"r{i}", "aId": "k1", "bId": "k1", "type": "关联"} for i in range(21)],
    }
    if surface == "children":
        result = read_plan_node(work, "root", None)
    elif surface == "referenced_by_plan_nodes":
        result = read_chapter(work, "c1", None)
    else:
        result = read_setting_card(work, "k1", None)
    assert len(result[surface]) == 20
    assert result[f"{surface}_total"] == 21
    assert result[f"{surface}_note"] == "共 21 项，仅显示前 20 项，已截断"


def test_read_writing_rules_returns_enabled_rules_only_across_threads() -> None:
    work = {"writingRules": [
        {"id": "r1", "text": "短句", "enabled": True, "sourceChangeItemId": None, "updatedAt": "2"},
        {"id": "r2", "text": "停用", "enabled": False, "sourceChangeItemId": "x", "updatedAt": "3"},
    ]}
    from backend.agent_tools import read_writing_rules
    assert read_writing_rules(work, "t9")["rules"] == [{"id": "r1", "text": "短句", "enabled": True, "source": None, "updated_at": "2"}]


def test_read_writing_rules_is_not_thread_scoped() -> None:
    from backend.agent_tools import read_writing_rules
    work = {"writingRules": [{"id": "r1", "text": "规则", "enabled": True}]}
    assert read_writing_rules(work, "thread-a")["rules"] == read_writing_rules(work, "thread-b")["rules"]


def test_read_writing_rules_empty_is_honest() -> None:
    from backend.agent_tools import read_writing_rules
    assert read_writing_rules({"writingRules": []})["rules"] == []


def test_chapter_rename_title_is_normalized_at_proposal(seeded: Path) -> None:
    from backend.agent_tools import InvalidTarget, propose_chapter_rename
    before = load_work(seeded)
    with pytest.raises(InvalidTarget):
        propose_chapter_rename(str(seeded), "t", "r0", "c1", "第一章 第二章", "r")
    assert list_items(seeded) == []
    result = propose_chapter_rename(str(seeded), "t", "r1", "c1", "  新章  ", "r")
    assert result["item"]["payload"]["title"] == "新章"
    assert load_work(seeded) == before
