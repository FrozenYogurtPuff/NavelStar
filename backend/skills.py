"""技能（`docs/skills-design.md`）：作者放进 ``<data>/skills/<文件夹>/SKILL.md`` 的做法说明、随程序一起发的内置技能，
加上系统替作者管着的那一项（写作守则）。

三种来源、两种用法，都在这一个注册表里定，别处只来这里取：

- **文件技能**（``source="file"``，作者的 ``<data>/skills``）和**内置技能**（``source="builtin"``，仓库里的
  ``backend/builtin_skills``）：**按需**（``mode="on-demand"``）。系统提示里只列「名字：说明」（``skills_prompt_section``），
  AI 觉得这一轮用得上才用 ``read_skill`` 读全文（``read_skill``）。两边是同一种文件夹、同一套读法；同一个文件夹名两边都有时
  **只认作者那份**（``scan_file_skills``）。
- **写作守则**（``managed:writing-rules``）：**常驻**（``mode="always"``）。正文是这本书启用的那几条，每一轮整段进上下文清单的
  「写作守则」那一段（``context_list.build_context_list`` 从 ``resident_skills`` 取）。存储不变，还是每本书的 ``writing_rule`` 表；
  它没有开关，开不开由每条守则自己的开关定。

启用与否跟着人走、不跟着书走：全局设置的 ``skills.disabled``（``settings.disabled_skills``）；放进文件夹默认就是启用的。

给作者看的话（``error``、接口 422 的 ``detail``）前端原样上屏，所以不说「YAML」「frontmatter」，只说「开头那段」。
"""
from __future__ import annotations

import codecs
import json
import os
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Literal

from .rule_scopes import rule_is_ticked, rule_line
from .settings import app_data_dir, disabled_skills, set_skill_disabled

# 小写（作者 10-02：「应该是用小写文件夹名」）。``SKILL.md`` 那个文件名照通行写法大写，不跟着改。
# 作者那块盘不分大小写，写成 ``Skills`` 照样找得到——所以名字对不对只有字符串比较守得住
# （``test_skills_live_in_the_run_folders_data_not_the_repo``），别拿「文件夹找不找得到」当判据。
SKILLS_DIR_NAME = "skills"
BUILTIN_SKILLS_DIR_NAME = "builtin_skills"
SKILL_FILE = "SKILL.md"
MANAGED_PREFIX = "managed:"
WRITING_RULES_SKILL_ID = "managed:writing-rules"
WRITING_RULES_SKILL_NAME = "写作守则"
WRITING_RULES_DESCRIPTION = "这本书启用的写作守则：每一轮都整段带上，每一条都要照做。"
# 和前端 `contextList.ts` 的 `sendHeading.rule` 一字不差：写作守则那一项的正文就是「发出去的那一段」。
# `test_skills.py` 从前端源码里把那一句抠出来比，两边谁改了另一边都会红。
WRITING_RULES_HEADING = "【写作守则 —— 全书通用，每一条都要照做】"

# `read_skill` 一次最多给多少字；多出来的截掉、在正文末尾说一句。读盘本身另有字节上限，几百 MB 的文件不整个读进来。
READ_LIMIT = 20_000
_READ_BYTES = 256 * 1024
# 文件夹里别的文件最多列多少个（`GET /skills/{id}` 的 `files`）。
FILES_LIMIT = 200

NO_SKILL_FILE = "这个文件夹里没有 SKILL.md"
NOT_TEXT = "SKILL.md 读不出来：要存成 UTF-8 编码的文字"
UNREADABLE = "SKILL.md 读不出来，可能没有读它的权限"
SKILL_FILE_OUTSIDE = "SKILL.md 指向技能文件夹外面，读不了"
NO_OPENING = "开头那段格式不对：SKILL.md 第一行要是 ---，下面写 name 和 description，再用一行 --- 收住"
NO_CLOSING = "开头那段格式不对：没有收尾的那一行 ---"
MISSING_DESCRIPTION = "缺少说明（description）"
RESERVED_FOLDER = "文件夹名不能以 managed: 开头（这是留给系统用的），换个名字"

Source = Literal["file", "builtin", "managed"]
Mode = Literal["on-demand", "always"]


