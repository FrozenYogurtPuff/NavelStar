"""两份书之间「改了什么」：历史版本的摘要、「当前」那一行、任意两份的逐条清单和一条的前后内容，全走这一个比法。

「一份书」是一份存档（`history/<id>.sqlite3`）或者现在的书。先各自读成一张张条目（`BookState`），再逐类比（`compare_states`）。

## 比哪几类（作者在界面上看得见、改得了的）

| 类（kind） | 表 | 比哪几格 | 名字 |
|---|---|---|---|
| `work` 作品名 | `work` | `title` | 作品名 |
| `chapter` 正文 | `chapter` + `chapter_status` | `title`、`text`、`timePointId`、`status`（草稿 / 定稿 / 已发布，CHAPTERSTATE）、位置（换卷）、顺序（同卷里的先后） | 章名（另带 `number`：全书第几章） |
| `volume` 卷 | `volume` | `title`、`outline`（卷纲）、顺序 | 卷名 |
| `chapterOutline` 章纲 | `chapter.outline` | `outline`（空 = 没有章纲：写了第一笔算新增，清空算删掉） | 章名 |
| `beat` 节拍 | `beat` | `title`、`color`、`range`（锚在正文上，见下）、位置（换章） | 节拍名 |
| `storyLine` 故事线 | `story_line` | `title`、`color`、`description`（作用描述）、`fields`（节点模板）、顺序 | 线名 |
| `planNode` 计划节点 | `plan_node` + `text_ref` | `title`、`body`、`timePointId`、`fieldValues`（节点模板里那几格的值）、`textRefs`（正文引用，按先后比内容）、位置（换线 / 换父节点）、顺序 | 节点名 |
| `timeNode` 时间点（含时间文件夹） | `time_node` | `title`、`description`、位置（换文件夹）、顺序 | 名字 |
| `concept` 设定卡 | `concept` + `card_snapshot` + `card_field_value` | `title`、`type`（分类）、`description`、`aliases`、`existsFrom`、`existsUntil`、`snapshots`（随时间点变的那几份描述）、`fieldValues`（分类字段表里那几格在各个时间点的值） | 卡名 |
| `relation` 关系卡 | `relation` + `card_snapshot` + `card_field_value` | `aId`、`bId`、`type`（分类）、`value`（线上的字）、`directed`、`description`、`aliases`、`existsFrom`、`existsUntil`、`snapshots`、`fieldValues` | 「甲 → 乙」（无向「甲 — 乙」，同 `changeList.ts` 的 `relationName`） |
| `cardCategory` 分类（设定卡、关系卡各一串；按「`concept` / `relation`:名字」认，不按 id，见 `read_state`） | `card_category` | `title`（名字）、`description`、`template`（正文模板）、`fields`（字段表）、顺序（同一串里的先后） | 名字 |
| `material` 参考资料 | `material` | `title`、`useWhen`、`body`、顺序 | 标题 |
| `note` 笔记 | `note` | `body`、位置（换文件夹） | 正文第一行非空的字（同前端 `noteTitle`；空笔记给空串，界面自己叫「新笔记」） |
| `noteFolder` 笔记文件夹 | `note_folder` | `title`、位置（换父文件夹） | 名字 |
| `writingRule` 写作守则 | `writing_rule` | `text`、`enabled`（启用 / 停用）、`scope`（适用范围） | 正文第一行非空的字 |

**字段值、字段表、适用范围**（EXP-BATCH3 单 12 · T7，作者 11-03 批；~~这五样不读，面板说「和上一份没有差别」、「存一份」灰掉~~）：比的是存下的值本身
（字段 id、选项 id、时间点 id、范围的键），给作者看的是换成字的那一份（`Item.shown`）——字段、选项改名只算分类 / 故事线那一条改了「字段」，
用它的卡、节点不跟着报「改了」。卡上只比、只列**现在的分类字段表里有的**那几格：换分类时旧字段的值留着、不显示（`cards.carry_field_values`），
作者看不见它们，就不算。节点只比模板里的、填了的那几格（空值同没填）。

**不比的**（纯记账或派生，作者看不见它们自己变）：`work.revision`、`work.schema_version`、`chapter.version`、`schema_migration`、
`chapter_summary`（AI 摘要缓存）、`tombstone`（撤回用的墓碑）、`note.created_at / updated_at`、`writing_rule.created_at /
updated_at / source_change_item_id`、`beat.position`（节拍永远按它在正文里的起点排，作者看不见这个号，2026-09-27 起）、
`beat.tail_following`（「跟着往下写」那根接力棒，写作时自己交接，不是作者设的）、`time_node.kind`（没有哪条路改它）、
一切 `id`（`text_ref.id` 不比，正文引用按内容比）。协作记录（提议、线程）不在 `work.sqlite3` 里，存档里本来就没有。

## 作者没动它，就不许显示成「改了」

- **序号整体挪动不算**：`position` 连号重排（前面插进一章、删掉一章）不比号本身。比的是**同一组里的相对先后**：两边都在这一组
  里的那几条，按旧先后排出新号的序列，取一条最长上升子序列（`_longest_increasing`）——不在里面的那几条才是真被挪过的，报
  「顺序」（`order`）。换了组（章换卷、笔记换文件夹、计划节点换父节点）报「位置」（`location`），不再报顺序。
- **节拍的范围跟着正文挪不算**：正文改了的那一章，旧范围的两头沿着这一章的逐字对照映到新正文里（`text_diff.offset_interval`，
  插入正好落在端点上时前后都认），再按前端「按段吸附」放宽到最近的段首 / 段尾（`paragraph_bounds`）；新范围落在里面就不算改了。
  正文没改的章，范围不一样就是作者拖过。旧范围里的字全删光了、新范围是空的，也不算（那是删字删掉的，不是作者动了节拍）。
- 修订号、更新时间这类随写随变的格子一律不比（上表）。

## 旧存档

存档停在它存下时的表结构（真书里最早的是 v2）。读的时候拷进内存、跑一遍和打开书时同一套迁移（`storage.migrate_connection`）
再读——磁盘上那一份一个字节不动；和「还原到这一份」之后作者看到的是同一个样子（还原之后打开书也是这一套迁移）。
"""
from __future__ import annotations

