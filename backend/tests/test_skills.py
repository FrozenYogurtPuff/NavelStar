"""技能（`docs/skills-design.md`）：扫 ``data/skills`` 和内置的 ``backend/builtin_skills``、启用状态、三条接口、``read_skill``、
系统提示「可用技能」那一段、写作守则那一项。

每一条的判据都是「让这件事坏掉，这里必须红」：扫描认不出的各给一种原因、启用状态真的落进全局设置且别的格子不丢、
``read_skill`` 的每一种拒法各自守着（``..``、绝对路径、符号链接出去是三道不同的闸，各断各的话）、系统提示只列名字和说明。

测试都在 conftest 隔开的临时运行文件夹里（``NAVELSTAR_HOME`` / ``NAVELSTAR_CONFIG_HOME``），仓库的 ``data/`` 一个字节都不碰。
内置技能缺省也指到一个空的临时目录（``NAVELSTAR_BUILTIN_SKILLS``）；问仓库里那一份的几条自己 ``delenv``。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend import skills as skills_module
from backend.app import create_app
from backend.context_list import build_context_list
from backend.settings import user_settings_path
from backend.skills import (
    BUILTIN_SKILLS_DIR_NAME,
    MISSING_DESCRIPTION,
    NO_SKILL_FILE,
    READ_LIMIT,
    SKILLS_OVERVIEW_HINT,
    SKILLS_RULE_HEAD,
    SKILLS_RULE_TAIL,
    WRITING_RULES_HEADING,
    WRITING_RULES_SKILL_ID,
    builtin_skills_root,
    list_skills,
    read_skill,
    scan_file_skills,
    skills_root,
    split_opening,
    writing_rules_body,
)
from backend.storage import load_work
from backend.tests.conftest import run_agui_dispatch
from backend.writing_rules import create_writing_rule, update_writing_rule

REPO = Path(__file__).resolve().parents[2]
SUMMARY_KEYS = {"id", "name", "description", "source", "folder", "enabled", "mode", "error", "manageIn", "ruleCount"}

FIGHT = """---
name: 打斗场面
description: 写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。
---

# 打斗

