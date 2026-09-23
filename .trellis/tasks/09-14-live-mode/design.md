# Live mode：设计初稿

> 状态：作者已定，等协作栏合入 main 后开工。
> 旧稿留痕：下方原「待作者定」选项已由作者 / CONTROL 于 2026-09-14 定稿，原推荐保留在删除线中。
> 基线：协作栏 D（含 BU-B/BU-F）合入后的 `main`。本稿读代码以 `collab-sidebar-d` 已提交代码为准；live mode 不在协作栏未验收、原型未删前接入。
>
> 现状依据：`research/live-mode-survey.md`。路径与行号均指当前协作栏基线附近的正式代码；合入后若行号漂移，以符号和合同为准重新核对。

## 1. 目标与边界

Live mode 是**候选变更的只读投影层**，不是另一条写入路径：AI 产生提议后，作者看到主界面上的红删绿增；作品、`planWork`、变更条目状态都不因显示而改变。作者仍只能在协作卡上应用 / 放弃；只有现有写入真正落盘后才是「已采纳」。

第一版覆盖七类界面：正文、章节列表、节拍、章纲 / 卷纲、时间轴、卡面版本、故事计划节点。普通模式继续保留今天的行为：主界面显示未应用稿；作者从侧栏点某条提议时，显示该条同样的 diff 预览。

不做：在 live overlay 中直接编辑、用客户端临时修改冒充作品写入、复制一套提议状态、复制 `model.project()`、让历史只读对话获得写能力、在协作栏 D 之前提前接 live。

## 2. 现有能力与承重边界

- 正文单条预览已有完整骨架：`ChangePreviewTarget` 在 `frontend/src/types.ts:184-189`，session 的 `toggleChangePreview` / `clearChangePreview` 在 `frontend/src/session.tsx:3904-3947`，`PreviewManuscript` 在 `frontend/src/variants/PreviewManuscript.tsx:12-19` 保证不可编辑，横幅在 `frontend/src/variants/UnifiedSidebar.tsx:228-240`。live 应扩展其“目标 + 只读 + 退出”思想，但不能把单条正文预览直接硬扩成所有 proposal。
- 提议的唯一状态与动作家仍是 `ChangeListPanel`：`frontend/src/agent/ChangeListPanel.tsx:105-126,687-725,849-927`；live 只消费 item、`ChangeApply` 和宿主提供的定位回调。
- 13 类实际写法由 `frontend/src/changeList.ts:138-216` 描述；live 的 `LiveTarget` 必须从这些写法映射，不从页面标题或正文关键词猜目标。
- 协作 D 的轮次会保留 `proposedItemId`、过程与导航条；live 监听提议到达即可，但不把 live 状态塞进 `CollabRound`。`CollabThread` 继续拥有 AG-UI runtime、`send`、失败和活动通知；live 编排在更上层的 session / 宿主。
- 历史只读仍是结构隔离：`CollabHistory` 不得 import `Composer`、runtime、probe、pendingAsk 或撤回写入。只读历史打开的卡不启动 live、不提供应用或继续修改。

## 3. 合同

### 3.1 Live 状态

```ts
type LiveModePreference = "enabled" | "disabled"; // 持久化的默认偏好

type LiveSessionState =
  | { kind: "ordinary"; reason: "disabled" | "exited" | "settled" }
  | { kind: "showing"; itemId: string; target: LiveTarget; since: number; highlightKey: string }
  | { kind: "waiting"; itemId: string; target: LiveTarget; queuedAt: number }
  | ~~{ kind: "locked"; itemId: string; target: LiveTarget; since: number }~~;
```

