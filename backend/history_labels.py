"""「应用变更前」「撤回变更前」那一份的名字带上这一次动的是哪几条提议（`docs/history-redesign.md` 第 3 节：「应用变更前 · <那一条
提议的摘要>」，作者在列表里分得清是哪一次应用）。

**前端只给条目 id**（`POST /history` 的 `itemIds`），文字一个字都不收：这里拿 id 去协作记录里查真实的条目（哪一类、动的是哪一章 /
哪张卡），名字照**现在的书**翻——打这一份的时候书还没被这几条改动，和存下来的那一份是同一刻的样子。翻名字走历史面板「改了什么」
同一套读法（`history_compare.read_state`）：章号是全书第几章，关系卡叫「甲 → 乙」，同一张面板上前后两处说法一样。id 本身永远
不进名字（查不到名字时退回提议那一刻记下的名字，再不行就叫「未命名」）。

拼法：`<头> · <第一条的说法>`，一次不止一条再接「等 N 条」（N 是查得到的条数）：

- 「应用变更前 · 第3章 正文」「应用变更前 · 设定卡「青绫纸」等 3 条」「撤回变更前 · 新计划节点「夜巡」」
- 没带 id、一条都查不到、查的途中出了错：只写头（「应用变更前」）——**名字只是个说明，打不打得成这一份不能被它拖累**：
  采纳前这一份打不成，采纳就停在第一步（前端「没写成」）。

长度：名字那一截最多 `NAME_LIMIT` 个字（超出的截断加「…」），一整句落在列表一行里放得下的长度（`LABEL_LIMIT` 兜底）。
"""
from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .change_set import get_items
from .history_compare import BookState, first_line, load_current_state
from .storage import PackageError

# 名字那一截（卡名、节点名、守则的头几个字……）最多几个字：列表一行左边还有时间、右边还有来源小签。
NAME_LIMIT = 12
# 一整句的上限（码位）。上面那几截拼起来本来就到不了，这一道是兜底：哪天表里多一种说法忘了截，也不会撑出一行。
LABEL_LIMIT = 36
UNNAMED = "未命名"
_LOG = logging.getLogger(__name__)

# 一类提议怎么说：(target, payload, base, 现在的书) → 说法；说不出回 `None`。
Subject = Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], BookState], str | None]


def _clip(text: str, limit: int = NAME_LIMIT) -> str:
    """第一行非空的字、空白压成一个，超出 `limit` 个字截断加「…」。空的叫「未命名」。"""
    flat = " ".join(first_line(text).split())
    if not flat:
        return UNNAMED
    return flat if len(flat) <= limit else flat[:limit] + "…"


def _named(word: str, name: str) -> str:
    return f"{word}「{_clip(name)}」"


def _str(mapping: Mapping[str, Any], key: str) -> str | None:
    value = mapping.get(key)
    return value if isinstance(value, str) and value != "" else None


def _chapter(state: BookState, chapter_id: object, aspect: str | None) -> str | None:
    """「第3章 正文」：章号是全书第几章（同面板）。这一章现在不在书里了就说不出（采纳本来也落不下去），交给下一条。"""
    number = state.chapter_numbers.get(str(chapter_id)) if chapter_id is not None else None
    if number is None:
        return None
    return f"第{number}章" if aspect is None else f"第{number}章 {aspect}"


def _existing(state: BookState, family: str, word: str, entry_id: object, fallback: str | None) -> str | None:
    """已有的一条：名字按现在的书翻，书里没有了用提议那一刻记下的（`base.title`）；两边都没有就说不出。"""
    name = state.names.get(family, {}).get(str(entry_id)) if entry_id is not None else None
    if name is None:
        name = fallback
    return None if name is None else _named(word, name)


def _relation(state: BookState, relation_id: object, base: Mapping[str, Any]) -> str | None:
    item = state.items["relation"].get(str(relation_id)) if relation_id is not None else None
    if item is not None:
        return _named("关系卡", item.name)
    a_id, b_id = base.get("a_id"), base.get("b_id")
    if a_id is None or b_id is None:
        return None
    return _named("关系卡", _pair(state, a_id, b_id, directed=base.get("directed") is True))


def _pair(state: BookState, a_id: object, b_id: object, *, directed: bool) -> str:
    """关系两头的卡名，同 `history_compare.read_state` 的关系卡名：「甲 → 乙」，无向「甲 — 乙」。"""
    concepts = state.names.get("concept", {})
    return f"{concepts.get(str(a_id), UNNAMED)} {'→' if directed else '—'} {concepts.get(str(b_id), UNNAMED)}"


