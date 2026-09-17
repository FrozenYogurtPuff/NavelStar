# Live mode 调研

基线：当前 `collab-sidebar-d` 分支已提交代码；本次只读调研，没有访问 8000、没有改产品代码和测试。

## 1. 现成的「点一条就在正文上看」

现成入口是 `ChangeListPanel` 的 `ChangePreview`：`frontend/src/agent/ChangeListPanel.tsx:61-68` 定义预览合同，只有能落到章节正文的 `ChangeApply.to === "chapter"` 才有 `onScreen`，因此卡片描述、计划节点和结构改动今天不能直接在正文区预览（`frontend/src/agent/ChangeListPanel.tsx:687-718`）。

状态不在侧栏卡里，而在 session：`frontend/src/types.ts:184-189` 的 `ChangePreviewTarget` 保存 `itemId/chapterId/text/requestId`；session 暴露 `changePreview`、`toggleChangePreview`、`clearChangePreview`（`frontend/src/session.tsx:151-162,310-312`）。

点击时先处理同一条再次点击即退出、flush 写队列、必要时换章并清节拍/段落，再设置预览状态，最后切到创作页（`frontend/src/session.tsx:3904-3947`）。因此正文不是另造一份卡，而是用 session 的预览文本覆盖当前稿；`PreviewManuscript` 明确不可编辑，退出后编辑内容不会被写回（`frontend/src/variants/PreviewManuscript.tsx:12-19`）。

横幅由 `ChangePreviewBanner` 画出「正在应用变更清单预览 / 退出预览」，挂在创作页壳（`frontend/src/variants/UnifiedSidebar.tsx:228-240`；`frontend/src/variants/VariantA.tsx:2423`），退出按钮调用同一个 `clearChangePreview`，测试钉住两条出口最终都回到作者稿（`frontend/src/variants/VariantAWrite.test.tsx:3197-3207,3712-3763`）。面板重新读取条目后，若预览条目消失、被放弃、已收口或被同组条目顶掉，会清掉预览（`frontend/src/agent/ChangeListPanel.tsx:1524-1549`；对应测试 `frontend/src/agent/ChangeListPanel.test.tsx:470-627`）。

live mode 可以直接复用这套「session 级目标 + 跨页跳转 + 预览横幅 + 只读正文」骨架，但不能把 `ChangePreviewTarget` 硬扩成所有 proposal：它目前只有章节 id 和整章文本，结构类需要自己的目标、渲染器和回到侧栏的关联 id；同时需要把“预览一条”与“AI 正在连续 live 展示多条”区分为两个状态，避免退出 live 后又被旧预览状态重新点亮。

## 2. proposal kind 与今天的落点

工具注册和名字闭集在 `frontend/src/agent/toolNames.ts:45-56`，后端工具包装在 `backend/agent.py:155-222` 及后续注册处。前端统一通过 `ChangeApply` 描述实际写法（`frontend/src/changeList.ts:138-216`），每条提议落到 `ChangeListTab` / `ChangeListPanel`，协作轮次在 `frontend/src/agent/CollabThread.tsx` 把 `proposedItemId` 交给宿主的 `renderProposedItem`（`frontend/src/agent/CollabThread.tsx:1253-1266`；宿主接线在 `frontend/src/variants/VariantAWrite.tsx:1843-1864`）。