> **2026-09-18 CONTROL 定：四态合成三态（`ordinary / waiting / showing`），`locked` 那一支删掉。**
> 「锁定」由 `showing` 派生：画着 diff 就该锁住作品，两者不可能分家（prd「显示 diff 的内容不能打字」）。
> 留着它就是留一个能自己漂的状态——两处代码分别改写 `showing` 和 `locked`，迟早出现「画着 diff 却能打字」（作者的字写进一份没落盘的稿子里）或者「什么都没画却改不了字」（作者只会当成卡死）。L1 落地成 `liveIsLocked(state) === (liveKind(state) === "showing")`（`frontend/src/liveMode.ts`）。
>
> 同理，三态本身在 L1 里也**不存进状态**，由 `liveKind()` 从队列与「正在亮的是第几条」算出来：存一份就要维护一份，而它没有自己的信息。这一支联合体描述的是界面看到的形状，不是 reducer 里的存法。
>
> **队列规则五条（前端定，CONTROL 2026-09-18 照准）**：① 新一轮（`round`）只放开「本轮别自动跳」，不清队列；② 「手动亮一条」（`picked`，作者点侧栏的卡）不置 `manual`；③ 普通模式下 `picked` 只留这一条；~~退出后在偏好仍开启时，picked 先恢复当前 thread 的完整 pending 队列，再选中被点项~~ → 偏好开着时点卡 = 进入预览（`entered`，首次打开后也一样，09-23），此刻算队列、再选中被点项；④ 队列项记录 `revealedAt` 与 ~~`settled`~~ `outcome`（09-23：处理过的留在原位，不再是「跳过它」的标记），胶囊不显示未看提示；⑤ 前进 / 后退按到头也算作者接管本轮。
>
> **已处理的那一条只由 `settled` 说了算**（CONTROL 2026-09-18 拆出：原先「置 `settled`」和「把光标收回 -1」是两道等价闸门，拆掉任一道测试都还绿）。现在 `settled` 只置标记、**不动光标**：应用完当前这一条再点前进，去的是下一条而不是队首；这一处画不画、锁不锁、拦不拦下一条，统一由 `liveShowing()` 一处回答。

作者修订：持久化偏好与当前预览会话分开。设置页/协作栏的勾选是全局偏好；胶囊「退出」只结束当前预览，立即清 overlay、解锁并取消 wake timer，不写 `liveModeEnabled=false`。偏好仍保持勾选，但退出后不自动跳；直到作者点击 proposal 卡，session 从当前对话 pending 快照恢复完整导航并把点击项选中（09-23 补：首次打开 / 换对话之后点卡也走这一条，见文末「2026-09-23 接管收口」）。普通单卡预览不写偏好。设置主动关闭仍然有效：它结束当前预览并阻止新提议进入 live。

### 3.2 目标合同

```ts
type LiveTarget =
  | { kind: "chapterText"; itemId: string; chapterId: string; anchor: TextAnchor; before: string; after: string }
  | { kind: "chapterList"; itemId: string; anchor: ListAnchor; change: ListChange }
  | { kind: "beat"; itemId: string; chapterId: string; beatId: string; anchor: TextAnchor; before: string; after: string }
  | { kind: "outlineNode"; itemId: string; nodeId: string; pathBefore: string[]; pathAfter: string[]; change: NodeChange }
  | { kind: "timePoint"; itemId: string; timePointId: string | null; change: TimePointChange }
  | { kind: "cardVersion"; itemId: string; cardKind: "concept" | "relation"; cardId: string; at: string | null; change: FieldChange }
  | { kind: "planNode"; itemId: string; nodeId: string; pathBefore: string[]; pathAfter: string[]; change: NodeChange };
```

> **2026-09-18 CONTROL：这七支不够，也多了一支。** 现在协作栏能出 29 类提议（`research/l0-frontend-baseline.md` §1）：缺节拍自己那六类（id + 正文里的 UTF-16 偏移，不是 `TextAnchor`）、资料卡（`materialId`）、写作守则（`ruleId`，在设置框里）、关系卡（两端概念卡 id + 关系 id）、拆 / 合四类的前后结构（`preview.before` / `after`）；`outlineNode` 那一支**没有任何提议会改纲目**，删掉（大纲页只画章行的影子）。逐类落点与要补的支见 `implement.md` §2、§4。

`TextAnchor` 必须由 proposal 的章节 / 节拍身份与稳定上下文构成，不能只保存屏幕 index；在定位失败时不渲染假 diff，回退为侧栏提示「找不到这一处」。所有目标带 `itemId`，所有可点击 diff 片段带 `data-change-item-id`，点击后通过宿主回调定位协作轮和提议卡。

结构目标只描述候选层，不写入 `planWork`。`cardVersion` 的显示必须调用 `model.project()` / `versionAt` 的现有投影，不在 live 中复制投影算法。

### 3.3 事件合同

提议到达分三阶段：

