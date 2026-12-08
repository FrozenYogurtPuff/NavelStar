# 派发台账 · 08-15-relation-cards-injection

协调者 worktree：`/Users/froyo/.orca/worktrees/NavelStarReload/relation-cards-injection`
协调者终端：`term_036fad90-6df6-4584-8bcf-4fd6bbf71284`
Run：`run_5e8c276ada7e`
特性分支：`relation-cards-injection` · planning baseline commit `09c8ee3`

BE 线已推迟（归 `backend-backfill`），本 Run 只跑 FE 四波。

---

## W1

| | rci-fe-now | rci-fe-picker |
| --- | --- | --- |
| 交付 | 第 4 段「此刻」跨页底座 | 第 5 段 多选时间点 picker |
| agent | claude | claude |
| task | `task_459200c4c73f` | `task_996a6cefc148` |
| dispatch | `ctx_d29a2f2a00bd` | `ctx_9586aa0e62cb` |
| terminal | `term_83a5ac83-91ae-40ca-8dd5-da275de7837d` | `term_06411cf9-640a-419a-8f7b-f62bcd1394c1` |
| worktree | `31b1392b-6e03-4d83-98f0-c1b2ee830f4c::/Users/froyo/.orca/worktrees/NavelStarReload/rci-fe-now` | `…/rci-fe-picker` |
| 分支 | `rci-fe-now`（base `relation-cards-injection` @ 09c8ee3） | `rci-fe-picker`（同） |
| transcript | `~/.claude/projects/-Users-froyo--orca-worktrees-NavelStarReload-rci-fe-now/*.jsonl` | `…-rci-fe-picker/*.jsonl` |
| 只准动 | `session.tsx`、`variants/VariantA.tsx`、`variants/WorldWorkbench.test.tsx` | `variants/TreePicker.tsx` 及其测试、`pickers.ts`、`variants/PickerHost.tsx` |

**启动经过**：两次 `worker-start` 都在 `dispatch_input` 阶段握手失败（Orca 自动注入前导在 Claude TUI 上的已知问题），
task 落到 `failed`，但 worktree 与终端都已建好。按恢复流程：`task-update --status ready` 复位 →
`dispatch --return-preamble` **各取各的**前导（没有复用改 ID）→ `terminal send` 手动送入。两边都已确认接手。

**第二个坑（`worker-start` 恢复流程的副作用）**：失败那次 `worker-start` 的前导其实**已经落进了终端**，只是握手没被检测到。
所以手动送入之后，每个 worker 的终端里躺着**两份**前导，各带一个 dispatch id，而第一份的已被吊销：

| worker | 残留（已吊销） | 权威 |
| --- | --- | --- |
| rci-fe-now | `ctx_388bdc63fb16` | `ctx_d29a2f2a00bd` |
| rci-fe-picker | `ctx_b1eb1fed6032` | `ctx_9586aa0e62cb` |

`rci-fe-picker` 先用残留那个发心跳，被 Orca 拒（`dispatch_capability_invalid`），自己改用了正确的。
已向两边各发一条定正，写明权威的 task-id / dispatch-id。**下一波要记得：手动送前导之后先定正 ID，别等 worker 撞一次拒绝。**

送入前导时追加了两条协调者约束：① 子 worker 绝对不许 `run-create` / `run-use` / `run-current`；② 心跳 20 分钟一次。

---

## G1 · W1 交叉评审

| | rci-fe-w1-review |
| --- | --- |
| 交付 | 评审 W1 合并后的结果（`09c8ee3..HEAD`） |
| agent | **pi** |
| task | `task_c1f9ac580351` |
| dispatch | `ctx_d7a3c4deeca3`（残留已吊销：`ctx_e0de4a02b156`） |
| terminal | `term_dedfea4e-e9a7-4c97-8bd3-4955ea47182b` |
| worktree | `…/rci-fe-w1-review`，base `relation-cards-injection` |

这次手动送前导时**把权威 ID 直接写进了追加段**，没等 worker 撞拒绝——上一波的教训已应用。

---

## W1 结果

| | 提交 | 文件 | 测试 |
| --- | --- | --- | --- |
| rci-fe-now | `6bc47ed` | session.tsx / VariantA.tsx / WorldWorkbench.test.tsx | 307 |
| rci-fe-picker | `937f347` | pickers.ts / TreePicker.tsx / TreePicker.test.tsx / PickerHost.tsx | 322 |

