"""历史面板那一条时间线（单 31 第一步 ①，作者 11-10 批；CONTROL 11-10 改：「最近删除」并进时间线、不过期；合同 contracts/history-timeline.json）。

两种条目按时间倒排：存档（`history.list_history` 那一行）、删除（协作库 `tombstone` 的一块墓碑：删了什么、连带删掉什么、谁删的、现在拿不拿得回）。
筛「全部 / 只看删除 / 只看手动保存」、按名字搜、往前翻页。删除条目一直留着（不过期、不设清空）；存档照 `history._cleanup` 越老越稀。

IFACE 那一笔：存档那一种照真的出，删除那一种还没接（下一笔）。
"""
from __future__ import annotations

from typing import Any


def timeline(package: str, *, show: str = "all", q: str | None = None, before: str | None = None, limit: int = 100) -> dict[str, Any]:
    from .history import list_history

    entries: list[dict[str, Any]] = []
    if show in ("all", "manual"):
        for version in list_history(package):
            if show == "manual" and version.get("source") != "manual":
                continue
            entries.append({"type": "snapshot", "at": str(version["createdAt"]), "version": version})
    needle = (q or "").strip()
    if needle:
        entries = [one for one in entries if needle in str(one["version"].get("label", ""))]
    entries.sort(key=lambda one: one["at"], reverse=True)
    if before is not None:
        entries = [one for one in entries if one["at"] < before]
    page = entries[:limit]
    return {"entries": page, "nextBefore": page[-1]["at"] if len(entries) > limit else None}
