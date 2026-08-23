# 状态评估报告：08-15-relation-cards-injection

> 作者：Feature Coordinator（worktree `relation-cards-injection`）
> 日期：2026-08-23
> 本轮未派发 worker、未写业务代码、未 commit。

---

> **先看第 8 节**：那里逐条列出了我在这份报告里做出的全部决策，等你同意才生效。

## 0. 环境与基线事实

| 项 | 状态 |
| --- | --- |
| `task.py start` | 已执行，active-task 指针 = `.trellis/tasks/08-15-relation-cards-injection`；状态本来就是 `in_progress`，未翻转 |
| `.trellis/.developer` | 已补：`name=froyo` / `initialized_at=2026-08-23T19:07:04.928734` |
| `frontend` 依赖 | `npm ci` 完成（exit 0） |
| `npm run typecheck` | **通过** |
| `npm run test:run` | **通过** — 10 files / 303 tests |
| `npm run build` | **通过** — 361.30 kB js / 48.71 kB css |

**一条需要更正的前提**：brief 里说「4 个实现提交直接落在 `main` 上」。实测 `git rev-parse HEAD main` 两者都是 `c5e98d0` —— 本 worktree 的分支 `relation-cards-injection` 与 `main` **指向同一个提交**，4 个提交同时在两条 ref 上。也就是说：不是「落在 main 上、分支落后」，而是「分支就是 main，还没有分叉」。派发 worker 之前需要决定是就地继续推进 `main`，还是先把 `main` 与特性分支分开（见第 6 节）。

---

## 1. 六段真实完成度（以代码为准）

总览：

| 段 | 结论 | 落点 |
| --- | --- | --- |
| 第 1 段　世界侧进入应用状态 | **已完成** | `session.tsx` |
| 第 2 段　版本轴 | **部分完成（约 85%）** | `versionRail.ts` / `VersionRail.tsx` |
| 第 3 段　存在区间与关系区 | **部分完成（约 90%）** | `TensedEditor.tsx` / `RelationSection.tsx` / `VariantA.tsx` |
| 第 4 段　「此刻」跨页与三个按钮 | **部分完成（约 15%，只有底座）** | `session.tsx:339` 一处 |
| 第 5 段　多选时间点 picker | **未开始** | — |
| 第 6 段　上下文清单 | **未开始** | — |
| 收尾 | **部分完成** | 措辞已改、三条验证命令已过 |

---

### 第 1 段　世界侧进入应用状态 —— 已完成

| 清单项 | 判定 | 证据 |
| --- | --- | --- |
| `concepts` / `relations` 进 session 状态，纳入 `planWork` | ✅ | `session.tsx:228`、`session.tsx:232` 建 state（含 `snapshots` 深拷贝）；`session.tsx:320` `planWork` 把两者并进 `Work` |
| 概念：新建、改标题 / 类型 / 描述、删除 | ✅ | `session.tsx:563` `insertConcept`、`updateConcept`、`session.tsx:584` `deleteConcept`；UI 在 `VariantA.tsx:554` `ConceptCard`（`aria-label="设定标题"` / `"设定类型"` 两个受控 input） |
| 删除概念时的确认框带上连带失效的关系数量 | ✅ | `VariantA.tsx:564-566`：`将同时失效 ${related.length} 条关系。`；测试 `WorldWorkbench.test.tsx:185` |
| 关系：新建、改类型 / 方向 / 描述、删除 | ✅ | `session.tsx:606/616/627`；UI 在 `VariantA.tsx:878` `RelationCard`（`aria-label="关系类型"` input、`aria-label="关系方向"` 有向/无向切换） |
| 描述写入目标由「正在查看的时刻」决定 | ✅ | `session.tsx:653` `writeCardText`：`timeId === null ? { description } : { snapshots: { [timeId]: text } }` |

**回看点已落实**：`planWork` 的 `useMemo` 依赖数组是 `[nodes, timeNodes, concepts, relations, chapterTimePoints, beatsByChapter]`（`session.tsx:333`），新的两个数组在里面。

**额外做到了 implement.md 没写的一条**（正确且必要）：`deleteTimeNode` 现在会把挂在被删时点上的 `snapshots` 一并清掉，并把指向它的 `existsFrom` / `existsUntil` 置空（`session.tsx:703` 附近的 `forget`）。

---

### 第 2 段　版本轴 —— 部分完成

**已完成**：

| 清单项 | 证据 |
| --- | --- |
| 横排时间点；有自己版本的点实心，其余空心 | `versionRail.ts:44` `versionRail()` 产出 `RailTick.updated`；`VersionRail.tsx` 用 `border/bg` 区分实心空心 |
| 游标标出当前查看时刻 | `RailTick.viewing` → `ring-1 ring-[#c69745]` |
| 时间点多时按文件夹折叠 | `versionRail.ts:140` `defaultFolded()`；折叠折出一个代表 tick，展开的文件夹画成 `RailBand` 横条 |
| 拨到没有自己版本的时刻：描述框只读 + 提示 | `TensedEditor.tsx:128` `readOnly={inherited}`；`TensedEditor.tsx:148` 「沿用 X 版本」＋「更新当前版本」 |
| 「删除这一刻的版本」 | `TensedEditor.tsx:169` |
| 额外：上一版 / 下一版步进 | `versionRail.ts:180` `stepUpdate()`，无更多版本时按钮 disabled |
| 额外：与上一版的字符级 diff | `VersionDiff.tsx` + `diff.ts` |

**缺什么**：

1. **「⟳ 回到此刻」是空的。** 按钮在 `VersionRail.tsx:99-113`（`aria-label="当前时刻"`），但它的 `nowId` 由调用方喂，而 `VariantA.tsx:580`（ConceptCard）与 `VariantA.tsx:894`（RelationCard）**都硬编码 `nowId={null}`**。也就是说今天点它回到的是「初始」，不是此刻；轴上的「此刻」小标记也永远落在初始那一格。这一条真正的实现属于第 4 段。
2. **游标「可拖」没做**，只能点。implement.md 原文是「游标标出当前查看时刻，可点可拖」。
3. **提示文案与 PRD 不一致。** PRD / implement.md 要求「这一刻沿用《X》的版本 · 从这一刻起改写」，代码写的是「沿用 X 版本」＋「更新当前版本」。语义等价，措辞不同 —— 需要确认是有意改写还是漏改（见第 6 节 Q3）。
4. **偏离了 implement.md 的一条明确指令。** 原文：「复用 `chronologyRows` 那套展开边界，**不要另写**」。实际 `versionRail.ts:44-127` 用 `timeOrder(work).flat` + `timeNodesInFolder` 重写了一份折叠前沿遍历（`skipDeeperThan`、空文件夹跳过），与 `chronology.ts:303` `chronologyRows()` 是同一套逻辑的第二份实现；两边的默认集合语义还是反的（`defaultRowExpansion` 存"展开的"，`defaultFolded` 存"折叠的"）。

   **我的判断**：不建议现在重写。两者的视觉语法确实不同（版本轴是横向 ticks + bands，时序图是纵向 rows），`chronologyRows` 的返回形状（`rows` + `rowOfPoint`）不带 band 信息，直接复用要先改 `chronology.ts`，风险大于收益。但这是**交叉评审必须记一笔**的重复，且将来任一侧改折叠规则时另一侧不会跟着变 —— 建议在 `.trellis/spec/frontend/` 收尾时把「时间轴折叠前沿有两处实现」写成一条已知约束。

---

### 第 3 段　存在区间与关系区 —— 部分完成

**已完成**：

| 清单项 | 证据 |
| --- | --- |
| 存在区间：两个可空时间选择器 | `TensedEditor.tsx:79-100`，`aria-label="登场时间"` / `"退场时间"`；复用 `PickerHost` 的 `kind: "time"` |
| 空值语义分两端 | `PickerHost.tsx` 新增 `unbound?: "initial" \| "forever"`，起点空 = 初始、终点空 = 结束；测试 `WorldWorkbench.test.tsx:157` |
| 概念卡内的关系区：对端、类型、方向、此刻状态 | `RelationSection.tsx` 全文；`relationFacing()`（`model.ts:1208`）负责「从我这端看箭头朝哪」 |
| 就地新建关系；建完两端都看得见 | `RelationSection.tsx:33` `addRelation` 走新的 `kind: "concept"` picker（`pickers.ts` `conceptPickerRows`，带 `exclude` 防自连）；测试 `WorldWorkbench.test.tsx:237/252` |
| 设定列表切换「按概念 / 按关系 / 此刻」 | `types.ts` 新增 `SettingView`；`VariantA.tsx:628` `SETTING_VIEWS`；`VariantA.tsx:644` `SettingList` |
| 「此刻」这一档分三组列出全部设定与关系 | `VariantA.tsx:761-800`，`NOW_GROUPS` = 成立 / 尚未出现 / 已不成立，概念与关系同列；测试 `WorldWorkbench.test.tsx:280/296` |
| 额外：列表排序（按标题 / 按分类 / 按登场时间） | `VariantA.tsx:676` `byEntrance` |

**缺什么**：

1. **PRD 的「存在区间下方一行显示当前查看时刻下的投影结果」没有独立那一行。** 今天只在 `state !== "active"` 时才有反馈（`TensedEditor.tsx:107-124` 把描述框换成「此刻这个设定尚未登场 / 已经退场」的关闭态）。`active` 时没有任何一行写「成立」。作者在成立态下看不到「投影结果」这个概念本身。属于 PRD 验收条目缺一半。
2. **关系卡的关系区是单向的**：概念卡上有关系区，关系卡上没有「这条关系连着的两个概念各自还有什么关系」—— PRD 没有要求，不算缺，仅记录。

---

### 第 4 段　「此刻」跨页与三个按钮 —— 部分完成（只有底座）

**已完成的只有一条，而且是死的**：