两条已合进特性分支（`e94b377`、`7d0d7bf`）。合并后 **typecheck ✓ / 326 tests ✓ / build ✓** —— 303 + 4 + 19，数目对得上，合并没吃掉任何测试。

**W4 要用的接口**（picker 留下的）：`PickerHost` 新 request kind `moments`；纯函数 `defaultMoments(work, card, nowId) -> { selected, changingNow }` 在 `pickers.ts`，`changingNow` 直接决定要不要预填「这一刻正在转变…」。

**一条留给 W4 的尾巴**：picker 不显示卡的存在区间，作者选一个该卡尚未登场的时点时没有提示。协调者判定不回头改 picker——手动加入本来就是为了故意拉进此刻不成立的卡（选将来的时点＝埋伏笔），在 picker 里警告会跟这个用途打架；「这一版是空的」该出现在清单条目上，属于 W4。

---

## W2

| | rci-fe-buttons | rci-fe-patch |
| --- | --- | --- |
| 交付 | 第 4 段其余：两个新查询、时间轴页 ⟳此刻 + 新出现/退场两组 + 自己的查看时间、节点树 ⟳此刻（A/B/C）、计划节点 picker | 第 2/3 段补缺：active 态的投影结果行、游标可拖 |
| agent | claude | claude |
| task | `task_9ede32e18d3f` | `task_67efa6cbbd4c` |
| dispatch | `ctx_11aeafd83d9d` | `ctx_223a45d254a2` |
| terminal | `term_25dfa9a8-9caf-4544-802d-7a632b9fda97` | `term_40d8780f-7b1c-4b97-af81-8b27c4c483c0` |
| 只准动 | `model.ts(+test)`、`TimelineWorkbench.tsx(+test)`、`VariantA.tsx(+test)`、`PickerHost.tsx`、`pickers.ts`、（必要时 `session.tsx`） | `TensedEditor.tsx`、`VersionRail.tsx`、`WorldWorkbench.test.tsx` |

base 都是 `relation-cards-injection` @ `f34da7a`（含 W1）。两边文件零重叠。

**协调者在任务书里替 `rci-fe-patch` 定了一处文档打架**：投影结果那一行，PRD 说「下方一行」、design 的 ASCII 草图画在同一行右侧。让它**按 PRD 做**（PRD 是验收依据），做完我把 design 草图改一致。

---

## W2 结果 + G2

| | 提交 | 测试 |
| --- | --- | --- |
| rci-fe-patch | `e20fa89`（**协调者代提交**：worker 把改动留在了工作区） | 326 → 333 |
| rci-fe-buttons | `0389a0c` | 326 → 355 |

已合入（`f31b74d`、`23e0912`）。合并后 **typecheck ✓ / 362 tests ✓ / build ✓**（326 + 7 + 29，数目精确对上）。

| | rci-fe-w2-review |
| --- | --- |
| agent | **pi** |
| task | `task_7097884246d0` |
| dispatch | `ctx_02a01a4a7a67`（残留已吊销） |
| terminal | `term_20d7b7d4-9a38-4ffb-aa34-6cb2242be625` |
| worktree | `…/rci-fe-w2-review`，base `relation-cards-injection` @ `f31b74d` |

**新增一条派发教训**：任务书必须写「做完提交到本子分支」。`rci-fe-patch` 只说了「留工作区或提交都可以」（那句是给 W1 写的），结果它留在工作区，`git merge` 报 Already up to date，差点漏掉整条。G2 的任务书已加这条，往后照写。

---

## W3

| | rci-fe-core |
| --- | --- |
| 交付 | 第 6 段纯函数层：`projectCard` / `buildContextList` / 送出文本渲染 |
| agent | claude |
| task | `task_6df7f1b40341` |
| dispatch | `ctx_e5e76d0fa21f` |
| terminal | `term_4d7bbb60-8ee4-467c-b1d9-a129c14e5fb1` |
| worktree | `…/rci-fe-core`，base `relation-cards-injection` @ `2346fc2` |
| 只准动 | `model.ts` 或新建 `contextList.ts` + 测试 + 必要时 `types.ts`。**一行 `.tsx` 都不碰。** |

**这一波单独开、单独评审的理由**（已写进任务书）：两个函数是 `08-21-agent-context-retrieval` 直接暴露成 tool 的接口，
`design.md` 1.9 明写「形状不要走样」。现在定的形状决定那一版是「加一层适配」还是「重写」。

