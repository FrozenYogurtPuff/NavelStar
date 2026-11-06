"""启动时把那一大批老对象冻住（单 7 · L7 收尾，CONTROL 11-07 定 A，`app.freeze_startup_heap`）：走真的 lifespan（`with TestClient(create_app(...))`，
`uvicorn` 起服务、`--reload` 每次重起走的也是它）。

- 起了以后冻住了（`gc.get_freeze_count() > 0`）：第 2 代整堆回收不再每次把启动时那 29 万个对象扫一遍（大书上一次 40–50 ms，`worker-out/l7b`）。
- 冻之前先收一遍：启动那一刻已经是垃圾、只靠环活着的，不会被冻进去、一直不收。

一个进程只冻一次（`_startup_heap_frozen`）：这两条先 `gc.unfreeze()`、把那个记号放回 False，再起 app。
"""
from __future__ import annotations

import gc
import weakref
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import app as app_module
from backend.app import create_app


class _Loop:
    """只靠自己指着自己活着的一个：引用计数放不掉，要等回收。"""

    def __init__(self) -> None:
        self.me = self


@pytest.fixture
def unfrozen(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    gc.unfreeze()
    monkeypatch.setattr(app_module, "_startup_heap_frozen", False)
    yield


def test_starting_the_app_freezes_what_startup_left_behind(seeded: Path, unfrozen: None) -> None:
    assert gc.get_freeze_count() == 0
    with TestClient(create_app(seeded)) as client:
        # 变异点：启动时不冻，这里还是 0。
        assert gc.get_freeze_count() > 0
        assert client.get("/work").status_code == 200


def test_garbage_left_at_startup_is_collected_before_it_is_frozen(seeded: Path, unfrozen: None) -> None:
    gc.disable()  # 这一段里不许自动回收插进来，收没收只看启动那一下
    try:
        loop = _Loop()
        gone = weakref.ref(loop)
        del loop
        assert gone() is not None
        with TestClient(create_app(seeded)):
            # 变异点：冻之前不 collect，它被冻进去了，还活着。
            assert gone() is None
    finally:
        gc.enable()
