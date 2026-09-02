# 写入通路规格

> 由 `wire-the-writes` 分控定，2026-08-26，**用户已批 A1B 与 A2，本规格中不再有假设项**。
> **这份是设计产物，不是代码**——它不碰 `session.tsx`，任何一棵树都可以照着先实现。
>
> **第一个实现者是 `cards-into-the-package` 的 `citp-fe-cards`**（卡片那一片）。它先落地，等于替四片先验一遍机制。`wire-the-writes` 随后把资料那一片收编进来，并把顶栏指示与共用横条接上。
>
> 上游依据：父设计 [`08-23-backend-backfill/design.md`](../../archive/2026-08/08-23-backend-backfill/design.md) 3.4 阶段 1、写入契约 [`write-api-contract.md`](../../archive/2026-08/08-23-backend-backfill/research/write-api-contract.md)。
> 本树的完整设计见同目录 `../design.md`。

---

## 0. 一句话

**变更函数照旧先改本地状态，然后把「怎么发、成功后已确认状态变成什么」交给一条共用的写入链；失败怎么收场由链决定，不由变更函数决定。**

变更函数的**签名一律不变**，同步返回 id 的继续同步返回。内部多的只是一次提交。

---

## 1. 形状

```
frontend/src/api/writeQueue.ts        ← 本规格描述的模块（新文件）
frontend/src/api/writes.ts            ← 传输层：一个端点一个函数，类型从 api/schema.ts 取
frontend/src/session.tsx              ← 变更函数在这里，调用上面两者
```

一条链、一份已确认状态、四个入口：

| 东西 | 是什么 |
| --- | --- |
| **串行链** | 写请求一个一个发，**提交顺序即发送顺序**。两笔改同一个对象的写不会被「谁先回来谁说了算」决定 |
| **已确认状态** | 「包里最后确认的样子」，按片分槽。**不是每次改动一份快照**——两笔改动同时在飞时，per-change 快照是错的 |
| **epoch** | 回滚时 +1，排在失败那次后面的写入全部丢弃不发：它们是对着一份刚被扔掉的状态算出来的 |
| **合并器** | 打字类写入按 key 合并，静止后一起发；离开字段时立刻发 |

**全应用只有这一条链，不是每片一条。** 理由：删时间点的回滚跨三片，per-slice 的已确认状态兜不住；正文必须先于变长的节拍范围落库，一条链让这个顺序天然成立；顶栏那颗保存点只能有一个真相来源。

---

## 2. 签名与调用方式

### 2.1 建链（`session.tsx` 里，全局一次）

```ts
const queue = useWriteQueue({
  /** 每次写入成功后服务端回的 revision。 */
  onRevision: (revision: number) => setRevision(revision),
  /** 顶栏那颗点。wire-the-writes 波 1 接上；在那之前可以先不消费。 */
  onStatus: (status: WriteStatus) => setSaveStatus(status),
  /** 失败横条的整句话。已经组装好，直接显示。 */
  onFailure: (message: string | null) => setWriteError(message),
});
```

```ts
export type WriteStatus = "idle" | "saving" | "saved" | "error";
```

### 2.2 注册一个槽（每片一次）

```ts
const materials = queue.register<Material[]>({
  /** 这一片当下的本地状态。读 ref，不读 state——同一 tick 里可能已经改过好几次。 */
  read: () => materialsRef.current,
  /** 回滚：把本地状态放回给定的已确认值。这是这一片唯一写回滚代码的地方。 */
  restore: (confirmed) => setMaterials(confirmed.map((item) => ({ ...item }))),
  /** 载入时包里的样子。 */
  initial: work.materials,
});
```

### 2.3 立刻发一次（新建 / 删除 / 换色这类）

```ts
materials.write({
  send: () => createMaterial(material),
  confirm: (held) => [...held, material],
  describe: { scope: "资料", subject: material.title, action: "create" },
});
```