- `session.tsx:339` 建了 `nowTimeId`（`currentStoryTime(planWork, {chapterId, beatId}, timeOverride)` 的 `.id`），并挂进了 context value（`session.tsx:755` / `985`）。
- **但全仓库没有任何消费者**：`grep -rn "nowTimeId"` 只命中 `session.tsx` 自身三处（定义 / memo / context）。`VariantA.tsx:580` 与 `:894` 都传 `nowId={null}`。

**未做的六条**：

| 清单项 | 判定 | 说明 |
| --- | --- | --- |
| 「此刻」只读显示在全局顶栏 | ❌ 未开始 | `VariantA.tsx:38` `TopBar` 里只有作品名 + 三个 surface 切换，没有时间显示 |
| 世界观页 / 时间轴页各有自己的查看时间，默认等于此刻；拨开后顶栏提示偏离并可一键回去 | ❌ 未开始 | `worldTimeId` 初值硬编码 `"t3"`（`session.tsx:203`），与 `nowTimeId` 无关；顶栏无偏离提示 |
| 时间轴页「⟳ 此刻」 | ❌ 未开始 | `TimelineWorkbench.tsx` 在 `95b8459..HEAD` 的 diff 里**完全没有改动** |
| 时间轴页详情补 `cardsAppearingAt` / `cardsEndingAt` 两组 | ❌ 未开始 | 两个函数在 `model.ts` 中**不存在**；`TimelineWorkbench.tsx:685` 只有「此刻改变的设定与关系」一组（`cardsChangingAt`，`model.ts:1230`） |
| 节点树「⟳ 此刻」（含 A/B/C 三种情况） | ❌ 未开始 | `ChronologyWorkbench.tsx` / `VariantA.tsx` 的计划页均无此按钮 |
| 计划节点 picker（TreePicker 第三处复用） | ❌ 未开始 | `PickerHost.tsx` 只有 `time` 与新增的 `concept` 两种 `PickerRequest` |

**回看点未落实**：「拨动世界观页的查看时间**不得**影响创作页的清单。这条要有测试。」——`grep worldTimeId variants/*.test.tsx` 无命中，没有这条测试。今天靠「两个 state 本来就是分开的」侥幸成立，没有回归保护。

**⚠️ 一条会误导后续 worker 的测试**：`WorldWorkbench.test.tsx:322` `it("offers a way back to whatever moment the manuscript is at")` 的注释写着「光标在第三章，推出来的此刻是青绫抵司」，但断言只检查按钮点击后变 disabled —— 在 `nowId={null}` 的当下它也成立（回到了「初始」）。这条测试**现在因为错误的原因通过**，而且第 4 段把 `nowId` 接对之后它还会继续通过。派 worker 时必须点名要求把它改成断言具体时刻。

---

### 第 5 段　多选时间点 picker —— 未开始

`variants/TreePicker.tsx` 在 `95b8459..HEAD` 的 diff stat 里**没有出现**，签名仍是单选：`selectedId: string | null` / `onPick: (id: string) => void`（`TreePicker.tsx:13/22/23`）。多选、实心/空心、「← 此刻」标记、转折默认双选、「重置默认」六条全部未做。

唯一沾边的是第 3 段顺手加的 `conceptPickerRows`（`pickers.ts`），证明 TreePicker 复用第三处/第四处的路已经走通，但那是单选。

---

### 第 6 段　上下文清单 —— 未开始

- `buildContextList` / `projectCard`：全仓库 grep 无命中，**两个函数都不存在**。
- `VariantAWrite.tsx` 在本次 diff 里没有改动。右栏「正在参考」仍是原型形态（`VariantAWrite.tsx:680-780`）：直接渲染 fixture 的扁平 `session.context`（`ContextItem` 类型见 `types.ts`，只有 `kind / title / excerpt / included`），一个 `toggleContext` 开关，一个不接任何逻辑的「预览实际上下文清单」按钮。
- 五区、＋加入其他、逐项说明、图钉、重置 / ✕ / ⟲、稀疏覆盖、按章补足预算、送出措辞、`◷ 时间点名` 版本标签、「＋ 加入大纲」占位 —— **十一条全部未做**。

这一段是本任务的目的地，也是剩余工作量的大头。

---

### 收尾

| 项 | 状态 |
| --- | --- |
| 界面无「基线」字样 | ✅ 全仓库仅 `VariantAWrite.test.tsx:89` 一处，是「断言不出现」的测试 |
| `typecheck` / `test:run` / `build` | ✅ 三条都过（见第 0 节） |
| `.trellis/spec/frontend/` 记录本次学到的东西 | ❌ 未做 |
| 浏览器回归（主 fixture + `?fixture=stress`） | ❌ 未做 / 无记录 |
| 提交、归档、记 journal | ❌ 未做（4 个提交已在，但任务未归档、无 journal） |

---

## 2. `implement.md` 里该勾上的 checkbox（本轮只列，未改文件）

### 第 1 段 —— 全部 5 条可勾

- [x] `concepts` / `relations` 进 session 状态，纳入 `planWork`
- [x] 概念：新建、改标题 / 类型 / 描述、删除
- [x] 删除概念时的确认框带上连带失效的关系数量
- [x] 关系：新建、改类型 / 方向 / 描述、删除
- [x] 描述写入的目标由「正在查看的时刻」决定

### 第 2 段 —— 6 条中可勾 4 条

- [x] 横排时间点；有自己版本的点实心，其余空心
- [ ] 游标标出当前查看时刻，**可点可拖** ← 只做了点
- [x] 「⟳ 回到此刻」 ← **不建议现在勾**：按钮在，但 `nowId` 恒为 `null`，行为不成立。建议等第 4 段接通后再勾
- [x] 时间点多时按文件夹折叠 ← 建议勾，但同时在这一行后面补一句「未复用 `chronologyRows`，另写了 `versionRail.ts`」
- [x] 拨到没有自己版本的时刻：描述框只读 + 提示
- [x] 「删除这一刻的版本」

### 第 3 段 —— 6 条中可勾 5 条

- [x] 存在区间：两个可空时间选择器
- [ ] 下方一行显示当前查看时刻下的投影结果 ← 只有非 active 时有反馈，缺 active 的那一行
- [x] 概念卡内的关系区
- [x] 就地新建关系；建完两端都看得见
- [x] 设定列表切换「按概念 / 按关系 / 此刻」
- [x] 「此刻」这一档分三组列出全部设定与关系

### 第 4、5、6 段与收尾 —— 一条都不勾

收尾里「`npm run typecheck` / `test:run` / `build`」这条本轮验证通过，但按 Trellis 的用法它应该在全部实现落地后再勾，现在勾了会掩盖第 4–6 段的缺口。**建议不勾。**

> **净结果：31 个 checkbox 里可勾 14 个（第 1 段 5 + 第 2 段 4 + 第 3 段 5），另有 2 个"做了但行为不成立/有偏离"需要附注。**

---

## 3. 后端要做什么（**已推迟 —— 备查**）

> **⚠ 2026-08-23 状态变更：本任务不做后端。** 用户原话：「relation-cards-injection 可以先不建 backend，等 backend-backfill 的 feature 施工后端，并入 main 后再更新进展，基于当前版本的后端进行处理。」
> 本节**留作备查**，不是本任务的已定契约，也不构成对 `backend-backfill` 的约束。技术选型、表结构、id 归属、时点跨树引用一律**现在不决定**。

> 按 CONTROL 两次更正：后端线一定存在、Pi 实现、Claude 评审；语言 **Python**；范围**只覆盖本任务的数据**——概念、关系、快照/版本、存在区间、投影、上下文清单。作品 / 卷章 / 正文 / 时间轴的后端属于用户另开的 feature 树，本节不越界。

### 3.0 起点：后端契约是**新写的**，不是从文档里找出来的

CONTROL 已核实、我不再复查的两条：

1. 本任务的 `prd.md` 与 `design.md` **通篇没有**后端 / API / 持久化 / Python 字样，全是前端内存模型。
2. `.trellis/spec/backend/` 六份文件（`index` / `directory-structure` / `database-guidelines` / `error-handling` / `quality-guidelines` / `logging-guidelines`）**全是未填写的空模板**，每份 700–800 B。

我补充一条**边界性质的事实**，它不构成本任务的契约，但决定了技术栈选项的合理区间：项目级文档里已经写下了形态——`docs/predecessor.md:14/58`（Python 后端、本机服务）、`docs/frontend-roadmap.md:41`（`fixture.ts` → Python 后端返回的 DTO）、`08-14-first-version-scope/prd.md:17`（本机单用户、后端跑在本机、作品保存为可整体复制的 `.navelstar` 项目包）、`docs/predecessor.md:41`（权威状态在包内，派生数据必须能从权威状态重建）。这些**印证**了 Python 的选择，但它们描述的是整个应用的形态，**不是本任务这批数据的接口契约**。契约要新写。

**结论：规划需要回滚到 Phase 1** —— `prd.md` 与 `design.md` 各补一节后端契约，Pi 才有可执行的边界。草案见第 7 节（本轮只写进报告，未改这两份文件）。

### 3.1 本任务范围内、现在只活在前端内存里的东西

`session.tsx` 今天是**纯 `useState`，零持久化**：刷新页面即全部丢失。范围内需要迁到后端的：

| 现在在哪 | 是什么 | 后端承担什么 |
| --- | --- | --- |
| `session.tsx:228` `concepts` | 概念卡：`id / title / type` + `Tensed`（`description` / `snapshots` / `existsFrom` / `existsUntil`） | 持久化 + CRUD |
| `session.tsx:232` `relations` | 关系卡：`id / aId / bId / type / directed` + 同一份 `Tensed` | 持久化 + CRUD + 两端引用完整性 |
| `session.tsx:653` `writeCardText` | 「写到初始还是写到某一刻的快照」 | 快照按时点存取（整份描述覆盖写，不是 patch） |
| `session.tsx:665` `clearCardVersion` | 删除某一刻的版本，退回继承 | 快照删除 |
| `session.tsx:672` `setCardExistence` | 存在区间 | 字段更新 + 时点引用校验 |
| `session.tsx:584` `deleteConcept` | 删概念 → 连带删关系 | 级联的权威实现；**并且要能在删之前回答「会连带几条」** |
| `session.tsx:678` 的 `forget` | 删时点 → 清掉挂在它上面的快照、置空指向它的存在区间 | 见 3.3 ④：这一条**跨树**，需要契约而不是实现 |
| `types.ts` `ContextItem` + `session.context` | 上下文清单 | 已发出那一轮的清单要存（`08-14` PRD:239「随该轮协作一并保存，重开作品后仍可查看」） |
| `session.tsx:563/606` `cardSequenceRef` | `k-new-N` / `rel-new-N` 内存计数器，刷新即重置、**必然撞号** | 见 3.3 ①：id 归属 |

