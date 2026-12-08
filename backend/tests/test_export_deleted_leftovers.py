"""导出不带已删除的轮次时，交接单和全自动那几步里留着的原话也去掉（单子 order-export-deleted-leftovers，EXPORTDEBUG 报告第 4 节 a、b；
`package_transfer._drop_handoffs` / `_drop_auto_steps`）。

书照产品存下的形状搭：轮次走 `collab.save_round`（替身说的那几轮带 `auto`，同 `agent.dispatch` 交来的 `{runId, step}`），交接单走
`handoff_store.draft`（同对话模型调 `draft_handoff`），替身那几步走 `collab.record_auto_step`（同 `auto_step._run_step` 的 `record`）；单删一轮、
导出、导入都走真路由。被删那几轮的字里各带一个只用 ASCII 的记号串，解开 zip **按原始字节**搜每一个文件。

- 交接单（CONTROL 定「沾了就整张去掉」）：在被删那一轮里改过的（`updated_round_id`）、被删那一轮的原话在 `author_words_json` 里、后来又被留下的
  一轮改过的（`updated_round_id` 是留下的那一轮）、在被删那一轮起草的 → 整张不在；没沾被删轮次的那一张照带。
- 全自动（整行去掉）：替身说的那一轮被删 → 产出它的那一行（`run_id` + `step`）不在；写目标那一轮被删 → 那一次全自动全部不在，同一条对话里另一次
  全自动照带；删的是第 1 步那一轮时，后面挂在留下那几轮上的几步照带；中间删过一轮再接着跑（那一步挂的不是前一轮）也对得上。
- 导入这样的包：读对话、读交接单、两个列表都不报错，少的就是该少的那几样。
- 在线的书一个字不动。
刀：交接单只看 `created_round_id`；只看 `updated_round_id`、不看原话；全自动只按 `after_round_id`；按前一轮往后数；`goal` 不管；先删产出的再认目标那一轮
（knife.zsh）。
"""
from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import handoff_store
from backend.app import create_app
from backend.collab import record_auto_step, save_round
from backend.storage import seed_package

from .conftest import book_in_works_root


def mark(name: str) -> str:
    return f"{name}-Q7ZK"


def _say(package: Path, thread: str, round_id: str, words: str, auto: tuple[str, int] | None = None) -> None:
    save_round(package, thread_id=thread, round_id=round_id, focus={"kind": "work"}, user_message=words, context_text="上下文",
               messages=[ModelResponse(parts=[TextPart(f"回答：{round_id}")])], tool_calls=[],
               auto=None if auto is None else {"runId": auto[0], "step": auto[1]})


def _step(package: Path, thread: str, run_id: str, step: int, after: str, goal: str, say: str | None) -> None:
    record_auto_step(package, thread_id=thread, after_round_id=after, run_id=run_id, step=step, goal=goal, decisions=[], dropped=[],
                     next_step={"kind": "say", "text": say, "chosenDirectionId": None} if say is not None
                     else {"kind": "stop", "reason": "目标已经达到"})


def _run(package: Path, thread: str, run_id: str, prefix: str, steps: int = 3) -> tuple[str, list[str]]:
    """一次全自动：第 0 步那一轮作者写目标（前端 `startAuto` 发的就是目标），之后每一步替身说一句、那一轮带 `{runId, step}`，最后一步停。
    回（目标，这几轮的 id：第 0 步起）。"""
    goal = f"{mark(f'GOAL-{prefix}')} 把第三章改顺"
    ids = [f"{prefix}0"]
    _say(package, thread, ids[0], goal)
    for step in range(1, steps + 1):
        said = f"{mark(f'SAID-{prefix}{step}')} 第{step}步"
        _step(package, thread, run_id, step, ids[-1], goal, said)
        ids.append(f"{prefix}{step}")
        _say(package, thread, ids[-1], said, (run_id, step))
    _step(package, thread, run_id, steps + 1, ids[-1], goal, None)
    return goal, ids