- `send` **只有链排到它、且 epoch 仍匹配时**才执行。
- `confirm` **只有服务端点头后**才执行，入参是这一片当前的已确认值，返回新的已确认值。**纯函数，不许在里面 setState。**
- `describe` 给失败横条用，见第 4 节。

### 2.4 打字类写入（按 key 合并 + 防抖）

```ts
materials.patch({
  key: id,                                        // 同 key 的编辑互相合并
  merge: (previous) => ({ ...previous, ...patch }),
  send: (merged) => patchMaterial(id, merged),
  confirm: (held, merged) =>
    held.map((item) => (item.id === id ? { ...item, ...merged } : item)),
  describe: { scope: "资料", subject: title, action: "update" },
});
```

```ts
queue.flush();   // 把等在防抖里的全部立刻发出去
```

**`flush()` 必须在这三种时刻调用**：字段失焦、切换到另一个对象 / 另一章、以及**任何会让服务端拿旧状态校验新请求的写入之前**（例如新建一个引用了当前文本长度的东西）。

### 2.5 一次写入动到多片

```ts
queue.write({
  send: () => deleteTimeNodeWrite(id),
  confirm: () => {                     // 多槽时用无参形式，自己推进各槽
    timeNodes.commit(nextTimeNodes);
    planNodes.commit(nextPlanNodes);
    cards.commit(nextCards);
  },
  describe: { scope: "时间轴", subject: node.title, action: "delete" },
});
```

失败时**所有槽一起回滚**——这正是要一条共用链的原因。

---

## 3. 职责边界

| 谁 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| **变更函数**（`session.tsx`） | 乐观更新本地状态（**保留现有代码路径，别重写**）；把请求与 confirm 提交给链 | **不写回滚代码**；不判断失败；不组装提示措辞；不自己防抖 |
| **槽**（`register`） | 回滚时把本地状态放回已确认值 | 不知道发生了什么写入 |
| **链**（`writeQueue`） | 排队、epoch、防抖、回滚、状态、把失败翻成一句话 | 不知道任何领域类型 |
| **传输层**（`writes.ts`） | 一个端点一个函数，请求体类型从 `api/schema.ts` 取 | 不做乐观更新，不做重试 |

三条落到实处的规矩：

1. **乐观更新在提交之前发生**，而且用的是现有那段代码。链不替你改本地状态。
2. **`confirm` 是纯函数**，只把已确认值算成新值。在里面 setState 会让「已确认」跑到磁盘前面去。
3. **回滚只有槽会做**。变更函数里出现任何形如「失败了就把状态改回去」的代码，都是重复实现，评审要挡。

---

## 4. 失败时作者看到什么

### 4.1 措辞只在一处组装

链拿 `describe` 加失败类型组装出**整句话**，通过 `onFailure` 交出去。

**任何一片都不许自己拼失败句子。** 理由与 `.trellis/spec/frontend/quality-guidelines.md:51` 讲上下文清单措辞时是同一条：第二份拷贝在写下的那天看着是对的，之后就会和第一份分叉，而分叉是看不见的。

```ts
export type WriteDescription = {
  /** 作者眼里的那一片：「正文」「节拍」「计划树」「时间轴」「资料」「设定卡」 */
  scope: string;
  /** 这个对象自己的名字，有就给：「第三章」「潜入」「新资料」 */
  subject?: string;
  action: "create" | "update" | "delete" | "reorder" | "move";
};
```

### 4.2 一句话必须回答三件事

**哪一样东西 · 它现在什么状态 · 为什么。**

```
设定卡「青绫」的改动没能存进包里，刚才的改动已经还原。原因：连不上本机服务。   〔重新载入〕
「第三章」的正文还没存进包里——你写的字还在，没有丢。原因：连不上本机服务。   〔重试保存〕
「腊月初七」没有被删除，指向它的引用也没有被清空。原因：服务拒绝了这次写入：…  〔重新载入〕
```

原因按失败类型翻成人话，**不要把服务端的英文 detail 直接甩出去当主句**——但**人话之后要把 detail 追加上**，两者都要有：

