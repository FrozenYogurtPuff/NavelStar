"""``data/tmp``：便携版的临时目录（启动器把 TMP / TEMP / TMPDIR 指到这里、每次启动先清空），数据迁移导入的暂存也在这里。

里面放过带服务商 Key 的数据迁移导出、整本书的作品包、导入时解开的整份数据。文件本身是 0600（``mkstemp``），可目录要是 0755，
同一台 Mac 上别的用户还看得见文件名。所以目录只给本人进：新建就是 0700，老版本留下的 0755 收到 0700（CONTROL 10-30，
单子 order-be-export-nostore）。Windows 不看这几位：权限跟着上一层文件夹的 ACL 走。

建这个目录的只有两处，都走 ``private_tmp``：启动器（``launcher.prepare_environment``，先清空再建）和导入的暂存
（``data_migration._staging_root``：选文件时、导入前备份校验时）。
"""
from __future__ import annotations

from pathlib import Path


def private_tmp(data: Path) -> Path:
    """``<data>/tmp``：没有就建成 0700；已经在的（老版本建成 0755 的，或启动时没清空的）收到 0700。"""
    tmp = data / "tmp"
    try:
        tmp.mkdir(mode=0o700, parents=True)
    except FileExistsError:
        if not tmp.is_dir():
            raise
        tmp.chmod(0o700)
    return tmp