1. AG-UI 工具结果 / 当前 round segment 出现 `proposedItemId`：建立 `waiting`，可以准备导航，但不假定条目已可读。
2. 变更集重读拿到对应 item 与 `ChangeApply`：构造 `LiveTarget`，进入展示队列。
3. 目标组件确认锚点存在并完成渲染：进入 `showing` / `locked`，主界面才显示正式 diff。

不能从回答正文反推提议，也不能在变更集尚未落库时画一个没有侧栏卡的绿 diff。重读沿用现有 change-set 读取与协作活动刷新路径（`frontend/src/api/writes.ts:1585-1598`）。

## 4. 七个界面的 diff 画法

### 4.1 正文

沿用章节正文的 `diffChars` / `diffLayout`：删除红底加删除线，新增绿底；结构上仍在原段落位置，纯追加显示为原文后绿字。段落锚点由章节 id、提议记录的前后文和唯一匹配组成；多处匹配或找不到时不强行落点。点击任一红绿片段定位侧栏卡。显示期间正文 contenteditable、段落操作、快捷编辑全部锁定；退出或应用 / 放弃后恢复。

### 4.2 章节列表

字段改动在行内逐字 diff。新增：原位置留一条淡绿插入行；删除：原位置留红色幽灵行；移动：原位置红影 + 新位置绿影，中间不把整棵列表重排成“看似已经完成”。列表仍显示真实作品顺序，候选位置仅是 overlay。锁定导航点击、折叠、拖动与删除按钮，允许点击 diff 进入协作卡。

### 4.3 节拍

节拍与正文共用章节文本时，沿用正文 diff，并保留节拍边界线；节拍范围能唯一重映射才显示局部 diff。范围漂移、跨段或无法唯一映射时显示“原节拍 / 修改后节拍”上下对照，并把整处标为不可直接定位。节拍编辑、拖选、分割、合并全部锁定。~~作者定稿：live mode 本期不做节拍独立提议；节拍跟着正文改动显示。节拍单独提议挪到 AI 工具提案 E2「章节与节拍的提议」另案。~~ **2026-09-18 作废**：E2 已交（节拍有了新添 / 删 / 挪 / 改范围 / 拆 / 合六类独立提议），作者补定「节拍界面也要画」（`prd.md`「作者补定（2026-09-17，开工时）」）。节拍既跟着正文改动显示，也画节拍自己那六类的 diff。

### 4.4 章纲 / 卷纲

节点正文用红删绿增。新增节点显示在候选插入槽的绿卡；删除显示原节点和受影响子树的红幽灵；移动同时画原路径红占位、新路径绿占位。真实树不变，不能因显示候选节点而改变折叠和排序。锁定 textarea、拖拽、插入、删除、节点编辑面板。

### 4.5 时间轴

新增时刻：绿色候选节点和连接；删除：红色幽灵节点，级联影响以收束提示显示并可点回卡；移动：原位置红影 + 新位置绿影；标题 / 描述改动在节点卡内逐字 diff。候选连接不进入真实时间树。依赖对象无法确认时只显示条目级摘要，不猜复原后的整棵树。锁定拖拽、插入、删除和编辑。

### 4.6 卡面版本

在卡片当前显示位置显示“当前值 → 提议值”上下对照或字段逐字 diff；若 `at` 非空，明确显示对应故事时间。不得把候选 snapshot 写入真实卡片，也不得把提议的历史版本误当作当前投影。卡片字段编辑、版本新增 / 删除与时间区间控件锁定；目标不存在时只显示侧栏状态。

### 4.7 故事计划节点

节点正文逐字 diff；新增 / 删除 / 移动使用树内绿插入、红幽灵与双路径占位。只展示局部路径和受影响引用，不复制整棵计划树。`planWork`、`textRefs`、父子关系和同级顺序均来自现有模型 helper；节点 textarea、拖动、插入、删除、对应正文入口锁定。

## 5. 锁定状态机

统一由 session 暴露 `isLiveLocked(target)` / `liveExit()` / `liveSettle(itemId)`，页面只消费守卫，不各自维护“是否只读”。锁定范围覆盖：`contentEditable`、textarea / input、拖拽源、drop band、插入 / 删除 / 重排按钮、会修改 session 的快捷键和命令式入口。键盘焦点仍可进入“退出 / 应用 / 放弃 / 打开协作卡”等安全操作；锁定不是 CSS `pointer-events: none`，因为它挡不住键盘和命令式写入。