任务书里额外压了一条容易漏的硬要求：**每一项必须有稳定 id**——W4 的稀疏覆盖是 `override[id] ?? 默认值`，
没有稳定 id 就挂不上去，而稀疏覆盖是「作者往后写、某张卡自己亮起来」成立的唯一原因。

---

## W3 结果 + G3

`rci-fe-core` 交付 `0f97d49`，已合入（`8a55a4e` 附近）。**typecheck ✓ / 405 tests ✓ / build ✓**（362 + 43）。

新建 `frontend/src/contextList.ts`（`buildContextList` / `buildCardEntry` / `renderContextList`），
`model.ts` 加 `projectCard` / `tensedCardById`，`tensedCards` 由私有改导出。**一行 `.tsx` 未动。**

**W4 照着接的签名**（完整版见该 worker 的 worker_done）：

```
projectCard(work, cardId, atTimeId) -> ProjectedCard   // { state:"missing"; id } | (CardIdentity & Projection)
buildContextList(work, focus, nowId, options?) -> ContextList
buildCardEntry(work, cardId, moments, nowId, extra?) -> ContextEntry | null
renderContextList(list) -> string                      // 只依赖 list，不需要 work
稳定 id：selection / plan:<nodeId> / plan:outline:volume|chapter / text:<chapterId> / card:<cardId> / material:<materialId>
```

**W4 的红线**：改某张卡取哪几刻时调 `buildCardEntry` 重建，**不要自己拼顺序词**，否则送出措辞会有两份实现。

**实现者发现的文档矛盾（协调者已修）**：`design.md` 1.8 说变化卡「只给此刻那版」，第 6 节 ⑦（更晚）说要给前后两版让模型写得出「变成」。
按晚者为准，1.8 已加修订说明，决定表补两行（含新增的第三组【以下已经不再成立】）。

| | rci-fe-w3-review |
| --- | --- |
| agent | **pi** |
| task | `task_06463088ab12` |
| dispatch | `ctx_f886b5f2f6e9` |
| terminal | `term_df645056-f245-49cc-8bdc-f4d5cf81aa1f` |

---

## W4（末波）

| | rci-fe-list |
| --- | --- |
| 交付 | 第 6 段其余：五区 UI、稀疏覆盖、重置/✕/⟲、加入设定走多选 picker、版本标签跳转、预览送出文本 |
| agent | claude |
| task | `task_33b4de44feb1` |
| dispatch | `ctx_308fabb5614e` |
| terminal | `term_1b4eb44e-5335-4525-b0a3-f7e05b66aa47` |
| worktree | `…/rci-fe-list`，base `relation-cards-injection` @ `09f2e40` |
| 只准动 | `VariantAWrite.tsx`、`session.tsx`、`types.ts` + 对应测试 |

**给它的红线**：改某张卡取哪几刻时调 `buildCardEntry` 重建，**不要自己拼顺序词**——送出措辞只有 `contextList.ts` 一处实现，
另拼一份就有了两份会分叉的措辞，正是本任务要解决的问题的翻版。

**指定的一条关键测试**：改一项 → 移动光标使默认清单变化 → 未被改过的项跟着变、被改过的项保持覆盖。
这是「稀疏覆盖 vs 整份快照」的判别性测试。

---

## 命名规范（2026-08-24 起）

`<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]`，顺序固定。全文见 `implement.md` 派发一节，
规范原文在主 checkout 的 `docs/conventions/worktree-naming.md`。

**W1–W4 建于规范之前，不改名**（改名要连分支与 dispatch 一起动）。它们缺 `w<N>` 段：

| 现名 | 按规范本该叫 |
| --- | --- |
| `rci-fe-now` / `rci-fe-picker` | `rci-fe-w1-now` / `rci-fe-w1-picker` |
| `rci-fe-buttons` / `rci-fe-patch` | `rci-fe-w2-buttons` / `rci-fe-w2-patch` |
| `rci-fe-core` | `rci-fe-w3-core` |
| `rci-fe-list` | `rci-fe-w4-list` |
| `rci-fe-w1-review` / `w2` / `w3` | 缺 `<slug>` 段 |

**从 G4 起新开的一律照规范**，下一个是 `rci-fe-w4-list-review`。

---

## W4 结果 + G4（末门）

`rci-fe-list` 交付 `fdb8d72`，已合入。**typecheck ✓ / 432 tests ✓ / build ✓**（405 + 27）。

