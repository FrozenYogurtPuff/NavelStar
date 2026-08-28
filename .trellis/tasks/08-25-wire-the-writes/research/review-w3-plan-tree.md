# 波 3 评审 · 故事计划树接上写入 —— **需返修**

被评审的提交：`423dc43`「故事计划树接上写入——八个变更函数，签名一律不变」
（`session.tsx` +397/−131 · `plan.test.tsx` +703 · `test-setup.ts` +30）

基线：`npx vitest run` **707 passed (22 files)**（与实现方报的 `npm run verify` 一致）。
本项目没有 `lint` 脚本，要验只有 `npm run verify` 一条——评审不重跑它，评审要验的是
「变异能不能把测试打红」。所有变异跑完即从 `.orig` 还原；收口时 `git diff 423dc43` 为空。

返修只有一条硬的（F1），外加一条要么修要么明确记账的（F2）。清单 1–4、6–8 全部确认。

---

## 结论一句话

**四件容易做错的事，实现方都做对了，而且都被一条真能变红的测试守着**（第 1–4 条我逐条
回退过，附了失败信息）。**问题不在这四件里，在它们身上那个「已确认值有没有往前走」的
共同前提上**：五个 `confirm` 只有一个被守着，另外四个改成 `(held) => held` 之后 707 条
全绿——而这正是本树 `coordinator-decisions.md` #16/#17 那个真回归的原形。

---

## 必查清单逐条

| # | 项 | 结论 |
| --- | --- | --- |
| 1 | `POST /plan-nodes` 不带 `textRefs`，断的是键集合 | **确认** |
| 2 | 重排发整组兄弟完整顺序 | **确认** |
| 3 | `insertPlanNode` / `addTextRef` / `ensureChildAndDrill` 同步返回 id | **确认** |
| 4 | 删除后拿 `deleted` 对账 | **确认** |
| 5 | `test-setup.ts` 那 30 行桩 | **部分确认，见 F2** |
| 6 | 没有新增 `failureMode: "keep"` | **确认（协调端判断成立）** |
| 7 | `planNodes` 翻 live、时间轴两槽仍 `ReservedSlot` | **确认** |
| 8 | `VariantA.test.tsx` 一行未改 | **确认** |
| 9 | 703 行里有没有恒真断言 | **部分做完，见「未覆盖」** |

---

### 1 · `POST /plan-nodes` 的 body 不含 `textRefs` —— 确认

**回退的那一行**：`session.tsx:1402` 的 `createPlanNode({...})` 参数里加回
`textRefs: stored.textRefs,`。

**观察到**：`plan.test.tsx` 5 条红，其中打中要害的那条是

```
FAIL 计划树 · 新建一个节点 > 请求体只带这个端点写的那七个键，textRefs 不在里面
AssertionError: expected [ 'body', 'id', 'lineId', …(5) ] to deeply equal [ …(4) ]
+   "textRefs",
❯ src/plan.test.tsx:300  expect(Object.keys(created.body ?? {}).sort()).toEqual([…])
```

断的确实是**键集合本身**，不是 200。另外 `plan.test.tsx` 的假包把 `extra="forbid"` 抄了
一遍（`extras()`，第 43 行），所以连带 4 条走 `POST` 的测试也红了，失败信息里直接是
`extra fields not permitted: textRefs`——两层都能挡住。

### 2 · 重排给整组兄弟的完整顺序 —— 确认

**回退的那一行**：`session.tsx:1452`
`const nodeIds = siblingOrder(moved, target.lineId, target.parentId);` → `= [targetNodeId];`

**观察到**：2 条红。

```
FAIL 计划树 · 重排 > 发的是整组兄弟的完整顺序，不是被挪动的那一个
expected { parentId: null, nodeIds: [ 'n6' ] } to deeply equal { parentId: null, nodeIds: ['n6','n1','n3'] }
```

假包里 `_set_order` 那道「整组各一次」的校验也在（第 210 行），所以子层那条同时红。

### 3 · 同步返回 id 没被破坏 —— 确认

**M3a**：`insertPlanNode` 返回类型改 `any`、`return id` → `return Promise.resolve().then(() => id)`。
4 条红：

```
FAIL 计划树 · 新建一个节点 > id 在同一个 tick 里就交出来，不等服务端
  ❯ plan.test.tsx:328  expect(isUlid(id)).toBe(true)      expected false to be true
FAIL 计划树 · 新建一个节点 > ensureChildAndDrill 建完当场下钻，一个请求都没回来也一样
  ❯ plan.test.tsx:342  expect(isUlid(childId)).toBe(true) expected false to be true
```