import json
import sqlite3
import threading
from bisect import bisect_left
from collections import OrderedDict
from collections.abc import Hashable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from .field_templates import FIELD_TYPE_WORDS, is_empty, loads, loads_values, value_text
from .rule_scopes import RULE_SCOPES, scope_label
from .storage import (
    CHAPTER_STATUS_LABEL,
    CURRENT_SCHEMA_VERSION,
    DEFAULT_CHAPTER_STATUS,
    NotFoundError,
    PackageError,
    chapter_statuses,
    migrate_connection,
    note_folder_sort_key,
    open_package,
)
from .text_diff import (
    DiffPart,
    diff_counts,
    diff_text,
    offset_interval,
    paragraph_bounds,
    utf16_width,
)
from .text_metrics import manuscript_character_count

HistoryKind = Literal[
    "work",
    "chapter",
    "volume",
    "chapterOutline",
    "beat",
    "storyLine",
    "planNode",
    "timeNode",
    "concept",
    "relation",
    "cardCategory",
    "material",
    "note",
    "noteFolder",
    "writingRule",
]
HistoryField = Literal[
    "title",
    "text",
    "outline",
    "timePointId",
    "color",
    "range",
    "body",
    "description",
    "type",
    "value",
    "aliases",
    "existsFrom",
    "existsUntil",
    "snapshots",
    "aId",
    "bId",
    "directed",
    "useWhen",
    "enabled",
    "textRefs",
    "location",
    "order",
    "fieldValues",
    "fields",
    "template",
    "scope",
    "status",
]
ChangeKind = Literal["added", "deleted", "changed"]

# 清单里各类的先后（摘要里 `counts` 也照这个排）。
KINDS: tuple[HistoryKind, ...] = (
    "work",
    "chapter",
    "volume",
    "chapterOutline",
    "beat",
    "storyLine",
    "planNode",
    "timeNode",
    "concept",
    "relation",
    "cardCategory",
    "material",
    "note",
    "noteFolder",
    "writingRule",
)
FIELDS: dict[HistoryKind, tuple[HistoryField, ...]] = {
    "work": ("title",),
    "chapter": ("title", "text", "timePointId", "status", "location", "order"),
    "volume": ("title", "outline", "order"),
    "chapterOutline": ("outline",),
    "beat": ("title", "color", "range", "location"),
    "storyLine": ("title", "color", "description", "fields", "order"),
    "planNode": ("title", "body", "timePointId", "fieldValues", "textRefs", "location", "order"),
    "timeNode": ("title", "description", "location", "order"),
    "concept": ("title", "type", "description", "aliases", "existsFrom", "existsUntil", "snapshots", "fieldValues"),
    "relation": (
        "aId", "bId", "type", "value", "directed", "description", "aliases", "existsFrom", "existsUntil", "snapshots", "fieldValues",
    ),
    "cardCategory": ("title", "description", "template", "fields", "order"),
    "material": ("title", "useWhen", "body", "order"),
    "note": ("body", "location"),
    "noteFolder": ("title", "location"),
    "writingRule": ("text", "enabled", "scope"),
}
# 长文字格：一条的前后内容里给逐字对照（其余的并排给两边的值就够）。字段值、字段表一格一行，也给逐字对照。
LONG_FIELDS: frozenset[HistoryField] = frozenset(
    {"text", "outline", "body", "description", "useWhen", "snapshots", "fieldValues", "fields", "template"}
)
# 字段值那一格里认不出的东西怎么写（库里只会有校验过的值，这两句是兜底）。
UNKNOWN_TIME_POINT = "（时间点不存在）"
UNREADABLE_VALUE = "（无法识别的值）"
EMPTY_VALUE = "（空）"
CURRENT = "current"

_WHOLE_BOOK = ("book",)


class SnapshotUnavailable(Exception):
    """存档读不出来：文件没了（`missing=True`），或者在但不是一份读得了的书。"""

    def __init__(self, missing: bool) -> None:
        super().__init__("history snapshot is missing" if missing else "history snapshot is unreadable")
        self.missing = missing


@dataclass(frozen=True)
class Item:
    """一类里的一条。`values` 是要比的那几格；`group` / `rank` 管「位置 / 顺序」，`sort` 只管清单里怎么排。

    `shown`：比的是存下的值、给作者看的是另一份字的那几格（字段值、字段表、适用范围），那一份字。
    """

    id: str
    name: str
    values: dict[str, Any]
    group: tuple[Hashable, ...] | None = None
    rank: tuple[int, str] | None = None
    sort: tuple[Any, ...] = ()
    number: int | None = None
    shown: dict[str, str] = field(default_factory=dict)


@dataclass
class BookState:
    items: dict[HistoryKind, dict[str, Item]]
    # 名字查找（按 id）：给「位置」「时间点」「两头的卡」这些指着别处的格子翻成名字。
    names: dict[str, dict[str, str]]
    chapter_numbers: dict[str, int]
    time_order: dict[str, int] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# 读
# ---------------------------------------------------------------------------


def first_line(text: str) -> str:
    """正文第一行非空的字（同前端 `noteTitle` / `cardTemplates.ts` 的 `firstLine`，空的给空串）。"""
    return next((line.strip() for line in text.split("\n") if line.strip()), "")


def _json_list(raw: object) -> list[Any]:
    try:
        value = json.loads(str(raw))
    except ValueError:
        return [str(raw)]
    return value if isinstance(value, list) else [value]