状态转移：

```text
ordinary --手动打开--> armed
armed --proposal 可读--> waiting
waiting --目标可定位--> showing/locked
showing --同目标内容变化--> showing（更新 highlightKey，重新高亮）
showing --最短停留未到--> waiting（排队，不跳）
showing --最短停留已到且有下一条--> waiting
showing --应用/放弃成功落盘--> ordinary 或下一条
任何状态 --退出--> ordinary（清空 live 队列与当前锁）
任何状态 --目标丢失/条目收口--> ordinary 或下一条，并提示原因
```

`ordinary` 下侧栏手动点一条提议可以进入“单条预览”，但这不等于重新打开自动 live 队列；单条预览沿用 `ChangePreview` 的退出语义。

## 6. 流式编排与最短停留

live 编排器维护严格按 proposal 产生顺序的队列，每项为 `{ itemId, target, arrivedAt, contentFingerprint }`。同一 item 的更新合并，不重复排队。顶部 navigation 胶囊显示后退 / 当前处数 / 前进 / 退出；作者点过后退或前进，本轮停止自动跳，新提议照样排队但不显示未看提示，下一轮恢复自动跳。

- 第一条可读且可定位的提议立即跳转。
- 每条至少展示约 5 秒；精确值由具名常量 `LIVE_MIN_DWELL_MS = 5000` 表达。它只约束跳转节流，不约束写入。
- dwell 期间后续提议进入队列；当前 item 的 diff 内容发生变化时更新 fingerprint 并触发一次 CSS 高亮，但不重置作者已经看到的内容，也不靠定时器决定正确状态。
- 跳转使用现有跨页导航 / 统一滚动容器；完成导航后由下一帧或 `scrollend` 校正落点。不能以固定 timeout 作为落点正确性的唯一保障。
- 退出立即取消队列、移除 overlay、解除锁定；未处理提议仍在侧栏待定。
- AG-UI 断流 / 变更集读取失败不造假 diff；显示现有失败 / 读取告示，队列中该项标为不可定位，可继续处理其他项。

## 7. 点击联动与继续修改

主界面 diff 片段带 `itemId` 与目标锚点。点击执行：打开 / 展开协作栏，定位对应 thread 与 round，定位并短暂高亮该提议卡；活对话可切到“回复”页签并保留现有 D 导航条定位。历史只读对话不提供写按钮。

“在此基础上继续修改”不是直接改作品，也不是“仍然应用”。它应：

1. 保存原 item id、thread id、当前 proposed-after 和界面目标；
2. 在侧栏卡上打开一段作者补充说明输入；
3. 用原提议作为 agent 的基准上下文，发送 follow-up；
4. 新提议生成新的 item id，并带 `derivedFromItemId` / parent 关系；旧条目保留，仍由作者单独决定。

第一版不允许作者直接在锁定的主界面上改 diff 局部；作者只输入补充说明。这样不会把未落盘的编辑结果误当成作品，也避免前端拼装一套隐式 proposal。后续若开放局部编辑，必须新增明确的“修改后候选文本”合同与冲突判定。

## 8. 开关与持久化

设置页与协作栏只有一个共同的全局偏好开关。胶囊退出只结束当前预览，不关闭该偏好；设置主动关闭仍会结束预览并阻止新提议。

- 全局设置持久化 `liveModeEnabled`，默认 `true`；两处都调用同一 settings API，位置在设置页的“协作 / 显示”，沿用 `frontend/src/settings/SettingsModal.tsx:33-44,147`、`settings/store.ts` 和 settings API 的读写边界。
- ~~初稿原方案：session 持有 `liveSessionActive` 与 `liveExitedUntilEnabled`，退出只改变 session。~~ **CONTROL 2026-09-14 按作者定稿推翻**：不另存 session-only 覆盖；退出直接写全局关闭状态，故刷新后仍普通。
- 协作栏的「打开 / 退出」与设置页是同一个开关，不是两套状态。

设置写入不能复用作品包写入；若现有 settings DTO 没有字段，需要同步后端 settings schema、API 与生成类型。live 的运行队列、当前目标、锁定状态不进作品包历史快照。