右栏「正在参考」整栏重建：五区、每区「＋加入其他…」+ 一句说明、手动项带图钉排后、重置/✕/⟲、
「＋加入设定」走 W1 的多选时点 picker（变化卡默认前后两版并预填「这一刻正在转变…」）、
「＋加入大纲」占位不可用、`◷` 标签点击跳世界观页那一刻、预览按钮接上 `renderContextList`。

稀疏覆盖落在 `session.tsx` 的 `contextOverrides` / `contextAdditions` + 导出纯函数 `applyContextOverrides`。
**红线守住了**：改版本一律回调 `buildCardEntry`，没有自拼顺序词。

**中途一次断线**：00:43 撞 `API Error: Connection lost mid-response`，空停约半小时。
协调者先读产出（1380 行、覆盖已建好、三个接口都接对）判定是断线而非做错，发一条催醒消息让它从断点继续，
没有重启也没有接管——重启会白扔掉那些活。**这条比额度限制更值得记：断线的 worker 看起来和卡住的一样，
但处理方式相反。判据是去看它的工作区有没有产出。**

| | rci-fe-w4-list-review |
| --- | --- |
| agent | **pi** |
| task | `task_007c62a700d4` |
| dispatch | `ctx_4c0a53075dc2` |
| terminal | `term_1ebe848b-1217-4f73-9a66-6feb69119ce3` |

**首个按新命名规范建的 worktree**（`<initials>-<fe|be>-w<N>-<slug>-review`）。

**一条遗留**：`ContextItem` 与 `work.context`（旧扁平原型清单）保留未用——退役要碰 `model.ts` 的 `contextTone`
与 `fixture.ts` 的 `kindLabel`，不在 W4 的文件清单内。已让 G4 判断是收尾清掉还是现在处理。

---

## 待办

- [x] W1 两条收回、已合回特性分支
- [x] 门 G1 **通过**，无新增问题。四条必查都是实测而非泛读：把 `nowId` 改回 `null` 后目标测试确实因收到「初始」而红；
      混传单选/多选 props 的临时 `tsc` 确实报错；三态查看时间没有反写「此刻」；没有引入第三处折叠前沿。
- [x] W2 两条已收回合并
- [x] 门 G2 **通过**，无客观问题。变异验证：把 `cardsAppearingAt` 改成 snapshots 的负向变体后 `model.test.ts` 两条如期变红并已恢复。
      三个查询同形且各自独立过滤（`model.ts:1279-1351`）；计划节点 picker 确为 TreePicker 复用且只列候选（`pickers.ts:194-232`）；
      A/B/C 走 `sourceNodeId`/`conflicts`（`model.ts:975-1003`、`VariantA.tsx:620-688`）。
      两处 jsdom 覆盖不足（`nowTimeId=null`、非空 `existsUntil`）判为 fixture 限制，可接受，非本波阻塞。
- [x] W3 已收回合并
- [x] 门 G3 **通过**，无客观错误。破坏性实验两条都成立：插入 `Date.now()` 使纯函数测试变红；
      还原「（截至：X）」前缀使守它的那条测试变红。纯函数性、深拷贝下的缓存隔离、稳定 id、
      投影复用、送出措辞、以及第八章／结案前夜那个场景均已实测核对。
- [x] W4 已收回合并
- [x] 门 G4 **通过**，无客观问题。稀疏覆盖确为按 id 合并、五区顺序与 `renderContextList` 一致、顺序词与 `◷` badge 统一经 `buildCardEntry` 生成。`ContextItem` / `work.context` 判为可接受收尾遗留。
- [x] 收尾 · spec 沉淀（3 个文件，见下）
- [x] 收尾 · 浏览器回归（`research/browser-regression.md`）
- [ ] 收尾 · 归档、记 journal、特性分支合回 `main`

### spec 沉淀落点

| 文件 | 写了什么 |
| --- | --- |
| `component-guidelines.md` | 两处折叠前沿实现必须同步改（D3） |
| `state-management.md`（原为空模板） | 派生值不复制——「此刻」只读 + 各页三态查看时间；稀疏覆盖不是整份快照，含判别性测试的写法 |
| `quality-guidelines.md` | 两条禁令：投影语义只有一份；送出措辞只有一处 |

每收一批 `worker_done` 之后跑一次 `orca orchestration run-current --json`，确认协调者仍绑在 `run_5e8c276ada7e`
——这个状态被别的 agent 顶掉是静默的，Orca 不给提示。

---

## 作者 review 返修（2026-08-24）

作者看过跑起来的界面后给了 7 条。**未合并，这是 review 后的返修。**

