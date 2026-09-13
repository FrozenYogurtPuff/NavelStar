# 执行清单：对话式协作与工具面

父地图：[`08-25-the-agent-proposes/implement.md`](../08-25-the-agent-proposes/implement.md)
**行号在合并 `main` 之后必须重核。**

## 波 1 · `tap-be-w1-projection-tools`（Pi 实现 / Claude 评审）

只准动：`backend/projection.py`、`backend/agent_tools.py`、`backend/tests/test_projection.py`、`backend/tests/test_agent_tools.py`、`contracts/projection-golden.json`

- [ ] `projection.py`：时间轴先序摊平 → `rank(time_node_id) -> int`；「初始」（`None`）早于一切具名时间点
- [ ] `project(card, time_id) -> not-yet | ended | active{text, as_of}`；闭区间；孤儿快照忽略不报错
- [ ] **区间收窄的版本失效**：落在 `existsFrom`/`existsUntil` 之外的快照不参与计算（citp 需求四；**是算出来的，后端没有 `disabled` 字段**）
- [ ] `contracts/projection-golden.json`：用例表由 Coordinator 在任务书里给定，实现方只负责让它通过，**不许自行增删用例语义**
- [ ] `backend/tests/test_projection.py` 逐条断言
- [ ] 批 1 的 5 个工具**先写成纯函数**（不挂 agent）：`搜正文` / `读一章(支持段落区间)` / `读设定卡` / `读计划节点(带「尚未在正文中发生」标注)` / `读资料卡`
- [ ] 每个工具的返回结构里有「此刻是哪个时间点」这一项，无例外
- [ ] 查不到 → 明确的「查不到」返回，**不返回近似项**

验证：`cd backend && python -m pytest && ruff check . && mypy .`

## 波 2 · `tap-be-w2-agent-loop`（Pi 实现 / Claude 评审）

只准动：`backend/agent.py`（新）、`backend/collab.py`（新）、`backend/app.py`（只加路由）、`backend/tests/test_agent.py`、`backend/requirements.txt` / `pyproject.toml`

- [ ] 依赖加 `pydantic-ai-slim[openai,ag-ui]`（实测 2.34.0 可用）
- [ ] `collab.sqlite3`：thread / round / context_snapshot / tool_call 四张表 + 迁移
- [ ] `POST /agent/chat` → `AGUIAdapter.dispatch_request(request, agent=..., message_history=<从包里读>, deps=<焦点+此刻>, on_complete=<落库>)`
- [ ] **历史由服务端从包里给**，不信客户端送来的
- [ ] `manage_system_prompt='server'` 保持默认
- [ ] `on_complete` 写：本轮新增消息（`new_messages()`）、开场上下文清单文本、每次工具调用与返回
- [ ] 模型来自作者自备的 OpenAI 兼容服务；未配置时端点返回明确的「未配置」而不是 500
- [ ] 挂上批 1 的 5 个工具

## 波 2 · `tap-fe-w2-chat`（Claude 实现 / Pi 评审）

只准动：`frontend/src/agent/`（新目录）、`frontend/src/variants/VariantAWrite.tsx`（只改 MarginPanel 的脉络 tab）、`frontend/package.json`

- [ ] **第一件事：端到端版本对接**。Python `ag-ui-protocol 0.1.20` ↔ npm `@ag-ui/client ^0.0.58`。**跑不通立刻 `ask` 上浮**，不要自己换方案
- [ ] `@assistant-ui/react` + `@assistant-ui/react-ag-ui`
- [ ] MarginPanel 的「协作脉络」tab 换成真对话；顶部常驻「本条脉络钉在：<焦点>」
- [ ] 每一轮可展开：上下文清单 + 工具调用列表
- [ ] 发起一轮前先 `session.flush…`（wtw 的 `flush()`），再发请求
- [ ] 未配置模型：对话区停用并说明，不是空白也不是报错
- [ ] **断网启动，DevTools network 里除本机后端外零请求**（`assistant-cloud` 在依赖树里，必须实测并留截图）
- [ ] 视觉与现有页边协作同一套（`#f7f4ef` / `#d8cfc4` 那一套），不要把 assistant-ui 的默认主题原样带进来

验证：`cd frontend && npm run verify`

## 波 4（**延后到作者 review 之后，不是取消**）

- [ ] 批 4 两个工具：`重算本轮上下文清单(焦点, 此刻)`、`按若干时间点取一张卡的多版本`
- [x] 回归剧本 10 条，记录工具调用序列，留档到 `research/`
      → `09-02-roundcard-thinking-and-tools/research/regression-10-thirteen-tools.md`（`99e5b7e`）。
      13 工具第一跑，10 条全 200，总调用 62 → 53（扩工具集那笔的可证伪代价没有兑现）。
      **留了一个缺口在案**：这 10 条是 8 工具时代写的，五个结构族提议工具一次都没被触发，
      它们至今没有任何真模型证据。要补得往剧本里加结构族的题，那是另一单。
