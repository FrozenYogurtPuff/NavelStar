"""Package storage, schema migrations, and read-only aggregate loading.

Opening an existing package and creating a new one are two separate operations:
:func:`connect` never creates anything, so a mistyped path is an error rather
than a brand new empty book. New packages go through :func:`create_package`.
"""
from __future__ import annotations

import json
import re
import shutil
import sqlite3
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from secrets import token_bytes
from time import time
from typing import Any
from urllib.parse import quote

from .aggregate import AggregateAssembler, aggregate_assembler
from .rule_scopes import rule_scope
from .text_metrics import manuscript_character_count

CURRENT_SCHEMA_VERSION = 15
PACKAGE_SUFFIX = ".navelstar"
DB_FILENAME = "work.sqlite3"
DERIVED_DIRNAME = "derived"
SEED_PATH = Path(__file__).parent / "seed" / "sample_work.json"


class BackendError(Exception):
    """Base error safe to expose without data payloads."""


class PackageError(BackendError):
    pass


class PackageNotFoundError(PackageError):
    """No package exists at the given path. Never raised for a broken package."""


class NotFoundError(PackageError):
    """A requested entity does not exist in an otherwise valid package."""


class FutureSchemaError(PackageError):
    pass


Migration = Callable[[sqlite3.Connection], None]


