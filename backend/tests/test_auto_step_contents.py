"""全自动模式看得见提议内容再拍板（AITRUST 第 3 条；`auto_step.proposal_contents`、`brief`、`adopt_on_backend`）。

~~简报里每条提议只有类别、动哪里、AI 自己写的理由~~：指示要替身「写坏的放弃」「前后自相矛盾就放弃」，它看不见内容。现在给改前改后，新写的正文给全文
（同 `read_proposal_versions` 那一套，不截）；总量有上限，放不下的标「内容没有全部给出」，没看全的不许采纳——后端自己挡。
"""
from __future__ import annotations

from pathlib import Path

import pytest

from backend import agent_tools, auto_step
from backend.change_set import list_thread_items
from backend.collab import save_round
from backend.storage import load_work

THREAD = "t-auto"


def _round(book: Path) -> None:
    save_round(book, thread_id=THREAD, round_id="r1", focus={"kind": "chapter", "id": "c3"}, user_message="续写", context_text="",
               messages=[], tool_calls=[])


def _insert(book: Path, words: str) -> str:
    chapter = next(one for one in load_work(book)["chapters"] if one["id"] == "c3")
    head = next(line for line in chapter["text"].split("\n") if line.strip())[: agent_tools.TEXT_PROPOSAL_HEAD_LENGTH]
    made = agent_tools.propose_text_change(str(book), THREAD, "r1", "c3", "", words, "续一段", after_paragraph=1, head=head)
    assert "error" not in made, made
    return str(made["item"]["id"])


def test_the_stand_in_sees_the_full_new_prose_and_what_it_replaces(seeded: Path) -> None:
    """判据：简报里每条提议下面有「改动内容」：正文类给新写的全文（不截）和书里那几段改前改后；别的类给改前、改后。
    变异点：~~只有类别和理由~~；正文截到 1000 字（同读版本那一路）。"""
    _round(seeded)
    long_prose = "他推开门，灯灭了。她没有回头。" * 120  # 1800 字：读版本那一路会截到 1000
    text_id = _insert(seeded, long_prose)
    removal = agent_tools.propose_time_point_remove(str(seeded), THREAD, "r1", "t0", "用不上了")["item"]["id"]
    pending = auto_step.pending_proposals(str(seeded), THREAD)
    by_id = {one["id"]: one for one in pending}
    assert by_id[text_id]["shownInFull"] and long_prose in by_id[text_id]["content"]
    assert '"changes"' in by_id[text_id]["content"]
    assert by_id[removal]["shownInFull"] and '"before"' in by_id[removal]["content"]
    text = auto_step.brief(goal="续写", step=1, max_steps=3, rounds=[], directions=[], pending=pending)
    assert f"改动内容：{by_id[text_id]['content']}" in text
    assert auto_step.CONTENT_NOT_SHOWN not in text


def test_a_proposal_that_does_not_fit_is_marked_and_the_backend_will_not_adopt_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：总量放不下的那一条标「内容没有全部给出」、不给内容；替身拍了采纳，后端挡下（`content_not_shown`），提议照旧待定；放得下的那一条照常采纳。
    变异点：只写在提示词里、后端不挡。"""
    _round(seeded)
    small = agent_tools.propose_time_point_remove(str(seeded), THREAD, "r1", "t0", "用不上了")["item"]["id"]
    big = _insert(seeded, "雨落到第三更才停，巷子里没有人。" * 200)
    monkeypatch.setattr(auto_step, "CONTENT_LIMIT", 2000)
    pending = auto_step.pending_proposals(str(seeded), THREAD)
    by_id = {one["id"]: one for one in pending}
    assert by_id[small]["shownInFull"] and not by_id[big]["shownInFull"] and by_id[big]["content"] is None
    text = auto_step.brief(goal="续写", step=1, max_steps=3, rounds=[], directions=[], pending=pending)
    assert auto_step.CONTENT_NOT_SHOWN in text

    done = auto_step.adopt_on_backend(str(seeded), THREAD, [{"itemId": big, "decision": "adopt"}, {"itemId": small, "decision": "adopt"}],
                                      pending, None)
    assert done[big]["outcome"] == "refused" and done[big]["code"] == auto_step.CONTENT_NOT_SHOWN_CODE
    assert done[small]["outcome"] == "adopted"
    status = {one["id"]: one["status"] for one in list_thread_items(seeded, THREAD)}
    assert status[big] == "pending" and status[small] == "adopted"
