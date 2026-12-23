"""书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：在作品文件夹里造一本《巡夜录》，造好由前端照常 ``POST /packages/select`` 打开。

~~示例书只能用命令行造（``python3 -m backend.seed <路径> --sample``）~~：新试用的人第一眼是空书架，没有带路的东西。种子同命令行那一份
（``storage.sample_seed``，``backend/seed/sample_work.json``，跟着 ``backend/`` 进包）。

- **已经有同名的就回那一本**（``created`` 为假），不覆盖、不另造：同名 = 书架上列得出来的那个文件夹名（``package_names``，书单数的是同一样），
  作者在示例书里写过的东西都在。两下点得很快也只造一本（``_LOCK``：同步路由跑在线程池里，两个请求可能同时走到「还没有」那一步）。
- **作品文件夹不在**：同「新建作品」那一处的口径（``checked_works_root``，09-02 设计 §8.1、CONTROL 10-11）——设置 / 环境变量指定的那个不在就回
  409 ``works_root_missing``、不替作者建；默认的 data 不在是还没建过，照常建出来。
- 造书算一次写入：路由是 ``POST``，页面钥匙、来源检查是全局那两道（``page_key``、``request_source``），和 ``POST /packages`` 一样经过它们，
  这里不另开路。

**CHAPTERSTATE 第 3 节起换了一本**（作者 12-22「全部修改。」清单第 20 条）：~~种子同命令行那一份（``seed/sample_work.json``）~~——那一本第一章
14 个字、8 章里 5 章是空的、没有协作的例子。书架上这一格改用 ``seed/sample_book.json``（底稿 ``sample_book_source.py``，生成
``sample_book_build.py``）：卷一六章有完整正文，卷二两章只有章纲，一章定稿、一章已发布，带一条现成的协作对话（一条已应用、一条待处理）。
命令行 ``--sample`` 和测试照旧用老的那一份（很多测试认它的字和 id），**老文件一个字不动**。

- **书**：``create_package`` 照种子建（同新建作品那一套），再把几章正文的版本号、书的修订号对上生成时那一刻（应用那一条推过）。
- **协作对话**：生成时走的是产品自己那一路（脚本模型、真的 ``/agent/chat`` 和「应用」），这里只把记下的行插回一个新建的协作库：表由产品自己建
  （``collab._connect``、``change_set._ensure_schema``），只插这个版本的表里有的列。时间存的是相对「记下来那一刻」的偏移（``TIME``），插回去
  时挪到现在——打开就是「刚才那一轮」，不会写着某个会过期的日子；模型名存的是 ``MODEL_LABEL``，不是哪一家服务商。
- 不配模型也能打开、能应用、能撤回：应用和撤回都不问模型（``adopt.py``）。
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .data_migration import checked_works_root
from .storage import PACKAGE_SUFFIX, create_package, open_package, package_names

_LOCK = threading.Lock()
SAMPLE_BOOK_PATH = Path(__file__).parent / "seed" / "sample_book.json"
# 生成时不导出的协作库表：发出去的请求原样留底那三张（导出作品包也去掉，`package_transfer.DEBUG_RECORD_TABLES`；里面是整份系统提示和工具表，
# 跟着程序版本变）、「应用变更前」那个点（指着生成时那一趟的历史版本，示例书里没有那一份）、书的身份（每一本自己发一个，`auto_backup`）。
COLLAB_SKIPPED_TABLES = frozenset({"round_request", "request_message", "request_fixed", "adopt_point", "book_identity"})
# 先插的几张（后面的表按 id 指着它们），其余照名字排。
COLLAB_FIRST = ("thread", "round", "change_set", "change_item")
TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?")
# 时间的记法：`⟦T<相对记下来那一刻的微秒>|<小数几位>|<时区写法>⟧`。
TIME = re.compile(r"⟦T(-?\d+)\|(\d)\|(Z|[+-]\d{2}:\d{2}|)⟧")
# 生成时那个脚本模型的名字（`function:…`）换成这个：示例书里的对话不是哪一家服务商的模型说的。
MODEL_LABEL = "示例"
_SCRIPTED_MODEL = re.compile(r"function:[A-Za-z_]*:[A-Za-z_]*")


def _parse(stamp: str) -> datetime:
    moment = datetime.fromisoformat(stamp)
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)


def encode_collab_value(value: Any, recorded: str | None) -> Any:
    """导出时（`sample_book_build`）：字里的时间换成相对 `recorded`（这一份里最晚的那一刻）的偏移，脚本模型的名字换成 `MODEL_LABEL`。"""
    if not isinstance(value, str) or recorded is None:
        return value
    anchor = _parse(recorded)

    def stamp(match: re.Match[str]) -> str:
        text = match.group(0)
        offset = _parse(text) - anchor
        micros = offset.days * 86_400_000_000 + offset.seconds * 1_000_000 + offset.microseconds
        fraction = text.split(".", 1)[1] if "." in text else ""
        digits = len(re.match(r"\d*", fraction).group(0)) if fraction else 0  # type: ignore[union-attr]
        zone = "Z" if text.endswith("Z") else (text[-6:] if re.search(r"[+-]\d{2}:\d{2}$", text) else "")
        return f"⟦T{micros}|{digits}|{zone}⟧"

    return _SCRIPTED_MODEL.sub(MODEL_LABEL, TIMESTAMP.sub(stamp, value))


def decode_collab_value(value: Any, now: datetime) -> Any:
    """插回去时：偏移换成相对 `now` 的时间，写法（小数几位、时区怎么写）照生成时那一份。"""
    if not isinstance(value, str) or "⟦T" not in value:
        return value

    def stamp(match: re.Match[str]) -> str:
        micros, digits, zone = int(match.group(1)), int(match.group(2)), match.group(3)
        moment = now + timedelta(microseconds=micros)
        if zone not in ("", "Z"):
            sign = 1 if zone[0] == "+" else -1
            moment = moment.astimezone(UTC) + sign * timedelta(hours=int(zone[1:3]), minutes=int(zone[4:6]))
        base = moment.strftime("%Y-%m-%dT%H:%M:%S")
        if digits:
            base += "." + f"{moment.microsecond:06d}"[:digits].ljust(digits, "0")
        return base + zone

    return TIME.sub(stamp, value)


def sample_book_seed() -> dict[str, Any]:
    """`seed/sample_book.json` 整份（书、版本号、协作库的行）。"""
    loaded: dict[str, Any] = json.loads(SAMPLE_BOOK_PATH.read_text(encoding="utf-8"))
    return loaded


def _plant_collab(package: Path, rows: dict[str, list[dict[str, Any]]], now: datetime) -> None:
    from . import change_set

    with closed_after_connect(package) as conn:
        change_set._ensure_schema(conn)
        conn.commit()
        order = [table for table in COLLAB_FIRST if table in rows] + sorted(table for table in rows if table not in COLLAB_FIRST)
        with conn:
            for table in order:
                columns = {str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})")}
                if not columns:
                    raise RuntimeError(f"sample collab table missing: {table}")
                for row in rows[table]:
                    present = [key for key in row if key in columns]
                    conn.execute(
                        f"INSERT INTO {table}({','.join(present)}) VALUES ({','.join('?' for _ in present)})",
                        [decode_collab_value(row[key], now) for key in present],
                    )


def closed_after_connect(package: Path) -> closing[sqlite3.Connection]:
    from .collab import _connect

    return closing(_connect(package))


def create_sample_book(package: Path, now: datetime | None = None) -> None:
    """照 `seed/sample_book.json` 造一本：书（种子 + 版本号）、协作对话（行插回去、时间挪到 `now`）。半路不成整本删掉（`create_package` 那一套
    只管它自己那一段，协作库那一段出错这里删）。"""
    data = sample_book_seed()
    create_package(package, data["work"])
    try:
        with open_package(package) as conn, conn:
            conn.execute("UPDATE work SET revision=? WHERE id=1", (int(data["revision"]),))
            for chapter_id, version in data["chapterVersions"].items():
                conn.execute("UPDATE chapter SET version=? WHERE id=?", (int(version), chapter_id))
        _plant_collab(package, data["collab"], now or datetime.now(UTC))
    except Exception:
        import shutil

        shutil.rmtree(package, ignore_errors=True)
        raise


def open_sample_book() -> tuple[str, bool]:
    """回 ``(盘上的名字, 这一次是不是新造的)``。作品文件夹不在时抛 ``MigrationRefused``（409 ``works_root_missing``，句尾「再打开示例书」）。"""
    root = checked_works_root("打开示例书")
    name = f"{sample_book_seed()['work']['title']}{PACKAGE_SUFFIX}"
    with _LOCK:
        if name in package_names(root):
            return name, False
        root.mkdir(parents=True, exist_ok=True)
        create_sample_book(root / name)
    return name, True
