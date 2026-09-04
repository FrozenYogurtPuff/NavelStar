# 功能底账批次 3

## 基线与范围

- 派工单基线：`2f8e166`
- 盘点时 HEAD：`6b08a74`（共享工作树已包含后续 change-list 后端提交；未 checkout、未切换分支）
- 盘点对象：
  - `09-02-roundcard-thinking-and-tools`（整个任务）
  - `08-25-change-list` 后端（波 1 / 波 2 / 波 3，以及父设计 §4.1 / §4.4 中属于后端的部分）
- 明确不盘：`08-25-change-list` 前端波 3；fe 正在同一工作树实现，整体记为“在做中，另行盘点”。本次未读取或评估 `08-25-change-list` 的前端文件；未修改、未提交任何 `frontend/` 文件。回合卡任务按派工单要求读取了其前端实现与测试作为盘点证据。

## 方式与口径

只读源码、产品路由/渲染入口和测试；没有运行测试。`implement.md` 的复选框不作证据。

- **已完成**：能指明真实产品调用点/路由/渲染，并能写出删掉实现后会变红的测试文件与行。
- **代码在但没守卫**：真实产品路径确实会执行到，但只有实现或测试没有钉住该行为；仅 export、仅自身单测直接调用、仅 CLI 调用的代码不进这一档，按“缺”。
- **缺**：没有真实产品调用点、产品路由/渲染，或验收所需的实现/路径不存在。

## 结论摘要表

| 范围 | 已完成 | 代码在但没守卫 | 缺 |
| --- | --- | --- | --- |
| `09-02-roundcard-thinking-and-tools` | 10 条核心验收 | 0 | 0 |
| `08-25-change-list` 后端波 1/2/3及父设计后端部分 | 6 条主交付已完成 | 1 条 | 0 |
| `08-25-change-list` 前端波 3 | — | — | 在做中，另行盘点 |

计数按验收/交付条目计，不按文件计。后端“6 条主交付”是：schema 与持久化、暂存时 `base_json`、两个 propose 工具及措辞（本单补上 `card.description` 的 `target.kind` 校验）、CRUD/状态流、variant group、agent 不改 `work.sqlite3`。另列的 1 条“代码在但没守卫”见下文。

## 逐条盘点

### A. `09-02-roundcard-thinking-and-tools`

**结论：已完成（10/10 核心验收均有真实守卫）。**

| 验收 | 实际产品路径 | 可删即红证据 |
| --- | --- | --- |
| 1. thinking/tool/text 交错顺序 | `GET /agent/threads/{id}` → `backend.collab._project_response` | `backend/tests/test_agent.py:68-88`，删除有序投影会使 `body["rounds"][0]["segments"]` 顺序断言变红。 |
| 2. 每个 thinking block 按约定成块 | `CollabThread` 的 RoundCard thinking toggle | `frontend/src/agent/CollabThread.test.tsx:291-305`，删除相邻 thinking 合并逻辑会使 toggle 数量/段数断言变红。此处仅作证据记录，未修改前端。 |
| 3. thinking 默认折叠 | RoundCard thinking toggle | `frontend/src/agent/CollabThread.test.tsx:314-329`，把默认 `open` 改为打开会使 `queryByText` 断言变红。 |
| 4. 活的 AG-UI reasoning 进入 buildRounds | AG-UI 流 → `buildRounds` | `frontend/src/agent/rounds.test.ts:134-146` 与 `:149-167`，删除 reasoning 分支会使思考段/原序断言变红。 |
| 5. 工具摘要不是 JSON | RoundCard tool 段 → `toolSummary` | `frontend/src/agent/CollabThread.test.tsx:334-338`、`frontend/src/agent/toolSummary.test.ts:100-124`，改回 `JSON.stringify(args)` 会使完整句式和字段名断言变红。 |
| 6. 未登记工具只显示工具名 | RoundCard 未登记工具分支 | `frontend/src/agent/CollabThread.test.tsx:340-356`，将 `null` 换成任何兜底文案会使 `round-tool` 整块文本相等断言变红；当前已注册的 `propose_text_change` / `propose_description_change` 正好落入此真实用例支路，按派工单要求仍算设计内已完成。 |
| 7. 坏 `messages_json` 仍显示轮次 | `load_thread` 降级投影 | `backend/tests/test_agent.py:190-207`（当前文件行号附近），删除降级返回会使 `assistantTextUnavailable`/空回答断言变红。 |
| 8. 坏历史不丢 `tool_call` 表工具 | `load_thread` 的表回落 | `backend/tests/test_agent.py:210-231`（当前文件行号附近），删除回落会使 3 条工具名与段流断言变红。 |
| 9. `assistantText`/`toolCalls` 从同一 segments 派生 | `load_thread` → API projection | `backend/tests/test_agent.py:95-146`，恢复从表或独立计算会使响应体自恒等式及 `stale_tool` 排除断言变红。 |
| 10. 新 thinking/tool 投影不泄漏 key | `GET /agent/threads/{id}` 完整响应体 | `backend/tests/test_no_content_leaks.py:169` 起的 `test_thread_read_with_thinking_and_tool_segments_carries_no_key`，在投影任一新增段中塞入 key 会使整响应哨兵串断言变红。 |