@dataclass(frozen=True)
class Skill:
    id: str
    name: str
    description: str
    source: Source
    mode: Mode
    enabled: bool
    error: str | None = None
    folder: str | None = None
    directory: Path | None = None
    # 文件技能：SKILL.md 去掉开头那段之后的正文（认不出开头那段时是整份原文，给作者对着看哪里不对）。
    # 写作守则那一项：启用的那几条照发出去的样子（``writing_rules_body``）。
    body: str = ""
    # 写作守则那一项：启用的那几条（上下文清单「写作守则」那一段的条目从这里来）。
    rules: tuple[Mapping[str, Any], ...] = ()

    @property
    def usable(self) -> bool:
        """AI 用不用得上：作者没关、也认得出。"""
        return self.enabled and self.error is None

    def summary(self) -> dict[str, Any]:
        """接口里的 ``SkillSummary``（设计 §5，一格不多一格不少）。"""
        managed = self.source == "managed"
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "source": self.source,
            "folder": self.folder,
            "enabled": self.enabled,
            "mode": self.mode,
            "error": self.error,
            "manageIn": "writing-rules" if managed else None,
            "ruleCount": len(self.rules) if managed else None,
        }


class SkillNotFound(LookupError):
    """没有这个 id 的技能（接口回 404）。"""


class SkillNotToggleable(ValueError):
    """这一项没有开关（写作守则那一项、认不出的那一项；接口回 422，``str(exc)`` 是给作者的话）。"""


# ---------------------------------------------------------------------------
# 写作守则那一项
# ---------------------------------------------------------------------------


def enabled_writing_rules(rules: Sequence[Mapping[str, Any]] | None) -> list[Mapping[str, Any]]:
    """启用的那几条，按书里的先后。停用是作者说「这条先别管」，送过去等于没停用。"""
    return [rule for rule in rules or [] if rule.get("enabled")]


def _join_blocks(blocks: list[str]) -> str:
    """前端 `contextList.ts` 的 `joinBlocks`：两块里有一块不止一行就空一行，两个单行之间不空。"""
    text = ""
    for index, block in enumerate(blocks):
        if index == 0:
            text = block
            continue
        gap = "\n\n" if "\n" in block or "\n" in blocks[index - 1] else "\n"
        text = f"{text}{gap}{block}"
    return text


# `read_skill` 读「写作守则」时，作者这一轮在上下文里没勾的那一行在「id · 」后面加的这一句（单子 order-be-unticked-rules，CONTROL 11-06 定；
# `contracts/context-ticks.json` 的 `readRules.readSkill.mark`）。
UNTICKED_RULE_MARK = "（作者这一轮在上下文里没勾，这一轮不用照做）"


def writing_rules_body(rules: Sequence[Mapping[str, Any]] | None, included_rule_ids: Collection[str] | None = None) -> str:
    """启用的守则照发出去的样子（前端 `renderContextList` 的「写作守则」那一段，作者没勾掉、没加说明时）；一条都没有是空串。

    `included_rule_ids`（作者这一轮勾着的，`forwardedProps.includedRuleIds`）：照旧列全部启用的，没勾的那一行标一句 `UNTICKED_RULE_MARK`；
    `None`（前端没说）一行都不标，和加这一格之前一字不差。"""
    enabled = enabled_writing_rules(rules)
    if not enabled:
        return ""
    # 每一条的那一行同开场清单（`rule_scopes.rule_line`）：全部的照旧 `id · 正文`；有范围的前面标只对哪几类（这里列的是全部守则，都带全文）。
    lines = [rule_line(rule, None) if rule_is_ticked(rule, included_rule_ids)
             else f"{rule['id']} · {UNTICKED_RULE_MARK}{rule_line(rule, None).split(' · ', 1)[1]}" for rule in enabled]
    return f"{WRITING_RULES_HEADING}\n{_join_blocks(lines)}"


def writing_rules_skill(rules: Sequence[Mapping[str, Any]] | None) -> Skill:
    enabled = enabled_writing_rules(rules)
    return Skill(
        id=WRITING_RULES_SKILL_ID, name=WRITING_RULES_SKILL_NAME, description=WRITING_RULES_DESCRIPTION,
        source="managed", mode="always", enabled=True,
        body=writing_rules_body(enabled), rules=tuple(enabled),
    )


