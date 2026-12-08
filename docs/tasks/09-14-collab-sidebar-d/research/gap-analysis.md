# 原型 D 进入正式协作栏：缺口分析

> 调研基线：当前工作树（HEAD `d73f981`，D 原型仍在 `frontend/src/prototypes/collab-history/d/`）。这是只读调研；原型 A/B/C 尚未删除。行号以本次打开的工作树为准。

## 1. D 的每一块落点

| D 的块 | 正式代码现状 | 建议 | 不能漏的边界 |
|---|---|---|---|
| 一轮：作者气泡、参考了、回复/过程页签 | `frontend/src/agent/CollabThread.tsx:1122-1167` 的 `RoundCard` 已是共享一轮卡；`CollabThread.tsx:978-1010` 是工具摘要；`CollabThread.tsx:1405-1438` 是「根据」；历史 `CollabHistory.tsx:279-375` 直接复用 `RoundCard`。D 原型组合在 `d/round.tsx:20-75`，从 A import `UserBubble/ProcessSteps/RoundReply`，从 C import `RoundShell/RoundTabs/Sources`。 | **改造** `RoundCard`/展示投影，**新增** D 的页签与「参考了」跳转状态；不是在历史里另抄一套。正式组件已经同时承担活轮次与只读历史，应保持纯展示部分可复用。 | 默认回复；有过程才有过程页签；点来源必须切页并定位/highlight；失败留在回复页。D 判据见 `BRIEF.md:81-95`。 |
| 改动卡：逐字/对照/长改动 | 正式侧边卡入口是 `CollabThread.tsx:1844-1864` 的 `renderProposedItem -> ChangeListTab`；真正面板是 `agent/ChangeListPanel.tsx:1163` 起，侧栏目前摘要而非原型 D 的逐字/对照。D 复用 A 的卡，`a/round.tsx:507-652`，判定在 `diffLayout.ts:113-121`，长改动在 `longChange.ts`。 | **改造** `ChangeListPanel` 的嵌入入口或抽出可复用展示层；**新增/迁移** D 的 diff 排版纯函数到 `frontend/src/diff.ts`（原型已明确未来落点 `BRIEF.md:179-181`）。采纳、拒绝、撤回不能由 D 自己仿造。 | `ChangeListPanel` 的状态判断、正文预览、历史点、写入确认必须仍是唯一真相；长改动「在正文里看」不能继续只是原型占位（`a/round.tsx:554-617`）。 |
| 思考步 5 行 | 正式 `CollabThread.tsx:930-959` 是旧的可展开思考块；D 使用 A 的 `ThinkingStep`，其真实屏幕行数/ResizeObserver 判定在 `a/round.tsx:174-260`，页签组合见 `d/round.tsx:39-70`。 | **改造**正式思考渲染，或把 D/A 共用的 `ThinkingStep/ProcessSteps` 抽到正式 agent 模块；不要在 D 里复制后再让正式版分叉。 | 5 行按实际排版，不按换行；≤5 行没有入口；超出可点正文/键盘展开，`BRIEF.md:126-137`。 |
| 快速跳转导航条 | 正式代码没有对应组件；D 是 `d/rail.tsx:45-180` 左右的 `JumpRail`，接线在 `d/index.tsx:117-288`。 | **新增**正式导航条，并接真实 `Round[]`、scroll、当前轮状态、键盘和历史只读视图。 | 原型仍有 `window.setTimeout` 补落点（`d/index.tsx:206-230`），而 `BRIEF.md:119-123` 明确正式版不能依赖定时器；需用滚动结束/下一帧/同步校正方案。一次只高亮一根；失败和待处理才编码颜色。 |
| 历史卷宗：按章/按时间、三个筛选、滚到当前章 | 正式 `CollabHistory.tsx:141-268` 是单一目录；按 `updatedAt` 倒序，筛选只有现有 pending 口径（数据由 `awaitingByThread` 提供，`awaiting.ts:35-47`）。D 原型历史在 `d/index.tsx:289-459`，复用 C 的 `ChapterIndexList/FilterChips`。 | **改造** `CollabHistory`：增加 groupBy 与三筛选，按章和按时间复用同一目录数据；**新增**当前章组头定位。可能需扩充 `ThreadSummary`/历史详情投影以计算「已采纳/只讨论」。 | 按章进入时当前章组头贴 viewport 顶；前面的章仍可回翻。真实目录 `transport.ts:247-273` 目前只有 `threadId/chapterId/updatedAt/roundCount/firstMessage`，没有轮级状态，不能把 fixture 的状态直接套上。 |
| 只读 + 接着这条说 | 正式 `CollabHistory.tsx:35-48` 明确裁决：不 import Composer、不建 runtime/probe、不认 pendingAsk；只读区 `:279-375`，继续按钮 `:355-373`；正式接线 `VariantAWrite.tsx:1711-1739` 负责换章、pin thread、收历史。 | **保留并改造**只读结构；D 的历史索引、导航和只读一轮接进它。`onContinue` 仍由调用方承担，不让历史直接发送。 | 只读安全必须结构性保留；「接着这条说」必须 pin 被点中的 thread，而不是切到该章最新 thread（`CollabHistory.tsx:29-31`）。 |

