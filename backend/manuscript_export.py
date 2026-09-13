"""Clean manuscript export without exposing authoring metadata."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def _newlines(value: str) -> str:
    return value.replace("\r\n", "\n").replace("\r", "\n")


def export_manuscript_text(work: Mapping[str, Any]) -> str:
    """Render only the work title, volume/chapter titles, and chapter text.

    Volumes and their chapters follow their explicit ``position`` values. A
    chapter whose volume is missing or unknown is emitted after all known
    volumes, without inventing a user-visible "未分卷" heading. Outline,
    beats, ids, and collaboration data are intentionally not consulted.
    """
    volumes = sorted(work.get("volumes", []), key=lambda item: item.get("position", 0))
    chapters = list(work.get("chapters", []))
    known_volume_ids = {volume.get("id") for volume in volumes}
    by_volume: dict[str, list[Mapping[str, Any]]] = {volume["id"]: [] for volume in volumes}
    unowned: list[Mapping[str, Any]] = []
    for chapter in chapters:
        volume_id = chapter.get("volumeId")
        if volume_id in known_volume_ids:
            by_volume[volume_id].append(chapter)
        else:
            unowned.append(chapter)

    blocks = [_newlines(str(work.get("title", "")))]
    chapter_index = 0

    def add_chapter(chapter: Mapping[str, Any]) -> None:
        nonlocal chapter_index
        number = f"第{chapter_index + 1}章"
        chapter_index += 1
        title = _newlines(str(chapter.get("title", "")))
        # 卷章的系统号都在导出时按排布现拼，不从 title 猜号或沿用存储数组序。
        # 与 context_list._chapter_label 不同，这里故意不补「未命名」：光杆
        # 「第N章」才能再导入为空名；写出「未命名」会把显示兜底固化成真名字。
        blocks.append(f"{number} {title}" if title else number)
        text = _newlines(str(chapter.get("text", "")))
        if text:
            blocks.append(text)

    for volume_index, volume in enumerate(volumes):
        volume_number = f"第{volume_index + 1}卷"
        volume_title = _newlines(str(volume.get("title", "")))
        # 空卷名同样不编「未命名」，避免把显示兜底写成作者起的名字。
        blocks.append(
            f"{volume_number} {volume_title}" if volume_title else volume_number
        )
        for chapter in sorted(
            by_volume[volume["id"]], key=lambda item: item.get("position", 0)
        ):
            add_chapter(chapter)
    for chapter in sorted(unowned, key=lambda item: item.get("position", 0)):
        add_chapter(chapter)

    return "\n\n".join(blocks) + "\n"


__all__ = ["export_manuscript_text"]
