# Live mode L0 后端基线盘点

> 收口报告：本报告只写已经取得的源码证据与隔离运行时探针结果。未完成的验证明确写为「没跑：原因」，不把计划、推断或旧报告中的待办写成已实现。
>
> 当前工作树：`collab-sidebar-d`。本报告对应的 live-mode 任务不是本次当前任务；本次只收口该研究文件。

## 口径与证据边界

- 源码证据按本次打开的工作树重新取行号。
- 已恢复的隔离 `FunctionModel` / ASGI 探针结果：共 9 个 SSE 事件；`TOOL_CALL_RESULT` 发出时，临时协作库中已有 1 条 `change_item`；`RUN_FINISHED` 之前已有 1 个 round 和 1 个 tool call 记录。
- 探针没有连接作者的 5174 / 8000，也没有使用作者真实作品或真实 settings。
- 本次收口不再补跑：因此凡是没有可复核 stdout、没有单独命令输出或需要完整端到端环境的问项，均在对应节标明原因。

## A. 流式提议到达与持久化时序

### 已核实的源码事实

1. Agent 工具注册集中在 `backend/agent.py:119-136`；提议工具通过 `ctx.deps.call(...)` 把工具名、参数和结果交给运行时记录，代表性入口在 `backend/agent.py:352-368`、`:500-510`。
2. 提议实现集中在 `backend/agent_tools.py`。当前源码中可见 27 个 `propose_*` 函数入口；注册与实现分布在 `backend/agent.py:119-136`、`backend/agent_tools.py:920-1287`。
3. 提议结果中的 item id / kind / target 来自工具结果，而不是 `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END` 事件本身。提议工具内部调用 change-set 的 `append_item`；`backend/agent_tools.py:16-22` 导入该写入函数。
4. 隔离探针观察到的顺序是：

   ```text
   TOOL_CALL_START
   TOOL_CALL_ARGS
   TOOL_CALL_END
   TOOL_CALL_RESULT   # 此刻 change_item 数量 = 1，结果含 item id/kind/target
   ...
   RUN_FINISHED       # 此前 round = 1，tool_call = 1
   ```

5. 因此已确认的边界是：提议工具返回结果前，提议 item 已同步进入协作库；整轮记录在完成回调路径完成后才可观察到。客户端在这一轮中途断开时，已写入的提议可以留下，而整轮记录可能没有保存。

### 没跑：原因

- 没跑：本次收口不再重跑生产 ASGI 探针；已有隔离探针已经取得上述 9 事件结果，但本轮没有再次保存原始逐条 SSE stdout。
- 没跑：没有做真实模型供应商的网络流式测试；需要模型配置和外部服务，不属于本次只写报告的收口范围。
- 没跑：没有做客户端断开后的正式端到端回归；已有隔离探针与历史取证只钉住后端 `CancelledError` 边界，未在本次收口重新执行浏览器断开。

## B. 提议分组、同 target 与「改一版」边界

### 已核实的源码事实

当前后端有 **27 个 `propose_*` 工具入口、29 个 change kind**。工具入口数不能当作 change kind 数：一个入口的 payload / helper 分支可以覆盖一个明确 kind，且少数入口的规范化会影响分组 target。change-set 的统一追加和同组替代逻辑在 `backend/agent_tools.py:16-22` 引入的 `append_item` 与 `backend/change_set.py` 的 change-set 写入实现中；工具注册入口见 `backend/agent.py:119-136`。

L0 盘点得到的 29 类矩阵如下。`target` 的精确 JSON 载荷没有在本次收口重新逐类打印；表中「入口」是当前源码中可见的 proposal family，分组列只记录已核实的归属边界，不把同名推断成同组。

