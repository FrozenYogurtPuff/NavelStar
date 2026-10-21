"""建期待线、单元故事线时整份传给 template 的现成字段表（作者 10-21）。

作者原话：「期待卡和故事卡，我的理解是，能不能直接在skill里给个现成模板，指导ai在建立故事线的时候，通过字段之类的方式直接加进去直接选，
不需要去动底层的内容吧。」「期待卡和故事卡的行为要一样，你的方案要同时给这两种都兼容」。预设（`field_templates.PRESETS`）不动。

- 两份字段表（『期待卡』`refs/期待账字段表.md`、『故事卡』`refs/单元故事字段表.md`）写法一样，里面那段 json 就是 `propose_story_line`
  的 template 收的数组 `[{name, type, options}]`；
- 「期待卡」单选，选项 = 期待卡总表的每一行「组.号 卡名」，按表里先后，85 个；「故事卡」多选，选项 = 故事卡六份卡单里每张卡带层名
  「层·卡名」，91 个（大卡、中卡同名的 10 张两层各一个；构造卡两张「装B」后面带线名；取向卡不进——它落人物卡，不落计划节点，
  CONTROL 10-21）；
- 别的字段和对应预设那几格逐字相等，两边不许漂；
- 走真入口：模型调 `propose_story_line` add 带整份字段表 → 提议里线的模板；节点按选项文字填值、选项外的拒；作者采纳写进书里读回来。
"""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import field_templates
from backend.app import create_app
from backend.skills import READ_LIMIT, read_skill
from backend.tests.test_line_fields import _dispatch, _package

SKILLS = Path(__file__).resolve().parents[1] / "builtin_skills"
EXPECTATION_TABLE = SKILLS / "期待卡" / "refs" / "期待账字段表.md"
STORY_TABLE = SKILLS / "故事卡" / "refs" / "单元故事字段表.md"
STORY_REFS = SKILLS / "故事卡" / "refs"

_JSON_BLOCK = re.compile(r"^```json\n(.*?)^```$", re.DOTALL | re.MULTILINE)
# 期待卡总表的卡行：| 卡号 | 卡名 | 笔记名 | …（卡号「组.号」）。
_CARD_ROW = re.compile(r"^\| (\d+\.\d+) \| ([^|]+?) \|", re.MULTILINE)
# 故事卡卡单的卡标题：「### 卡名 ↑（层）」，箭头只有大卡、中卡、小卡有。
_CARD_HEADING = re.compile(r"### (.+?)(?: [↑↓]+)?（(.+)）")

# 取向卡（12 张）不进：『故事卡』技能自己说它落在人物卡上（配合『人设』），不落在计划节点上（CONTROL 10-21）。
LAYER_COUNTS = {"大卡": 12, "中卡": 28, "小卡": 25, "构造卡": 13, "技法卡": 13}


def _table(path: Path) -> list[dict[str, Any]]:
    blocks = _JSON_BLOCK.findall(path.read_text(encoding="utf-8"))
    assert len(blocks) == 1, f"{path.name} 里要正好一段 ```json：{len(blocks)} 段"
    table = json.loads(blocks[0])
    assert isinstance(table, list)
    for field in table:
        assert set(field) == {"name", "type", "options"}, field
        assert field["type"] in field_templates.FIELD_TYPES and all(isinstance(option, str) for option in field["options"]), field
    return table


def _field(table: list[dict[str, Any]], name: str) -> dict[str, Any]:
    return next(field for field in table if field["name"] == name)


def _expectation_cards() -> list[str]:
    """期待卡总表的每一行，「组.号 卡名」；4.4 卡名后那句「（卡面原样）」是表里的注，不是卡名。"""
    text = (SKILLS / "期待卡" / "refs" / "期待卡总表.md").read_text(encoding="utf-8")
    return [f"{number} {name.removesuffix('（卡面原样）')}" for number, name in _CARD_ROW.findall(text)]


def _headings(name: str) -> list[tuple[str, str]]:
    """一份卡单里每张卡：(卡名, 括号里的层)。每个三级标题都要认得出，认不出的不悄悄跳过。"""
    found = []
    for line in (STORY_REFS / name).read_text(encoding="utf-8").splitlines():
        if line.startswith("### "):
            match = _CARD_HEADING.fullmatch(line)
            assert match, f"{name} 里认不出的卡标题：{line}"
            found.append((match.group(1), match.group(2)))
    return found