def resident_skills(rules: Sequence[Mapping[str, Any]] | None) -> list[Skill]:
    """常驻的那几项：每一轮整段进上下文清单。今天只有写作守则；以后加别的常驻技能，走同一条路。

    文件技能**不在这里**：它们是按需的，只在系统提示里列名字和说明（``skills_prompt_section``）。
    """
    return [writing_rules_skill(rules)]


# ---------------------------------------------------------------------------
# 文件技能：扫 `<data>/skills`
# ---------------------------------------------------------------------------


def skills_root() -> Path:
    """技能文件夹：和书、``settings.json`` 同一个 ``data``（便携包里是解压目录下的 ``data``）。"""
    return app_data_dir() / SKILLS_DIR_NAME


def builtin_skills_root() -> Path:
    """内置技能文件夹：``backend/builtin_skills``，进 git、进便携包（作者 10-10：「内置进仓库」）。

    放在 ``backend/`` 底下，是因为打包脚本把 ``backend/`` 整个拷成包里的 ``app/backend/``（``packaging/build.py`` 的
    ``stage_backend``），这里跟着就进去了，``check_zip`` 再逐个文件核一遍；``data/`` 不进包、也不进 git，放不了。

    ``NAVELSTAR_BUILTIN_SKILLS`` 只给测试用：pytest 和 e2e 把它指到临时目录，内置技能加了几个、改了什么字，都不会改变
    别的用例看到的技能清单和系统提示。
    """
    override = os.getenv("NAVELSTAR_BUILTIN_SKILLS")
    if override:
        return Path(override).expanduser()
    return Path(__file__).resolve().parent / BUILTIN_SKILLS_DIR_NAME


class _BadOpening(ValueError):
    pass


_KEY = re.compile(r"""^(?:"([^"]*)"|'([^']*)'|([^\s#'"\[\]{}:-][^:]*?|-[^\s:][^:]*?))[ \t]*:(?:[ \t]+(.*))?$""")
_BLOCK = re.compile(r"^[|>][+-]?[0-9]?[+-]?(?:[ \t]+#.*)?$")
_NESTED = re.compile(r"^(?:-(?:\s|$)|[^\s#][^:]*:(?:\s|$))")


def _bad_line(number: int) -> _BadOpening:
    return _BadOpening(f"开头那段格式不对：第 {number} 行看不懂")


def _quoted(raw: str, block: list[str], number: int) -> str:
    """双引号 / 单引号的一段字。闭不上时连着下面缩进的那几行再试一次（引号里的字可以折行）。"""
    candidates = [raw] + ([" ".join([raw, *(line.strip() for line in block)])] if block else [])
    for text in candidates:
        if text.startswith('"'):
            try:
                value, end = json.JSONDecoder().raw_decode(text)
            except json.JSONDecodeError:
                continue
        else:
            match = re.match(r"'((?:[^']|'')*)'", text)
            if match is None:
                continue
            value, end = match.group(1).replace("''", "'"), match.end()
        rest = text[end:].strip()
        if isinstance(value, str) and (not rest or rest.startswith("#")):
            return value
    raise _bad_line(number)


def _block_scalar(indicator: str, block: list[str]) -> str:
    """``|`` 照原样分行，``>`` 把相邻的行接成一行（空行是分段）。"""
    indent = min((len(line) - len(line.lstrip()) for line in block if line.strip()), default=0)
    lines = [line[indent:] if line.strip() else "" for line in block]
    if indicator.startswith("|"):
        return "\n".join(lines)
    paragraphs: list[str] = []
    current: list[str] = []
    for line in lines:
        if line:
            current.append(line)
        elif current:
            paragraphs.append(" ".join(current))
            current = []
    if current:
        paragraphs.append(" ".join(current))
    return "\n".join(paragraphs)


def _value(raw: str, block: list[str], number: int) -> str | None:
    """一格的值：一段字，或者 ``None``（下面挂着一组子项、方括号花括号那种，不是一段字）。"""
    if not raw:
        filled = [line.strip() for line in block if line.strip() and not line.lstrip().startswith("#")]
        if not filled:
            return ""
        if _NESTED.match(filled[0]):
            return None
        return " ".join(filled)
    if _BLOCK.match(raw):
        return _block_scalar(raw, block)
    if raw[0] in "\"'":
        return _quoted(raw, block, number)
    if raw[0] in "[{":
        return None
    plain = re.split(r"[ \t]+#", raw, maxsplit=1)[0].strip()
    return " ".join([plain, *(line.strip() for line in block if line.strip())])