- 一招一行，别写招式名大全。
- 伤势要延续到下一场。
"""
FIGHT_BODY = "# 打斗\n\n- 一招一行，别写招式名大全。\n- 伤势要延续到下一场。"


@pytest.fixture
def root() -> Path:
    path = skills_root()
    path.mkdir(parents=True)
    return path


@pytest.fixture
def builtin() -> Path:
    """内置技能文件夹：conftest 指到的那个临时目录（不是仓库里那一份）。"""
    path = builtin_skills_root()
    assert path == Path(os.environ["NAVELSTAR_BUILTIN_SKILLS"]) and not path.is_relative_to(REPO)
    path.mkdir(parents=True)
    return path


def put_skill(
    root: Path, folder: str, text: str | None, files: dict[str, str] | None = None, newline: str = "\n",
) -> Path:
    """写字节、不走 ``write_text``：Windows 上 ``write_text`` 把 ``\\n`` 落成 ``\\r\\n``，同一条用例两个平台读到的就不是同一份。

    ``newline`` 换掉字里的 ``\\n``，写 Windows（``\\r\\n``）/ 老 Mac（``\\r``）换行的那一份。
    """
    directory = root / folder
    directory.mkdir(parents=True)
    if text is not None:
        (directory / "SKILL.md").write_bytes(text.replace("\n", newline).encode("utf-8"))
    for relative, content in (files or {}).items():
        target = directory / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content.replace("\n", newline).encode("utf-8"))
    return directory


def symlink(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except OSError as exc:  # Windows 上没有建符号链接的权限
        pytest.skip(f"建不了符号链接：{exc}")


def by_id(skills: list[Any], skill_id: str) -> Any:
    return next(skill for skill in skills if skill.id == skill_id)


# ---------------------------------------------------------------------------
# 扫描
# ---------------------------------------------------------------------------


def test_skills_live_in_the_run_folders_data_not_the_repo() -> None:
    """技能文件夹跟着运行文件夹走（``app_root()/data/skills``，小写），测试里是临时目录：仓库的 ``data/`` 是作者的真书。

    名字的大小写**只有这一句字符串比较守得住**：作者那块盘不分大小写，常量写成 ``Skills``，文件夹照样找得到、
    别的测试照样绿。
    """
    assert skills_root() == Path(os.environ["NAVELSTAR_HOME"]) / "data" / "skills"
    assert not skills_root().is_relative_to(REPO)


def test_a_good_skill_is_listed_with_its_name_description_and_body(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    [skill] = scan_file_skills()
    assert skill.summary() == {
        "id": "fight-scenes", "name": "打斗场面",
        "description": "写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。",
        "source": "file", "folder": "fight-scenes", "enabled": True, "mode": "on-demand",
        "error": None, "manageIn": None, "ruleCount": None,
    }
    assert skill.body == FIGHT_BODY


def test_a_folder_without_skill_md_is_listed_with_the_reason(root: Path) -> None:
    put_skill(root, "旧笔记", None, {"notes.md": "随手记"})
    [skill] = scan_file_skills()
    assert (skill.id, skill.name, skill.error) == ("旧笔记", "旧笔记", NO_SKILL_FILE)
    assert skill.description == "" and not skill.usable


@pytest.mark.parametrize(("text", "expected"), [
    ("name: 没有开头那一行\ndescription: x\n---\n正文", skills_module.NO_OPENING),
    ("---\nname: 没收尾\ndescription: x\n正文", skills_module.NO_CLOSING),
    ("---\nname: 好\n这一行不是一格\ndescription: x\n---\n正文", "开头那段格式不对：第 3 行看不懂"),
    ("---\ndescription: \"没闭上的引号\n---\n正文", "开头那段格式不对：第 2 行看不懂"),
    ("---\ndescription:\n  - 一\n  - 二\n---\n正文", "开头那段格式不对：description 要写成一段字"),
], ids=["no-opening", "no-closing", "stray-line", "open-quote", "description-is-a-list"])
def test_a_broken_opening_says_what_is_wrong_in_plain_words(root: Path, text: str, expected: str) -> None:
    put_skill(root, "坏的", text)
    [skill] = scan_file_skills()
    assert skill.error == expected
    assert skill.name == "坏的"
    # 认不出开头那段时正文给整份原文，作者在技能页里对着看哪里不对（开头那段读得通、只是缺格子的，正文照常去掉开头那段）。
    if not expected.endswith("要写成一段字"):
        assert skill.body == text


def test_missing_description_keeps_the_name_and_says_so(root: Path) -> None:
    put_skill(root, "dialogue", "---\nname: 对话\n---\n正文")
    [skill] = scan_file_skills()
    assert (skill.name, skill.error, skill.description) == ("对话", MISSING_DESCRIPTION, "")
    assert skill.body == "正文"


def test_name_defaults_to_the_folder_name(root: Path) -> None:
    put_skill(root, "pacing", "---\ndescription: 控制节奏时用。\n---\n正文")
    [skill] = scan_file_skills()
    assert (skill.id, skill.name, skill.error) == ("pacing", "pacing", None)


def test_errors_shown_to_the_author_never_say_yaml_or_frontmatter(root: Path) -> None:
    """``error`` 和 422 的 ``detail`` 前端原样上屏（CONTROL 补充 2）：只说「开头那段」。"""
    put_skill(root, "a", None)
    put_skill(root, "b", "no opening")
    put_skill(root, "c", "---\nname: x\n")
    put_skill(root, "d", "---\nname: x\n---\n")
    put_skill(root, "e", "---\n: x\n---\n")
    put_skill(root, "f", "---\ndescription: [a, b]\n---\n")
    errors = [skill.error for skill in scan_file_skills()]
    assert all(errors), errors
    assert not [error for error in errors if re.search(r"yaml|front ?matter|前言", str(error), re.IGNORECASE)]


def test_common_opening_shapes_from_other_tools_are_read(root: Path) -> None:
    """往别处拷来的技能（通行写法）也能直接用：引号、多行说明、下面挂子项的格子、注释、BOM、Windows 换行。"""
    put_skill(root, "quoted", '---\nname: "带引号: 的名字"\ndescription: \'单引号里的 \'\'引号\'\'\'\n---\n正文')
    put_skill(root, "folded", "---\nname: folded\ndescription: >\n  第一行\n  接着第一行\n\n  第二段\nlicense: MIT\n---\n正文")
    put_skill(root, "literal", "---\ndescription: |\n  一\n  二\n---\n正文")
    put_skill(root, "nested", "---\nname: nested # 注释\nmetadata:\n  short-description: 子项\n  tags: [a, b]\nallowed-tools:\n  - Read\ndescription: 用途：写信。Use when: letters\n---\n正文")
    put_skill(root, "plain-wrap", "---\ndescription: 一句很长的说明\n  折到了下一行\n---\n正文")
    put_skill(root, "bom", "\ufeff---\r\ndescription: 带 BOM 和 CRLF\r\n---\r\n正文\r\n第二行\r\n")
    found = {skill.id: skill for skill in scan_file_skills()}
    assert all(skill.error is None for skill in found.values()), {k: v.error for k, v in found.items()}
    assert found["quoted"].name == "带引号: 的名字"
    assert found["quoted"].description == "单引号里的 '引号'"
    assert found["folded"].description == "第一行 接着第一行 第二段"  # 说明收成一行
    assert found["literal"].description == "一 二"
    assert (found["nested"].name, found["nested"].description) == ("nested", "用途：写信。Use when: letters")
    assert found["plain-wrap"].description == "一句很长的说明 折到了下一行"
    assert found["bom"].body == "正文\n第二行"


LINE_ENDINGS = pytest.mark.parametrize("newline", ["\r\n", "\r"], ids=["crlf", "cr"])


def _read_back(
    root: Path, newline: str, text: str, files: dict[str, str] | None = None, path: str | None = None,
) -> tuple[skills_module.Skill, dict[str, Any]]:
    """同一份字按 ``newline`` 换行写成 ``skill`` 那个文件夹 →（扫出来的那一项, ``read_skill`` 回的）。读完删掉文件夹：
    几种换行用同一个文件夹名，扫出来的那一项（连 ``directory``）才能整份比。"""
    directory = put_skill(root, "skill", text, files, newline)
    try:
        [skill] = scan_file_skills()
        return skill, read_skill([], "skill", path)
    finally:
        shutil.rmtree(directory)


# 开头那段：一格折成几行（引号里折行、`>`、`|`、下面挂子项），和两种认不出的（认不出时正文给整份原文）。
OPENINGS = {
    "multi-line": (
        '---\nname: "带引号的\n  名字"\ndescription: >\n  第一行\n  接着第一行\n\n  第二段\n'
        "notes: |\n  一\n  二\nmetadata:\n  tags: [a, b]\n---\n正文"
    ),
    "no-closing": "---\nname: 没收尾\ndescription: x\n正文\n第二行",
    "stray-line": "---\nname: 好\n这一行不是一格\ndescription: x\n---\n正文",
}


@LINE_ENDINGS
@pytest.mark.parametrize("case", list(OPENINGS))
def test_an_opening_with_windows_or_old_mac_line_endings_reads_the_same_as_lf(
    root: Path, newline: str, case: str,
) -> None:
    """记事本存的 ``SKILL.md`` 是 ``\\r\\n``：开头那段认出来的、认不出时说的话和给作者看的原文，都和 ``\\n`` 那一份逐字一样。"""
    text = OPENINGS[case]
    lf = _read_back(root, "\n", text)
    assert _read_back(root, newline, text) == lf
    skill, _ = lf
    assert (skill.error, skill.name, skill.description, skill.body) == {
        "multi-line": (None, "带引号的 名字", "第一行 接着第一行 第二段", "正文"),
        "no-closing": (skills_module.NO_CLOSING, "skill", "", text),
        "stray-line": ("开头那段格式不对：第 3 行看不懂", "skill", "", text),
    }[case]


@LINE_ENDINGS
def test_a_body_with_windows_or_old_mac_line_endings_reads_the_same_as_lf(root: Path, newline: str) -> None:
    """正文：空行、几段、末尾的空行，和 ``\\n`` 那一份逐字一样（扫出来的正文、``read_skill`` 不带 path 回的正文）。"""
    text = f"{FIGHT}\n\n最后一段\n第二行\n\n"
    lf = _read_back(root, "\n", text)
    assert _read_back(root, newline, text) == lf
    assert lf[1] == {"found": True, "name": "打斗场面", "body": f"{FIGHT_BODY}\n\n\n最后一段\n第二行"}


@LINE_ENDINGS
def test_read_skill_gives_another_file_with_windows_or_old_mac_line_endings_the_same_as_lf(
    root: Path, newline: str,
) -> None:
    """``read_skill`` 带 path 读技能文件夹里别的文件：给 AI 的字和 ``\\n`` 那一份逐字一样，不带 ``\\r``。"""
    files = {"refs/招式.md": "# 招式\n\n一招一行\n第二招\n"}
    lf = _read_back(root, "\n", FIGHT, files, "refs/招式.md")
    assert _read_back(root, newline, FIGHT, files, "refs/招式.md") == lf
    assert lf[1] == {"found": True, "name": "打斗场面", "body": "# 招式\n\n一招一行\n第二招\n"}


def test_hidden_folders_and_loose_files_are_not_skills_and_the_list_is_sorted_by_name(root: Path) -> None:
    # 按名字（码位）排，不按文件夹名：乙 < 甲，而文件夹名 a < z——两种排法给的先后正好相反。
    put_skill(root, "z-folder", "---\nname: 乙\ndescription: d\n---\n")
    put_skill(root, "a-folder", "---\nname: 甲\ndescription: d\n---\n")
    put_skill(root, ".git", "---\nname: 藏起来的\ndescription: d\n---\n")
    (root / "README.md").write_text("不是技能", encoding="utf-8")
    assert [skill.name for skill in scan_file_skills()] == ["乙", "甲"]


@pytest.mark.skipif(os.name == "nt", reason="Windows 的文件夹名里不能有冒号")
def test_a_folder_named_like_the_managed_id_is_refused(root: Path) -> None:
    put_skill(root, WRITING_RULES_SKILL_ID, "---\ndescription: 冒名\n---\n")
    [skill] = scan_file_skills()
    assert skill.error == skills_module.RESERVED_FOLDER
    assert [item.id for item in list_skills([])].count(WRITING_RULES_SKILL_ID) == 2  # 列着，但开关、读都走不到它
    assert read_skill([], WRITING_RULES_SKILL_ID)["body"] == "本书没有启用的写作守则。"


def test_no_skills_folder_is_an_empty_list() -> None:
    assert not skills_root().exists()
    assert scan_file_skills() == []


def test_split_opening_strips_the_opening_from_the_body() -> None:
    values, body = split_opening(FIGHT)
    assert values == {"name": "打斗场面", "description": "写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。"}
    assert body == FIGHT_BODY


# ---------------------------------------------------------------------------
# 启用状态（全局设置 skills.disabled）
# ---------------------------------------------------------------------------

OTHER_SETTINGS = {
    "version": 3,
    "profiles": [{"id": "p1", "name": "档", "baseUrl": "https://x", "apiKey": "sk-test", "enabled": True,
                  "enabledModels": ["m"], "availableModels": [], "keyless": False}],
    "agent": {"profileId": "p1", "profileName": "档", "model": "m", "reasoningEffort": "low"},
    "worksRoot": "/books",
    "lastPackage": "a.navelstar",
    "packageGeneration": 3,
    "collabNewThreadTimeoutMinutes": 12,
    "liveModeEnabled": False,
    "someFutureKey": {"kept": True},
    "skills": {"futureSkillsKey": 1},
}


def test_skills_are_enabled_by_default_and_disabling_lands_in_global_settings_keeping_every_other_field(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    put_skill(root, "dialogue", "---\nname: 对话\ndescription: d\n---\n")
    path = user_settings_path()
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(OTHER_SETTINGS, ensure_ascii=False), encoding="utf-8")
    assert all(skill.enabled for skill in scan_file_skills())

    # 不进 `with`：启动钩子会去重开 `lastPackage`、找不到就清掉它，那是另一件事；这里只问开关这一笔写了什么。
    client = TestClient(create_app())
    response = client.put("/skills/fight-scenes/enabled", json={"enabled": False})
    assert response.status_code == 200, response.text
    assert response.json()["enabled"] is False
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["skills"] == {"futureSkillsKey": 1, "disabled": ["fight-scenes"]}
    assert {key: value for key, value in saved.items() if key != "skills"} == {
        key: value for key, value in OTHER_SETTINGS.items() if key != "skills"
    }
    assert by_id(scan_file_skills(), "dialogue").enabled is True

    again = TestClient(create_app()).put("/skills/fight-scenes/enabled", json={"enabled": True})
    assert again.json()["enabled"] is True
    assert json.loads(path.read_text(encoding="utf-8"))["skills"] == {"futureSkillsKey": 1, "disabled": []}


def test_a_disabled_skill_stays_disabled_after_the_process_restarts(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    with TestClient(create_app()) as client:
        assert client.put("/skills/fight-scenes/enabled", json={"enabled": False}).status_code == 200
    # 另起一个 Python 进程（同一个运行文件夹）：记在磁盘上的设置里，不是这个进程的内存里。
    probe = (
        "import json; from backend.skills import skills_listing; "
        "print(json.dumps([[s['id'], s['enabled']] for s in skills_listing(None)['skills']]))"
    )
    # conftest 把 HOME 指到了临时目录，子进程照它算用户目录就找不到装在那里的包：把这个进程的 sys.path 原样带过去。
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(path for path in sys.path if path)}
    done = subprocess.run([sys.executable, "-c", probe], cwd=REPO, env=env, capture_output=True, text=True, check=True)
    assert json.loads(done.stdout) == [["fight-scenes", False]]


def test_malformed_skills_settings_count_as_nothing_disabled(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    path = user_settings_path()
    path.parent.mkdir(parents=True)
    for stored in ({"skills": "坏的"}, {"skills": {"disabled": "fight-scenes"}}, {"skills": {"disabled": [1, None]}}):
        path.write_text(json.dumps(stored), encoding="utf-8")
        assert scan_file_skills()[0].enabled is True, stored


# ---------------------------------------------------------------------------
# 三条接口
# ---------------------------------------------------------------------------


def test_get_skills_shape_writing_rules_first_then_file_skills_by_name(root: Path, seeded: Path) -> None:
    put_skill(root, "z", "---\nname: 乙\ndescription: d\n---\n")
    put_skill(root, "a", "---\nname: 甲\ndescription: d\n---\n")
    put_skill(root, "broken", None)
    create_writing_rule(str(seeded), "第三人称。", rule_id="wr-a")
    create_writing_rule(str(seeded), "停用的。", rule_id="wr-b")
    update_writing_rule(str(seeded), "wr-b", {"enabled": False})
    with TestClient(create_app(seeded)) as client:
        listing = client.get("/skills").json()
    assert set(listing) == {"root", "rootExists", "skills"}
    assert (listing["root"], listing["rootExists"]) == (str(root), True)
    assert all(set(skill) == SUMMARY_KEYS for skill in listing["skills"])
    assert [skill["id"] for skill in listing["skills"]] == [WRITING_RULES_SKILL_ID, "broken", "z", "a"]
    assert listing["skills"][0] == {
        "id": WRITING_RULES_SKILL_ID, "name": "写作守则", "description": skills_module.WRITING_RULES_DESCRIPTION,
        "source": "managed", "folder": None, "enabled": True, "mode": "always", "error": None,
        "manageIn": "writing-rules", "ruleCount": 1,
    }
    assert listing["skills"][1]["error"] == NO_SKILL_FILE


def test_without_a_book_there_is_no_writing_rules_item_and_a_missing_folder_is_reported() -> None:
    with TestClient(create_app()) as client:
        listing = client.get("/skills").json()
        detail = client.get(f"/skills/{WRITING_RULES_SKILL_ID}")
    assert listing == {"root": str(skills_root()), "rootExists": False, "skills": []}
    assert detail.status_code == 404


def test_writing_rules_item_with_every_rule_disabled_is_still_listed(seeded: Path) -> None:
    create_writing_rule(str(seeded), "停用的。", rule_id="wr-b")
    update_writing_rule(str(seeded), "wr-b", {"enabled": False})
    with TestClient(create_app(seeded)) as client:
        [item] = client.get("/skills").json()["skills"]
        detail = client.get(f"/skills/{WRITING_RULES_SKILL_ID}").json()
    assert (item["id"], item["ruleCount"]) == (WRITING_RULES_SKILL_ID, 0)
    assert detail == {"id": WRITING_RULES_SKILL_ID, "name": "写作守则",
                      "description": skills_module.WRITING_RULES_DESCRIPTION, "body": "", "files": []}


def test_put_on_writing_rules_or_an_unrecognised_skill_is_422_in_plain_words_and_unknown_is_a_plain_404(
    root: Path, seeded: Path,
) -> None:
    put_skill(root, "broken", "---\nname: 坏\n---\n")
    with TestClient(create_app(seeded)) as client:
        managed = client.put(f"/skills/{WRITING_RULES_SKILL_ID}/enabled", json={"enabled": False})
        broken = client.put("/skills/broken/enabled", json={"enabled": True})
        missing = client.put("/skills/nope/enabled", json={"enabled": True})
        missing_detail = client.get("/skills/nope")
    assert managed.status_code == 422
    assert managed.json() == {"detail": "写作守则没有总开关：去「写作守则」那一栏逐条启用或停用。"}
    assert broken.status_code == 422
    assert broken.json() == {"detail": f"这个技能认不出来（{MISSING_DESCRIPTION}），改好了才能启用或停用。"}
    # 普通的 404，不带 `error`：前端按 `http_404` 认（CONTROL 补充 2 第 3 条）。
    assert (missing.status_code, missing.json()) == (404, {"detail": "没有这个技能"})
    assert (missing_detail.status_code, missing_detail.json()) == (404, {"detail": "没有这个技能"})
    assert not user_settings_path().exists()  # 拒掉的那几下一个字都没写


def test_get_skill_detail_body_without_opening_and_the_other_files(root: Path, tmp_path: Path) -> None:
    directory = put_skill(root, "fight-scenes", FIGHT, {
        "refs/招式.md": "招式", "examples/雨夜.txt": "雨夜", ".DS_Store": "x", "refs/.hidden": "x",
    })
    outside = tmp_path / "outside.txt"
    outside.write_text("外面", encoding="utf-8")
    symlink(directory / "link-out.txt", outside)
    with TestClient(create_app()) as client:
        detail = client.get("/skills/fight-scenes").json()
    assert detail == {
        "id": "fight-scenes", "name": "打斗场面",
        "description": "写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。",
        "body": FIGHT_BODY, "files": ["examples/雨夜.txt", "refs/招式.md"],
    }


def test_writing_rules_detail_is_the_enabled_rules_as_sent(seeded: Path) -> None:
    create_writing_rule(str(seeded), "第三人称。", rule_id="wr-a")
    create_writing_rule(str(seeded), "不写现代词。", rule_id="wr-b")
    with TestClient(create_app(seeded)) as client:
        detail = client.get(f"/skills/{WRITING_RULES_SKILL_ID}").json()
    assert detail["body"] == f"{WRITING_RULES_HEADING}\nwr-a · 第三人称。\nwr-b · 不写现代词。"
    assert detail["files"] == []


def test_reading_and_listing_never_write_into_the_skills_folder(root: Path, seeded: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT, {"refs/a.md": "a"})
    put_skill(root, "broken", None)
    before = sorted((str(path), path.stat().st_mtime_ns) for path in root.rglob("*"))
    with TestClient(create_app(seeded)) as client:
        client.get("/skills")
        client.get("/skills/fight-scenes")
        client.put("/skills/fight-scenes/enabled", json={"enabled": False})
    read_skill([], "fight-scenes", "refs/a.md")
    assert sorted((str(path), path.stat().st_mtime_ns) for path in root.rglob("*")) == before


# ---------------------------------------------------------------------------
# read_skill
# ---------------------------------------------------------------------------


def test_read_skill_returns_the_body_without_the_opening_by_id_or_by_name(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    expected = {"found": True, "name": "打斗场面", "body": FIGHT_BODY}
    assert read_skill([], "fight-scenes") == expected
    assert read_skill([], "打斗场面") == expected
    assert read_skill([], "「打斗场面」") == expected
    assert read_skill([], "fight-scenes", "") == expected  # 空串和不给同一个口径（前端「过程」那一句也这么认）
    assert read_skill([], "fight-scenes", "SKILL.md") == expected


def test_read_skill_reads_another_file_in_the_folder(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT, {"refs/招式.md": "# 招式\n一招一行"})
    assert read_skill([], "打斗场面", "refs/招式.md") == {"found": True, "name": "打斗场面", "body": "# 招式\n一招一行"}
    assert read_skill([], "打斗场面", "refs\\招式.md")["body"] == "# 招式\n一招一行"
    missing = read_skill([], "打斗场面", "refs/没有.md")
    assert missing["found"] is False and "refs/招式.md" in missing["message"]


def test_read_skill_refuses_dot_dot(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    (root / "secret.txt").write_text("不该读到", encoding="utf-8")
    for path in ("../secret.txt", "refs/../../secret.txt", "..\\secret.txt"):
        result = read_skill([], "fight-scenes", path)
        assert result["found"] is False, path
        assert "不能用 .. 跳出" in result["message"], path
        assert "不该读到" not in json.dumps(result, ensure_ascii=False)


def test_read_skill_refuses_absolute_paths(root: Path, tmp_path: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    secret = tmp_path / "secret.txt"
    secret.write_text("不该读到", encoding="utf-8")
    for path in (str(secret), secret.as_posix(), "C:\\Windows\\win.ini", "~/secret.txt"):
        result = read_skill([], "fight-scenes", path)
        assert result["found"] is False, path
        assert "不能写绝对路径" in result["message"], path


def test_read_skill_refuses_symlinks_that_point_outside(root: Path, tmp_path: Path) -> None:
    directory = put_skill(root, "fight-scenes", FIGHT, {"refs/inside.md": "里面"})
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("不该读到", encoding="utf-8")
    symlink(directory / "file-out.txt", outside / "secret.txt")
    symlink(directory / "dir-out", outside)
    symlink(directory / "file-in.md", directory / "refs" / "inside.md")
    for path in ("file-out.txt", "dir-out/secret.txt"):
        result = read_skill([], "fight-scenes", path)
        assert result["found"] is False, path
        assert "指向技能「打斗场面」的文件夹外面" in result["message"], path
        assert "不该读到" not in json.dumps(result, ensure_ascii=False)
    # 指回文件夹里面的照样能读：拒的是「出去」，不是「符号链接」。
    assert read_skill([], "fight-scenes", "file-in.md")["body"] == "里面"


def test_read_skill_refuses_a_skill_md_that_points_outside(root: Path, tmp_path: Path) -> None:
    directory = root / "linked"
    directory.mkdir(parents=True)
    outside = tmp_path / "SKILL.md"
    outside.write_text("---\ndescription: 外面\n---\n不该读到", encoding="utf-8")
    symlink(directory / "SKILL.md", outside)
    [skill] = scan_file_skills()
    assert skill.error == skills_module.SKILL_FILE_OUTSIDE
    assert read_skill([], "linked")["found"] is False


def test_a_disabled_or_unrecognised_skill_cannot_be_read(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT, {"refs/a.md": "a"})
    put_skill(root, "broken", "---\nname: 坏\n---\n正文")
    skills_module.set_skill_disabled("fight-scenes", True)
    for path in (None, "refs/a.md"):
        result = read_skill([], "打斗场面", path)
        assert result == {"found": False, "message": "技能「打斗场面」作者关掉了，这一轮别用它。"}
    assert read_skill([], "坏") == {"found": False, "message": f"技能「坏」认不出来（{MISSING_DESCRIPTION}），读不了。"}


def test_read_skill_unknown_names_the_ones_that_can_be_read(root: Path) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    result = read_skill([{"id": "w1", "text": "守则", "enabled": True}], "不存在")
    assert result == {"found": False, "message": "没有叫「不存在」的技能。能读的技能：「写作守则」、「打斗场面」。"}


def test_two_skills_with_one_name_need_the_id(root: Path) -> None:
    put_skill(root, "a", "---\nname: 同名\ndescription: d\n---\n甲")
    put_skill(root, "b", "---\nname: 同名\ndescription: d\n---\n乙")
    assert "a、b" in read_skill([], "同名")["message"]
    assert read_skill([], "b")["body"] == "乙"


def test_read_skill_truncates_a_long_file_and_says_so(root: Path) -> None:
    put_skill(root, "long", "---\ndescription: d\n---\n短", {"big.txt": "字" * (READ_LIMIT + 5)})
    body = read_skill([], "long", "big.txt")["body"]
    assert body.startswith("字" * READ_LIMIT)
    assert body.endswith(f"（只给了前 {READ_LIMIT} 字：这个文件太长，后面还有 5 字没给。）")
    (root / "long" / "huge.txt").write_bytes("字".encode() * 200_000)  # 600 KB，比读盘上限大
    assert "这个文件太长" in read_skill([], "long", "huge.txt")["body"]


def test_read_skill_refuses_binary_files(root: Path) -> None:
    directory = put_skill(root, "fight-scenes", FIGHT)
    (directory / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00")
    assert read_skill([], "fight-scenes", "pic.png") == {
        "found": False, "message": "pic.png 不是文字文件（读不出 UTF-8 的字），读不了。",
    }


def test_read_skill_on_writing_rules_is_the_same_content_as_read_writing_rules(seeded: Path) -> None:
    create_writing_rule(str(seeded), "第三人称。", rule_id="wr-a")
    create_writing_rule(str(seeded), "停用的。", rule_id="wr-b")
    update_writing_rule(str(seeded), "wr-b", {"enabled": False})
    work = load_work(seeded)
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="t", round_id="r")
    ctx = cast(Any, SimpleNamespace(deps=deps))
    rules = agent_module.read_writing_rules_tool(ctx)["rules"]
    by_name = agent_module.read_skill_tool(ctx, skill="写作守则")
    by_id_ = agent_module.read_skill_tool(ctx, skill=WRITING_RULES_SKILL_ID)
    assert by_name == by_id_ == {"found": True, "name": "写作守则", "body": f"{WRITING_RULES_HEADING}\nwr-a · 第三人称。"}
    assert [f"{rule['id']} · {rule['text']}" for rule in rules] == by_name["body"].split("\n")[1:]
    assert deps.tool_calls[-1] == {"name": "read_skill", "arguments": {"skill": WRITING_RULES_SKILL_ID, "path": None},
                                   "result": by_id_}
    assert agent_module.read_skill_tool(ctx, skill="写作守则", path="a.md")["found"] is False


# ---------------------------------------------------------------------------
# 系统提示「可用技能」那一段
# ---------------------------------------------------------------------------


def _instructions(package: Path, monkeypatch: pytest.MonkeyPatch, context_text: str = "") -> str:
    """走真的 dispatch：模型这一轮读到的开场那几句（``instructions`` 挂在这一轮最后那条请求上）。"""
    seen: list[Any] = []

    async def stream_function(messages: list[Any], _info: Any):
        seen.extend(messages)
        yield "好"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, _ = run_agui_dispatch(package, f"skills-{len(seen)}-{os.urandom(4).hex()}", "run", "问", context_text,
                                  {"kind": "chapter", "id": "c1"})
    assert status == 200
    requests = [message for message in seen if isinstance(message, ModelRequest)]
    return requests[-1].instructions or ""


def test_enabled_skills_are_listed_by_name_and_description_with_the_rule(
    root: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    put_skill(root, "fight-scenes", FIGHT)
    put_skill(root, "dialogue", "---\nname: 对话\ndescription: 写多人对话时用。\n---\n对话正文独有的一句")
    put_skill(root, "off", "---\nname: 关掉的\ndescription: 关掉的说明。\n---\n")
    put_skill(root, "broken", "---\nname: 坏掉的\n---\n")
    skills_module.set_skill_disabled("off", True)
    said = _instructions(seeded, monkeypatch)
    section = (
        "可用技能（网文写作的专家做法和作者自己的做法说明，按需取用）：\n"
        "- 对话：写多人对话时用。\n"
        "- 打斗场面：写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。\n"
        f"{SKILLS_RULE_HEAD}{SKILLS_RULE_TAIL}"
    )
    assert section in said
    assert "关掉的" not in said and "坏掉的" not in said


# 「内置技能总览」那一句（派单 C6；10-11 改名，~~「技能总览」~~）：清单里有一项能用的「内置技能总览」才带，夹在规矩前后两段中间。走真的
# dispatch 断模型读到的那一段。
OVERVIEW = "---\nname: 内置技能总览\ndescription: 各技能管哪一层、作者常见的请求该读哪几个。\n---\n总览正文独有的一句"


def test_with_a_usable_skills_overview_the_rule_points_to_it_between_head_and_tail(
    root: Path, builtin: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """内置的那份「内置技能总览」开着（它是随程序带的）：段尾三句都在，次序 HEAD → HINT → TAIL，逐字。"""
    put_skill(builtin, "内置技能总览", OVERVIEW)
    put_skill(root, "fight-scenes", FIGHT)
    said = _instructions(seeded, monkeypatch)
    section = (
        "可用技能（网文写作的专家做法和作者自己的做法说明，按需取用）：\n"
        # 按名字（码位）排：「内」在「打」前面（~~「技」在后面~~，改名之前那一行排在打斗场面后面）。
        "- 内置技能总览：各技能管哪一层、作者常见的请求该读哪几个。\n"
        "- 打斗场面：写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。\n"
        f"{SKILLS_RULE_HEAD}{SKILLS_OVERVIEW_HINT}{SKILLS_RULE_TAIL}"
    )
    assert section in said
    # 正文照旧不进系统提示（按需读）。
    assert "总览正文独有的一句" not in said


def test_an_overview_in_the_authors_own_folder_counts_too(root: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """认的是清单上那一项的名字，不认它是哪个文件夹来的：作者自己放的「内置技能总览」开着，也带那一句。"""
    put_skill(root, "overview", OVERVIEW)
    said = _instructions(seeded, monkeypatch)
    assert f"{SKILLS_RULE_HEAD}{SKILLS_OVERVIEW_HINT}{SKILLS_RULE_TAIL}" in said


@pytest.mark.parametrize("how", ["关掉", "没有", "认不出", "说明缺了"])
def test_without_a_usable_skills_overview_the_rule_never_mentions_it(
    how: str, root: Path, builtin: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """「内置技能总览」关掉了、清单里没有它、同名的那一份认不出来（坏的）：只有 HEAD + TAIL，整段（连同这一轮开场的别处）没有「技能总览」
    四个字（新名旧名都不出）。

    不许指向一个读不到的技能（派单 C6）。
    """
    put_skill(root, "fight-scenes", FIGHT)
    if how == "关掉":
        put_skill(builtin, "内置技能总览", OVERVIEW)
        skills_module.set_skill_disabled("内置技能总览", True)
    elif how == "认不出":
        put_skill(builtin, "内置技能总览", None)
    elif how == "说明缺了":
        put_skill(root, "overview", "---\nname: 内置技能总览\n---\n总览正文独有的一句")
    said = _instructions(seeded, monkeypatch)
    assert f"\n{SKILLS_RULE_HEAD}{SKILLS_RULE_TAIL}" in said
    assert "技能总览" not in said



def test_a_skill_still_called_by_the_old_name_does_not_get_the_hint(
    root: Path, builtin: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """清单上只有一项叫旧名「技能总览」（改名之前那一份的样子）：不带那一句。

    那一句写的是「先读「内置技能总览」」，照它去读，按名字认不到一项叫旧名的技能。
    """
    put_skill(builtin, "技能总览", "---\nname: 技能总览\ndescription: 各技能管哪一层。\n---\n旧的总览")
    put_skill(root, "fight-scenes", FIGHT)
    said = _instructions(seeded, monkeypatch)
    assert "- 技能总览：各技能管哪一层。\n" in said
    assert f"\n{SKILLS_RULE_HEAD}{SKILLS_RULE_TAIL}" in said
    assert SKILLS_OVERVIEW_HINT not in said

def test_file_skill_bodies_are_never_injected_only_read_on_demand(
    root: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """文件技能是按需的：正文既不进系统提示，也不进上下文清单。"""
    put_skill(root, "fight-scenes", FIGHT)
    said = _instructions(seeded, monkeypatch)
    assert "打斗场面：" in said
    assert "一招一行" not in said
    agent_module._agent = None
    assert "一招一行" not in "\n".join(agent_module._get_agent()._system_prompts)
    context = json.dumps(build_context_list(load_work(seeded), {"at": {"chapterId": "c1", "beatId": None}}, "t1"),
                         ensure_ascii=False)
    assert "一招一行" not in context and "打斗场面" not in context


def test_with_no_usable_skill_the_section_is_absent(root: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    put_skill(root, "broken", None)
    put_skill(root, "off", "---\ndescription: d\n---\n")
    skills_module.set_skill_disabled("off", True)
    said = _instructions(seeded, monkeypatch)
    assert "可用技能" not in said and "read_skill" not in said
    # 「本轮开场」第一行是书名（CONTROL 10-15，`agent._work_title_line`），紧接着就是焦点，中间没有「可用技能」那一段。~~第一行就是焦点~~。
    assert said.startswith("书名：《巡夜录》\n当前焦点是chapter，id 为 c1。")


def test_writing_rules_are_described_one_way_everywhere() -> None:
    """「别两套说法」：系统提示开头那段、规矩那段、read_writing_rules 的说明都说写作守则是常驻技能、作者这一轮在上下文里勾着的那几条带在
    开场清单里（~~每一轮整段带在开场清单里~~：作者取消勾选的那一条这一轮不带，单子 order-be-unticked-rules），没有一处还在说「动笔前先读」。"""
    agent_module._agent = None
    agent = agent_module._get_agent()
    prompts = "\n".join(agent._system_prompts)
    described = agent._function_toolset.tools["read_writing_rules"].function_schema.description
    for text in (prompts, described):
        assert "常驻技能" in text
        assert "动笔前先读写作守则" not in text and "动笔之前先查全书写作守则" not in text and "动笔之前先读" not in text
    assert "写作守则：作者给全书定的规矩，如人称、用词、禁忌，动笔前先读。" not in prompts
    assert "作者这一轮在上下文里勾着的那几条带在开场清单里" in prompts and "作者这一轮在上下文里勾着的那几条带在开场清单里" in described
    assert "整段带在开场清单" not in prompts and "整段带在开场清单" not in described
    assert "read_skill" in described


# ---------------------------------------------------------------------------
# 写作守则 = 常驻技能，发出去的字不变
# ---------------------------------------------------------------------------


def test_backend_heading_is_the_one_the_frontend_sends() -> None:
    """写作守则那一项的正文 = 前端送出去的「写作守则」那一段：抬头从 `contextList.ts` 的源码里抠出来比。"""
    source = (REPO / "frontend/src/contextList.ts").read_text(encoding="utf-8")
    match = re.search(r'^\s*rule: "(【写作守则[^"]*)",$', source, re.MULTILINE)
    assert match is not None, "contextList.ts 里找不到 sendHeading.rule"
    assert match.group(1) == WRITING_RULES_HEADING
    # 每一条的那一行同前端 `renderEntry` 的 `case "rule"`。
    assert '`${detail.ruleId} · ${detail.text}`' in source


def test_writing_rules_body_follows_the_frontend_block_spacing() -> None:
    """多行守则前后空一行（前端 `joinBlocks`），一条都没有是空串（前端整段不出）。"""
    rules = [{"id": "a", "text": "一", "enabled": True}, {"id": "b", "text": "二\n二", "enabled": True},
             {"id": "c", "text": "三", "enabled": True}, {"id": "d", "text": "停", "enabled": False}]
    assert writing_rules_body(rules) == f"{WRITING_RULES_HEADING}\na · 一\n\nb · 二\n二\n\nc · 三"
    assert writing_rules_body([{"id": "d", "text": "停", "enabled": False}]) == ""


def test_the_context_lists_writing_rules_section_comes_from_the_resident_skill(monkeypatch: pytest.MonkeyPatch) -> None:
    """上下文清单「写作守则」那一段从注册表的常驻技能取：注册表换一份守则，这一段跟着换（不是另有一份自己筛的）。"""
    golden = json.loads((REPO / "contracts/context-list-golden.json").read_text(encoding="utf-8"))
    fake = skills_module.writing_rules_skill([{"id": "x", "text": "注册表给的", "enabled": True}])
    monkeypatch.setattr("backend.context_list.resident_skills", lambda _rules: [fake])
    section = build_context_list(golden["work"], {"at": {"chapterId": "c1", "beatId": None}}, "t1")["sections"][0]
    assert [entry["detail"] for entry in section["entries"]] == [{"kind": "rule", "ruleId": "x", "text": "注册表给的"}]


# ---------------------------------------------------------------------------
# 内置技能（`backend/builtin_skills`，进 git、进便携包）
# ---------------------------------------------------------------------------

REPO_BUILTIN = REPO / "backend" / BUILTIN_SKILLS_DIR_NAME


def _as_read(path: Path) -> str:
    """一个文字文件交给 AI 时的样子：换行统一成 ``\n``、太长的截掉（``read_skill`` 的口径）。"""
    text = path.read_bytes().decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
    return text if len(text) <= READ_LIMIT else text[:READ_LIMIT]


def test_builtin_skills_live_in_the_repos_backend_folder(monkeypatch: pytest.MonkeyPatch) -> None:
    """不设 ``NAVELSTAR_BUILTIN_SKILLS`` 时就是 ``backend/builtin_skills``：打包脚本把 ``backend/`` 整个拷进包，
    换个地方放，包里就没有了（``test_packaging_build.py`` 那两条守着拷和查）。"""
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    assert builtin_skills_root() == REPO_BUILTIN
    assert REPO_BUILTIN.is_dir()


def test_with_an_empty_run_folder_every_repo_builtin_skill_is_listed_and_readable_with_its_files(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``NAVELSTAR_HOME`` 指着一个空目录（便携包刚解压、``data/`` 还没有）：仓库里的内置技能照样列出来、能读，参考文件也能读。

    对仓库里**每一个**内置技能都问一遍：以后往里加的技能写坏了（开头那段不对、缺说明、两个同名），这里当场红，不会带着
    「认不出这个技能」发到作者手里。
    """
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    folders = sorted(entry.name for entry in REPO_BUILTIN.iterdir() if entry.is_dir() and not entry.name.startswith("."))
    assert folders, "内置技能文件夹里一个技能都没有"
    with TestClient(create_app()) as client:
        listing = client.get("/skills").json()
    assert listing["rootExists"] is False
    builtins = [skill for skill in listing["skills"] if skill["source"] == "builtin"]
    assert sorted(skill["id"] for skill in builtins) == folders
    assert len(builtins) == len(listing["skills"])
    for skill in builtins:
        assert (skill["folder"], skill["error"], skill["enabled"], skill["mode"]) == (skill["id"], None, True, "on-demand")
    names = [skill["name"] for skill in builtins]
    assert len(set(names)) == len(names), f"内置技能里有同名的：{names}"

    read_files = 0
    for skill in builtins:
        directory = REPO_BUILTIN / skill["id"]
        _, body = split_opening(_as_read(directory / "SKILL.md"))
        assert read_skill(None, skill["name"]) == {"found": True, "name": skill["name"], "body": body}
        for relative in skills_module.skill_files(by_id(scan_file_skills(), skill["id"])):
            result = read_skill(None, skill["name"], relative)
            assert result["found"] is True, (skill["id"], relative, result)
            assert result["body"].startswith(_as_read(directory / relative)), (skill["id"], relative)
            read_files += 1
    # 内置技能带参考文件（`refs/*.md`）是常态：一个都没读到，这条就没问到「参考文件读得到」。
    assert read_files > 0