## 2. 正式有、原型没有的能力

- **runtime / AG-UI 流式**：正式在 `CollabThread.tsx:12-13,376-404` 建 `AssistantRuntimeProvider/useAgUiRuntime`，并在 `:455-465` 订阅状态。D 只有 fixture 与静态 `ProtoRound`（`d/index.tsx:18-29`）。替换后由新的活脉络容器继续持有，D 的 `CombinedRound` 只接收投影；若把 D 整页当正式实现会丢流式消息、running 和未落库轮次。
- **probeModel / 模型停用**：正式 `CollabThread.tsx:427-453` 在设置变化时重探，`649-654` 区分 not_configured/unavailable。D 没有。应由活脉络容器保留，不能塞进只读历史或 Round 展示；否则会丢模型热刷新与停用文案。
- **pendingAsk**：正式 `CollabThread.tsx:585-605` 只消费同 thread 的拟问句，失败会落回 draft。D 没有。由 `CollabThread`/会话层继续持有，历史结构不接；否则提议卡「让 agent 重出」等入口会静默丢话。
- **Composer 与发送后的联动**：正式 `CollabThread.tsx:656-670` 发送，`VariantAWrite.tsx:1751-1758` 发出后收历史/展开协作。D 是只读 fixture，不含 Composer。保留 Composer 在正式活层，D 只替换 transcript/history；不能用「给 D 加 readOnly」把多个发送口混在一起。
- **采纳与写入路径 / ChangeListPanel**：正式接线 `VariantAWrite.tsx:1844-1864` 说明每张卡就是 `ChangeListTab onlyItemId`；面板的 `adopt`/失败/点历史逻辑在 `ChangeListPanel.tsx:468-492` 及其后实现，测试明确「落盘后才 adopted」在 `ChangeListPanel.test.tsx:724-746`。D 本地 `useProposalStates` 只是 fixture 状态。必须把正式 ChangeListPanel 的卡接回 D，不得用本地 adopted/rejected 取代真实 PATCH、flush、point、rollback；否则会出现界面绿而作品未写。
- **失败分流**：正式错误模型与分流在 `agent/errors.ts`，transport 还区分 409/422/503（`transport.test.ts:160-266` 对应守卫）；流错误由 `CollabThread.tsx:387-404` 设置失败。D 仅 `ProtoRound.failure` 与静态 `FailedReply`（A `round.tsx:658-673`）。由正式 transport/runtime/errors 继续承担；展示层只消费 `ChatFailure`，不能把所有失败压成「无响应」而丢失可行动 remedy/是否停用。
- **只读安全裁决**：`CollabHistory.tsx:35-48` 是结构性安全边界，不 import Composer，不建 runtime/probe，不认 pendingAsk。替换时必须继续由独立只读组件承担；不要把 D 的 `ThreadPane` 直接复制成一个带 `readOnly` 的万能 `CollabThread`。
- **toolSummary 查表**：正式 `CollabThread.tsx:963-975,978-1010` 用原始英文工具名查 `toolSummary`，先 `toolDisplayName` 显示中文；「根据」的规则在 `toolSummary.ts:362-385`，包括 missed 跳过、解析失败跳过、去重、保持调用顺序。D 的 C `sourcesOf` 是 fixture 查表（`c/card.tsx:146-173`）。正式版应让 D 的「参考了」调用 `basisLines`/同一查表，而不是复制 fixture lookup 或把中文名喂给 summary，否则会出现工具名/来源漂移。
- **真实历史读取与解析**：正式 `CollabHistory.tsx:273-313` 走 `loadStoredThread -> parseStoredThread`；`rounds.ts:479-521` 保留 unsupported/answerUnavailable 等差异。D 的 `threadById` 是静态 fixture。替换后必须继续走真实 GET 与同一解析器，否则旧包、空脉络、读不动会混成一个状态。
- **热刷新与协作活动**：正式 `CollabThread.tsx:620-647` 以 settled/running 变化通知 `onCollabActivity`，变更清单依事件热刷新（`ChangeListPanel.tsx:130-137`）。D 无事件。保留这条桥，不要用 D 的静态状态或定时刷新替代。