def _card(state: BookState, target: Mapping[str, Any], base: Mapping[str, Any]) -> str | None:
    """设定卡那两类（描述、在场区间）：`base.kind` 是后端反查出来的真身（概念还是关系）。"""
    card_id = base.get("id", target.get("id"))
    if base.get("kind") == "relation":
        return _relation(state, card_id, base)
    return _existing(state, "concept", "设定卡", card_id, None)


def _material(state: BookState, material_id: object, fallback: str | None = None) -> str | None:
    """一份参考资料：名字按现在的书翻；书里没有了（删的那一条，H 单）用提议那一刻记下的标题。"""
    item = state.items["material"].get(str(material_id)) if material_id is not None else None
    if item is not None:
        return _named("参考资料", item.name)
    return None if fallback is None else _named("参考资料", fallback)


def _note(state: BookState, note_id: object, fallback_body: str | None) -> str | None:
    """一条笔记：名字是正文第一行（同面板、同作者界面），按现在的书翻；书里没有了用提议那一刻记下的正文。空笔记叫「新笔记」（界面上的叫法）。"""
    item = state.items["note"].get(str(note_id)) if note_id is not None else None
    if item is not None:
        return _named("笔记", item.name or "新笔记")
    if fallback_body is None:
        return None
    return _named("笔记", first_line(fallback_body) or "新笔记")


def _writing_rule(state: BookState, rule_id: object, fallback_text: str | None) -> str | None:
    """一条写作守则：名字是正文第一行（同面板），按现在的书翻；书里没有了（删的那一条，F 单）用提议那一刻记下的正文。"""
    item = state.items["writingRule"].get(str(rule_id)) if rule_id is not None else None
    if item is not None:
        return _named("写作守则", item.name)
    return None if fallback_text is None else _named("写作守则", fallback_text)


def _aspect(subject: str | None, aspect: str) -> str | None:
    """「卷「X」卷纲」：名字后面接动的是哪一格。"""
    return None if subject is None else subject + aspect


def _first(values: object) -> object:
    return values[0] if isinstance(values, list) and values else None


def _new(word: str, key: str = "title") -> Subject:
    """新增的那几类：名字就是提议里写的（书里还没有它）。"""
    return lambda target, payload, base, state: _named(f"新{word}", _str(payload, key) or "")