**明确不在本节范围**（属于用户另开的 feature 树）：`Work` / `Volume` / `Chapter`（含 `text` 与自动保存、修订、冲突保护）、`TimeNode` 时间轴本身、`StoryLine` / `PlanNode` / `TextRef` 计划树、`Material` 资料、`.navelstar` 项目包的打开与创建。

### 3.2 后端的职责与接口面（收窄后）

动词是能力，不是 REST 路径；路径形态属于 Pi 的设计空间。

**A. 时态卡的 CRUD（概念与关系共用一套）**
- 概念：建 / 改 `title`·`type` / 删。
- 关系：建（给定两端）/ 改 `type`·`directed` / 删。
- **两者共用同一套时态写入**——这是 PRD 的产品承诺（「作者学一次即会用两种卡」），在后端同样应当是一套代码路径，不是两份。

**B. 时态机制**
- 写某张卡在「初始」（不绑定时点）或「某一时点」的描述；整份覆盖。
- 删某一时点的版本（退回继承）。
- 设置 / 清空存在区间的两端。

**C. 级联与影响面**
- 删概念 → 连带删它参与的全部关系。
- **删除前的影响面查询**：「删除概念 X 会连带失效几条关系」。这是 PRD 的硬验收条目，前端今天在 `VariantA.tsx:566` 自己算；后端必须能独立回答，否则两侧一旦分叉，作者看到的数字和实际删掉的条数会不一致。

**D. 投影 `projectCard(cardId, atTimeId)`**
- 输出 `{ state: "not-yet" | "active" | "ended", text, asOf }`。
- 权威语义已经写死在前端 `model.ts:620` `project()` + `model.ts:645` `versionAt()`：早于 `existsFrom` → `not-yet`；晚于 `existsUntil` → `ended`；否则取 ≤ 当前时间的最近快照，无快照则用初始描述；`active` 必须一并返回快照所属时点（注入前缀要用）。
- `design.md` 1.9 节要求它是**独立单元**，因为 `08-21-agent-context-retrieval` 会把它直接暴露成 tool。

**E. 上下文清单 `buildContextList(work, 焦点, 此刻)`**
- 五区清单的组装 + 送出文本的渲染。
- 同样是 `08-21` 的前置接口，`design.md` 1.9 明写「形状不要走样」。
- 注意：它的输入含焦点（章 / 节拍）与计划节点，而那些对象属于**另一棵树**。见 3.3 ④与第 6 节 Q7。

**F. 时点视图查询**
- `cardsChangingAt(t)`（前端已有 `model.ts:1230`）、`cardsAppearingAt(t)`、`cardsEndingAt(t)`。
- 这三个在关系型存储下是索引查询，在前端是全表扫描——是后端相对前端**唯一有真实性能优势**的一处。

**G. 已发出清单的存档**
- 一轮协作实际送出的清单，按 `08-14` PRD:239 必须存下来、重开后可查看。**存的是死快照，不是稀疏覆盖**（理由见 3.3 ③）。

### 3.3 前后端边界与契约（四条必须现在定死）

#### ① id 谁拥有

**现状**：前端自己发 id（`session.tsx:563` `k-new-${seq}` / `:606` `rel-new-${seq}`），计数器在内存里，刷新即重置。

**两个可行方案**：
- **(a) 后端拥有 id**：前端乐观更新期用临时 id，拿到响应后换权威 id。实现简单，但要在前端做一次 id 重映射（选中态、override 的 key 都要跟着换）。
- **(b) 前端生成 UUID，后端只校验唯一性**：无需重映射，天然适合「先本地写、后落盘」的本机应用；代价是 id 不可读，调试时不如 `k1` / `rel1` 直观。

**我倾向 (b)**，因为它让「离线可写」这条 `08-14` PRD 的承诺不需要额外机制。但**必须选一种并写进 spec**——它决定前端要不要做重映射。

#### ② 投影在哪一侧算

**我的建议：两侧都要，权威在后端。**

- **后端必须有**：`design.md` 1.9 明写 agent 的工具「**必须**返回『此刻』投影之后的版本」；agent 那条路根本不经过前端。
- **前端必须保留**：世界观页拨版本轴是**每次点击都要重算**的交互，走网络往返会毁掉手感；且 `08-14` PRD 要求未配置模型时仍能本地写作。
- **契约**：以 `model.ts:620` `project()` 为**唯一权威语义定义**，后端照抄；并把 `model.test.ts` 里 project / versionAt 的用例整理成一份**语言无关的 fixture + 期望表**，两侧各跑一遍。这是防止「世界观页显示 A、送给模型的是 B」的唯一办法——而那正是本任务要解决的问题本身。**我认为这是整条后端线风险最高的一处。**

#### ③ 稀疏覆盖 `override` 存在哪一侧

`implement.md` 第 6 段回看点：「稀疏覆盖是『作者往后写、某张卡自己亮起来』能成立的唯一原因。存成整份快照就没有这个性质了。」

**建议：两处，语义不同，不要混。**

| 对象 | 存什么 | 存哪 | 生命周期 |
| --- | --- | --- | --- |
| **正在编辑的清单** | `override[itemId] ?? 投影默认值` 的稀疏差异 | **前端** `session.tsx`（UI 状态） | 点「重置」即清空；不落盘 |
| **已发出的那一轮清单** | 发出时刻的**完整死快照** | **后端** | 永久；`08-14` PRD:239 |

关键：这是**两个对象**，不是一份数据的两种存法。前者稀疏是为了跟着世界变；后者必须是死的，否则作者半年后回看会看到一份被后来的设定改写过的历史。**这一条写岔是不可逆的数据损失。**

#### ④ 时点引用跨树（本节唯一的越界风险）

本任务的数据**大量引用 `TimeNode.id`**：`snapshots` 的每个 key、`existsFrom`、`existsUntil`。而时间轴的后端属于**另一棵 feature 树**。

由此产生两条本树无法独自解决的问题：

- **删时点的级联**：前端 `session.tsx:678` 的 `forget` 今天在内存里一次做完（清快照 + 置空区间 + 置空计划/章的时点）。落到后端之后，「删时点」的入口在另一棵树，而「清快照与区间」的数据在本树。需要一条**跨树契约**：要么时点树在删除前广播 / 调用本树的清理接口，要么本树容忍悬挂引用并在读取时过滤（`model.ts:652` 的注释已经采用了后者的思路——「A snapshot keyed on a deleted time point can never be found again」）。
- **投影需要时点的全序**：`project()` 依赖 `pointRank()` / `timeOrder()`，那是时间轴树的数据。后端算投影就必须能读到时间轴。

**我的建议**：本树的后端**只拥有卡片数据**，把时点当作**外部只读引用**；投影所需的时点全序通过一个明确的输入（时点有序表）传入，而不是本树自己去读另一棵树的存储。这样两棵树的存储可以各自演进，接口面是一个数据结构而不是一个数据库。**但这需要用户确认（Q7），因为它约束了另一棵树的设计。**

#### ⑤ 其它要写进契约的
- **描述写入粒度**：整份覆盖（PRD 明写「记下当时的**整份描述**」），不做 diff/patch。
- **关系两端的完整性**：`aId` / `bId` 必须指向存在的概念。建议后端用外键 + 级联，前端 `model.ts:1186` `conceptTitle` 的「已失效的概念」容错保留作纵深防御。
- **并发保护**：见第 6 节 Q5。

### 3.4 技术栈与落点 —— 用户已拍板

**用户原话（CONTROL 转发，四问四答，以下为原文）：**

| 问 | 用户的答 |
| --- | --- |
| 分支怎么走？ | 「汇到特性分支再合 main」 |
| Python Web 框架选哪个？ | 「FastAPI」 |
| `.navelstar` 包内的存储格式？ | 「SQLite 单文件」 |
| 后端代码落在哪个目录？ | 「仓库根新建 backend/」 |

加上此前已定的语言 **Python**，后端的技术底座至此全部确定，**不再作为待决问题列出**。

**以下三条是 CONTROL 附加的理由与配套约束，CONTROL 已声明它们不是用户原话，需要你确认后才作数**（我按「待确认」处理，不当作已定）：

| # | CONTROL 的建议 | 我为什么认为它值得确认 |
| --- | --- | --- |
| C1 | 选 FastAPI 的理由是「类型注解直接产出 OpenAPI，前端是 TS，可由 schema 生成 DTO 类型，正好替掉 `fixture.ts` 那批手写类型」 | 如果确认，就意味着**要建一条 schema → TS 类型的生成链路**，这是一项额外的工程投入，且会改变 `types.ts` 的维护方式（从手写变生成）。这不是选框架的附赠品，是一个独立决定。 |
| C2 | SQLite 里「哪些表是权威、哪些是可重建的索引，要在 design 里划清楚」（据 `docs/predecessor.md:41`） | 方向我同意。需要确认的是**划分标准**：本任务里 `cardsChangingAt` / `AppearingAt` / `EndingAt` 要不要建物化索引？若建，它必须可从卡片表重建。 |
| C3 | 后端线负责把 `.trellis/spec/backend/` 六份空模板填成真实约定，`error-handling` 与 `logging-guidelines` 尤其重要（`08-14` PRD:250「日志与错误信息不得写出作品正文或密钥」） | 「由后端线填」这一点需要你确认——另一个选项是由我（协调者）在 planning 阶段先立骨架、由 Pi 在实现中补实例。**PRD:250 那条硬约束本身是仓库里的既有事实，不需要确认。** |

