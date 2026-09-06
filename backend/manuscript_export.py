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

    def add_chapter(chapter: Mapping[str, Any]) -> None:
        blocks.append(_newlines(str(chapter.get("title", ""))))
        text = _newlines(str(chapter.get("text", "")))
        if text:
            blocks.append(text)

    for volume in volumes:
        blocks.append(_newlines(str(volume.get("title", ""))))
        for chapter in sorted(
            by_volume[volume["id"]], key=lambda item: item.get("position", 0)
        ):
            add_chapter(chapter)
    for chapter in sorted(unowned, key=lambda item: item.get("position", 0)):
        add_chapter(chapter)

    return "\n\n".join(blocks) + "\n"


__all__ = ["export_manuscript_text"]