def _story_cards() -> list[str]:
    """五份卡单按层排：大卡、中卡（同名的 10 张两层各一个）、小卡（事业、感情）、构造卡（同名的两张带线名）、技法卡。取向卡不进（见 `LAYER_COUNTS`）。"""
    big_and_mid = _headings("大卡中卡.md")
    assert {layer for _, layer in big_and_mid} == {"大卡·中卡", "大卡", "中卡"}
    small = _headings("小卡-事业线.md") + _headings("小卡-感情线.md")
    assert {layer for _, layer in small} == {"小卡·事业线", "小卡·感情线"}
    structure = _headings("构造卡.md")
    lines = [layer.removeprefix("构造卡·").split(" ")[0] for _, layer in structure]
    assert set(lines) == {"事业线", "感情线"}
    names = Counter(name for name, _ in structure)
    technique = _headings("技法卡.md")
    assert {layer for _, layer in technique} == {"技法卡"}
    return [
        *(f"大卡·{name}" for name, layer in big_and_mid if "大卡" in layer.split("·")),
        *(f"中卡·{name}" for name, layer in big_and_mid if "中卡" in layer.split("·")),
        *(f"小卡·{name}" for name, _ in small),
        *(f"构造卡·{name}（{line}）" if names[name] > 1 else f"构造卡·{name}" for (name, _), line in zip(structure, lines, strict=True)),
        *(f"技法卡·{name}" for name, _ in technique),
    ]


# ---------------------------------------------------------------------------
# 两份字段表本身
# ---------------------------------------------------------------------------


def test_both_tables_are_written_the_same_way_and_fit_one_read() -> None:
    texts = {path: path.read_text(encoding="utf-8") for path in (EXPECTATION_TABLE, STORY_TABLE)}
    sections = {path: [line for line in text.splitlines() if line.startswith("## ")] for path, text in texts.items()}
    assert sections[EXPECTATION_TABLE] == sections[STORY_TABLE] == ["## 怎么用", "## 字段表"]
    for text in texts.values():
        assert len(text) < READ_LIMIT // 2


def test_the_expectation_table_offers_every_card_of_the_summary_as_one_single_choice() -> None:
    cards = _expectation_cards()
    assert len(cards) == 85
    field = _field(_table(EXPECTATION_TABLE), "期待卡")
    assert field["type"] == "single"
    assert field["options"] == cards
    assert len({field_templates.fold(option) for option in field["options"]}) == 85
    assert "1.5 冲突必爆" in field["options"] and "4.4 暖昧受阻" in field["options"]


def test_the_story_table_offers_every_card_with_its_layer_as_one_multi_choice() -> None:
    cards = _story_cards()
    field = _field(_table(STORY_TABLE), "故事卡")
    assert field["type"] == "multi"
    assert field["options"] == cards
    assert Counter(option.split("·")[0] for option in field["options"]) == LAYER_COUNTS
    assert len(field["options"]) == sum(LAYER_COUNTS.values()) == 91
    assert len({field_templates.fold(option) for option in field["options"]}) == 91
    # 取向卡一张都没有（哪天有人照着六份卡单补回去，这一句红）。
    assert not [option for option in field["options"] if option.startswith("取向卡")]
    # 大卡、中卡同名的 10 张两层各一个；构造卡两张「装B」带线名，和小卡同名的（好感变化、争风吃醋）靠层名分开。
    assert {"大卡·崛起之路", "中卡·崛起之路", "构造卡·装B（事业线）", "构造卡·装B（感情线）", "小卡·争风吃醋", "构造卡·争风吃醋"} <= set(field["options"])


@pytest.mark.parametrize(("path", "preset", "card_field"), [
    (EXPECTATION_TABLE, "期待账", "期待卡"),
    (STORY_TABLE, "单元故事", "故事卡"),
], ids=["期待账", "单元故事"])
def test_the_other_fields_are_the_presets_word_for_word(path: Path, preset: str, card_field: str) -> None:
    """字段表和预设同样几个字段、同样先后；卡那一格预设是任意值、字段表是选项，别的几格（名字、类型、选项）逐字相等。"""
    table = _table(path)
    fields = field_templates.preset_named(preset)
    assert fields is not None
    assert [field["name"] for field in table] == [field["name"] for field in fields["fields"]]
    for mine, theirs in zip(table, fields["fields"], strict=True):
        if mine["name"] == card_field:
            assert (theirs["type"], theirs["options"]) == ("text", [])
        else:
            assert mine == theirs


@pytest.mark.parametrize("path", [EXPECTATION_TABLE, STORY_TABLE], ids=["期待账", "单元故事"])
def test_each_table_mints_into_a_valid_stored_template(path: Path) -> None:
    """`propose_story_line` add 收到字段表时走的那一步（`template_from_names`：铸 id，再过 `normalize_template`）。"""
    table = _table(path)
    minted = field_templates.template_from_names(table)
    assert field_templates.normalize_template(minted) == minted
    assert [field_templates.field_for_reader(field) for field in minted] == table