**仍然需要你拍板的一条**（属于本任务特有，前面几轮没问过）：**快照的存储形状**。

| 选项 | 理由 | 代价 |
| --- | --- | --- |
| **(a) 独立的 `card_versions` 表**：`(card_id, time_point_id, text)` | SQLite 下的自然形状；F 组三个时点查询变成索引扫描；删时点的清理是一条 `DELETE WHERE` | DTO 与前端 `Tensed.snapshots`（一个 `Record<timePointId, string>`）之间需要一层转换 |
| **(b) 内嵌**：卡片行上存一列 JSON，镜像前端的 `snapshots` | 与 `types.ts` 的 `Tensed` 一一对应，DTO 零转换 | F 组查询只能全表扫 + JSON 解析；删时点要遍历改写每张卡；失去 SQLite 的索引优势 |

**我的意见是 (a)** —— 既然已经选了 SQLite，用 (b) 等于把 SQLite 当文件用。但这条会影响 DTO 形状，属于你要点头的决策。

## 4. `implement.jsonl` / `check.jsonl` 拟写条目（本轮只列，未写文件）

`python3 ./.trellis/scripts/get_context.py --mode packages` 输出：

```
Single-repo project (no packages configured)
Spec layers: backend, frontend
```

现有 spec 的**真实填充情况**（这是选条目的依据，不是索引说 Active 就有内容）：

| 文件 | 大小 | 真实状态 |
| --- | --- | --- |
| `.trellis/spec/frontend/component-guidelines.md` | 19.6K | **已填**，index 标 Active |
| `.trellis/spec/frontend/quality-guidelines.md` | 9.0K | **已填**（index 里还写着 To fill，索引过期） |
| `.trellis/spec/frontend/type-safety.md` | 2.6K | 部分填充 |
| `.trellis/spec/frontend/{directory-structure,hook-guidelines,state-management}.md` | ~750B | 空壳 |
| `.trellis/spec/guides/code-reuse-thinking-guide.md` | 7.2K | **已填** |
| `.trellis/spec/guides/cross-layer-thinking-guide.md` | 14.6K | **已填** |
| `.trellis/spec/backend/*` | 700–800B ×6 | **全是空壳** |

### 打算写进 `implement.jsonl` 的条目

```jsonl
{"file": ".trellis/spec/frontend/component-guidelines.md", "reason": "组件拆分、props 形状、复用边界的项目约定；第 5 段改 TreePicker、第 6 段建五区清单都直接受它约束"}
{"file": ".trellis/spec/frontend/quality-guidelines.md", "reason": "禁用模式与代码标准；第 6 段要新建较多组件，是最容易违规的一段"}
{"file": ".trellis/spec/frontend/type-safety.md", "reason": "类型模式；本任务新增 Tensed/SettingView/CardKind 等类型，且第 6 段要定 buildContextList 的返回形状"}
{"file": ".trellis/spec/guides/code-reuse-thinking-guide.md", "reason": "第 2 段已经出现 versionRail 与 chronologyRows 的重复；第 5 段 TreePicker 第三、四处复用是本任务复用密度最高的地方"}
{"file": ".trellis/spec/guides/cross-layer-thinking-guide.md", "reason": "第 4 段「此刻」跨三个页面、第 6 段清单跨 model/session/UI 三层，是典型的跨层数据流"}
{"file": ".trellis/tasks/08-15-relation-cards-injection/research/coordinator-state-report.md", "reason": "本报告：六段真实完成度、已知偏离、以及一条因为错误原因通过的测试"}
```

后端线派发时再追加（技术栈已定：FastAPI / SQLite 单文件 / `backend/`；等 spec 填完之后）：

```jsonl
{"file": ".trellis/spec/backend/database-guidelines.md", "reason": "存储与级联约定"}
{"file": ".trellis/spec/backend/error-handling.md", "reason": "错误处理；PRD 有「日志与错误不得写出正文或密钥」的硬约束"}
{"file": ".trellis/spec/backend/directory-structure.md", "reason": "后端目录布局"}
```

### 打算写进 `check.jsonl` 的条目

```jsonl
{"file": ".trellis/spec/frontend/quality-guidelines.md", "reason": "评审的主要依据"}
{"file": ".trellis/spec/frontend/component-guidelines.md", "reason": "组件形状与复用边界的评审依据"}
{"file": ".trellis/spec/guides/code-reuse-thinking-guide.md", "reason": "交叉评审要专门盯重复实现，本任务已有一处前科"}
{"file": ".trellis/spec/guides/cross-layer-thinking-guide.md", "reason": "「此刻」的跨页隔离与清单的稀疏覆盖都是跨层不变式"}
{"file": ".trellis/tasks/08-15-relation-cards-injection/research/coordinator-state-report.md", "reason": "评审时对照真实完成度与已知偏离，避免把已知问题当新发现，也避免漏掉那条假通过的测试"}
```

**不写进去的**：三个空壳 frontend spec（`directory-structure` / `hook-guidelines` / `state-management`）——喂空文件只消耗上下文。若 worker 在实现中沉淀出真实约定，收尾时反过来把它们填了，那才是正确顺序。

---

## 5. 剩余工作的 FE / BE 切分与派发顺序

> 按 CONTROL 更正：本 worktree 只做规划、设计与协调，**不写业务代码、不在本 worktree 开 sub-agent 干活**。每条实现线开一个**子 worktree**，`--parent-worktree active` 挂在本 worktree 名下。

### 5.0 分支策略 —— 用户已拍板

**用户原话**：「汇到特性分支再合 main」。

据此的执行细则（**以下是 CONTROL 给出的机制、不是用户原话**，方向与原话一致，我按它执行，但其中标 ★ 的两条我建议你确认）：

- 每个子 worktree 各自带一条分支，**以本特性分支 `relation-cards-injection` 为 base**，不 base 在 `main` 上 —— 开子 worktree 时显式加 `--base-branch relation-cards-injection`，否则 Orca 用仓库默认 base（`main`）。
- 每一波做完，子分支合回本特性分支；交叉评审天然就是合并点。
- 收尾时特性分支**一次性**合回 `main`。过程中不往 `main` 直推。
- ★ **一处需要你知情的既成事实**：本特性分支与 `main` 目前是**同一个提交** `c5e98d0`（见第 0 节），4 个实现提交已经在 `main` 上了。所以「汇到特性分支再合 main」从现在这一刻开始生效，前 4 个提交不回滚。
- ★ **BE 线的 base 也用本特性分支吗？** 后端是全新目录 `backend/`，与前端文件零重叠，base 在 `main` 或本特性分支都不冲突。我按 CONTROL 的细则统一 base 在本特性分支（好处是收尾只有一次合并）。若你希望后端独立成一条可单独合入 `main` 的线，请说。

### 5.1 派发形态（所有波次通用）

**用 orchestration 的 `worker-start`，不用 `orca worktree create`** —— 子 worktree、终端、Task、Dispatch 一次建好，协调者可以真正等 `worker_done`，而不是轮询终端猜进度。

```bash
# 先为这条线建 Task，拿到 <task_id>，然后：
orca orchestration worker-start --task <task_id> --worktree new-child \
  --name <名字> --base-branch relation-cards-injection --agent claude    # 前端实现
orca orchestration worker-start --task <task_id> --worktree new-child \
  --name <名字> --base-branch relation-cards-injection --agent pi        # 后端实现
```

固定规则：

- **前端实现 = `claude`，前端评审 = `pi`；后端实现 = `pi`，后端评审 = `claude`。** 评审同样是一条 `worker-start`，不用 sub-agent 代替。
- `--base-branch relation-cards-injection` 必须显式给，否则用仓库默认 base（`main`）。
- `--worktree new-child` 让子 worktree 挂在协调者名下，Orca 里能看出树形。
- **每份任务书都必须包含的开工前提**（否则 worker 一上来就卡）：
  1. `python3 ./.trellis/scripts/task.py start 08-15-relation-cards-injection`
  2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：两行 `name=froyo` / `initialized_at=<ISO 时间>`
  3. 前端线还需 `cd frontend && npm ci`（新 worktree 没有 `node_modules`）
  4. 验证命令：`npm run typecheck` / `npm run test:run` / `npm run build`，全在 `frontend/` 下
- 任务书里写清**只准动哪些文件**（见 5.6），同波文件不重叠是并行安全的唯一保证。
- worker 有问题走 `orca orchestration ask` 阻塞提问，不要让它把问题写进文件然后停下。

### 5.2 两条线的关系

- **FE 线**：把第 2–6 段补完，仍在 fixture 阶段，产出本任务的全部界面验收条目。
- **BE 线**：按第 3 节建后端（范围只到本任务的卡片数据）。它以前端 `model.ts` 已经写死的语义为规格书，**不阻塞 FE**，但在两处必须与 FE 对齐。

唯一的强耦合点是**一份共享的数据模型与投影语义**。

### 5.3 FE 线：四波

```
W1 ──┬── rci-fe-now      第 4 段「此刻」跨页底座        claude
     └── rci-fe-picker   第 5 段 TreePicker 多选        claude
          ↓ 收回来 → rci-fe-w1-review (pi)  ── 门 G1
W2 ──┬── rci-fe-buttons  第 4 段三个按钮 + 两个新查询   claude
     └── rci-fe-patch    第 2/3 段补缺                  claude
          ↓ rci-fe-w2-review (pi)          ── 门 G2
W3 ────── rci-fe-core    第 6 段 · 纯函数层              claude
          ↓ rci-fe-w3-review (pi)          ── 门 G3（最重要）
W4 ────── rci-fe-list    第 6 段 · 五区 UI + 稀疏覆盖    claude
          ↓ rci-fe-w4-review (pi)          ── 门 G4 + 全量 check + 收尾
```