补充核对：`rounds.ts:146-160` 按 content 原序产段并跨 assistant 消息累加；`toolSummary.ts:27-50` 逐个工具写死句式，未登记分支返回 `null`；`CollabThread.test.tsx:368-380` 另有三类段 DOM 原序守卫。前端只读核对，未触碰。

### B. `08-25-change-list` 后端

**结论：核心后端交付已完成；另有 1 条“代码在但没守卫”。**

| 交付/验收 | 实际产品路径 | 可删即红证据 |
| --- | --- | --- |
| `collab.sqlite3` 的 `change_set` / `change_item` schema | agent propose → `change_set.append_item`，以及 `/change-sets*` 路由 | `backend/change_set.py:28-54`；`backend/tests/test_change_set.py:106-116` 通过真实 `TestClient` 访问路由并读取条目，删除 schema/路由实现会红。 |
| `base_json` 在暂存时捕获 | agent 的两个 propose wrapper → `append_item` | `backend/tests/test_change_set.py:45-55`，提议后修改 `work.sqlite3` 再读条目，删除暂存快照或改成采纳时计算会红。 |
| 两个文本 propose 工具只追加、不改作品，且返回“已记入清单第 N 条” | `backend/agent.py` 注册名 → `backend/agent_tools.py` → `append_item` | `backend/tests/test_agent.py:300-401` 钉注册名/真实 deps 调用；`backend/tests/test_change_set.py:27-42` 钉 revision、作品内容、两条中文文案。删除只追加边界或改成“已修改”会红。`card.description` 的 `target.kind` 校验由本单补强，`test_card_description_rejects_unknown_kind_without_reading_relations` 与 `test_card_description_rejects_missing_kind_as_model_input_error` 钉未知/缺失 kind 不得误查 relations、不得落清单。 |
| CRUD 与五态状态流 | `/change-items/*` PATCH/GET 与 `change_set.update_status` | `backend/tests/test_change_set.py:58-80`、`:106-116`，采纳/拒绝/查询及同组状态可删即红。 |
| variant group 跨 change set 且按 target 分组 | agent 多轮 propose / `append_item` → `_group` | `backend/tests/test_change_set.py:58-76`、`:92-103`，删除 thread/kind/target 派生或改为 set_id 分组会红。 |
| payload 作者编辑标记 | `/change-items/{id}/payload` → `update_payload` | `backend/tests/test_change_set.py:82-90`，payload 编辑变 True、状态改动保持 False；删除标记会红。 |
| 采纳同组其余 pending 变为 `superseded` | `update_status(..., "adopted")` | `backend/tests/test_change_set.py:58-80`，删除 supersede 更新会红。 |
| agent 不写 `work.sqlite3` | agent 注册包装器 → propose 工具 | `backend/tests/test_agent.py:346-352` 与 `backend/tests/test_change_set.py:27-42`，删除作品不变边界会红。 |
| 父设计 §4.4：内容写入与条目状态写入不做跨库事务 | 后端状态接口注释与前端 `session.*` 边界 | `backend/change_set.py:156-159` 有明确“不做跨库事务”注释；前端应用路径不在本批范围。 |

#### 代码在但没守卫（1 条）

1. **payload 未变化时的作者标记没有守卫**：`backend/change_set.py:204-210` 无条件执行 `edited_by_author=1`。真实产品入口是 `PATCH /change-items/{item_id}/payload`（`backend/app.py:597-605`），但测试只覆盖 payload 确实变化时的 True，以及状态变化保持 False（`backend/tests/test_change_set.py:82-90`），没有覆盖“提交相同 payload 应保持 False”。因此不能把“仅在 payload_json 变化时标记”报为已完成；修法按裁决属于前端：作者没有改动时根本不发 PATCH，后端不引入 payload 语义比较。

#### 父设计 §4.3 与前端半边

父设计 §4.3 的“采纳时重新确认目标”（0 处、>1 处、原文已变、结构字段已变）属于前端逐项采纳路径；本批明确不盘前端，不把后端没有批量 apply 端点误报为后端缺陷。前端 change-list 波 3 统一记录：**在做中，另行盘点**。

## 最要紧的三条

