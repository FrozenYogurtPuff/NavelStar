# 设计：逐片把变更函数接上写入

需求见 `prd.md`。行号一律按**合并 `main`（含 `cards-into-the-package`）之前**的当前状态记，实现开始前必须重核一遍。

---

## 1. 一条写入链，一份已确认状态

资料那一片已经把形状定下来了（`session.tsx:1179-1299`）：一条串行 Promise 链、一个 epoch 计数器、一份「包里最后确认的样子」、一层防抖。本轮**不为另外三片各抄一份**，而是把它抽成一个模块，四片共用。

```
frontend/src/api/writeQueue.ts   （新文件）
  submit(send, confirm)          排队发一次写；成功后推进已确认状态
  flush()                        把等在防抖里的立刻发出去
  status                         "idle" | "saving" | "saved" | "error"
```

### 为什么是一条链而不是每片一条

三个理由，按分量排：

1. **删时间点的回滚跨片。** `deleteTimeNode`（`session.tsx:1422`）一次动时间节点、计划节点、对应正文、章的钉住、卡片快照与存在区间。它失败时要还原的东西横跨三片，per-slice 的「已确认快照」根本兜不住。
2. **正文与节拍范围之间有硬顺序。** 服务端 `_validate_range` 拿**已存的**正文长度校验（`backend/manuscript.py:38-47`），所以正文必须先于任何变长的节拍范围落库。一条串行链让「提交顺序即发送顺序」，这个顺序天然成立；两条链就要另造一套跨链栅栏。
3. **顶栏那颗点只有一个。** 一个 `status` 只能有一个真相来源。

**代价，明说**：任何一次写入失败会把**当时还没确认的**改动一起还原，哪怕它属于另一片。已经成功的写入在「已确认状态」里，不受影响；防抖窗口是几百毫秒，所以殃及范围很小。这比让作者面对「四个片各自可能处于不同的真假状态」诚实得多。

### 已确认状态存什么

一份 `ConfirmedWork`：`{ chapterTexts, beatsByChapter, nodes, timeNodes, materials, chapterTimePoints }`，加上 `cards-into-the-package` 落地后它自己那两份（`concepts` / `relations`——见第 6 节）。**不是每次改动一份快照**，而是「包里最后确认的那一版」，和资料现在的 `confirmedMaterialsRef`（`session.tsx:557`）一个道理。

### epoch 的作用不变

回滚时 `epoch += 1`，排在失败那次后面的写入全部丢弃不发——它们是对着一份刚被扔掉的状态算出来的。这一条照抄现有实现。

---

## 2. 四片各接什么

契约见 `write-api-contract.md`。**请求体只带这个端点要写的字段**，写入模型是 `extra="forbid"`，多发一个键就是 422；乐观更新手上那个对象**要先剔除嵌套集合再发**（`PlanNode.textRefs` 是唯一一处）。

### 2.1 正文与节拍

| 变更函数 | 位置 | 端点 | 时机 |
| --- | --- | --- | --- |
| `setDraftText` | `session.tsx:1606` | `PUT /chapters/{id}/text` | 防抖；切章 / 失焦立即 flush |
| `setBeatRanges` | `session.tsx:1663` | `PATCH /beats/{id}`（`range`） | 防抖（拖拽过程被它吃掉） |
| `addBeat` | `session.tsx:1688` | `POST /chapters/{id}/beats` + 对上一个节拍的 `PATCH`（`tailFollowing:false`） | 立即，**前面先 flush 正文** |
| `renameBeat` | `session.tsx:1722` | `PATCH /beats/{id}`（`title`） | 防抖 |
| `setBeatColor` | `session.tsx:1733` | `PATCH /beats/{id}`（`color`） | 立即 |
| `setBeatTailFollowing` | `session.tsx:1735` | `PATCH /beats/{id}`（`tailFollowing`） | 立即 |

三处必须做对的地方：