def _aliases(raw: object) -> tuple[str, ...]:
    return tuple(str(item) for item in _json_list(raw))


def _preorder(rows: list[tuple[str, str | None]]) -> list[str]:
    """先父后子、同层照给的先后（同 `storage._preorder`：孤儿和环接在最后，一条不丢）。"""
    children: dict[str | None, list[str]] = {}
    for node_id, parent_id in rows:
        children.setdefault(parent_id, []).append(node_id)
    ordered: list[str] = []
    seen: set[str] = set()
    stack: list[tuple[str | None, int]] = [(None, 0)]
    while stack:
        parent, index = stack.pop()
        siblings = children.get(parent, [])
        if index >= len(siblings):
            continue
        stack.append((parent, index + 1))
        node_id = siblings[index]
        if node_id in seen:
            continue
        seen.add(node_id)
        ordered.append(node_id)
        stack.append((node_id, 0))
    ordered.extend(node_id for node_id, _ in rows if node_id not in seen)
    return ordered


def _template_text(fields: list[dict[str, Any]]) -> str:
    """字段表 / 节点模板写成字：一个字段一行，「阵营（单选：正派 / 反派）」「境界（任意值）」（同 `field_templates.describe_fields` 的写法）。"""
    lines: list[str] = []
    for one in fields:
        kind = str(one.get("type", ""))
        word = FIELD_TYPE_WORDS.get(kind, kind)
        if kind == "text":
            lines.append(f"{one.get('name', '')}（{word}）")
        else:
            labels = " / ".join(str(option.get("label", "")) for option in one.get("options", [])) or "无选项"
            lines.append(f"{one.get('name', '')}（{word}：{labels}）")
    return "\n".join(lines)


def _value_words(template_field: dict[str, Any], value: Any) -> str:
    """一格的值换成字：单选是选项的字、多选用顿号连起来；空的写「（空）」。"""
    shown = value_text(template_field, value)
    if isinstance(shown, list):
        text = "、".join(str(one) for one in shown)
    elif shown is None or isinstance(shown, str):
        text = shown or ""
    else:
        text = UNREADABLE_VALUE
    return text or EMPTY_VALUE


def _field_values(
    template: list[dict[str, Any]],
    values: dict[tuple[str, str], Any],
    time_names: dict[str, str],
    time_order: dict[str, int],
) -> tuple[dict[tuple[str, str], Any], str]:
    """（要比的那一份, 给作者看的字）。`values` 的键是（字段 id, 时间点 id，`''` 是最初那一份）。

    只留字段表里有的那几格（不在里面的作者看不见）；字按字段表的先后、同一格里最初那一份在前、再按时间轴的先后，一格一行：
    「境界：金丹」「境界 · 青绫抵司：元婴」。
    """
    order = {str(one["id"]): index for index, one in enumerate(template)}
    by_id = {str(one["id"]): one for one in template}
    kept = {key: value for key, value in values.items() if key[0] in order}

    def place(key: tuple[str, str]) -> tuple[int, int, int, str]:
        field_id, point = key
        return (order[field_id], 0 if point == "" else 1, time_order.get(point, len(time_order)), point)

    lines: list[str] = []
    for key in sorted(kept, key=place):
        field_id, point = key
        where = "" if point == "" else f" · {time_names.get(point, UNKNOWN_TIME_POINT)}"
        lines.append(f"{by_id[field_id].get('name', '')}{where}：{_value_words(by_id[field_id], kept[key])}")
    return kept, "\n".join(lines)


def _json_value(raw: object) -> Any:
    try:
        return json.loads(str(raw))
    except ValueError:
        return str(raw)


