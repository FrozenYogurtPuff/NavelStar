"""AI 照作者的话采纳一条提议时，前端报上来的「没采纳成」（作者 10-11；设计 `docs/ai-decide/design-be-ai-decide.md` §2.2.4）。

采纳是前端做的（同作者点「应用」那一条路），后端那一次 `decide_proposals` 工具调用只能等：库里那一条变成 `adopted` 就是成了——成了不用报，
库里的状态就是真相。**没成**库里看不出来（那一条照旧 `pending`），所以前端把那一句为什么报上来（`POST /agent/threads/{id}/decisions/{call}`），
记在这里，工具每一拍看一眼。

规矩同 `collab.running_rounds`：

- 只记在内存里。进程重启了，正在等的那一次工具调用也跟着没了，和真实情况一致。
- 键用解析过的包路径（`collab._package_key`），同一本书从不同写法的路径进来也认得出。
- **只收正在等的那一次**：工具开始等时登记（`open_wait`），返回时注销（`close_wait`）。报上来的时候它已经回了（30 秒到了、作者那边慢了一拍），
  回 `False`、不记——不留一笔没人来取的账。
"""
from __future__ import annotations

import threading
from pathlib import Path

from .collab import _package_key

_lock = threading.Lock()
_waiting: dict[tuple[str, str, str], dict[str, str]] = {}


def _key(package: str | Path, thread_id: str, call_id: str) -> tuple[str, str, str]:
    return (_package_key(package), thread_id, call_id)


def open_wait(package: str | Path, thread_id: str, call_id: str) -> None:
    """这一次工具调用开始等前端采纳（同一次调用里几条共用一份）。"""
    with _lock:
        _waiting.setdefault(_key(package, thread_id, call_id), {})


def close_wait(package: str | Path, thread_id: str, call_id: str) -> None:
    """这一次工具调用回了：不再收它的报告，没取走的一并丢掉。"""
    with _lock:
        _waiting.pop(_key(package, thread_id, call_id), None)


def report_miss(package: str | Path, thread_id: str, call_id: str, item_id: str, why: str) -> bool:
    """前端报「这一条没采纳成，因为 `why`」。这一次调用不在等（没有、或者已经回了）：`False`，不记。"""
    with _lock:
        misses = _waiting.get(_key(package, thread_id, call_id))
        if misses is None:
            return False
        misses[item_id] = why
        return True


def take_miss(package: str | Path, thread_id: str, call_id: str, item_id: str) -> str | None:
    """工具每一拍问一次：前端报过这一条没采纳成吗？报过就取走那一句为什么。"""
    with _lock:
        misses = _waiting.get(_key(package, thread_id, call_id))
        return None if misses is None else misses.pop(item_id, None)


def waiting_calls() -> frozenset[tuple[str, str, str]]:
    """此刻正在等的那几次（`(包, 对话, 工具调用 id)`）。测试拿它知道工具已经开始等了。"""
    with _lock:
        return frozenset(_waiting)