## 9. 与协作栏 D 的先后

1. 先完成 B1–B6、BU-B/BU-F，作者在 5174 / 真后端验收；再合入 `main`。
2. B7 删除 A/B/C 与 `/proto`，确认正式代码不再依赖原型。
3. 在合入后的 main 上先抽共享 `ChangeDiffView` / `LiveTarget`，把 D 的侧栏“前→后”和 live 的主界面 diff 指向同一 diff 纯函数与 item 合同。
4. 先做正文 MVP，再做列表 / 树、节拍、时间轴、卡面版本；最后接设置和复杂的多提议编排。
5. 不在 D 的 `CollabRound` 内写 live 队列；D 负责展示和定位，session / 宿主负责跨页面状态与锁定。

## 10. 已定口径与历史选项

以下八项已在 2026-09-14 定稿；删除线保留初稿推荐与被推翻口径。

- 结构类：作者 2026-09-14 亲自选「原位置红影 + 新位置绿影」；~~初稿推荐相同~~（推荐被作者确认，未推翻）。
- 节拍：作者 2026-09-14 亲自选本期不做独立提议；~~初稿“能定位就显示、否则降级”~~被作者推翻，因为独立提议归 E2。
- 七个界面：CONTROL 2026-09-14 按作者原话“这些都要有配套 diff”定为本期全做，作者可改。
- 开关：CONTROL 2026-09-14 定为设置页与协作栏两个入口、同一个全局持久化开关，作者可改；~~初稿“session-only 退出覆盖”~~被推翻。
- 删除 / 挪动：CONTROL 2026-09-14 定只画候选层、真实数据不动，作者可改。
- 顺序：作者 2026-09-14 原话“每出一条就跳到一条”，CONTROL 按此定严格按产生顺序，作者可改。
- 继续修改：作者 2026-09-14 亲自选两版并排、同组候选、采纳一版自动作废另一版；`derivedFromItemId` 只追溯。
- 胶囊：CONTROL 2026-09-14 定、作者可改：默认自动跳；作者手动后退 / 前进后本轮停止自动跳，新提议排队显示「还有 N 处没看」，下一轮恢复。

## 11. 已定口径的原选项留痕（已关闭）

以下合并了调研中未决项与 PRD 末尾三问。每条都用作者会在屏幕上看到的说法；纯机制（如候选层不写 `planWork`、历史只读不写）已在上文直接定下。

### A. 各界面的具体画法

**选项：**
1. **原位置双影（推荐）**：原位置留红影，新位置留绿影；列表 / 树 / 时间轴都不真的重排。
2. 先显示“原文 → 修改后”上下两块：结构变化只在侧栏看，主界面不画位置。
3. 直接按修改后排版，再用红绿标出变化：最像“已经应用”，但容易让作者失去原位置。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：作者能同时看见“从哪里来、要到哪里去”，也不会把未应用候选伪装成作品现状。

### B. 节拍要不要单独的提议

**选项：**
1. **先不新增（推荐）**：能定位到节拍就沿用正文提议，不能稳定定位就回侧栏。
2. 新增“节拍提议”：每个节拍单独出一条卡和一套写入合同。
3. 节拍只跟着正文显示，不允许单独点到节拍。

~~原推荐：1。~~ **作者 2026-09-14 定稿：本期 live mode 不做节拍独立提议**；节拍跟着正文改动显示，节拍单独提议移至 AI 工具提案 E2。原理由保留：当前提议合同已经有章节文本，先避免同一段正文出现两套状态。

### C. 章节列表和卷纲是否本期纳入

**选项：**
1. **本期纳入，但先做字段与位置候选层（推荐）**：新增 / 删除 / 挪动用双影，不写真实树。
2. 本期只做正文、故事计划节点和时间轴，其余后续。
3. 全部界面同一批交付。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：PRD 明确要求每个界面都有 diff；候选层能先满足可见性，又把高风险写入留在现有应用路径。

### D. 默认开关记在哪里

**选项：**
1. **全局默认 + 本次会话退出覆盖（推荐）**：设置跨作品，点退出后直到手动打开。
2. 每本作品各自记住默认值。
3. 只记浏览器会话，不进设置。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：作者说开关放设置且退出后持续普通模式；全局偏好和本次退出是两个不同意思，不能互相覆盖。