def read_state(conn: sqlite3.Connection) -> BookState:
    """从一个已经是当前表结构的库里读出一份书。只 SELECT。"""
    work = conn.execute("SELECT title FROM work WHERE id = 1").fetchone()
    if work is None:
        raise PackageError("package has no work record")
    items: dict[HistoryKind, dict[str, Item]] = {kind: {} for kind in KINDS}
    names: dict[str, dict[str, str]] = {}
    items["work"]["work"] = Item("work", str(work[0]), {"title": str(work[0])})

    volumes = conn.execute("SELECT id, position, title, outline FROM volume").fetchall()
    volume_position = {str(row[0]): int(row[1]) for row in volumes}
    names["volume"] = {str(row[0]): str(row[2]) for row in volumes}
    for row in volumes:
        rank = (int(row[1]), str(row[0]))
        items["volume"][str(row[0])] = Item(
            str(row[0]), str(row[2]), {"title": str(row[2]), "outline": str(row[3])},
            group=_WHOLE_BOOK, rank=rank, sort=rank,
        )

    chapters = conn.execute(
        "SELECT id, volume_id, position, title, text, outline, time_point_id FROM chapter"
    ).fetchall()

    def narrative(row: Any) -> tuple[int, int, int, str]:
        # 同 `storage._load_chapters`：卷按卷的先后，没有卷（或卷已经不在）的章排在最后。
        volume_id = row[1]
        if volume_id is not None and str(volume_id) in volume_position:
            return (0, volume_position[str(volume_id)], int(row[2]), str(row[0]))
        return (1, 0, int(row[2]), str(row[0]))

    ordered_chapters = sorted(chapters, key=narrative)
    chapter_numbers = {str(row[0]): index + 1 for index, row in enumerate(ordered_chapters)}
    names["chapter"] = {str(row[0]): str(row[3]) for row in chapters}
    # 章节状态（CHAPTERSTATE）：比的是存下的那一档，给作者看的是屏幕上那个字（`Item.shown`）。
    statuses = chapter_statuses(conn)
    for row in chapters:
        chapter_id = str(row[0])
        number = chapter_numbers[chapter_id]
        status = statuses.get(chapter_id, DEFAULT_CHAPTER_STATUS)
        items["chapter"][chapter_id] = Item(
            chapter_id, str(row[3]),
            {"title": str(row[3]), "text": str(row[4]), "timePointId": row[6], "status": status},
            group=("volume", row[1]), rank=(int(row[2]), chapter_id), sort=(number,), number=number,
            shown={"status": CHAPTER_STATUS_LABEL.get(status, status)},
        )
        if str(row[5]):
            items["chapterOutline"][chapter_id] = Item(
                chapter_id, str(row[3]), {"outline": str(row[5])}, sort=(number,), number=number
            )

    beats = conn.execute(
        "SELECT id, chapter_id, position, title, range_start, range_end, color FROM beat"
    ).fetchall()
    names["beat"] = {str(row[0]): str(row[3]) for row in beats}
    for row in beats:
        has_range = row[4] is not None and row[5] is not None
        items["beat"][str(row[0])] = Item(
            str(row[0]), str(row[3]),
            {"title": str(row[3]), "color": str(row[6]), "range": (int(row[4]), int(row[5])) if has_range else None},
            group=("chapter", row[1]),
            sort=(chapter_numbers.get(str(row[1]), 0), 0 if has_range else 1, int(row[4]) if has_range else 0, int(row[2]), str(row[0])),
        )

    time_rows = sorted(
        conn.execute("SELECT id, parent_id, position, title, description FROM time_node").fetchall(),
        key=lambda row: (int(row[2]), str(row[0])),
    )
    time_order = {node_id: index for index, node_id in enumerate(_preorder([(str(r[0]), r[1]) for r in time_rows]))}
    names["timeNode"] = {str(row[0]): str(row[3]) for row in time_rows}
    for row in time_rows:
        items["timeNode"][str(row[0])] = Item(
            str(row[0]), str(row[3]), {"title": str(row[3]), "description": str(row[4])},
            group=("time", row[1]), rank=(int(row[2]), str(row[0])), sort=(time_order[str(row[0])],),
        )

    time_names = names["timeNode"]
    lines = conn.execute("SELECT id, position, title, color, description, fields FROM story_line").fetchall()
    line_position = {str(row[0]): int(row[1]) for row in lines}
    line_templates = {str(row[0]): loads(row[5]) for row in lines}
    names["storyLine"] = {str(row[0]): str(row[2]) for row in lines}
    for row in lines:
        rank = (int(row[1]), str(row[0]))
        template = line_templates[str(row[0])]
        items["storyLine"][str(row[0])] = Item(
            str(row[0]), str(row[2]),
            {"title": str(row[2]), "color": str(row[3]), "description": str(row[4]), "fields": template},
            group=_WHOLE_BOOK, rank=rank, sort=rank, shown={"fields": _template_text(template)},
        )

    refs: dict[str, list[tuple[str | None, ...]]] = {}
    for row in conn.execute(
        "SELECT node_id, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id "
        "FROM text_ref ORDER BY node_id, position, id"
    ):
        refs.setdefault(str(row[0]), []).append(tuple(row[1:]))
    node_rows = sorted(
        conn.execute(
            "SELECT id, line_id, parent_id, position, title, body, time_point_id, fields_json FROM plan_node"
        ).fetchall(),
        key=lambda row: (line_position.get(str(row[1]), len(line_position)), int(row[3]), str(row[0])),
    )
    node_order = {node_id: index for index, node_id in enumerate(_preorder([(str(r[0]), r[2]) for r in node_rows]))}
    names["planNode"] = {str(row[0]): str(row[4]) for row in node_rows}
    for row in node_rows:
        node_id = str(row[0])
        # 节点上的值不随时间：键里的时间点一律是「最初那一份」；空值同没填（前端清空一格可能留下空串）。
        node_values, node_text = _field_values(
            line_templates.get(str(row[1]), []),
            {(str(key), ""): value for key, value in loads_values(row[7]).items() if not is_empty(value)},
            time_names, time_order,
        )
        items["planNode"][node_id] = Item(
            node_id, str(row[4]),
            {
                "title": str(row[4]), "body": str(row[5]), "timePointId": row[6], "fieldValues": node_values,
                "textRefs": tuple(refs.get(node_id, [])),
            },
            group=("plan", row[1], row[2]), rank=(int(row[3]), node_id), sort=(node_order[node_id],),
            shown={"fieldValues": node_text},
        )

    snapshots: dict[tuple[str, str], dict[str, str]] = {}
    for row in conn.execute("SELECT card_id, card_kind, time_point_id, text FROM card_snapshot"):
        snapshots.setdefault((str(row[1]), str(row[0])), {})[str(row[2])] = str(row[3])
    field_values: dict[tuple[str, str], dict[tuple[str, str], Any]] = {}
    for row in conn.execute("SELECT card_id, card_kind, field_id, time_point_id, value_json FROM card_field_value"):
        field_values.setdefault((str(row[1]), str(row[0])), {})[(str(row[2]), str(row[3]))] = _json_value(row[4])
    category_rows = conn.execute(
        "SELECT id, kind, name, template, position, description, fields FROM card_category"
    ).fetchall()
    category_templates = {(str(row[1]), str(row[2])): loads(row[6]) for row in category_rows}

    def card_fields(kind: str, card_id: str, category: str) -> tuple[dict[tuple[str, str], Any], str]:
        """卡上看得见的字段值：照卡现在的分类（分类名）那一份字段表。"""
        return _field_values(
            category_templates.get((kind, category), []), field_values.get((kind, card_id), {}), time_names, time_order
        )

    concepts = conn.execute(
        "SELECT id, title, type, description, aliases_json, exists_from, exists_until FROM concept"
    ).fetchall()
    names["concept"] = {str(row[0]): str(row[1]) for row in concepts}
    for row in concepts:
        card_values, card_text = card_fields("concept", str(row[0]), str(row[2]))
        items["concept"][str(row[0])] = Item(
            str(row[0]), str(row[1]),
            {
                "title": str(row[1]), "type": str(row[2]), "description": str(row[3]),
                "aliases": _aliases(row[4]),
                "existsFrom": row[5], "existsUntil": row[6],
                "snapshots": snapshots.get(("concept", str(row[0])), {}),
                "fieldValues": card_values,
            },
            sort=(str(row[1]), str(row[0])), shown={"fieldValues": card_text},
        )
    for row in conn.execute(
        "SELECT id, a_id, b_id, type, directed, description, aliases_json, exists_from, exists_until, value FROM relation"
    ):
        a_name = names["concept"].get(str(row[1]), "")
        b_name = names["concept"].get(str(row[2]), "")
        directed = bool(row[4])
        card_values, card_text = card_fields("relation", str(row[0]), str(row[3]))
        items["relation"][str(row[0])] = Item(
            str(row[0]), f"{a_name} {'→' if directed else '—'} {b_name}",
            {
                "aId": str(row[1]), "bId": str(row[2]), "type": str(row[3]), "value": str(row[9]), "directed": directed,
                "description": str(row[5]), "aliases": _aliases(row[6]),
                "existsFrom": row[7], "existsUntil": row[8],
                "snapshots": snapshots.get(("relation", str(row[0])), {}),
                "fieldValues": card_values,
            },
            sort=(a_name, b_name, str(row[9]), str(row[3]), str(row[0])), shown={"fieldValues": card_text},
        )

    # 分类：设定卡那一串在前、关系卡那一串在后，各按作者排的先后（同世界观页左栏）。「顺序」只在同一串里比。
    # **按（哪一串, 名字）认是哪一个，不按 id**：v11 之前的存档没有分类清单，读的时候迁移现造一份（`storage.list_card_types`），id 每读一次
    # 随机一次——按 id 比，每一个分类都成了「删掉」加「新增」。卡上本来就按名字引分类（`concept.type` 存的是名字，改名卡跟着改）。代价：
    # 改名报成删掉一个、新增一个。
    names["cardCategory"] = {f"{row[1]}:{row[2]}": str(row[2]) for row in category_rows}
    for row in category_rows:
        template = loads(row[6])
        key = f"{row[1]}:{row[2]}"
        rank = (int(row[4]), key)
        items["cardCategory"][key] = Item(
            key, str(row[2]),
            {"title": str(row[2]), "description": str(row[5]), "template": str(row[3]), "fields": template},
            group=("category", str(row[1])), rank=rank, sort=(0 if str(row[1]) == "concept" else 1, *rank),
            shown={"fields": _template_text(template)},
        )

    for row in conn.execute("SELECT id, position, title, use_when, body FROM material"):
        rank = (int(row[1]), str(row[0]))
        items["material"][str(row[0])] = Item(
            str(row[0]), str(row[2]), {"title": str(row[2]), "useWhen": str(row[3]), "body": str(row[4])},
            group=_WHOLE_BOOK, rank=rank, sort=rank,
        )

    folder_rows = sorted(
        conn.execute("SELECT id, parent_id, title FROM note_folder").fetchall(),
        key=lambda row: (note_folder_sort_key(str(row[2])), str(row[0])),
    )
    folder_order = {node_id: index for index, node_id in enumerate(_preorder([(str(r[0]), r[1]) for r in folder_rows]))}
    names["noteFolder"] = {str(row[0]): str(row[2]) for row in folder_rows}
    for row in folder_rows:
        items["noteFolder"][str(row[0])] = Item(
            str(row[0]), str(row[2]), {"title": str(row[2])},
            group=("folder", row[1]), sort=(folder_order[str(row[0])],),
        )
    # 笔记在清单里照最后修改时间倒序（同 `_load_notes`）：`updated_at` 只拿来排名次，不比。
    note_rows = conn.execute("SELECT id, body, folder_id FROM note ORDER BY updated_at DESC, id DESC").fetchall()
    for index, row in enumerate(note_rows):
        items["note"][str(row[0])] = Item(
            str(row[0]), first_line(str(row[1])), {"body": str(row[1])}, group=("folder", row[2]), sort=(index,)
        )

    for row in conn.execute("SELECT id, text, enabled, created_at, scope FROM writing_rule"):
        # 适用范围：存的是四档的键（空 = 全部），比的是勾了哪几档（不管存的先后），给作者看的是「正文、大纲」/「全部」。
        picked = set(_json_list(row[4]))
        scope = tuple(one for one in RULE_SCOPES if one in picked)
        items["writingRule"][str(row[0])] = Item(
            str(row[0]), first_line(str(row[1])), {"text": str(row[1]), "enabled": bool(row[2]), "scope": scope},
            sort=(str(row[3]), str(row[0])), shown={"scope": scope_label(scope)},
        )
    return BookState(items=items, names=names, chapter_numbers=chapter_numbers, time_order=time_order)