**一次命名与路由的更正，值得记**：我最初开了 `rci-fe-w5-review-fixes`，是错的。
`w<N>` 只标 **sub-feature**（这个特性里的哪一块新工作）；**评审意见与对应修改不是新的 sub-feature，禁止自增 `w`**。
正确做法是**用原来的 implementer 与 reviewer 就地做**——它们的 worktree 与终端本来就该保持存活；
原地做不了才开 `-r2` / `-r3`，挂在原 sub-feature 名下、`w` 号不变。

那个错名 worktree 零产出（无提交、工作区干净），已 `worktree rm`。四个原 worker 终端经查全部存活。

**复用原 worker 的做法**：不开新 worktree，建新 orchestration task 后
`orca orchestration dispatch --task <新> --to <原终端 handle>`，拿一个新的 dispatch id 落在原终端上。

### 归口与顺序

按 §5.6 文件所有权表分给两个原 implementer：

| 条目 | 文件 | 交给 |
| --- | --- | --- |
| ① 步进按钮 `‹›` → `<<>>`　② 删投影结果行　④ 只读框左上角加跳转标识（新）　⑤ 版本轴「⟳ 当前时刻」字号 | `TensedEditor.tsx` / `VersionRail.tsx` / `WorldWorkbench.test.tsx` | **`rci-fe-patch`**（W2 原 implementer） |
| ③「按概念/按关系」→「概念/关系」　⑥ 列表条目加删除入口（新）　⑦ 顶栏改「⟳ 回到当前时刻」 | `VariantA.tsx` | **`rci-fe-now`**（W1 原 implementer） |

**串行，不并行。**两边的测试都会落在 `WorldWorkbench.test.tsx`（② 要删 196 行那个 describe；
⑥ 的列表测试在 318 行附近），同波共享文件违反自己定的纪律。先 `rci-fe-patch` 做完合入，
再让 `rci-fe-now` 在其上做。

⑤ 与 ⑦ 是两个不同位置的同名按钮，两份任务书里都写了警告别改混。

第一轮已派：`rci-fe-patch` → task `task_1095e4403a1e` / dispatch `ctx_b413b7a69b84` / 终端 `term_40d8780f-7b1c-4b97-af81-8b27c4c483c0`。

原七条：① 步进按钮 `‹›` → `<<>>`　② **删掉投影结果行**　③「按概念/按关系」→「概念/关系」
④ 只读描述框左上角加「跳转到当前版本起始位置 ⟨X⟩」（新）　⑤ 版本轴「⟳ 当前时刻」字号调大
⑥ 设定列表条目右下角加删除入口，确认框须说出连带关系数（新）　⑦ 顶栏那个改成「⟳ 回到当前时刻」

⑤ 与 ⑦ 是两个不同位置的同名按钮，任务书里专门警告了别改混。

**②推翻了一条 PRD 验收条目**（第 3 段那条「存在区间下方显示投影结果」，W2 已实现）。
按 Q3 的先例：用户新决定为准，文档回写而非抹除——PRD / design 决定表 / implement 三处都改成
「作废」并保留原文与日期。被推翻的那条**理由**单独留档了：措辞刻意不用「此刻」二字，
因为「此刻」只归创作光标、而世界观页可以拨到别处——这条推理适用于将来任何想在世界观页
显示「此刻如何」的东西，比那一行本身活得久。

### 返修两批的实际结果

| 批 | worker（复用原终端） | task / dispatch | 结果 |
| --- | --- | --- | --- |
| ①②④⑤ | `rci-fe-patch` | `task_1095e4403a1e` / `ctx_b413b7a69b84` | `7bdd146`，已合入，**432 tests 全过**（删 3 加 3 净零） |
| ③⑥⑦ | `rci-fe-now` | `task_c361d45cb036` / `ctx_6289b1b60c08` | `1e42609`，已合入，**436 tests 全过**（+4） |

### 复审（交回原 reviewer，两位都只出意见、未改一行）

| 批 | reviewer（复用原终端） | task / dispatch | 结果 |
| --- | --- | --- | --- |
| ①②④⑤ | `rci-fe-w2-review` | `task_ba2c92d02fcd` / `ctx_51c5395b5897` | **通过，无发现** |
| ③⑥⑦ | `rci-fe-w1-review` | `task_39ceb32922a7` / `ctx_b339f8d9b997` | **通过，无发现** |