def split_opening(text: str) -> tuple[dict[str, str | None], str]:
    """``SKILL.md`` → （开头那段里的各格, 正文）。开头那段不对抛 ``_BadOpening``，消息是给作者的话。

    只认通行写法里用得到的那一小块（``键: 值``、引号、``|`` / ``>`` 的多行、下面挂子项的整格跳过），不引一个解析库进便携包。
    认不出的行不猜，直接说第几行看不懂。
    """
    lines = text.lstrip("﻿").splitlines()
    if not lines or lines[0].rstrip() != "---":
        raise _BadOpening(NO_OPENING)
    closing = next((index for index in range(1, len(lines)) if lines[index].rstrip() == "---"), None)
    if closing is None:
        raise _BadOpening(NO_CLOSING)
    values: dict[str, str | None] = {}
    index = 1
    while index < closing:
        line = lines[index]
        number = index + 1
        index += 1
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line[0] in " \t":
            raise _bad_line(number)
        match = _KEY.match(line.rstrip())
        if match is None:
            raise _bad_line(number)
        key = next(group for group in match.groups()[:3] if group is not None).strip()
        raw = (match.group(4) or "").strip()
        block: list[str] = []
        while index < closing and (not lines[index].strip() or lines[index][0] in " \t"):
            block.append(lines[index])
            index += 1
        while block and not block[-1].strip():
            block.pop()
        values[key] = _value(raw, block, number)
    body_lines = lines[closing + 1:]
    while body_lines and not body_lines[0].strip():
        body_lines.pop(0)
    return values, "\n".join(body_lines).rstrip()


def _one_line(value: str | None) -> str:
    return " ".join((value or "").split())


def _inside(path: Path, directory: Path) -> bool:
    """``path`` 顺着符号链接走到底，还在 ``directory`` 里面。"""
    try:
        return path.resolve(strict=True).is_relative_to(directory.resolve(strict=True))
    except (OSError, RuntimeError):
        return False


def _read_text(path: Path) -> tuple[str, bool]:
    """读一个文字文件的开头（最多 ``_READ_BYTES`` 字节）→（字, 是不是没读完）。不是 UTF-8 文字抛 ``UnicodeDecodeError``。

    换行一律统一成 ``\\n``：Windows 记事本存的是 ``\\r\\n``，老 Mac 的是单独的 ``\\r``。``SKILL.md`` 和 ``read_skill`` 读的别的文件
    都从这里进来，后面看到的字和 ``\\n`` 写的那一份逐字一样（认不出开头那段时给作者的原文、给 AI 的正文都不带 ``\\r``）。
    """
    with path.open("rb") as handle:
        raw = handle.read(_READ_BYTES + 1)
    cut = len(raw) > _READ_BYTES
    decoder = codecs.getincrementaldecoder("utf-8")()
    # 截在半个字上不算坏：没读完时最后那几个字节交给增量解码器留着。
    text = decoder.decode(raw[:_READ_BYTES] if cut else raw, final=not cut)
    if "\x00" in text:
        raise UnicodeDecodeError("utf-8", raw[:1], 0, 1, "NUL byte")
    # 先换 `\r\n` 再换剩下的 `\r`：反过来 `\r\n` 会变成两行。
    return text.replace("\r\n", "\n").replace("\r", "\n"), cut


def _file_skill(directory: Path, enabled: bool, source: Source = "file") -> Skill:
    folder = directory.name

    def skill(error: str | None, name: str = folder, description: str = "", body: str = "") -> Skill:
        return Skill(
            id=folder, name=name, description=description, source=source, mode="on-demand",
            enabled=enabled, error=error, folder=folder, directory=directory, body=body,
        )

    if folder.startswith(MANAGED_PREFIX):
        return skill(RESERVED_FOLDER)
    skill_file = directory / SKILL_FILE
    if not skill_file.is_file():
        return skill(NO_SKILL_FILE)
    if not _inside(skill_file, directory):
        return skill(SKILL_FILE_OUTSIDE)
    try:
        text, _ = _read_text(skill_file)
    except UnicodeDecodeError:
        return skill(NOT_TEXT)
    except OSError:
        return skill(UNREADABLE)
    try:
        values, body = split_opening(text)
    except _BadOpening as exc:
        return skill(str(exc), body=text)
    for key in ("name", "description"):
        if key in values and values[key] is None:
            return skill(f"开头那段格式不对：{key} 要写成一段字", body=body)
    name = _one_line(values.get("name")) or folder
    description = _one_line(values.get("description"))
    if not description:
        return skill(MISSING_DESCRIPTION, name=name, body=body)
    return skill(None, name=name, description=description, body=body)