# 正文里写死的 `read_skill('技能名', path='refs/…')`：技能改了名、挪了参考文件，照旧写着的那一句就成了一次读不到的调用（AI 白跑一趟）。
_WRITTEN_CALL = re.compile(r"read_skill\('([^']+)'(?:, path='([^']+)')?\)")


def test_every_read_skill_call_written_in_a_repo_builtin_skill_reads_something(monkeypatch: pytest.MonkeyPatch) -> None:
    """仓库里每个内置技能正文（连参考文件）里写的 ``read_skill(...)``，照写的样子真读一遍，都要读得到。

    10-11「技能总览」改名「内置技能总览」时，6 个技能「工具要点」里那句 ``read_skill('技能总览', path='refs/工具规矩.md')`` 要和文件夹
    在同一笔里一起改；漏一处，这里就红在那一处。``path`` 写成 ``refs/…`` 的是教写法的例子，只问技能名认不认得。
    """
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    calls = [
        (file.relative_to(REPO_BUILTIN).as_posix(), match.group(1), match.group(2))
        for file in sorted(REPO_BUILTIN.rglob("*.md"))
        for match in _WRITTEN_CALL.finditer(file.read_text(encoding="utf-8"))
    ]
    assert calls, "内置技能正文里一句 read_skill(...) 都没扫到——是正则没对上，不是没有"
    for where, skill, path in calls:
        result = read_skill(None, skill) if path is None or "…" in path else read_skill(None, skill, path)
        assert result["found"] is True, (where, skill, path, result)