1. **变更清单前端闭环仍未入本账**：后端已能暂存、列出、改状态，但作者逐项预览、编辑、再要一版、重新确认目标并通过 `session.* → writeQueue` 采纳的实际 UI/写链，按派工单明确留给 fe，必须另行盘点，不能把后端已完成误读成整项完成。
2. **`base_json` 是后端安全支点且当前已被真实守卫**：`backend/change_set.py:121-147` 在 append 时捕获；`backend/tests/test_change_set.py:45-55` 先提议、后改作品再读快照，证明不能在采纳时现算，否则会红。
3. **payload 作者标记仍有真实语义缺口**：`backend/change_set.py:204-210` 无条件标记作者已改；同 payload 的重复提交没有产品测试守住。修法按裁决属于前端：作者无改动时不发 PATCH；后端不引入 payload 语义比较。

## 旧账改判

- 批 1/批 2 曾将“应用/导入前自动快照真实接线”记为“缺”。本批重新核对：`5cffb2a` 增加 `POST /history` 按 source 分流，`2f8e166` 修复 session label 校验；`backend/app.py:548-558` 现在确实调用 `before_apply` / `before_import` / `before_restore`。但全仓仍没有导入产品入口，故：
  - `before_apply`：从“缺”改判为**代码在但没守卫**（通用端点与测试可触发，但没有真实应用变更集的产品调用点）；
  - `before_import`：仍按收紧口径记**缺**（只有通用端点/测试，无导入产品入口）；
  - `before_restore`：真实还原路由存在，改判为**已完成**，证据是 `backend/tests/test_history.py` 的 restore 前快照测试及 `history.py` 的调用链。
- 两个 propose 工具此前未单列；`644b9a4` 在 `backend/agent.py` 注册精确名称 `propose_text_change` / `propose_description_change`，并有 `backend/tests/test_agent.py:300-302` 的字符串钉死，现按**已完成**计入 change-list 后端。

## 盘点限制

- 未运行测试（派工单要求只读盘点）。
- 未修改任何实现文件、测试文件或 `frontend/` 文件。
- 本次唯一预期交付文件是本报告本身。

## 本单补记：历史来源与 change-set 状态 CHECK

本单将历史来源与 change-set 状态的运行时清单收编为唯一类型来源，并保留数据库 CHECK 作为绕过应用层时的最后边界；老 `history/index.sqlite3`、`change_set`、`change_item` 通过幂等 SQLite 重建迁移，逐字段搬迁真实旧行。`test_old_history_index_migrates_without_losing_real_rows` 与 `test_old_change_tables_migrate_without_losing_rows` 覆盖旧形态保行和新 CHECK。四条判据的变异结果分别为：遗漏动态 CHECK 红、删除迁移红、删除旧行搬迁红；history 与 change-set 各共同新增一个来源/状态时全绿。该条目原先属于“代码在但没守卫”（来源/状态 CHECK 烤进旧包且无老包迁移守卫），本单已处理为已完成。甲裁决是 CHECK 保留，理由是数据库层对绕过 Python 入口仍有独立边界价值；乙裁决是重建表并在事务中逐字段搬迁老行，理由是 SQLite 不能原地修改 CHECK 且作者历史/清单记录不得丢失。
## 后续修补：来源分流与 change_set 父表保行

本单复验发现并处理两处独立问题：第一，新增 `HistorySource` 若未同步显式服务端分流，会在 `POST /history` 的旧 `assert` 路径 500；现改为正向 `SERVER_LABEL_SOURCES` 与明确 422 fallback。第二，change-set 迁移若漏搬 `change_set` 父表，子 item 仍可能因迁移期间关闭外键而存活为孤儿，面板的 `list_change_sets` 会返回空，故补上父表逐字段保行断言。前者此前为“代码在但没守卫”的来源分流缺口，后者为“迁移会丢数据”缺口，本单均处理。

## 后续补强：来源可用性与双表迁移守卫

本单再次发现，`SERVER_LABEL_SOURCES` 的显式分类与未知来源 422 fallback 是两道独立闸门；仅保留其中一道时，新增来源可能对带/不带 label 都返回 422，虽然不再 5xx，却没有任何可用请求。新增 `test_every_runtime_source_can_actually_create_a_version`，不引用分类表，要求每个运行时来源至少一种 body 真正返回 2xx。另在 `test_old_change_tables_migrate_without_losing_rows` 中比较迁移前后的完整 `change_set` 父行与 `change_item` 子行；父表搬迁删除变异由 `assert migrated_sets == before_set` 变红，子表搬迁删除仍由 `assert migrated == first` 变红。该条目原为“守卫只挡住两道闸门里的一道”与“迁移会丢数据”，本单均处理。
