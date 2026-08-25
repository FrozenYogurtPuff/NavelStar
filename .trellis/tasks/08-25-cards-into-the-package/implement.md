# 执行计划：卡片进包，与清单的第三轮打磨

设计见 `design.md`。这份只管顺序、每步做完能验证什么、在哪里停下来回看。

**分两波。**并行度由文件所有权决定，不由工作量决定。

---

## 第 1 波（四条线并行，文件零重叠）

### BE　卡片后端　`backend/**`　— **Pi 实现 / Claude 评审**

- [ ] 迁移：`concept` / `relation` / `card_snapshot` + 存在区间两列。**本轮占 2 号**——已核：`storage.py:18` 是 `CURRENT_SCHEMA_VERSION = 1`、`:128` 是 `MIGRATIONS = {1: _migration_1}`，`08-23` 后续波次没占 2（交接文档写的是「若它们占了 2 你就是 3」，它们没占）
- [ ] 可空父排序若涉及，配 `… WHERE parent_id IS NULL` 的偏索引（`database-guidelines.md`）
- [ ] 概念与关系**共用一条时态写入路径**，不是两套 CRUD
- [ ] 往 `aggregate_assembler` 注册 loader，覆盖 `concepts` / `relations` 占位（占位在 `storage.py:598-599`，**不许删**——它们在你的后端缺席时保持响应形状完整）
- [ ] 往 `cascade_registry` 注册两个 action：删快照、清存在区间两端；**初始描述不动**
- [ ] `time_node_impact` 里硬编码的 `cards` 填成真实数字。**两处**：`timeline.py:269` 的 `"cards": 0` 与 `:280` 的 `"cards": []`
- [ ] 「删这个概念会连带失效几条关系」的独立查询
- [ ] 种子补上 5 个概念 + 2 条关系

**验收**：删一个时间点，挂它上面的快照没了、存在区间两端空了、初始描述一字未动；`cards` 统计是真数。

**回看点**：action 跑在调用方事务里。**不许自己 commit，不许另开连接**——`test_the_cascade_is_one_transaction` 会抓。

### FE-a　空包不再白屏　`session.tsx`

- [ ] 六个写死的初始 id 改为从加载到的作品推导
- [ ] 「没有选中」是各页都渲染得出来的**合法状态**，不是需要处处 `?.` 防御的意外
- [ ] 空包回归测试

**验收**：打开一个没有任何卷章的包，界面显示空态、不崩。

**回看点**：修法不是给每个读取点加 `?.`，那是把结构问题摊成十几处补丁。

### FE-b　右栏九条　`VariantAWrite.tsx` + `TreePicker.tsx` / `PickerHost.tsx`

- [ ] ① 顶部说明 →「基于当前选区自动计算」
- [ ] ②「加入」→「添加」**五处**，并复核有无例外
- [ ] ③ ✎ 加文字：有说明「编辑说明文本」/ 无「添加说明文本」
- [ ] ④「换版本」→「选取时间节点」
- [ ] ⑤⑥⑦⑧ 四个 picker 已添加项禁选，**统一一种禁用样式**，机制只在 `TreePicker` 一处
- [ ] ⑪ **删掉** `VariantAWrite.tsx:787` 那条「当前故事时间来源」横条。不挪、不改写、不补理由。`:732` 的裸 `<Tag>` **保持原样**（作者没提过它，不借机改）
- [ ] ⑪ 连带：`MarginPanel` 的 `time` prop 里 `source` 删完就没人读了——收成 `{ title }` 或改收整个 `StoryTime`，**倾向后者**（同文件 `:366` 本来就整体传，窄化版是异类），在 `worker_done` 里说明选了哪个

**验收**：四个 picker 里已添加的项灰掉点不动，且四处长得一样。

**回看点**：禁用逻辑不要在四个调用点各写一遍；`TreePicker` 已有 `selectable`，传「已添加的 id 集合」进去。

