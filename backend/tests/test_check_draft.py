from copy import deepcopy

from backend.agent_tools import check_draft
from backend.storage import load_work


def work():
    return {
        "timeNodes": [
            {"id": "t1", "kind": "point", "title": "现在", "position": 0},
            {"id": "t2", "kind": "point", "title": "后来", "position": 1},
        ],
        "chapters": [
            {"id": "c1", "title": "一章", "timePointId": "t1", "text": ""},
            {"id": "c2", "title": "无钉", "timePointId": None, "text": ""},
        ],
        "concepts": [
            {"id": "future", "title": "沈砚", "aliases": ["阿砚"], "existsFrom": "t2", "existsUntil": None},
            {"id": "gone", "title": "林照", "aliases": ["照姐"], "existsFrom": None, "existsUntil": "t1"},
        ],
        "relations": [], "nodes": [],
    }


def test_not_yet_present_reports_original_text_and_position():
    result = check_draft(work(), "c1", "雨后，沈砚才走进院子。", at="t1")
    assert result["at"] == "t1"
    assert result["issues"] == [{
        "kind": "not_yet_present", "target": {"id": "future", "name": "沈砚"},
        "message": "此刻尚未登场", "evidence": {"text": "沈砚", "start": 3, "end": 5},
    }]


def test_alias_of_gone_card_reports_already_gone():
    result = check_draft(work(), "c1", "她对照姐挥手。", at="t2")
    assert result["issues"][0]["kind"] == "already_gone"
    assert result["issues"][0]["evidence"] == {"text": "照姐", "start": 2, "end": 4}


def test_default_at_uses_chapter_pin_or_now_and_is_read_only(tmp_path):
    before = deepcopy(work())
    pinned = check_draft(before, "c1", "沈砚", now_time_id="t1")
    unpinned = check_draft(before, "c2", "沈砚", now_time_id="t1")
    assert pinned["at"] == "t1" and pinned["issues"][0]["kind"] == "not_yet_present"
    assert unpinned["at"] == "t1" and unpinned["issues"][0]["kind"] == "not_yet_present"
    assert before == work()
    assert load_work is not None

def test_address_forms_are_no_longer_checked():
    """~~称谓对不对（`address_mismatch`）~~：作者 10-06「彻底删除称谓字段」，检查草稿里称谓那一项一起去掉（作者定的第 1 条）。

    卡上哪怕还挂着一份老的称谓数据（这里手塞的；真书迁移 11 已经把那一列删了），叫错了也不报，只剩登场 / 退场两类。
    """
    w = work()
    w["concepts"][0]["addressForms"] = [{"speakerCardId": "future", "addresseeCardId": "gone", "form": "林师姐"}]
    result = check_draft(w, "c1", '沈砚说：“林照，你来了。”', at="t2", card_ids=["future", "gone"])
    assert [issue["kind"] for issue in result["issues"]] == ["already_gone"]
