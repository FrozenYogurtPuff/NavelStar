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
- [ ] W4：`rci-fe-list`（五区 UI + 稀疏覆盖）→ G4 → 收尾

每收一批 `worker_done` 之后跑一次 `orca orchestration run-current --json`，确认协调者仍绑在 `run_5e8c276ada7e`
——这个状态被别的 agent 顶掉是静默的，Orca 不给提示。
