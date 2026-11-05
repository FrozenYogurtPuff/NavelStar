"""全自动模式里作者点了「停止」（单子 order-be-auto-stop，EXP-BATCH5 单 23 · R3）：`POST /agent/threads/{thread_id}/auto-step/stop`。

前端掐断 `auto-step` 那一次请求，后端不会因为断开停下（uvicorn h11 的 `connection_lost` 只置 `disconnected`；`@app.middleware("http")` 走
BaseHTTPMiddleware，接口在任务里跑、中间不听断开）。所以前端另发这一条明说「这一次全自动停了」，后端记在进程里（按书 + `thread_id` + `runId`），
`run_auto_step` 在三处看它：一进来、模型回来以后写书之前、每写一条之前（接在 `adopt_items` 的 `still_open` 上）。

接口那一笔（STOP IFACE）：形状定死，停止还没接上（`stop` 什么都不记、马上回 `[]`）；整活接上。
"""
from __future__ import annotations

# 停下的那一步记成什么（`next.kind` 是 `author_stopped`）：给人看的那一句；拍了没做的那几条挪进 `dropped` 时的 `why`。合同 `contracts/auto-stop.json`。
STOPPED_KIND = "author_stopped"
STOPPED_REASON = "点了停止"
STOPPED_WHY = "点了停止，这一条没做"
# stop 等在跑的那一步收完最多等几秒：模型那一次能取消就取消，剩下的只有正在写的那一条，平常几十毫秒；等满了照已经写进书的那几条回。
STOP_WAIT_SECONDS = 60.0


async def stop(package: str, thread_id: str, run_id: str) -> list[str]:
    """记下这一次全自动停了；有一步正在后端跑的，等它收完，回它停下生效之前已经写进书的条目 id（按写的先后）。没有在跑的马上回 `[]`。"""
    return []
