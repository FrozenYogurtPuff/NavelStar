"""后端开的每个 SQLite 连接都要关掉，不能等垃圾回收。

``with sqlite3.connect(...) as conn`` 只管提交 / 回滚、不关连接；CPython 3.11 的连接对象带着引用环，要等垃圾回收
才真正关文件。POSIX 上看不出来；Windows 上文件开着就不能改名、覆盖、删除——2026-09-29 自动打包里的 Windows
pytest 就红在这上面：导入整本书回 422「导入产物覆盖失败」、第二次重建语义索引 PermissionError。

两道闸：一道查写法（产品代码里不许再直接 ``with <开连接>(...)``，赋值开的要在同一个函数里关掉或交出去），
一道查行为（记下操作里开过的每个连接，做完还没关的就红）——后一道不靠垃圾回收、不挑系统，Mac 上就能红。
"""
from __future__ import annotations

import ast
import asyncio
import json
import sqlite3
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest

from backend.history import create_version, restore_impact
from backend.package_transfer import export_package, import_package
from backend.storage import create_package
from backend.vector_index import rebuild_index

BACKEND = Path(__file__).resolve().parents[1]
FACTORIES = {"connect", "_connect", "_open", "_index", "_open_connection"}


def _opens_a_connection(node: ast.AST) -> bool:
    if not isinstance(node, ast.Call):
        return False
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr == "connect" and isinstance(func.value, ast.Name) and func.value.id == "sqlite3"
    return isinstance(func, ast.Name) and func.id in FACTORIES


def test_no_product_code_leaves_a_connection_to_the_garbage_collector() -> None:
    problems: list[str] = []
    for path in sorted(BACKEND.glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for function in ast.walk(tree):
            if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            body = ast.unparse(function)
            for node in ast.walk(function):
                if isinstance(node, ast.With):
                    problems += [
                        f"{path.name}:{node.lineno} with {ast.unparse(item.context_expr)}（用 closed_after(...)）"
                        for item in node.items if _opens_a_connection(item.context_expr)
                    ]
                if (
                    isinstance(node, ast.Assign) and _opens_a_connection(node.value)
                    and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                ):
                    name = node.targets[0].id
                    handed_over = any(
                        isinstance(ret, ast.Return) and isinstance(ret.value, ast.Name) and ret.value.id == name
                        for ret in ast.walk(function)
                    )
                    if f"{name}.close()" not in body and not handed_over:
                        problems.append(f"{path.name}:{node.lineno} {name} = {ast.unparse(node.value)} 没关")
    assert problems == []


@pytest.fixture
def opened(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, sqlite3.Connection]]:
    """把 sqlite3.connect 包一层：记下每个连接（强引用，所以「还开着」只能是没人调 close）。"""
    real = sqlite3.connect
    made: list[tuple[str, sqlite3.Connection]] = []

    def tracking(database: Any, *args: Any, **kwargs: Any) -> sqlite3.Connection:
        conn = real(database, *args, **kwargs)
        made.append((str(database), conn))
        return conn

    monkeypatch.setattr(sqlite3, "connect", tracking)
    return made


def _still_open(made: list[tuple[str, sqlite3.Connection]]) -> list[str]:
    left = []
    for database, conn in made:
        try:
            conn.total_changes  # noqa: B018 - 关掉的连接一碰就抛
        except sqlite3.ProgrammingError:
            continue
        left.append(Path(database).name if database != ":memory:" else database)
    return left


SEED: dict[str, Any] = {
    "title": "关连接",
    "volumes": [],
    "chapters": [{"id": "c1", "position": 0, "title": "第一章", "text": "甲段\n\n乙段", "beats": []}],
    "timeNodes": [{"id": "t1", "position": 0, "kind": "point", "title": "起点"}],
    "lines": [], "nodes": [],
    "concepts": [{"id": "k1", "title": "人物", "type": "人物", "description": "设定", "existsFrom": "t1"}],
    "relations": [], "materials": [],
}