### E. 删除 / 挪动是否允许主界面候选预览

**选项：**
1. **只画红绿候选层（推荐）**：真实树不变，严格只读。
2. 先在内存中应用候选，退出时恢复。
3. 删除 / 挪动只在侧栏显示，主界面不画。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：内存应用也会碰到级联、回滚和退出恢复；候选层足以让作者看懂位置变化，不会制造第二个作品状态。

### F. 多条提议同时到达怎么跳

**选项：**
1. **严格按产生顺序（推荐）**：每条至少停 5 秒，后一条排队。
2. 同一界面合并后一次展示，不同界面再按顺序跳。
3. 只跳第一条，其余由作者手动点侧栏查看。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：作者原话是“每出一条就跳到一条”；合并会隐藏每条提议的产生和变化。

### G. 「在此基础上继续修改」能否直接改 diff 局部

**选项：**
1. **先只写补充说明（推荐）**：主界面锁定，卡上输入一句话，agent 以提议为底稿重出。
2. 允许在 diff 上直接改出候选文本，再发送给 agent。
3. 直接把局部改动写进作品，再让 agent 继续。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：作者要求显示 diff 时不能改字；补充说明能表达意图而不把未落盘内容伪装成作品。

### H. 删除 / 移动的级联影响在主界面展开到什么程度

**选项：**
1. **主界面画直接目标，侧栏看完整级联（推荐）**。
2. 主界面展开所有受影响对象。
3. 主界面只显示“将删除 / 移动”一句，不画连接和占位。

~~原推荐：1。~~ 作者 / CONTROL 已定其他口径；原理由：级联数据最容易超出当前页面，完整信息已有提议卡 / 侧栏；主界面保持可读。

## 12. 决策清单（纯机制，当前直接定）

- Live overlay 永不修改 `planWork`、作品包或变更状态；候选结构只画在 overlay。
- 所有目标以 `itemId` 为唯一联动键；禁止按标题、正文关键词或列表 index 猜提议。
- `ChangeListPanel` 是应用 / 放弃 / 重出 / 撤回的唯一动作家；live 不复制状态。
- `model.project()` / `versionAt` 是卡片投影唯一来源；live 不实现第二套时间投影。
- 工具结果、变更集可读、目标可定位是三个阶段；未读到 item 不画正式 diff。
- 最短停留是展示队列规则，不是写入守卫；跳转落点用下一帧 / `scrollend` 校正，不靠固定 timer 证明正确。
- 退出清空 live 队列并解除锁定；未处理 proposal 留在协作栏，不能因退出而丢失。
- 只读历史不启动 live 写链，也不出现应用 / 继续修改按钮。

## 2026-09-21 重开初始化修订

替换旧「不补亮」合同（见 PRD 修订）：退出保留当前对话 pending 定位缓存，清 arrived/fired 运行账；~~设置 false→true 先完成 enable，再将定位缓存全部作为 arrived 送入原状态机~~（09-23 撤：当成「到达」逐条送，每一条都会问一次「该亮谁了」——整批旧卡被自动轮播，作者点第二张时屏幕先闪到第一张、把它记成看过留下浅影。改成 `entered` / `restored` 整批只插不跳，见文末）。rank 仍来自 ChangeListPanel 的 ordered；不另造排序或候选规则。初始化必须在 enable 的计时清理之后，否则递归 proposed 建的定时器会被外层取消。

settled 删除缓存（重复通知幂等）；threadPin 身份变化清缓存与旧队列；round 不清同一对话 pending。缓存是已加载面板的定位快照，不是后端全库索引。首次加载历史不伪造 onProposed，本次只改变显式重开语义。

### 重开复验时序修订

thread 清账在 layout effect 完成，早于子级 ChangeListPanel 的 passive 定位上报，避免新 thread 同次提交的缓存被父级误清。~~显式重开标记持续到退出或切 thread~~（09-23：并进状态机的 `open`——「这一次预览的队列算过没有」），让同一对话晚到的 pending 定位也进入这一次的队列；初次挂载及新 thread 默认仍要求 arrival + located，不自动补亮历史。独立红/绿结果见 `research/reopen-regression.md` 末节。

