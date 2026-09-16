"""Stable manuscript row shapes shared by tombstone capture and restoration."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def chapter_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one chapter between SQLite columns and the ChapterRow contract."""
    if for_storage:
        return {
            "id": row["id"],
            "volume_id": row["volumeId"],
            "position": row["position"],
            "title": row["title"],
            "text": row["text"],
            "outline": row["outline"],
            "time_point_id": row["timePointId"],
        }
    return {
        "id": row["id"],
        "volumeId": row["volume_id"],
        "position": row["position"],
        "title": row["title"],
        "text": row["text"],
        "outline": row["outline"],
        "timePointId": row["time_point_id"],
    }


def beat_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one beat between SQLite columns and the eight-field BeatRow contract."""
    if for_storage:
        return {
            "id": row["id"],
            "chapter_id": row["chapterId"],
            "position": row["position"],
            "title": row["title"],
            "range_start": row["rangeStart"],
            "range_end": row["rangeEnd"],
            "color": row["color"],
            "tail_following": int(bool(row["tailFollowing"])),
        }
    return {
        "id": row["id"],
        "chapterId": row["chapter_id"],
        "position": row["position"],
        "title": row["title"],
        "rangeStart": row["range_start"],
        "rangeEnd": row["range_end"],
        "color": row["color"],
        "tailFollowing": bool(row["tail_following"]),
    }


def text_ref_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one text reference between SQLite columns and TextRefRow."""
    if for_storage:
        return {
            "id": row["id"],
            "node_id": row["nodeId"],
            "position": row["position"],
            "from_chapter_id": row["fromChapterId"],
            "from_beat_id": row["fromBeatId"],
            "to_chapter_id": row["toChapterId"],
            "to_beat_id": row["toBeatId"],
            "time_point_id": row["timePointId"],
        }
    return {
        "id": row["id"],
        "nodeId": row["node_id"],
        "position": row["position"],
        "fromChapterId": row["from_chapter_id"],
        "fromBeatId": row["from_beat_id"],
        "toChapterId": row["to_chapter_id"],
        "toBeatId": row["to_beat_id"],
        "timePointId": row["time_point_id"],
    }


def utf16_len(text: str) -> int:
    """Offsets belong to the frontend: supplementary characters occupy two units."""
    return len(text.encode("utf-16-le")) // 2
