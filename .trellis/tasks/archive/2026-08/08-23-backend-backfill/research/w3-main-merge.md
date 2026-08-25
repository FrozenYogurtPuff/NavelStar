# 把 `main` 合进 `backend-backfill`：不变式核对与决策记录

分支 `bb-fe-w3-main-merge`，base 是 `backend-backfill`（`dfd3711`），合入 `main`（`134c7e9`）。
分叉点 `c5e98d0`，`main` 侧 48 个提交。**未合并进 `backend-backfill`，未碰 `main`。**

冲突落点比预估小：`git merge` 只在 5 个文件里报冲突，共 7 个 hunk。
`types.ts` / `model.ts` / `pickers.ts` 全部自动合并成功且语义正确（下面逐条核过）。

---

## 一、最强的一条证据：合并后 vs `main` 的差集

判断「有没有把 rci 合掉」，最可靠的看法不是读冲突，是看**合并结果相对 `main` 还差什么**。
`git diff main -- frontend/src` 的结果，与我们这条线原本的 `git diff c5e98d0 HEAD` 逐文件对得上，
只多出下面这些为合并而做的适配：

| 文件 | 本线原有改动量 | 合并后 vs `main` | 差额来源 |
| --- | --- | --- | --- |
| `session.tsx` | 488 | 490 | 冲突②取 rci 的三态、冲突①并入 `withoutKey` |
| `variants/VariantA.tsx` | 22 | 22 | 无 |
| `variants/VariantAWrite.tsx` | 44 | 45 | `MarginPanel` 补 `const session = useSession()` |
| `contextList.ts` | 0（rci 新增） | 9 | `beat.start/end` → `beat.range`（见四·1） |
| `contextList.test.ts` | 0（rci 新增） | 21 | 字数预算改传显式值（见四·2） |
| `variants/VariantAWrite.test.tsx` | 8 | 59 | 预算缝 + 选择器消歧（见四·2） |
| `types.ts` / `model.ts` / `pickers.ts` | 49 / 2 / 4 | 49 / 2 / 4 | 无 |

**rci 独占的六个文件与 `main` 逐字节相同**：
`variants/TreePicker.tsx`、`variants/PickerHost.tsx`、`variants/TensedEditor.tsx`、
`variants/TimelineWorkbench.tsx`、`variants/VersionRail.tsx`、`variants/VersionDiff.tsx`。
`variants/VariantAWrite.tsx` 里 rci 重写的右栏「正在参考」整栏（+768）一行未动。

---

## 二、不变式清单逐条核对

对照 `.trellis/tasks/archive/2026-08/08-15-relation-cards-injection/research/handover-to-backend-backfill.md`。

### `session.tsx`

**① 「此刻」只读，任何地方不反写 —— 保住。**
`nowTimeId`（`session.tsx:490`）是 `useMemo` 包着 `currentStoryTime(...)` 的推导值，
全文件只有这一处产生它，没有任何 `setNowTimeId`。
`grep -n 'nowTimeId' src/session.tsx` 的全部出现：声明（:107）、推导（:490）、
被两个 override 读取（:501 / :511）、被两个 setter 用作「等于此刻就丢掉 override」的判据（:508 / :514）、
以及两处放进 context value（:921 / :1176）。**没有写入点。**

**② 三态查看时间 —— 保住，且 `undefined` 与 `null` 分开。**
这是 5 个冲突里唯一一个「我们这边的旧代码会把 rci 合掉」的地方。
基线与我们这边都是 `const [timeNodeId, setTimeNodeId] = useState<string | null>("t3")`（我们没改它，
是 base 原样），rci 把它换成了三态 override。**取 rci 一侧。**

合并后：
- `worldTimeOverride`（:374）与 `timelineNodeOverride`（:424）都是 `string | null | undefined`，初值 `undefined`。
- 两处「回到此刻」都是 `setXxxOverride(id === nowTimeId ? undefined : id)`（:508 / :514）——**丢掉 override，不是钉住今天这个值。**
- 删时间点的级联（:888-891）把落空的 override 重置为 `undefined` 而不是 `null`，注释写明理由。

**③ `contextOverrides` 稀疏覆盖 —— 未被触碰。**
`git diff main -- src/session.tsx` 里 `contextOverrides` / `applyContextOverrides` / `contextAdditions`
**零命中**——这段代码相对 `main` 一个字符都没变。
setter 仍是 `setContextOverrides((held) => ({ ...held, [id]: ... }))`，删除走 `withoutKey`，
重置是 `setContextOverrides({})`；清单仍由 `buildContextList()` 每次重算。