**(a) 拖拽不能每帧一次请求。** `VariantAWrite.tsx:1793` 的 `onBeatRangesDraft` 与 `:1677` 的 `onBeatRangesCommit` **调的是同一个 `session.setBeatRanges`**，函数自己分不出草稿和落定。**用防抖解决，不改签名**——草稿帧互相覆盖，最后落定的那一份赢。这也是「变更函数签名不变」这条硬要求能守住的原因。

**(b) 正文先于范围。** `addBeat` 建的新节拍带 `range.end = 当前草稿长度`（`session.tsx:1701`），而服务端拿**已存**正文校验，草稿没落库就会被判越界。所以 `addBeat` 第一件事是 flush 正文，和 `insertMaterial` 先 `flushMaterialWrites()`（`session.tsx:1249`）同一个手法。

**(c) 范围重排会撞服务端的不重叠校验。** `_validate_no_overlap`（`backend/manuscript.py:50`）拿新范围与**其余节拍当前已存的**范围比。一次重排里逐条 `PATCH` 会经过中间状态：

```
A[0,10] B[10,20]，把边界拖到 14 → A[0,14] B[14,20]
先发 A[0,14]：与已存的 B[10,20] 重叠 → 422
先发 B[14,20]：不重叠 ✅，再发 A[0,14]：不重叠 ✅
```

反过来往左拖则必须先发 A。**没有一个固定顺序两边都对**，正确规则是「往右移的降序发，往左移的升序发」。这是本任务里最容易写错、也最容易被测试漏掉的一处。两条路见第 3.1 节。

### 2.2 故事计划树

| 变更函数 | 位置 | 端点 |
| --- | --- | --- |
| `insertPlanNode` | `session.tsx:692` | `POST /plan-nodes`（**不带 `textRefs`**） |
| `ensureChildAndDrill` | `session.tsx:713` | 复用 `insertPlanNode`，无独立写入 |
| `reorderPlanNode` | `session.tsx:1576` | `PUT /story-lines/{lineId}/node-order`（`{parentId, nodeIds}`） |
| `deletePlanNode` | `session.tsx:729` | `DELETE /plan-nodes/{id}` |
| `updateNode` | `session.tsx:755` | `PATCH /plan-nodes/{id}` |
| `addTextRef` | `session.tsx:766` | `POST /plan-nodes/{nodeId}/text-refs` |
| `updateTextRef` | `session.tsx:785` | `PATCH /text-refs/{id}` |
| `removeTextRef` | `session.tsx:804` | `DELETE /text-refs/{id}` |

- **同步返回 id 不许破坏。** `insertPlanNode` 与 `addTextRef` 当场返回 id，`ensureChildAndDrill` 建完立刻选中并下钻。id 由前端发号（父设计 3.1，用户 2026-08-23 已批准），`ids.ts` 的 ULID 与服务端 `^[0-9A-HJKMNP-TV-Z]{26}$` 对得上。**内部多一次 fetch，返回值仍在同一个 tick。**
- **位置由服务端顶开。** `create_plan_node` 走 `_insert_at`（`backend/plan.py:218`），会把同级后面的兄弟顺次挪开；前端 `insertNodeAt` 做同一件事。所以只发 `position`，不要额外发一次重排。
- **删除是整棵子树。** 前端 `removeNodeSubtree` 已经算出 `removedIds`，服务端 `DELETE` 回 `{revision, deleted:[整棵子树 id]}`。成功后拿 `deleted` 与本地 `removedIds` 对一次账，不一致就报错（说明两边对子树的理解分了叉）。
- **重排要给整组兄弟的完整顺序。** 从 `moveSiblingNode` 之后的状态里取同 `lineId` 同 `parentId` 的全部 id，按 `position` 排好发过去。禁止「挪到第 N 位」。
- **`textRefs` 必须剔除。** `POST /plan-nodes` 的 body 是 `{id, lineId, parentId, position, title, body, timePointId}`，多带 `textRefs` 会被 422。契约里专门写死了这条。