| 波 | 子 worktree | agent | 任务书边界（只准动这些文件） | 交付 |
| --- | --- | --- | --- | --- |
| W1 | `rci-fe-now` | claude | `session.tsx`、`variants/VariantA.tsx`、`variants/WorldWorkbench.test.tsx` | 顶栏只读「此刻」；世界观页查看时间默认 = 此刻；拨开后顶栏提示偏离 + 一键回去；`ConceptCard`/`RelationCard` 的 `nowId` 接真值（今天 `VariantA.tsx:580/894` 硬编码 `null`）；**补「拨世界观页不影响创作页」的回归测试**；**修好 `WorldWorkbench.test.tsx:322` 那条假通过的测试** |
| W1 | `rci-fe-picker` | claude | `variants/TreePicker.tsx`、`variants/TreePicker.test.tsx`、`pickers.ts`、`variants/PickerHost.tsx` | TreePicker 支持多选且**不破坏已有三处单选调用方**；实心/空心（该刻这张卡有无自己的版本）；「← 此刻」标记；「重置默认」 |
| W2 | `rci-fe-buttons` | claude | `model.ts`、`variants/TimelineWorkbench.tsx`、计划页节点树、`variants/PickerHost.tsx` | `cardsAppearingAt` / `cardsEndingAt`（与 `model.ts:1230` `cardsChangingAt` **同形**）；时间轴页 ⟳此刻 + 新出现/退场两组；节点树 ⟳此刻 三种情况（A 直接下钻 / B 提示+跳源节点 / C 弹计划节点 picker，TreePicker 第四处复用） |
| W2 | `rci-fe-patch` | claude | `variants/TensedEditor.tsx`、`variants/VersionRail.tsx` | 存在区间下方补 active 态的投影结果行；游标可拖；继承态文案与 PRD 对齐（待 Q3） |
| W3 | `rci-fe-core` | claude | `model.ts` 或新建 `contextList.ts` + 对应测试，**不准碰任何 `.tsx`** | `projectCard(cardId, 此刻)`；`buildContextList(work, 焦点, 此刻)`；送出文本渲染（单版本不带时点名 / 多版本「先前（X）… 此刻（Y）…」/ 计划节点标注为安排 / 全文不出现「（截至：X）」） |
| W4 | `rci-fe-list` | claude | `variants/VariantAWrite.tsx`、`session.tsx`、`types.ts` | 五区 UI；每区「＋加入其他…」；逐项说明；手动项带图钉排在自动项之后；重置 / ✕ / ⟲；稀疏覆盖状态；关联正文按章补足预算；`◷ 时间点名` 版本标签；「＋加入大纲」占位 |

**W1 两个并行安全**：文件不重叠（`PickerHost.tsx` 只有 `rci-fe-picker` 动）。合并顺序上 `rci-fe-now` 先合——`rci-fe-picker` 的「← 此刻」需要真的 `nowTimeId`，但它可以按 prop 写，所以只约束合并顺序，不约束开工顺序。

**W3 单开一个 worktree、不并行**：这两个函数的形状是 `08-21-agent-context-retrieval` 的对外接口（`design.md` 1.9「形状不要走样」），值得一次专门评审，不该夹在 UI 改动里被顺带看过。

**W4 单开**：改动集中在 `VariantAWrite.tsx` 与 `session.tsx` 两个大文件，并行必踩踏。

### 5.4 BE 线：三波（**已推迟，本轮不派发**）

归 `backend-backfill`。下表留作等它并入 `main` 后再开一轮时的起点。

| 波 | 子 worktree | agent | 交付 | 依赖 |
| --- | --- | --- | --- | --- |
| B1 | `rci-be-base` | pi | 在仓库根新建 `backend/`（FastAPI + SQLite 单文件，均为用户已定）；填 `.trellis/spec/backend/` 六份空模板；定义卡片数据的表结构与 DTO | 与 W1 同波开工，**无依赖**；但需要第 7 节的后端契约先写进 `prd.md` / `design.md`（Phase 1 回滚），以及第 8 节 D9 快照存储形状的答复 |
| B2 | `rci-be-cards` | pi | 时态卡 CRUD、快照读写、存在区间、删概念→删关系的级联、删除前影响面查询 | 规格书 = `session.tsx:584` 与 `model.ts:620/645`，**这两处 FE 已稳定，不会再改** |
| B3 | `rci-be-project` | pi | `projectCard` / `cardsChangingAt` / `cardsAppearingAt` / `cardsEndingAt` / `buildContextList` 的服务端实现 + **两侧共享的测试用例表** | **依赖 W3（`rci-fe-core`）**：必须等 `buildContextList` 的形状定下来再实现，否则两侧接口必然走样 |

### 5.5 交叉评审卡在哪几个点

| 门 | 评审 worktree / agent | 必须盯什么 |
| --- | --- | --- |
| **G1**（W1 后） | `rci-fe-w1-review` / **pi** | ① 「此刻」是**只读**推导值，任何地方都不能反向写它；② 拨世界观页**不得**影响创作页——要看到测试真的断言了具体时刻，而不是只断言 disabled；③ `WorldWorkbench.test.tsx:322` 那条假通过的测试改对了没有；④ TreePicker 多选没有破坏已有三处单选调用方 |
| **G2**（W2 后） | `rci-fe-w2-review` / **pi** | ① 三个 `cardsXxxAt` 同形，不要各写一套；② 计划节点 picker 确实是 TreePicker 第四处复用，不是新组件；③ 节点树 ⟳此刻 的 C 情况真的走了 `currentStoryTime()` 的 `conflicts` / `sourceNodeId`，没有另算一遍 |
| **G3**（W3 后） | `rci-fe-w3-review` / **pi** —— **最重要** | ① 两个函数是**纯函数**，不读组件状态、不读 `session`；② 签名与 `design.md` 1.9 的表一致；③ 送出措辞逐条对 PRD，**全文不出现「（截至：X）」**；④ 与 `model.ts:620` 语义一致，没有第二套投影 |
| **G4**（W4 后） | `rci-fe-w4-review` / **pi** | ① 稀疏覆盖是 `override[id] ?? 默认值`，**不是整份快照**；② 清单顺序 = 送出顺序；③ 五区形状统一 |
| **G-B1** | `rci-be-base-review` / **claude** | 目录布局与新填的 spec 一致；错误与日志**不写出正文与密钥**（`08-14` PRD:250） |
| **G-B2** | `rci-be-cards-review` / **claude** | 级联与 `session.tsx:584` 逐条对齐；影响面查询与 `VariantA.tsx:566` 的数字一致；概念与关系确实共用一套时态写入 |
| **G-B3** | `rci-be-project-review` / **claude** | **共享测试用例表两侧都跑通**；`projectCard` 三态边界与 `model.ts:620` 完全一致 |
| **收尾门** | 本 worktree（协调者） | 三条验证命令 + 主 fixture 与 `?fixture=stress` 浏览器回归 + `.trellis/spec/frontend/` 沉淀 + `implement.md` 全部勾完 + 归档 + journal |

### 5.6 文件所有权（防止同波踩踏）

| 文件 | W1 | W2 | W3 | W4 |
| --- | --- | --- | --- | --- |
| `session.tsx` | `rci-fe-now` | — | — | `rci-fe-list` |
| `variants/VariantA.tsx` | `rci-fe-now` | — | — | — |
| `variants/TreePicker.tsx` `pickers.ts` | `rci-fe-picker` | — | — | — |
| `variants/PickerHost.tsx` | `rci-fe-picker` | `rci-fe-buttons` | — | — |
| `model.ts` | — | `rci-fe-buttons` | `rci-fe-core` | — |
| `variants/TimelineWorkbench.tsx` 计划页节点树 | — | `rci-fe-buttons` | — | — |
| `variants/TensedEditor.tsx` `variants/VersionRail.tsx` | — | `rci-fe-patch` | — | — |
| `variants/VariantAWrite.tsx` `types.ts` | — | — | — | `rci-fe-list` |
| `backend/**` `.trellis/spec/backend/**` | `rci-be-base` | `rci-be-cards` | — | `rci-be-project` |

**同一波内没有任何文件被两个子 worktree 共享。**

## 6. 风险，以及需要你拍板的问题

### 6.1 风险

| # | 风险 | 影响 | 我打算怎么处理（**待你同意**） |
| --- | --- | --- | --- |
| R1 | **一条因为错误原因通过的测试**：`WorldWorkbench.test.tsx:322` 注释写「此刻是青绫抵司」，断言只检查按钮变 disabled；`nowId=null` 时也成立，第 4 段接对之后**它还会继续通过** | 第 4 段最核心的行为没有回归保护 | 写进 `rci-fe-now` 的任务书，要求改成断言具体时刻；G1 必查 |
| R2 | **`versionRail.ts` 与 `chronologyRows()` 是同一套折叠前沿的两份实现**，默认集合语义还相反（存展开 vs 存折叠） | 将来改折叠规则只改一处，两个页面行为分叉 | 不重写（理由见 1.2），记进 `.trellis/spec/frontend/` 作为已知约束；G2 复核 |
| R3 | **投影语义两份实现走样**（前端 `model.ts:620` + 后端 FastAPI） | 世界观页显示 A、送给模型的是 B —— 正是本任务要解决的问题本身 | 把 `model.test.ts` 的 project / versionAt 用例整理成语言无关的 fixture + 期望表，两侧共跑；G-B3 卡死 |
| R4 | **第 6 段是「重建右栏」而非「改右栏」**：现有 `VariantAWrite.tsx:680-780` 是纯原型（扁平 `session.context` + `included` 开关），与五区形状没有承接关系 | 工作量被低估；`ContextItem` 类型要改，可能牵动 `fixture.ts` 与 `ui.test.tsx` | 已单独排成 W4 一整波；任务书要求先给出 `ContextItem` 新形状再动 UI |
| R5 | **本特性分支与 `main` 同为 `c5e98d0`**，4 个实现提交已在 `main` 上 | 「汇到特性分支再合 main」只能从现在开始生效 | 已写进 5.0；前 4 个提交不回滚（**这是我的处理方式，需要你确认**） |
| R6 | **`session.tsx` 零持久化**；`cardSequenceRef` 是内存计数器，刷新后新建卡必然撞号 | fixture 阶段无感，接后端时必爆 | 归入 3.3 ① id 归属契约 |
| R7 | **时点引用跨树**：本任务的快照 key、存在区间两端全都指向 `TimeNode.id`，而时间轴后端属于另一棵树 | 「删时点 → 清快照」这条级联横跨两棵树，本树无法独自实现 | 见 Q7 —— **这是我认为最需要你介入的一条**，因为它约束另一棵树的设计 |
| R8 | **规划要回滚到 Phase 1**：`prd.md` / `design.md` 通篇没有后端契约，Pi 现在拿不到可执行边界 | BE 线无法开工 | 第 7 节是草案；**改这两份文件本身需要你批准**（见 D1） |
| R9 | **本报告基于「代码为准」的判读，不是 worker 的实测** | 我判为「已完成」的段落若有隐藏缺口，会在后续波次才暴露 | 每道门的评审任务书都附上本报告对应段落，让评审人对照而不是重新发现 |