# ~~四十七类~~ ~~五十五类~~ ~~六十类~~ ~~六十五类~~ ~~六十六类~~ 六十九类提议各怎么说（10-15 G 单加了笔记、笔记文件夹那八类，D 单加了设定卡分类那五类，H 单加了
# 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组那五类，E 单加了删概念卡，F 单加了写作守则改一格 / 删、改书名那三类；`contracts/proposal-payloads.json`
# 那一张清单；测试钉着两边一样多）。字段名照各类提议自己记下的形状
# （`agent_tools.py` 的 `propose_*`）：正文、章纲是 snake_case 的 `chapter_id`，结构那几类是 camelCase。
SUBJECTS: dict[str, Subject] = {
    "text.replace": lambda t, p, b, s: _chapter(s, t.get("chapter_id"), "正文"),
    "text.insert": lambda t, p, b, s: _chapter(s, t.get("chapter_id"), "正文"),
    "chapter.outline": lambda t, p, b, s: _chapter(s, t.get("chapter_id"), "章纲"),
    "chapter.rename": lambda t, p, b, s: _chapter(s, t.get("chapterId"), "章名"),
    "chapter.move": lambda t, p, b, s: _chapter(s, t.get("chapterId"), "移动"),
    "chapter.remove": lambda t, p, b, s: _chapter(s, t.get("chapterId"), "删除"),
    "chapter.split": lambda t, p, b, s: _chapter(s, t.get("chapterId"), "拆分"),
    "chapter.merge": lambda t, p, b, s: _chapter(s, _first(t.get("chapterIds")), "合并"),
    "chapter.add": _new("章"),
    "volume.outline": lambda t, p, b, s: _aspect(_existing(s, "volume", "卷", t.get("volume_id"), None), "卷纲"),
    "volume.rename": lambda t, p, b, s: _existing(s, "volume", "卷", t.get("volumeId"), _str(b, "title")),
    "volume.move": lambda t, p, b, s: _existing(s, "volume", "卷", t.get("volumeId"), None),
    "volume.remove": lambda t, p, b, s: _existing(s, "volume", "卷", t.get("volumeId"), _str(b, "title")),
    "volume.add": _new("卷"),
    "beat.range": lambda t, p, b, s: _existing(s, "beat", "节拍", t.get("beatId"), _str(b, "title")),
    "beat.move": lambda t, p, b, s: _existing(s, "beat", "节拍", t.get("beatId"), None),
    "beat.remove": lambda t, p, b, s: _existing(s, "beat", "节拍", t.get("beatId"), _str(b, "title")),
    "beat.split": lambda t, p, b, s: _existing(s, "beat", "节拍", t.get("beatId"), None),
    "beat.merge": lambda t, p, b, s: _existing(s, "beat", "节拍", _first(t.get("beatIds")), None),
    "beat.add": _new("节拍"),
    "story_line.rename": lambda t, p, b, s: _existing(s, "storyLine", "故事线", t.get("id"), _str(b, "title")),
    "story_line.move": lambda t, p, b, s: _existing(s, "storyLine", "故事线", t.get("id"), None),
    "story_line.remove": lambda t, p, b, s: _existing(s, "storyLine", "故事线", t.get("id"), _str(b, "title")),
    "story_line.add": _new("故事线"),
    # 改故事线的设置（C2 B 步）：改作用描述、改节点模板是两条，说的是哪条线的哪一样。
    "story_line.settings": lambda t, p, b, s: _aspect(
        _existing(s, "storyLine", "故事线", t.get("id"), _str(b, "title")), "节点模板" if "fields" in p else "作用描述",
    ),
    "plan.node.body": lambda t, p, b, s: _existing(s, "planNode", "计划节点", t.get("id", t.get("node_id")), _str(b, "title")),
    "plan.node.move": lambda t, p, b, s: _existing(s, "planNode", "计划节点", t.get("id"), _str(b, "title")),
    "plan.node.remove": lambda t, p, b, s: _existing(s, "planNode", "计划节点", t.get("id"), _str(b, "title")),
    "plan.node.add": _new("计划节点"),
    # 改计划节点的几格（作者 10-07）：一条只改一格，说的是哪个节点的哪一格（改标题、改时间是两条）。
    "plan.node.fields": lambda t, p, b, s: _aspect(
        _existing(s, "planNode", "计划节点", t.get("id"), _str(b, "title")),
        "标题" if "title" in p else "字段" if "values" in p else "时间",
    ),
    # 对应正文那三类：动的是那个节点的「对应正文」那一格（同卷纲那一句的说法）。
    "plan.node.ref.add": lambda t, p, b, s: _aspect(_existing(s, "planNode", "计划节点", t.get("node_id"), _str(b, "title")), "对应正文"),
    "plan.node.ref.update": lambda t, p, b, s: _aspect(_existing(s, "planNode", "计划节点", t.get("node_id"), _str(b, "title")), "对应正文"),
    "plan.node.ref.remove": lambda t, p, b, s: _aspect(_existing(s, "planNode", "计划节点", t.get("node_id"), _str(b, "title")), "对应正文"),
    "time.point.rename": lambda t, p, b, s: _existing(s, "timeNode", "时间点", t.get("id"), _str(b, "title")),
    "time.point.move": lambda t, p, b, s: _existing(s, "timeNode", "时间点", t.get("id"), _str(b, "title")),
    "time.point.remove": lambda t, p, b, s: _existing(s, "timeNode", "时间点", t.get("id"), _str(b, "title")),
    "time.point.add": _new("时间点"),
    "card.description": lambda t, p, b, s: _card(s, t, b),
    "card.existence": lambda t, p, b, s: _card(s, t, b),
    "card.fields": lambda t, p, b, s: _card(s, t, b),
    # 改字段值（C2）：说的是哪张卡的「字段」那一格（同卷纲那一句的说法）。
    "card.field_values": lambda t, p, b, s: _aspect(_card(s, t, b), "字段"),
    "card.add": _new("设定卡"),
    "relation.add": lambda t, p, b, s: _named(
        "新关系卡", _pair(s, t.get("a_id"), t.get("b_id"), directed=p.get("directed") is True)
    ),
    "relation.remove": lambda t, p, b, s: _relation(s, t.get("id"), b),
    # 删概念卡（E 单）：采纳了书里就没有这张卡了，名字用提议那一刻记下的（base.title）。
    "card.remove": lambda t, p, b, s: _existing(s, "concept", "设定卡", t.get("id"), _str(b, "title")),
    "material.edit": lambda t, p, b, s: _material(s, t.get("materialId")),
    "material.add": _new("参考资料"),
    "writing.rule.add": _new("写作守则", "text"),
    # 笔记、笔记文件夹（G 单，10-15）：笔记的名字是正文第一行；改 / 删的书里没有了，用提议那一刻记下的正文（`base`）。
    "note.add": _new("笔记", "body"),
    "note.edit": lambda t, p, b, s: _note(s, t.get("noteId"), _str(_mapping(b.get("before")), "body")),
    "note.move": lambda t, p, b, s: _note(s, t.get("noteId"), None),
    "note.remove": lambda t, p, b, s: _note(s, t.get("noteId"), _str(b, "body")),
    "note.folder.add": _new("笔记文件夹"),
    "note.folder.rename": lambda t, p, b, s: _existing(
        s, "noteFolder", "笔记文件夹", t.get("folderId"), _str(_mapping(b.get("before")), "title"),
    ),
    "note.folder.move": lambda t, p, b, s: _existing(s, "noteFolder", "笔记文件夹", t.get("folderId"), None),
    "note.folder.remove": lambda t, p, b, s: _existing(s, "noteFolder", "笔记文件夹", t.get("folderId"), _str(b, "title")),
    # 设定卡的分类（作者 10-14 分类工具）：历史对比里没有分类这一样，名字从提议记下的那一份里取（base.name，新建的是 payload.name）。
    "card_category.add": _new("分类", "name"),
    "card_category.rename": lambda t, p, b, s: None if _str(b, "name") is None else _named("分类", _str(b, "name") or ""),
    "card_category.move": lambda t, p, b, s: None if _str(b, "name") is None else _named("分类", _str(b, "name") or ""),
    "card_category.remove": lambda t, p, b, s: None if _str(b, "name") is None else _named("分类", _str(b, "name") or ""),
    "card_category.settings": lambda t, p, b, s: _aspect(
        None if _str(b, "name") is None else _named("分类", _str(b, "name") or ""),
        "字段" if "fields" in p else "正文模板" if "template" in p else "描述",
    ),
    # 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组（H 单，10-15）。删的资料、解散的分组书里没有了，用提议那一刻记下的名字（`base`）；
    # 改节拍说的是哪个节拍的哪一格（同计划节点那一句）。
    "material.move": lambda t, p, b, s: _material(s, t.get("materialId")),
    "material.remove": lambda t, p, b, s: _material(s, t.get("materialId"), _str(b, "title")),
    "beat.fields": lambda t, p, b, s: _aspect(
        _existing(s, "beat", "节拍", t.get("beatId"), None),
        "标题" if "title" in _mapping(p.get("after")) else "颜色" if "color" in _mapping(p.get("after")) else "接着写",
    ),
    "time.folder.add": _new("时间文件夹"),
    "time.folder.dissolve": lambda t, p, b, s: _existing(s, "timeNode", "时间文件夹", t.get("folderId"), _str(b, "title")),
    # 写作守则改字 / 停用启用 / 删、改书名（F 单，10-15）。守则的名字是正文第一行（同面板），按现在的书翻，删了的用提议那一刻记下的正文
    # （`base.text`）；改的说是哪一样（正文 / 停用 / 启用）。书名就叫「书名」。
    "writing.rule.edit": lambda t, p, b, s: _aspect(
        _writing_rule(s, t.get("ruleId"), _str(b, "text")),
        "正文" if "enabled" not in _mapping(p.get("after")) else "启用" if _mapping(p.get("after"))["enabled"] else "停用",
    ),
    "writing.rule.remove": lambda t, p, b, s: _writing_rule(s, t.get("ruleId"), _str(b, "text")),
    "work.title": lambda t, p, b, s: "作品名",
}