### FE-c　两条越界提示　`VariantA.tsx` + `model.ts`

- [ ] `subtreeOutsideOwn` 返回值带上**是哪个子节点**
- [ ] `subtreeTimeDiffersFromOwn` 从 `boolean` 改成返回**谁越界、越了哪个时间节点**
- [ ] ⑨ 正文越界提示按新措辞
- [ ] ⑩ 时间越界提示按新措辞

**验收**：把一个子节点的对应正文拖出父节点范围，提示能说出是哪个子节点、越界到哪一章。

**回看点**：`model.ts` 是 `08-23` 也改过的文件。**改动要小而准，别顺手重构。**

---

## 门 G1

| 线 | 评审 | 必查 |
| --- | --- | --- |
| BE | **Claude** | 级联在一个事务里（把 action 改成自己 commit，`test_the_cascade_is_one_transaction` 必须红）；初始描述真的没被动；`cards` 统计与实际删掉的一致；占位没被删 |
| FE-a | **Pi** | 空包不崩**要有测试**；「没有选中」是合法状态而不是补丁堆；别处没有被顺手加上 `?.` |
| FE-b | **Pi** | 四处禁用样式**真的一样**；禁用逻辑只有一处实现；「加入→添加」没有漏网 |
| FE-c | **Pi** | 两个函数的新返回形状没有把「是否」和「谁」混成一个含糊的东西；`model.ts` 的改动范围没有超出这两条 |

---

## 第 2 波（两条线并行，等第 1 波合入）

### FE-d　卡片接上后端　`session.tsx`（FE-a 的同一条线）

- [ ] `concepts` / `relations` 改从 `GET /work` 取
- [ ] **删掉 `withDeferredCards()`**
- [ ] **单独评估 `withMockedPanels()`** 并给出结论——**不许跟着一起删**，两者理由不同
- [ ] 预算相关的演示与测试改用**显式小预算**，不再依赖 fixture 的假字数
- [ ] **写入部分按住。**卡片的写调用走 `wire-the-writes` 那条线出的统一机制，**不要自己发明一套**——
      规格在它的 `research/write-path-contract.md`。规格没到就先只做读侧与删 `withDeferredCards`，
      写入等规格到位再接（design 1.7）

**验收**：改一张设定卡，**刷新页面，改动还在**。

> 这条验收需要写入，所以它落在「规格到位之后」那一半。**规划里原本只写了读侧，是个真空缺**——
> 2026-08-26 由 `wire-the-writes` 的跨树问询问出来的。不补的话，它会表现成
> 「worker 自己发明了一套写法并且交活了」，而不是「缺了个功能」。

**回看点**：fixture 的 `wordCount` 是装饰性的（`c1` 标 2840，正文只有一句话 14 个字）。
接上真后端之后那些数字会变成真的，任何靠它演示「按章补足预算」的东西都会当场失效。

### FE-e　⑫ 区间外的版本失效但不删除　`model.ts` / `versionRail.ts` / `pickers.ts` / `contextList.ts` / `variants/VersionRail.tsx` / `variants/TreePicker.tsx`

**失效是算出来的，不是存下来的。**判定只有一处：`project(work, card, 该版本的时间点).state !== "active"`。
**不要另写区间比较，不要加 `disabled` 字段。**理由见 design 4.1 / 4.7。

- [ ] `versionAt()` 取「≤ 当前时间的最近一份快照」时**跳过失效的**；都失效则退回初始描述
- [ ] 版本轴的「上一个 / 下一个更新版本」步进**跳过失效的**——现在会跳进去，作者到了却读不到那一版
- [ ] `defaultMoments()` 的默认选中与「此刻正在改变」判定只看**未失效的**快照
- [ ] `cardsChangingAt` / `cardsAppearingAt` / `cardsEndingAt`：失效的快照**不算**在变
- [ ] 多选时间点选择器里失效的时刻**禁选**，**复用 ⑤⑥⑦⑧ 那一套禁用样式**（不另做一套），行上写明原因
- [ ] 版本轴的视觉**不用改**——它本来就把卡不在场的整段灰掉，失效版本正落在那一段里。要改的是逻辑