## 3. 被测试钉住的行为

必须随替换同步盘点/改造的文件：

1. `frontend/src/agent/collab-history.test.tsx`：目录四件事、空/删章/未命名、当前标记、只读无输入、接着这条说（`200-340`）；历史打开时 Composer 仍可发、当前 thread 才接收、历史片区只读、运行中切换不丢（`433-537`）。D 仍须保留全部安全与接线行为；目录文案/新增按章按时间和三筛选要加测试。
2. `frontend/src/agent/multi-thread.test.tsx`：新对话、多 thread、接着指定 thread、折叠仍挂 runtime、红点按 item 计数（`230-354,429-695`）。D 历史切换不能改 thread identity、pendingAsk、running、awaiting 归属。
3. `frontend/src/agent/CollabThread.test.tsx`：发送/flush/失败回落/pendingAsk 去重（`353-443,570-679`）；round/工具摘要/思考折叠/Markdown/明细与 now-time（`844-1000` 起）。D 的页签只是展示改造，既有行为仍应由测试覆盖；新增过程页签、来源跳步、真实提议卡交互测试。
4. `frontend/src/agent/rounds.test.ts`：段流顺序、tools/answer 投影、running、stored unreadable、`segments` 不回落、error 段过滤与 found=false 保留（`48-114,139-214,292-566`）。D 依赖这些 `Round` 语义，不能把 fixture 结构直接当后端合同。
5. `frontend/src/agent/transport.test.ts`：聊天请求 header/context、409/422/503 分流、load stored 的 404 空脉络与 422/网络 unsupported（`53-316`）。D 接入真实数据后仍须保持。
6. `frontend/src/agent/errors.test.ts`：错误 kind/文案/停用范围/历史读不动不误提示换焦点（`70-201`）。失败卡只改布局，不改分流合同。
7. `frontend/src/agent/ChangeListPanel.test.tsx`：预览、三种退出、热刷新、采纳后才 adopted、失败留 pending、历史点唯一性（如 `724-746,823-1055`）。D 的改动卡必须继续走同一面板动作。
8. `frontend/src/agent/toolSummary.test.ts`：全部工具的中文名/摘要/basisLines 与参数管辖；D 的「参考了」必须调用同一逻辑，而不是只测 fixture。
9. `frontend/src/agent/awaiting.test.ts`：`awaitingByThread` 按 set.threadId 映射、只计 `awaitsDecision` 的 item；D 三筛选/导航点状态应复用它或明确扩展它。
10. `frontend/src/agent/multi-thread.test.tsx` 与 `collab-history.test.tsx` 还应新增：按章当前组头定位、按时间分组、待处理/已采纳/只讨论三筛选、导航 rail 单高亮/键盘/历史只读 rail；这些是 D 新增行为，现有测试没有钉住。

原型自身的 `frontend/src/prototypes/collab-history/diffLayout.test.ts`、`longChange.test.ts` 只证明原型纯函数；正式化后应迁移或在 `frontend/src/diff.ts` 继续保留测试，不能因为删原型而丢判据。

## 4. 注释里的作者裁决与 D 的冲突/必须保留项