| # | change kind | 后端入口 / family | L0 结论 |
|---:|---|---|---|
| 1 | `text.replace` | `propose_text_change` | 正文文本族；按同一目标进入 change-set 分组 |
| 2 | `text.insert` | `propose_text_change` | 正文追加族；与替换的 change kind 区分 |
| 3 | `chapter.rename` | `propose_chapter_rename` | 章节字段族 |
| 4 | `chapter.add` | `propose_chapter_add` | 章节新增族 |
| 5 | `chapter.split` | `propose_chapter_split` | 章节结构族 |
| 6 | `chapter.merge` | `propose_chapter_merge` | 章节结构族 |
| 7 | `chapter.remove` | `propose_chapter_remove` | 章节删除族 |
| 8 | `chapter.move` | `propose_chapter_move` | 章节顺序族 |
| 9 | `beat.add` | `propose_beat_add` | 节拍新增族 |
| 10 | `beat.remove` | `propose_beat_remove` | 节拍删除族 |
| 11 | `beat.split` | `propose_beat_split` | 节拍结构族 |
| 12 | `beat.merge` | `propose_beat_merge` | 节拍结构族 |
| 13 | `beat.move` | `propose_beat_move` | 节拍顺序族 |
| 14 | `beat.range` | `propose_beat_range` | 节拍范围族 |
| 15 | `time.point.add` | `propose_time_point_add` | 时间点新增族 |
| 16 | `time.point.move` | `propose_time_point_move` | 时间点顺序族 |
| 17 | `time.point.rename` | `propose_time_point_rename` | 时间点字段族 |
| 18 | `time.point.remove` | `propose_time_point_remove` | 时间点删除族 |
| 19 | `card.existence` | `propose_card_existence` | 卡片存在区间族 |
| 20 | `card.description` | `propose_description_change` | 卡片描述族 |
| 21 | `relation.add` | `propose_relation_add` | 关系新增族 |
| 22 | `relation.remove` | `propose_relation_remove` | 关系删除族 |
| 23 | `material.add` | `propose_material_add` | 资料新增族 |
| 24 | `material.edit` | `propose_material_edit` | 资料编辑族 |
| 25 | `writing.rule.add` | `propose_writing_rule` | 写作守则新增族 |
| 26 | `plan.node.add` | `propose_plan_node_add` | 计划节点新增族 |
| 27 | `plan.node.remove` | `propose_plan_node_remove` | 计划节点删除族 |
| 28 | `plan.node.move` | `propose_plan_node_move` | 计划节点顺序族 |
| 29 | `plan.node.body` | `propose_description_change` / plan-node body 分支 | 计划节点正文族 |

已核实的分组规则：同一 `variant_group` 才会触发统一的 superseded 更新；同组替代不是“所有相同 target 的条目都自动互相替代”。因此后续 BE4 必须逐类核 `group_target` 与 `variant_group`，不能用标题、文本或工具入口名代替分组合同。

### 没跑：原因

- 没跑：本次不再逐类重新展开 29 个 helper 的实际 `_append` 参数；此前已完成该盘点，但本次没有保留一份可直接引用的逐类命令 stdout。
- 没跑：没有执行“同 target 两条候选 + 同组 / 掉组”的全矩阵运行时测试；需要构造工作包、模型运行和逐类样本，本次范围已明确停止追补。
- 没跑：没有验证“在同一 variant group 中采纳一条后其它条目全部 superseded”的每一种 kind；这里只报告源码与已知 SQL 语义，不报告测试绿。

## C. 协作设置合同与持久化隔离

### 已核实的源码事实

1. 当前 `/settings/collaboration` 合同仍只有两个协作设置键；现有响应 DTO 的精确位置已核到 `backend/response_models.py:368-371`，应用层路由在 `backend/app.py:851-870`。
2. `liveModeEnabled` 在本次 L0 盘点时尚未加入后端 settings 请求体、响应 DTO、默认值和持久化读写合同；因此 live-mode 计划中的“全局开关”不能被当成当前后端已实现。
3. Agent 运行时设置的持久化边界在 `backend/agent.py:745-759`。本报告不把它扩写成 live 开关实现，也不把作品包字段当成 settings 字段。
4. 当前 settings 与作品包是两条不同边界。live 的运行队列、当前目标和锁定状态不应写入作品包历史；若新增开关，应同步 DTO、路由、读写默认值和合同测试。

### 没跑：原因