人话是概括，只有服务端自己的话说得出**是哪一个、为什么**。丢掉 detail，横条就成了一句
不可证伪的安慰话：作者分不清「真的在别处被删了」和「程序有 bug」。
（2026-08-28 定。`materials.test.tsx:201/:218` 早就断言了 detail 要出现，那两条断言是对的。）


| kind | 说给作者的话 |
| --- | --- |
| `unreachable` | 连不上本机服务（后端没起来？） |
| `not_found` | 包里已经没有这个对象了，可能在别处被删过。建议重新载入。 |
| `invalid_request` / `invalid_package` | 服务拒绝了这次写入：{detail} |
| `duplicate_id`（409） | 这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。 |
| `write_busy`（503） | 包正被别的写入占着，稍后再试。 |
| 其他 | 服务返回了 {status}：{detail} |

**注意 409 的两种含义**：新建时 id 重复返回的 409 是**唯一性校验**，与写入冲突是两件事。本项目**没有写入冲突保护**（父设计 3.2，用户已定），所以顶栏三档里**没有「冲突」**。

### 4.3 横条与顶栏归谁接

- **横条**已经在 `VariantA.tsx` 的 `WriteErrorNotice`（锚 `WRITE_ERROR_ANCHOR = "write-error-notice"`，2026-09-02 复核在 :1403/:1424）了，读的是 `session.writeError`。`citp-fe-cards` **不需要改 `VariantA.tsx`**，把链的 `onFailure` 接到 `setWriteError` 即可。
- **顶栏三档**（写这份文档时是 `VariantA.tsx:145` 那颗写死的绿点）由 `wire-the-writes` 波 1 接。**波 1 已经接完**：现在是 `SaveDot()`（2026-09-02 复核在 :325），`data-testid="save-status"`，三档 保存中／未保存／已保存，只有「未保存」可点。这条对 `citp-fe-cards` 已经不再是待办，`onStatus` 也不再需要空实现。

---

## 5. 失败之后：回滚是默认，正文是唯一的例外

**用户 2026-08-26 已批准**（决策 A2）：正文与节拍范围写入失败**不回滚**，其余一切照旧回滚。

它是**封装的一个参数，不是一条绕过封装的分支**。正文仍然走这条链——它要和节拍范围共享发送顺序、共享 epoch、共享顶栏状态；挪出去会立刻长出第二套机制，而第二套机制正是这份规格存在的原因。

```ts
type FailureMode = "rollback" | "keep";
```

| | `"rollback"`（默认） | `"keep"` |
| --- | --- | --- |
| 本地状态 | 放回已确认值 | **不动** |
| epoch | +1，排队中的写入全部丢弃 | 不变 |
| 合并器里那一项 | 清掉 | **留着**，下一次 flush 自动重发 |
| 顶栏 | `error` | `error` |
| 横条 | 「刚才的改动已经还原」 | 「你写的字还在，没有丢」+〔重试保存〕 |

### 5.1 边界在哪：一条判据，外加一份完整名单

**别从「大部分回滚、正文不回滚」去推边界。** 判据是这一句：

> **只有「本地状态本身就是作者亲手打进去的那份劳动」的写入才用 `"keep"`。**
> 结构性变更——建、删、移、改属性、重排——**一律 `"rollback"`**：半个节点、半棵被删的子树、改了一半的顺序，都比没改更糟。

按这条判据，**全项目允许传 `"keep"` 的只有两处**，就这两处，没有第三处：

> **2026-09-02 复核**：这条判据仍然成立，但**代码里 `failureMode: "keep"` 的字面量只有一个**（`session.tsx:2020`）——`setDraftText` 与 `setBeatRanges` 合走同一个 job，所以 grep 会数出一处而不是两处。数字面量会得到错误的结论；数的是**变更函数**。

| 变更函数 | 为什么 |
| --- | --- |
| `setDraftText` | 回滚会把作者刚敲的一段字从屏幕上抹掉，那正是本树要防的损失 |
| `setBeatRanges` | 范围是从正文算出来的；正文留下而范围回滚，两者当场对不上 |