两位都实测了协调者点名的两处：② 删投影结果行**没有误删**卡不成立时的关闭态（`TensedEditor.tsx:104-122` 仍在，测试仍跑）；
⑥ `confirmDeleteConcept()` 在 `ConceptCard` 与列表五个调用路径（概念/关系/此刻/按分类/按登场时间）**全部接通**，关系确认不提连带数。

**⑦ 的产品口径扩大**：合并后 `NowStrip` 已被泛化成世界观页 / 时间轴页共用一个按钮，
所以改文案后**两行都显示「⟳ 回到当前时刻」**——作者当初只点名了世界观页那一个。
W1 reviewer 判为合理推广（两行都表示「把本页的查看时间恢复到正文当前时刻」），
协调者接受并已在 review 汇报里显著标出，让作者可以推翻。版本轴那个仍是「⟳ 当前时刻」，未被带改。

### 关于 worker 停摆的判据（本轮踩了三次，三次原因不同）

| 现象 | 处理 |
| --- | --- |
| 额度限制（`session limit`），**有产出** | 催醒，别重启——重启会白扔掉已有的活 |
| 连接断开（`Connection lost mid-response`），**有产出** | 同上，催醒 |
| `API Error 529 Overloaded`，**零产出**、上下文可能已乱 | **重发任务书全文**，不要只说「继续」 |

**共同判据不是分支 head 动没动**——worker 从收到任务到第一个 commit 之间可能长时间只改工作区，git log 完全看不出。
可靠的判据是 **transcript 文件的 mtime**：几秒内还在写就是在干活；mtime 停住 **且** 末尾是 API 错误，才是停住。
本轮有一次 CONTROL 按「分支没动」判定 worker 卡死要求重催，实际它已恢复并在编辑中——重催会打断它。

`rci-fe-patch` 报了一件对的事：**它自己分支的基线是 333 而不是 432**——HEAD 还停在它上一轮的提交上，
没有别人后续的合并。它没有凑数字，而是把这件事说出来让协调者合的时候留意。合入后总数确认为 432。

给 `rci-fe-now` 的第一条指令是**先 `git merge relation-cards-injection`**：它的分支停在 `6bc47ed`，
而 `VariantA.tsx` 之后被 W2 的 `rci-fe-buttons` 改过，不先并就动、合回来必撞车。
并完测试数应为 432，不是这个数就停下来 `ask`。

### 一条收尾说明：`task_2a4043012b69` 为什么停在 `blocked`

那是作废的 `rci-fe-w5-review-fixes`。`task-update` 只接受 pending / ready / dispatched /
completed / failed / blocked，**没有「撤回」**。标 `completed` 会谎称做完了，标 `failed` 会谎称试过并坏了，
所以留在 `blocked` 并在此注明：**它是被撤回的，不是卡住的，不要去追。**worktree 已删，零产出。

---

## 第二轮作者 review：9 条（2026-08-24）

**⑨ 的归属判定**：判为**对现有功能的返工**，不是新的 sub-feature。因此**不加 `w` 期号**。

理由——交付的能力没有变：「从时间点选择器里新建一个时间点」本来就有（底部那个按钮）。
作者说的是「一点都不实用，因为无法选定在哪里创建」，这是对**现有实现可用性**的否定，不是要一件新东西。
同一个组件、同一个所有者、数据侧不新增。

判据是用户那句「只有不同的 sub-feature 才需要用 `w` 来分期」——分界是**是不是另一件事**，不是**工作量大小**。
⑨ 的交互确实比另外八条重得多，但按工作量分期会把 `w` 变成难度标签；更实际的是，
另开一个 `w` 就等于让两个人同时拥有 `TreePicker`，正是文件所有权表要防的事。

`rci-fe-picker` 终端仍存活，所以**连 `-r2` 都不用开**——`-r<N>` 只在「原地做不了」时才用。

### 归口与顺序

| 条目 | 文件 | 交给 | dispatch |
| --- | --- | --- | --- |
| ⑤ 按分类缩进　⑦「＋ 新建设定」空格　⑧ 删除按钮改文案/挪位/反相 | `VariantA.tsx` | `rci-fe-now` | `ctx_5e6a14d8aa80` |
| ⑨ 时间点选择器新建交互整套重做 | `TreePicker.tsx` / `pickers.ts` / `PickerHost.tsx` | `rci-fe-picker` | `ctx_ad3be7738d62` |
| ①存在区间挪到抬头同行　②版本对照默认展开　③「删除当前版本」加粗　④「更新」改样式　⑥版本轴上边沿被裁 | `TensedEditor.tsx` / `VersionDiff.tsx` / `VersionRail.tsx` | `rci-fe-patch` | **等 `rci-fe-now` 先合** |