| kind / 工具族 | 今天的 ChangeApply | 最自然的 live 目标 |
|---|---|---|
| `propose_text_change` | `chapter`，整章 `text`（`frontend/src/changeList.ts:138-140,419-462`） | 创作页正文，对原文做红删绿增；保持章节和段落锚点 |
| `propose_description_change` | `node`、`card`，或时间点编辑等分支（`frontend/src/changeList.ts:142-180,490-556`） | 依目标跳故事计划节点、世界观卡、时间轴时刻或相关正文；必须保留 proposal id |
| `propose_time_point_add` | `timePointAdd`（`frontend/src/changeList.ts:153-174`） | 时间轴插入位置画新增时刻及其连接线/结构差异 |
| `propose_time_point_move` | `timePointMove`（`frontend/src/changeList.ts:175-177,1214`） | 时间轴同级列表的“从原位置到新位置”双位置标记 |
| `propose_time_point_rename` | `timePointEdit`（`frontend/src/changeList.ts:175-176,1172`） | 时间轴时刻标题/描述字段 diff |
| `propose_time_point_remove` | `timePointRemove`（`frontend/src/changeList.ts:176-177,1249`） | 时间轴待删除节点和受影响连接淡红标记 |
| `propose_card_existence` | `cardExistence`（`frontend/src/changeList.ts:180-193`） | 卡片版本/时间轴区间的起止变化 |
| `propose_plan_node_add` | `planNodeAdd`（`frontend/src/changeList.ts:195-202`） | 故事计划/章纲树的插入槽和新节点 |
| `propose_plan_node_remove` | `planNodeRemove`（`frontend/src/changeList.ts:203`） | 整棵待删子树淡红，引用一起提示 |
| `propose_plan_node_move` | `planNodeMove`（`frontend/src/changeList.ts:205`） | 故事计划树中原位置与新位置的移动 diff |
| `propose_relation_add` | `relationAdd`（`frontend/src/changeList.ts:208-215`） | 世界观关系图/卡片关系线新增 |
| `propose_relation_remove` | `relationRemove`（`frontend/src/changeList.ts:216`） | 关系线淡红并标出两端卡 |

提议卡的唯一动作家仍是 `ChangeListPanel`：它保留 `applyToWork`、历史点、落盘后才 adopted、放弃、重出和状态刷新（`frontend/src/agent/ChangeListPanel.tsx:105-126,1395`）。live 只应消费同一条 item 和 apply 投影，不能另造一份提议状态。

## 3. 按界面的可行性、难点与建议

### 正文
今天已有 `PreviewManuscript`，正文模型是章节文本，最容易叠 diff。难点是正文编辑器是 contenteditable，且提议可能是段内局部替换或追加到章末；必须用稳定章节/段落锚点而不是只保存整章字符串。建议复用 `diff.ts` 的逐字 diff，在原文上红删、绿增，光标和编辑入口整体锁住；点击 diff 带 `itemId` 回协作卡。

### 章节列表
章节列表和创作页目录由 `VariantA` / `VariantAWrite` 的章节、卷结构渲染；当前主要是树/列表导航，不是正文 diff（`frontend/src/variants/VariantA.tsx` 的创作壳与章节相关渲染；页面壳接线在 `frontend/src/variants/VariantAWrite.tsx`）。难点是新增、删除、移动会改变兄弟顺序和折叠状态。建议使用“原位置占位 + 新位置绿色插入行”，删除用红色幽灵行，不把整棵列表重新排序到看不出差异；字段改动才在行内逐字 diff。具体章节提议如何进入列表目前没有单独的 `ChangeApply` 目标，需先补 proposal-to-surface 映射，这是未决点。

### 节拍
节拍编辑入口在创作页正文/节拍侧栏，当前 session 以 beat/paragraph 状态和写队列维护；预览换章时会清 `beatId`、`paragraph`（`frontend/src/session.tsx:3914-3917`），说明它们是页面级编辑定位状态。难点是正文文本与节拍范围共享章节文本，插入删除会使范围漂移。建议正文 live diff 同时显示节拍边界；若结构导致范围无法稳定映射，显示整节拍上下对照并禁止直接在节拍上编辑。是否要为节拍增加独立 proposal kind，当前合同没有明确，需要产品裁决。

### 章纲 / 卷纲
计划纲要的节点编辑是 `textarea`（`frontend/src/variants/VariantA.tsx:1347`）；卷/章树渲染与插入、拖动在 `VariantA.tsx:1114-1273,1661`。难点是节点正文、父子关系、同级排序和新增/删除/移动必须同时可见，单一文本 diff 不够。建议节点正文用红删绿增；树结构用原位置红占位、新位置绿占位；节点新增/删除按结构卡而不是伪装成文本改动。锁定时禁 textarea、拖拽、插入、删除和选中后的编辑面板。

### 时间轴
时间轴有完整拖拽/插入/删除入口，节点与连接是结构数据；现有时间点 `ChangeApply` 直接区分 add/move/edit/remove（`frontend/src/changeList.ts:153-177`），所以语义基础够。难点是挪动会改变同级顺序，删除可能级联计划节点、正文钉点和卡片引用；不能只画一个红字。建议新增时刻用绿色节点和连接，删除用红色幽灵节点，移动同时保留原位置红影和新位置绿影，改标题/描述在节点卡内逐字 diff。级联是否全部在 live 主界面展开，还是只显示摘要并联动侧栏，需裁决。