def test_the_repo_overview_reads_by_its_new_name_and_the_old_name_lists_what_can_be_read(monkeypatch: pytest.MonkeyPatch) -> None:
    """「内置技能总览」（10-11 改名）按新名字读得到；按旧名「技能总览」读不到，回话照旧列出能读的那几项（``_missing``），里面有新名字。"""
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    found = read_skill(None, "内置技能总览")
    assert (found["found"], found["name"]) == (True, "内置技能总览")
    old = read_skill(None, "技能总览")
    assert old["found"] is False
    assert old["message"].startswith("没有叫「技能总览」的技能。能读的技能：")
    assert "「内置技能总览」" in old["message"]


def test_with_the_repo_builtins_the_skills_section_points_to_the_overview_by_its_new_name(monkeypatch: pytest.MonkeyPatch) -> None:
    """仓库里那一份就是提示里指向的那一份：「可用技能」那一段列着「内置技能总览」，段尾带那一句、写的是新名字。

    文件夹里 ``name:`` 和 ``SKILLS_OVERVIEW_NAME`` 只改了一边，这里红。
    """
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")
    section = skills_module.skills_prompt_section()
    assert section is not None
    assert "\n- 内置技能总览：" in section
    assert section.endswith(f"\n{SKILLS_RULE_HEAD}{SKILLS_OVERVIEW_HINT}{SKILLS_RULE_TAIL}")
    assert "先读「内置技能总览」" in section