def test_importing_a_book_closes_every_connection_it_opened(tmp_path: Path, opened: list[Any]) -> None:
    source = tmp_path / "source.navelstar"
    create_package(source, SEED)
    artifact = export_package(source)
    target = tmp_path / "target.navelstar"
    create_package(target, {**SEED, "title": "旧书"})
    opened.clear()
    assert import_package(target, artifact.read_bytes()) == {"imported": True}
    artifact.unlink()
    assert _still_open(opened) == []


def test_a_data_migration_round_trip_closes_every_connection_it_opened(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[Any],
) -> None:
    """数据迁移导入要把整个书文件夹改名挪开、换上新的：导出、选文件、导入里开过的连接没关，Windows 上就改不了名。"""
    import shutil

    from backend import data_migration as migration

    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "A"))
    create_package(tmp_path / "A" / "data" / "书.navelstar", SEED)
    opened.clear()
    artifact, _ = migration.export_all()
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "B"))
    create_package(tmp_path / "B" / "data" / "书.navelstar", {**SEED, "title": "旧书"})
    with migration.one_at_a_time():
        token, upload = migration.begin_upload()
        shutil.copyfile(artifact, upload)
        migration.stage_import(token)
        migration.commit_import(token, lambda: 1)
    artifact.unlink()
    assert _still_open(opened) == []


def test_rebuilding_the_search_index_twice_closes_every_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[Any],
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "settings.json").write_text(json.dumps({"version": 2, "profiles": [{
        "id": "p1", "name": "本地", "baseUrl": "http://fake/v1", "apiKey": "x", "enabled": True,
        "enabledModels": ["embed-model"],
    }]}), encoding="utf-8")
    (package / "settings.json").write_text(json.dumps({"version": 1, "embedding": {"model": "embed-model"}}), encoding="utf-8")

    async def embedder(texts: Sequence[str], model: str, profile: Mapping[str, Any]) -> list[list[float]]:
        return [[float(len(text)), 1.0] for text in texts]

    asyncio.run(rebuild_index(package, embedder))
    opened.clear()
    asyncio.run(rebuild_index(package, embedder))  # 第二次要先读旧索引（能复用的向量），再把新的换上去
    assert _still_open(opened) == []


def test_previewing_a_restore_closes_the_snapshot(tmp_path: Path, opened: list[Any]) -> None:
    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    version = create_version(package, label="检查点")
    opened.clear()
    assert restore_impact(package, version["id"])["integrityOk"] is True
    assert _still_open(opened) == []


def test_note_writes_close_every_connection_they_opened(tmp_path: Path, opened: list[Any]) -> None:
    """笔记（2026-09-29，N1）：建、改、删三条写入路，和参考资料一样用完就关。"""
    from backend.notes import create_note, delete_note, update_note

    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    note_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
    opened.clear()
    create_note(str(package), {"id": note_id, "body": "第一行"})
    update_note(str(package), note_id, {"body": "改过"})
    delete_note(str(package), note_id)
    assert len(opened) >= 3
    assert _still_open(opened) == []


def test_note_folder_writes_close_every_connection_they_opened(tmp_path: Path, opened: list[Any]) -> None:
    """笔记文件夹（2026-09-29）：建、改名、挪文件夹、挪笔记、删（非空的那一回还要打一份存档点），用完就关。"""
    from backend.notes import (
        create_note,
        create_note_folder,
        delete_note_folder,
        move_note,
        move_note_folder,
        rename_note_folder,
    )

    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    outer, inner, note = "01ARZ3NDEKTSV4RRFFQ69G5F01", "01ARZ3NDEKTSV4RRFFQ69G5F02", "01ARZ3NDEKTSV4RRFFQ69G5FN1"
    opened.clear()
    create_note_folder(str(package), {"id": outer, "title": "外"})
    create_note_folder(str(package), {"id": inner, "title": "内"})
    rename_note_folder(str(package), inner, {"title": "里"})
    move_note_folder(str(package), inner, outer)
    create_note(str(package), {"id": note, "body": "在里面", "folderId": inner})
    move_note(str(package), note, outer)
    result = delete_note_folder(str(package), outer)
    assert result["beforeDeleteId"] is not None
    assert len(opened) >= 7
    assert _still_open(opened) == []