**其余全部 `"rollback"`**，包括同属正文那一片的 `addBeat` / `renameBeat` / `setBeatColor` / `setBeatTailFollowing`——它们是结构性的，不是打进去的字。

**`citp-fe-cards` 不传这个参数。** 卡片的每一个写入都是结构性的，一个都不例外。

### 5.2 三条只有 `"keep"` 才需要知道的规矩

1. **`"keep"` 只能用在 `patch` 上，不能用在 `write` 上。** keep 的含义是「这一项留在合并器里等下次重发」，而只有 `patch` 有合并器。一个立刻发出、失败了的 `write` 手上没有任何可重发的东西——传 `"keep"` 给它等于什么都不做，还让人以为做了。**链应当在收到 `write` + `"keep"` 时直接抛错，不要静默接受。**
2. **持有 keep 失败的槽，不参与别人触发的回滚。** 否则一次无关的计划树写入失败，会顺手把作者刚敲的正文一起抹掉。这条不是可选优化，是 A2 能成立的前提。
3. **`queue.retry()` 就是把 keep 状态下待发的那些立刻发出去**（横条上〔重试保存〕调它）。它与 `flush()` 的区别只在意图与措辞；实现可以是同一条路径，但**导出两个名字**，因为调用点想说的是两件事。

### 5.3 顶栏与横条的状态机

```
idle ──提交──> saving ──成功──> saved
                  │
                  └──失败──> error ──rollback: 已还原，等下一次写入
                              └──keep: 未保存，等 retry() 或下一次 flush 成功
```

`error` 不是终点。keep 模式下它一直挂着，直到重发成功——**这正是它要表达的事**：屏幕上的正文和磁盘上的不一样。

---

## 5A. 一次作者动作动到一组兄弟时，用一个整组端点

**用户 2026-08-26 已批准**（决策 A1B）：正文那一片加 `PUT /chapters/{id}/beat-ranges`，一次把整组节拍范围在一个事务里落库，取代逐条 `PATCH`。

**这不是正文专属的权宜，是一条对所有片成立的规则**，值得写在这里，因为它的反例极难被评审抓到。

### 为什么

服务端拿**其余兄弟当前已存的值**校验新值。逐条发就会经过中间状态：

```
A[0,10] B[10,20]，把边界往右拖到 14 → 目标 A[0,14] B[14,20]
先发 A[0,14]：与已存的 B[10,20] 重叠 → 422
先发 B[14,20]：不重叠 ✅，再发 A[0,14]：不重叠 ✅
```

往左拖则顺序正好相反。**没有一个固定顺序两边都对**——而这个 bug **只在特定拖拽方向复现，正常路径完全看不出来**，逃过评审的概率很高。这是选整组端点的第三条理由，比「少几个请求」重要得多。

整组端点让中间状态根本进不了接口，顺带幂等、重放不漂，并把一次改稿的请求数从 1+N 压到 2。这与写入契约里「重排一律收整组兄弟的完整顺序，禁止『挪到第 N 位』」是同一条原则。

### 什么时候该想起它

**同一次作者动作会改到同一父级下多个兄弟的同一个字段** —— 就该是一个整组端点，不是 N 个逐条请求。

### `cards-into-the-package` 需要吗：**核过了，不需要**

`Concept` 与 `Relation` **没有 `position` 字段**（`types.ts` 的 `Tensed`，2026-09-02 复核在 :172-179），卡片没有任何排序，也就没有整组重排。`snapshots` 是一个 `Record<timePointId, string>`，但作者一次只改一份快照，不是整组。

**但它有一处形状相邻的东西**：删掉一个概念会连带失效引用它的关系（`session.tsx` 的 `deleteConcept`），这是**服务端级联**，走的是第 5B 节。

---

## 5B. 有顺序依赖的多个请求，合成一个 job

**不要靠合并器的排队顺序去保证顺序。** 合并器按 key 插入顺序出队，而作者的操作顺序不等于依赖顺序——先拖节拍再打字，出队顺序就和依赖顺序反了。