**验收**：区间从 `t0-t3` 收成 `t1-t2`，`t0-t1` 与 `t2-t3` 的版本读不到也选不了、但没被删；放宽回去它们自动回来。

**回看点**：`existsFrom` / `existsUntil` **那一刻本身在内**（闭区间）——这是 `project()` 已有的语义，
不是这一条新定的。收窄后若某刻的快照失效，那一刻读到的是**初始描述**，这是正确结果不是 bug，要有测试。

---

## 门 G2 与收尾

- [ ] G2 · FE-d：Pi 评，重点是 `withMockedPanels` 的结论有没有理由、预算演示有没有还在靠假字数
- [ ] G2 · FE-e：Pi 评。**必查**：失效判定是不是只有 `project()` 一处（有没有偷偷另写区间比较）、有没有加 `disabled` 字段、边界是不是闭区间（`existsFrom` 那一刻的版本仍有效）、禁用样式是不是与 ⑤⑥⑦⑧ **同一套**；并**把区间放宽一次，确认那些版本自己回来了**
- [ ] `npm run typecheck` / `npm run test:run` / `npm run build`
- [ ] `backend/` 验证四步
- [ ] 浏览器回归：**样例包 + 空包**各走一遍
- [ ] `.trellis/spec/` 记录本轮学到的
- [ ] 起 dev（随机端口 + `--strictPort`）请作者 review，**不自行合并**

---

## 派发

规矩与上一轮相同，不再重述，只列本轮的具体值：

- **分工**：前端实现 `claude` / 前端评审 `pi`；**后端实现 `pi` / 后端评审 `claude`**
- **命名**：`<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]`，本任务 initials = **`citp`**
- **base**：一律 `--base-branch <本轮特性分支>`，显式给
- **`w` 只标 sub-feature**；评审意见与对应修改**不许自增 `w`**，优先用原 implementer 与 reviewer 原地闭环，原地做不了才 `-r<N>`
- **reviewer 只出意见，一行都不改**
- **上浮**：拿不准就 `ask` 阻塞；有把握且属于记账 / 机制 / 被技术约束逼出来的自己定，在 `worker_done` 里说一声
- 每份任务书交代：`task.py start`、补 `.trellis/.developer`、`npm ci`、只准动哪些文件、**做完提交到本子分支**

第 1 波四条线的文件所有权：

| worker | 只准动 |
| --- | --- |
| `citp-be-cards` | `backend/**` |
| `citp-fe-empty` | `frontend/src/session.tsx` + 其测试 |
| `citp-fe-panel` | `frontend/src/variants/VariantAWrite.tsx`、`TreePicker.tsx`、`PickerHost.tsx` + 其测试 |
| `citp-fe-overflow` | `frontend/src/variants/VariantA.tsx`、`frontend/src/model.ts` + 其测试 |

第 2 波两条线的文件所有权：

| worker | 只准动 |
| --- | --- |
| `citp-fe-cards`（`citp-fe-empty` 这条线的第二次派工） | `frontend/src/session.tsx` + 其测试 |
| `citp-fe-window`（⑫） | `model.ts`、`versionRail.ts`、`pickers.ts`、`contextList.ts`、`variants/VersionRail.tsx`、`variants/TreePicker.tsx` + 其测试 |

**同波内没有任何文件被两个 worker 共享。**`session.tsx` 两波都归同一条线，是它的第二次派工。

**⑫ 为什么必须在第二波**：它横跨 `model.ts` 与 `TreePicker.tsx`，第一波里这两个文件分别被 `citp-fe-overflow` 与 `citp-fe-panel` 占着；而且它要**复用 ⑤⑥⑦⑧ 建的那套禁用样式**，本来就该排在其后。
