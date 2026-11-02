"""造一本「最大那本真书」规模的假书（单子 order-be-adopt-b1 判据「量」：`GET /work` 一次多久、前端落地那一下卡多久）。

**只照规模、不照内容**：规模是 11-02 拿 `?mode=ro&immutable=1` 只数行数数出来的（最大那本：377 章、14 个节拍、13 张概念卡、5 个分类、4 条故事线，
别的表是空的；作品库文件约 8.06 MB，几乎全是正文）。没有读过、拷过真书的一个字：正文是这里按章号、段号拼出来的通用句子，每章的字数照文件
大小平摊（`CHARS_PER_CHAPTER`），造出来的作品库约 8 MB。

用法（fe 照它造同一本）::

    python3 -m backend.fake_book <路径>.navelstar [--pending N]

`--pending N`：另在一条对话（`FAKE_THREAD`）里用产品的提议函数记 N 条待处理的「删除章节」（从最后一章往前数），给 AI 删章 / 卡上「应用」那几条量用。
"""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any

CHAPTERS = 377
BEATS = 14
CONCEPTS = 13
CATEGORIES = ("人物", "地点", "势力", "物件", "术法")
LINES = 4
CHARS_PER_CHAPTER = 7000
"""每章正文大约多少个字：8.06 MB ÷ 377 章 ≈ 21 KB 一章，UTF-8 的汉字三个字节一个。"""

FAKE_THREAD = "work~01FAKEBOOKPENDING00000001"

_PIECES = (
    "雨落在长街的石阶上", "巡夜人提着灯走过巷口", "远处的钟楼敲了三下", "风把檐下的纸灯吹得晃了晃",
    "她把信折好放回袖中", "城门那边传来马蹄声", "桌上的茶早就凉了", "他想起很多年前那个冬天",
)


def chapter_text(number: int, chars: int = CHARS_PER_CHAPTER) -> str:
    """第 `number` 章的正文：段号、章号拼进句子里，一段一行，凑够 `chars` 个字左右。"""
    lines: list[str] = []
    total = 0
    paragraph = 0
    while total < chars:
        paragraph += 1
        piece = _PIECES[(number + paragraph) % len(_PIECES)]
        line = f"第{number}章第{paragraph}段，{piece}，{_PIECES[(number * 3 + paragraph) % len(_PIECES)]}。" * 3
        lines.append(line)
        total += len(line)
    return "\n".join(lines)


def big_seed() -> dict[str, Any]:
    """`storage.create_package` 收的那个形状（同 `GET /work`）。没有卷：最大那本的章都不在卷里。"""
    chapters: list[dict[str, Any]] = []
    for index in range(CHAPTERS):
        text = chapter_text(index + 1)
        chapter: dict[str, Any] = {"id": f"fc{index + 1:04d}", "position": index, "title": f"第{index + 1}章", "text": text, "beats": []}
        chapters.append(chapter)
    # 14 个节拍落在头几章，每章两个，各占前后半章。
    for index in range(BEATS):
        chapter = chapters[index // 2]
        length = len(chapter["text"])
        half = length // 2
        start, end = (0, half) if index % 2 == 0 else (half, length)
        chapter["beats"].append({"id": f"fb{index + 1:03d}", "position": index % 2, "title": f"节拍{index + 1}", "range": {"start": start, "end": end}})
    concepts = [{"id": f"fk{index + 1:02d}", "title": f"设定{index + 1}", "type": CATEGORIES[index % len(CATEGORIES)],
                 "description": f"第{index + 1}张设定卡。"} for index in range(CONCEPTS)]
    lines = [{"id": f"fl{index + 1}", "position": index, "title": f"故事线{index + 1}", "color": "#64748b"} for index in range(LINES)]
    return {"title": "规模测试", "chapters": chapters, "concepts": concepts, "lines": lines, "timeNodes": [], "nodes": [], "relations": []}


def build(path: Path, pending: int = 0) -> Path:
    """建这本书；`pending` 条待处理的「删除章节」记在 `FAKE_THREAD` 那条对话里（从最后一章往前）。回包的路径。"""
    from .agent_tools import propose_chapter_remove
    from .storage import create_package

    create_package(path, big_seed())
    for index in range(pending):
        propose_chapter_remove(str(path), FAKE_THREAD, "fake-round", f"fc{CHAPTERS - index:04d}", "规模测试")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description="造一本最大那本真书规模的假书（只照行数，不照内容）")
    parser.add_argument("path", type=Path, help="以 .navelstar 结尾的路径（不能已经有书）")
    parser.add_argument("--pending", type=int, default=0, help="另记几条待处理的「删除章节」")
    args = parser.parse_args()
    package = build(args.path, args.pending)
    size = (package / "work.sqlite3").stat().st_size
    print(f"{package}  work.sqlite3 {size / 1_000_000:.2f} MB")


if __name__ == "__main__":
    main()
