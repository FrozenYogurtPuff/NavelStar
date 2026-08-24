# 执行计划：关系卡与时态注入合同

设计见 `design.md`。这份文件只管顺序、每步做完能验证什么、以及在哪里停下来回看。

分六段。**每一段做完都应该能在浏览器里看到一个变化**——这是排序的唯一原则，否则前四段全是看不见的水下工程。

---

## 第 1 段　世界侧进入应用状态

**为什么第一**：世界观页现在只能看不能改（描述框是 `defaultValue`，session 里没有任何设定相关的变更函数）。后面每一段都依赖「设定能改」。

- [x] `concepts` / `relations` 进 session 状态，纳入 `planWork`
- [x] 概念：新建、改标题 / 类型 / 描述、删除
- [x] 删除概念时的确认框带上连带失效的关系数量
- [x] 关系：新建、改类型 / 方向 / 描述、删除
- [x] 描述写入的目标由「正在查看的时刻」决定：初始 → `description`，某时刻 → `snapshots[id]`

**验收**：在世界观页改一段描述，切走再回来，改动还在。

**回看点**：`planWork` 的 `useMemo` 依赖数组要带上新的两个数组，否则时序图和时间轴的缓存不会失效。

---

## 第 2 段　版本轴

**产出**：一个组件，概念卡与关系卡共用。

- [x] 横排时间点；有自己版本的点实心，其余空心
- [x] 游标标出当前查看时刻，可点可拖　←（3px 阈值分拖与点；落在折叠刻度上展开并停在段内第一刻，展开压到松手之后）
- [x] 「⟳ 当前时刻」　←（W1 接通 `nowId` 后行为成立；评审实测「把 `nowId` 改回 `null` 测试就红」）
- [x] 时间点多时按文件夹折叠——**复用 `chronologyRows` 那套展开边界**，不要另写　←（**偏离**：另写了 `versionRail.ts`，未复用 `chronologyRows`。作者已接受不重写；约束已记入 `.trellis/spec/frontend/component-guidelines.md`「The time tree is flattened to a folded frontier in two places, on purpose」——**改折叠规则时两处都要改**）
- [x] 拨到没有自己版本的时刻：描述框只读 + 描述框**下方**写「沿用 X 版本」＋「更新当前版本」
- [x] 「删除这一刻的版本」

**验收**：`?fixture=stress` 下拨动版本轴不卡、不溢出；沈砚这张卡看得到它在「青绫抵司」有版本、别处没有。

---

## 第 3 段　存在区间与关系区

- [x] 存在区间：两个可空时间选择器（复用已有的时间点 picker）
- [~] ~~下方一行显示当前查看时刻下的投影结果~~　←（W2 做过一版；**2026-08-24 作者 review 后判定没必要，W5 整行删除**）
- [x] 概念卡内的关系区：列出该概念参与的全部关系，显示对端、类型、方向、此刻状态
- [x] 就地新建关系；建完两端都看得见
- [x] 设定列表切换「按概念 / 按关系 / 此刻」
- [x] 「此刻」这一档分三组列出全部设定与关系

**验收**：给程录事设上「自青绫抵司起」，把版本轴拨到入司夜，左栏「此刻」档里他出现在「尚未出现」组。

---

## 第 4 段　「此刻」跨页与三个按钮

- [x] 「此刻」由创作光标推导，**只读**地显示在全局顶栏
- [x] 世界观页 / 时间轴页各有自己的「查看时间」，默认等于此刻；拨开后顶栏提示偏离并可一键回去　←（两页同构的三态；顶栏偏离提示对文件夹不报——文件夹是一段时间不是一个时刻）
- [x] 时间轴页「⟳ 此刻」：滚动到并选中当前故事时间对应的时间点　←（会展开折叠、必要时清筛选）
- [x] 时间轴页详情补「此刻新出现 / 此刻退场」两组（`cardsAppearingAt` / `cardsEndingAt`，与 `cardsChangingAt` 同形）　←（三者共用 `tensedCards` + `cardsAt`，各自独立过滤，没有谁靠减去另外两个；一卡同时命中两组时在组件层去重）
- [x] 节点树「⟳ 此刻」：唯一命中直接下钻；本线无命中给提示与跳转入口；多处冲突弹**计划节点 picker**　←（走 `currentStoryTime()` 的 `sourceNodeId` / `conflicts`，新导出纯函数 `planNodeAtCaret` 使 A/B/C 可单测；B 给跳转入口而不自动换线）
- [x] 计划节点 picker：`TreePicker` 第**四**处复用（第三处是 W1 之前就加的概念 picker）