### 6.2 需要你拍板的问题（原样列出，未替你决定）

> 已答复、不再列为待决：分支走向、Python、FastAPI、SQLite 单文件、`backend/` 目录、后端范围只覆盖本任务数据、BE 由 Pi 实现 / Claude 评审、**Q3 继承态文案以代码为准（已回写）**、**Q4 那个 checkbox 不勾（已执行）**、**Q5 不做冲突保护（已写进 design 7.9）**、**Q6 ②⑥⑦ 三条确认（已改标已定）**。
>
> 下面只剩 Q7 / Q8 / Q9，外加本轮回写过程中新发现的 Q10 / Q11。

**全部已收口**（2026-08-23）：

| # | 结果 |
| --- | --- |
| Q7 时点跨树契约 | **作废。**地基归 `backend-backfill`，不用再讨论谁先谁后。 |
| Q8 C1 / C2 | **归 `backend-backfill`**，与本任务无关。 |
| Q8 C3（`.trellis/spec/backend/` 六份谁填） | **归 `backend-backfill`**（CONTROL 受用户授权决定）。理由：本线已不产出后端代码，先立骨架会立出一套没有实现支撑的空约定——正是那六份现在的毛病。 |
| Q9 快照存储形状 | **现在不决定。**用户：「先不着急，等 backend-backfill 的后端。」 |
| Q10 版本轴按钮 | **已答：以代码为准**——「⟳ 当前时刻」。已回写 `prd.md` / `design.md` / `implement.md`。 |
| Q11 存在区间两端 | **已答：以代码为准**——「登场时间 / 退场时间」，留空显示「初始 / 结束」。已回写。 |

**本任务目前没有待答问题。**剩下的是第 8 节 D1–D15 的决策登记，等用户逐条点头才开工。

---

## 7. 后端补规划草案（**已推迟 —— 备查，未写进 `prd.md` / `design.md`**）

> **⚠ 2026-08-23 状态变更：本任务不做后端。** 用户原话：「relation-cards-injection 可以先不建 backend，等 backend-backfill 的 feature 施工后端，并入 main 后再更新进展，基于当前版本的后端进行处理。」
> 本节**留作备查**，不是本任务的已定契约，也不构成对 `backend-backfill` 的约束。技术选型、表结构、id 归属、时点跨树引用一律**现在不决定**。

> 触发原因：`prd.md` 与 `design.md` 通篇是前端内存模型，没有任何后端 / 持久化字样。Pi 现在拿不到可执行边界，所以规划要回滚到 Phase 1，给两份文件各补一节。
> **下面是草案原文**。写进正式文件本身是一个决策（第 8 节 D1），需要你批准。

### 7.1 拟加进 `prd.md` 的一节（草案）

```markdown
## 持久化与后端范围

本任务的设定卡与关系卡从「刷新即丢」变成「重开作品仍在」。

**本任务的后端只覆盖这些数据**：概念、关系、两者共用的快照 / 版本、存在区间、投影结果、上下文清单。
作品、卷、章、正文、时间轴、计划树、资料的后端不在本任务范围内，另有 feature 树负责。

### 验收（追加）

- [ ] 新建 / 修改 / 删除一张设定卡或关系卡，关掉浏览器再打开，改动仍在。
- [ ] 在某一时刻写下的版本、删除的版本、设置的存在区间，重开后一致。
- [ ] 删除一个概念前显示的「连带失效 N 条关系」，与实际删掉的条数一致。
- [ ] 同一时刻、同一张卡，世界观页看到的描述与送给模型的描述**逐字相同**。
- [ ] 一轮协作实际送出的上下文清单被保存下来，重开作品后仍可原样查看。
- [ ] 未连上模型服务时，设定与关系的读写不受影响。
```

### 7.2 拟加进 `design.md` 的一节（草案）

```markdown
## 第 7 节　后端契约

### 7.1 落点与底座

| 项 | 决定 |
| --- | --- |
| 语言 | Python |
| 框架 | FastAPI |
| 存储 | `.navelstar` 包内 SQLite 单文件 |
| 目录 | 仓库根新建 `backend/`，与 `frontend/` 平级 |

### 7.2 后端拥有什么

**拥有**（权威状态在后端）：概念卡、关系卡、两者的快照、存在区间、已发出的上下文清单存档。
**不拥有、只作为外部只读引用**：`TimeNode.id`（时间轴属另一棵树）、章 / 节拍 / 计划节点（同上）。

### 7.3 数据形状

概念与关系共用一套时态字段（对应前端 `types.ts` 的 `Tensed`）：

    concept:  id, title, type,  description, exists_from, exists_until
    relation: id, a_id, b_id, type, directed, description, exists_from, exists_until
    version:  card_id, card_kind, time_point_id, text      # 「快照」

- `description` 是 **初始**——不绑定任何时点，逻辑上早于全部时点。
- `version` 一行 = 某张卡在某一时点的**整份描述**（覆盖写，不是 patch）。
- `exists_from` / `exists_until` 可空；空表示自始 / 一直存在。
- `a_id` / `b_id` 外键指向 concept，级联删除。
- `time_point_id` 是**跨树外部引用**，不设外键。

### 7.4 接口面

| 组 | 能力 |
| --- | --- |
| 卡片 | 概念建 / 改标题·类型 / 删；关系建 / 改类型·方向 / 删 |
| 时态 | 写某张卡在初始或某一时点的描述；删某一时点的版本；设置 / 清空存在区间 |
| 影响面 | 「删除概念 X 会连带失效几条关系」——删除前查询 |
| 投影 | `projectCard(card_id, at_time_id)` → `{ state, text, as_of }` |
| 时点视图 | `cardsChangingAt(t)` / `cardsAppearingAt(t)` / `cardsEndingAt(t)` |
| 清单 | `buildContextList(焦点, 此刻)`；以及已发出清单的存档与读取 |

概念与关系的时态写入**必须是同一条代码路径**，理由与前端 `TensedEditor` 一致：
产品承诺是「作者学一次即会用两种卡」，保证它的办法是让分叉在结构上不可能，
而不是记得别分叉。

### 7.5 投影的权威语义

以前端 `model.ts` 的 `project()` / `versionAt()` 为**唯一权威定义**：

    早于 exists_from            → not-yet
    晚于 exists_until           → ended
    其余                        → active，取 ≤ 当前时间的最近一份快照；
                                  没有快照则用初始描述；
                                  active 必须一并返回该快照所属时点

后端照抄这套语义。两侧共用一份**语言无关的用例表**（由 `model.test.ts` 的
project / versionAt 用例整理而来），各跑一遍。这是防止
「世界观页显示 A、送给模型的是 B」的唯一手段——而那正是本任务要解决的问题。

### 7.6 投影与清单组装放在哪一侧

**两侧都有，权威在后端。**

- 后端必须有：`08-21-agent-context-retrieval` 会把 `projectCard` 与
  `buildContextList` 直接暴露成 tool，那条路不经过前端（见 1.9 节）。
- 前端必须保留：拨版本轴是每次点击都要重算的交互，走网络往返会毁掉手感；
  且未配置模型时仍须能本地写作。
- 两侧实现受 7.5 的共享用例表约束。

### 7.7 稀疏覆盖 override 存在哪一侧

**两个不同的对象，不要合并：**

| 对象 | 存什么 | 存哪 | 生命周期 |
| --- | --- | --- | --- |
| 正在编辑的清单 | `override[id] ?? 投影默认值` 的稀疏差异 | 前端 `session.tsx` | 点「重置」即清空，不落盘 |
| 已发出的那一轮清单 | 发出时刻的完整死快照 | 后端 | 永久 |

前者稀疏，是「作者往后写、某张卡自己亮起来」能成立的唯一原因；
后者必须是死的，否则作者半年后回看会看到一份被后来的设定改写过的历史。

### 7.8 id 谁拥有

（待定，见协调者报告 D8）

### 7.9 时点引用的跨树契约

（待定，见协调者报告 Q7）
```

### 7.3 前端现在承担什么：迁走 / 留下 / 两侧都有