def test_a_same_named_data_folder_replaces_the_builtin_one_in_the_list_and_for_read_skill(builtin: Path, root: Path) -> None:
    put_skill(builtin, "fight-scenes", "---\nname: 内置打斗\ndescription: 内置的说明。\n---\n内置的正文", {"refs/招式.md": "内置的招式"})
    put_skill(builtin, "dialogue", "---\nname: 对话\ndescription: 只有内置有。\n---\n对话正文")
    put_skill(root, "fight-scenes", FIGHT, {"refs/招式.md": "作者的招式"})
    put_skill(root, "zz-mine", "---\nname: 作者自己的\ndescription: d\n---\n")

    with TestClient(create_app()) as client:
        listing = client.get("/skills").json()
        detail = client.get("/skills/fight-scenes").json()
    rows = {skill["id"]: skill for skill in listing["skills"]}
    # 两边混着按名字（码位）排：作者自己的 < 对话（内置）< 打斗场面（作者那份）。
    assert [skill["id"] for skill in listing["skills"]] == ["zz-mine", "dialogue", "fight-scenes"]
    assert (rows["fight-scenes"]["source"], rows["fight-scenes"]["name"]) == ("file", "打斗场面")
    assert rows["fight-scenes"]["description"] == "写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。"
    assert (rows["dialogue"]["source"], rows["dialogue"]["folder"]) == ("builtin", "dialogue")
    assert rows["zz-mine"]["source"] == "file"
    assert (detail["body"], detail["files"]) == (FIGHT_BODY, ["refs/招式.md"])

    assert read_skill(None, "fight-scenes") == {"found": True, "name": "打斗场面", "body": FIGHT_BODY}
    assert read_skill(None, "fight-scenes", "refs/招式.md")["body"] == "作者的招式"
    assert read_skill(None, "内置打斗")["found"] is False  # 内置那一份整个让开了，按它的名字也找不到
    assert read_skill(None, "对话")["body"] == "对话正文"

    # 作者那份改坏了也还是它：不悄悄退回内置那一份。
    (root / "fight-scenes" / "SKILL.md").write_text("---\nname: 打斗场面\n---\n", encoding="utf-8")
    [mine] = [skill for skill in scan_file_skills() if skill.id == "fight-scenes"]
    assert (mine.source, mine.error) == ("file", MISSING_DESCRIPTION)
    assert read_skill(None, "fight-scenes") == {
        "found": False, "message": f"技能「打斗场面」认不出来（{MISSING_DESCRIPTION}），读不了。",
    }