这两条用的是**永不落地的 fetch**（`new Promise(() => {})`），所以「等服务端」这件事无处
可藏，写法是对的。

**M3b**：`addTextRef` 同样处理 → 1 条红（`plan.test.tsx:522`，「新建一处：同步返回 id」）。

### 4 · 删除对账 —— 确认（做了四种反向变异）

| 变异 | 回退的那一行 | 结果 |
| --- | --- | --- |
| **M4** 关掉对账 | `session.tsx:1531` 的 `if (got.length !== want.length \|\| …)` → `if (false)` | **红**：`服务端只删了根、没带走子树时报错并把整棵子树放回来` —— `expected null not to be null` |
| **M4b** 判据只比节点 id | `got`/`want` 都过滤成 `result.removedIds` 里的 | **红**（同一条，卡在 `writeError` 要含 `ref-n4-1`） |
| **M4d** `expected` 去掉对应正文 | `session.tsx:1503` 的 `expected = [...removedIds, ...textRefs]` → `[...removedIds]` | **红 2 条**，含正向那条「拿服务端的 deleted 对账，对应正文也算在里面」 |
| **M4e** 关掉 `removeTextRef` 的对账 | `session.tsx:1685` 的 `if (answered.deleted.length !== 1 \|\| …)` → `if (false)` | **红**：`删一处也对账，服务端删错了就报错并放回来` |

设计里那句「只比节点那份对账不可能变红」实现方守住了：`expected` 确实把子树上每一处
对应正文算了进去，而且 M4d 证明去掉就会红。

**一处观察（不阻断）**：M4c——判据只比节点 id、但报错文案照旧用完整集合——**全绿**。
也就是说「refs 参与判据」这一半只被那条 `toContain("ref-n4-1")` 的**文案断言**间接守着。
M4c 是要同时动两个变量的人为写法，自然的写错（M4/M4b/M4d）都能变红，所以我不把它记成
缺陷，只记一笔。

### 5 · `test-setup.ts` 那 30 行桩 —— 部分确认

**第一小问「桩回的是真实的级联集合吗」——对种子里的形状是对的，对测试当场造出来的
东西不对。** 见下面 **F2**。

**第二小问「有没有『桩故意回错 → 对账报错』的测试」——有，而且能变红。**
`plan.test.tsx:437`「服务端只删了根、没带走子树时报错并把整棵子树放回来」与 `:563`
「删一处也对账」，两条都用 `stubPackage({ answer })` 改写响应内容，M4 / M4e 一关对账
它们就红（见上表）。这一条是这次评审里最让人放心的一处。

**第三小问「有没有为了让测试变绿而放松对账判据」——没有。** M4b / M4d 证明判据是
两边完整集合；实现里也没有别处把判据调松。

**顺带把桩的价值验了一遍**（协调端批准的越界改动值不值）：
把 `test-setup.ts` 整个回退到 `423dc43~1`，**707 条依旧全绿**——这 30 行不被任何现有测试
守着。于是我写了一个一次性探针（跑完已删）：默认桩下 `deletePlanNode("n3")` 后 settle。

- 回退到旧桩：`计划树「青绫私信」没能从包里删掉，刚才的改动已经还原` + 子树被放回。
- 本提交的桩：**绿**。

所以提交说明里「那批点击型删除测试因此变成时序竞态（当时还绿）」是**成立的**：那批
`VariantA` 测试是同步断言，回滚落在断言之后。这 30 行修的是一个真的、当前不可见的洞。

### 6 · 没有新增 `failureMode: "keep"` —— 确认，协调端的判断成立

全仓 grep：源码里只有 `session.tsx:1810` 一处传了 `"keep"`，在**正文 job** 里；
`git show 423dc43~1:frontend/src/session.tsx | grep` 在旧文件的 `:1543` 找到同一处——
**是搬位置不是新增**。计划树八个函数一处都没传，`updateNode` 里还专门写了一段注释说明
为什么不传（`session.tsx:1571-1577`）。`writeQueue.ts:491` 另有一道「`write()` 不接受
`keep`」的抛错兜底。

### 7 · 槽的状态 —— 确认

`session.tsx:1203-1206`：`planNodes: Slot<PlanNode[]>`，而 `timeNodes` / `chapterTimePoints`
仍是 `ReservedSlot`；`:1331` `:1354` 两处 `live: false` 原样保留，波 4 的地盘没被提前动。
`planNodes` 那一处 `live: false` 已删除，且**类型上就走不了回头路**——`ReservedSlot` 没有
`write`，接不上就编译不过。

