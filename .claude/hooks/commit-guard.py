#!/usr/bin/env python3
"""提交前的两道守卫。CONTROL 2026-09-21 加，起因是同一天栽的两件事。

**只管 `git commit`**，别的 Bash 一律放行。装在 `PreToolUse` 的 `Bash` 上。

一、**必须限定路径**（`git commit -m … -- <路径>`）。
    fe / be / CONTROL 共用同一个检出、同一个暂存区：不限定路径的提交会把别人
    正在改的文件一起带走。这条 2026-09-17 出过一次事，从此写进每一张派工单——
    但派工单只在 worker 记得看的时候有用，这里改成拦。

二、**后端接口形状变了，`schema.ts` 要跟着生成**。
    `src/api/schema.ts` 是从后端 OpenAPI 生成的前端文件。2026-09-20 be 把模型设置
    搬到全局，改了请求体和回包的形状，而它的派工单写着「只提交 backend/ 与 contracts/」，
    于是生成物没人提交，主干 `npm run verify` 在 `api:check` 那一关红了好几个提交，
    直到 CONTROL 跑前端全量才发现。这一条**只警告不拦**：schema 该谁提交要看分工，
    拦下来会把「正在分两步做」的人也挡住。

判断只看命令文本，不去读 git 状态：钩子要快，而且这两条都从命令里看得出来。
"""
from __future__ import annotations

import json
import re
import sys

# 改了这些，`schema.ts` 多半要重新生成
SHAPE_FILES = ("backend/app.py", "backend/response_models.py", "contracts/")
SCHEMA = "frontend/src/api/schema.ts"


def read_input() -> dict:
    try:
        return json.loads(sys.stdin.read() or "{}")
    except Exception:
        return {}


def command_of(payload: dict) -> str:
    tool = payload.get("tool_input") or payload.get("toolInput") or {}
    value = tool.get("command")
    return value if isinstance(value, str) else ""


def is_git_commit(command: str) -> bool:
    # `git commit` / `rtk git commit` / 前面挂了 cd 和 && 的那种都算
    return re.search(r"(^|[;&|]|\s)(rtk\s+)?git\s+commit\b", command) is not None


def deny(reason: str) -> None:
    print(reason, file=sys.stderr)
    sys.exit(2)  # 2 = 拦下这次调用，把 stderr 交回给模型


def warn(reason: str) -> None:
    print(reason, file=sys.stderr)
    sys.exit(0)


def main() -> None:
    command = command_of(read_input())
    if not command or not is_git_commit(command):
        sys.exit(0)

    # 一、限定路径：`--` 后面得有东西
    #    `git commit -m "..." -- a b`；`--amend` / `--no-verify` 这些带 `--` 的长旗标不算
    has_pathspec = re.search(r"\s--\s+\S", command) is not None
    if not has_pathspec:
        deny(
            "拦下了：`git commit` 必须限定路径。\n"
            "fe / be / CONTROL 共用同一个检出和暂存区，不限定路径会把别人正在改的文件一起提交。\n"
            "改成：git commit -m \"...\" -- <你这一单真正碰过的那几个路径>"
        )

    # 二、后端形状变了，提醒 schema.ts
    touches_shape = any(name in command for name in SHAPE_FILES)
    touches_schema = SCHEMA in command
    if touches_shape and not touches_schema:
        warn(
            "提醒（没有拦）：这一笔碰了后端接口形状，而 `frontend/src/api/schema.ts` 不在提交里。\n"
            "它是从后端 OpenAPI 生成的前端文件，形状变了就要重新生成，否则 `npm run api:check` 会红。\n"
            "如果这一单按分工不该由你提交它，请在交活时写明「schema.ts 由谁生成、谁提交」。"
        )
    sys.exit(0)


if __name__ == "__main__":
    main()