### 2.3 时间轴

| 变更函数 | 位置 | 端点 |
| --- | --- | --- |
| `insertTimeNode` | `session.tsx:819` | `POST /time-nodes` |
| `updateTimeNode` | `session.tsx:842` | `PATCH /time-nodes/{id}`（防抖：描述是长文本） |
| `relocateTimeNode` | `session.tsx:853` | `PUT /time-nodes/{id}/location`（`{parentId, orderedSiblingIds}`） |
| `dissolveFolder` | `session.tsx:863` | `POST /time-nodes/{id}/dissolve` |
| `deleteTimeNode` | `session.tsx:1422` | `DELETE /time-nodes/{id}` |

- `PATCH` **不许**带 `parentId` / `position`——移动只走 `location`，它跨 parent，所以要「目标父级 + 该父级下的完整新顺序」一起给。`orderedSiblingIds` 从 `moveTimeNode` 之后的状态里取。
- **解散与删除是两个路由**，不是带 flag 的一个。解散只动分组，快照与引用一律不碰（`08-14` PRD:154）。
- **删除的乐观级联要能整体回滚。** `deleteTimeNode` 本地一次清六样东西（`session.tsx:1422-1095`）。失败时这六样要**一起**回到删除前——这正是第 1 节要一条公共链的原因。
- 成功后拿响应里的 `cleared`（`{planNodes, textRefs, chapters, cards}`）**再清一次**。它应当是幂等空操作；不是的话，说明前端算的影响面与服务端的级联对不上，要当错误报出来而不是悄悄吞掉。
- **`GET /time-nodes/{id}/delete-impact` 本轮不调用**，理由见 5.3。

### 2.4 资料

不改行为，只是把 `session.tsx:1179-1299` 那套机制换成公共模块的调用。**`materials.test.tsx` 一行都不许改**——它是这次搬家有没有改变行为的唯一凭证。

---

## 3. 两处偏离原文的决定 —— 【用户 2026-08-26 已批准】

### 3.1 节拍范围：加批量端点 —— 【已批准 B】

第 2.1(c) 那个中间状态必须处理。两条路：

| | **A · 客户端排顺序** | **B · 加 `PUT /chapters/{id}/beat-ranges`** |
| --- | --- | --- |
| 后端改动 | 无 | 一个加法式端点 + 重新生成 schema |
| 前端 | 「右移降序 / 左移升序」的排序 + 专门守它的测试 | 一次把整组范围发过去，顺序问题消失 |
| 一次改稿的请求数 | 1 次正文 + 每个动过的节拍 1 次 | 1 次正文 + 1 次 |
| 风险 | 排序规则写错只在特定拖拽方向复现，很容易漏测 | 端点多一个；本树范围从「纯前端接线」扩到含一条后端线 |

**用户 2026-08-26 批准 B。** 三条理由，按分量排：

1. **A 那个 bug 只在特定拖拽方向复现，正常路径完全看不出来**——这类形状逃过评审的概率很高。这是最重的一条。
2. 它与契约里「重排一律收整组完整顺序、把中间状态挡在接口之外」是同一条原则的延伸。
3. 顺带把打字时的写放大从 N+1 压到 2。

代价已接受：本树多一条后端线（Pi 实现 / Claude 评审）。**A 路线作废，不再保留退路。**

### 3.2 正文失败：不回滚 —— 【已批准】

父设计 3.4 阶段 1 与 `08-23-manuscript-save-and-beats/prd.md` 的验收都写的是「失败则回滚本地状态并提示」。**对正文，这条会造成它本来要防的那件事。**

作者敲了一段字，后端恰好没起来，回滚把这段字从屏幕上抹掉——这正是「刷新全丢」的同一种损失，只是发生得更快、更没道理。回滚存在的意义是**不让屏幕撒谎**，而一个持续显示「未保存」的顶栏加一条说明横条，同样不撒谎，且不销毁作者的劳动。

**建议：**