_STATE_CACHE: OrderedDict[tuple[str, int, int, int], BookState] = OrderedDict()
_STATE_CACHE_SIZE = 4
_STATE_LOCK = threading.Lock()


def load_snapshot_state(path: Path, *, cache: bool = True) -> BookState:
    """读一份存档。**只读打开**：文件不在就是不在（`SnapshotUnavailable(missing=True)`），绝不建出一个空库来。

    存档写下之后不再改（`VACUUM INTO` 出来，还原是从它拷出去），读过的按 (路径, 修改时间, 大小, inode) 在进程里留最近几份——
    摘要一份挨一份地比，下一对的「下面那一份」就是这一对的「这一份」。`cache=False`：读过的不放进去（按样东西查要一份一份读过所有存档，
    别把面板正在比的那几份挤出去；已经在里面的照样拿来用）。
    """
    if not path.is_file():
        raise SnapshotUnavailable(missing=True)
    try:
        stat = path.stat()
    except OSError as exc:
        raise SnapshotUnavailable(missing=True) from exc
    key = (str(path), stat.st_mtime_ns, stat.st_size, stat.st_ino)
    with _STATE_LOCK:
        cached = _STATE_CACHE.get(key)
        if cached is not None:
            _STATE_CACHE.move_to_end(key)
            return cached
    try:
        source = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
        try:
            row = source.execute("SELECT schema_version FROM work WHERE id = 1").fetchone()
            if row is None:
                raise SnapshotUnavailable(missing=False)
            if int(row[0]) < CURRENT_SCHEMA_VERSION:
                memory = sqlite3.connect(":memory:")
                try:
                    source.backup(memory)
                    migrate_connection(memory)
                    state = read_state(memory)
                finally:
                    memory.close()
            else:
                state = read_state(source)
        finally:
            source.close()
    except SnapshotUnavailable:
        raise
    except (sqlite3.DatabaseError, OSError, PackageError, ValueError, TypeError) as exc:
        raise SnapshotUnavailable(missing=False) from exc
    if not cache:
        return state
    with _STATE_LOCK:
        _STATE_CACHE[key] = state
        _STATE_CACHE.move_to_end(key)
        while len(_STATE_CACHE) > _STATE_CACHE_SIZE:
            _STATE_CACHE.popitem(last=False)
    return state