### 卡面版本
卡片描述和时刻版本写入分支在 `frontend/src/changeList.ts:142-193,556`，按 `cardKind/id/at` 识别版本；卡片实际投影由 `model.ts` 的 `project()` 统一决定（项目质量规范明确禁止第二套投影）。难点是同一卡在不同 story time 有多份 snapshot，live 不能把当前投影误当成被提议的历史版本。建议在卡片当前显示位置上直接标“当前值 → 提议值”，若提议针对某时刻版本则同时显示时间点标签；必要时在卡上画一份绿色候选 snapshot，但不改真实投影。不得在 live 层复制 `project()`。

### 故事计划节点
计划节点正文/层级/新增删除移动的 `node`、`planNodeAdd/Remove/Move` 已在 `ChangeApply` 中建模（`frontend/src/changeList.ts:139-140,195-205,490`）。它们最适合树内局部 diff：正文行内 diff，位置用双占位，删除显示子树影响。难点是对应正文 `textRefs`、父级和同级顺序的联动；建议节点内容区只读，结构区显示原/新两棵局部路径，而不是复制整个计划树。前端撤回调研也说明这些结构约束不能凭 id 猜，live 同样要用当前 `planWork` 和模型 helpers。

## 4. 只读锁定

现有正文预览是最接近的实现：预览组件本身不可编辑（`frontend/src/variants/PreviewManuscript.tsx:12-19`），状态由 session 统一持有；`toggleChangePreview` 还会在切换前 flush，并在切页时清定位状态（`frontend/src/session.tsx:3908-3946`）。live 应把它抽象成全局 `surfacePreview` / `livePreview` 守卫，而不是每个页面自行判断。

需要锁的入口：正文 `contentEditable` 或 textarea；节拍/节点 textarea；卡片字段表单；章节/节点新增删除按钮；时间轴和计划树的 `draggable`、drop band、插入槽；任何会修改 `session` 的快捷键和拖拽。统一可行做法是由 session 提供 `isPreviewLocked`，组件在所有写入口设置 `disabled/readOnly`，拖拽 handler 入口拒绝并 `preventDefault`，同时在容器上加 `aria-busy`/明确只读说明。仅加 CSS `pointer-events:none` 不够，因为键盘和命令式调用仍可能写。

历史只读不能混入 live 写能力：`CollabHistory.tsx` 的结构性约束是不 import Composer、不建 runtime、不 probe、不认 pendingAsk（前端协作调研已核到 `frontend/src/agent/CollabHistory.tsx:35-48`）。live 从主界面打开可以只读；历史只读打开的提议只能看，不应让它获得应用/继续修改入口。

## 5. AI 流式与自动跳转时机

AI 对话使用 AG-UI runtime，正式容器从 `@assistant-ui/react-ag-ui` 建 runtime（`frontend/src/agent/CollabThread.tsx:13`），后端 agent 通过 AG-UI 流处理请求；后端轮次完整落库由 `backend/agent.py:401-415` 的 `on_complete` 调 `save_round`。proposal 工具在 `backend/agent.py:155-222` 调 `agent_tools`，返回的 item 进入协作/变更集；前端轮次解析保留工具调用和 proposal id（`frontend/src/agent/rounds.ts:209-245` 及 `frontend/src/agent/rounds.test.ts:586-640`）。

因此“每出一条”的前端信号分三层：

1. AG-UI 工具调用完成/工具结果事件：可以最早知道哪一条 proposal 已产生，但它未必已经写进变更集查询结果。
2. `proposedItemId` 出现在当前 round segment：可以立即把 live 目标定位到界面；真实卡状态仍应等待变更集重读。
3. 变更集 GET/`collabActivity` 热刷新完成：证明侧栏 item 可读、状态和 apply 数据齐全。现有卡的读取入口是 `GET /change-sets?threadId=...` 和 `GET /change-sets/{id}/items`（`frontend/src/api/writes.ts:1585-1598`），协作容器的活动通知由 `CollabThread` 维护，卡面也会重新读取（`frontend/src/agent/ChangeListPanel.tsx:1322`）。

