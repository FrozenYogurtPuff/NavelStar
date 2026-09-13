# Tap 侧功能底账 · 批次 1

- 评审基线：`87fd647`
- 评审方式：只读源码、测试与任务验收条目；`implement.md` 的复选框不作为证据。
- 结论分档：
  - **已完成**：代码存在，且能指出删除该功能会使测试在指定行变红。
  - **代码在但没守卫**：能看到实现，但没有足够直接、可删即红的测试证据。
  - **缺**：在当前基线未找到所需实现形态。
- 本批未修改任何实现文件；仅新增本底账文件。

## 一、`08-25-the-agent-proposes`（父任务）

### 对话与工具

| 条目 | 结论 | 代码与守卫证据 |
| --- | --- | --- |
| 焦点始终可见、无焦点时不伪造脉络 | **已完成** | `frontend/src/agent/CollabThread.test.tsx:151-166`：断言焦点标题、无焦点提示和输入框停用。删除焦点展示/停用分支会红。 |
| 对话按轮组织，思考/工具/正文按发生顺序呈现 | **已完成** | `frontend/src/agent/rounds.test.ts:115-148`、`:150-184`；`frontend/src/agent/CollabThread.test.tsx:246-344`。删除原序 segments 或 thinking 块会红。 |
| 工具摘要、原始 args/result 展开 | **已完成** | `frontend/src/agent/CollabThread.test.tsx:211-243`、`:296-313`；删除工具摘要接线或展开内容会红。 |
| reasoning 从 AG-UI 事件进入 assistant content | **已完成** | `frontend/src/agent/agUiReasoning.test.tsx:150-185`；删除 `reasoning` 转换/接线会红。 |
| 批 1 五个读工具的业务返回契约 | **已完成** | `backend/tests/test_agent_tools.py:33-161`；覆盖时间点、缺失、范围和各工具。删除对应工具行为会红。 |
| `projection.py` 与黄金用例、区间收窄/时间点版本选择 | **已完成** | `backend/tests/test_projection.py` 与 `frontend/src/model.test.ts`（任务文档明确要求两侧闭/开区间各红）。删除投影规则会红。 |
| 发起对话前 flush 待写入 | **已完成** | `frontend/src/agent/CollabThread.test.tsx:350-370`；删除 flush 或改变请求顺序会红。 |
| 断网时除本机后端外无外发请求 | **已完成** | `frontend/src/agent/offline.test.tsx:347-389`；测试会识别外部 URL，删除本机约束会红。 |
| 未配置/不可用模型停用且写作等功能不受影响 | **已完成** | `frontend/src/agent/CollabThread.test.tsx:389-479`；覆盖 `model_not_configured`、`model_unavailable` 和非模型 503。 |
| server-owned conversation history / 重开继续对话 | **代码在但没守卫** | `backend/agent.py:190-207`、`backend/tests/test_agent.py:25-230`、`frontend/src/agent/rounds.test.ts:200+` 可见读取/解析实现，但没有覆盖“真实发送三轮后关开同包仍能继续”的完整端到端删除即红证据。 |
| 每轮上下文清单、工具调用与返回持久化 | **代码在但没守卫** | `backend/collab.py`、`backend/agent.py` 及 `rounds.test.ts` 有局部证据；缺少保存后从真实 `collab.sqlite3` 重开并逐项比对的整链测试。 |
| 尚未出现的卡带标注、按 `asOf` 取版本 | **已完成** | `backend/tests/test_agent_tools.py` 的未来/时间点测试及 `frontend/src/contextList.test.ts:459-477`；删除存在区间过滤会红。 |
| 批 1 之后固定 10 条回归剧本并留档 | **缺** | 当前任务树中未找到该 10 条工具调用序列的回归留档；不能以单元测试替代该明确交付物。 |

### 变更清单

