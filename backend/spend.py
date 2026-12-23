"""记一次花了钱的模型调用（EXPORTUSE）：压缩、全自动替身、整理层那几次。记进协作库的 `spend_record`（表的说明在 `collab._connect`）。

对话、写正文、按人设改写、起标题照旧记在各自那张表（`round_usage` / `round_writer` / `round_persona` / `round_title`），不在这里重记一遍。
用量的口径同那几张：`collab.round_token_usage`（四样 token 只加服务商回了的，一次都没回是 `None`）。

**记不成不拦事**：调用已经花出去了，这一行写不下去（库被占着、盘满）只记一行日志，压缩、替身、整理照常往下走。
"""
from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Literal

SpendKind = Literal["compaction", "auto_step", "organizer_digest", "organizer_names", "organizer_map", "organizer_ledger"]

_LOG = logging.getLogger(__name__)


def record(package: str | Path, kind: SpendKind, model: str | None, messages: Sequence[Any], *, profile_id: str | None = None) -> None:
    """这一次调用的消息（`result.all_messages()`）里服务商回了几条、用了多少，记一行。一条回复都没有（没发出去）不记。"""
    from .collab import _connect, _now, round_token_usage
    from .storage import closed_after

    try:
        usage = round_token_usage(list(messages))
        if usage["requests"] == 0:
            return
        with closed_after(_connect(package)) as conn:
            conn.execute(
                "INSERT INTO spend_record(kind, model, profile_id, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, "
                "ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (kind, model or None, profile_id or None, usage["requests"], usage["inputTokens"], usage["outputTokens"],
                 usage["cacheReadTokens"], usage["cacheWriteTokens"], _now()),
            )
    except Exception as error:  # noqa: BLE001 - 记不成不拦事（见模块头）
        _LOG.warning("spend record failed: kind=%s %s", kind, type(error).__name__)


def model_name_of(model: Any) -> str | None:
    """pydantic-ai 模型对象的模型名（包了一层的也往里认）。"""
    name = getattr(model, "model_name", None)
    return str(name) if isinstance(name, str) and name else None
