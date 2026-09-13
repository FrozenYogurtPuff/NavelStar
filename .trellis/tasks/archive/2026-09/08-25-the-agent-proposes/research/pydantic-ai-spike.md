# 实测：pydantic-ai 的消息历史归谁

2026-08-25 在 scratchpad 的干净 venv 里跑的，不是读文档得出的结论。
装的是 `pydantic-ai-slim[openai,ag-ui]`，解析到 **2.34.0**（`ag-ui-protocol 0.1.20` / `openai 3.3.1` / `starlette 1.6.0`）。
驱动用 `TestModel`，不需要密钥、不发外网请求。

## 一、消息历史是我们的（这是硬承诺，已通过）

```python
r1 = agent.run_sync("沈砚现在什么状态？", deps={"now": "t3"})
blob = ModelMessagesTypeAdapter.dump_json(r1.all_messages())   # 2312 字节，纯 JSON 数组
restored = ModelMessagesTypeAdapter.validate_json(blob)
r2 = agent.run_sync("那再往前一刻呢？", message_history=restored, deps={"now": "t2"})
r3 = agent.run_sync("换个问题", message_history=restored[:1], deps={"now": "t1"})  # 截断后照样能跑
```

实际输出：

```
round1 messages: 4 ['ModelRequest', 'ModelResponse', 'ModelRequest', 'ModelResponse']
serialized bytes: 2312
is plain json: True
round2 total: 6  new only: 2
round3 total with trimmed history: 5
```

三条结论：

1. **序列化产物是普通 JSON 数组**，我们可以直接存进作品包，不需要它的任何存储设施。
2. `message_history=` 收的是我们给的列表，框架内部没有 session 概念。
3. **可以给一份被我们改过的历史**（截断、剔除、重写皆可）。这一条比第 1 条更要紧：讨论脉络将来要支持「从正文回去」和按轮回看，历史必须能被我们裁剪后再喂回去。

`result.new_messages()` 只给本轮新增的，落库时不用自己做差集。

## 二、AG-UI 在 2.x 换了位置

- `pydantic_ai.ag_ui` **不存在**（1.x 的路径）。现在是 **`pydantic_ai.ui.ag_ui.AGUIAdapter`**，装 `[ag-ui]` extra 后可用；`Agent` 上**没有** `to_ag_ui()`。
- 关键签名（这两条决定了后端形状）：

```python
AGUIAdapter.dispatch_request(
    request,                       # Starlette / FastAPI 的 Request——挂在现有 app 上即可，不用第三个进程
    agent=...,
    message_history=None,          # ← 历史由服务端从包里给，不必信客户端送来的
    deps=..., on_complete=None,    # ← on_complete 就是把本轮消息与工具调用写进包的钩子
    ...
)
```

- 因此「loop 放 Python」不引入新进程：一条 FastAPI 路由 + `AGUIAdapter.dispatch_request` 就是全部。
- `manage_system_prompt='server'` 是默认值，保持默认——系统提示词不能由前端决定。

## 三、版本对接是待验的一条

Python 侧协议版本 `0.1.20`（`DEFAULT_AG_UI_VERSION`），npm 侧 `@assistant-ui/react-ag-ui@0.0.56` 依赖 `@ag-ui/client@^0.0.58`。
两个版本号不同源，**必须在第一波用真实端到端跑通一次**，不能靠读版本号推断。
跑不通的退路：assistant-ui 支持自定义 runtime，我们自己出一条 SSE，代价是失去 AG-UI 的现成事件语义。

## 四、顺带记下的依赖事实

`@assistant-ui/react@0.15.16` 拖进 `radix-ui` / `zustand` / `zod` / `assistant-cloud` / `assistant-stream` 等一串依赖。
本项目 `frontend/package.json` 现在的运行时依赖只有 `react` 与 `react-dom` 两个。
`assistant-cloud` 在依赖树里这件事本身要求一条验收：**断网打开应用，除本机后端外不得有任何请求**（`08-14` PRD:「应用不建设使用遥测或自动崩溃上报」）。