## 2026-09-23 接管收口（前端接手 Codex 的在途改动）

合同见 PRD「预览的队列」一节。这里只写怎么做、为什么这样做。

### 首次不补亮（CONTROL 09-23 第 5 条）

**首次打开页面、换到另一段对话时，历史待处理一条都不自动进队、不自动跳、不出胶囊、正文不锁。** 面板把这条对话读回来、逐条报「定位」，会话只记进目录（`liveCardsRef`），不当成「到达」。总数对不对是**点卡那一刻**的事：点卡进入预览时整批算进来。

~~Codex 09-22：settings 读回来、live 开着，就把面板定位到的全部 pending 当成到达（`liveInitialPendingRef`），并在换对话时重新布防~~——一打开页面就被历史提议拽着走、正文被锁；这是拿「一打开就锁住正文」去修「总数不对」，改过头了。它也是 live-switch 那 2 条红的来源。

### 队列：进入时算一次，处理过的留在原位

- 状态机多了 `open`（这一次预览的队列算过没有）和每一处的 `outcome` / `streamed`。`entered`（点卡、AI 提新的而预览没开、设置里重开）整批放进这一次的队列；`restored` 补面板晚到的；两者**只插不跳**，走同一个 `enqueue`（和 `proposed` 共用插队 / 并版规矩）。
- **只有流过来的（`streamed`）会被自动跳到**。整批算进来的旧卡永远不自己亮——否则新一轮一开头屏幕就先被拽去最早那一张旧卡。
- 处理结果走 `decided`：原位换结论和画法，光标不动、不往下跳。前进 / 后退不跳过有结论的。画不出来的那一处（定位不住、已放弃……）`target` 为 `null`：照样占位置、不画、不锁，胶囊上一句话（`liveNote`）。
- 离开 = `exit`（胶囊「退出」、横幅「退出预览」都走它）；下一次 `entered` 只收待处理的，所以处理过的自然不在了。面板自己收摊（采纳走到终点、亮着的那一条不再待处理）改走 `releasePreview`：预览开着时什么都不做——混成一个口子，在侧栏里应用一条预览就整个关了。
- **旧消息不许覆盖结论**：每张卡底下各挂一个面板、各读各的清单。一张卡被采纳，只有它自己那个面板先重读；别的面板照旧清单再报「它待处理」。目录里记过结论的，再收到待处理一律丢掉（后端状态只会从待处理走向有结论）。

### 「已应用」画什么、底用哪一份

- `liveAppliedTargetOf`（`liveTarget.ts`）按采纳记录画：正文找「前文 + 新文 + 后文」全章恰好一处（和 `assessUndo` 同一把尺），底是把新文换回旧文的那一份；节点正文 / 卡面描述比当前值是否还等于 `after`。对不上回 `null`。结构族今天回 `null`（只标不画）：影子层的画法是按「还没采纳」设计的，采纳之后真实列表已经变了，照原样画会重影或落空——另派。
- **diff 的底和拼预览的是同一份字**（`ChangePreviewTarget.base`）。~~`PreviewManuscript before={屏幕上此刻的正文}`~~：预览是用快照拼的，底却是现在的正文；同一章前面一条刚被应用、这一条位置没挪时，两边差出的那一截被画成「要撤回」（CONTROL 09-23 D）。定位报上来时「画法没变、底变了」走 `retarget` 悄悄换新底，不记「这一处变了」。

### 胶囊上批阅

- 批阅只有一个口子：`agent/cardDecisions.ts` 的 `decideCard`。侧栏卡上的按钮和胶囊上的按钮都调它；卡片挂一个 `LiveDeckSlot` 把自己的入口登记给会话，胶囊按光标所在的那一条取。判据用模块探针拦 `decideCard`，问两处各调没调。
- 放弃的理由框挪进 `agent/RejectNote.tsx`（自带文字状态、自动聚焦、Esc / ⌘Enter），卡和胶囊用同一个组件。
- 胶囊上四颗都是图标 + `aria-label`，宽窄都一样：写成字要宽出 190px 上下，碰撞检查那个框（`CAPSULE_WIDEST` 440）和 1280 档的零碰撞表就得重量；图标多 80px 上下，还在框里（e2e 实量）。
