"""模型把工具参数里的换行多转义了一层（作者 10-12：「朋友发给了我他的data文件夹，他的输出中正文、换行被错误转义了，请帮助排查原因，这是否是工具的bug」）。

朋友那本书的 AI 是 Gemini 2.5 Flash（Google 的 OpenAI 兼容口）：propose_text_change 的 new_text 在原始参数 JSON 里把换行写成 `\\\\n`，
解出来是反斜杠 + n，原样进了提议、采纳后进了书。工具入口认出这一种、还原成真的字（`agent._unescaped`，CONTROL 10-12 定）：这一个参数里
一个真换行都没有、又至少有一处字面的「\\n」才算；混着的、正常的不动。

每一路都走产品入口（`POST /agent/chat`），模型换成照稿子出工具调用的 `FunctionModel`。**原始参数字符串是手写的**（`r"..."`）：里面
的 `\\\\n` 就是模型发来的那两个反斜杠 + n，不经 json.dumps 替我们转义。
"""
from __future__ import annotations

import json
import logging
import sqlite3
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend.app import create_app
from backend.change_set import list_items

THREAD = "work~01DOUBLEESCAPEDARGS000001"
LITERAL = "\\n"  # 字面的「\n」：反斜杠 + n
# 产品日志挂在 uvicorn.error 上（`agent._ARGS_LOG`）。
LOGGER = "uvicorn.error"

# 第三章（c3）里的原文：段与段之间是一个空行（两个真换行）。
C3_P1 = "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。"
C3_P3 = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。"
C3_P5 = "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」"
C3_P7 = "「报。」沈砚把信收进袖里，「先报火班，再报我。」"
C3_P9 = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。沈砚没有立刻回值房。他在想那张纸——以及纸背后那个人为什么此刻才肯让他看见。"


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _raw(arguments: dict[str, Any], **escaped: str) -> str:
    """原始参数字符串。`escaped` 那几格是**手写的 JSON 字符串内容**，原样拼进去（里面的 `\\\\n` 就是模型写的两个反斜杠 + n）；
    其余几格照常 json.dumps。"""
    head = json.dumps(arguments, ensure_ascii=False)[:-1]
    tail = "".join(f', "{name}": "{value}"' for name, value in escaped.items())
    return f"{head}{tail}}}"


class _Round:
    """一轮：第一次回复把几个工具调用（工具名, 原始参数字符串）并排发完，第二次说一句收住；记下每个工具回的话（按 tool_call_id）。"""

    def __init__(self, calls: list[tuple[str, str]]) -> None:
        self.calls = calls
        self.returns: dict[str, Any] = {}
        self.turn = 0

    def model(self) -> Any:
        from pydantic_ai.models.function import DeltaToolCall, FunctionModel

        async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
            self.turn += 1
            if self.turn == 1:
                yield {index: DeltaToolCall(name=name, json_args=raw, tool_call_id=f"call-{index}")
                       for index, (name, raw) in enumerate(self.calls)}
                return
            for message in messages:
                for part in getattr(message, "parts", []):
                    if getattr(part, "part_kind", None) == "tool-return":
                        self.returns[part.tool_call_id] = part.content
            yield "记好了。"

        return FunctionModel(stream_function=stream)


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, calls: list[tuple[str, str]]) -> _Round:
    round_ = _Round(calls)
    monkeypatch.setattr(agent_module, "configured_model", round_.model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"})},
        json={"threadId": THREAD, "runId": f"run-{time.monotonic_ns()}",
              "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": "直接提供新版正文内容。"}],
              "tools": [], "context": [], "forwardedProps": {"contextText": ""}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]
    assert len(round_.returns) == len(calls), round_.returns
    for call_id, returned in round_.returns.items():
        assert isinstance(returned, dict) and "error" not in returned, (call_id, returned)
    return round_


def _strings(value: Any) -> Iterator[str]:
    """一份 JSON 值里所有的字符串（键不算）。"""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for inner in value.values():
            yield from _strings(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _strings(inner)


def _unescape_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records
            if record.name == LOGGER and record.getMessage().startswith("agent args unescaped:")]


def _tool_call_rows(package: Path) -> list[tuple[str, str]]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return list(conn.execute("SELECT tool_name, arguments_json FROM tool_call ORDER BY id"))