def load_current_state(package: str | Path) -> BookState:
    """现在的书。走和 `GET /work` 同一条打开的路，所有 SELECT 包在一个读事务里（WAL 下看到的是同一刻的书）。"""
    with open_package(package) as conn:
        conn.execute("BEGIN")
        try:
            return read_state(conn)
        finally:
            conn.rollback()


# ---------------------------------------------------------------------------
# 比
# ---------------------------------------------------------------------------


def _longest_increasing(values: list[int]) -> set[int]:
    """`values` 里一条最长上升子序列的下标（耐心排序）。"""
    tails: list[int] = []
    tail_index: list[int] = []
    previous = [-1] * len(values)
    for index, value in enumerate(values):
        at = bisect_left(tails, value)
        if at == len(tails):
            tails.append(value)
            tail_index.append(index)
        else:
            tails[at] = value
            tail_index[at] = index
        previous[index] = tail_index[at - 1] if at > 0 else -1
    kept: set[int] = set()
    cursor = tail_index[-1] if tail_index else -1
    while cursor != -1:
        kept.add(cursor)
        cursor = previous[cursor]
    return kept


def _reordered(before: dict[str, Item], after: dict[str, Item]) -> set[str]:
    """同一组里相对先后真的变了的那几条：两边都在这一组的，按旧先后排出新名次，最长上升子序列之外的就是被挪过的。"""
    groups: dict[Hashable, list[str]] = {}
    for item_id, old in before.items():
        new = after.get(item_id)
        if new is None or old.rank is None or new.rank is None or old.group != new.group:
            continue
        groups.setdefault(old.group, []).append(item_id)
    moved: set[str] = set()
    for members in groups.values():
        if len(members) < 2:
            continue
        old_order = sorted(members, key=lambda item_id: before[item_id].rank or (0, ""))
        new_rank = {item_id: index for index, item_id in enumerate(sorted(members, key=lambda item_id: after[item_id].rank or (0, "")))}
        kept = _longest_increasing([new_rank[item_id] for item_id in old_order])
        moved.update(item_id for index, item_id in enumerate(old_order) if index not in kept)
    return moved


def _nearest(anchors: list[int], value: int, *, later: bool) -> int:
    if not anchors:
        return value
    at = bisect_left(anchors, value)
    candidates = [anchors[index] for index in (at - 1, at) if 0 <= index < len(anchors)]
    best = min(abs(candidate - value) for candidate in candidates)
    ties = [candidate for candidate in candidates if abs(candidate - value) == best]
    return max(ties) if later else min(ties)


def _lands(value: int, low: int, high: int, anchors: list[int]) -> bool:
    """`value` 落没落在映过来的区间里——区间两头先按「吸附到最近的段首 / 段尾」各往外放一格。"""
    return min(low, _nearest(anchors, low, later=False)) <= value <= max(high, _nearest(anchors, high, later=True))


def beat_range_moved(
    old: tuple[int, int] | None, new: tuple[int, int] | None, parts: list[DiffPart] | None, new_text: str
) -> bool:
    """节拍的范围是不是作者动过的。`parts` 是这一章正文的逐字对照，正文没改时是 None。"""
    if parts is None:
        return old != new
    if old is None:
        # 没落位的节拍只有作者拖进正文才会有范围；改字不会凭空给它一个位置（`remapBeatRangesAfterTextChange`）。
        return new is not None
    start_low, start_high = offset_interval(parts, old[0])
    end_low, end_high = offset_interval(parts, old[1])
    if new is None:
        # 旧范围里的字删光了、前端把它收成「没落位」：可能塌成空的就不算作者动过。
        return end_low > start_high
    starts, ends = paragraph_bounds(new_text)
    return not (_lands(new[0], start_low, start_high, starts) and _lands(new[1], end_low, end_high, ends))


@dataclass
class _Context:
    before: BookState
    after: BookState
    text_parts: dict[str, list[DiffPart]] = field(default_factory=dict)
    moved: dict[HistoryKind, set[str]] = field(default_factory=dict)

    def chapter_parts(self, chapter_id: str) -> list[DiffPart] | None:
        """这一章正文两边都在、而且变了时的逐字对照（算一次，节拍和加删字数都用这一份）。"""
        old = self.before.items["chapter"].get(chapter_id)
        new = self.after.items["chapter"].get(chapter_id)
        if old is None or new is None or old.values["text"] == new.values["text"]:
            return None
        parts = self.text_parts.get(chapter_id)
        if parts is None:
            parts = diff_text(str(old.values["text"]), str(new.values["text"]))
            self.text_parts[chapter_id] = parts
        return parts

    def moved_in(self, kind: HistoryKind) -> set[str]:
        moved = self.moved.get(kind)
        if moved is None:
            moved = _reordered(self.before.items[kind], self.after.items[kind])
            self.moved[kind] = moved
        return moved