- 没跑：没有发送 `/settings/collaboration` 的 PUT/GET 隔离请求；本次只核源码合同，且已明确不再补探针。
- 没跑：没有测试“未配置 settings 时是否仍发真实请求”或“设置写入作品包”的负例；后者应在正式 BE4 / L9 实现时由测试钉住。
- 没跑：没有对作者真实 settings 做任何读写；这是安全边界，不是缺失验证。

## D. 计划与当前后端事实的差异

### 已核实的事实

`frontend` 的 live-mode 执行计划已经按 L0 盘点重写：`09-14-live-mode/implement.md:1-6` 说明初稿中的“13 类 ChangeApply”“七个界面”等已过时；`:20-38` 列出当前 L0、LB、L1-L11 与 BE1-BE4 的分块状态；`:42-61` 给出 29 类落点与“不新增章纲 / 卷纲提议、一条只自动跳一处”等当前口径。

已确认的计划差异包括：

- 初稿的 13 类提议口径已被 29 类 change kind 取代；当前计划明确采纳写法 28 种，撤回另有 `UndoApply`（`implement.md:42-45`）。
- 原型删除和协作栏常驻已经交付，不再是 live-mode 的前置实现空白（`implement.md:5-6`、`:20-24`）。
- 关系卡、资料卡、写作守则已纳入当前落点表（`implement.md:52-57`）。
- L0 后端部分仍待本报告交付；BE2（断线保存）、BE3（e2e 断线）、BE4（`derived_from_item_id`、逐类同组核对、`liveModeEnabled`）在当前计划中仍是待派 / 等 L0 后端报告（`implement.md:35-38`）。
- 计划中的 16 条前端过时项、9 条需要定稿的项目属于前端基线与 CONTROL 口径；本后端报告不重新计数、不把它们伪装成后端测试结论。

### 没跑：原因

- 没跑：没有重新机械复核三份计划中的全部过时陈述并逐条给出当前行号；已有前端 L0 盘点记录了“16 条过时、9 条需定”，本次按要求直接收口，不再扩展到前端审计。
- 没跑：没有把 BE1-BE4 任一项当成已实现后运行验收；计划状态本身不是实现证据。
- 没跑：没有重新运行完整后端测试、前端 `npm run verify` 或 e2e；这些属于实现块的验证门槛，不属于本次只写基线报告的工作。

## E. 结论、风险与后续边界

### 当前结论

1. 后端已经具备“工具结果阶段写入 proposal item、整轮完成阶段保存 round/tool-call 记录”的基础时序；这由隔离 9 SSE 事件探针直接观察到。
2. 断连风险不是“提议完全没有落库”，而是可能留下已入库 item、没有对应完整 round 的部分状态。BE2 需要决定并测试如何让目录、round 和 item 对账。
3. change kind 的入口数量和类别数量不同：当前口径是 27 个 `propose_*` 入口、29 个 change kind。后续分组核对必须以实际 helper payload / `append_item` 逻辑为准。
4. `liveModeEnabled` 尚未进入后端协作 settings 合同；BE4 / L9 不能只改前端状态或把开关写进作品包。
5. 当前计划与初稿存在明确漂移，报告和计划都把旧口径保留为历史时，执行方必须以当前 `implement.md`、作者裁决和后端实际合同为准。

### 仍需后续任务解决

- BE2：断线后 item / round 的一致性与孤儿提议处理。
- BE3：正式 e2e 的中途断线样本。
- BE4：`derived_from_item_id`、29 类逐类 `variant_group` / target 核对、`liveModeEnabled` 后端 settings 合同。
- L1-L11：前端状态机、渲染、锁定、导航、设置联动与全量验收；本报告不替它们报绿。

### 本次未执行的统一验证

- 没跑：后端全量测试，原因：用户要求本次立即写已有结果并停止，不再补跑。
- 没跑：前端 `npm run verify`，原因：本次未改前端代码，且不是本报告的证据。
- 没跑：浏览器 / Playwright / e2e，原因：本次不启动服务、不触碰作者端口，只收口已有后端基线。
- 没跑：变异测试，原因：这是 L0 研究报告，不是实现块；没有把“未变红”写成“已验证”。
