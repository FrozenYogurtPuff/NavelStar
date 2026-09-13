# 让 agent 提议、作者决定

范围合同：[`08-14-first-version-scope/prd.md`](../08-14-first-version-scope/prd.md)（本轮推翻并回写其中若干条，见下）
读那一半的既有结论：[`08-21-agent-context-retrieval/prd.md`](../08-21-agent-context-retrieval/prd.md)（**站在它上面，不重新推导**）
前置的两棵树：`cards-into-the-package`（citp）、`wire-the-writes`（wtw）——**两者都合入 `main` 之后才开工**

## Goal

把页边协作从「一次性问答 + 一段候选正文」变成一个**能调工具的对话式协作**，并且把 agent 的所有改动收进一份**变更清单**：作者预览、挑拣、可手改、可重出，确认之后才落到作品上。同时给作品加一套**全局历史版本**，让作者敢让 agent 动手。

三件事各自可独立验收，因此拆成三个 child：

| child | 交付 |
| --- | --- |
| [`08-25-agent-conversation-tools`](../08-25-agent-conversation-tools/prd.md) | 对话式协作与工具面（含投影下沉到后端） |
| [`08-25-change-list`](../08-25-change-list/prd.md) | 变更清单：暂存、预览、逐项采纳、重新确认目标 |
| [`08-25-history-versions`](../08-25-history-versions/prd.md) | 全局历史版本：手动 / 自动保存、切换、完整撤销 |
| [`08-30-project-settings`](../08-30-project-settings/prd.md) | 项目设置模态框与模型配置（2026-08-30 追加，**不占波 1–4 编号**） |

## 一句话的产品判断（本轮的立足点）

**推翻的是「agent 不能提议改动」，不是「作者不再是决定者」。**
以前 agent 只能写字给作者、由作者自己写回；现在 agent 可以把改动整理成清单，但清单里的每一条都要作者点头才生效。决定权没有转移，只是作者不必再当誊写员。

---

## 用户已拍板的部分（不重开讨论）

### 对话与工具

- 后端 **`pydantic-ai-slim`**；前端 **`assistant-ui` + `@assistant-ui/react-ag-ui`**。
- **loop 放在 Python，和数据待在一起。** 权威状态与全部不变量都在后端（级联钩子、「初始描述永远不动」、投影语义、wtw 正在建的写入路径）。放 TS 里要么加第三个进程，要么把不变量复制一份，而「同一份世界有两种说法」正是这个项目一直在防的事。
- **硬前提，已验：讨论脉络必须由我们自己持久化进作品包。** 实测记录见 [`research/pydantic-ai-spike.md`](research/pydantic-ai-spike.md)——消息历史是纯 JSON、可存可裁剪可喂回，框架内部没有 session。**通过。**
- **工具面从窄开始，分批放。** 一次把「选区计算 / 计划节点 / 设定卡与版本 / 时间节点」全暴露等于把整个应用交给模型，模型表现会掉。

### 变更清单

- agent 的写工具**不写，只暂存**。
- **逐项采纳** —— 提 8 条可以只要 6 条。
- **可直接手动修改** —— 不能只能靠追问模型来调某一项（`08-14` PRD:267 已写「作者可以在采纳前编辑候选」，只能追问是退步）。
- **可评价并重新生成** —— 对上 `08-14` PRD:269「同一处可以再要一版，逐次比较后选择一版采纳」。
- **预览按改动类型分开**：文本类复用现成的 `VersionDiff.tsx` + `diff.ts`（字符级 diff，几乎免费）；结构类只给一句话描述 + 跳到目标的链接。
- **不做结构类的「假树预览」。**
- **应用时重新确认目标**，且这条规则**要覆盖结构化改动**，不只是正文。

### 历史版本

- 名字就叫 **「历史版本」**。
- 范围：正文修改、计划节点、时间节点、设定、资料，全部包含。
- **协作记录保留，不随还原回退**（它是判断依据，不是产物）。
- 手动保存 + 自动保存；可切换、可完整撤销。

---

## Requirements

### 一、对话式协作