def _migration_1(conn: sqlite3.Connection) -> None:
    existing_work = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='work'"
    ).fetchone()
    if existing_work is not None:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(work)")}
        if "revision" not in columns:
            conn.execute("ALTER TABLE work ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS work (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          title TEXT NOT NULL,
          schema_version INTEGER NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS volume (
          id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL,
          UNIQUE(position)
        );
        CREATE TABLE IF NOT EXISTS chapter (
          id TEXT PRIMARY KEY, volume_id TEXT REFERENCES volume(id) ON DELETE SET NULL,
          position INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
          time_point_id TEXT, version INTEGER NOT NULL DEFAULT 0,
          UNIQUE(volume_id, position)
        );
        CREATE TABLE IF NOT EXISTS beat (
          id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, title TEXT NOT NULL, range_start INTEGER,
          range_end INTEGER, color TEXT NOT NULL DEFAULT '#64748b',
          tail_following INTEGER NOT NULL DEFAULT 0 CHECK(tail_following IN (0,1)),
          UNIQUE(chapter_id, position)
        );
        CREATE TABLE IF NOT EXISTS time_node (
          id TEXT PRIMARY KEY, parent_id TEXT REFERENCES time_node(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('point','folder')),
          title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
          UNIQUE(parent_id, position)
        );
        CREATE TABLE IF NOT EXISTS story_line (
          id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL,
          color TEXT NOT NULL, UNIQUE(position)
        );
        CREATE TABLE IF NOT EXISTS plan_node (
          id TEXT PRIMARY KEY, line_id TEXT NOT NULL REFERENCES story_line(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES plan_node(id) ON DELETE CASCADE, position INTEGER NOT NULL,
          title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', time_point_id TEXT,
          UNIQUE(line_id, parent_id, position)
        );
        CREATE TABLE IF NOT EXISTS text_ref (
          id TEXT PRIMARY KEY, node_id TEXT NOT NULL REFERENCES plan_node(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, from_chapter_id TEXT NOT NULL, from_beat_id TEXT,
          to_chapter_id TEXT NOT NULL, to_beat_id TEXT, time_point_id TEXT,
          UNIQUE(node_id, position)
        );
        CREATE TABLE IF NOT EXISTS material (
          id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL,
          use_when TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', UNIQUE(position)
        );

        -- SQLite treats NULLs as distinct, so the table-level UNIQUE constraints
        -- above stop applying exactly at each tree's root. These partial indexes
        -- close that hole: root time nodes, root plan nodes and volume-less
        -- chapters are ordered too, and their order is the story's own order.
        CREATE UNIQUE INDEX IF NOT EXISTS ux_time_node_root_position
          ON time_node(position) WHERE parent_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS ux_plan_node_root_position
          ON plan_node(line_id, position) WHERE parent_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS ux_chapter_no_volume_position
          ON chapter(position) WHERE volume_id IS NULL;

        CREATE TABLE IF NOT EXISTS schema_migration (
          version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
        );
        INSERT OR IGNORE INTO schema_migration(version, applied_at)
          VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
        """
    )


def normalize_chapter_title(title: str) -> str:
    """Strip a separated, system-owned chapter number from a stored title.

    The unit must end at punctuation, whitespace, or the title's end: in
    ``第三节课``, ``节`` is part of the name rather than a numbering unit. Keep
    this boundary character set aligned with ``frontend/src/model.ts`` so an
    optimistic rename and the persisted rename cannot disagree silently.
    """
    value = title.strip()
    match = re.match(
        r"^第\s*[0-9０-９零〇一二两三四五六七八九十百千万]+\s*[章回节话篇部集]"
        r"(?![0-9０-９A-Za-zＡ-Ｚａ-ｚ一-鿿㐀-䶿])",
        value,
    )
    if match is None:
        return value
    rest = value[match.end() :]
    return re.sub(r"^[\s:：.．、·\-—－_]+", "", rest)


def _renormalize_chapter_titles(
    conn: sqlite3.Connection, *, preserve_bare_number: bool
) -> None:
    rows = conn.execute("SELECT id, title FROM chapter").fetchall()
    for row in rows:
        normalized = normalize_chapter_title(str(row[1]))
        if normalized != row[1]:
            # Migration 4 historically kept a bare number such as「第三章」.
            # Migration 5 writes the empty title so old packages converge with TXT import.
            if preserve_bare_number and not normalized:
                continue
            conn.execute("UPDATE chapter SET title = ? WHERE id = ?", (normalized, row[0]))


def _migration_4(conn: sqlite3.Connection) -> None:
    _renormalize_chapter_titles(conn, preserve_bare_number=True)
    conn.execute(
        "INSERT OR IGNORE INTO schema_migration(version, applied_at) "
        "VALUES (4, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
    )


def _migration_5(conn: sqlite3.Connection) -> None:
    _renormalize_chapter_titles(conn, preserve_bare_number=False)
    conn.execute(
        "INSERT OR IGNORE INTO schema_migration(version, applied_at) "
        "VALUES (5, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
    )


def _migration_6(conn: sqlite3.Connection) -> None:
    for table, columns in (("concept", ("aliases_json", "address_forms_json")), ("relation", ("aliases_json",))):
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        for column in columns:
            if column not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT NOT NULL DEFAULT '[]'")
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (6, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_7(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS writing_rule (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          source_change_item_id TEXT
        )
    """)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (7, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_8(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS chapter_summary (
          chapter_id TEXT PRIMARY KEY REFERENCES chapter(id) ON DELETE CASCADE,
          summary TEXT NOT NULL,
          summary_of_version INTEGER NOT NULL
        )
    """)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (8, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_9(conn: sqlite3.Connection) -> None:
    """笔记（作者 2026-09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes」）。

    **只加这一张表，别的一样不动**（v8 的书打开后升到 v9，原有内容一个字节不变）。和参考资料同在 `work.sqlite3`、同一套
    存档点和导出（作者：「笔记感觉和现在的其它类型的存储一个设计就行，没必要单独存放」）。

    - 没有 `title`：正文第一行非空的字就是标题，前端算；
    - 没有 `position`：不手排，按最后修改时间倒序（同 Apple Notes），所以要 `created_at` / `updated_at`——参考资料没有时间
      字段，这两格照写作守则（`writing_rule`）的写法。
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS note (
          id TEXT PRIMARY KEY,
          body TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
    """)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (9, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_10(conn: sqlite3.Connection) -> None:
    """笔记文件夹（作者 2026-09-29：「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）。

    **只加这一样**：一张 `note_folder` 表，和 `note` 上一格 `folder_id`（空 = 在最外层）。别的表一个字节不动；原有的笔记这一格是
    空的，全在最外层。

    形状照书里「一个容器装条目」那一套（卷 → 章：`chapter.volume_id`），不照时间轴把两种东西塞进一张表（`time_node` 的
    `kind`）：时间点和时间文件夹共用标题、说明，笔记和笔记文件夹一格都不共用（笔记只有正文和时间，文件夹只有名字），塞进一张表
    就得在每一条读笔记的地方记得滤掉文件夹——N2 的前端已经把 `/work.notes` 里的每一条都当笔记用了。

    - 文件夹套文件夹：`parent_id` 指回自己这张表（同 `time_node` / `plan_node`），空 = 最外层；
    - **删文件夹 = 连里面的一起删**（同 Apple Notes）：`parent_id` 和 `note.folder_id` 都是 `ON DELETE CASCADE`，删掉那一行，
      底下的子文件夹和笔记跟着走（同删时间轴文件夹）；
    - 没有 `position`：拖动只改「在哪个文件夹里」，不手排先后（文件夹按名字、笔记按最后修改时间，见 `_load_note_folders`）。
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS note_folder (
          id TEXT PRIMARY KEY,
          parent_id TEXT REFERENCES note_folder(id) ON DELETE CASCADE,
          title TEXT NOT NULL
        )
    """)
    note_columns = {row[1] for row in conn.execute("PRAGMA table_info(note)")}
    if "folder_id" not in note_columns:
        conn.execute("ALTER TABLE note ADD COLUMN folder_id TEXT REFERENCES note_folder(id) ON DELETE CASCADE")
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (10, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def new_ulid() -> str:
    """后端自己发的 id（自动加进分类清单的那一行没有前端可问）：同 `agent_tools._new_ulid`，毫秒时间在前，按字典序就是建的先后。"""
    alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    value = (int(time() * 1000) << 80) | int.from_bytes(token_bytes(10), "big")
    return "".join(alphabet[(value >> shift) & 31] for shift in range(125, -1, -5))


def list_card_types(conn: sqlite3.Connection) -> None:
    """卡上用到、清单里还没有的分类名补进清单（模板空，接在同一类最后），按每个名字第一次被用的先后（`rowid`）。

    迁移（老书卡上已有的分类）和新建包（样例书的卡）用这一份；平时写卡由 `card_categories.ensure` 一张一张地补。
    """
    for kind in ("concept", "relation"):
        if not _has_table(conn, kind):
            continue
        listed = {str(row[0]) for row in conn.execute("SELECT name FROM card_category WHERE kind=?", (kind,))}
        position = int(conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM card_category WHERE kind=?", (kind,)).fetchone()[0])
        for row in conn.execute(f"SELECT type FROM {kind} WHERE type <> '' GROUP BY type ORDER BY MIN(rowid)").fetchall():
            name = str(row[0])
            if name in listed:
                continue
            conn.execute(
                "INSERT INTO card_category(id, kind, name, template, position) VALUES(?,?,?,'',?)",
                (new_ulid(), kind, name, position),
            )
            position += 1


def _migration_11(conn: sqlite3.Connection) -> None:
    """设定卡分类、关系的「值」、删称谓（作者 2026-10-06）。

    - **新表 `card_category`**：分类清单，每一类（概念 / 关系）各自一串，名字、正文模板、先后。卡上的分类照旧存名字
      （`concept.type` / `relation.type`，空串 = 未分类），清单里的名字和卡上的一一对得上：迁移时把卡上已有的分类名全部补进来，
      按每个名字第一次被用的先后（`rowid`）排。
    - **关系加一格 `value`**：线上那个字（「怀疑」）。从前 `relation.type` 既是线上的字又是小标签，现在拆开：旧 `type` 原样搬进
      `value`，`type` 置空（未分类）。真书里关系卡只有《巡夜录》两条（「怀疑」「隶属」）。
    - **删 `concept.address_forms_json`**（称谓，作者：「彻底删除称谓字段」）。这一列不带外键、索引、约束，`DROP COLUMN` 拿得掉；
      四本真书一张卡都没写过称谓（CONTROL 只读核过）。

    别的表一个字节不动。重跑是空操作：`value` 那一格已经在就不再搬（否则第二次会把分类搬进值里），称谓那一列已经没了就不删，
    清单只补还没有的名字。
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS card_category (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('concept','relation')),
          name TEXT NOT NULL CHECK(name <> ''),
          template TEXT NOT NULL DEFAULT '',
          position INTEGER NOT NULL,
          UNIQUE(kind, name),
          UNIQUE(kind, position)
        )
    """)
    # 两张卡表都是迁移 2 建的；一本只有 `work` 的残书（测试里造的）没有它们，就没有可搬可删的。
    relation_columns = _columns(conn, "relation")
    if relation_columns and "value" not in relation_columns:
        conn.execute("ALTER TABLE relation ADD COLUMN value TEXT NOT NULL DEFAULT ''")
        conn.execute("UPDATE relation SET value=type, type=''")
    if "address_forms_json" in _columns(conn, "concept"):
        conn.execute("ALTER TABLE concept DROP COLUMN address_forms_json")
    list_card_types(conn)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (11, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_12(conn: sqlite3.Connection) -> None:
    """自定义模板的结构化字段（作者 2026-10-10，C2）：设定卡分类、故事线各加「描述」和一份字段表，卡上的字段值随时间变。

    - `card_category` 加 `description`（这一类卡记什么、怎么写）、`fields`（字段表 JSON，`field_templates.normalize_template` 那个形状）；
    - `story_line` 加 `description`（这条线管什么）、`fields`（节点模板）；`plan_node` 加 `fields_json`（字段 id → 值，不随时间）——
      故事线这三格是 C2 B 步用的，这一步只把列加好（同一次迁移，免得 B 步再迁一次）；
    - **新表 `card_field_value`**：卡上每个字段在每个时间点的值，`time_point_id` 用 `''` 表示「最初那一份」，值按字段 id 存
      （`value_json`：任意值是字符串，单选是选项 id 或 null，多选是选项 id 的数组）。按某一刻读，每个字段各自取那一刻之前（含）
      最近的一次，同描述快照（`card_snapshot`）一套判法（`projection.latest_version_key`）。

    别的表一个字节不动：加的列都带默认值，老行读出来就是「没有描述、没有字段」。重跑是空操作（列已经在就不加，表 `IF NOT EXISTS`）。
    """
    for table, columns in (
        ("card_category", (("description", "TEXT NOT NULL DEFAULT ''"), ("fields", "TEXT NOT NULL DEFAULT '[]'"))),
        ("story_line", (("description", "TEXT NOT NULL DEFAULT ''"), ("fields", "TEXT NOT NULL DEFAULT '[]'"))),
        ("plan_node", (("fields_json", "TEXT NOT NULL DEFAULT '{}'"),)),
    ):
        existing = _columns(conn, table)
        # 一本只有 `work` 的残书（测试里造的）没有这几张表，就没有可加的。
        if not existing:
            continue
        for column, declaration in columns:
            if column not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS card_field_value (
          card_id TEXT NOT NULL,
          card_kind TEXT NOT NULL CHECK(card_kind IN ('concept','relation')),
          field_id TEXT NOT NULL,
          time_point_id TEXT NOT NULL,
          value_json TEXT NOT NULL,
          PRIMARY KEY(card_id, card_kind, field_id, time_point_id)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS ix_card_field_value_time_point ON card_field_value(time_point_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS ix_card_field_value_field ON card_field_value(field_id)")
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (12, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


# 锁定（作者 10-21）能锁的几种，`content_lock.kind` 只认这几个。先后就是 `GET /work` 里 `locks` 的排法（`backend/locks.py` 讲每一种管什么）。
LOCK_KINDS: tuple[str, ...] = (
    "volume", "chapter", "beat", "story_line", "plan_node", "time_point", "card", "card_version", "material",
)
LOCK_TABLE = "content_lock"

# 删掉一个能锁的东西，它身上的显式锁跟着删（单子：「删章、删卡……它和它子孙的显式锁一起删，别留孤儿」）。写成触发器、不写在各条删除的
# 路上：删的路有十几条（作者的接口、撤回 AI 的提议、拆并章节、解散分组、删时间点顺手清的快照……），外键级联删掉的子孙（章 → 节拍、线 →
# 节点、分组 → 时间点、概念卡 → 关系卡）也照样触发。没有哪一条路是「先删再插回去」地改一行（只有 `ON CONFLICT DO UPDATE`），所以只有
# 那一样真没了才清。卡的某一版（`card_version`）在那一刻的描述快照和字段值都没了才算没了；最初那一版（`origin`）跟着整张卡走。
# 一本只有 `work` 的残书（测试里造的）没有这几张表，就不建它们的触发器。
def _lock_trigger(table: str, body: str, when: str = "") -> str:
    return (f"CREATE TRIGGER IF NOT EXISTS {LOCK_TABLE}_gone_{table} AFTER DELETE ON {table} {when}"
            f"BEGIN DELETE FROM {LOCK_TABLE} WHERE {body}; END")


# 卡的某一版此刻还在不在：那一刻的描述快照、字段值一样都没剩才算没了。
_NO_VERSION_LEFT = ("NOT EXISTS (SELECT 1 FROM card_snapshot WHERE card_id=OLD.card_id AND card_kind=OLD.card_kind "
                    "AND time_point_id=OLD.time_point_id) "
                    "AND NOT EXISTS (SELECT 1 FROM card_field_value WHERE card_id=OLD.card_id AND card_kind=OLD.card_kind "
                    "AND time_point_id=OLD.time_point_id)")
_VERSION_LOCK = "kind='card_version' AND target_id=OLD.card_id AND version_key=OLD.time_point_id"

_LOCK_TRIGGERS: tuple[tuple[tuple[str, ...], str], ...] = (
    *(((table,), _lock_trigger(table, f"kind='{kind}' AND target_id=OLD.id"))
      for table, kind in (("volume", "volume"), ("chapter", "chapter"), ("beat", "beat"), ("story_line", "story_line"),
                          ("plan_node", "plan_node"), ("time_node", "time_point"), ("material", "material"))),
    *(((table,), _lock_trigger(table, "kind IN ('card','card_version') AND target_id=OLD.id")) for table in ("concept", "relation")),
    (("card_snapshot", "card_field_value"), _lock_trigger("card_snapshot", f"{_VERSION_LOCK} AND {_NO_VERSION_LEFT}")),
    (("card_snapshot", "card_field_value"),
     _lock_trigger("card_field_value", f"{_VERSION_LOCK} AND {_NO_VERSION_LEFT}", when="WHEN OLD.time_point_id <> '' ")),
)


def _migration_13(conn: sqlite3.Connection) -> None:
    """锁定（作者 10-21：「可以对卷、章节、节拍落锁……落锁后ai工具将在这些内容上面只读」）。

    **只加一张表 `content_lock`**，加上让它不留孤儿的触发器（`_LOCK_TRIGGERS`）；别的表一个字节不动。表里只存**显式**的锁（作者点上的那一个），
    继承来的不存、现算（`locks.effective_locks`）。主键是前三列：`version_key` 只有卡的某一版（`card_version`）才有——时间点 id，最初那一版写
    `origin`——别的种类是空串（~~可空~~：SQLite 主键里的 NULL 互不相等，同一把锁能存两行）。旧书打开升上来一把锁都没有，行为和原来一模一样。
    重跑是空操作（`IF NOT EXISTS`）。
    """
    kinds = ",".join(f"'{kind}'" for kind in LOCK_KINDS)
    conn.execute(f"""
        CREATE TABLE IF NOT EXISTS {LOCK_TABLE} (
          kind TEXT NOT NULL CHECK(kind IN ({kinds})),
          target_id TEXT NOT NULL CHECK(target_id <> ''),
          version_key TEXT NOT NULL DEFAULT '' CHECK((kind = 'card_version') = (version_key <> '')),
          created_at TEXT NOT NULL,
          PRIMARY KEY(kind, target_id, version_key)
        )
    """)
    for tables, statement in _LOCK_TRIGGERS:
        if all(_has_table(conn, table) for table in tables):
            conn.execute(statement)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (13, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def _migration_14(conn: sqlite3.Connection) -> None:
    """写作守则的「适用范围」（作者 10-21 使用意见第 8 条；四档见 `rule_scopes`）。

    **只给 `writing_rule` 加一列 `scope`**（JSON 数组，四档的键；空数组 = 全部），默认 `'[]'`：旧书升上来每一条都是「全部」，开场清单、
    读守则、AI 那一侧和原来一字不差。别的表一个字节不动。重跑是空操作（列已经在了就不加，同 `_migration_6`）。
    """
    existing = {row[1] for row in conn.execute("PRAGMA table_info(writing_rule)")}
    if existing and "scope" not in existing:
        conn.execute("ALTER TABLE writing_rule ADD COLUMN scope TEXT NOT NULL DEFAULT '[]'")
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (14, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


# 章节状态（CHAPTERSTATE，作者 12-22「全部修改。」清单第 23 条）：草稿 / 定稿 / 已发布三档，缺省草稿。只是一个标记，不锁正文、不拦任何修改。
CHAPTER_STATUSES = ("draft", "final", "published")
DEFAULT_CHAPTER_STATUS = "draft"
CHAPTER_STATUS_TABLE = "chapter_status"
# 屏幕上那个字（同前端 `chapterStatus.ts` 的 `CHAPTER_STATUS_LABEL`）：历史比较、给 AI 看的章列表用这一份。
CHAPTER_STATUS_LABEL = {"draft": "草稿", "final": "定稿", "published": "已发布"}


def _migration_15(conn: sqlite3.Connection) -> None:
    """章节状态（CHAPTERSTATE 第 1 节）：**只加一张表 `chapter_status`**，别的表一个字节不动。

    一行 = 一章不是草稿：`chapter_id` → `final` / `published`；没有那一行就是草稿（缺省）。旧书升上来一行都没有，每一章都是草稿，
    读出来和原来只多一格 `status: "draft"`。重跑是空操作（`IF NOT EXISTS`）。

    **故意不挂到 `chapter` 上**（不加列、不加外键、删章不连带删）：一章被删掉、合并掉以后，凡是照原 id 把它插回来的路——撤回删除（墓碑）、
    撤销合章、撤回 AI 的合章 / 删章、历史里单条找回——状态都自己跟着回来，不用每一条路各记一份；~~`chapter` 上加一列 `status`~~：那几条路
    插回来的那一行都只写它们认识的那几格（`ChapterRow` 合同、采纳记录里存的行），状态会掉回草稿，要改合同和存下的旧记录。
    代价是删掉的章留下一行没人用的（几十个字节）：拆章出来的新章是新 id，照样是草稿。
    """
    statuses = ",".join(f"'{status}'" for status in CHAPTER_STATUSES if status != DEFAULT_CHAPTER_STATUS)
    conn.execute(f"""
        CREATE TABLE IF NOT EXISTS {CHAPTER_STATUS_TABLE} (
          chapter_id TEXT PRIMARY KEY CHECK(chapter_id <> ''),
          status TEXT NOT NULL CHECK(status IN ({statuses}))
        )
    """)
    conn.execute("INSERT OR IGNORE INTO schema_migration(version, applied_at) VALUES (15, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")


def chapter_statuses(conn: sqlite3.Connection) -> dict[str, str]:
    """每一章的状态里不是草稿的那几章（`chapter_id` → 状态）；表还没有（升级前的库、历史里的旧存档）就是全是草稿。只 SELECT。"""
    if not _has_table(conn, CHAPTER_STATUS_TABLE):
        return {}
    return {str(row[0]): str(row[1]) for row in conn.execute(f"SELECT chapter_id, status FROM {CHAPTER_STATUS_TABLE}")}


def write_chapter_status(conn: sqlite3.Connection, chapter_id: str, status: str) -> None:
    """记一章的状态：草稿就是删掉那一行，别的两档写那一行。调用方自己开事务、核过 `status` 和这一章在。"""
    if status == DEFAULT_CHAPTER_STATUS:
        conn.execute(f"DELETE FROM {CHAPTER_STATUS_TABLE} WHERE chapter_id=?", (chapter_id,))
    else:
        conn.execute(
            f"INSERT INTO {CHAPTER_STATUS_TABLE}(chapter_id, status) VALUES(?,?) "
            "ON CONFLICT(chapter_id) DO UPDATE SET status=excluded.status",
            (chapter_id, status),
        )


def _migration_3(conn: sqlite3.Connection) -> None:
    volume_columns = {row[1] for row in conn.execute("PRAGMA table_info(volume)")}
    if "outline" not in volume_columns:
        conn.execute("ALTER TABLE volume ADD COLUMN outline TEXT NOT NULL DEFAULT ''")
    chapter_columns = {row[1] for row in conn.execute("PRAGMA table_info(chapter)")}
    if "outline" not in chapter_columns:
        conn.execute("ALTER TABLE chapter ADD COLUMN outline TEXT NOT NULL DEFAULT ''")
    conn.execute(
        "INSERT OR IGNORE INTO schema_migration(version, applied_at) "
        "VALUES (3, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
    )


def _migration_2(conn: sqlite3.Connection) -> None:
    # 一句一句执行，不用 `executescript`：那会先把升级的事务提交掉（`_migrate`，BACKUP2 第 6 条）。
    for statement in _MIGRATION_2_STATEMENTS:
        conn.execute(statement)


_MIGRATION_2_SCRIPT = """
        CREATE TABLE IF NOT EXISTS concept (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          type TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          exists_from TEXT,
          exists_until TEXT
        );
        CREATE TABLE IF NOT EXISTS relation (
          id TEXT PRIMARY KEY,
          a_id TEXT NOT NULL REFERENCES concept(id) ON DELETE CASCADE,
          b_id TEXT NOT NULL REFERENCES concept(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          directed INTEGER NOT NULL CHECK(directed IN (0,1)),
          description TEXT NOT NULL DEFAULT '',
          exists_from TEXT,
          exists_until TEXT,
          CHECK(a_id <> b_id)
        );
        CREATE TABLE IF NOT EXISTS card_snapshot (
          card_id TEXT NOT NULL,
          card_kind TEXT NOT NULL CHECK(card_kind IN ('concept','relation')),
          time_point_id TEXT NOT NULL,
          text TEXT NOT NULL,
          PRIMARY KEY(card_id, card_kind, time_point_id)
        );
        CREATE INDEX IF NOT EXISTS ix_card_snapshot_time_point
          ON card_snapshot(time_point_id, card_kind, card_id);
        CREATE INDEX IF NOT EXISTS ix_concept_exists_from ON concept(exists_from);
        CREATE INDEX IF NOT EXISTS ix_concept_exists_until ON concept(exists_until);
        CREATE INDEX IF NOT EXISTS ix_relation_exists_from ON relation(exists_from);
        CREATE INDEX IF NOT EXISTS ix_relation_exists_until ON relation(exists_until);
        INSERT OR IGNORE INTO schema_migration(version, applied_at)
          VALUES (2, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
        """
_MIGRATION_2_STATEMENTS = tuple(statement.strip() for statement in _MIGRATION_2_SCRIPT.split(";") if statement.strip())


MIGRATIONS: dict[int, Migration] = {
    1: _migration_1,
    2: _migration_2,
    3: _migration_3,
    4: _migration_4,
    5: _migration_5,
    6: _migration_6,
    7: _migration_7,
    8: _migration_8,
    9: _migration_9,
    10: _migration_10,
    11: _migration_11,
    12: _migration_12,
    13: _migration_13,
    14: _migration_14,
    15: _migration_15,
}


def package_names(root: Path) -> list[str]:
    """一个文件夹里算作一本书的那些（以 ``.navelstar`` 结尾的文件夹）的名字，按名字排；文件夹不在就是空的。

    书单（``GET /packages``）和「data 里有几本书」（``GET /settings/works-root``）数的是同一样，只此一处。
    """
    if not root.is_dir():
        return []
    return sorted(entry.name for entry in root.iterdir() if entry.is_dir() and entry.name.endswith(PACKAGE_SUFFIX))


def _package_root(package_path: str | Path) -> Path:
    path = Path(package_path).expanduser().resolve()
    if path.suffix != PACKAGE_SUFFIX:
        raise PackageError(f"package path must end in {PACKAGE_SUFFIX}")
    return path


def package_db_path(package_path: str | Path) -> Path:
    """Locate an existing package's authoritative database.

    This is the *open* path and it never creates a package: a mistyped path
    raises :class:`PackageNotFoundError` instead of leaving a new empty book on
    disk. Only ``derived/`` is restored, because it is rebuildable by
    definition and the author is allowed to delete it.
    """
    root = _package_root(package_path)
    db_path = root / DB_FILENAME
    if not root.is_dir():
        raise PackageNotFoundError("no package directory at the given path")
    if not db_path.is_file():
        raise PackageNotFoundError(f"package directory has no {DB_FILENAME}")
    (root / DERIVED_DIRNAME).mkdir(exist_ok=True)
    return db_path


# 撞上别的写入时最多等多久（EXP-BATCH2 单 7 · L6）：等不到就是 `database is locked`，接口统一回 503 `write_busy`（`routes/errors.py` 的
# `database_locked_handler`），前端写队列认它、过一会儿自己重发。~~sqlite3 默认的 5 秒~~：作者存正文撞上一次 AI 采纳，先卡 5 秒再 500。不取
# plan.py 那一档 250 ms：AI 记提议、采纳这些后端自己的写入没有重发，满负载时一笔正常的写也可能占锁过 250 ms；plan.py 自己那一句照旧盖成 250 ms。
WRITE_BUSY_TIMEOUT_SECONDS = 1.0


def _open_connection(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=WRITE_BUSY_TIMEOUT_SECONDS)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def make_wal(db_path: Path) -> None:
    """Switch a database file that nobody has open yet into WAL mode, before it goes live.

    The mode lives in the file header, so it outlasts this connection. Files made by
    ``VACUUM INTO`` (history snapshots, export zips) come out in rollback-journal mode;
    swapped in as the live ``work.sqlite3`` like that, the first requests to arrive
    together each run ``_open_connection``'s ``PRAGMA journal_mode=WAL``, which needs an
    exclusive lock, and the one that loses gets ``database is locked`` right away
    (SQLite's deadlock avoidance skips the busy handler). That was a 500 on the
    ``GET /work`` sent right after a restore.
    """
    with closed_after(sqlite3.connect(db_path)) as conn:
        mode = conn.execute("PRAGMA journal_mode=WAL").fetchone()[0]
    if str(mode).lower() != "wal":
        raise PackageError(f"could not switch {db_path.name} to WAL mode (got {mode})")


@contextmanager
def _readonly_database(db_path: Path) -> Iterator[sqlite3.Connection]:
    """Read a package DB without SQLite creating sidecar files in the package."""
    wal_path = db_path.with_name(f"{db_path.name}-wal")
    if wal_path.is_file():
        with tempfile.TemporaryDirectory() as directory:
            copy = Path(directory) / db_path.name
            shutil.copy2(db_path, copy)
            shutil.copy2(wal_path, Path(directory) / wal_path.name)
            # SQLite reconstructs private shared-memory state from the copied
            # WAL; never open the package's live -shm file.
            uri = f"file:{quote(str(copy), safe='/')}?mode=ro"
            conn = sqlite3.connect(uri, uri=True)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            try:
                yield conn
            finally:
                conn.close()
        return
    uri = f"file:{quote(str(db_path), safe='/')}?mode=ro&immutable=1"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
    finally:
        conn.close()


def package_updated_at(package_path: str | Path) -> str:
    """Return the newest authoritative database file timestamp in UTC."""
    root = _package_root(package_path)
    paths = [root / DB_FILENAME]
    wal = root / f"{DB_FILENAME}-wal"
    if wal.is_file():
        paths.append(wal)
    updated = max(path.stat().st_mtime for path in paths)
    return datetime.fromtimestamp(updated, tz=UTC).isoformat().replace("+00:00", "Z")


def load_package_detail(package_path: str | Path) -> dict[str, Any]:
    """Read the small package-list projection through a strictly read-only DB."""
    root = _package_root(package_path)
    db_path = root / DB_FILENAME
    if not root.is_dir() or not db_path.is_file():
        raise PackageNotFoundError("no readable package database")
    with _readonly_database(db_path) as conn:
        work = conn.execute("SELECT title FROM work WHERE id=1").fetchone()
        if work is None:
            raise PackageError("package has no work record")
        chapter_rows = conn.execute("SELECT text FROM chapter").fetchall()
        total = sum(manuscript_character_count(row[0]) for row in chapter_rows)
    title = work[0] if isinstance(work[0], str) and work[0] else root.name.removesuffix(PACKAGE_SUFFIX)
    return {
        "name": root.name,
        "title": title,
        "chapterCount": len(chapter_rows),
        "wordCount": total,
        "updatedAt": package_updated_at(root),
    }


def package_schema_version(package_path: str | Path) -> int:
    """Read a package's schema version without migrating, writing or creating anything."""
    root = _package_root(package_path)
    db_path = root / DB_FILENAME
    if not root.is_dir() or not db_path.is_file():
        raise PackageNotFoundError("no readable package database")
    with _readonly_database(db_path) as conn:
        row = conn.execute("SELECT schema_version FROM work WHERE id=1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def connect(package_path: str | Path) -> sqlite3.Connection:
    """Open an existing package, migrating it forward if needed."""
    conn = _open_connection(package_db_path(package_path))
    try:
        _migrate(conn)
    except Exception:
        conn.close()
        raise
    return conn


def _migrate(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='work'"
    ).fetchone()
    if row is None:
        _migration_1(conn)
        conn.commit()
        return
    current = conn.execute("SELECT schema_version FROM work WHERE id=1").fetchone()
    if current is None:
        # The table exists but the singleton row does not: a package whose
        # creation was interrupted, or one damaged from outside. Say so plainly
        # instead of letting `None[0]` surface as a TypeError.
        raise PackageError(
            "package is incomplete: work.sqlite3 has no work record. "
            "It was probably interrupted while being created."
        )
    version = _checked_version(int(current[0]))
    if version == CURRENT_SCHEMA_VERSION:
        return
    # 升表结构（BACKUP2 第 6 条）：~~每一步 `with conn:` 包着~~——Python 的 sqlite3 不替建表、改表那几句开事务，`ALTER TABLE` 当场就提交了，
    # 断在它和后面的 `UPDATE` 之间（盘满、进程被杀）就留下改了一半的表和错的值；两个进程同时打开一本旧书，都读到旧版本号、都去加同一列，
    # 后一个报 `duplicate column`。现在先拿写锁（`BEGIN IMMEDIATE`，排队等别的写完），在锁里重读版本号（别人已经升完就什么都不做），
    # 整个升级在这一个事务里：要么全成、要么全退。表结构版本不变。迁移里不许用 `executescript`（它会先把事务提交掉）。
    # 排在别人的升级后面等，等的上限放宽到 `MIGRATION_BUSY_TIMEOUT_MS`（一本书一辈子升几次，不能因为别处正升着就报「书打不开」）；升完放回。
    conn.execute(f"PRAGMA busy_timeout={MIGRATION_BUSY_TIMEOUT_MS}")
    try:
        conn.execute("BEGIN IMMEDIATE")
    finally:
        conn.execute(f"PRAGMA busy_timeout={int(WRITE_BUSY_TIMEOUT_SECONDS * 1000)}")
    try:
        locked = conn.execute("SELECT schema_version FROM work WHERE id=1").fetchone()
        version = _checked_version(int(locked[0]))
        for target in range(version + 1, CURRENT_SCHEMA_VERSION + 1):
            migration = MIGRATIONS.get(target)
            if migration is None:
                raise PackageError(f"missing migration for schema version {target}")
            migration(conn)
            conn.execute("UPDATE work SET schema_version=? WHERE id=1", (target,))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


MIGRATION_BUSY_TIMEOUT_MS = 60_000


def _checked_version(version: int) -> int:
    if version > CURRENT_SCHEMA_VERSION:
        raise FutureSchemaError(
            f"package schema version {version} is newer than supported "
            f"version {CURRENT_SCHEMA_VERSION}"
        )
    return version


def migrate_connection(conn: sqlite3.Connection) -> None:
    """把一个已经打开的库升到当前表结构，和打开书时是同一套迁移。

    只给历史版本读旧存档用（`history_compare.load_snapshot_state`）：存档先拷进内存再升，磁盘上的那一份一个字节不动。
    """
    _migrate(conn)


@contextmanager
def closed_after(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """像 ``with conn:`` 一样提交 / 回滚，然后关掉连接。

    ``with sqlite3.connect(...) as conn`` 只管事务、不关连接；CPython 3.11 的连接对象带着语句缓存的引用环，
    要等垃圾回收才真正关文件。POSIX 上无所谓；Windows 上文件开着就不能改名、覆盖、删除——解压即用版在
    Windows 上导入整本书、第二次重建语义索引都因此失败（2026-09-29 自动打包里的 Windows pytest）。
    """
    try:
        with conn:
            yield conn
    finally:
        conn.close()


@contextmanager
def open_package(package_path: str | Path) -> Iterator[sqlite3.Connection]:
    conn = connect(package_path)
    try:
        yield conn
    finally:
        conn.close()


def read_revision(package_path: str | Path) -> int:
    """书现在的 revision（`work.revision`，每写一笔加一）：推送那一头（`GET /work/revision`、`GET /events` 的 `ready`、外面采纳后的 `book` 事件）
    比一次用，不读整本书。同 `adopt._revision`。"""
    with open_package(package_path) as conn:
        return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _undo_creation(root: Path, *, created_root: bool, created_derived: bool) -> None:
    """Remove what `create_package` made, and only that.

    Best effort by design: this runs while an exception is in flight, and the
    caller needs to see *why* creation failed far more than it needs to hear
    that tidying up afterwards also went wrong. `rmdir` refuses a directory
    that is not empty, which is the safety we want — anything the caller put
    there survives.
    """
    (root / DB_FILENAME).unlink(missing_ok=True)
    for stray in root.glob(f"{DB_FILENAME}-*"):  # -wal, -shm
        stray.unlink(missing_ok=True)
    if created_derived:
        with suppress(OSError):
            (root / DERIVED_DIRNAME).rmdir()
    if created_root:
        with suppress(OSError):
            root.rmdir()


def create_package(package_path: str | Path, seed: dict[str, Any] | None = None) -> Path:
    """Create a new package. Refuses a path that already holds one.

    The directory itself may already exist — a caller is allowed to make the
    folder first and ask for it to become a package, which is how a file
    picker will hand us one (design 2.1).

    A half-written package is worse than none, so a failure part-way through
    removes everything *this call* created and nothing it merely found: a
    directory the caller prepared stays, along with whatever was already in
    it. Directories created above the package root by `parents=True` are left
    alone too — the package boundary is as far as this reaches.
    """
    root = _package_root(package_path)
    db_path = root / DB_FILENAME
    if db_path.exists():
        raise PackageError("a package already exists at the given path")
    # Record what we make, so the rollback below can be exactly that much.
    created_root = not root.exists()
    root.mkdir(parents=True, exist_ok=True)
    created_derived = not (root / DERIVED_DIRNAME).exists()
    (root / DERIVED_DIRNAME).mkdir(exist_ok=True)
    conn = _open_connection(db_path)
    try:
        # `executescript` commits any open transaction before it runs, so the
        # schema is laid down first and the seed gets its own transaction.
        for migration in MIGRATIONS.values():
            migration(conn)
        conn.commit()
        with conn:
            _insert_seed(conn, seed if seed is not None else {"title": "未命名"})
    except Exception:
        conn.close()
        _undo_creation(root, created_root=created_root, created_derived=created_derived)
        raise
    conn.close()
    return db_path


def seed_package(package_path: str | Path, source_json: str | Path | None = None) -> None:
    """Create a package holding the checked-in sample work."""
    seed = json.loads(Path(source_json).read_text(encoding="utf-8")) if source_json else sample_seed()
    create_package(package_path, seed)


def _insert_seed(conn: sqlite3.Connection, seed: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO work(id,title,schema_version) VALUES(1,?,?)",
        (seed["title"], CURRENT_SCHEMA_VERSION),
    )
    for i, item in enumerate(seed.get("volumes", [])):
        conn.execute(
            "INSERT INTO volume(id,position,title,outline) VALUES(?,?,?,?)",
            (item["id"], item.get("position", i), item["title"], item.get("outline", "")),
        )
    for i, item in enumerate(seed.get("chapters", [])):
        conn.execute(
            "INSERT INTO chapter(id,volume_id,position,title,text,time_point_id,outline) "
            "VALUES(?,?,?,?,?,?,?)",
            (
                item["id"],
                item.get("volumeId"),
                item.get("position", i),
                item["title"],
                item.get("text", ""),
                item.get("timePointId"),
                item.get("outline", ""),
            ),
        )
        # 章节状态（迁移 15）：种子里写了不是草稿的才记；老版本的库（迁移测试拿老种子种）没有那张表，就不记。
        if item.get("status", DEFAULT_CHAPTER_STATUS) != DEFAULT_CHAPTER_STATUS and _has_table(conn, CHAPTER_STATUS_TABLE):
            write_chapter_status(conn, item["id"], item["status"])
        for j, beat in enumerate(item.get("beats", [])):
            rng = beat.get("range")
            conn.execute(
                "INSERT INTO beat VALUES(?,?,?,?,?,?,?,?)",
                (
                    beat["id"],
                    item["id"],
                    beat.get("position", j),
                    beat["title"],
                    None if rng is None else rng.get("start"),
                    None if rng is None else rng.get("end"),
                    beat.get("color", "#64748b"),
                    int(beat.get("tailFollowing", False)),
                ),
            )
    for i, item in enumerate(seed.get("timeNodes", [])):
        conn.execute(
            "INSERT INTO time_node VALUES(?,?,?,?,?,?)",
            (
                item["id"],
                item.get("parentId"),
                item.get("position", i),
                item["kind"],
                item["title"],
                item.get("description", ""),
            ),
        )
    for i, item in enumerate(seed.get("lines", [])):
        conn.execute(
            "INSERT INTO story_line(id,position,title,color) VALUES(?,?,?,?)",
            (item["id"], item.get("position", i), item["title"], item.get("color", "#64748b")),
        )
        # 作用描述、节点模板（迁移 12 的列，C2 B 步）：种子里写了才另写一笔——迁移测试拿老版本的库种老种子，那时还没有这两列。
        if item.get("description") or item.get("fields"):
            conn.execute(
                "UPDATE story_line SET description=?, fields=? WHERE id=?",
                (item.get("description", ""), json.dumps(item.get("fields", []), ensure_ascii=False), item["id"]),
            )
    for i, item in enumerate(seed.get("nodes", [])):
        conn.execute(
            "INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES(?,?,?,?,?,?,?)",
            (
                item["id"],
                item["lineId"],
                item.get("parentId"),
                item.get("position", i),
                item["title"],
                item.get("body", ""),
                item.get("timePointId"),
            ),
        )
        if item.get("fieldValues"):
            conn.execute(
                "UPDATE plan_node SET fields_json=? WHERE id=?",
                (json.dumps(item["fieldValues"], ensure_ascii=False, sort_keys=True), item["id"]),
            )
        for j, ref in enumerate(item.get("textRefs", [])):
            conn.execute(
                "INSERT INTO text_ref VALUES(?,?,?,?,?,?,?,?)",
                (
                    ref["id"],
                    item["id"],
                    ref.get("position", j),
                    ref["from"]["chapterId"],
                    ref["from"].get("beatId"),
                    ref["to"]["chapterId"],
                    ref["to"].get("beatId"),
                    ref.get("timePointId"),
                ),
            )
    # 卡那几张表按**这本书现在有的列**插：迁移测试拿这一份造老版本的书（只跑到第 N-1 个迁移，`database-guidelines.md`
    # 「Testing migration N」），那时关系还没有 `value`、概念还有称谓那一列。
    has_categories = _has_table(conn, "card_category")
    concept_columns = _columns(conn, "concept")
    relation_columns = _columns(conn, "relation")
    # 分类清单：样例 / 夹具里写了模板的那几个先进来（照给的先后），卡上用到的其余名字在卡都插完之后补（`list_card_types`）。
    category_columns = _columns(conn, "card_category") if has_categories else set()
    for i, item in enumerate(seed.get("cardCategories", []) if has_categories else []):
        _insert_present(conn, "card_category", category_columns, {
            "id": item.get("id") or new_ulid(), "kind": item["kind"], "name": item["name"],
            "template": item.get("template", ""), "position": item.get("position", i),
            # 迁移 12 之后才有的两格（描述、字段表）；之前的书 `_insert_present` 不插。
            "description": item.get("description", ""), "fields": json.dumps(item.get("fields", []), ensure_ascii=False),
        })
    # 卡上的字段值（迁移 12）：`fieldValues` 是 `{字段 id: {时间点 id 或 "": 值}}`，同 `GET /work` 那一格。
    has_field_values = _has_table(conn, "card_field_value")

    def insert_field_values(card_kind: str, item: dict[str, Any]) -> None:
        if not has_field_values:
            return
        for field_id, history in item.get("fieldValues", {}).items():
            for time_point_id, value in history.items():
                conn.execute(
                    "INSERT INTO card_field_value(card_id,card_kind,field_id,time_point_id,value_json) VALUES(?,?,?,?,?)",
                    (item["id"], card_kind, field_id, time_point_id, json.dumps(value, ensure_ascii=False)),
                )
    for item in seed.get("concepts", []):
        concept = {
            "id": item["id"],
            "title": item["title"],
            "type": item.get("type", ""),
            "description": item.get("description", ""),
            "exists_from": item.get("existsFrom"),
            "exists_until": item.get("existsUntil"),
            "aliases_json": json.dumps(item.get("aliases", []), ensure_ascii=False),
            "address_forms_json": json.dumps(item.get("addressForms", []), ensure_ascii=False),
        }
        _insert_present(conn, "concept", concept_columns, concept)
        for time_point_id, text in item.get("snapshots", {}).items():
            conn.execute(
                "INSERT INTO card_snapshot VALUES(?,?,?,?)",
                (item["id"], "concept", time_point_id, text),
            )
        insert_field_values("concept", item)
    for item in seed.get("relations", []):
        relation = {
            "id": item["id"],
            "a_id": item["aId"],
            "b_id": item["bId"],
            "type": item.get("type", ""),
            "value": item.get("value", ""),
            "directed": int(item.get("directed", False)),
            "description": item.get("description", ""),
            "exists_from": item.get("existsFrom"),
            "exists_until": item.get("existsUntil"),
            "aliases_json": json.dumps(item.get("aliases", []), ensure_ascii=False),
        }
        if "value" not in relation_columns:
            # 迁移 11 之前的书：`type` 就是线上的字（迁移 11 再把它搬进 `value`）。
            relation["type"] = item.get("value", item.get("type", ""))
        _insert_present(conn, "relation", relation_columns, relation)
        for time_point_id, text in item.get("snapshots", {}).items():
            conn.execute(
                "INSERT INTO card_snapshot VALUES(?,?,?,?)",
                (item["id"], "relation", time_point_id, text),
            )
        insert_field_values("relation", item)
    if has_categories:
        list_card_types(conn)
    for i, item in enumerate(seed.get("materials", [])):
        conn.execute(
            "INSERT INTO material VALUES(?,?,?,?,?)",
            (
                item["id"],
                item.get("position", i),
                item["title"],
                item.get("useWhen", ""),
                item.get("body", ""),
            ),
        )
    # 文件夹先于笔记、上层先于下层：外键是逐句查的，先插一个子文件夹或一张放在里面的笔记，它指着的那个还不在。
    pending = list(seed.get("noteFolders", []))
    placed: set[str | None] = {None}
    while pending:
        ready = [item for item in pending if item.get("parentId") in placed]
        if not ready:
            raise PackageError("note folders form a cycle or point at a missing parent")
        for item in ready:
            conn.execute(
                "INSERT INTO note_folder(id,parent_id,title) VALUES(?,?,?)",
                (item["id"], item.get("parentId"), item.get("title", "")),
            )
            placed.add(item["id"])
        pending = [item for item in pending if item["id"] not in placed]
    for item in seed.get("notes", []):
        conn.execute(
            "INSERT INTO note(id,body,created_at,updated_at,folder_id) VALUES(?,?,?,?,?)",
            (item["id"], item.get("body", ""), item["createdAt"], item["updatedAt"], item.get("folderId")),
        )
    if _has_table(conn, "writing_rule"):
        rule_columns = _columns(conn, "writing_rule")
        for item in seed.get("writingRules", []):
            _insert_present(conn, "writing_rule", rule_columns, {
                "id": item["id"],
                "text": item["text"],
                "enabled": int(bool(item.get("enabled", True))),
                "created_at": item["createdAt"],
                "updated_at": item["updatedAt"],
                "source_change_item_id": item.get("sourceChangeItemId"),
                "scope": json.dumps(item.get("scope", []), ensure_ascii=False),
            })


def _has_table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})")}


def _insert_present(conn: sqlite3.Connection, table: str, columns: set[str], row: dict[str, Any]) -> None:
    """只插这张表现在有的那几列（`_insert_seed` 给老版本的书用）。"""
    present = [column for column in row if column in columns]
    conn.execute(
        f"INSERT INTO {table}({','.join(present)}) VALUES({','.join('?' for _ in present)})",
        [row[column] for column in present],
    )


def sample_seed() -> dict[str, Any]:
    """The checked-in 《巡夜录》 sample, mirroring `frontend/src/fixture.ts`."""
    loaded: dict[str, Any] = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    return loaded


def stress_seed() -> dict[str, Any]:
    """A nested timeline at the scale of the former frontend stress fixture."""
    seed = sample_seed()
    nodes: list[dict[str, Any]] = []
    for volume in range(6):
        volume_id = f"sv{volume}"
        nodes.append({"id": volume_id, "parentId": None, "position": volume, "kind": "folder", "title": f"卷{volume + 1}", "description": f"第 {volume + 1} 卷的全部时刻。"})
        for arc in range(4):
            arc_id = f"{volume_id}-a{arc}"
            nodes.append({"id": arc_id, "parentId": volume_id, "position": arc, "kind": "folder", "title": f"卷{volume + 1} · 第{arc + 1}段", "description": ""})
            for moment in range(10):
                nodes.append({"id": f"{arc_id}-t{moment}", "parentId": arc_id, "position": moment, "kind": "point", "title": f"{volume + 1}-{arc + 1}-{moment + 1} 时刻", "description": "世界在这里换了一次样子。" if moment % 3 == 0 else ""})
    seed["timeNodes"] = nodes
    seed["title"] = "压力测试"
    point_ids = [node["id"] for node in nodes if node["kind"] == "point"]
    seed["chapters"] = [
        {**chapter, "timePointId": point_ids[(index * 30) % len(point_ids)]}
        for index, chapter in enumerate(seed.get("chapters", []))
    ]
    ref_index = 0
    stress_nodes: list[dict[str, Any]] = []
    for index, node in enumerate(seed.get("nodes", [])):
        refs: list[dict[str, Any]] = []
        for ref in node.get("textRefs", []):
            refs.append(
                {**ref, "timePointId": point_ids[(120 + ref_index * 5) % len(point_ids)]}
            )
            ref_index += 1
        stress_nodes.append(
            {
                **node,
                "timePointId": point_ids[(60 + index * 20) % len(point_ids)],
                "textRefs": refs,
            }
        )
    seed["nodes"] = stress_nodes
    return seed


def _rows(conn: sqlite3.Connection, table: str, order: str = "position") -> list[sqlite3.Row]:
    return list(conn.execute(f"SELECT * FROM {table} ORDER BY {order}"))


def _preorder(
    rows: list[sqlite3.Row], parent_of: Callable[[sqlite3.Row], str | None]
) -> list[sqlite3.Row]:
    """Depth-first by (position, id), parents before children.

    `rows` must already be sorted by position. Orphans and cycles are appended
    rather than dropped so the sequence stays total, the same rule
    `buildTimeOrder` (`frontend/src/model.ts:58`) applies on the other side.
    """
    children: dict[str | None, list[sqlite3.Row]] = {}
    for row in rows:
        children.setdefault(parent_of(row), []).append(row)
    ordered: list[sqlite3.Row] = []
    seen: set[str] = set()

    def walk(parent: str | None) -> None:
        for row in children.get(parent, []):
            if row["id"] in seen:
                continue
            seen.add(row["id"])
            ordered.append(row)
            walk(row["id"])

    walk(None)
    ordered.extend(row for row in rows if row["id"] not in seen)
    return ordered


def _load_meta(conn: sqlite3.Connection) -> dict[str, Any]:
    work = conn.execute("SELECT title, revision FROM work WHERE id=1").fetchone()
    if work is None:
        raise PackageError("package has no work record")
    # `revision` rides along with every read (design 3.2): the browser uses it
    # as a weak "your view is stale" hint. It never blocks a write.
    return {"title": work["title"], "revision": work["revision"]}


def _load_volumes(conn: sqlite3.Connection) -> dict[str, Any]:
    return {
        "volumes": [
            {"id": v["id"], "position": v["position"], "title": v["title"], "outline": v["outline"]}
            for v in _rows(conn, "volume")
        ]
    }


def load_chapter_summary(package_path: str | Path, chapter_id: str, version: int) -> tuple[str, bool] | None:
    with _readonly_database(package_db_path(package_path)) as conn:
        row = conn.execute(
            "SELECT summary, summary_of_version FROM chapter_summary WHERE chapter_id = ?",
            (chapter_id,),
        ).fetchone()
    if row is None:
        return None
    return str(row[0]), int(row[1]) == version


def load_chapter_summaries(package_path: str | Path) -> dict[str, tuple[str, int]]:
    """作品库里旧的 `chapter_summary` 整张：章 id → (摘要, 写它时那一章的 version)。一次读完（`load_chapter_summary` 一章读一次，书开着时
    每一次都要把整个库连 `-wal` 拷一份）。没指定索引模型时前情提要、`read_chapter` 退回读它（`index_reading`）。"""
    with _readonly_database(package_db_path(package_path)) as conn:
        rows = conn.execute("SELECT chapter_id, summary, summary_of_version FROM chapter_summary").fetchall()
    return {str(row[0]): (str(row[1]), int(row[2])) for row in rows}


def save_chapter_summary(package_path: str | Path, chapter_id: str, version: int, summary: str) -> None:
    """~~读章时现写的摘要存这里~~：10-26 起（第 1b 步）产品代码不再写这张表，摘要归索引层（`derived/organizer.sqlite3`）。表的去留
    不在那一单（不删、不迁）；留着这个函数给测试造旧书里已有的那几行。"""
    with closed_after(connect(package_path)) as conn:
        conn.execute(
            "INSERT INTO chapter_summary(chapter_id, summary, summary_of_version) VALUES (?, ?, ?) "
            "ON CONFLICT(chapter_id) DO UPDATE SET summary=excluded.summary, summary_of_version=excluded.summary_of_version",
            (chapter_id, summary, version),
        )
        conn.commit()


def _load_chapters(conn: sqlite3.Connection, *, search_only: bool = False) -> dict[str, Any]:
    # Ordered by the volume's own position, not by its id: ids are
    # front-end-generated ULIDs (design 3.1), so ordering on the id string
    # would scramble chapters across volumes. Volume-less chapters go last,
    # matching `buildNarrativeOrder` (`frontend/src/model.ts:141`).
    # 整章正文会随 ORDER BY 进入 SQLite 临时排序表。这里本来就要读出全书，
    # 只排序读回来的行引用，保持卷序、未分卷置后、章序、同序按 id 的规则。
    chapters = sorted(
        conn.execute("SELECT c.*, v.position AS volume_pos FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id"),
        key=lambda row: (row["volume_pos"] is None, row["volume_pos"], row["position"], row["id"]),
    )
    if search_only:
        # 同一份书序，只取搜索要展示和匹配的字段，免去整本书的字数统计、节拍和状态。
        return {
            "chapters": [
                {"id": c["id"], "volumeId": c["volume_id"], "title": c["title"], "outline": c["outline"], "text": c["text"]}
                for c in chapters
            ]
        }
    statuses = chapter_statuses(conn)
    beat_by_chapter: dict[str, list[dict[str, Any]]] = {}
    for b in _rows(conn, "beat", "chapter_id, position"):
        beat_by_chapter.setdefault(b["chapter_id"], []).append(
            {
                "id": b["id"],
                "position": b["position"],
                "title": b["title"],
                "range": None
                if b["range_start"] is None or b["range_end"] is None
                else {"start": b["range_start"], "end": b["range_end"]},
                "color": b["color"],
                "tailFollowing": bool(b["tail_following"]),
            }
        )
    return {
        "chapters": [
            {
                "id": c["id"],
                "volumeId": c["volume_id"],
                "position": c["position"],
                "title": c["title"],
                "outline": c["outline"],
                # Derived from `text`, never stored (design 1.3).
                # This is the same whitespace-free measure as frontend manuscriptCharacterCount;
                # the author reported on 2026-09-09 that chapter counts did not match.
                "wordCount": manuscript_character_count(c["text"]),
                "version": c["version"],
                "timePointId": c["time_point_id"],
                # 章节状态（CHAPTERSTATE）：`chapter_status` 里没有这一章就是草稿（`_migration_15`）。
                "status": statuses.get(c["id"], DEFAULT_CHAPTER_STATUS),
                "beats": beat_by_chapter.get(c["id"], []),
                "text": c["text"],
            }
            for c in chapters
        ]
    }


def _load_time_nodes(conn: sqlite3.Connection) -> dict[str, Any]:
    nodes = _preorder(_rows(conn, "time_node", "position, id"), lambda r: r["parent_id"])
    return {
        "timeNodes": [
            {
                "id": t["id"],
                "parentId": t["parent_id"],
                "position": t["position"],
                "kind": t["kind"],
                "title": t["title"],
                "description": t["description"],
            }
            for t in nodes
        ]
    }


def _load_lines(conn: sqlite3.Connection) -> dict[str, Any]:
    # 作用描述、节点模板（C2 B 步，迁移 12 加的两列）。
    from .field_templates import loads

    return {
        "lines": [
            {
                "id": r["id"], "position": r["position"], "title": r["title"], "color": r["color"],
                "description": r["description"], "fields": loads(r["fields"]),
            }
            for r in _rows(conn, "story_line")
        ]
    }


def _load_plan_nodes(conn: sqlite3.Connection, *, include_refs: bool = True) -> dict[str, Any]:
    from .field_templates import loads_values

    refs_by_node: dict[str, list[dict[str, Any]]] = {}
    refs = _rows(conn, "text_ref", "node_id, position") if include_refs else []
    for r in refs:
        refs_by_node.setdefault(r["node_id"], []).append(
            {
                "id": r["id"],
                "position": r["position"],
                "from": {"chapterId": r["from_chapter_id"], "beatId": r["from_beat_id"]},
                "to": {"chapterId": r["to_chapter_id"], "beatId": r["to_beat_id"]},
                "timePointId": r["time_point_id"],
            }
        )
    line_order = {row["id"]: row["position"] for row in _rows(conn, "story_line")}
    rows = sorted(
        _rows(conn, "plan_node", "position, id"),
        key=lambda r: (line_order.get(r["line_id"], len(line_order)), r["position"], r["id"]),
    )
    nodes = _preorder(rows, lambda r: r["parent_id"])
    return {
        "nodes": [
            {
                "id": n["id"],
                "lineId": n["line_id"],
                "parentId": n["parent_id"],
                "position": n["position"],
                "title": n["title"],
                "body": n["body"],
                "textRefs": refs_by_node.get(n["id"], []),
                "timePointId": n["time_point_id"],
                # 字段值（C2 B 步）：字段 id → 值，不随时间；没填的格子没有键。
                "fieldValues": loads_values(n["fields_json"]),
            }
            for n in nodes
        ]
    }


def _load_materials(conn: sqlite3.Connection) -> dict[str, Any]:
    return {
        "materials": [
            {
                "id": m["id"],
                "position": m["position"],
                "title": m["title"],
                "useWhen": m["use_when"],
                "body": m["body"],
            }
            for m in _rows(conn, "material")
        ]
    }


def _load_notes(conn: sqlite3.Connection) -> dict[str, Any]:
    """最后改过的排最前（同 Apple Notes）；同一刻改的，后建的在前（id 是 ULID，按字典序就是按建的先后）。

    放在哪个文件夹里（`folderId`，空 = 最外层）不影响这个先后：同一个文件夹里的笔记就是这一串按 `folderId` 滤出来的那几张。
    """
    return {
        "notes": [
            {
                "id": row["id"],
                "body": row["body"],
                "createdAt": row["created_at"],
                "updatedAt": row["updated_at"],
                "folderId": row["folder_id"],
            }
            for row in _rows(conn, "note", "updated_at DESC, id DESC")
        ]
    }


_ASCII_DIGITS = re.compile(r"([0-9]+)")


def note_folder_sort_key(title: str) -> tuple[list[str | tuple[int, str]], str]:
    """同一层的笔记文件夹按什么排：名字，按人读的那种字典序。规则钉在 `contracts/note-folder-order-cases.json`（前端照同一份）。

    1. 先转小写（`Alpha` 和 `alpha` 挨着）；
    2. 名字切成「文字 / 一串阿拉伯数字」交替的几段，逐段比：文字按 **Unicode 码位**比（常用汉字因此大致是《康熙字典》部首—笔画
       那套次序，不是拼音——拼音要带一个库进打包，为排几个文件夹不值得），数字按**数值**比（「第2卷」在「第10卷」前面）：去掉前导零
       之后短的小、一样长的逐位比，多长都不溢出；
    3. 这样比不出先后（只差大小写、只差前导零），再按原来的名字逐码位比。

    同名的两个文件夹最后按 id 排（ULID，就是建的先后），那一步在调用处。
    """
    parts: list[str | tuple[int, str]] = []
    for index, part in enumerate(_ASCII_DIGITS.split(title.lower())):
        if index % 2:
            digits = part.lstrip("0")
            parts.append((len(digits), digits))
        else:
            parts.append(part)
    return parts, title


def _load_note_folders(conn: sqlite3.Connection) -> dict[str, Any]:
    """笔记文件夹，先上层后下层（同 `timeNodes`：前序，父在子前）；同一层按名字（`note_folder_sort_key`），同名的按建的先后。

    同一层里「文件夹在前、笔记在后」是画的时候的事：文件夹在这一串里，笔记在 `notes` 那一串里（按最后修改时间倒序）。
    """
    rows = sorted(_rows(conn, "note_folder", "id"), key=lambda row: (note_folder_sort_key(row["title"]), row["id"]))
    return {
        "noteFolders": [
            {"id": row["id"], "parentId": row["parent_id"], "title": row["title"]}
            for row in _preorder(rows, lambda row: row["parent_id"])
        ]
    }


def _load_writing_rules(conn: sqlite3.Connection) -> dict[str, Any]:
    return {
        "writingRules": [
            {
                "id": row["id"], "text": row["text"], "enabled": bool(row["enabled"]),
                "createdAt": row["created_at"], "updatedAt": row["updated_at"],
                "sourceChangeItemId": row["source_change_item_id"],
                # 适用范围（第 14 版，`rule_scopes`）：四档的键，空 = 全部。
                "scope": rule_scope({"scope": json.loads(row["scope"])}),
            }
            for row in _rows(conn, "writing_rule", "created_at, id")
        ]
    }


def _load_unowned_sections(_: sqlite3.Connection) -> dict[str, Any]:
    """Aggregate fields this tree deliberately does not persist.

    `concepts` / `relations` belong to `08-15`, which registers a loader of its
    own later and overrides these. The remaining five back interfaces that are
    still mock-ups; no table is created for them (design 1.4).
    """
    return {
        "concepts": [],
        "relations": [],
        "revisions": [],
        "context": [],
        "candidates": [],
        "analysis": [],
        "thread": [],
    }


def read_lock_rows(conn: sqlite3.Connection) -> list[tuple[str, str, str | None]]:
    """库里的显式锁 `(kind, id, versionKey)`，按 `LOCK_KINDS` 的先后、再按 id、版本排；没有版本的 versionKey 是 None。表还没有（残书）就是空的。"""
    if not _has_table(conn, LOCK_TABLE):
        return []
    order = {kind: index for index, kind in enumerate(LOCK_KINDS)}
    rows = [(str(row[0]), str(row[1]), str(row[2]) or None)
            for row in conn.execute(f"SELECT kind, target_id, version_key FROM {LOCK_TABLE}")]
    return sorted(rows, key=lambda row: (order.get(row[0], len(order)), row[1], row[2] or ""))


def _load_locks(conn: sqlite3.Connection) -> dict[str, Any]:
    """`GET /work` 的 `locks`：只放显式的（作者点上的那一把），继承来的前端照同一份对拍用例自己算（`contracts/effective-locks-golden.json`）。"""
    return {"locks": [{"kind": kind, "id": target_id, "versionKey": version_key}
                      for kind, target_id, version_key in read_lock_rows(conn)]}


SECTION_LOADERS: tuple[Callable[[sqlite3.Connection], dict[str, Any]], ...] = (
    _load_meta,
    _load_volumes,
    _load_chapters,
    _load_time_nodes,
    _load_lines,
    _load_plan_nodes,
    _load_materials,
    _load_notes,
    _load_note_folders,
    _load_writing_rules,
    _load_locks,
    _load_unowned_sections,
)

for _loader in SECTION_LOADERS:
    aggregate_assembler.register(_loader)


def load_writing_rules(package_path: str | Path) -> list[dict[str, Any]]:
    """Just the `writingRules` section, for callers that need nothing else (the skills list)."""
    with open_package(package_path) as conn:
        rules: list[dict[str, Any]] = _load_writing_rules(conn)["writingRules"]
        return rules


def load_work(package_path: str | Path) -> dict[str, Any]:
    """Read the whole `Work` aggregate out of an existing package.

    Every section is a loader registered on `aggregate_assembler`; `08-15` adds
    its cards the same way rather than editing this function.
    """
    return _read_snapshot(package_path, aggregate_assembler)


def load_search_work(package_path: str | Path) -> dict[str, Any]:
    """供 search_work 使用的部分字段。保留卡片等模块注册的 loader 和顺序，不改共用的登记表。"""
    assembler = AggregateAssembler()
    for loader in aggregate_assembler.loaders:
        if loader is _load_chapters:
            assembler.register(partial(_load_chapters, search_only=True))
        elif loader is _load_plan_nodes:
            assembler.register(partial(_load_plan_nodes, include_refs=False))
        elif loader is not _load_locks:
            assembler.register(loader)
    return _read_snapshot(package_path, assembler)


def _read_snapshot(package_path: str | Path, assembler: AggregateAssembler) -> dict[str, Any]:
    """十几个 loader 包在一个读事务里（EXP-BATCH45 第 1 条）：sqlite3 默认 SELECT 各自提交、各看各的快照，中途别的连接提交一笔，
    同一份回包会前半旧后半新（版本号是旧的、卷名却是新的）。`connect` 跑完迁移（迁移自己 commit）以后才 BEGIN；读快照从这之后
    第一句 SELECT 定下，后面的 loader 都看这一份。WAL 下别的连接照常提交，不被卡住。
    """
    with open_package(package_path) as conn:
        base = {"packageName": _package_root(package_path).name}
        conn.execute("BEGIN")
        try:
            return assembler.assemble(conn, base)
        finally:
            # 登记的 loader 全是只读的（`test_load_work_snapshot.py` 逐句核），回滚只是结束这个读事务；哪天有 loader 写了没提交，
            # 也和原来一样不落盘（原来是关连接时丢掉）。
            conn.rollback()