**`now` 与 `patch` 仍然串行**，理由和上一轮一样（两边测试都落在 `WorldWorkbench.test.tsx`），
外加一条新的语义耦合：**⑧ 会把删除按钮从卡的抬头里拿走，而 ① 要把「登场时间 → 退场时间」挪到抬头同一行**。
让 `patch` 基于 `now` 改完的抬头做，比两边各自猜对方的结果可靠。

**`picker` 与两者并行**——它的文件（`TreePicker` / `pickers` / `PickerHost`）与另外两人零重叠。

### 给 `rci-fe-picker` 点名的一处歧义

「点缝隙插入」在一棵**文件夹树**上是有歧义的：两行之间的缝隙，可能是「同级插在后面」，
也可能是「插进上一行那个文件夹里面」。**作者没有指定**。任务书要求它想不清楚就 `ask`，
不要自己挑一个做完再说——这正是「拿不准就上浮」那条规矩要覆盖的情形。

### ⑨ 的歧义：作者裁决 A（2026-08-24）

作者原话「可以，按照 A 走」。协调者此前已按同一结论回给 picker，**无需返工**。

判定路径值得留档：不是「协调者觉得 A 好」，而是**作者自己的原话把 C 排除了**——
他写的是「最左侧出现**一个** ⭕️+ 大头针标志」，而 C 的针分散在不同缩进层级，
既不是「一个」也不在「最左侧」。B 被 A 支配（文件夹末尾追加是远更常见的动作）。
所以 A 是被原话逼出来的，不是替作者推断意图。

picker 在提问前先查清了赌注，这一步让整题的风险降了一个量级：
`buildTimeOrder` 的前序遍历就是故事顺序，所以「插在某文件夹末尾」与「插在根上、下一个文件夹之前」
在 `pointRank` 里是**同一个 rank**——故事落点不变，差别只在归属哪个文件夹。
因此 A 万一不合作者意，代价是「卡落进了他会再拖走的文件夹」，可恢复，不是数据错误。

picker 自定并获确认的四条：插入模式下行不可选、Esc 两段（先退模式再关窗）、
空标题禁用 ✅、创建走 `session.insertTimeNode` + `updateTimeNode` 既有写入路径。

### 第二轮的实际结果

| 批 | worker | 提交 | 测试 |
| --- | --- | --- | --- |
| ⑤⑦⑧ | `rci-fe-now` | `418601b` | 436 → **440**，已合入 |
| ①②③④⑥ | `rci-fe-patch` | 进行中（`ctx_97147de73666`） | — |
| ⑨ | `rci-fe-picker` | 进行中（`ctx_ad3be7738d62`） | — |

`rci-fe-now` 对两条新测试做了**变异验证**（去掉 `pl-4` 缩进 / 让关系借用概念的确认文案，两种改坏方式都让测试变红）。
它还主动把抬头的 `justify-between` 一并去掉、留下干净的一栏，**明说是给下一位改抬头布局的 worker 留起点**——
串行排这两批的理由，它自己也看出来了。

### 一个反复踩到的 orchestration 坑：回复 ≠ ack

`orca orchestration reply` **不会**把那条 `question` 标记为已读。回复之后它仍留在收件箱里，
每次 `check --wait` 都被重新投递一遍——协调者因此白读了三次同一条消息。

正确做法：**`--ack` 必须与下一次 `check` 绑在一起做**，且 id 要从上一次 `check` 的返回里取，不能凭记忆填。
另外：**不要用 `rtk proxy grep` 过滤 `check --json` 的输出**，那个过滤会把 JSON 弄坏，解析会连续失败。

### 第二轮收口（2026-08-24）

9 条全部落地，两位原 reviewer 复审通过；⑨ 走了一个返修往返。测试 440 → **457**。

| 批 | worker | 提交 | 复审 |
| --- | --- | --- | --- |
| ⑤⑦⑧ | `rci-fe-now` | `418601b` | 通过 |
| ①②③④⑥ | `rci-fe-patch` | `9a4f71b` | 通过（reviewer 自己起随机端口 43127 在浏览器里逐条看过——这几条是纯样式，jsdom 只能断结构，浏览器那一眼是唯一的真验证） |
| ⑨ | `rci-fe-picker` | `78116dc` → `8011831` | 第一轮抓到一条，返修后通过 |
| 死代码 + 说谎的注释 | `rci-fe-now` | `53a26e7`、`c7f3f44` | — |