- **正文与节拍范围**（`setDraftText` / `setBeatRanges`）失败**不回滚**：字留在屏幕上，`status` 置 `error`，待发的补丁**不清空**，下一次防抖或手动「重试保存」自动重发。
- **其余一切**（建节拍、改名、换色、末尾跟随、计划树、时间轴、资料）失败**照旧回滚**。半个节点、半棵被删的子树比没有更糟。
- 节拍范围跟着正文走，不单独回滚——它们是从正文算出来的，正文留下而范围回滚会当场对不上。

代价：`error` 状态下屏幕上的正文与磁盘上的不一致，**这正是它要显示的事**。

**用户 2026-08-26 批准。** 用户认可的理由是「回滚的意义是不让屏幕撒谎，持续显示『未保存』同样不撒谎，而且不销毁劳动」；CONTROL 另补一条：这与已定的「不做保存冲突保护」同属一类判断——**单用户单端下，丢字比不一致更值得防**。

**边界不许靠推断。** 允许 `"keep"` 的**只有 `setDraftText` 与 `setBeatRanges` 两处**，判据是「本地状态本身就是作者亲手打进去的那份劳动」；同片的 `addBeat` / `renameBeat` / `setBeatColor` / `setBeatTailFollowing` 是结构性变更，一律回滚。完整表达见 `research/write-path-contract.md` 第 5 节。

**连带的文档回写**（本树不改归档目录，报 CONTROL 在主 checkout 做）：

- `08-23-backend-backfill/design.md` 3.4 阶段 1 的「失败则回滚并提示」
- `08-23-manuscript-save-and-beats/prd.md` 的「写入形态」与验收条「断开后端，前端写入失败时本地状态回滚到写之前」

按惯例**保留原文与日期，加注正文与节拍范围是例外及理由**。

---

## 4. 作者看到什么

### 4.1 顶栏（`VariantA.tsx:145` 那颗写死的绿点）

| 状态 | 显示 | 何时 |
| --- | --- | --- |
| `saving` | 琥珀点 · 保存中… | 链上有未完成的写入，或防抖里有待发的补丁 |
| `saved` | 绿点 · 已保存 | 链空且最近一次成功 |
| `error` | 红点 · 未保存（可点） | 最近一次写入失败且尚未恢复；点它滚到横条 |

**没有 `conflict` 这一档。**

### 4.2 横条（`VariantA.tsx:1251`，现有的资料专用横条扩成四片共用）

一句话必须回答三件事：**哪一样**、**它现在什么状态**、**为什么**。

```
正文（不回滚）  「第三章」的正文还没存进包里——你写的字还在，没有丢。原因：连不上本机服务。   [重试保存]
节拍（回滚）    节拍「潜入」的改动没能存进包里，刚才的改动已经还原。原因：…                  [重新载入]
计划树（回滚）  新建节点没能存进包里，刚才建的节点已经撤掉。原因：…                          [重新载入]
时间轴（删除）  「腊月初七」没有被删除，指向它的引用也没有被清空。原因：…                    [重新载入]
```

原因按 `WriteFailure.kind` 翻译，**不要把服务端的英文 detail 直接甩给作者当主句**：

| kind | 说给作者的话 |
| --- | --- |
| `unreachable` | 连不上本机服务（后端没起来？） |
| `not_found` | 包里已经没有这个对象了，可能在别处被删过。建议重新载入。 |
| `invalid_request` / `invalid_package` | 服务拒绝了这次写入：{detail} |
| `duplicate_id`（409） | 这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。 |
| `write_busy`（503） | 包正被别的写入占着，稍后再试。 |
| 其他 | 服务返回了 {status}：{detail} |

`invalid_response`（200 但没有 `revision`）沿用现有措辞。

### 4.3 删除时间点的确认框

保持现状（`TimelineWorkbench.tsx:694` 的 `confirmDeletePoint`，数字来自前端 `timePointUsage`）。理由见 5.3。

---

## 5. 端点与调用点对账

