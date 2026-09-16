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

def address_work():
    w=work(); w["concepts"][0]["addressForms"]=[{"speakerCardId":"future","addresseeCardId":"gone","form":"林师姐"}]; return w

def test_address_mismatch_reports_speaker_addressee_form():
    r=check_draft(address_work(),"c1",'沈砚说：“林照，你来了。”',at="t2",card_ids=["future","gone"])
    assert any(i["kind"] == "address_mismatch" for i in r["issues"])
    assert next(i for i in r["issues"] if i["kind"] == "address_mismatch")["evidence"]["expected"] == "林师姐"

def test_address_match_and_unknown_speaker_are_silent():
    assert not check_draft(address_work(),"c1",'沈砚说：“林师姐，你来了。”',at="t2")["issues"]
    assert not check_draft(address_work(),"c1",'他说：“你来了。”',at="t2")["issues"]
