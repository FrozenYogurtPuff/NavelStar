# AG-UI 端到端：通的（协调端实测，2026-08-28）

整棵树选型风险最大的那个未知：Python 侧 `ag-ui-protocol 0.1.20` 与 npm 侧 `@ag-ui/client ^0.0.58`
版本号不同源，规划时列为「必须真跑一次才能继续，跑不通就要自出一条 SSE——那改的是选型的一半」。

**跑了。通的。**

## 结果

```
响应: StreamingResponse status: 200
事件总数: 26
事件种类: RUN_STARTED / TOOL_CALL_START / TOOL_CALL_ARGS / TOOL_CALL_END / TOOL_CALL_RESULT
          / TEXT_MESSAGE_START / TEXT_MESSAGE_CONTENT / TEXT_MESSAGE_END / RUN_FINISHED
协作库建了吗: True
```

完整生命周期都在，**工具真的被调用了**（`TOOL_CALL_RESULT` 在），`collab.sqlite3` 也建了出来。
剩下的一半（JS 客户端能不能解析这些事件）由波 2 的前端那一格确认——但这些是 AG-UI 的标准事件名，风险已经很小。

## 不需要真实模型

`AGUIAdapter.dispatch_request(model=...)` 收 `Model` 对象也收字符串，所以
`patch.object(agent, "configured_model", lambda: TestModel())` 就能驱动整条路。
**这是为什么「等真实模型配置好再验」是不必要的等待。**

## 一个会让人误判「跑不通」的坑

ASGI 的 `receive` **第一次**返回 body、**之后必须挂住**（`await asyncio.sleep(3600)`）。
伪造 `http.disconnect` 会让 StreamingResponse 认为客户端走了，于是**只吐一个 `RUN_STARTED` 就停**——

我第一次就是这么跑的，拿到 `事件总数: 1`，差点判成「这条路今天跑不通」，
那会直接触发「自出一条 SSE」的退路，白改选型的一半。

**判据**：只看到 `RUN_STARTED` 就停，先怀疑自己的 receive，不要怀疑 AG-UI。

## 复现

`agui-probe.py`（本目录）。`PYTHONPATH=<仓库根> python3 agui-probe.py`。