| 条目 | 结论 | 代码与守卫证据 |
| --- | --- | --- |
| 后端暂存、`base_json`、variant group、状态流转、作者编辑标记 | **已完成** | `backend/tests/test_change_set.py:27-104`：覆盖只追加、不改作品、暂存快照、同组 superseded、payload-only `edited_by_author`、跨 set 分组；删除对应实现会红。 |
| 最小变更清单 REST 端点/OpenAPI | **已完成** | `backend/tests/test_change_set.py:106+`、`backend/tests/test_contract.py:162+`、`frontend/src/api/schema.ts:203+`；删除路由/响应声明会红。 |
| 一轮 N 条均不落作品、逐条确认、部分采纳保留未采纳项 | **缺** | `frontend/src` 未找到变更清单 UI/确认流程；不能把后端 append API 当成作者确认流程。 |
| 文本条目就地编辑后采纳、字符级 diff | **缺** | 未找到 change-list 前端实现或对应测试；`frontend/src/diff.ts` 仅是通用 diff，不构成清单功能。 |
| 结构条目一句话+跳转、无假树 | **缺** | 未找到对应 UI/测试。 |
| “再要一版”对照、只采纳选中版本 | **缺** | 后端 variant 元数据存在，但未找到创建/展示/选择的前端流程守卫。 |
| 正文/结构目标变化或删除时的重新确认与不覆盖 | **代码在但没守卫** | `base_json` 和后端状态模型存在；没有真实采纳端点/写入链及正文/结构冲突的前端测试。 |
| 采纳后刷新、重开后未采纳清单仍在 | **缺** | 未找到变更清单前端读取/采纳页面和对应测试。 |

### 历史版本

| 条目 | 结论 | 代码与守卫证据 |
| --- | --- | --- |
| 手动保存、命名、列表与重开保留 | **已完成** | `backend/tests/test_history.py:29-42`、`frontend/src/history/HistoryPanel.test.tsx:137-171`；删除保存或列表行为会红。 |
| WAL-safe `VACUUM INTO` 快照 | **已完成** | `backend/tests/test_history.py:29-42`；删除 `VACUUM INTO` 或改文件复制会使 WAL 内容断言红。 |
| 还原前快照、协作/历史边界、derived 清理、还原可撤销 | **已完成** | `backend/tests/test_history.py:43-57`、`:116-230`；`frontend/src/history/HistoryPanel.test.tsx:185-241`、`frontend/src/history/versions.test.ts:180+`。 |
| 一天一次 session 兜底与自动保留策略 | **已完成** | `backend/tests/test_history.py:73-112`；删除日界限或 retention 逻辑会红。 |
| 应用变更前、导入前自动保存的真实调用接线 | **代码在但没守卫** | `backend/history.py:321-326` 有 `before_apply`/`before_import`，但当前 `backend/app.py` 可见写守卫只接 `ensure_session_snapshot`；未找到应用变更/导入入口的真实调用测试。 |
| 还原后前端刷新作品并替换 writeQueue confirmed 状态 | **代码在但没守卫** | `frontend/src/api/writeQueue.ts:155-175`、`:560-590` 和历史 API 说明该意图；未找到“后端断开后失败回滚到还原后内容”的完整集成测试。 |
| 200 万字性能口径 | **代码在但没守卫** | `research/snapshot-cost.md` 有实测记录，但当前底账不把研究文档当删除即红守卫；未找到性能测试行。 |
| 历史界面与设定卡版本轴防混 | **已完成** | `frontend/src/history/versions.test.ts:60-151`、`frontend/src/history/HistoryPanel.test.tsx:300-379`；删除防混文案/分组会红。 |

## 二、`08-25-agent-conversation-tools`