def _recorded_tool_call_parts(package: Path) -> list[Any]:
    """messages_json 里模型那几次回复的 ToolCallPart.args（原样）。"""
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        rows = [json.loads(row[0]) for row in conn.execute("SELECT messages_json FROM round")]
    return [part["args"] for messages in rows for message in messages for part in message.get("parts", [])
            if part.get("part_kind") == "tool-call"]


# ---------------------------------------------------------------------------
# 正文：朋友那一种
# ---------------------------------------------------------------------------


NEW_TEXT = "新的第一段。\n新的第二段。\n新的第三段。"
# 模型发来的原始参数串里，new_text 那一格写成这样：每个换行是两个反斜杠 + n（JSON 里「一个反斜杠 + n」的写法）。
NEW_TEXT_RAW = r"新的第一段。\\n新的第二段。\\n新的第三段。"
# 记进提议的那一份：还原成真换行以后，再照第三章原来的样子排——c3 段与段之间空一行，AI 写的段间也空一行（AINOBLANK，作者 11-19「看这一章原来的样子」，
# `agent_tools.chapter_spaced`）。还原那一步只管 `\\n` → 换行；段间空不空行是后面排的。
NEW_TEXT_STORED = "新的第一段。\n\n新的第二段。\n\n新的第三段。"


def _text_change_raw() -> str:
    raw = _raw({"chapter_id": "c3", "action": "replace_exact", "exact_text": C3_P1, "rationale": "照作者的话重写开头"},
               new_text=NEW_TEXT_RAW)
    # 稿子自己先核一遍：模型写的是 `\\n`、一个 JSON 里的真换行（`\n` 那种写法）都没有；解出来是字面的反斜杠 + n。
    assert raw.count("\\\\n") == 2 and raw.replace("\\\\n", "").count("\\n") == 0
    assert json.loads(raw)["new_text"] == NEW_TEXT.replace("\n", LITERAL)
    return raw


def test_double_escaped_new_text_is_stored_with_real_newlines(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw = _text_change_raw()
    _say(client, monkeypatch, [("propose_text_change", raw)])

    [item] = list_items(seeded)
    assert item["kind"] == "text.replace"
    assert item["payload"]["text"] == NEW_TEXT_STORED
    assert all(LITERAL not in text for text in _strings(item["payload"]))
    # 模型的原话照旧：messages_json 里的 ToolCallPart.args 是那一串原样；tool_call 表里那一份是工具建的 args（解析过的模型原话），也照旧。
    assert _recorded_tool_call_parts(seeded) == [raw]
    [(name, arguments_json)] = _tool_call_rows(seeded)
    assert name == "propose_text_change"
    assert json.loads(arguments_json)["new_text"] == NEW_TEXT.replace("\n", LITERAL)


def test_adopting_the_restored_text_change_writes_real_newlines_into_the_chapter(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _say(client, monkeypatch, [("propose_text_change", _text_change_raw())])
    [item] = list_items(seeded)

    # 前端照点「应用」那条路：按提议把那一段原文换掉、写进这一章，再记成已采纳（写了什么记在采纳记录里）。
    before = next(chapter for chapter in client.get("/work").json()["chapters"] if chapter["id"] == "c3")["text"]
    assert before.count(item["target"]["anchor"]) == 1
    after = before.replace(item["target"]["anchor"], item["payload"]["text"])
    assert client.put("/chapters/c3/text", json={"text": after}).status_code == 200
    adopted = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {
        "kind": "chapter", "chapterId": "c3", "before": item["target"]["anchor"], "after": item["payload"]["text"],
        "contextBefore": "", "contextAfter": "",
    }})
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["application"]["after"] == NEW_TEXT_STORED

    chapter = next(chapter for chapter in client.get("/work").json()["chapters"] if chapter["id"] == "c3")
    assert chapter["text"].startswith(NEW_TEXT_STORED + "\n\n" + "信是用旧年的青绫纸封的。")
    assert LITERAL not in chapter["text"]


def test_restoring_logs_one_line_with_counts_and_no_content(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger=LOGGER)
    _say(client, monkeypatch, [("propose_text_change", _text_change_raw())])

    assert _unescape_lines(caplog) == ["agent args unescaped: tool=propose_text_change field=new_text count=2"]
    logged = "\n".join(record.getMessage() for record in caplog.records)
    for content in ("新的第一段", "新的第二段", "雨落到第三更", "照作者的话"):
        assert content not in logged