def _skill_folders(root: Path) -> dict[str, Path]:
    """一个技能文件夹底下的每个技能文件夹（藏起来的、散放的文件不算），按文件夹名。文件夹不在就是一个都没有。"""
    try:
        entries = list(root.iterdir())
    except OSError:
        return {}
    return {entry.name: entry for entry in entries if not entry.name.startswith(".") and entry.is_dir()}


def scan_file_skills(disabled: Collection[str] | None = None) -> list[Skill]:
    """内置的和 ``<data>/skills`` 里的，每个文件夹一项（认不出的照样列），按名字排。

    **同一个文件夹名两边都有时只列作者那份**（data）：id 就是文件夹名，开关按 id 记，两份同时列出来就是同一个 id 两行。
    作者那份认不出也不退回内置那一份——退回去，作者改坏了自己那份却看见 AI 照用旧的，不知道自己那份没生效。
    """
    off = set(disabled_skills() if disabled is None else disabled)
    found: dict[str, tuple[Path, Source]] = {
        name: (path, "builtin") for name, path in _skill_folders(builtin_skills_root()).items()
    }
    found.update({name: (path, "file") for name, path in _skill_folders(skills_root()).items()})
    skills = [_file_skill(path, name not in off, source) for name, (path, source) in found.items()]
    return sorted(skills, key=lambda item: (item.name, item.id))


def list_skills(writing_rules: Sequence[Mapping[str, Any]] | None) -> list[Skill]:
    """整份清单：写作守则那一项在前（``writing_rules`` 是 ``None`` = 没开书，就没有这一项），文件技能按名字排。"""
    managed = [writing_rules_skill(writing_rules)] if writing_rules is not None else []
    return managed + scan_file_skills()


def skills_listing(writing_rules: Sequence[Mapping[str, Any]] | None) -> dict[str, Any]:
    """``GET /skills``。"""
    root = skills_root()
    return {
        "root": str(root),
        "rootExists": root.is_dir(),
        "skills": [skill.summary() for skill in list_skills(writing_rules)],
    }


def _by_id(skills: Sequence[Skill], skill_id: str) -> Skill:
    found = next((skill for skill in skills if skill.id == skill_id), None)
    if found is None:
        raise SkillNotFound(skill_id)
    return found


def skill_files(skill: Skill) -> list[str]:
    """技能文件夹里除 ``SKILL.md`` 以外的文件，相对路径（``/`` 分隔），按路径排；藏起来的（``.`` 开头）和指出文件夹的不列。"""
    if skill.directory is None:
        return []
    found: list[str] = []
    for current, folders, names in os.walk(skill.directory, followlinks=False):
        folders[:] = sorted(name for name in folders if not name.startswith("."))
        for name in sorted(names):
            if name.startswith("."):
                continue
            path = Path(current) / name
            relative = path.relative_to(skill.directory).as_posix()
            if relative == SKILL_FILE or not path.is_file() or not _inside(path, skill.directory):
                continue
            found.append(relative)
            if len(found) >= FILES_LIMIT:
                return found
    return found


def skill_detail(skill_id: str, writing_rules: Sequence[Mapping[str, Any]] | None) -> dict[str, Any]:
    """``GET /skills/{id}``。没有这一项抛 ``SkillNotFound``。"""
    skill = _by_id(list_skills(writing_rules), skill_id)
    return {
        "id": skill.id, "name": skill.name, "description": skill.description,
        "body": skill.body, "files": skill_files(skill),
    }


def set_skill_enabled(skill_id: str, enabled: bool) -> dict[str, Any]:
    """``PUT /skills/{id}/enabled``：记进全局设置，回更新后的那一项。"""
    if skill_id == WRITING_RULES_SKILL_ID:
        raise SkillNotToggleable("写作守则没有总开关：去「写作守则」那一栏逐条启用或停用。")
    skill = _by_id(scan_file_skills(), skill_id)
    if skill.error is not None:
        raise SkillNotToggleable(f"这个技能认不出来（{skill.error}），改好了才能启用或停用。")
    set_skill_disabled(skill_id, not enabled)
    return _by_id(scan_file_skills(), skill_id).summary()