@pytest.fixture
def book(seeded: Path) -> dict[str, Any]:
    client = TestClient(create_app(seeded))

    def delete(thread: str, round_id: str) -> None:
        response = client.delete(f"/agent/threads/{thread}/rounds/{round_id}")
        assert response.status_code == 200, response.text

    # —— 交接单：每条对话三轮，单删第 2 轮。
    handoffs: dict[str, str] = {}
    for thread in ("ha", "hb", "hc", "hd"):
        for n in (1, 2, 3):
            _say(seeded, thread, f"{thread}{n}", f"{mark(f'WORDS-{thread}{n}')} 第{n}轮")
    # ha：第 1 轮起草，第 2 轮（删）里 AI 改了一版。
    one = handoff_store.draft(seeded, "ha", "ha1", {"goal": "第一版"}, f"{mark('WORDS-ha1')} 第1轮")
    handoff_store.draft(seeded, "ha", "ha2", {"goal": mark("SHEET-ha2")}, f"{mark('WORDS-ha2')} 第2轮", one["id"])
    handoffs["ha"] = str(one["id"])
    # hb：第 1 轮起草，第 2 轮（删）改过，第 3 轮（留着）又改了一版——`updated_round_id` 是第 3 轮，第 2 轮的原话还在原话那几条里。
    one = handoff_store.draft(seeded, "hb", "hb1", {"goal": "第一版"}, f"{mark('WORDS-hb1')} 第1轮")
    handoff_store.draft(seeded, "hb", "hb2", {"goal": "第二版"}, f"{mark('WORDS-hb2')} 第2轮", one["id"])
    handoff_store.draft(seeded, "hb", "hb3", {"goal": "第三版"}, f"{mark('WORDS-hb3')} 第3轮", one["id"])
    handoffs["hb"] = str(one["id"])
    # hc：第 1 轮起草、第 3 轮改，第 2 轮（删）没碰它 → 照带。
    one = handoff_store.draft(seeded, "hc", "hc1", {"goal": mark("SHEET-hc-kept")}, f"{mark('WORDS-hc1')} 第1轮")
    handoff_store.draft(seeded, "hc", "hc3", {"goal": mark("SHEET-hc-kept")}, f"{mark('WORDS-hc3')} 第3轮", one["id"])
    handoffs["hc"] = str(one["id"])
    # hd：在第 2 轮（删）起草（原来就去掉的那一种）。
    one = handoff_store.draft(seeded, "hd", "hd2", {"goal": mark("SHEET-hd2")}, f"{mark('WORDS-hd2')} 第2轮")
    handoffs["hd"] = str(one["id"])
    for thread in ("ha", "hb", "hc", "hd"):
        delete(thread, f"{thread}2")

    # —— 全自动。
    runs: dict[str, tuple[str, list[str]]] = {}
    runs["ta"] = _run(seeded, "ta", "run-a", "ta")   # 单删第 2 步那一轮
    delete("ta", "ta2")
    runs["te"] = _run(seeded, "te", "run-e", "te")   # 单删第 1 步那一轮
    delete("te", "te1")
    runs["tb"] = _run(seeded, "tb", "run-b", "tb")   # 单删写目标那一轮；同一条对话里后来又开了一次全自动
    runs["tb2"] = _run(seeded, "tb", "run-b2", "tbb", steps=1)
    delete("tb", "tb0")
    runs["tc"] = _run(seeded, "tc", "run-c", "tc")   # 一轮没删
    # td：第 1 步之后作者自己插了一句（tdx）又删了，第 2 步挂在第 1 步那一轮后面（那一刻最后一个显示中的轮次），不是挂在它前一轮（tdx）后面；
    # 第 2 步那一轮后来也删了。
    goal = f"{mark('GOAL-td')} 把第三章改顺"
    _say(seeded, "td", "td0", goal)
    _step(seeded, "td", "run-d", 1, "td0", goal, f"{mark('SAID-td1')} 第1步")
    _say(seeded, "td", "td1", f"{mark('SAID-td1')} 第1步", ("run-d", 1))
    _say(seeded, "td", "tdx", f"{mark('WORDS-tdx')} 作者插了一句")
    delete("td", "tdx")
    _step(seeded, "td", "run-d", 2, "td1", goal, f"{mark('SAID-td2')} 第2步")
    _say(seeded, "td", "td2", f"{mark('SAID-td2')} 第2步", ("run-d", 2))
    _step(seeded, "td", "run-d", 3, "td2", goal, None)
    _say(seeded, "td", "td3", "作者自己接着说")
    delete("td", "td2")
    runs["td"] = (goal, ["td0", "td1", "tdx", "td2", "td3"])
    return {"client": client, "handoffs": handoffs, "runs": runs, "live": seeded / "collab.sqlite3"}