| 现在在前端的东西 | 去向 |
| --- | --- |
| `session.tsx:228/232` `concepts` / `relations` 的 `useState` | **改为服务器权威状态 + 本地编辑草稿**（`docs/frontend-roadmap.md` 已经把这条列为「`session.tsx` 内存状态 → 明确区分服务器权威状态、编辑草稿状态和纯 UI 状态」） |
| `session.tsx:563/606` `insertConcept` / `insertRelation` 的内存 id 计数器 | **迁走**（见 D8） |
| `session.tsx:584` `deleteConcept` 的级联 | **迁走**，后端权威；前端保留乐观更新 |
| `session.tsx:653/665/672` 时态写入三件套 | **迁走**，后端权威；前端保留乐观更新 |
| `session.tsx:678` `forget`（删时点的清理） | **跨树，待 Q7** |
| `model.ts:620/645` `project()` / `versionAt()` | **两侧都有**，共享用例表 |
| `model.ts:1230` `cardsChangingAt` + 待建的两个 | **两侧都有**；后端版走索引，前端版服务交互 |
| `model.ts:881` `currentStoryTime()` 五档推导 | **留在前端**。它的输入是创作光标（纯 UI 位置），推导结果「此刻」只读，不写回任何地方 |
| `model.ts:1186-1220` `conceptTitle` / `relationLabel` / `relationsOf` / `relationFacing` | **留在前端**。它们是展示层的措辞与取向，不是数据 |
| `versionRail.ts` 全部 | **留在前端**。纯视觉布局 |
| 待建的 `buildContextList` | **两侧都有**（7.6） |
| `types.ts` `ContextItem` + `session.context` | 编辑态留前端；**已发出的存档迁走** |

### 7.4 `.trellis/spec/backend/` 那六份空模板由谁在什么时候填

现状：`index` / `directory-structure` / `database-guidelines` / `error-handling` / `quality-guidelines` / `logging-guidelines`，每份 700–800 B 的模板，一条真实约定都没有。

两个选项（**我不替你选**，见 D10）：

| 选项 | 谁 | 什么时候 | 理由 |
| --- | --- | --- | --- |
| **(a)** CONTROL 的建议 | 后端线（Pi） | B1 波，与搭骨架同时 | 写约定的人就是踩坑的人，内容最真实 |
| **(b)** | 我（协调者）先立骨架，Pi 在 B1–B3 补实例 | planning 阶段 + 实现中 | 骨架先在，B1 的评审（G-B1）才有对照物；否则第一波是「自己写规矩自己遵守」，评审无从下手 |

无论选哪个，有一条是仓库里的既有硬约束、不需要讨论：`error-handling` 与 `logging-guidelines` 必须写进
`08-14-first-version-scope/prd.md:250`「日志与错误信息不得写出作品正文或密钥」。

## 8. 决策登记表：本报告中由我做出、等你同意才生效的每一个决策

> 你的原话：「所有的决策都需要汇报给我，让我完全理解、同意之后再开工。」
> 下面是我在这份报告里做出的**全部**判断性决策，逐条列出、附我的理由与替代方案。
> **在你逐条（或整体）点头之前，我不会按任何一条开工。** 标 🚧 的会阻塞派发。

| # | 决策 | 我的理由 | 替代方案 | 在哪一节 |
| --- | --- | --- | --- | --- |
| **D1** 🚧 | **改 `prd.md` 与 `design.md`**，按第 7 节草案各补一节后端契约（规划回滚到 Phase 1） | 两份文件通篇没有后端字样，Pi 拿不到可执行边界 | 不改文件，把契约只写在派发任务书里（代价：契约不进版本库，后续任务无从继承） | §7 · R8 |
| **D2** 🚧 | `implement.md` **只勾 14 个** checkbox（第 1 段 5 + 第 2 段 4 + 第 3 段 5）；「⟳ 回到此刻」与收尾的三条验证命令**不勾** | checkbox 应反映行为成立，不是组件到位；收尾早勾会掩盖第 4–6 段缺口 | 全勾已做的（含行为不成立的） | §2 · Q4 |
| **D3** | **不重写** `versionRail.ts` 去复用 `chronologyRows()`，改为记进 spec 作为已知重复 | 两者视觉语法不同，`chronologyRows` 的返回形状不带 band，复用要先改 `chronology.ts`，风险大于收益 | 按 `implement.md` 原文重写（它明确写了「不要另写」） | §1 第 2 段 · R2 |
| **D4** 🚧 | **FE 分四波、BE 分三波**的切分与并行度 | 波内文件零重叠；W3 单开是因为它是 `08-21` 的对外接口，值得专门评审 | 更少的波次（并行度更高、踩踏风险更大），或全串行 | §5.3 · §5.4 |
| **D5** 🚧 | **文件所有权表**与**每道门的评审清单** | 同波不共享文件是并行安全的唯一保证；评审清单让 Pi / Claude 有可核对的对象而不是泛读 | 不定所有权，靠 worker 自觉 | §5.5 · §5.6 |
| **D6** | `implement.jsonl` / `check.jsonl` 各选 6 / 5 条；**不把三个空壳 frontend spec 喂进去** | 喂 750 B 的空模板只消耗上下文、不提供约束 | 全量喂 spec 目录 | §4 |
| ~~**D7**~~ | ~~投影两侧都实现，权威在后端~~ **已推迟**（归 `backend-backfill`） | agent 那条路不经过前端；而拨版本轴又必须本地即时 | 只在后端算（手感差）；只在前端算（agent 拿不到投影，违反 `design.md` 1.9） | §3.3② · §7.2 |
| ~~**D8**~~ | ~~id 归属~~ **现在不决定**（用户：等 backend-backfill） | 让「离线可写」不需要额外机制，避免前端做 id 重映射 | 后端发 id，前端乐观更新期用临时 id 再换 | §3.3① |
| ~~**D9**~~ | ~~快照存独立表~~ **现在不决定**（用户：等 backend-backfill） | 既然选了 SQLite，内嵌等于把 SQLite 当文件用；三个时点查询要走索引 | 卡片行上内嵌一列 JSON，镜像前端 `snapshots`，DTO 零转换 | §3.4 · Q9 |
| ~~**D10**~~ | ~~spec/backend 六份谁填~~ **已定：归 `backend-backfill`**（CONTROL 受用户授权决定） | 骨架先在，G-B1 才有对照物；否则第一波是自己写规矩自己遵守 | (a) 全由 Pi 在 B1 波填（CONTROL 的建议） | §7.4 |
| **D11** | **override 前后端分置**：编辑态稀疏留前端，已发出的存完整死快照到后端 | 两者是不同对象；混成一个会让历史清单被后来的设定改写 | 统一存一侧 | §3.3③ · §7.2 |
| **D12** | **前 4 个实现提交不回滚**，分支策略从现在这一刻开始生效 | 分支与 `main` 同为 `c5e98d0`，回滚代价远大于收益 | 把 4 个提交从 `main` 上摘下来重放到特性分支 | §5.0 · R5 |
| **D13** | **BE 线的 base 也用本特性分支** | 收尾只有一次合并；后端是全新目录，base 在哪都不冲突 | BE 独立成一条可单独合入 `main` 的线 | §5.0 |
| ~~**D14**~~ | ~~时点当外部只读引用~~ **作废**（Q7 已由用户直接定：地基归 `backend-backfill`）；投影所需时点全序由显式输入传入 | 两棵树的存储可各自演进，接口面是数据结构而不是数据库 | 本树后端直接读时间轴的表 | §3.3④ · Q7 |
| **D15** | 报告里对六段完成度的**判读本身**（哪段算完成、哪段算部分） | 以代码为准、不看 checkbox；每条都附了 `文件:行` | 由某条实现线复核后再定 | §1 · R9 |

**阻塞关系（2026-08-23 更新）**：BE 线已推迟，D7 / D8 / D9 / D10 / D14 全部收口或作废。**现在只剩 D1 / D2 / D4 / D5 挡着 FE 线的 W1**；D3 / D6 / D11 / D12 / D13 / D15 不阻塞开工，但仍需你知情。

**Q3–Q11 已全部收口**，见 §6.2。本任务目前没有待答问题。

## 9. 本轮回写：改了什么、以及我自己拿的每一个主意

Q3–Q6 的答复到达后，我按 CONTROL 列的六项做了规划文件的回写。**以下每一条都还没 commit。**

### 9.1 改了哪些文件、每处改了什么

| 文件 | 改动 |
| --- | --- |
| `prd.md` | ① 把继承态那条验收（原第 108 行）按代码重写，并拆成两条：一条讲「只读」，一条讲三档措辞。② Requirements 末尾新增 `### 持久化与后端范围`。③ 验收里新增 `### 持久化` 一组共 6 条。 |
| `design.md` | ① 2 节里继承态那段按代码重写，并加了一条日期注（2026-08-23 由作者敲定，取代早稿措辞，位置也从描述框上方移到下方）。② 第 6 节 ② ⑥ ⑦ 三条改标「已定（2026-08-23）」，标题从「要你定的六件事」改为「逐条决定」并加一行状态。③「已经定下来的」表补 5 行：继承态措辞、后端底座、后端范围、**不做保存冲突保护**、分支。④ 新增 **第 7 节　后端契约**（7.1 底座 / 7.2 范围 / 7.3 数据形状 / 7.4 接口面 / 7.5 投影权威语义 / 7.6 两侧都算 / 7.7 override 分置 / 7.8 两条待定 / 7.9 明确不做）。 |
| `implement.md` | ⓪ **派发一节改用 `orca orchestration worker-start --worktree new-child`，不再用 `orca worktree create`**（用户新拍板）。① 第 2 段继承态那条按代码重写。② 勾上 14 个 checkbox。③ 未勾的三条各加一句括号注记说明原因。④ 折叠那条虽勾但标了「偏离」。⑤ 新增 **第 7 段　后端**（并行线，8 条）。⑥ 新增 **派发** 一节：子 worktree 命令、固定分工、四波表、每道门的必查项。⑦ 收尾补一条「特性分支合回 `main`」。 |
| `implement.jsonl` | 占位行换成 6 条真实条目。 |
| `check.jsonl` | 占位行换成 5 条真实条目。 |
| `research/coordinator-state-report.md` | 本报告：第 3 / 5 / 6 节改写，新增第 7 / 8 / 9 节。 |

### 9.2 我在回写过程中自己拿的主意（**逐条列出，等你同意**）