| 条目 | 结论 | 代码与守卫证据 |
| --- | --- | --- |
| 五个批 1 读工具均接入 agent，返回带此刻、缺失不猜 | **已完成** | `backend/tests/test_agent_tools.py:33-161`；各工具缺失/范围/此刻字段均有断言。 |
| 投影先序、版本选择、存在区间收窄 | **已完成** | `backend/tests/test_projection.py`、`frontend/src/model.test.ts` 与 `frontend/src/contextList.test.ts:459-477`。 |
| 工具读取与前端上下文一致 | **代码在但没守卫** | 后端 `projection.py`/工具和前端 context list 各自有测试，但没有跨层同一 fixture 的响应逐项一致性删除即红测试。 |
| 三轮以上真实对话、关闭重开继续 | **代码在但没守卫** | 有 `backend/tests/test_agent.py` 和 `frontend/src/agent/rounds.test.ts` 的局部测试，但没有该验收要求的完整持久化/重开链测试。 |
| 上下文清单按发送顺序绑定轮次 | **已完成** | `frontend/src/agent/rounds.test.ts:93-104`；删除位置配对会红。 |
| 工具调用/返回在轮卡中展开 | **已完成** | `frontend/src/agent/CollabThread.test.tsx:211-243`、`:296-313`；删除展开内容会红。 |
| 批 1 后 10 条固定回归剧本留档 | **缺** | 未找到固定 10 条调用序列留档。 |

## 三、`08-25-history-versions`

| 条目 | 结论 | 代码与守卫证据 |
 --- | --- | --- |
| 手动保存、命名、历史列表 | **已完成** | `backend/tests/test_history.py:29-42`、`frontend/src/history/HistoryPanel.test.tsx:137-171`。 |
| 四类自动保存来源的枚举/显示文案 | **已完成** | `frontend/src/history/versions.test.ts:118-139`；四种 source/title 删除会红。 |
| `VACUUM INTO` 与 WAL 内容 | **已完成** | `backend/tests/test_history.py:29-42`。 |
| 协作记录/历史索引不随还原回退，derived 清理 | **已完成** | `backend/tests/test_history.py:43-57`。 |
| 完整撤销：还原前先存、列表仍完整 | **已完成** | `backend/tests/test_history.py:43-57`、`:230+`；前端 `HistoryPanel.test.tsx:185-241` 还验证回执传递。 |
| 每日 session 兜底、自动 retention、手动永不清理 | **已完成** | `backend/tests/test_history.py:73-112`。 |
| 还原前自动保存真实接线（尤其应用/导入） | **代码在但没守卫** | `backend/history.py:321-326` 存在函数；`backend/app.py:326-344` 只直接显示 `ensure_session_snapshot` 写守卫，未找到应用/导入调用链测试。 |
| 还原后 writeQueue 已确认状态切换 | **代码在但没守卫** | `frontend/src/api/writeQueue.ts:155-175`、`:560-590` 有 reset/commit API 和说明，但缺少对应完整集成红测。 |
| 200 万字不卡 | **代码在但没守卫** | 只有研究实测记录，没有本批可删即红的性能测试。 |
| 删除 derived 后历史不受影响 | **已完成** | `backend/tests/test_history.py:43-57`。 |

## 四、`08-30-project-settings`

| 条目 | 结论 | 代码与守卫证据 |
 --- | --- | --- |