**验收**：在第七章某处停下，切到世界观页——看到的是那一刻的沈砚，不是初始那版。

**回看点**：拨动世界观页的查看时间**不得**影响创作页的清单。这条要有测试。

---

## 第 5 段　多选时间点 picker

- [x] `TreePicker` 支持多选
- [x] 实心 / 空心：这一刻这张卡有没有自己的版本
- [x] 「← 此刻」标记
- [x] 默认选中此刻那版；**若此刻正好有快照，默认改为选中前后两版**并给出提示
- [x] 「重置默认」

**验收**：给「沈砚 →怀疑→ 程录事」开这个 picker，此刻在结案前夜时，默认已选中青绫抵司 + 结案前夜两条。**已通过。**

**第 6 段要照着接的形状**（W1 留下的）：`PickerHost` 的新 request kind `moments` —— `open({ kind: "moments", title, card, now, current?, onPick })`，`card` 直接传概念或关系（共用 `Tensed`），`onPick` 回传的数组已按 `pointRank` 排好故事顺序，`null` 表示「初始」。默认值另导出为纯函数 `defaultMoments(work, card, nowId) -> { selected, changingNow }`（`pickers.ts`），`changingNow` 直接决定要不要预填「这一刻正在转变…」。

---

## 第 6 段　上下文清单

**这一段是本任务的目的地。**前五段都是为它铺路。

- [x] `buildContextList(work, 焦点, 此刻)` —— **纯函数**，不读组件状态　←（`contextList.ts`；评审实测：插一个 `Date.now()` 进去，纯函数测试就红）
- [x] `projectCard(cardId, 此刻)` —— 独立单元　←（`model.ts`，查找 + 转调 `project()`，没有第二份投影语义；`not-yet` / `ended` 刻意不带 `text`——agent 查一个还没出场的人，该得到「还没出场」，不是他将来的样子）
      （这两条是 `08-21-agent-context-retrieval` 的前置接口，形状不要走样）
- [x] 五区渲染：当前选区 / 计划 / 关联正文 / 关联设定与关系 / 关联资料　←（顺序即送出顺序，评审逐段对过 `renderContextList`）
- [x] 每区「＋ 加入其他…」；每项可写一句说明；手动项带图钉、排在自动项之后
- [x] 顶部「重置」；手动项 ✕；改过版本的自动项 ⟲
- [x] 勾选与版本选择存**稀疏覆盖**（`override[id] ?? 默认值`），不是整份快照　←（`session.tsx` 的 `contextOverrides` / `contextAdditions` + 纯函数 `applyContextOverrides`；判别性测试：改一项→移光标→未改的跟着变、改过的保持覆盖且顺序词重算）
- [x] 关联正文按章补足预算，每章一条带字数
- [x] 送出文本：单版本不带时间点名；多版本写「先前（X）…… 此刻（Y）……」；计划节点标注为安排　←（`renderContextList`，只依赖 list 不依赖 `work`；「（截至：」有专门测试守住，评审实测能红）
- [x] 版本标签写作「◷ 时间点名」　←（点它跳到世界观页那张卡的那一刻）
- [x] 「＋ 加入大纲」占位（等 `08-21-volume-chapter-outline`）　←（显示为不可用而非隐藏；`available=false` 的项无论勾没勾都不进送出文本）

**验收**：把光标移到第八章，清单里沈砚是「◷ 青绫抵司」那一版；手动加入那条怀疑关系并选前后两版，预览里出现「先前（青绫抵司）…… 此刻（结案前夜）……」。

**回看点**：稀疏覆盖是「作者往后写、某张卡自己亮起来」能成立的唯一原因。存成整份快照就没有这个性质了。

---

## 第 7 段　后端 —— **已推迟，本任务不做**

> **2026-08-23 状态变更。** 本任务**不建后端**，回到纯 fixture 阶段推进（与 `docs/frontend-roadmap.md:51` 一致）。
> 后端地基由 **`backend-backfill`** 那条 feature 线施工；等它并入 `main` 之后，本任务再开一轮，
> **基于那时的真实后端**更新进展。
>
> 下面的清单**不派发、不勾**，只作为届时对齐用的议题表。技术选型（FastAPI / SQLite / `backend/` 目录）
> 与表结构一律归 `backend-backfill` 定，本任务不替它选。`.trellis/spec/backend/` 六份空模板同样归它。