- **只读必须结构隔离**：`frontend/src/agent/CollabHistory.tsx:35-48` 原话/裁决：「为什么只读是另一个组件，而不是给 `CollabThread` 加一个 `readOnly`。」以及「这里换成结构上就没有发送这回事：这个文件不 import `Composer`，不建 runtime，不 probe，不认 `pendingAsk`。」D 的历史必须保留，不能合成一个可发送的 D 卡。
- **接着的是这一条**：`CollabHistory.tsx:29-31`：「接着这条说」；`VariantAWrite.tsx:1733-1735`：「切过去之后接着的就是**这一条**，不是那一章最新那条。」D 的 `onContinue` 不得只调用按章定位。
- **一轮顺序与默认页签**：`BRIEF.md:81-95` 的作者裁决：旧上新下、默认回复、无过程不显示过程、失败在回复里。D 原型确实按此写在 `d/round.tsx:40-72`，正式改造要测试而非只视觉复刻。
- **「根据」/「参考了」必须是软件记录，不是模型自述**：`toolSummary.ts:362-385` 原话包含「读过的全都列，一样不落」「不许按模型自己说它用了哪几处来挑」「不排序」。正式 D 来源标签必须复用 `basisLines` 的查表与调用顺序；不能只从回答正文抽关键词。
- **工具中文名与英文原名分工**：`CollabThread.tsx:963-975`：「前端显示工具调用时应渲染对应工具中文名」；「查表用的仍是原始英文名」。D 的「参考了」和过程页签都要维持这一分工。
- **变更卡唯一呈现/唯一动作家**：`ChangeListPanel.tsx:142-151`：「卡片本身还是同一个 Item」「同一条提议在两个地方会长成两个样」；`VariantAWrite.tsx:1844-1862`：「这张卡现在是它们唯一的家」。D 可以改变外壳和 diff 排版，但不能复制一套本地卡而绕过 ChangeListPanel。
- **采纳成功口径**：`ChangeListPanel.tsx:153-167` 注释说明历史点和 `adopted` 的保守规则；测试 `ChangeListPanel.test.tsx:724-746` 钉住「写入没落地就留 pending」。D 的状态徽标不能以点击事件直接改绿。
- **正文预览不属于侧栏自算**：`ChangeListPanel.tsx:273-282`：「点开这一条，它加载到正文上」；正式 D 长改动的「在正文里看」应接真实预览回调，不能保留原型 `a/round.tsx:614-617` 的「原型占位」。
- **历史是全局可见、点开原地只读**：`CollabHistory.tsx:21-31`：「这个历史是整个作品内部全局可见的」以及点开原地只读、明确动作切章。D 的卷宗不能只列当前章。
- **历史/活脉络不卸载**：`VariantAWrite.tsx:1511-1527` 与 `1744-1758` 的作者裁决：「折起来也在」「发了就自动收起历史」「正在跑的那一轮不断」。D 的 history view 切换不能用卸载整个 `CollabThread` 的简单做法破坏流式状态。
- **当前时间点不是历史发生时刻**：`CollabHistory.tsx:60-66` 承认 `now` 的已知偏差；D 展示时不能凭 fixture 的 createdAt 自创另一套语义。若要显示轮发生时间，应先让真实 `Round`/后端带出稳定 `createdAt`，或明确产品口径。
- **D 导航落点加固是作者已批准的修订**：`BRIEF.md:119-123`：「正式实现里，落点补救别依赖定时器」；而 D 原型 `d/index.tsx:200-230` 仍用了 timeout，这是已知原型缺口，不能原样搬。
- **单高亮 rail**：`BRIEF.md:107-118` 作者推翻多根高亮并定为「只高亮一根」；正式实现不要恢复“视口内多根变深”。
- **无响应文案**：`BRIEF.md:175-177` 作者定「没回上来 -> 无响应」。正式错误展示统一用 `无响应`，但仍保留 `errors.ts` 的具体 kind/remedy，不应把所有错误数据扁平化。
- **上下对照判据**：`BRIEF.md:139-161` 与原型 `diffLayout.ts:10-30,113-121` 的三阈值、纯追加/纯删除一律逐字、整句替换可进对照；正式迁移不可改成“看起来差不多”的启发式。
- **思考 5 行按屏幕实际行数**：`BRIEF.md:126-137` 与 `a/round.tsx:183-189`；必须保留 ResizeObserver/键盘行为，不要用字符串换行数代替。

## 5. 风险、拆分与顺序

### 主要风险