# ---------------------------------------------------------------------------
# AI 那一侧
# ---------------------------------------------------------------------------

# 「可用技能」那一段末尾的规矩（skills agent 派单 C6 的字，逐字；作者 10-11：「可以在现有提示词中添加邀请使用技能，并阅读「技能总览」
# 以获得……的内容介绍」）。三段拼起来（`skills_rule`）：中间那句指向「内置技能总览」，只有清单里真有一项能用的「内置技能总览」时才带——作者
# 关掉或删掉它，这句跟着消失，不指向一个读不到的技能。~~`SKILLS_RULE` 一整句~~（派单 C1 第三节那一版）：中间那句有了条件，拆成三段。
# ~~「技能总览」~~：作者 10-11「技能总览改名为「内置技能总览」以消除歧义」，文件夹、`name:`、这里的名字一起换；这句别的字不动。
# HEAD 派单 C11 换过字（10-11 实测：「根据小说设定，帮我整理一份本书纲领」那一轮一个技能都没读——~~「协作写作时多用技能：规划剧情、写卷纲章纲……
# 这类事」~~列的事里没有整理纲领、搭设定）。HINT、TAIL 照旧。
SKILLS_RULE_HEAD = (
    "协作写作时先读技能再动手：凡是关于这本书怎么写的事——整理纲领、搭设定和世界观、规划剧情、写卷纲章纲、划节拍、"
    "设计人物和感情线、起书名写简介、续写改写、审稿——先用 read_skill 把对得上的技能读了，几项可以在同一次回复里一起读，"
    "照着技能里的做法和判据做；拿不准要不要读，就读。只有闲聊、查一个事实、改一个词这类小事不用。"
)
SKILLS_OVERVIEW_HINT = (
    "一件事跨好几层、或者不确定该读哪几个时，先读「内置技能总览」：它讲各技能管哪一层、作者常见的请求该读哪几个、全套统一的记号和工具规矩。"
)
SKILLS_RULE_TAIL = (
    "前面几轮读过的技能，上面还看得到全文的不用重读；只剩位置（pointer）的，要照着做就用 read_skill 重读，别凭记忆。"
    "作者在上下文里点名带上的技能，正文已经附在这一轮里，不用再读。"
    "技能正文点名的参考文件（本技能或别的技能文件夹里的），需要时用 read_skill 带 path 读。"
    "对不上就别读。"
)
# 「内置技能总览」认名字（同 `read_skill` 按名字认的那一路），不认文件夹：作者那份同名的会盖掉内置的那份，认的是清单上那一项。
# 旧名「技能总览」不认：这句提示里写的是「内置技能总览」，清单上只有一项叫旧名的时候，AI 照这句去 `read_skill` 会读不到。
SKILLS_OVERVIEW_NAME = "内置技能总览"


def skills_rule(listed: Sequence[Skill]) -> str:
    """「可用技能」那一段末尾的规矩：``HEAD`` +（``listed`` 里有名字正好是「内置技能总览」的那一项时）``HINT`` + ``TAIL``。

    ``listed`` 是那一段列出来的那几项（已经只剩能用的）：「内置技能总览」关掉了、认不出来，就不在里面，这句提示也就不出。
    """
    overview = any(skill.name == SKILLS_OVERVIEW_NAME for skill in listed)
    return SKILLS_RULE_HEAD + (SKILLS_OVERVIEW_HINT if overview else "") + SKILLS_RULE_TAIL


def skills_prompt_section() -> str | None:
    """系统提示里「可用技能」那一段：启用的文件技能，每个一行「名字：说明」，外加那句规矩（`skills_rule`）。一个都没有时整段不出现。

    只列名字和说明，**不放正文**：文件技能是按需的，正文由 AI 自己用 ``read_skill`` 读。写作守则不在这里列（只扫文件技能）——
    它是常驻的，作者这一轮在上下文里勾着的那几条带在上下文清单里（系统提示开头那段讲写作守则的那一句说的就是这个；~~每一轮已经整段带在~~，
    单子 order-be-unticked-rules）。

    段头 ~~「作者放进技能文件夹的做法说明」~~（派单 C6：现在大多数技能是内置的，不再都是作者放进技能文件夹的）。
    """
    listed = [skill for skill in scan_file_skills() if skill.usable]
    if not listed:
        return None
    lines = "\n".join(f"- {skill.name}：{skill.description}" for skill in listed)
    return f"可用技能（网文写作的专家做法和作者自己的做法说明，按需取用）：\n{lines}\n{skills_rule(listed)}"