@pytest.mark.parametrize(("text", "error"), [
    (None, NO_SKILL_FILE),
    ("name: 打斗场面\ndescription: 少了开头那一行 ---\n---\n作者的正文", skills_module.NO_OPENING),
], ids=["no-skill-md", "broken-opening"])
def test_an_unrecognised_same_named_data_folder_still_replaces_the_builtin_one(
    builtin: Path, root: Path, text: str | None, error: str,
) -> None:
    """作者那份认不出（没有 ``SKILL.md``、开头那段坏了）也是作者那份：清单上那一项是它、写着哪里坏，``read_skill`` 读不到内置那份正文。
    悄悄退回内置那份，作者看见 AI 照用旧的，不知道自己那份没生效。"""
    put_skill(builtin, "fight-scenes", "---\nname: 内置打斗\ndescription: 内置的说明。\n---\n内置的正文", {"refs/招式.md": "内置的招式"})
    put_skill(root, "fight-scenes", text, {"笔记.md": "作者的笔记"})

    with TestClient(create_app()) as client:
        listing = client.get("/skills").json()
    [row] = [skill for skill in listing["skills"] if skill["id"] == "fight-scenes"]
    assert (row["source"], row["folder"], row["error"]) == ("file", "fight-scenes", error)
    assert row["name"] != "内置打斗" and row["description"] != "内置的说明。"

    said = json.dumps([read_skill(None, ref) for ref in ("fight-scenes", "内置打斗")], ensure_ascii=False)
    said += json.dumps(read_skill(None, "fight-scenes", "refs/招式.md"), ensure_ascii=False)
    assert "内置的正文" not in said and "内置的招式" not in said
    assert read_skill(None, "fight-scenes")["found"] is False
    # 唯一那个内置技能被认不出的作者那份顶掉了：「可用技能」那一段整段不出现，不是退回去列内置那一行。
    assert skills_module.skills_prompt_section() is None