- 页边协作从「一次提交 → 一段候选」变成**一条能来回的对话**，agent 在其中可以调工具读作品、可以提议改动。
- **焦点始终钉住可见**：对话面任何时候都说得出这条脉络钉在哪个位置 / 哪个对象上。不同焦点的讨论不混在一起（`08-14` PRD:260）。
- **每一轮的上下文清单挂在那一轮上，可回看**（`08-14` PRD:243）。开场清单仍然**事前可见、可剔除**；agent 在会话中额外取用的一切**逐条记录在那一轮上**，作者事后能看到「它还自己去看了什么」。
- 讨论脉络、每轮的上下文清单与工具调用记录**存进作品包**，重开作品后仍可查看、可继续。
- **无模型时不挡写作**：未配置或模型不可用时，对话面明确说明并停用，写作、历史版本、导入导出、已存在的变更清单照常（`08-14` PRD:「未配置模型……仍然可用」）。

### 二、工具面

- 工具**分批**放开，每批之间有一道「模型表现有没有退化」的检查（见 design 第 3 节的批次与判据）。
- **每个读工具都必须按当前故事时间投影后返回**，并对「此刻尚未出现 / 已不成立」明确标注。这是 `08-21` PRD 的硬前提：**投影是 agent 版的前置条件，不是它的替代品**。
- 工具读到的世界与作者屏幕上的世界必须是同一个：发起一轮协作前，先把还等在防抖里的写入落盘。
- 写工具一律**只暂存**，不落地。

### 三、变更清单

- 一轮对话产出一份变更清单，**每条独立可采纳 / 可拒绝 / 可手改 / 可要下一版**。
- 预览分两类：
  - **文本类**（卡片描述、节点描述、正文）→ 字符级 diff，复用 `VersionDiff.tsx` + `diff.ts`。
  - **结构类**（建 / 删 / 移时间点、改存在区间、连关系）→ 一句话描述 + 跳到目标的链接。
- **采纳时重新确认目标**：原文已变、目标不止一处、或已经找不到时，必须明确告诉作者，**不得覆盖后来的正文，也不得静默改掉作者后来改过的结构**。
- 应用**走和 citp / wtw 同一条写入路径**——同一批变更函数、同一批后端接口，不另开。
- 变更清单**存进作品包**，重开后仍在；未采纳的条目不会自己消失。

### 四、历史版本

- 一份历史版本 = **作品全部权威内容在某一编辑时刻的样子**（正文、结构、节拍、计划、时间轴、设定与关系、资料）。
- **手动保存**：作者随时存一份并起名。
- **自动保存**：按事件，不按定时（时机与理由见 design 第 5 节）。
- **切换**：可看列表、可看某一版与当前的差别概要、可还原。
- **完整撤销**：还原本身可以再撤销回来——还原之前必然先存一份。
- **协作记录与历史版本索引本身不随还原回退。**
- `derived/` 不进历史版本（它本来就能重建）。

---

## Acceptance Criteria

### 对话与工具

- [x] 在正文里选一段发起协作，得到的是一条**能继续说下去**的对话，不是一次性回答。（2026-09-13 核过勾上：`backend/tests/test_e2e_agent.py::test_three_round_history_survives_reopen_and_reaches_fourth_model`，直接断言三轮连续对话与第四轮续接，出处 `backend/tests/test_e2e_agent.py:143-174`。）
- [x] 关掉浏览器重开同一个包，那条脉络还在，能接着说。（同一真实 e2e 测试重建 app 后继续使用同一 thread，出处 `backend/tests/test_e2e_agent.py:143-174`。）
- [x] 对话面始终显示本条脉络钉住的焦点；换焦点是另一条脉络，不混。（证据：`.trellis/tasks/08-25-agent-conversation-tools/research/review-fe-chat.md:13-16`；真实请求比较 `x-agent-focus` 与 `x-agent-thread-id`，并以反向变异证明 focus 写死会红。）
- [x] 每一轮能展开看到：本轮的上下文清单 + agent 自己调过哪些工具、取到了什么。（2026-09-13 核过勾上：`backend/tests/test_agent.py::test_get_agent_thread_projects_rounds_without_changing_context_text`，直接断言 `backend/tests/test_agent.py:35-70`；该测试文件的真实变异红由有序流守卫证明。）
- [x] 问一张**此刻尚未出现**的卡，agent 拿到的是带标注的结果，不是剧透（把卡的存在区间改到更晚，同一个问题的答案随之改变）。（2026-09-13 核过勾上：`backend/tests/test_agent_tools.py::test_setting_card_projects_and_exposes_not_yet_context`，直接断言 `backend/tests/test_agent_tools.py:594-610`；该测试文件的真实变异红由当前时间投影守卫证明。）
- [x] 未配置模型时，对话面停用并说明，其余功能全部可用。（2026-09-13 核过勾上：对话 503 由 `backend/tests/test_agent.py::test_agent_chat_reports_unconfigured_model_without_500` 直接断言 `backend/tests/test_agent.py:332-343`；写作、历史版本、导入、导出由 `backend/tests/test_no_generation_model_writes.py:9-54` 与 `frontend/src/variants/no-model.test.tsx:141-212` 直接断言。）
- [x] 断网启动应用：除本机后端外**没有任何外发请求**。（2026-09-13 核过勾上：`frontend/e2e/no-outbound.spec.ts:27-80` 直接记录浏览器全部 request/websocket、先断言记录器下界，再断言外域集合为空；调度员已在 `6b0be12` 上跑过并以 Google 字体外发变异证实会红，来源提交 `58afade`。）