建议 live 先在工具结果/`proposedItemId` 到达时显示“准备中”，查询到 item 后才进入正式 diff；若查询延迟，不能用响应正文反推 proposal。每条 proposal 出现后设置不可小于 5 秒的展示窗口；窗口期间后续 diff 到达只更新待处理队列。高亮应由 item id/目标锚点驱动，变化时加 CSS highlight，不用 `setTimeout` 作为正确性机制；协作栏导航条设计已经明确正式落点校正不能依赖 timer（`frontend/src/prototypes/collab-history/d/rail.tsx:64-316` 是原型实现，正式设计要求改为 scrollend/下一帧）。5 秒是产品展示节流，不是状态提交守卫。

## 6. 点击联动与「在此基础上继续修改」

今天点 diff/卡片的入口是 `ChangePreview`：卡上通过 `actions.preview.toggle`，最终跳创作页正文（`frontend/src/agent/ChangeListPanel.tsx:687-725`；`frontend/src/session.tsx:3927-3947`）。建议 live diff 的每个 DOM 片段带稳定 `data-change-item-id`，点击后打开协作栏、定位对应轮次/提议卡，并切到该卡的过程/回复或卡片位置；不能只按标题查找，因为同名目标会重复。

今天「改一改」是面板动作，先进入编辑/改写路径，具体状态和按钮由 `ChangeListPanel` 持有（`frontend/src/agent/ChangeListPanel.tsx:849-927`）；「让 agent 按新原文重出」会把拟好的话放在 session，而不是侧栏局部 state，跨三页仍能活（`frontend/src/types.ts:191-204`；session 的 `askAgainAt` 接线在 `frontend/src/session.tsx:3950-3960`）。

“在此基础上继续修改”最接近“改一改”而不是“仍然应用”：它需要把当前 live 的 proposed-after 作为基准，保留原 `itemId`/threadId，并生成一条带上下文的 follow-up ask；若用户修改的是 diff 上的一小段，还要把用户编辑结果作为新原文/新目标发给 agent，而不是直接覆盖作品。建议新增 `continueFromChange(itemId, surface, editedText?)`：先退出 live 锁定或切到协作输入态，写入 session 的拟话，定位原 thread，再由 agent 产生新 proposal。需要新增的合同：基准 item id、用户选择的界面目标、当前 proposed value、可选作者补充说明，以及新 proposal 与旧 proposal 的 parent/derived-from 关联；后端现有 `ChangeItem`/工具返回没有明确这套关系，不能只靠文本猜。

## 7. 开关与持久化

设置壳在 `frontend/src/settings/SettingsModal.tsx:33-44,147`，模型设置面板在 `frontend/src/settings/ModelPanel.tsx:67`，设置读写集中于 `frontend/src/api/settings.ts` 与模块级 store（`frontend/src/settings/store.ts:1-30`）。现有设置分为全局用户设置和作品包设置；例如 embedding model 明确写作品包（`frontend/src/settings/panel.ts:454`），不能把 live mode 的全局偏好误塞进包内容。

作者要求“退出后一直普通模式，直到手动打开”，建议拆成：全局设置 `liveModeEnabled`（设置页的默认开关，跨作品生效）+ session 内 `liveSessionActive`（本次是否正在显示 diff，刷新/退出清零）。协作栏再放一个只改变 session active 的开关；它不应把“退出当前 live”写回成全局关闭，除非作者明确点了设置里的总开关。若产品希望每本书独立记住默认开启，再把 `liveModeEnabled` 放作品包配置，但当前没有现成字段，需新增后端 DTO/API；这是未决点。现成设置 modal 的分类入口没有 live 分类，最小落点是新增“协作/显示”分类而不是塞入模型面板。

## 8. 与协作栏改造的撞车与先后

明确会撞的文件：