**④ 每个列表状态配一个 ref，setter 同时写两处 —— 保住，与 `main` 的模式逐条一致。**
`nodesRef` / `timeNodesRef` / `conceptsRef` / `relationsRef` / `beatsByChapterRef` / `draftsRef` 都在。
render 期同步的三条（`nodesRef` / `timeNodesRef` / `beatsByChapterRef`，:445-447）与 `main` 相同；
`conceptsRef` / `relationsRef` 与 `main` 一样只在各自 setter 里写（:697 / :702）。
`main` 另有的 `beatTailFollowingRef` / `beatRangesRef` **不是被合掉的**：这两个 Record 在本线里已经
并进 `Beat` 自身（`range` / `color` / `tailFollowing`），由 `beatsByChapterRef` 一个 ref 统一承载，
新增的 `setBeats` / `patchBeat` 两个私有 helper 保证仍然「setter 同时写两处」。

**⑤ `planWork` 的 `useMemo` 依赖数组 —— 与 `main` 逐字相同。**
`[nodes, timeNodes, concepts, relations, chapterTimePoints, beatsByChapter]`。
`main` 里另外三个 Record（ranges / colors / tailFollowing）本就不在 `planWork` 体内，
而本线把它们折进 `beatsByChapter`——`beatsByChapter` 在依赖里，覆盖到了。

顺带核过一处**不是**问题的地方：`work` 不在依赖数组里。在 `main` 它是模块常量所以安全；
在本线它是 `SessionState` 的 prop，但 `SessionState` 只在 `load.status === "ready"` 时挂载，
重试会先回到 `loading` 把它卸掉再重挂，所以一次挂载期内 `work` 恒定，仍然安全。

**⑥ `insertTimeNodeAfter` 已删 —— 已改用 `insertTimeNode`。** 见三·①。

### `model.ts`

**① 投影只有一份 —— 保住。** `project()`（:620）是唯一判定 `not-yet` / `ended` / `active` 的地方；
`projectCard()`（:714）是「查找 + 转调 `project`」，注释明写「Projection semantics are not restated here」；
`versionAt()`（:645）是忽略存在区间的同一趟走法。**全文没有第二处三态判定。**

**② `not-yet` / `ended` 不带 `text` —— 保住。** `Projection` 联合类型里只有 `active` 分支有 `text`（:609-611），
`projectCard` 对非 active 分支只回 `{ ...identity, state }`。

**③ 三个时点查询彼此独立 —— 保住。** `cardsChangingAt` / `cardsAppearingAt` / `cardsEndingAt`（:1385 / :1396 / :1405）
各自向 `cardsAt` 传自己的谓词，没有哪个是减出来的。

`model.ts` 相对 `main` 只差 1 行：`buildNarrativeOrder` 里节拍排序由 `a.start - b.start` 改成
`a.position - b.position`——本线给 `Beat` 加了显式 `position`，`start` 已不在 `Beat` 上。

### `types.ts`

**`Tensed` 被 `Concept` 与 `Relation` 共用 —— 保住。**
`export type Concept = Tensed & {...}`（:166）、`export type Relation = Tensed & {...}`（:172）。
`types.ts` 相对 `main` 的差集**全部是本线的字段增补**（`Beat.position/range/color/tailFollowing`、
各类型的 `position`、`Chapter.version`、`Work.revision`），没有一处触碰 `Tensed` 的定义或它的两个使用者。

`ContextItem` / `work.context` 按清单说明留着未清——本线没有在动 `contextTone` 或 `kindLabel`，不顺手做。

### `pickers.ts` / `variants/TreePicker.tsx`

**① `TreePicker` 的 props 是联合类型 —— 未被触碰。** `TreePicker.tsx` 与 `main` 逐字节相同，
五处调用方（章节、时间点、概念、计划节点、多选时点）也都在未改动的文件里。**没有被「统一」成长度为 1 的多选。**

**② `defaultMoments` 是纯函数 —— 未被触碰。** `pickers.ts` 相对 `main` 只差 2 行，都在
`chapterPickerRows` 里（节拍排序改用 `position`；字数提示改读 `beat.range`，`null` 时算 0）。
`defaultMoments` 一字未动。

**③ 折叠清空草稿 —— 未被触碰**（`TreePicker.tsx` 与 `main` 相同）。

### `variants/VariantA.tsx`