- [ ] 建 `backend/` 骨架；填 `.trellis/spec/backend/` 六份空模板（现在全是 700–800 B 的占位）
- [ ] 概念与关系的表结构、DTO，以及**共用一条时态写入路径**
- [ ] 快照读写、存在区间、删某一时点的版本
- [ ] 删概念 → 连带删关系；以及**删除前**的「会连带失效几条」查询
- [ ] `projectCard`；与前端 `model.ts` 共用一份语言无关的用例表，两侧各跑一遍
- [ ] `cardsChangingAt` / `cardsAppearingAt` / `cardsEndingAt`
- [ ] `buildContextList` 服务端实现；已发出清单的存档与读取
- [ ] **不做**保存冲突保护（作者已定为过度设计，见 `design.md` 7.9）

**验收**：改一张设定卡，关掉浏览器再打开，改动还在；同一时刻同一张卡，世界观页显示的描述与送给模型的描述逐字相同。

**回看点**：`projectCard` 与 `buildContextList` 是 `08-21-agent-context-retrieval` 直接暴露成 tool 的接口，形状不要走样。

---

## 派发

**本 worktree 只做规划、设计与协调，不写业务代码，也不在本 worktree 里开 sub-agent 干活。**每条实现线走 orchestration 起一个子 worktree —— 子 worktree、终端、Task、Dispatch 一次建好，协调者可以真正等 `worker_done`，而不是轮询终端：

```bash
# 先为这条线建 Task，拿到 <task_id>，然后：
orca orchestration worker-start --task <task_id> --worktree new-child \
  --name <名字> --base-branch relation-cards-injection --agent claude    # 前端实现
orca orchestration worker-start --task <task_id> --worktree new-child \
  --name <名字> --base-branch relation-cards-injection --agent pi        # 后端实现
```

固定分工：**前端实现 claude / 前端评审 pi；后端实现 pi / 后端评审 claude。** 评审同样是一条 worker-start，不用 sub-agent 代替。

**2026-08-23：本任务只剩 FE 四波。**后端已推迟（见第 7 段），BE 那三波与 G-B1/G-B2/G-B3 三道门本轮都不派发，保留在表里是为了等 `backend-backfill` 并入 `main` 后再开一轮时不用重写。

几条只会踩一次的坑：

- **不要用 `orca worktree create`。** 它只建 worktree 和终端，没有 Task / Dispatch，协调者只能轮询终端去猜进度。`worker-start` 才有 `worker_done` 可等。
- `--base-branch relation-cards-injection` 必须显式给，否则用仓库默认 base（`main`）。子分支汇到本特性分支，收尾时特性分支一次性合回 `main`，过程中不往 `main` 直推。
- `--worktree new-child` 让子 worktree 挂在协调者名下，Orca 里能看出树形。
- **每份任务书都要交代开工前提**，否则 worker 一上来就卡：`python3 ./.trellis/scripts/task.py start 08-15-relation-cards-injection`；补 `.trellis/.developer`（被 gitignore，新 worktree 没有，两行 `name=` / `initialized_at=`）；前端线还要 `cd frontend && npm ci`；验证命令 `npm run typecheck` / `npm run test:run` / `npm run build` 都在 `frontend/` 下。
- 任务书里要写清**只准动哪些文件**（见下表），同一波内文件不重叠是并行安全的唯一保证。
- worker 有问题走 `orca orchestration ask` 阻塞提问，不要让它把问题写进文件然后停下。

### 评审返修：默认原地闭环，不开新 worktree

**Reviewer 只出意见，不得改代码——实现不改，测试也不改。**评审者一旦动手，被评审的东西就没人评了。

默认路径（小问题）：

1. Reviewer 出意见，只出意见
2. 协调者把意见转给**原来那个实现 worker**（它的 worktree 与终端还在），让它就地改
3. 改完交回**同一个 Reviewer** 复审
4. 还有意见就再来一轮，**直到无意见为止**

这个循环里，实现 worker 与 reviewer 的 worktree **都保持存活**——不要 `worker-release`，不要关终端。

**只有「应修改内容过多」才另开一轮实现 worktree**，命名加 `-r<N>`：

```
rci-fe-w2-time-picker            实现
rci-fe-w2-time-picker-review     首轮评审
rci-fe-w2-time-picker-r2         改动过多，另开一轮实现
rci-fe-w2-time-picker-r2-review  对应的评审
```

「过多」的判据由协调者定，但**要在汇报里说清楚为什么判为过多**。

> **本任务的评审任务书与这条冲突，是错的。**当时写的是「只在两种情况下动手改：客观错误（拼写、明显 bug、
> 测试写错），且改动落在指定文件里」——那等于授权 reviewer 改代码。四道门的 reviewer 实际都没动手
> （都报了「未改文件、无需提交」），所以结果没出事，但模板不能照抄。
> 往后评审任务书里那一段应当写成：**只出意见，一行都不要改；需要改的交回原实现 worker。**