### 5.1 客户端函数一律按生成的 schema 定型

`api/schema.ts` 已经含四片的全部写路由。请求体类型从
`operations[...]["requestBody"]["content"]["application/json"]` 取，**不再手写**——后端契约一动，`npm run typecheck` 当场红。
`api/writes.ts` 顶部那段「材料路由还不在生成的 schema 里」的注释同时删掉，它已经不成立了。

### 5.2 `api/writes.ts` 要长出来的函数

正文与节拍：`saveChapterText` / `createBeat` / `patchBeat` / `putBeatRanges`（整组范围，3.1B 已批准）
计划树：`createPlanNode` / `patchPlanNode` / `deletePlanNode` / `reorderPlanNodes` / `createTextRef` / `patchTextRef` / `deleteTextRef`
时间轴：`createTimeNode` / `patchTimeNode` / `relocateTimeNode` / `dissolveTimeNode` / `deleteTimeNode`

`WriteResult` 要多一个变体承载 `deleted` / `cleared`（删除类响应），不要让调用方自己去 `as` 断言。

### 5.3 建了但本轮不接的端点，逐条给理由

| 端点 | 为什么不接 |
| --- | --- |
| `DELETE /beats/{id}`、`PUT /chapters/{id}/beats/order` | **界面里没有删除节拍、也没有重排节拍的入口**（已 grep 全 `frontend/src`）。没有调用点的客户端函数是没人测的死代码，沿用 `api/writes.ts` 对 `PUT /materials/order` 的既有处理 |
| `POST/PATCH/DELETE /story-lines`、`PUT /story-lines/order` | 同上，`Session` 里根本没有故事线的变更函数 |
| `PATCH /work`（改作品名） | 同上 |
| `GET /time-nodes/{id}/delete-impact` | 它数的四样（计划节点 / 对应正文 / 章钉住 / 卡片快照）**在 `cards-into-the-package` 落地后前端全部拿得到**，`timePointUsage` 已经在算同一份数字，而且是同步的——`window.confirm` 用不了异步值，批量「全部删除」还会变成 N 次往返。**服务端算的那份影响面改由 `DELETE` 响应里的 `cleared` 对账**，所以它不是没人核，只是不在确认框这一步核 |

**这是一份记账，不是遗漏。** 谁将来加了删除节拍 / 重排节拍 / 故事线增删的界面，同一个 PR 里把对应写入接上。

---

## 6. 与 `cards-into-the-package` 的撞点

它的执行计划：`.trellis/tasks/08-25-cards-into-the-package/implement.md`（在 `cards-into-the-package` 分支上）。