- **抬头与存在区间在 `TensedEditor` 一侧合成 —— 未被触碰**（`TensedEditor.tsx` 与 `main` 相同）。
- **「删除条目」在顶栏、`worldPane === "setting"` 时才渲染 —— 保住。** 冲突②取 rci 一侧，
  `removeOpenCard` 与 `confirmDeleteConcept` / `relationLabel` 的用法原样保留。
- **`NowStrip` 与版本轴那个不是同一个东西 —— 保住。** `VariantA.tsx:97` 是「⟳ 回到当前时刻」（顶栏共用），
  `VersionRail.tsx:199` 是「⟳ 当前时刻」，两处措辞与位置都没动。

### `variants/VariantAWrite.tsx`

**送出措辞只有 `contextList.ts` 一处实现 —— 保住。**
`git diff main -- src/variants/VariantAWrite.tsx` 的 20 处增行里没有任何措辞拼装：
全部是 `work`（fixture 模块常量）→ `session.planWork`、以及三个 Record → `Beat` 自身字段。
全仓搜 `先前（` / `此刻（` 只命中 `session.tsx:1278` 的一句注释；搜 `◷` 只命中 `ui.tsx` 的字形表
和 `VariantAWrite.tsx:1073` 的一句注释——都与 `main` 相同。

---

## 三、任务书点名的三处硬碰硬

### ① `insertTimeNodeAfter` → `insertTimeNode` —— 自动解决，未把删掉的函数救回来

任务书列的 4 处调用（`session.tsx` 的类型 / 实现 / 暴露，`variants/PickerHost.tsx:131`）**全部是 base 的代码**，
本线没有改过它们，所以 git 直接取了 rci 一侧。合并后：

```
src/session.tsx:164   insertTimeNode: (kind, parentId, position) => string   // 类型
src/session.tsx:648   const insertTimeNode = (...)                            // 实现（内部用 ulid()）
src/session.tsx:1001  insertTimeNode,                                         // 暴露
src/variants/PickerHost.tsx:219 / TimelineWorkbench.tsx:566,580               // 调用
```

全仓 `insertTimeNodeAfter` **零命中**。实现里的 id 生成是本线的 `ulid()`，不是 rci 的序号 ref——
这一处是两边各自的改动叠在一起，都保住了。

### ② `Tensed` 被 `Concept` 与 `Relation` 共用 —— 保住

见上。前端形状与后端 `Concept(Tensed)` / `Relation(Tensed)` 一致，没有分叉。

### ③ `withDeferredCards` 还该不该在 —— 问过，答案是保持原样

**没有自己判。** 合并后它没落进冲突区、原样存活（`session.tsx:304`，与 `withMockedPanels` 一起
套在 `GET /work` 的结果上，`session.tsx:338`）。

在问之前先查到了 `main` 这次带来的 `docs/backlog/deferred-card-backend-and-seed.md`（2026-08-24，CONTROL 维护），
里面已经写死：**划分不变、卡片后端不并给 `backend-backfill`、种子数据保留**，
并把「删掉 `withDeferredCards` + 检查 `withMockedPanels`」列为 `backend-backfill` 并入 `main` 之后、
`08-15` 重开那一轮的收尾。带着这份证据问，协调端确认：**选 A，原样不动，`withMockedPanels` 也不动。**

补充核过一条：rci 带来的完整卡片前端读的仍是 session 里的 `concepts` / `relations`，`Tensed` 共用、
形状没变，所以种子照喂即可，不需要改形状。

---

## 四、任务书没列的第四处硬碰硬

### 1. `Beat.range` 可空 vs `contextList.ts` 直接读 `beat.start` / `beat.end`

**冲突**：rci 新增的 `contextList.ts:415` 写的是 `chapter.text.slice(beat.start, beat.end)`；
本线把 `Beat` 的裸偏移换成了 `range: BeatTextRange | null`（`null` 是「作者命名了但还没写」的真实状态，
不是缺值）。typecheck 直接红。

**决策（自己定，技术约束逼出来的）**：`beat.range` 为 `null` 时，`passage` 退回**整章正文**——
也就是这条表达式里「没有节拍」时本来就走的那个分支——而不是退回空串。
理由：`passage` 是相关度打分的语料（权重 3），空串会让一个「还没写的节拍」悄悄把这份权重整个丢掉；
而「不知道具体在哪一段」与「没有选中节拍」是同一种情形，给同样的语料才自洽。
这是一个**基线上不存在的新状态**（base 没有可空 range），所以不存在行为回归，只是给新状态选了个落点。

### 2. `wordCount` 语义冲突 —— 13 个红全出自这一条

**这一节要转给 CONTROL 带给 rci。**