### 变更清单

- [x] 一轮对话提出 N 条改动，**一条都没有落到作品上**，直到作者逐条确认。（2026-09-13 核过勾上：`backend/tests/test_agent.py::test_registered_propose_tool_does_not_change_work`，直接断言 `backend/tests/test_agent.py:738-753`；该测试文件已有真实变异红。）
- [x] 提 8 条只采纳 6 条，另外 2 条不生效且仍留在清单里可回看。（证据：`08-25-change-list` 已于 `6bba396` 逐格勾选并记录直接出处。）
- [x] 文本类条目能就地编辑后再采纳，采纳的是编辑后的文字。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] 文本类条目的预览是**字符级 diff**（与设定卡版本对照用的是同一套 `diff.ts`）。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [ ] 结构类条目的预览是一句话 + 跳转链接，**没有**任何形式的假树。（按分诊单留空，当前仍在查。）
- [x] 对同一处「再要一版」，两版能逐次对照，只有被选中的那版生效。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] **正文类**：提议之后作者自己改了那段原文，再采纳 —— 明确告知「原文已变」，作者后来写的字**没有被覆盖**。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] **结构类**：提议之后作者自己改了那个节点 / 卡 / 时间点，再采纳 —— 同样明确告知，**没有静默覆盖**。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] 目标已被删除时采纳 —— 明确告知「目标已经找不到」，不报错崩溃。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] 采纳后刷新页面，改动还在（走的是与手工编辑同一条写入路径）。（证据：同一 child `6bba396` 的对应条款与测试出处。）
- [x] 关掉浏览器重开，未采纳的清单还在。（证据：同一 child `6bba396` 的对应条款与测试出处。）

### 历史版本

- [x] 手动存一份并起名，列表里看得到。（证据：`08-25-history-versions` 的 `backend/tests/test_history.py::test_uncovered_history_routes_round_trip` 与 `frontend/src/history/HistoryPanel.test.tsx:145-171`。）
- [x] 应用一份变更清单之前，自动存了一份；还原之前，也自动存了一份。（证据：`backend/tests/test_history.py:133-144,193-200`；应用变更前的浏览器闭环见 `frontend/e2e/apply-change-set.spec.ts`。）
- [x] 还原到某一版：正文、计划、时间轴、设定、资料**全部**回到那一版。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_restore_returns_all_five_content_categories_to_snapshot`，直接断言 `backend/tests/test_history.py:217-245`；该测试文件变异红在 `backend/tests/test_history.py:60`。）
- [x] 还原之后**协作记录仍在**（讨论脉络、上下文清单、变更清单一条不少）。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_restore_preserves_collab_and_history_and_clears_derived`，直接断言 `backend/tests/test_history.py:271-284`；该测试文件变异红在 `backend/tests/test_history.py:60`。）
- [x] 还原之后**历史版本列表仍然完整**，且能再还原回还原前的状态（完整撤销）。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_restore_can_be_undone_by_restoring_before_restore_version`，直接断言 `backend/tests/test_history.py:248-268`；该测试文件变异红在 `backend/tests/test_history.py:60`。）
- [ ] 200 万字量级的包上，存一份不卡（实测口径见 [`research/snapshot-cost.md`](research/snapshot-cost.md)）。
- [x] 界面上「历史版本」与设定卡的「版本轴」**不会被并排误读**（防混规则见 design 第 6 节，逐条核对）。（证据：`08-25-history-versions/research/w4-fe-mutation-log.md:11-19,39-76` 的五条防混变异记录。）
- [x] 删掉 `derived/` 后打开包，历史版本功能不受影响。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_history_survives_removing_derived_directory`，直接断言 `backend/tests/test_history.py:287-292`；该测试文件变异红在 `backend/tests/test_history.py:60`。）