def _export(client: TestClient, **query: bool) -> bytes:
    response = client.get("/packages/export", params={key: str(value).lower() for key, value in query.items()})
    assert response.status_code == 200, response.text
    return response.content


def _found(payload: bytes, marker: str) -> list[str]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return sorted(name for name in archive.namelist() if marker.encode() in archive.read(name))


def _collab_in(payload: bytes, sql: str) -> list[tuple[Any, ...]]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive, tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "collab.sqlite3"
        path.write_bytes(archive.read("collab.sqlite3"))
        with closing(sqlite3.connect(path)) as conn:
            return [tuple(row) for row in conn.execute(sql)]


def _steps(payload: bytes, thread: str) -> list[tuple[str, int]]:
    return [(str(row[0]), int(row[1])) for row in _collab_in(payload, f"SELECT run_id, step FROM auto_step WHERE thread_id='{thread}' ORDER BY run_id, step")]


def test_a_handoff_touched_by_a_left_out_round_goes_whole(book: dict[str, Any]) -> None:
    """缺省导出（单删的第 2 轮不带）：在第 2 轮里改过的（ha）、第 2 轮的原话在原话那几条里而最后一版是第 3 轮改的（hb）、在第 2 轮起草的（hd）→ 整张不在，
    第 2 轮的原话、第 2 轮改的那一版在包里搜不到。刀：只看 `created_round_id`（ha、hb 留着）；只看 `updated_round_id`、不看原话（hb 留着）。"""
    payload = _export(book["client"])
    ids = {str(row[0]) for row in _collab_in(payload, "SELECT id FROM handoff")}
    for thread in ("ha", "hb", "hd"):
        assert book["handoffs"][thread] not in ids, thread
        assert _found(payload, mark(f"WORDS-{thread}2")) == [], thread
    assert _found(payload, mark("SHEET-ha2")) == [] and _found(payload, mark("SHEET-hd2")) == []


def test_a_handoff_no_left_out_round_touched_stays_whole(book: dict[str, Any]) -> None:
    """留下的不误删：hc 在第 1 轮起草、第 3 轮改，第 2 轮（删）没碰它 → 照带，原话两条、那一版都在；ha / hb 留下的那几轮本身照带。"""
    payload = _export(book["client"])
    rows = _collab_in(payload, "SELECT id, thread_id, author_words_json, handoff_json FROM handoff")
    assert [(row[0], row[1]) for row in rows] == [(book["handoffs"]["hc"], "hc")]
    assert [one["roundId"] for one in json.loads(rows[0][2])] == ["hc1", "hc3"] and mark("SHEET-hc-kept") in rows[0][3]
    assert sorted(row[0] for row in _collab_in(payload, "SELECT id FROM round WHERE thread_id IN ('ha','hb','hc','hd')")) == [
        "ha1", "ha3", "hb1", "hb3", "hc1", "hc3", "hd1", "hd3"]


def test_a_left_out_stand_in_round_takes_the_step_that_said_it(book: dict[str, Any]) -> None:
    """替身说的那一轮被删：产出它的那一行（同一个 `run_id`、`step`，`next` 里是那一轮的原话）不在，挂在它后面的那一行也不在，别的几步照带。
    ta 删第 2 步 → 剩第 1、4 步（第 4 步是停）；td 第 2 步挂在第 1 步那一轮后面、它前一轮是作者插了又删的那一句 → 剩第 1 步。被删那几轮的原话都搜不到。
    刀：只按 `after_round_id`（ta、td 留着产出的那一行）；按前一轮往后数（td 第 2 步那一轮的前一轮是 tdx，产出它的那一行挂在 td1 后面）。"""
    payload = _export(book["client"])
    assert _steps(payload, "ta") == [("run-a", 1), ("run-a", 4)]
    assert _found(payload, mark("SAID-ta2")) == []
    assert _steps(payload, "td") == [("run-d", 1)]
    assert _found(payload, mark("SAID-td2")) == [] and _found(payload, mark("WORDS-tdx")) == []
    assert _found(payload, mark("SAID-td1")) == ["collab.sqlite3"]