- `frontend/src/agent/CollabThread.tsx`：协作栏 D 会替换轮次展示、接 JumpRail、处理 `proposedItemId`；live 也要监听 proposal 到达和当前轮活动。建议先完成 D 的展示合同，再在其外层加 live 事件，不在 D 的一轮组件里直接写 live 状态。
- `frontend/src/agent/ChangeListPanel.tsx`：D 改「前→后」逐字/对照/长改动，撤回块还会改采纳记录；live 需要复用其 item/apply 和点击联动。先抽共享 `ChangeDiffView` / `ChangeTarget`，再接 live，避免两个 diff 画法分叉。
- `frontend/src/changeList.ts`：D 的撤回要扩 `ChangeApply`/纯函数；live 要完整覆盖 13 类 target。应先稳定 `ChangeApply` 与 application 合同。
- `frontend/src/session.tsx`：D 会加 change decision、删除对账/撤回；live 会扩预览状态、锁定、目标导航。必须先让 D 的 change preview/撤回状态稳定，再增加 live 状态字段，避免 `changePreview` 与 `livePreview` 互相清空。
- `frontend/src/variants/VariantAWrite.tsx`：D 改协作宿主、历史/Composer 接线；live 要从这里让协作栏开关和主界面联动。等 D B5/BU-F 完成后再接。
- `frontend/src/variants/VariantA.tsx`、`UnifiedSidebar.tsx`、`PreviewManuscript.tsx`：D 主要不应改正文编辑锁；live 会改各界面只读和横幅，适合单独按界面切块。
- `frontend/src/settings/SettingsModal.tsx`、`settings/store.ts`、`api/settings.ts` 及后端 settings DTO：D 不应碰；live 单独做设置块。

建议顺序：先合入协作栏 D（B1–B6、撤回后端/前端），再抽正式共享 diff/target 合同，接正文 live MVP，随后按章节列表、节拍、计划树、时间轴、卡面版本拆垂直切片，最后做设置持久化和多 proposal 自动跳转。不要在 D 尚未验收、原型尚未删除前把 live 代码挂到原型路径。

## 9. 风险与建议拆分

### 风险

1. 结构 proposal 的“diff”不是字符串 diff；若统一套 `diffChars`，会误画父级、兄弟顺序和级联删除。
2. `planWork` 是 derived projection，卡片按 story time 也必须复用 `model.project()`；live 自己算投影会与正文/卡片显示漂移。
3. AG-UI 工具结果早于变更集落库，过早切界面会出现“有绿 diff、侧栏没有卡”。
4. 多 proposal 连续跳转可能打断作者阅读；必须有队列、最短停留、可退出和变化高亮。
5. 全局编辑入口很多，只锁正文会留下时间轴拖拽、节点 textarea、按钮和键盘快捷键漏洞。
6. 预览、live、历史只读三套状态可能互相覆盖；应由 session 的单一预览状态机管理互斥关系。
7. 删除/移动的 live 预览若真的先写入内存，退出时可能无法可靠恢复；第一版应只渲染候选层，不 mutate `planWork`。
8. “在此基础上继续修改”若没有 parent item 关联，会变成模型看不见基准的普通新问题。

### 建议拆分

1. **共享合同块**：`ChangeApply` 到 `LiveTarget` 的 13 类映射、stable anchor、diff renderer；纯函数和测试优先。
2. **正文 MVP**：复用 `ChangePreviewTarget`，实现红删绿增、只读锁、点击回卡、退出恢复。
3. **列表/树块**：章节列表、章纲/卷纲、故事计划节点，处理 add/remove/move 占位和父子路径。
4. **节拍块**：范围重映射、正文与节拍同步高亮；若映射不可靠先降级上下对照。
5. **时间轴块**：时刻 add/remove/move/edit、连接和级联影响。
6. **卡面版本块**：按 `(kind,id,field,timePointId)` 绑定目标，复用 `project()`。
7. **联动块**：live diff 点击、协作栏定位、`continueFromChange`、proposal parent 关联。
8. **锁定状态机块**：统一所有编辑/拖拽/快捷键守卫，补真实浏览器测试。
9. **设置块**：全局默认开关、协作栏 session 开关、退出后的普通模式持久化口径。
10. **流式编排块**：AG-UI proposal 到达、change-set 重读、5 秒队列、变化高亮和取消/退出。

拿不准、需要作者/CONTROL 先定的点：节拍是否新增独立 proposal kind；章节列表和卷纲是否纳入本期 live；live 默认值是全局还是每本作品；删除/移动是否只画候选层还是允许结构预览；多 proposal 同时到达时是严格按产生顺序还是按界面分组；“在此基础上继续修改”是否允许作者直接改 diff 局部，还是只能输入补充说明。