**事实**：基线 fixture 给每章写死一个「虚构的真实字数」（c1=2840 / c2=3120 / c3=1860），
而 `text` 只是一句话的占位——**两者从来就对不上**。rci 的「关联正文」字数预算（`DEFAULT_BUDGET = 4000`）
正是建在这批数字上：靠 c2 超预算被踢出去，才演示得出「倒着填到预算为止」和「把被踢掉的那章手动加回来」。

本线把 fixture 的 `wordCount` 改成 `text.length` 派生（c1=14 / c2=13 / c3=303，全书 330 字），
因为后端 `backend/tests/test_seed.py::test_word_count_is_computed_and_never_stored` 断言
`wordCount == len(text)`——**写死的 `wordCount` 是后端永远产不出的数据**。

于是整本书都进得了预算，`contextList.test.ts` 红 4 个、`VariantAWrite.test.tsx` 红 9 个。

**决策（问过协调端，选 A + 一条附加要求）**：保住派生 `wordCount`（= 保住后端契约），改测试；
但**「预算踢掉一章」的 component 层覆盖不许丢**——先找缝，找不到才停下来上报。

缝找到了，所以覆盖一条没丢：

- `contextList.test.ts`：3 个预算测试改传显式 `wordBudget: 310`（c3=303 进得去，加上 c2 变 316 就超），
  同一个边界被重新卡出来；`hint` / `more` / `entries` 的断言形状原样保留。
  第 4 个（`leaves out anything unticked or not yet supported`）同样传 310，
  它断言的「送出文本里不含第二章」才重新成立。
- `VariantAWrite.test.tsx`：组件读的是模块常量 `DEFAULT_BUDGET`、不吃 prop，
  所以用 `vi.hoisted` + `vi.mock("../contextList", importOriginal)` 开了一条**只在测试里存在**的缝，
  默认透传、按需覆盖 `wordBudget`，`afterEach` 复位。**`contextList.ts` 本身没有为测试加任何接口。**
  只有两个测试用它：「counts the words 关联正文 will actually send」与
  「adds a chapter through the shared chapter picker」（后者必须有一章在预算外，才有东西可以手动加回来）。
- 另外 7 个红是**纯选择器问题**，与产品行为无关：第一章同时出现在左栏章节列表和右栏「关联正文」里，
  `goToChapter` 的 `getByRole("button", { name: /入司/ })` 撞出两个。已把它限定到左栏那个 pane。

**给 rci 下一轮的一句话**：预算演示以后要靠**显式小预算**，不能再靠 fixture 里的假字数。

### 3. 其余为合并做的适配（机制性，自己定）

- `variants/VariantAWrite.tsx` `MarginPanel`：本线把 `work.thread` 改成 `session.planWork.thread`，
  而 rci 重写这个组件时去掉了它的 `const session = useSession()`（新代码不再需要）。
  合并后两边各自的改动叠出一个未声明的 `session`。**补回 `const session = useSession()`**——
  这是本线原本就有的那一行，不是新引入的东西。
- `variants/VariantA.test.tsx`：rci 新增的 `TextRef` 字面量补 `position: 0`（本线给 `TextRef` 加了必填 `position`）。
- `variants/{VariantA,TreePicker,WorldWorkbench}.test.tsx`：rci 新增的三处
  `<SessionProvider>` 补 `work={work}`。本线的 `SessionProvider` 不传 `work` 就会走
  `GET /work` 的 loading 壳，测试里永远停在「正在打开作品…」。
  这正是 `SessionProviderProps.work` 注释写的用法（「Tests hand in the sample book here so they stay synchronous」）。
- 冲突①（`session.tsx` 顶部）：本线删掉的 `DEFAULT_BEAT_COLORS` 与 rci 新增的 `withoutKey` 撞在同一处。
  取**并集减去死代码**：留 rci 的 `withoutKey`（`contextOverrides` 在用）+ 本线的 `beatOffsets`，
  丢掉 `DEFAULT_BEAT_COLORS`——合并后全仓对它零引用（颜色改由 `beat.color` / `defaultBeatColor()` 提供）。
- `variants/VariantA.tsx` 两个冲突：都取 rci 一侧，再把本线的两处改动重新贴上去
  （`work.title/packageName` → `session.planWork.*`；`concept === undefined ? <EmptySettingPane /> : ...`）。
  rci 的 `removeOpenCard` + 顶栏「删除条目」+「＋ 新建设定」原样保留。

---

## 五、验证结果

```
cd frontend && npm ci && npm run verify
```