def _missing(ref: str, skills: Sequence[Skill]) -> dict[str, Any]:
    names = "、".join(f"「{skill.name}」" for skill in skills if skill.usable)
    tail = f"能读的技能：{names}。" if names else "现在没有能读的技能。"
    return {"found": False, "message": f"没有叫「{ref}」的技能。{tail}"}


def _lookup(skills: Sequence[Skill], ref: str) -> Skill | dict[str, Any]:
    """id 先认，认不上再按名字认；几个技能同名时要 id。"""
    key = ref.strip().strip("「」")
    exact = next((skill for skill in skills if skill.id == key), None)
    if exact is not None:
        return exact
    named = [skill for skill in skills if skill.name == key]
    if len(named) == 1:
        return named[0]
    if len(named) > 1:
        ids = "、".join(skill.id for skill in named)
        return {"found": False, "message": f"有好几个技能都叫「{key}」（id：{ids}），用 id 指定读哪一个。"}
    return _missing(key, skills)


def _with_limit(text: str, cut: bool) -> str:
    if len(text) > READ_LIMIT:
        return f"{text[:READ_LIMIT]}\n\n（只给了前 {READ_LIMIT} 字：这个文件太长，后面还有 {len(text) - READ_LIMIT} 字没给。）"
    if cut:
        return f"{text}\n\n（只给了开头这一部分：这个文件太大，后面的没给。）"
    return text


def _refuse(message: str) -> dict[str, Any]:
    return {"found": False, "message": message}


def _read_in_folder(skill: Skill, path: str) -> dict[str, Any]:
    """技能文件夹里的一个文件。只许在这个文件夹里：绝对路径、``..``、符号链接指出去的一律拒。"""
    assert skill.directory is not None
    raw = path.strip()
    text = raw.replace("\\", "/")
    windows = PureWindowsPath(raw)
    if PurePosixPath(text).is_absolute() or windows.is_absolute() or windows.drive or text.startswith("~"):
        return _refuse(f"path 只能写技能「{skill.name}」文件夹里的相对路径（比如 refs/例子.md），不能写绝对路径。")
    parts = [part for part in text.split("/") if part not in ("", ".")]
    if ".." in parts:
        return _refuse(f"path 不能用 .. 跳出技能「{skill.name}」的文件夹。")
    if not parts:
        return {"found": True, "name": skill.name, "body": _with_limit(skill.body, False)}
    target = skill.directory.joinpath(*parts)
    if not target.exists() and not target.is_symlink():
        listed = "、".join(skill_files(skill)) or "（没有别的文件）"
        return _refuse(f"技能「{skill.name}」的文件夹里没有 {'/'.join(parts)}。文件夹里有：{listed}")
    if not _inside(target, skill.directory):
        return _refuse(f"{'/'.join(parts)} 指向技能「{skill.name}」的文件夹外面，读不了。")
    if target.resolve() == (skill.directory / SKILL_FILE).resolve():
        return {"found": True, "name": skill.name, "body": _with_limit(skill.body, False)}
    if target.is_dir():
        inner = [item for item in skill_files(skill) if item.startswith(f"{'/'.join(parts)}/")]
        return _refuse(f"{'/'.join(parts)} 是一个文件夹，不是文件。里面有：{'、'.join(inner) or '（没有文件）'}")
    try:
        content, cut = _read_text(target)
    except UnicodeDecodeError:
        return _refuse(f"{'/'.join(parts)} 不是文字文件（读不出 UTF-8 的字），读不了。")
    except OSError:
        return _refuse(f"{'/'.join(parts)} 读不出来，可能没有读它的权限。")
    return {"found": True, "name": skill.name, "body": _with_limit(content, cut)}