| 设置模态框、分类、模型面板 | **已完成** | `frontend/src/settings/SettingsModal.test.tsx:31-104`；删除 portal/分类/面板接线会红。 |
| Base URL/key、模型列表、手填模型、启用池 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:190-260`、`frontend/src/settings/AgentPicker.test.tsx:50-104`。 |
| 拉取失败可读且仍可手填 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:260-282` 及手填模型测试。 |
| 两层配置边界在面板上说明 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx` 的 storage-note 断言（当前任务 A1.1 改为不显示说明；解析测试仍在 `frontend/src/api/settings.test.ts`）。注意不能把“界面说明”与 A1 删除后的批准状态混淆。 |
| 作品模型/effort 选择、重开保留 | **已完成** | `frontend/src/settings/AgentPicker.test.tsx:50-154`、`frontend/src/settings/hotRefresh.test.tsx:88-190`；删除选择/持久化会红。 |
| key 不入作品包/历史快照，响应遮蔽 | **已完成** | `backend/tests/test_settings.py:19-58`、`frontend/src/settings/ModelPanel.test.tsx:70-188`；删除隔离/遮蔽会红。 |
| 空 key 不读取 `OPENAI_API_KEY` | **已完成** | `backend/tests/test_settings.py:61-73`。 |
| 未配置模型仍为 503 停用态，写作/历史不受影响 | **已完成** | `backend/tests/test_agent.py` 的未配置模型响应测试与 `frontend/src/agent/CollabThread.test.tsx:389-479`。 |
| 指定模型不在启用池时 `model_unavailable`，不静默替换 | **已完成** | `backend/tests/test_settings.py:76-87`、`frontend/src/settings/AgentPicker.test.tsx:72-104`。 |
| 非 reasoning_effort 的 400 不重试且只发一次 | **已完成** | `backend/tests/test_settings.py:88-184`，同时计数真实请求。 |
| effort 不支持时仅去参数重试一次并记忆 | **已完成** | `backend/tests/test_settings.py:105-184`。 |
| `x-agent-focus` / `x-agent-now-time-id` 与设置不改 revision | **代码在但没守卫** | 路由/设置实现存在；当前读取到的测试未形成“设置 PUT 后 revision 不变、headers 原样传递”的独立删除即红证据。 |

## 五、`09-01-settings-trim-and-hot-refresh`

| 条目 | 结论 | 代码与守卫证据 |
 --- | --- | --- |
| A1.1 删除 storageNote，但保留 configPath 解析 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:286-314` 与 `frontend/src/api/settings.test.ts:170-226`；重新渲染说明或删除解析字段会分别红。 |
| A1.2 删除 key 输入框说明，但保留换址警告 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:316-345`；删除 `OTHER_PROVIDER_KEY_NOTE` 或恢复说明会红。 |
| A1.3 成功提示自动消失、失败提示保留、拉取失败槽不变 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:430+`；分别覆盖成功/失败/failed 槽。 |
| A2 已配置圆点 placeholder、无状态标签、未配置空态 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:366-428`；删除 placeholder、把圆点放 value 或恢复标签会红。 |
| A2 不碰输入框保存发送 `apiKey: null` | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:383-401`；将 placeholder 当 value 发送会红。 |
| A2 圆点长度与真实 key 无关 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:402-416`。 |
| A2 换址提示出现时圆点仍在 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:337-345`。 |
| A3 无眼睛图标，`backend/settings.py:74` 未改 | **已完成** | `frontend/src/settings/ModelPanel.test.tsx:418-429`；源码 diff 对 `backend/settings.py:74` 为空。 |
| A4 同树热刷新，保存新模型后选择器立即出现 | **已完成** | `frontend/src/settings/hotRefresh.test.tsx:1-142`；测试基线是有记忆后端，退回两次独立 fetch 会红。 |
| A4 无轮询/定时器/focus 重读 | **已完成** | `frontend/src/settings/hotRefresh.test.tsx:145-220`。 |
| 安全约束回归 | **已完成** | `backend/tests/test_settings.py:61-73`、`frontend/src/settings/ModelPanel.test.tsx:70-188`。 |

## 六、总体结论

1. **已完成**的主要是：投影与批 1 读工具、对话轮卡的局部显示语义、历史快照底层与历史面板、模型设置安全边界、A1/A2/A3/A4 热刷新修复。
2. **代码在但没守卫**的主要是：真实对话持久化/重开整链、历史自动保存调用接线、还原后 writeQueue confirmed 状态、跨层工具/上下文一致性、性能口径，以及部分 agent header/revision 契约。
3. **缺**的主要是：父任务变更清单的前端作者确认/编辑/预览/采纳/冲突/重开流程，以及批 1 要求的固定 10 条工具调用回归留档。
4. 本报告没有把 `implement.md` 的未勾选复选框当成完成证据；每条“已完成”均给出了源码测试路径与行号，无法给出删除即红证据的条目已降档。