def _mapping(value: object) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def subject_of(item: Mapping[str, Any], state: BookState) -> str | None:
    """一条提议动的是哪儿（「第3章 正文」「设定卡「青绫纸」」）；不认识的类、说不出的回 `None`。"""
    subject = SUBJECTS.get(str(item.get("kind")))
    if subject is None:
        return None
    return subject(_mapping(item.get("target")), _mapping(item.get("payload")), _mapping(item.get("base")), state)


def items_label(package: str | Path, head: str, item_ids: Sequence[str]) -> str:
    """`head`（「应用变更前」「撤回变更前」）后面接上这几条提议的说法；见模块抬头。说不出就只回 `head`。"""
    ids = list(dict.fromkeys(item_ids))
    if not ids:
        return head
    try:
        items = get_items(package, ids)
        if not items:
            return head
        state = load_current_state(package)
        subject = next((found for found in (subject_of(item, state) for item in items) if found is not None), None)
    except (sqlite3.Error, OSError, PackageError, ValueError, TypeError, KeyError, AttributeError) as exc:
        _LOG.warning("history label falls back to the plain head: reason=%s", type(exc).__name__)
        return head
    if subject is None:
        return head
    more = "" if len(items) == 1 else f"{'' if subject.endswith('」') else ' '}等 {len(items)} 条"
    label = f"{head} · {subject}{more}"
    return label if len(label) <= LABEL_LIMIT else label[: LABEL_LIMIT - 1] + "…"
