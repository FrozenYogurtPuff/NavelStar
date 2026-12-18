"""录一轮真实的 AG-UI 事件顺序（单子 be-ai-decide 第一步；探针，不入库）。

真 app（`create_app`）跑在 uvicorn 上（本进程起一个线程、空闲端口），运行文件夹、HOME、设置一律在临时目录；模型换成照稿子出的
`FunctionModel`（产品的工具照常执行）。

- 模型第 1 次：先说一句话，再调 `offer_directions`（参数分两段流出来）；第 2 次：收尾一句话。
- 工具执行那一刻（`AgentDeps.call` 被调到，工具函数体里）记一笔，然后**在工具里等**：每 50ms 读一次库里那一条待定提议的状态，
  等它变了才往下走（模拟「工具等前端采纳」），最多 10 秒。
- 客户端线程按行读 SSE，每个事件到手记一笔（同一个单调时钟）。读到 `TOOL_CALL_END` 那一刻，另开一个请求
  `PATCH /change-items/{id}/status` 把那一条记成 rejected（模拟前端动手、写完记账），并且同时 `GET /work` 量后端还应不应答。
- 打印全部事件的到达时刻、工具开始 / 看到状态变了 / 返回的时刻、两个旁路请求的发出 / 回来时刻。

用法：python3 record_events.py <输出 json>
"""
from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

T0 = time.monotonic()
LOG: list[tuple[float, str, str]] = []
LOCK = threading.Lock()


def log(who: str, what: str) -> None:
    with LOCK:
        LOG.append((round((time.monotonic() - T0) * 1000, 1), who, what))


def main() -> None:
    out = Path(sys.argv[1])
    root = Path(tempfile.mkdtemp(prefix="nsr-ai-decide-rec-"))
    for name in ("home", "run", "config", "builtin"):
        (root / name).mkdir()
    os.environ.update({
        "HOME": str(root / "home"),
        "NAVELSTAR_HOME": str(root / "run"),
        "NAVELSTAR_CONFIG_HOME": str(root / "config"),
        "NAVELSTAR_BUILTIN_SKILLS": str(root / "builtin"),
    })
    # 环境先摆好再 import 产品代码。
    import httpx
    import uvicorn
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    import backend.agent as agent_module
    from backend.app import create_app
    from backend.change_set import _open as open_collab
    from backend.change_set import append_item
    from backend.storage import seed_package

    package = root / "书.navelstar"
    seed_package(package)
    thread = "chapter:c3"
    pending = append_item(
        package, thread_id=thread, round_id="r-before", kind="text.replace",
        target={"chapter_id": "c3", "anchor": "浆色也对不上"}, payload={"text": "浆色怎么也仿不出来"},
        rationale="录事件用", base={"text": "浆色也对不上"},
    )
    pending_id = str(pending["id"])

    calls = 0

    async def stream(_messages, _info):
        nonlocal calls
        calls += 1
        if calls == 1:
            yield "我先给两个方向。"
            args = json.dumps({"directions": [{"id": "d1", "title": "收在动作上", "note": ""},
                                              {"id": "d2", "title": "保留心理", "note": ""}]}, ensure_ascii=False)
            cut = len(args) // 2
            yield {0: DeltaToolCall(name="offer_directions", json_args=args[:cut], tool_call_id="call-probe-1")}
            yield {0: DeltaToolCall(json_args=args[cut:])}
            return
        yield "挑一个吧。"

    agent_module.configured_model = lambda: FunctionModel(stream_function=stream)

    original_call = agent_module.AgentDeps.call

    def call(self, name, arguments, result):  # type: ignore[no-untyped-def]
        if name == "offer_directions":
            log("tool", f"开始执行（线程 {threading.current_thread().name}）")
            deadline = time.monotonic() + 10
            status = None
            while time.monotonic() < deadline:
                conn = open_collab(package)
                try:
                    status = conn.execute("SELECT status FROM change_item WHERE id=?", (pending_id,)).fetchone()[0]
                finally:
                    conn.close()
                if status != "pending":
                    break
                time.sleep(0.05)
            log("tool", f"等到的状态：{status}；返回")
        return original_call(self, name, arguments, result)

    agent_module.AgentDeps.call = call  # type: ignore[method-assign]

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(create_app(str(package)), host="127.0.0.1", port=port, log_level="warning"))
    serving = threading.Thread(target=server.run, name="uvicorn", daemon=True)
    serving.start()
    base = f"http://127.0.0.1:{port}"
    for _ in range(200):
        try:
            httpx.get(f"{base}/work", timeout=1)
            break
        except httpx.HTTPError:
            time.sleep(0.05)

    side: list[threading.Thread] = []

    def act() -> None:
        log("前端", "发 PATCH status=rejected（模拟动手、记账）")
        response = httpx.patch(f"{base}/change-items/{pending_id}/status", json={"status": "rejected"}, timeout=10)
        log("前端", f"PATCH 回来 {response.status_code}")

    def ping() -> None:
        log("旁路", "发 GET /work（后端还应答吗）")
        response = httpx.get(f"{base}/work", timeout=10)
        log("旁路", f"GET /work 回来 {response.status_code}")

    body = {
        "threadId": thread, "runId": "rec-1", "tools": [], "context": [],
        "messages": [{"id": "u1", "role": "user", "content": "这一段写得克制一点"}],
        "forwardedProps": {"contextText": "录事件"},
    }
    headers = {"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}),
               "Accept": "text/event-stream", "Content-Type": "application/json"}
    log("客户端", "POST /agent/chat")
    with httpx.Client(timeout=30) as client, client.stream("POST", f"{base}/agent/chat", json=body, headers=headers) as response:
        for line in response.iter_lines():
            if not line.startswith("data: "):
                continue
            event = json.loads(line[6:])
            kind = event.get("type")
            detail = ""
            if kind in ("TOOL_CALL_START",):
                detail = f" {event.get('toolCallName')} {event.get('toolCallId')}"
            elif kind == "TOOL_CALL_ARGS":
                detail = f" +{len(event.get('delta', ''))} 字"
            elif kind == "TOOL_CALL_RESULT":
                detail = f" {str(event.get('content'))[:40]}"
            elif kind == "TEXT_MESSAGE_CONTENT":
                detail = f" {event.get('delta')!r}"
            log("SSE", f"{kind}{detail}")
            if kind == "TOOL_CALL_END":
                for target in (act, ping):
                    worker = threading.Thread(target=target)
                    worker.start()
                    side.append(worker)
    for worker in side:
        worker.join()
    server.should_exit = True
    serving.join(timeout=5)
    lines = [f"{at:>8.1f} ms  {who:<4}  {what}" for at, who, what in sorted(LOG)]
    print("\n".join(lines))
    out.write_text(json.dumps([{"ms": at, "who": who, "what": what} for at, who, what in sorted(LOG)], ensure_ascii=False, indent=1),
                   encoding="utf-8")


if __name__ == "__main__":
    main()