def read_skill(writing_rules: Sequence[Mapping[str, Any]] | None, skill: str, path: str | None = None,
               included_rule_ids: Collection[str] | None = None) -> dict[str, Any]:
    """AI 工具 ``read_skill`` 的回包：``{found, name, body}`` 或 ``{found: false, message}``，不抛。

    不给 ``path``（或给空串）回 ``SKILL.md`` 正文（去掉开头那段）；给了回技能文件夹里那个文件的字。写作守则那一项回启用的
    那几条照发出去的样子，和 ``read_writing_rules`` 是同一份；作者这一轮在上下文里没勾的那一行标一句（``included_rule_ids``，
    ``writing_rules_body``；单子 order-be-unticked-rules）。
    """
    skills = list_skills(writing_rules)
    found = _lookup(skills, skill)
    if isinstance(found, dict):
        return found
    if not found.enabled:
        return _refuse(f"技能「{found.name}」作者关掉了，这一轮别用它。")
    if found.error is not None:
        return _refuse(f"技能「{found.name}」认不出来（{found.error}），读不了。")
    if found.source == "managed":
        if path:
            return _refuse(f"「{found.name}」没有文件夹，不用 path。")
        body = found.body if included_rule_ids is None else writing_rules_body(writing_rules, included_rule_ids)
        return {"found": True, "name": found.name, "body": body or "本书没有启用的写作守则。"}
    if path:
        return _read_in_folder(found, path)
    return {"found": True, "name": found.name, "body": _with_limit(found.body, False)}


# ---------------------------------------------------------------------------
# 本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口」）
# ---------------------------------------------------------------------------
#
# 协作栏「上下文」里作者点名的那几项（`forwardedProps.forcedSkillIds`）：这一轮把正文直接附在「这一轮的那一段」里（`agent.dispatch` 的
# `round_text`，挪在历史之后、作者这一轮的话前面），**不进固定段、不动历史**——缓存前缀照旧。只管这一轮，下一轮不带就没有。

FORCED_SKILLS_LIMIT = 3
FORCED_SKILLS_LEAD = (
    "作者指定这一轮照下面这几项技能做，正文已附上，不用再 read_skill 读正文；正文点名的参考文件需要时仍用 read_skill 带 path 读。"
)


class ForcedSkillRefused(ValueError):
    """点名的技能带不上（接口回 422，``str(exc)`` 是给作者的话，前端原样上屏）。"""


@dataclass(frozen=True)
class ForcedSkill:
    id: str
    name: str
    body: str


def forced_skills(skill_ids: Sequence[str]) -> list[ForcedSkill]:
    """作者点名的那几项（按点名的先后，重复的只算一次）。不存在、关着、认不出、写作守则、超过 3 项 → ``ForcedSkillRefused``。

    正文就是 ``read_skill`` 不带 path 读到的那一份（同一个函数：同样的 20000 字上限和截断说明），不另读一份。
    """
    ids = list(dict.fromkeys(skill_ids))
    if len(ids) > FORCED_SKILLS_LIMIT:
        raise ForcedSkillRefused(f"一轮最多带 {FORCED_SKILLS_LIMIT} 项技能")
    skills = scan_file_skills()
    picked: list[ForcedSkill] = []
    for skill_id in ids:
        if skill_id == WRITING_RULES_SKILL_ID or skill_id.startswith(MANAGED_PREFIX):
            raise ForcedSkillRefused("写作守则每一轮都已整段带上，不用再选")
        skill = next((one for one in skills if one.id == skill_id), None)
        if skill is None:
            raise ForcedSkillRefused(f"没有叫「{skill_id}」的技能")
        if not skill.enabled:
            raise ForcedSkillRefused(f"技能「{skill.name}」作者关掉了")
        if skill.error is not None:
            raise ForcedSkillRefused(f"技能「{skill.name}」认不出来（{skill.error}）")
        read = read_skill(None, skill.id)
        if read.get("found") is not True:
            raise ForcedSkillRefused(str(read.get("message") or f"技能「{skill.name}」读不了"))
        picked.append(ForcedSkill(id=skill.id, name=skill.name, body=str(read["body"])))
    return picked


def forced_skills_section(picked: Sequence[ForcedSkill]) -> str | None:
    """「这一轮的那一段」里附上的那几项技能正文；一项都没点名时没有这一段。"""
    if not picked:
        return None
    blocks = [f"【技能：{skill.name}】\n{skill.body}\n【技能「{skill.name}」完】" for skill in picked]
    return "\n".join([FORCED_SKILLS_LEAD, *blocks])