### 收尾

- [ ] `cd frontend && npm run verify` 全绿；`backend/` 验证四步全绿。
- [ ] 浏览器回归：样例包（`python3 -m backend.seed --sample`）+ 空包 + 压力包（`--stress`）各走一遍。
- [x] `.trellis/spec/` 记录本轮学到的东西。（2026-09-13 核过勾上：写进 `.trellis/spec/backend/quality-guidelines.md` 与 `.trellis/spec/frontend/quality-guidelines.md` 的 Testing Requirements，提交本提交；文档条款，无代码可变异。）

---

## 要回写的 PRD（措辞本轮产出，**六处已于 2026-08-25 全部批准**）

**回写由 CONTROL 在主 checkout 执行**——那些文件不在本分支上。措辞正文见 [`design.md` 第 7 节](design.md)，按已批准的原文回写，不重新润色。

| # | 目标 | 动作 |
| --- | --- | --- |
| 7.1 | `08-14` PRD:280「分析……不修改正文，不改计划，不改设定卡」 | **推翻**并加注 |
| 7.2 | `08-14` PRD:237「协作发生在创作现场……而不是一条与作品脱节的全书聊天」 | **不回写，加澄清注** |
| 7.3 | `08-14` PRD:242-243「实际送出的内容以作者确认后的清单为准」 | **修改**——「实际送出的内容」扩成「这一轮的全部取用」 |
| 7.4 | `08-14` PRD:264-270「候选」 | **添加**一句定义，候选＝变更清单里的文本类条目 |
| 7.5 | `08-14` PRD:371「整部作品某一时刻所有对象版本的总检查点」 | **删除**该条边界并加注 |
| 7.6 | `08-21-agent-context-retrieval`「为什么现在不做」 | **回写**触发条件 |

三条改稿时不许被磨掉的：

- **7.1 那句「推翻的是『协作不能提议改动』，不是『作者不再是决定者』」必须留在注里。** 这是本次方向调整最容易被后人误读的地方。
- **7.4 的定义方式是纯赚的**：候选一旦被定义成变更清单里的文本类条目，`08-14` PRD:266-270 那五条既有规则（采纳前可编辑、预览差异、可再要一版、采纳时重新确认目标、不得覆盖后来的正文）**一次性覆盖到结构化改动**，不必重新发明一套。
- **7.5 里的区分要保住**：删掉的是「总检查点」这条边界，同节的「需要作者先封存某一版才能继续写的仪式」**继续排除**——手动保存是可选的，不是继续写的前提。

## Out of Scope

- **多智能体 / agent 自动规划长任务**：一轮对话一份清单，作者在环。
- **agent 直接落地任何改动**：没有「自动应用」开关，本轮不留这个入口。
- **向量检索 / Embedding**：工具用现有的关键词检索。语义检索是另一件事（`08-14` PRD:293）。
- **保存冲突保护**：`08-14` PRD 2026-08-23 已判定为过度设计，wtw 也据此不做。「采纳时重新确认目标」与写入冲突是两件事，不要混。
- **历史版本的差异逐字视图**：列表 + 一句话概要 + 还原。整部作品的字级考古界面不做（`08-14` PRD:274「不提供面向全书的注解式版本考古界面」仍然成立）。
- **历史版本的分支 / 合并**：只有线性的「存 → 还原 → 还原也能撤销」。
- **卷纲 / 章纲**（`08-21-volume-chapter-outline` 另立任务）。
- **项目包的打开 / 切换 UI**（`docs/backlog/project-package-open-and-switch.md`）。