# ---------------------------------------------------------------------------
# 别的工具、一行的字段、混着的、正常的
# ---------------------------------------------------------------------------


def test_double_escaped_material_body_is_restored(client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    raw = _raw({"action": "add", "title": "城门规矩", "use_when": "写到城门时", "rationale": "写城门要用"},
               body=r"三更闭门。\\n五更开门。\\n夜里叩门的先报名姓。")
    _say(client, monkeypatch, [("propose_material", raw)])

    [item] = list_items(seeded)
    assert item["kind"] == "material.add"
    assert item["payload"]["body"] == "三更闭门。\n五更开门。\n夜里叩门的先报名姓。"
    assert all(LITERAL not in text for text in _strings(item["payload"]))


def test_a_one_line_title_keeps_its_literal_backslash_n(client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一个调用里：章纲（成段的）还原，章名（一行的）带着字面的「\\n」原样记下。"""
    raw = _raw({"action": "add", "rationale": "补一章"}, title=r"南市\\n火起", outline=r"火起。\\n沈砚赶到。")
    _say(client, monkeypatch, [("propose_chapter", raw)])

    [item] = list_items(seeded)
    assert item["kind"] == "chapter.add"
    assert item["payload"]["title"] == "南市" + LITERAL + "火起"
    assert item["payload"]["outline"] == "火起。\n沈砚赶到。"


def test_mixed_real_and_literal_newlines_are_left_alone(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """有真换行（JSON 里的 `\\n`）、又有一处字面的（JSON 里的 `\\\\n`）：说不准哪个是本意，还原那一步一个字不动（字面的「\\n」照留）。
    那个真换行是分段：c3 段间空一行，记下的那一份照这一章排成段间一个空行（AINOBLANK）。"""
    caplog.set_level(logging.INFO, logger=LOGGER)
    raw = _raw({"chapter_id": "c3", "action": "replace_exact", "exact_text": C3_P1, "rationale": "改开头"},
               new_text=r"第一段。\n第二段里写着 C:\\new 这个路径。")
    sent = json.loads(raw)["new_text"]
    assert "\n" in sent and LITERAL in sent
    _say(client, monkeypatch, [("propose_text_change", raw)])

    [item] = list_items(seeded)
    assert item["payload"]["text"] == "第一段。\n\n第二段里写着 C:" + LITERAL + "ew 这个路径。"
    assert _unescape_lines(caplog) == []


def test_a_real_carriage_return_counts_as_a_real_newline(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """只有真 \\r（JSON 里的 `\\r`，没有真 \\n）、又有一处字面的 \\n（JSON 里的 `\\\\n`）：\\r 也算真换行，照「混着的」不还原（`agent._unescaped`）。
    记下的那一份里 \\r 是一处分段：换成 \\n、照 c3 的样子段间空一行（AINOBLANK，`agent_tools._unified_breaks`）；字面的「\\n」照留。"""
    caplog.set_level(logging.INFO, logger=LOGGER)
    raw = _raw({"chapter_id": "c3", "action": "replace_exact", "exact_text": C3_P1, "rationale": "改开头"},
               new_text=r"第一段。\r第二段里写着 C:\\new 这个路径。")
    sent = json.loads(raw)["new_text"]
    assert "\r" in sent and "\n" not in sent and LITERAL in sent
    _say(client, monkeypatch, [("propose_text_change", raw)])

    [item] = list_items(seeded)
    assert item["payload"]["text"] == "第一段。\n\n第二段里写着 C:" + LITERAL + "ew 这个路径。"
    assert _unescape_lines(caplog) == []


def test_ordinary_text_with_real_newlines_keeps_every_character(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """正常的（真换行、制表符、引号）不还原：段里的字逐字节照留；段与段之间照 c3 的样子排成正好一个空行（AINOBLANK：原来第 1、2 段之间空一行、
    第 2、3 段之间不空，记下的两处都是一个空行）。"""
    caplog.set_level(logging.INFO, logger=LOGGER)
    sent = "第一段。\n\n第二段，「引号」\t和制表符。\n第三段。"
    raw = json.dumps({"chapter_id": "c3", "action": "replace_exact", "exact_text": C3_P1, "new_text": sent, "rationale": "改开头"},
                     ensure_ascii=False)
    _say(client, monkeypatch, [("propose_text_change", raw)])

    stored = "第一段。\n\n第二段，「引号」\t和制表符。\n\n第三段。"

    [item] = list_items(seeded)
    assert item["payload"]["text"].encode("utf-8") == stored.encode("utf-8")
    assert _unescape_lines(caplog) == []


# ---------------------------------------------------------------------------
# 参数表：每个工具里装成段文字的那几格都过共用函数
# ---------------------------------------------------------------------------


def _with_text_fields(client: TestClient, seeded: Path) -> None:
    """字段值那三格要一个带「任意值」字段的分类 / 线。"""
    for kind, name, field_id in (("concept", "门派", "01JD0E00000000000000000001"), ("relation", "师门", "01JD0E00000000000000000002")):
        created = client.post("/card-categories", json={"kind": kind, "name": name, "fields": [
            {"id": field_id, "name": "来历", "type": "text", "options": []},
        ]})
        assert created.status_code == 200, created.text
    response = client.patch("/story-lines/l1", json={"fields": [{"id": "01JD0E00000000000000000003", "name": "备注", "type": "text", "options": []}]})
    assert response.status_code == 200, response.text


# 第三章已经被 b4、b5、b6 三个节拍铺满（b6 一直到末尾），新节拍的范围放不进去：划在第四章（样书里是空的）先写好的两段上。
C4_TEXT = "南市起火。\n\n许捕头先到。"


# 一格一行：工具、那一格、别的参数、那一格还原后应有的字。最后一列为 True 的是要在正文里找的原文（不记进提议，找得到才记得进去）。
TABLE: list[tuple[str, str, dict[str, Any], str, bool]] = [
    ("propose_text_change", "new_text", {"chapter_id": "c3", "action": "replace_exact", "exact_text": C3_P1}, "甲。\n乙。", False),
    ("propose_text_change", "exact_text", {"chapter_id": "c3", "action": "replace_exact", "new_text": "改过的一句。"},
     f"{C3_P7}\n\n{C3_P9[:7]}", True),
    ("propose_writing_rule", "text", {}, "第三人称。\n不写心理独白。", False),
    ("propose_material", "body", {"action": "add", "title": "城门规矩", "use_when": "写到城门时"}, "三更闭门。\n五更开门。", False),
    # 笔记正文（G 单，10-15）。
    ("propose_note", "body", {"action": "add"}, "南市火起。\n去查城门。", False),
    ("propose_chapter", "text", {"action": "add", "title": "南市"}, "火起。\n沈砚赶到。", False),
    ("propose_chapter", "outline", {"action": "add", "title": "南市"}, "火起。\n沈砚赶到。", False),
    ("propose_outline", "outline", {"scope": "chapter", "id": "c1"}, "沈砚入司。\n夜试。", False),
    ("propose_story_line", "description", {"action": "add", "title": "感情线"}, "记两人怎么走近。\n每卷一次波折。", False),
    ("propose_volume", "outline", {"action": "add", "title": "卷三"}, "南市大火。\n旧案重启。", False),
    # 「门派」由 `_with_text_fields` 建好了（propose_card 那一行用），这里另起一个名字。
    ("propose_card_category", "description", {"action": "add", "kind": "concept", "name": "宗门"}, "江湖上的宗门。\n一宗一张卡。", False),
    ("propose_card_category", "template", {"action": "add", "kind": "concept", "name": "宗门"}, "开山祖师：\n镇派绝学：", False),
    # 拆章的点要落在两个节拍之间：第 3 段开头是 b4、b5 的交界。
    ("propose_chapter_structure", "split_at_text", {"action": "split", "ids": ["c3"], "new_title": "下半"},
     f"{C3_P3}\n\n{C3_P5[:5]}", True),
    ("propose_beat", "range_text", {"action": "add", "chapter_id": "c4", "title": "起火"}, C4_TEXT, True),
    # b6 盖着第三章第 5 段往后；从第 7 段开头拆。
    ("propose_beat_structure", "split_at_text", {"action": "split", "ids": ["b6"], "new_title": "下半"},
     f"{C3_P7}\n\n{C3_P9[:7]}", True),
    ("propose_plan_node", "body", {"action": "add", "line_id": "l1", "title": "旧案翻出"}, "沈砚在内库找到旧档。\n档上有墨点。", False),
    ("propose_plan_node", "fields", {"action": "add", "line_id": "l1", "title": "旧案翻出", "body": "找到旧档。"}, "埋。\n第十章回收。", False),
    ("propose_card", "description", {"action": "add", "title": "许捕头"}, "南市捕头。\n和沈砚不对付。", False),
    ("propose_card", "fields", {"action": "add", "title": "许捕头", "card_type": "门派"}, "出身南市。\n拜过师。", False),
    ("propose_time_point", "description", {"action": "add", "title": "城门失火"}, "三更起火。\n五更才灭。", False),
    ("propose_relation", "description", {"action": "add", "a_id": "k1", "b_id": "k4", "value": "旧识"}, "同年进的司。\n后来分开。", False),
    ("propose_relation", "fields", {"action": "add", "a_id": "k1", "b_id": "k4", "value": "旧识", "card_type": "师门"},
     "同一个师父。\n先后入门。", False),
]
# 记下的那一份不是还原后的原字的那几格：正文改到 c3（段间空一行）的，照这一章排成段间一个空行（AINOBLANK）。别的格记的就是还原后的字。
STORED: dict[tuple[str, str], str] = {("propose_text_change", "new_text"): "甲。\n\n乙。"}


@pytest.mark.parametrize(("tool", "field", "arguments", "restored", "quoted"), TABLE, ids=[f"{row[0]}.{row[1]}" for row in TABLE])
def test_every_paragraph_argument_goes_through_the_shared_restore(
    client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
    tool: str, field: str, arguments: dict[str, Any], restored: str, quoted: bool,
) -> None:
    _with_text_fields(client, seeded)
    if tool == "propose_beat":
        assert client.put("/chapters/c4/text", json={"text": C4_TEXT}).status_code == 200
    caplog.set_level(logging.INFO, logger=LOGGER)
    escaped = restored.replace("\n", "\\\\n")  # JSON 里「一个反斜杠 + n」的写法
    name = "备注" if tool == "propose_plan_node" else "来历"
    if field == "fields":
        raw = _raw({**arguments, "rationale": "要用"})[:-1] + f', "fields": {{"{name}": "{escaped}"}}}}'
    else:
        raw = _raw({**arguments, "rationale": "要用"}, **{field: escaped})
    decoded = json.loads(raw)
    assert (decoded["fields"][name] if field == "fields" else decoded[field]) == restored.replace("\n", LITERAL)
    _say(client, monkeypatch, [(tool, raw)])

    [item] = list_items(seeded)
    strings = list(_strings(item["payload"]))
    assert all(LITERAL not in text for text in strings), item["payload"]
    if not quoted:
        assert STORED.get((tool, field), restored) in strings, item["payload"]
    assert _unescape_lines(caplog) == [f"agent args unescaped: tool={tool} field={field} count={restored.count(chr(10))}"]


# ---------------------------------------------------------------------------
# 还原规则本身
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("sent", "stored"), [
    # 只还原这五样：\r\n、\n → 换行，\t → 制表符，\" → "，\\ → \；别的反斜杠序列原样。
    ("a\\r\\nb\\nc\\td\\\"e\\\\f", "a\nb\nc\td\"e\\f"),
    ("a\\nb\\u4e2d\\rc\\/d\\x", "a\nb\\u4e2d\\rc\\/d\\x"),
    # 两个反斜杠 + n：先吃掉 \\ 成一个反斜杠，n 照旧是字母。只有它、没有单个的 \n：不算多转义，一个字不动。
    ("C:\\\\new\\\\name", "C:\\\\new\\\\name"),
    ("第一段\\n路径 C:\\\\new", "第一段\n路径 C:\\new"),
    # 没有字面的 \n（只有 \t、\"）：不算多转义。
    ("a\\tb\\\"c", "a\\tb\\\"c"),
])
def test_the_restore_rule(sent: str, stored: str) -> None:
    assert agent_module._unescaped("propose_material", "body", sent) == stored