| 文件 | 它做什么 | 撞成什么样 |
| --- | --- | --- |
| `session.tsx` | **两波都在这条线上。** 波 1 `citp-fe-empty`：七个写死的初始选中 id（`:388-414` 的 `chapterId:"c3"` / `lineId:"l1"` / `nodeId:"n3"` / `conceptId:"k1"` / `materialId:"m2"` 等）改成从作品推导，「没有选中」变成合法状态。波 2 `citp-fe-cards`：卡片改从 `GET /work` 取、删 `withDeferredCards` | **最重的一处。** 我这边每个删除函数都在调整选中项（`deletePlanNode:625-641`、`deleteMaterial:975`、`deleteTimeNode` 末尾那批 override 重置）。这些 fallback 的类型会从 `string` 变成 `string \| null`。**必须按合并后的形态写，不要照现在的抄** |
| `session.tsx`（同上） | 波 2 让卡片写入落盘 | 它很可能**照抄一遍资料那套链 / epoch / 已确认快照**。合并后 `session.tsx` 里会有两份同样的机制，我的波 1 抽取要把两份一起收编——这既是收益也是工作量，估工时要算进去 |
| `variants/VariantA.tsx` | `citp-fe-overflow` 改 `:543-544` 两条越界提示 | 我改的是 `:143`（保存指示）与 `:1202`（错误横条）。**行不重叠，风险低**，但同文件仍要人工核一遍 |
| `variants/VariantAWrite.tsx` | `citp-fe-panel` 改右栏九条，并**删掉 `:787` 那条横条**、收窄 `MarginPanel` 的 `time` prop | 我这边**不需要改这个文件**（签名不变）。只在核对 `:1676-1690` 的节拍回调时读它 |
| `model.ts` | `citp-fe-overflow` 改 `subtreeOutsideOwn` / `subtreeTimeDiffersFromOwn` 的返回形状；波 2 `citp-fe-window` 再动 `versionAt` 等 | 我**不改 `model.ts`**，只调用 `insertNodeAt` / `moveSiblingNode` / `removeNodeSubtree` / `moveTimeNode` / `dissolveTimeFolder` / `timeSubtreeIds`——这几个它都不碰 |
| `backend/**` | 加 migration **2**、往 `cascade_registry` 注册卡片两条、把 `timeline.py:269/:280` 硬编码的 `cards` 填成真数 | 我这条后端线（3.1B 已批准）是**纯加法端点、不加 migration**，不与它抢版本号。但 `schema.ts` 会被它动过，**合并后必须重新 `npm run api:generate`** |
| `api/schema.ts` | 它重新生成 | 合并冲突几乎必然，**解法是重新生成而不是手工合** |

**还有一条要说清**：它的波 2 让卡片写入落盘之后，`deleteTimeNode` 的级联里卡片快照那部分**也要写回服务端**——但那是服务端的 `cascade_registry` 干的，前端只做乐观清除。所以两边不冲突，只是我的「已确认状态」要把 `concepts` / `relations` 也纳进去。

---

## 7. 测试

### 7.1 一个默认写入桩，否则四片都会变成不稳定测试

现在 `test-setup.ts` 里**没有任何 fetch 桩**，只有 `materials.test.tsx` 与 `session.test.tsx` 自己 stub。`VariantA.test.tsx`（48 次点击，含建节点 / 删节点）、`TimelineWorkbench.test.tsx`（48 次，含新建文件夹 / 解散 / 删除）、`TreePicker.test.tsx`（30 次，含新建时间点）**都会在接上写入的当天开始发真请求**——jsdom 里失败、触发回滚、而回滚发生在断言之后还是之前取决于微任务时序。**这是间歇性失败，不是稳定失败，最难查。**

**波 1 在 `test-setup.ts` 里装一个默认桩**：所有写入返回 `{revision: n}`，读走已有路径，出现意料之外的请求就抛。要测失败的测试自己覆盖它。这一条必须在任何一片接线之前落地。

### 7.2 每一片要有的、能证伪的测试

| 片 | 至少这几条 |
| --- | --- |
| 公共 | 回滚后排在后面的写入不再发出（epoch）；一次失败之后 `status` 是 `error`；提交顺序即发送顺序 |
| 正文 | 打字只发一次（防抖）；切章立即 flush；`addBeat` 之前正文先落库；**失败后字还在**（若 3.2 获批） |
| 节拍范围 | 拖拽草稿帧不发请求；一次重排的多条 `PATCH` 顺序不产生中间重叠（**把顺序规则改成固定顺序，这条必须变红**）——若走 3.1B 则改成「整组一次发出」 |
| 计划树 | `POST /plan-nodes` 的 body **不含 `textRefs`**；重排发的是整组完整顺序；删除后 `deleted` 与本地 `removedIds` 一致；`ensureChildAndDrill` 仍在同一 tick 返回 id |
| 时间轴 | `PATCH` 不含 `parentId` / `position`；解散走 `dissolve` 而不是 `DELETE`；**删除失败时六样东西一起回到删除前** |
| 资料 | `materials.test.tsx` 一行不改，全绿 |

「把修复回退掉、对应测试必须失败」这条对**顺序规则**和**epoch**尤其要真做一遍——这两处的错误在正常路径上完全看不出来。