1. **数据形状风险**：D fixture 的 `ProtoRound` 有 `createdAt`、轮级状态和静态 change item；真实 `Round` 当前 `rounds.ts:85-114` 没有 `createdAt`，真实目录 `transport.ts:247-273` 只有 thread 级摘要。直接搬 D 会让时间、三筛选、rail tooltip 状态失真。先决定后端/DTO 是否补字段，或明确由前端按可得字段降级。
2. **状态家分裂**：D `useProposalStates` 与真实 `ChangeListPanel` 会同时显示不同 adopted/pending。必须先抽展示壳/数据协议，再接真实状态；绝不能把 fixture hook 带进正式。
3. **活流被历史切换卸载**：D 用 `key={view.id}` 切换整块（`d/index.tsx:82-90`），正式已有“不卸载 runtime”的裁决。只替 transcript，保留活 `CollabThread` 常驻。
4. **安全边界被 readOnly 开关绕过**：把 Composer/runtime/probe/pendingAsk 放入 D 历史会造成隐性写入；必须保持 `CollabHistory` 独立无写能力。
5. **导航滚动竞态**：原型 timeout 已有已知 23px 偏差；正式必须处理 hidden tab、内容高度变化、底部不可贴顶、滚动结束与当前轮判定。
6. **工具语义漂移**：D C 侧 fixture 的 `sourcesOf` 与正式 `basisLines` 不是同一数据源。应先抽正式 round→source 投影，再复用给活/历史。
7. **请求和热刷新退化**：ChangeListPanel 逐卡读取虽有请求成本，但目前是唯一家；贸然“上提读一次”会同时改变热刷新、状态和测试契约。
8. **原型删除过早**：D 仍 import A/C。正式化前必须先把共享件抽到正式模块，再删 A/B/C；不能让正式代码依赖将被删除的原型目录。

### 能否按所有权拆成互不重叠的块

可以，建议按文件所有权切成以下五块，接口先定再并行：

1. **展示/纯函数块（前端 agent）**：从 A/C/D 抽 `RoundShell/UserBubble/ProcessSteps/ThinkingStep/RoundReply/Sources`；迁移 `diffLayout`、`longChange` 到正式共享位置；不碰 runtime、API、session。
2. **活脉络容器块（agent 所有人）**：改 `CollabThread.tsx`，保留 AG-UI、probe、pendingAsk、failure、mergeRounds、activity；只替换 transcript 的 round projection。所有权与展示块的边界是 `Round`、`ChatFailure`、`Decisions`/render callback。
3. **历史目录/只读块（agent 所有人）**：改 `CollabHistory.tsx`、`transport.ts`/`rounds.ts` 的读取投影；负责按章/按时间、三个筛选、当前章定位、只读 rail；不 import Composer，不写作品。
4. **写入/变更卡块（变更清单所有人）**：改 `ChangeListPanel.tsx` 或抽 `ChangeListTab` 可嵌入展示；负责 diff 卡、预览、adopt/reject/retry/point/热刷新；不拥有 runtime。
5. **宿主接线/测试块（VariantAWrite 所有人）**：改 `VariantAWrite.tsx` 传递 focus/current thread/continue/Composer 联动；同步扩展 `collab-history.test.tsx`、`multi-thread.test.tsx` 与相关组件测试。

这些块只有在共享类型/回调先定好后才真正互不重叠；否则最容易发生的是展示块复制 ChangeListPanel、历史块复制 rounds parser。

### 推荐先后

1. **先做数据与合同盘点**：确定真实 `Round` 如何得到 `createdAt`、每轮 change item 状态如何由 `setId/threadId` 关联、三筛选的精确定义；为 transport/rounds 写测试再实现。
2. **先迁纯函数与展示零件**：将 diff 判据、长改动、思考 5 行、tool/source 投影放正式共享模块，保持 A/C 原型暂时可打开；给纯函数补迁移测试。
3. **改只读历史**：在不碰 Composer/runtime 的前提下接真实历史，先完成按章/时间、三筛选、当前章定位和只读 rail；先把 `collab-history.test.tsx` 的既有安全守卫跑通。
4. **改活脉络**：把 D 的一轮布局接入常驻 `CollabThread`，验证 streaming/running/pendingAsk/probe/failure 不丢；再接 rail 的真实滚动校正。
5. **接变更卡写入**：将 D 卡外壳接回 ChangeListPanel，先验证 adopted 只在写成功后发生，再接长改动正文预览。
6. **改宿主与全量测试**：由 `VariantAWrite` 完成继续/收历史/Composer 联动；补导航和筛选测试，跑 typecheck、build、verify。
7. **最后删除原型 A/B/C**：确认正式代码、测试、文档不再 import `frontend/src/prototypes/collab-history/a|b|c`，再删除原型目录；D 自身也在正式功能验收后清理。