同一次作者动作产生的、彼此有先后依赖的请求，**写成一个 job，在 `send` 内部顺序执行**：

```ts
manuscript.patch({
  key: chapterId,
  merge: (previous) => ({ ...previous, ...change }),
  send: async (merged) => {
    const text = await saveChapterText(chapterId, merged.text);
    if (!text.ok) return text;                  // 正文没存住就不要动范围
    return putBeatRanges(chapterId, merged.ranges);
  },
  confirm: (held, merged) => /* 两者一起推进 */,
  describe: { scope: "正文", subject: chapterTitle, action: "update" },
  failureMode: "keep",
});
```

一个 job 一个失败面：要么两步都落库，要么这一次什么都不算数、留在合并器里等重发。

**级联删除同理**：前端乐观清一遍，服务端在**一个事务**里清干净，成功后拿响应里的 `deleted` / `cleared` **对账**——不一致就报错，不要悄悄吞掉。`citp-fe-cards` 删概念连带失效关系走的就是这条。

---

## 6. 反面清单：什么时候**不要**用这条链

1. **纯界面状态不走。** 选中了哪一章、哪个面板开着、世界页在看哪一刻——磁盘上什么都没变，走链等于凭空造出一次「保存中」。
2. **派生值不走，也不写。** 节点编号、子树并集、`timePointUsage`、字数，全是算出来的（父设计 1.3）。发现自己想把一个算得出来的值发给服务端，先回去确认它是不是真的该入库。
3. **读不走。** `GET /work` 的载入、重试、失败壳是另一条路（`api/client.ts` + `WorkGate.tsx`），不要为了「统一」把它塞进来。
4. **需要先拿到服务端答复才能继续的流程不走。** 这条链是乐观的：它假设会成功。今天的应用里没有这种流程；真出现了，老实写一次 await，不要用链假装同步。
5. **没有作者动作在背后的端点不接。** 后端建了但界面里没有入口的（删节拍 / 重排节拍 / 故事线增删 / 改作品名 / `delete-impact`），**不要因为它存在就接上**。没有调用点的客户端函数是没人测的死代码。
6. **不要给自己那一片另建一条链、一套防抖、一份已确认快照。** 如果这条链缺了你要的东西，**扩它，不要 fork 它**——扩之前先 `ask`。
7. **组件不许直接调 `writes.ts`。** 变更函数是唯一的调用者，否则乐观更新与已确认状态就有了两个入口。

---

## 7. `citp-fe-cards` 的最小落地清单

- [ ] 按第 2 节建 `frontend/src/api/writeQueue.ts`，**只建规格里有的东西**，别顺手加功能
- [ ] 卡片的传输函数加进 `frontend/src/api/writes.ts`，请求体类型从 `api/schema.ts` 的 `operations[...]` 取，**不手写**
- [ ] 给 `concepts` / `relations` 各注册一个槽（或合成一个，卡片本来就共用一条时态写入路径）
- [ ] 卡片的变更函数接上：新建 / 改标题与类型 / 删除走 `write`；卡片正文（`writeCardText`）走 `patch` + 失焦 `flush`；`clearCardVersion` / `setCardExistence` 走 `write`
- [ ] 删概念连带失效关系：前端乐观清一遍，服务端在一个事务里清干净，成功后拿响应的 `deleted` **对账**，不一致就报错（第 5B 节）
- [ ] `onFailure` 接到现有的 `setWriteError`；`onRevision` 接到 `setRevision`；`onStatus` 可以先接空实现，但 status 必须算出来
- [ ] **不改 `VariantA.tsx`**
- [ ] **不传 `failureMode`** —— 卡片每一个写入都是结构性的，全部走默认回滚（第 5.1 节的判据）
- [ ] **不需要整组端点** —— 已核：`Concept` / `Relation` 没有 `position`，卡片没有排序（第 5A 节）
- [ ] 测试：先在 `test-setup.ts` 装一个默认写入桩（所有写入回 `{revision}`，意料之外的请求就抛），否则一接上写入，那批点击型 UI 测试会开始发真请求，回滚落在断言前还是断言后取决于微任务时序——**那是间歇性失败，最难查**
- [ ] 能证伪的测试至少两条：把 epoch 检查删掉必须变红；把「confirm 只在成功后跑」改成无条件跑必须变红