def test_leaving_out_the_first_stand_in_round_keeps_the_later_steps(book: dict[str, Any]) -> None:
    """留下的不误删：te 单删第 1 步那一轮 → 第 1 步（产出它的）、第 2 步（挂在它后面的）不在，第 3、4 步照带，目标照带（写目标那一轮还在）。
    刀：先删产出的再认目标那一轮（`step` 最小那一行换成了挂在被删那一轮后面的第 2 步，整次全自动被误删）。"""
    payload = _export(book["client"])
    assert _steps(payload, "te") == [("run-e", 3), ("run-e", 4)]
    assert _found(payload, mark("SAID-te1")) == []
    assert _found(payload, mark("GOAL-te")) == ["collab.sqlite3"]


def test_a_left_out_goal_round_takes_that_whole_run(book: dict[str, Any]) -> None:
    """写目标那一轮（第 0 步）被删：那一次全自动（run-b）的几步全部不在，目标在包里搜不到；替身说的那几轮本身照带（带着 `round_auto`）。同一条对话里
    后来那一次（run-b2）、别的对话那一次（tc，一轮没删）照带。刀：`goal` 不管。"""
    payload = _export(book["client"])
    assert _steps(payload, "tb") == [("run-b2", 1), ("run-b2", 2)]
    assert _found(payload, mark("GOAL-tb")) == []
    assert _found(payload, mark("GOAL-tbb")) == ["collab.sqlite3"]
    assert sorted(row[0] for row in _collab_in(payload, "SELECT round_id FROM round_auto WHERE run_id='run-b'")) == ["tb1", "tb2", "tb3"]
    assert _steps(payload, "tc") == [("run-c", 1), ("run-c", 2), ("run-c", 3), ("run-c", 4)]


def test_everything_ticked_keeps_every_handoff_and_step(book: dict[str, Any]) -> None:
    """勾了「包含已删除的协作对话」：交接单四张、全自动每一步都在（这一单只管不带的时候）。"""
    payload = _export(book["client"], collab=True, deletedCollab=True)
    assert {str(row[0]) for row in _collab_in(payload, "SELECT id FROM handoff")} == set(book["handoffs"].values())
    assert _collab_in(payload, "SELECT COUNT(*) FROM auto_step") == [(4 * 4 + 2 + 3,)]


def test_an_imported_package_reads_fine_without_them(book: dict[str, Any], tmp_path: Path) -> None:
    """导入缺省导出的包：两个对话列表、每一条对话、每一条的交接单都 200；交接单只剩 hc 那一张，每一轮下面挂的替身那几步就是包里留下的那几步。"""
    target = book_in_works_root("moved.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
    seed_package(target)
    payload = _export(book["client"])
    imported = book["client"].post("/packages/import", params={"package": str(target)}, content=payload)
    assert imported.status_code == 200, imported.text
    other = TestClient(create_app(target))
    for path in ("/agent/threads", "/agent/manage/threads"):
        assert other.get(path).status_code == 200, path
    for thread in ("ha", "hb", "hc", "hd", "ta", "te", "tb", "tc", "td"):
        view = other.get(f"/agent/threads/{thread}")
        assert view.status_code == 200, (thread, view.text)
        managed = other.get(f"/agent/manage/threads/{thread}")
        assert managed.status_code == 200, (thread, managed.text)
        listed = other.get(f"/agent/threads/{thread}/handoffs")
        assert listed.status_code == 200, (thread, listed.text)
        assert [one["id"] for one in listed.json()] == ([book["handoffs"]["hc"]] if thread == "hc" else []), thread
        steps = [(one["runId"], one["step"]) for row in view.json()["rounds"] for one in row.get("autoSteps", [])]
        assert sorted(steps) == _steps(payload, thread), thread


def test_exporting_leaves_the_live_book_alone(book: dict[str, Any]) -> None:
    """在线的书：缺省导出、不带协作对话各导一次，协作库一个字节没变；交接单四张、全自动每一步照旧都在。"""
    live = book["live"]
    before = hashlib.sha256(live.read_bytes()).hexdigest()
    _export(book["client"])
    _export(book["client"], collab=False)
    assert hashlib.sha256(live.read_bytes()).hexdigest() == before
    with closing(sqlite3.connect(live)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM handoff").fetchone()[0] == 4
        assert conn.execute("SELECT COUNT(*) FROM auto_step").fetchone()[0] == 4 * 4 + 2 + 3
