#!/usr/bin/env python3
"""每一轮都把巡检的健康状况塞给 CONTROL 自己。装在 `UserPromptSubmit` 上。

**为什么要这个。** 巡检有两层：底下那个常驻探针（一直在写日志），和上面 CONTROL 用
`Monitor` 订阅那份日志的那条订阅。**订阅每 30 分钟到期一次，要手动续**，而 CONTROL
在忙的时候会忘——2026-09-20 到 09-21 之间漏了三次，其中一次还嘴上说「续上了」、手上没做，
于是十一个小时里两个 worker 交了活没人核。作者为此提了意见。

靠记性不管用，所以改成：**每一轮都在上下文里摆一行**，说清
 (1) 探针还活着没有，(2) 从上次看到现在，日志里积了几条没读过的事件。
这样就算订阅断了，事件也不会丢——下一轮一定看得见。

没有异常时**一个字都不输出**（同「巡检没变化就别叫醒 LLM」那条：安静才是常态）。
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

SCRATCH = Path(
    "/private/tmp/claude-501/-Volumes-YumePower-Projects-NavelStarReload/"
    "522e7809-2598-4d2c-a7b5-81c9e358253e/scratchpad"
)
LOG = SCRATCH / "patrol-v5.log"
SEEN = SCRATCH / ".patrol-seen"


def patrol_alive() -> bool:
    try:
        out = subprocess.run(
            ["pgrep", "-f", "patrol_v5.py"], capture_output=True, text=True, timeout=5
        )
        return out.returncode == 0 and out.stdout.strip() != ""
    except Exception:
        return False


CONTROL_SESSION = "522e7809-2598-4d2c-a7b5-81c9e358253e"


def is_control_session() -> bool:
    """只在 CONTROL 自己的会话里跑。钩子登记在项目的 `.claude/settings.json`，fe / be 也在这个检出里开会话，
    每一轮都会跑它、把已读指针往前推——09-27 fe 查出来：两条事件在 fe 那边被标成已读，CONTROL 这边就看不到了。
    钩子的 stdin 是一段 JSON，里面有 `session_id`；读不到就当不是（宁可少报一轮，别替别人吃掉事件）。"""
    import json

    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except (OSError, ValueError):
        return False
    return payload.get("session_id") == CONTROL_SESSION


def main() -> None:
    if not is_control_session():
        return
    if not LOG.exists():
        return
    try:
        lines = LOG.read_text(errors="replace").splitlines()
    except OSError:
        return

    try:
        seen = int(SEEN.read_text().strip()) if SEEN.exists() else len(lines)
    except (OSError, ValueError):
        seen = len(lines)

    fresh = lines[seen:] if seen <= len(lines) else lines[-5:]
    try:
        SEEN.write_text(str(len(lines)))
    except OSError:
        pass

    notes: list[str] = []
    if not patrol_alive():
        notes.append("巡检探针**没在跑**（pgrep patrol_v5.py 查不到）——重起它，否则事件不再写进日志。")
    if fresh:
        notes.append(f"日志里有 {len(fresh)} 条还没读过的巡检事件：")
        notes.extend("  " + line for line in fresh[-6:])
        if len(fresh) > 6:
            notes.append(f"  （只摆了最后 6 条，其余在 {LOG}）")

    if notes:
        print("<patrol-status>")
        print("\n".join(notes))
        print("这一行由 .claude/hooks/patrol-status.py 摆出来：Monitor 订阅会到期，这条不会。")
        print("</patrol-status>")


if __name__ == "__main__":
    main()