### 上浮规矩（写进每一份子 worker 任务书）

两条规则，分界是**你自己有没有把握**：

- **有把握，且属于记账 / 机制 / 被技术约束逼出来的方案** —— 自己定，在 `worker_done` 里说一声即可。
- **拿不准** —— 不管看起来多小，**立刻用 `orca orchestration ask` 阻塞上浮**。
  不要「先按自己的想法做着，回头再说」，也不要攒到 `worker_done` 里一起报。

判断自己算不算「拿不准」的信号，出现任何一个就是：

- 你在两个方案之间来回；
- 你要写「我倾向……但是」；
- **你发现文档和代码打架**；
- 你要替用户推断他没说过的意图。

> 本任务里 W3 就撞上了第三条（`design.md` 1.8 与第 6 节 ⑦ 互相矛盾）。它当时按「晚者优先」自己定了、
> 在 `worker_done` 里报的——结论正确，但按这条规矩应当当场 `ask`。文档打架意味着**有人的意图没被记下来**，
> 猜对了也只是运气好。

### 收尾：不合并，请作者 review

特性做完**不要合回 `main`**。改成把成品摆到作者面前，合不合由他看过决定：

```bash
PORT=$((RANDOM % 10000 + 30000))
cd frontend && npm run dev -- --port $PORT --strictPort
```

- **随机端口 + `--strictPort`**。默认的 5173 常被别的 worktree 占着，而 vite 不加 `--strictPort` 会
  悄悄递增到下一个空端口——那个端口很可能是别人的服务。**汇报里必须写出实际端口号**，不要写「默认端口」。
- 起好之后 `orca tab create --url http://localhost:$PORT --json`，然后告诉作者四样：
  **URL、这一版包含什么、建议重点看哪几处、两条 fixture 怎么切**。

> 本任务的浏览器回归里，页面自己跳到了另一个 worktree 的 5173，有一次观察是在**别人的构建**上做的。
> 每条观察都核一下 `orca eval` 返回里的 `origin`。

### worktree 命名规范

规范全文在主 checkout 的 `docs/conventions/worktree-naming.md`。要点：

**分控自己**用完整特性名不缩写（本 worktree `relation-cards-injection` 已合规）。

**派生的实现 / 评审 worktree**，顺序固定不可调换：

```
<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]
```

| 段 | 说明 |
| --- | --- |
| `<initials>` | 特性名各段首字母。`relation-cards-injection` → `rci` |
| `<fe\|be>` | **必填，紧跟首字母**。前端 `fe` / 后端 `be`——它同时决定实现用哪个 agent |
| `w<N>` | 期数。只有一期时省略，多期从 `w1` 起 |
| `<slug>` | 该期做什么，kebab-case，两三个词 |
| `r<N>` | 轮数。**第一轮省略**，返修后从 `r2` 起 |
| `review` | 评审 worktree 加在最后 |

```
tmc-fe-now                       前端，无期号
tmc-be-w1                        后端，第一期
tmc-fe-w2-time-picker            前端，第二期，时间选取
tmc-fe-w2-time-picker-review     首次评审
tmc-fe-w2-time-picker-r2-review  第二轮评审
```

配套三条：

- **worktree 名 = 分支名**，不要另起分支名。
- **base 永远是本特性分支**，`worker-start` 显式带 `--base-branch relation-cards-injection`。
- **display name 与 worktree 名一致**，不要另起中文显示名——中文名在 CLI 选择器里不好用。

> **本任务已经在跑的不改名。**改名要连分支与 dispatch 一起动，代价大于收益。
> W1–W4 建于规范之前，缺 `w<N>` 段（`rci-fe-now` 本该是 `rci-fe-w1-now`，`rci-fe-core` 本该是 `rci-fe-w3-core`，
> 依此类推）。**从 G4 起新开的一律照规范**，例如 `rci-fe-w4-list-review`。

### 波次

