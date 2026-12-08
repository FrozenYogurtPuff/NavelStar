"""书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：在作品文件夹里造一本《巡夜录》，造好由前端照常 ``POST /packages/select`` 打开。

~~示例书只能用命令行造（``python3 -m backend.seed <路径> --sample``）~~：新试用的人第一眼是空书架，没有带路的东西。种子同命令行那一份
（``storage.sample_seed``，``backend/seed/sample_work.json``，跟着 ``backend/`` 进包）。

- **已经有同名的就回那一本**（``created`` 为假），不覆盖、不另造：同名 = 书架上列得出来的那个文件夹名（``package_names``，书单数的是同一样），
  作者在示例书里写过的东西都在。两下点得很快也只造一本（``_LOCK``：同步路由跑在线程池里，两个请求可能同时走到「还没有」那一步）。
- **作品文件夹不在**：同「新建作品」那一处的口径（``checked_works_root``，09-02 设计 §8.1、CONTROL 10-11）——设置 / 环境变量指定的那个不在就回
  409 ``works_root_missing``、不替作者建；默认的 data 不在是还没建过，照常建出来。
- 造书算一次写入：路由是 ``POST``，页面钥匙、来源检查是全局那两道（``page_key``、``request_source``），和 ``POST /packages`` 一样经过它们，
  这里不另开路。
"""
from __future__ import annotations

import threading

from .data_migration import checked_works_root
from .storage import PACKAGE_SUFFIX, create_package, package_names, sample_seed

_LOCK = threading.Lock()


def open_sample_book() -> tuple[str, bool]:
    """回 ``(盘上的名字, 这一次是不是新造的)``。作品文件夹不在时抛 ``MigrationRefused``（409 ``works_root_missing``，句尾「再打开示例书」）。"""
    root = checked_works_root("打开示例书")
    seed = sample_seed()
    name = f"{seed['title']}{PACKAGE_SUFFIX}"
    with _LOCK:
        if name in package_names(root):
            return name, False
        root.mkdir(parents=True, exist_ok=True)
        create_package(root / name, seed)
    return name, True