def test_read_skill_hands_over_each_table_whole(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    for skill, path in (("期待卡", EXPECTATION_TABLE), ("故事卡", STORY_TABLE)):
        result = read_skill(None, skill, f"refs/{path.name}")
        assert result == {"found": True, "name": skill, "body": path.read_text(encoding="utf-8")}


def test_the_story_line_tool_points_the_model_at_both_tables() -> None:
    """模型看到的 `propose_story_line` 说明（add / set_template 两条 action 和 template 那一格）都指着两份字段表。"""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_story_line"]
    template = str(tool.function_schema.json_schema["properties"]["template"]["description"])
    actions = agent_module.PROPOSE_ACTIONS["propose_story_line"][1]
    for text in (tool.description or "", template, actions["add"], actions["set_template"]):
        # 认路径，不认前后的措辞（action 那两条里不许带全角括号：非法 action 的报错按「action（参数）」列，带了就拆不开，见
        # `test_propose_action_errors.py`）。
        assert "refs/期待账字段表.md" in text and "refs/单元故事字段表.md" in text, text


# ---------------------------------------------------------------------------
# 走真入口：建线 → 节点按选项文字填 → 采纳读回来
# ---------------------------------------------------------------------------


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def test_the_model_builds_both_lines_with_the_tables_and_picks_cards_by_option_text(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    package = _package(client)
    lines = _dispatch(package, monkeypatch, "field-tables", [
        ("propose_story_line", {"action": "add", "title": "期待线", "description": "期待账：记每个期待的埋和兑现", "template": _table(EXPECTATION_TABLE), "rationale": "r"}),
        ("propose_story_line", {"action": "add", "title": "单元故事线", "description": "这一卷的单元故事", "template": _table(STORY_TABLE), "rationale": "r"}),
    ])
    assert all("error" not in result for result in lines), lines
    expectation, story = (result["item"]["payload"] for result in lines)
    assert [field["name"] for field in expectation["fields"]] == ["类型", "期待卡", "阶段", "尺度"]
    expectation_card = _field(expectation["fields"], "期待卡")
    assert expectation_card["type"] == "single"
    assert [option["label"] for option in expectation_card["options"]] == _expectation_cards()
    assert len(expectation_card["options"]) == 85
    assert [field["name"] for field in story["fields"]] == ["结构", "故事卡"]
    story_card = _field(story["fields"], "故事卡")
    assert story_card["type"] == "multi"
    assert [option["label"] for option in story_card["options"]] == _story_cards()
    assert len(story_card["options"]) == 91

    nodes = _dispatch(package, monkeypatch, "field-tables", [
        ("propose_plan_node", {"action": "add", "line_id": expectation["id"], "title": "寒霜剑克制火灵宗主", "body": "读者期待的场面",
                               "fields": {"类型": "确定", "期待卡": "3.10 对症之药", "阶段": "埋", "尺度": "长线"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "add", "line_id": story["id"], "title": "秘境里因祸得福", "body": "这一段的安排",
                               "fields": {"结构": "七步法", "故事卡": ["小卡·因祸得福", "中卡·秘境探索"]}, "rationale": "r"}),
        ("propose_plan_node", {"action": "add", "line_id": expectation["id"], "title": "打脸", "body": "这一段的安排",
                               "fields": {"期待卡": "打脸预定"}, "rationale": "r"}),
    ], run="run2")
    picked_expectation, picked_story, outside = nodes
    assert field_templates.values_to_names(expectation["fields"], picked_expectation["item"]["payload"]["values"]) == {
        "类型": "确定", "期待卡": "3.10 对症之药", "阶段": "埋", "尺度": "长线",
    }
    # 多选按选项表次序存：中卡在小卡前面。
    assert field_templates.values_to_names(story["fields"], picked_story["item"]["payload"]["values"]) == {
        "结构": "七步法", "故事卡": ["中卡·秘境探索", "小卡·因祸得福"],
    }
    # 选项外的拒，回话逐字列出合法选项，模型照着改（笔记名「打脸预定」就是 2.6 天然克制）。
    assert outside["error"] == "invalid_target"
    assert "「打脸预定」不在选项里" in outside["message"] and "2.6 天然克制" in outside["message"]

    # 作者采纳：前端照提议把线连模板写进书里，GET /work 读回来一样。
    for position, line in enumerate((expectation, story), start=2):
        response = client.post("/story-lines", json={
            "id": line["id"], "position": position, "title": line["title"], "color": line["color"],
            "description": line["description"], "fields": line["fields"],
        })
        assert response.status_code == 200, response.text
    stored = {line["id"]: line["fields"] for line in client.get("/work").json()["lines"]}
    assert stored[expectation["id"]] == expectation["fields"]
    assert stored[story["id"]] == story["fields"]