### 值得留下的三件事

**1. 「有测试」不等于「测试在守它」。**`rci-fe-picker` 报告说它发现了「折叠会丢掉草稿」这个 bug 并补了测试。
W1 reviewer 去核实后发现那条测试折的是缝隙**下面**的文件夹——**折下面不改缝隙下标**，所以把 `setDraftAt(null)`
删掉测试照样绿。它不是 mutation gate。返修时改成折**上面**，并由 reviewer **亲自**重跑变异验证确认两条断言各自能红。

> 教训：评审「有没有测试」是不够的，要问「把实现改坏，这条测试会不会红」。第一轮 reviewer 是读代码推的，
> 第二轮要求它动手，才发现漏洞。

**2. 一句不准的注释可以生出一个 bug。**`rci-fe-picker` 追到了自己犯错的根因：原注释写
「folding renumbers the gaps」，而这话只在折上面时成立——**正是这句不准的话让它当初写出了折下面的测试**。
它改准了注释，理由是留着就是留着同一个坑给下一个人。

**3. 注释会随代码变成假的。**`rci-fe-now` 报了一段贴在 `setConcepts` 上、内容已经作废的注释
（说「设定卡还不可编辑，快照等可编辑了再清」——而设定卡正是本任务第 1 段做的，快照也早已在 `forget` 里清掉）。
它没顺手动，报上来让协调者定。重写时它**没照协调者说的位置放**并给了对的理由：贴到 `forget` 头上会重新变成
一段位置不对的注释，因为 `PlanNode` / `TextRef` / `Chapter` 的清理发生在 `forget` 之前。
它还用 **build 产物 hash 逐字相同**证明「只动了注释」——这个验证手段比「测试数没变」强，后者在行为变了但没测到时同样成立。

### 边界纪律：两次都守住了

- `rci-fe-picker` 发现 `TimelineWorkbench.test.tsx` 有一条测试必挂，但那个文件不在它的清单里，**停下来问**而不是「反正就 6 行」。
- `rci-fe-now` 发现那段作废注释，**不属于自己的改动范围，报上来不动手**。

两次协调者都批了它们改，但那要由协调者批，不是 worker 自己判。**越界一次，边界就不再是边界。**

---

## 留给下一轮的自己（2026-08-25，由 `backend-backfill` 追平时发现）

### ⚠️ 第 6 段的「按章补足字数预算」演示建在假数字上

**fixture 的 `wordCount` 是装饰性的。**`c1` 标 `wordCount: 2840`，而它的 `text` 只有一句话
（「沈砚入司的那个晚上没有月亮。」，14 个字）。`c2` 标 3120，同样。

第 6 段的「关联正文按章补足预算，每章一条带字数」——那个演示之所以看起来成立
（当前章 1860 字、往前补第二章 3120 字、「还有 1 条」），**全靠这批虚构数字**。

后端契约要求 `wordCount` 是**派生**的（从正文数出来），不入库。`backend-backfill` 的裁定是
**保住派生**，把预算测试改成用**显式小预算**，component 层「预算踢掉一章」的覆盖一条没丢。

**下一轮重开时**：预算相关的演示与测试一律用显式小预算，不要再依赖 fixture 里的字数。
接上真后端之后那些数字会变成真的，一句话的章就是一句话的字数，原来那个演示会当场失效。

### 我为什么漏了这条

交接文档（`handover-to-backend-backfill.md`）列了 11 条不变式，经对方前端评审逐条核验全部通过——
但**没有这一条**。原因是我审的是「**我的代码有哪些不变式**」，没审「**我的代码对 fixture 数据做了哪些假设**」。

一个建在 fixture 值上的演示，是对**别人拥有的数据**的依赖。它不会出现在自己的代码里，
所以对着自己的 diff 逐行看是看不出来的——要问的是「我这段东西，换一批真数据还成立吗」。

**下次做交接清单时，除了不变式，再列一遍：本线的哪些演示 / 测试依赖 fixture 的具体数值。**

### 流程教训（对方踩到的，值得抄）

**开评审 worktree 时要确认 base 含被评审的改动。**对方第一版评审报了两条不通过，
根因是评审 worktree 基于主干开的、**不含那个合并提交**——在合并分支上重跑后两条都撤销了。

本线四道门没踩到这个，是因为一直显式带 `--base-branch relation-cards-injection`；
但评审对象是**合并提交**时，base 要指向那个合并本身，不是特性分支的名字。