def _changed_fields(kind: HistoryKind, old: Item, new: Item, context: _Context) -> list[HistoryField]:
    fields: list[HistoryField] = []
    for name in FIELDS[kind]:
        if name == "location":
            if old.group != new.group:
                fields.append(name)
        elif name == "order":
            if old.group == new.group and old.id in context.moved_in(kind):
                fields.append(name)
        elif name == "range":
            if old.group != new.group:
                continue  # 换了章：报「位置」，范围在另一章的正文里，没法比
            chapter_id = str(new.group[1]) if new.group is not None else ""
            chapter = context.after.items["chapter"].get(chapter_id)
            if beat_range_moved(
                old.values["range"], new.values["range"], context.chapter_parts(chapter_id),
                str(chapter.values["text"]) if chapter is not None else "",
            ):
                fields.append(name)
        elif old.values[name] != new.values[name]:
            fields.append(name)
    return fields


def _chapter_counts(change: ChangeKind, old: Item | None, new: Item | None, context: _Context) -> tuple[int, int]:
    if change == "added" and new is not None:
        return manuscript_character_count(str(new.values["text"])), 0
    if change == "deleted" and old is not None:
        return 0, manuscript_character_count(str(old.values["text"]))
    if new is None:
        return 0, 0
    parts = context.chapter_parts(new.id)
    return diff_counts(parts) if parts is not None else (0, 0)


def _change(kind: HistoryKind, item_id: str, context: _Context) -> dict[str, Any] | None:
    old = context.before.items[kind].get(item_id)
    new = context.after.items[kind].get(item_id)
    named = new if new is not None else old
    if named is None:
        return None
    if old is None:
        change: ChangeKind = "added"
        fields: list[HistoryField] = []
    elif new is None:
        change = "deleted"
        fields = []
    else:
        fields = _changed_fields(kind, old, new, context)
        if not fields:
            return None
        change = "changed"
    plus: int | None = None
    minus: int | None = None
    if kind == "chapter":
        plus, minus = _chapter_counts(change, old, new, context)
    return {
        "kind": kind,
        "id": item_id,
        "name": named.name,
        "number": named.number,
        "change": change,
        "fields": fields,
        "plus": plus,
        "minus": minus,
    }


def compare_states(before: BookState, after: BookState) -> list[dict[str, Any]]:
    """`before` → `after` 的逐条清单。**方向**：`added` 是 `after` 有、`before` 没有的。"""
    context = _Context(before, after)
    changes: list[dict[str, Any]] = []
    for kind in KINDS:
        old_items = before.items[kind]
        new_items = after.items[kind]
        keyed: list[tuple[tuple[Any, ...], dict[str, Any]]] = []
        for item_id in old_items.keys() | new_items.keys():
            entry = _change(kind, item_id, context)
            if entry is not None:
                named = new_items.get(item_id) or old_items[item_id]
                keyed.append(((0 if item_id in new_items else 1, named.sort, item_id), entry))
        changes.extend(entry for _, entry in sorted(keyed, key=lambda pair: pair[0]))
    return changes