**发现规格不够用就 `ask`，不要自己加一条私有的口子。** 你是第一个实现者，规格的洞由你暴露正合适——但要报出来，不要绕过去。

---

## 8. 决策台账

| # | 决策 | 谁定的 | 对本规格的影响 |
| --- | --- | --- | --- |
| A1B | 加 `PUT /chapters/{id}/beat-ranges`，整组范围一个事务落库 | **用户 2026-08-26 批准** | 第 5A 节。链本身不动，但整组原则对所有片成立 |
| A2 | 正文与节拍范围写入失败**不回滚**，其余照旧回滚 | **用户 2026-08-26 批准** | 第 5 节。`failureMode` 从假设变成事实，允许传 `"keep"` 的只有两处 |
| — | 不做保存冲突保护 | 用户 2026-08-23 | 没有 `expected_version`、没有写入冲突 409、顶栏没有「冲突」档 |
| — | 前端发号（ULID） | 用户 2026-08-23 | 新建同步返回 id，`send` 里不等服务端要 id |

**本规格中已无待定项。** 两条批复都不改变 `citp-fe-cards` 要做的事：卡片一律默认回滚、不需要整组端点。

---

## 9. 这份规格落地之后，`wire-the-writes` 波 1 变成什么

原本波 1 要建这条链；`citp-fe-cards` 先建之后，波 1 改为：

- ~~把**资料**那一片从它现有的私有机制（`session.tsx:1179-1299`）搬到这条链上~~ **已完成**（2026-09-02 复核）：资料走 `materialSlot`（`session.tsx` :1348 注册，:2110/:2124 写入），`MATERIAL_WRITE_DELAY` 已并入 `writeQueue.ts` 的 `WRITE_DELAY`。`materials.test.tsx` 一行没改仍全绿
- 已确认状态扩齐到四片
- ~~接顶栏三档与共用横条~~ **已完成**（2026-09-02 复核）：`SaveDot()` 与 `WriteErrorNotice`
- 若默认写入桩已由 citp 装好，核对一遍而不是重装

`implement.md` 波 1 已按此改过。


---

## 附：2026-09-02 收口复核

在 `two-roots-integration`（tap + wtw 两根合流，含 w5）上核了一遍。文档写完之后
被后续波次追上的地方已就地改掉，改动都带日期。核到的结论：

| 核的是什么 | 结果 |
| --- | --- |
| `VariantA.tsx:1251` 横条 | 行号过期 → `WriteErrorNotice` / `WRITE_ERROR_ANCHOR`，已改 |
| `VariantA.tsx:145` 顶栏绿点 | 行号过期且**事实已变**：波 1 接完了，`SaveDot()` 三档。已从「待办」改成「已完成」 |
| `session.tsx:1179-1299` 资料私有机制 | 已上链，`materialSlot`。已改 |
| `types.ts:166-176` | 行号过期 → :172-179。「`Concept`/`Relation` 没有 `position`」**仍然成立**（有 `position` 的是 `Material`） |
| `materials.test.tsx:201/:218` | **仍然准确**，两条断言都还在断言 `detail` 出现 |
| 「允许 `"keep"` 的只有两处」 | 判据仍成立，但字面量只有一个（两个变更函数共用一个 job）。已注明 |
| §5.2 第 3 条 `flush()` / `retry()` 两个名字 | **仍然成立**，两者仍是同一条路径的两个导出名 |

**实测补一条（这份文档此前没有实测支撑）**：断电测试三片各做一次，`unreachable`
分支的措辞与它承诺的状态都对得上——keep 说「你写的字还在」时字确实还在，rollback
说「刚才的改动已经还原」时乐观插入确实已经撤掉。原样见收尾报告。