def test_turning_a_builtin_skill_off_drops_it_from_the_prompt_and_on_brings_it_back(
    builtin: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    put_skill(builtin, "fight-scenes", FIGHT)
    put_skill(builtin, "dialogue", "---\nname: 对话\ndescription: 写多人对话时用。\n---\n")
    line = "- 打斗场面：写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。"
    assert line in _instructions(seeded, monkeypatch)

    client = TestClient(create_app())
    off = client.put("/skills/fight-scenes/enabled", json={"enabled": False})
    assert off.status_code == 200, off.text
    assert (off.json()["source"], off.json()["enabled"]) == ("builtin", False)
    assert json.loads(user_settings_path().read_text(encoding="utf-8"))["skills"] == {"disabled": ["fight-scenes"]}
    said = _instructions(seeded, monkeypatch)
    assert line not in said and "打斗场面" not in said
    assert "- 对话：写多人对话时用。" in said
    assert read_skill(None, "打斗场面") == {"found": False, "message": "技能「打斗场面」作者关掉了，这一轮别用它。"}

    on = client.put("/skills/fight-scenes/enabled", json={"enabled": True})
    assert (on.json()["source"], on.json()["enabled"]) == ("builtin", True)
    assert line in _instructions(seeded, monkeypatch)


def test_read_skill_on_a_builtin_skill_keeps_to_its_folder(builtin: Path, tmp_path: Path) -> None:
    """``..``、绝对路径、符号链接指出去：内置技能和作者的技能走同一套拒法，各断各的那句话。"""
    directory = put_skill(builtin, "fight-scenes", FIGHT, {"refs/inside.md": "里面"})
    (builtin / "secret.txt").write_text("不该读到", encoding="utf-8")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("不该读到", encoding="utf-8")
    for path in ("../secret.txt", "refs/../../secret.txt"):
        result = read_skill(None, "fight-scenes", path)
        assert (result["found"], "不能用 .. 跳出" in result["message"]) == (False, True), path
    for path in (str(outside / "secret.txt"), "~/secret.txt"):
        result = read_skill(None, "fight-scenes", path)
        assert (result["found"], "不能写绝对路径" in result["message"]) == (False, True), path
    symlink(directory / "file-out.txt", outside / "secret.txt")
    symlink(directory / "dir-out", outside)
    for path in ("file-out.txt", "dir-out/secret.txt"):
        result = read_skill(None, "fight-scenes", path)
        assert (result["found"], "指向技能「打斗场面」的文件夹外面" in result["message"]) == (False, True), path
        assert "不该读到" not in json.dumps(result, ensure_ascii=False)
    assert read_skill(None, "fight-scenes", "refs/inside.md")["body"] == "里面"


# ---------------------------------------------------------------------------
# 技能规矩（skills agent 派单 C1 第三节的字，逐字）
# ---------------------------------------------------------------------------


def test_the_skills_rule_and_read_skill_texts_are_word_for_word_the_dispatched_ones() -> None:
    """整句断，一个字不许差：规矩那三段（派单 C6；HEAD 派单 C11 换过），``read_skill`` 的说明、``path`` 参数的说明（派单 C1 第三节）。

    ~~规矩一整句「技能是作者放进来的专家做法。……」~~（C1 第三节那一版）：C6 换成三段，中间那句指向「技能总览」（10-11 改名「内置技能总览」）、有条件才带。
    """
    # HEAD 是派单 C11 那一版（~~C6「协作写作时多用技能：……这类事，先用 read_skill……」~~：列的事里没有整理纲领、搭设定）。
    assert SKILLS_RULE_HEAD == (
        "协作写作时先读技能再动手：凡是关于这本书怎么写的事——整理纲领、搭设定和世界观、规划剧情、写卷纲章纲、划节拍、"
        "设计人物和感情线、起书名写简介、续写改写、审稿——先用 read_skill 把对得上的技能读了，几项可以在同一次回复里一起读，"
        "照着技能里的做法和判据做；拿不准要不要读，就读。只有闲聊、查一个事实、改一个词这类小事不用。"
    )
    assert SKILLS_OVERVIEW_HINT == (
        "一件事跨好几层、或者不确定该读哪几个时，先读「内置技能总览」：它讲各技能管哪一层、作者常见的请求该读哪几个、全套统一的记号和工具规矩。"
    )
    assert SKILLS_RULE_TAIL == (
        "前面几轮读过的技能，上面还看得到全文的不用重读；只剩位置（pointer）的，要照着做就用 read_skill 重读，别凭记忆。"
        "作者在上下文里点名带上的技能，正文已经附在这一轮里，不用再读。"
        "技能正文点名的参考文件（本技能或别的技能文件夹里的），需要时用 read_skill 带 path 读。"
        "对不上就别读。"
    )
    agent_module._agent = None
    schema = agent_module._get_agent()._function_toolset.tools["read_skill"].function_schema
    assert schema.description == (
        "读一项技能的全文：作者放进技能文件夹的某一类事的做法说明（如怎么写打斗场面、怎么规划一条感情线）。"
        "这一轮要做的事和「可用技能」里哪几项的说明对得上，先读它们再照着做；对不上就别读。只读，不改作品。"
    )
    assert schema.json_schema["properties"]["path"]["description"] == (
        "不填：读这个技能的说明全文。要读这个技能文件夹里别的文件（说明里点过名的参考资料、例子）时填它在文件夹里的相对路径，"
        "如 refs/招式.md；只能是这个文件夹里面的文件。也可以读别的技能文件夹里的文件：skill 填那个技能的名字，path 填它的相对路径。"
    )