def summarize(changes: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """清单 → 摘要：每一类新增 / 删掉 / 改了各几条（只列有的那几类），正文加删字数合计，改过的章 id。"""
    counts: dict[str, dict[str, int]] = {}
    plus = minus = 0
    chapter_ids: list[str] = []
    for change in changes:
        bucket = counts.setdefault(change["kind"], {"added": 0, "deleted": 0, "changed": 0})
        bucket[change["change"]] += 1
        if change["kind"] == "chapter":
            plus += int(change["plus"] or 0)
            minus += int(change["minus"] or 0)
            chapter_ids.append(change["id"])
    return {
        "counts": [{"kind": kind, **counts[kind]} for kind in KINDS if kind in counts],
        "plus": plus,
        "minus": minus,
        "chapterIds": chapter_ids,
    }


# ---------------------------------------------------------------------------
# 一条的前后内容
# ---------------------------------------------------------------------------


def _empty_value() -> dict[str, Any]:
    return {
        "text": None, "ref": None, "flag": None, "items": None, "number": None, "range": None, "spans": None,
    }


def _span_end(state: BookState, chapter_id: str | None, beat_id: str | None) -> dict[str, Any]:
    return {
        "chapterId": chapter_id,
        "chapterName": state.names["chapter"].get(chapter_id) if chapter_id is not None else None,
        "chapterNumber": state.chapter_numbers.get(chapter_id) if chapter_id is not None else None,
        "beatId": beat_id,
        "beatName": state.names["beat"].get(beat_id) if beat_id is not None else None,
    }


def _location(state: BookState, kind: HistoryKind, item: Item) -> tuple[str | None, str | None]:
    group = item.group or ()
    if kind == "planNode":
        line_id, parent_id = group[1], group[2]
        if parent_id is not None:
            return str(parent_id), state.names["planNode"].get(str(parent_id))
        return (str(line_id), state.names["storyLine"].get(str(line_id))) if line_id is not None else (None, None)
    container = group[1] if len(group) > 1 else None
    if container is None:
        return None, None
    table = {"chapter": "volume", "beat": "chapter", "timeNode": "timeNode", "note": "noteFolder", "noteFolder": "noteFolder"}
    return str(container), state.names.get(table.get(kind, ""), {}).get(str(container))


def _order_number(items: dict[str, Item], item: Item) -> int | None:
    if item.rank is None:
        return None
    siblings = sorted(one.rank for one in items.values() if one.group == item.group and one.rank is not None)
    return siblings.index(item.rank) + 1


def _value(state: BookState, kind: HistoryKind, item: Item, name: HistoryField) -> dict[str, Any]:
    value = _empty_value()
    if name == "location":
        value["ref"], value["text"] = _location(state, kind, item)
    elif name == "order":
        value["number"] = _order_number(state.items[kind], item)
    elif name in ("timePointId", "existsFrom", "existsUntil"):
        ref = item.values[name]
        value["ref"] = ref
        value["text"] = state.names["timeNode"].get(str(ref)) if ref is not None else None
    elif name in ("aId", "bId"):
        value["ref"] = item.values[name]
        value["text"] = state.names["concept"].get(str(item.values[name]))
    elif name in ("directed", "enabled"):
        value["flag"] = bool(item.values[name])
    elif name == "aliases":
        value["items"] = list(item.values[name])
    elif name == "range":
        span = item.values["range"]
        if span is not None:
            value["range"] = {"start": span[0], "end": span[1]}
            chapter = state.items["chapter"].get(str((item.group or ("", ""))[1]))
            if chapter is not None:
                value["text"] = _utf16_slice(str(chapter.values["text"]), span[0], span[1])
    elif name == "textRefs":
        value["spans"] = [
            {
                "from": _span_end(state, ref[0], ref[1]),
                "to": _span_end(state, ref[2], ref[3]),
                "timePointId": ref[4],
                "timePointName": state.names["timeNode"].get(str(ref[4])) if ref[4] is not None else None,
            }
            for ref in item.values["textRefs"]
        ]
    elif name in item.shown:
        # 字段值、字段表、适用范围：比的是存下的值，给作者看的是换成的字（`Item.shown`）。
        value["text"] = item.shown[name]
    else:
        value["text"] = str(item.values[name])
    return value


def _utf16_slice(text: str, start: int, end: int) -> str:
    """UTF-16 偏移 → 码位下标取一段（节拍范围存的是前端的偏移）。"""
    if text and ord(max(text)) <= 0xFFFF:
        return text[start:end]
    width = 0
    begin: int | None = None
    for index, char in enumerate(text):
        if begin is None and width >= start:
            begin = index
        if width >= end:
            return text[begin or 0 : index]
        width += utf16_width(char)
    return text[begin if begin is not None else len(text) :]


def _long_field(before: str | None, after: str | None) -> tuple[list[DiffPart], int, int]:
    parts = diff_text(before or "", after or "")
    plus, minus = diff_counts(parts)
    return parts, plus, minus


def _field_detail(
    name: HistoryField,
    changed: bool,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    *,
    time_point: tuple[str, str | None] | None = None,
) -> dict[str, Any]:
    detail: dict[str, Any] = {
        "field": name,
        "timePointId": time_point[0] if time_point else None,
        "timePointName": time_point[1] if time_point else None,
        "changed": changed,
        "long": name in LONG_FIELDS,
        "before": before,
        "after": after,
        "diff": None,
        "plus": None,
        "minus": None,
    }
    if name in LONG_FIELDS:
        parts, plus, minus = _long_field(
            before["text"] if before is not None else None, after["text"] if after is not None else None
        )
        detail.update({"diff": parts, "plus": plus, "minus": minus})
    return detail


def entry_detail(before: BookState, after: BookState, kind: HistoryKind, item_id: str) -> dict[str, Any]:
    """一条在两边的内容：比过的每一格给两边的值（这一边没有这一条就是 null），长文字格另给逐字对照和加删字数。

    `changed` 和清单里那一条的 `fields` 是同一个判断（`_changed_fields`）；新增、删掉的每一格都算变了。
    """
    old = before.items[kind].get(item_id)
    new = after.items[kind].get(item_id)
    named = new if new is not None else old
    if named is None:
        raise NotFoundError(f"no such {kind} on either side: {item_id}")
    context = _Context(before, after)
    listed = _change(kind, item_id, context)
    changed_fields: set[str] = set(listed["fields"]) if listed is not None else set()
    whole = listed is not None and listed["change"] != "changed"
    details: list[dict[str, Any]] = []
    for name in FIELDS[kind]:
        if name == "snapshots":
            details.extend(_snapshot_details(before, after, old, new, whole))
            continue
        details.append(
            _field_detail(
                name,
                whole or name in changed_fields,
                _value(before, kind, old, name) if old is not None else None,
                _value(after, kind, new, name) if new is not None else None,
            )
        )
    return {
        "kind": kind,
        "id": item_id,
        "name": named.name,
        "number": named.number,
        "change": listed["change"] if listed is not None else "unchanged",
        "fields": details,
    }


def _snapshot_details(
    before: BookState, after: BookState, old: Item | None, new: Item | None, whole: bool
) -> list[dict[str, Any]]:
    """设定卡 / 关系卡随时间点变的那几份描述：一个时间点一格，按时间轴的先后。"""
    old_snapshots: dict[str, str] = old.values["snapshots"] if old is not None else {}
    new_snapshots: dict[str, str] = new.values["snapshots"] if new is not None else {}

    def order(point_id: str) -> tuple[int, int, str]:
        if point_id in after.time_order:
            return (0, after.time_order[point_id], point_id)
        return (1, before.time_order.get(point_id, 0), point_id)

    def side(snapshots: dict[str, str], item: Item | None, point_id: str) -> dict[str, Any] | None:
        if item is None:
            return None
        value = _empty_value()
        value["text"] = snapshots.get(point_id)
        return value

    details: list[dict[str, Any]] = []
    for point_id in sorted(old_snapshots.keys() | new_snapshots.keys(), key=order):
        point_name = after.names["timeNode"].get(point_id) or before.names["timeNode"].get(point_id)
        details.append(
            _field_detail(
                "snapshots",
                whole or old_snapshots.get(point_id) != new_snapshots.get(point_id),
                side(old_snapshots, old, point_id),
                side(new_snapshots, new, point_id),
                time_point=(point_id, point_name),
            )
        )
    return details