| 波 | 子 worktree | agent | 只准动 | 交付 |
| --- | --- | --- | --- | --- |
| W1 | `rci-fe-now` | claude | `session.tsx`、`variants/VariantA.tsx`、`variants/WorldWorkbench.test.tsx` | 第 4 段的「此刻」底座：顶栏只读此刻、世界观页查看时间默认等于此刻、偏离提示与一键回去、`nowId` 接真值；补「拨世界观页不影响创作页」的测试；修好 `WorldWorkbench.test.tsx:322` 那条**因为错误原因通过**的测试 |
| W1 | `rci-fe-picker` | claude | `variants/TreePicker.tsx` 及其测试、`pickers.ts`、`variants/PickerHost.tsx` | 第 5 段整段 |
| ~~W1~~ | ~~`rci-be-base`~~ | ~~pi~~ | — | **已推迟** —— 归 `backend-backfill` |
| — | | | | **门 G1**（`rci-fe-w1-review` / pi） |
| W2 | `rci-fe-buttons` | claude | `model.ts`、`variants/TimelineWorkbench.tsx`、计划页节点树、`variants/PickerHost.tsx` | 第 4 段其余：两个新查询、时间轴页与节点树的 ⟳此刻、计划节点 picker |
| W2 | `rci-fe-patch` | claude | `variants/TensedEditor.tsx`、`variants/VersionRail.tsx` | 第 2/3 段补缺：active 态的投影结果行、游标可拖 |
| ~~W2~~ | ~~`rci-be-cards`~~ | ~~pi~~ | — | **已推迟** |
| — | | | | **门 G2** |
| W3 | `rci-fe-core` | claude | `model.ts` 或新建 `contextList.ts` + 测试，**不碰任何 `.tsx`** | 第 6 段前两条 + 送出文本渲染 |
| — | | | | **门 G3 —— 最重要**：这两个函数是 `08-21` 的对外接口 |
| W4 | `rci-fe-list` | claude | `variants/VariantAWrite.tsx`、`session.tsx`、`types.ts` | 第 6 段其余：五区 UI、稀疏覆盖 |
| ~~W4~~ | ~~`rci-be-project`~~ | ~~pi~~ | — | **已推迟** |
| — | | | | **门 G4** + 全量 check + 收尾 |

同一波内没有任何文件被两个子 worktree 共享。每一波做完，子分支合回本特性分支；收尾时特性分支一次性合回 `main`，过程中不往 `main` 直推。

### 每道门要盯什么

| 门 | 评审 | 必查 |
| --- | --- | --- |
| G1 | pi 评前端 | 「此刻」是只读推导值，不能被反向写；拨世界观页**不得**影响创作页，且测试真的断言了具体时刻而不是只断言 disabled；TreePicker 多选没有破坏已有的单选调用方 |
| G2 | pi 评前端 | 三个 `cardsXxxAt` 同形；计划节点 picker 是 TreePicker 复用而不是新组件；节点树 ⟳此刻 的冲突分支走了 `currentStoryTime()` 的 `conflicts` / `sourceNodeId` |
| G3 | pi 评前端 | 两个函数是**纯函数**，不读组件状态；签名与 `design.md` 1.9 一致；送出措辞逐条对 PRD，**全文不出现「（截至：X）」** |
| G4 | pi 评前端 | 稀疏覆盖是 `override[id] ?? 默认值`，不是整份快照；清单顺序 = 送出顺序 |
| ~~G-B1~~ | ~~claude 评后端~~（**已推迟**） | 目录与新填的 spec 一致；错误与日志不写出正文与密钥 |
| ~~G-B2~~ | ~~claude 评后端~~（**已推迟**） | 级联与 `session.tsx` 的 `deleteConcept` 逐条对齐；影响面查询的数字与界面一致；概念与关系确实共用一条时态写入路径 |
| ~~G-B3~~ | ~~claude 评后端~~（**已推迟**） | 共享用例表两侧都跑通；`projectCard` 三态边界与 `model.ts` 的 `project()` 完全一致 |

---

## 收尾

- [x] `.trellis/spec/frontend/` 记录本次学到的东西　←（三处：`component-guidelines.md` 两处折叠前沿必须同步改；`state-management.md` 填了「派生值不复制」的三态查看时间与「稀疏覆盖不是整份快照」含判别性测试的写法；`quality-guidelines.md` 加了两条禁令——投影语义只有一份、送出措辞只有一处）
- [x] `npm run typecheck` / `npm run test:run` / `npm run build`　←（432 项全过）
- [x] 浏览器回归：主 fixture 与 `?fixture=stress` 各走一遍　←（见 `research/browser-regression.md`）
- [ ] 特性分支合回 `main`
- [ ] 提交、归档、记 journal

---

## 已经建好、不要重写的

| 东西 | 位置 |
| --- | --- |
| `currentStoryTime()` 五档推导（含冲突、本轮覆盖、`sourceNodeId`） | `model.ts` |
| `project()` 投影 | `model.ts:619` |
| `cardsChangingAt()`（已含关系） | `model.ts` |
| `TreePicker`（章节 / 时间点两处已验证） | `variants/TreePicker.tsx` |
| `chronologyRows()` 折叠边界 | `chronology.ts` |
| 「基线」→「初始」措辞 | 已全部改完 |