| # | 我做的 | 为什么 | 你可以否掉它 |
| --- | --- | --- | --- |
| **N1** | PRD 里把继承态**一条拆成两条**，并写出**三档**措辞（沿用 / 初始 / 有自己的版本） | 代码有三档，原 PRD 只写了「沿用」那一档。只改措辞会留下另外两档没有验收依据 | 改回一条，只描述沿用那一档 |
| **N2** | 同时把说明行的位置从「**上方**」改成「**下方**」 | 代码里说明行在 `<textarea>` 之后。你说的是「按照代码」，位置和措辞在同一句话里 | 若位置其实是要改代码而不是改文档，说一声 |
| **N3** | `design.md` 第 6 节标题从「要你定的六件事」改成「**逐条决定**」，并加一行「本节已无待决项」 | ② ⑥ ⑦ 定了之后，标题与内容对不上 | 保留原标题 |
| **N4** | 「已经定下来的」表补 5 行 | 这张表是这份 design 的决定索引；新决定不进表，下次读的人还是会重问 | 只补其中几行 |
| **N5** | `implement.md` 里**未勾的三条各加了一句括号注记** | 否则读的人只看到一个空框，不知道是没做还是做了一半 | 去掉注记，只留空框 |
| **N6** | 折叠那条**勾了✓但标「偏离」** | 效果达到了（能折叠），但违反了原文「复用 `chronologyRows`，不要另写」的明确指令。勾而不标等于抹掉这次偏离 | 不勾；或勾了不标 |
| **N7** | 后端在 `implement.md` 里编成 **第 7 段**，并明确写「并行线，不阻塞前六段」 | 后端范围只到卡片数据，前六段是 fixture 阶段的界面工作，两者没有依赖 | 改成串行，先后端后前端 |
| **N8** | PRD 的后端内容放在 **Requirements 末尾**，验收另起 `### 持久化` 一组 | 与现有结构一致（需求在上、验收在下） | 换位置 |
| **N9** | `design.md` 的后端契约编号为 **第 7 节**，插在第 6 节与附录之间 | 顺号；不打乱既有的 1.9 / 2 / 3 引用 | 换编号或改成附录 |
| **N10** | jsonl 里**没有**放三个空壳 frontend spec（`directory-structure` / `hook-guidelines` / `state-management`） | 喂 750 B 的模板只消耗上下文、不提供约束 | 全量喂 |
| **N11** | `design.md` 7.8 把 **id 归属**与**跨树契约**写成「**待定**」并附我的倾向，**没有替你定** | 这两条是 D8 / D14 / Q7，你还没答 | — |
| **N12** | 发现「**⟳ 回到此刻**」（文档）vs「**⟳ 当前时刻**」（代码）的分歧，**我没有回写** | 这个按钮行为还没接通，措辞可能随第 4 段再变 | 见 Q10 |
| **N13** | 发现「**存在区间 / 自⟨初始⟩起 · 至⟨一直⟩止**」（文档）vs「**登场时间 → 退场时间**」「初始 / 结束」（代码）的分歧，**我没有回写** | 你答的是继承态那一处，我不确定这一处是否也是你新敲定的 | 见 Q11 |
| **N14** | 把 CONTROL 对「请你会写」的理解（= 回写 PRD）**照办了** | 上下文里只有这一个读法说得通 | 若你的原意不同，我全部回滚 |

### 9.3 CONTROL 的执行理解，我核对的结果

CONTROL 说「如果你觉得我读偏了，报上来别照做」。我逐条核了，**四条都没读偏**：

- **Q3**：代码里的实际文案我原样读出来了（`TensedEditor.tsx:146-171`），没有凭报告转述改。`implement.md` 第 2 段那条旧措辞也确实存在（原第 33 行），已一并回写。
- **Q4**：不勾，已执行。
- **Q5**：范围我守住了——只写「设定卡与关系卡不做」，并在 `design.md` 7.9 与「已经定下来的」表里都显式写明「范围 PRD 第 80 行对**正文**的版本预期要求不受影响」。
- **Q6**：三条已从「我的意见」改标「已定（2026-08-23）」。

---

## 10. 第三轮：Q10/Q11 回写 + BE 线推迟

### 10.1 改了什么

| 文件 | 改动 |
| --- | --- |
| `prd.md` | ① Q10：版本轴按钮「⟳ 回到此刻」→「**⟳ 当前时刻**」。② Q11：存在区间那条验收改写成「界面上是**登场时间**与**退场时间**两个字段，留空显示**初始**与**结束**」。③「持久化与后端范围」整节换成「**持久化 —— 已推迟，不在本任务范围**」，指向 `backend-backfill` 与本报告备查。④ 验收里的「持久化」6 条撤掉，换成一句「本任务不验收持久化」。 |
| `design.md` | ① Q10：5 处「⟳ 回到此刻」→「⟳ 当前时刻」（含两幅 ASCII 图、一个小节标题、附录一条）。② Q11：ASCII 图里「存在区间 自⟨初始⟩起 至⟨一直⟩止」→「登场时间 ⟨初始⟩ → 退场时间 ⟨结束⟩」。③ 决定表新增一行记录 Q10/Q11 的口径。④ 第 7 节加推迟横幅，标题改「**已推迟，等 `backend-backfill` 并入 `main`**」，7.1 从「已定」降级为「草案」，7.3 / 7.8 各加一句「不在本任务决定」。⑤ 决定表里「后端技术底座」「后端范围」两行降级为已推迟；「不做冲突保护」补一句「后端落地时仍然成立」。 |
| `implement.md` | ① Q10：第 2 段那条按钮名改「⟳ 当前时刻」。② 第 7 段标题改「**已推迟，本任务不做**」并加横幅，清单改为「不派发、不勾，只作议题表」。③ 波次表里三条 BE 行划掉标「已推迟」；G1 那行去掉 `rci-be-base-review`。④ G-B1/G-B2/G-B3 三道门划掉标「已推迟」。⑤ 派发一节补一句「本任务只剩 FE 四波」。 |
| `research/coordinator-state-report.md` | 第 3 / 5.4 / 7 节加推迟横幅；§6.2 的 Q7–Q11 全部收口成一张结果表；§8 的 D7/D8/D9/D10/D14 划掉并改写阻塞关系；新增本节。 |

### 10.2 我在这一轮自己拿的主意（等你同意）

| # | 我做的 | 为什么 | 你可以否掉它 |
| --- | --- | --- | --- |
| **N16** | Q11 只改**界面标签**（登场时间 / 退场时间 / 初始 / 结束），**保留「存在区间」作为这对字段的统称** | 代码里屏幕上根本没有「存在区间」这个标签——它只是文档里的域词，和「登场时间」不冲突。若把域词也一并去掉，PRD 会失去指称这对字段的名字 | 把「存在区间」也从文档里换掉 |
| **N17** | `prd.md` 的后端内容我**换成推迟注记**而不是原样保留标注 | CONTROL 说「不要写进 prd.md / design.md」，而「不要删」那句只点名了 implement.md / design.md。PRD 是验收依据，留一组 fixture 阶段验证不了的验收条目会错误地卡住本任务 | 改成和 design.md 一样：保留全文 + 加推迟横幅 |
| **N18** | `prd.md` 验收里的「持久化」6 条**撤掉** | 同上：本任务不验收持久化，留着就是永远勾不上的空框 | 保留但标「本任务不验收」 |
| **N19** | `design.md` 第 7 节**保留全文 + 加横幅降级**，没有删 | CONTROL 明说「不要删」；这节记录的是「这批数据落到任何后端都要回答的问题」，对 `backend-backfill` 有参考价值 | — |
| **N20** | BE 三波与 G-B1/G-B2/G-B3 在表里**划掉保留**而不是删行 | 等 `backend-backfill` 并入 `main` 后本任务要再开一轮，那时不用重写这张表 | 直接删掉 |
| **N21** | 「设定卡与关系卡不做保存冲突保护」这条**保留为已定**，只补了「后端落地时仍然成立」 | 它是用户对**数据语义**的判断，不随后端归属改变；作废它等于将来还要再问一次 | 一并推迟 |
| **N22** | 报告第 3 / 7 节**保留备查**，只加横幅 | CONTROL 说「留在报告里备查即可」 | — |

### 10.3 CONTROL 解读的核对结果

CONTROL 说「如果读偏了报上来别照做」。六条我逐条核了，**都没读偏**，按原样执行了。一处需要你知道的边界：CONTROL 第 1 条说后端契约「不要写进 `prd.md` / `design.md`」，而末尾又说「`implement.md` / `design.md` 里的 BE 内容标成已推迟，不要删」——两句对 `design.md` 的要求不同。我按后者执行（保留 + 加横幅降级），因为它更具体、且「备查」的价值在 design 里最高。`prd.md` 因为是验收依据，按前者执行（换成推迟注记）。这就是 N17 / N19 那两条。

---

## 附：本轮改动的文件（未 commit）

| 文件 | 说明 |
| --- | --- |
| `.trellis/.developer` | 新建（gitignored） |
| `frontend/node_modules/` | `npm ci` 产物（gitignored） |
| `frontend/dist/` | `npm run build` 产物（gitignored） |
| `.trellis/tasks/08-15-relation-cards-injection/research/coordinator-state-report.md` | 本报告（新建） |
| `.trellis/tasks/08-15-relation-cards-injection/prd.md` | 继承态措辞回写 + 后端范围与持久化验收 |
| `.trellis/tasks/08-15-relation-cards-injection/design.md` | 继承态措辞回写 + 第 6 节三条改标已定 + 决定表补 5 行 + 新增第 7 节后端契约 |
| `.trellis/tasks/08-15-relation-cards-injection/implement.md` | 继承态措辞回写 + 勾 14 条 + 新增第 7 段后端与派发一节 |
| `.trellis/tasks/08-15-relation-cards-injection/implement.jsonl` | 占位 → 6 条 |
| `.trellis/tasks/08-15-relation-cards-injection/check.jsonl` | 占位 → 5 条 |

第一轮（评估）只列不写；第二轮（Q3–Q6 答复后）按 CONTROL 的六项做了回写，清单见第 9 节。**全部未 commit。**