`session.tsx:1310-1319` 那段注释还主动记了一个**波 4 的洞**：`deleteTimeNode` 会顺手清计划
节点与对应正文身上的 `timePointId`，那一遍目前没有写入跟着，所以删完时间点再撞上一次
别的失败，这些 `timePointId` 会在屏幕上活回来。**这是实现方自己写下来的、留给波 4 的账，
不是本轮的缺陷**，但请协调端确保它进波 4 的清单。

### 8 · `VariantA.test.tsx` —— 确认一行未改

`git show 423dc43 --name-only` 只有三个文件：`plan.test.tsx` / `session.tsx` / `test-setup.ts`。

### 9 · 703 行里的恒真断言 —— 见「未覆盖」

逐行读完了，没找到「靠空集合撑着」那一类（案例 1 的形状）。定向变异做了 10 处，全部
能变红的见上文；能变红但**只被一条测试守着**的两处见 F1。

---

## F1 ·【需返修】五个 `confirm` 里只有一个被守着

**做的事**：把每个写入 job 的 `confirm` 逐个换成 `(held) => held`（即「服务端点头了，但
已确认值不往前走」），各跑一次全量。

| 回退的那一行 | 707 条的结果 |
| --- | --- |
| `session.tsx:1461-1472` `reorderPlanNode` 的 `confirm` | **全绿** ← |
| `session.tsx:1543` `deletePlanNode` 的 `confirm: (held) => removeNodeSubtree(held, targetNodeId).nodes` | **全绿** ← |
| `session.tsx:1562-1565` `updateNode` 的 `confirm` | **全绿** ← |
| `session.tsx:1603-1608` `addTextRef` 的 `confirm` | **全绿** ← |
| `session.tsx:1412` `insertPlanNode` 的 `confirm` | 红 1 条（`回滚放回的是**已确认值**，不是载入时那棵树`） |

**这不是「变异太刁钻」，后果是实打实的。** 我写了一个探针（跑完已删）：重排成功落库，
再让一次**毫不相干**的新建失败，看兄弟顺序还在不在。

- 本提交原样：**绿**，顺序保持 `n6 n1 n3`。
- 施加 `confirm: (held) => held` 之后：

```
FAIL probe > 重排落库 → 再来一次失败的新建 → 顺序应当保持 n6 n1 n3
AssertionError: expected [ 'n1', 'n3', 'n6' ] to deeply equal [ 'n6', 'n1', 'n3' ]
```

同一次运行里 **707 条全绿**，只有探针红。

**为什么这条是硬的**：这正是 `can-this-check-fail.md` 第 4 例、也是本树
`coordinator-decisions.md` #16/#17 那个真回归的形状——「已确认值推不动」的伤害**从来不落在
做这件事的那次写入上**，而落在**下一次不相干的失败**上，所以每一条只看单次写入的测试
都是绿的。`plan.test.tsx` 里已经有一条名叫「回滚放回的是**已确认值**，不是载入时那棵树」
的测试，注释里也点名了 #16/#17——但它**只覆盖 `insertPlanNode` 一条路**。剩下四条写入路
径今天正确，而没有任何东西守着它们明天还正确。

**返修请求**：把那条「先成功一次、再失败一次」的形状扩到另外四条路径——重排、删除、
改标题、新建对应正文各一条。四条测试，形状可以照抄 `plan.test.tsx:626-654`。
**不必改实现**——实现是对的，缺的是守它的东西。

## F2 ·【需返修，或明确记账后放行】默认桩按静态种子算级联，不看当场的状态

`test-setup.ts:66-83` 的 `collect()` 从 `sampleWork.nodes` 里找子节点，`textRefs` 也从
`sampleWork` 里取。**测试当场造出来的节点和对应正文，桩看不见。**

探针（跑完已删），用的就是默认桩：

```
先 insertPlanNode("l1", "n3", 1) → 再 deletePlanNode("n3")
FAIL 计划树「青绫私信」没能从包里删掉，刚才的改动已经还原。原因：服务返回了错误：
     服务端删掉的是 n3、n4、ref-n3-1、ref-n4-1，
     这边清掉的是 01M140SM3C6KJNY038K7VXZBXH、n3、n4、ref-n3-1、ref-n4-1。

先 addTextRef("n3", …) → 再 deletePlanNode("n3")   —— 同样的 cascade_mismatch
```