| 步骤 | 结果 |
| --- | --- |
| `api:check` | **红（合并前就红，见下）** |
| `typecheck` | 绿 |
| `test:run` | 绿 —— 15 个文件 / **482 tests passed** |
| `build` | 绿 |

```
rtk proxy python3 -m pytest backend/tests
```
**109 passed**（与合并前一致；并行那条后端线尚未合入，所以还不是 110）。

### `api:check` 的红是既有状态，不是本次合并引入的

`frontend/src/api/schema.ts` 上次生成停在 `8b5faa4`；此后后端加了写入端点
（`PUT /chapters/{id}/text`、beats 的 POST/PATCH/DELETE/order 等，落在 `6da86cf` / `28730cc` 等提交），
schema 一直没重生成。`main` 侧**完全没碰 `backend/`**（`git diff HEAD main -- backend` 只有本线自己的 25 个文件），
所以这条与 rci 合并无关。

**实测结论**：跑 `npm run api:generate` 重生成后，**`typecheck` 仍然全绿**——
`api/contract.ts` 的类型层断言不受影响，契约本身没有分家。

问过协调端，答复是 **B：不要顺手重生成**。理由：并行那条后端线正在收尾、OpenAPI 还会再变一次；
1345 行生成物会淹掉这次合并真正要评审的语义改动；红在哪、为什么红要一句话说得清。
重生成由协调端在那条线合入后另派一轮。**我已把 `schema.ts` 还原到提交状态，工作区里没有它的改动。**

---

## 六、文档一致性核对（协调端追加的要求）

核对对象：本树 `design.md` 2.0、`08-23-work-package-and-read/prd.md`、
`08-23-work-package-and-read/research/handoff-to-08-15.md`
vs `main` 带来的 `docs/backlog/deferred-card-backend-and-seed.md`。

**主体一致**：四份文档都记着同一句用户原话（2026-08-24「不用，目前按现状走，种子数据保留」）、
同一个划分（卡片后端归 `08-15`、不并给 `backend-backfill`）、同一个收尾时机
（`backend-backfill` 并入 `main` 之后 `08-15` 重开那一轮），三份树内文档都指回 CONTROL 那份做完整背景。

**两处小分叉，报上来不自己改**（都在 `docs/` 与 `.trellis/` 里，不在我可动范围）：

1. **`withMockedPanels` 的措辞。** CONTROL 的 backlog 写「**一并检查** `withMockedPanels` 是否也该退场」；
   树内两份（design 2.0 第 2 条、handoff-to-08-15 第 2 条）写「**不要顺手删** `withMockedPanels`」。
   意思不冲突（都是「别跟着一起删，单独判断」），但语气相反，容易被下一个人读成两种指令。
   建议统一成树内那句更具体的说法。
2. **行号已过期。** backlog 写 `frontend/src/session.tsx:247`；合并后 `withDeferredCards` 在 `session.tsx:304`。

---

## 七、我自己做的决策一览

| # | 决策 | 性质 |
| --- | --- | --- |
| 1 | `session.tsx` 冲突②取 rci 的三态 override，丢掉本线（其实是 base 的）`useState<string \| null>("t3")` | 保不变式② |
| 2 | `session.tsx` 冲突①取并集并删掉死掉的 `DEFAULT_BEAT_COLORS` | 机制 |
| 3 | `VariantA.tsx` 两处冲突取 rci 一侧，再重贴本线的 `session.planWork` 与 `EmptySettingPane` | 机制 |
| 4 | `VariantAWrite.tsx` 丢掉 fixture 的 `work` 导入、补回 `MarginPanel` 的 `useSession()` | 机制 |
| 5 | `contextList.ts` 中 `beat.range === null` 时 `passage` 退回整章正文（而非空串） | 技术约束逼出来的，报备 |
| 6 | 三个测试文件的 `<SessionProvider>` 补 `work={work}`；`TextRef` 字面量补 `position` | 机制 |
| 7 | 保住派生 `wordCount`、改 rci 的预算测试；用测试侧的 `vi.mock` 缝把 component 层覆盖保住 | **问过协调端（A + 保覆盖）** |
| 8 | `withDeferredCards` / `withMockedPanels` 原样不动 | **问过协调端（A）** |
| 9 | 不重生成 `api/schema.ts`，让 `api:check` 红着 | **问过协调端（B）** |
| 10 | 两处文档分叉只报不改 | 越界，报上来 |

**没有动 `backend/**`。** 后端与前端的形状对得上，没有发现需要上报的不一致。