也就是说：**任何一条「先建一个节点／加一处对应正文，再删掉它的祖先」的点击型测试，
会因为一件与它无关的事被打回去**——正是这 30 行要防的那类失败，只是换了个触发条件。
今天 707 条没有一条踩到，所以是**潜伏的**，而且失败信息很吵、不会静默出错，这是它比
F1 轻的原因。

同样的局限在既有的 concepts / relations 分支上也在（先建一条关系、再删它的端点概念），
**是这个桩一直以来的形状，不是本提交引进的**。但计划树的删除现在真的会对账了，踩中的
面积比以前大。

**建议二选一**：(a) 让默认桩像 `plan.test.tsx` 的 `stubPackage` 那样自己记一份状态；
(b) 在那段注释里把这个边界写死（「当场造出来的东西不在级联里，需要就自己桩 fetch」），
让下一个人撞上时一眼看懂。**(b) 就够，我不主张为此扩大改动面。**

---

## 未覆盖

时间到了，以下没做完。**不算做过，也不影响上面的结论**——上面每一条都是真跑过的。

1. **第 9 条只做了一半。** 703 行我逐行读完了，没发现「靠空集合撑着」那一类；定向变异
   做了 10 处。**没做的是「每条断言各自一次变异」**，具体没覆盖到的：
   - 4.2 横条文案那几条（`writeError` 的整句比对，`plan.test.tsx:614-616`、`:492`、`:668`）——
     只确认过它们**能**红（M1/M3a 顺带打中过），没有单独回退文案映射表验一遍；
   - `saveStatus` 的两条（`:617`、`:447`）没有单独变异；
   - `settle()`（只泵微任务、不推时间）这个辅助本身没有被反向验证过——如果它意外推进了
     计时器，那几条「一格时间都不推进」的前提就空了。**这一条我最想补而没补。**
2. **第 5 条第三小问**只从 M4/M4b/M4d/M4e 反推「判据没被调松」，没有逐字比对实现方在
   别处有没有另开一条更松的路径。
3. **一处观察没查到底**：M7（去掉 `deletePlanNode` 里的 `queue.flush()`）除了打中它该打中
   的那条，还连带打红了两条改标题的测试——原因是**前一个测试遗留的防抖 PATCH 落进了后一个
   测试的 `calls`**。本提交原样不会发生（删除前会 flush），所以不是缺陷；但 `plan.test.tsx`
   的 `afterEach` 只做 `vi.unstubAllGlobals()`，没有取消挂起的防抖，这个跨测试泄漏的形状
   值得后面某一波单独看一眼。**没深查。**

---

## 已验证的变异总表（回退即还原，收口时 `git diff 423dc43` 为空）

| 编号 | 回退了哪一行 | 结果 |
| --- | --- | --- |
| M1 | `createPlanNode` body 加回 `textRefs` | 红 5（键集合那条打中） |
| M2 | `nodeIds` → `[targetNodeId]` | 红 2 |
| M3a | `insertPlanNode` 改成返回 Promise | 红 4 |
| M3b | `addTextRef` 改成返回 Promise | 红 1 |
| M4 | 关掉 plan-node 对账 | 红 1 |
| M4b | 对账只比节点 id（两边） | 红 1 |
| M4c | 判据只比节点 id、文案不变 | **全绿**（人为写法，记一笔） |
| M4d | `expected` 去掉对应正文 | 红 2 |
| M4e | 关掉 text-ref 对账 | 红 1 |
| M5a | `test-setup.ts` 回退到提交前 | **全绿**（+ 探针红 → 桩的价值成立） |
| M7 | 去掉 `deletePlanNode` 的 `queue.flush()` | 红 1（+2 条泄漏连带） |
| M8 | `updateNode` 的 `merge` 不合并 | 红 1 |
| M9 | 发调用方给的 `position` 而非夹过之后的 | 红 1 |
| M10 | 重排 `confirm` → `(held) => held` | **全绿** ← F1 |
| M10b–d | 删除／改标题／新建对应正文的 `confirm` → `(held) => held` | **全绿** ← F1 |

## 返修清单（给实现方）

1. **【必做】** 为重排、删除、改标题、新建对应正文各补一条「先成功一次、再让不相干的
   写入失败、断言前一次的成果还在」的测试。形状照抄 `plan.test.tsx:626-654`。不改实现。
2. **【必做，二选一】** `test-setup.ts` 默认桩的级联边界：要么自己记状态，要么把
   「当场造出来的东西不在级联里」写进那段注释。
3. **【建议】** 补一条守 `settle()` 自己的断言，或在注释里写清它凭什么不推进计时器。
