# citp-fe-cards 波 4 · 卡片写入接通：变异记录

规格 `wire-the-writes/research/write-path-contract.md`（提交 `ce867db`）到位后，
卡片这一片接上了那条**全应用唯一**的写入链。前端 **559 → 605 tests**，
`npm run verify` 四步全绿；后端 **125 passed**（未触碰）。

新增 30 条测试：`api/writeQueue.test.ts` 19 条、`session.test.tsx` 11 条。
**30 条变异，29 条红、全部是 `AssertionError`，1 条等价变异。**

---

## 规格点名的两条证伪测试

### ★ 证伪一：把 epoch 检查删掉

| | |
|---|---|
| 测试 | `drops what was queued behind a failure instead of sending it` |
| 变异 | 删掉 `submit` 里 `send()` 前后的两处 `if (at !== epoch) return;` |
| 结果 | **RED** — `expected [ '第一笔', '第二笔' ] to deeply equal [ '第一笔' ]` |

守的是：回滚之后，排在失败那笔后面的写入是对着一份**刚被扔掉的状态**算出来的。
照发不误的话服务端会收到一笔基于幻影状态的写入，而且它多半会成功——磁盘上于是
留下一个作者从没同意过的中间态。

### ★ 证伪二：把「confirm 只在成功后跑」改成无条件跑

| | |
|---|---|
| 测试 | `leaves the confirmed value where it was when the service said no` |
| 变异 | 失败分支里补一句 `confirm();` |
| 结果 | **RED** — `expected [ ['磁盘上那份'], ['磁盘上那份','没存住的那份'] ] to deeply equal [ ['磁盘上那份'], ['磁盘上那份'] ]` |

**这一条第一次做变异时没红，两个原因都值得记下来——它们正是⑫那条线说的
「看起来在守、实际什么都没守住」。**

**原因一：守卫写了两份。** 当时 `settle()` 里判一次 `if (!result.ok)`，`submit()`
传进去的回调里又判一次 `if (result.ok)`。变异只打穿外层，内层照样把 confirm 挡
住了。**这不是测试的毛病，是实现的毛病**：一个不变量有两处守卫，删掉其中一处
测试仍然绿，那道守卫就等于没有被任何东西盯着。已重构成 `handleFailure` /
`handleSuccess`，成功路径上只剩**一处**判断。

**原因二：断言看不到被破坏的东西。** 就算 confirm 在失败时跑了，**第一次**回滚
也已经在它之前发生，落点仍然是对的。已确认值被推歪没有，只有**下一次**回滚的
落点招得出来。测试改成失败两次、验两次落点。

---

## 其余变异

### 链（`api/writeQueue.ts`）

| 变异 | 测试 | 红在哪 |
|---|---|---|
| 串行链改成立刻并发 | sends one at a time | 第二笔在第一笔没回来时就发了 |
| 回滚不 `restore` | advances the confirmed value | 本地状态没被放回 `undefined` ≠ `['甲','乙']` |
| 回滚只回失败那一槽 | rolls every slot back together | 另一槽的 `['b0','b1']` 没退回 `['b0']` |
| 合并器每次用新 key | coalesces edits of one key | 发了三次 `['青','青绫','青绫纸']` 而不是一次 |
| 合并器 key 丢掉调用方给的 key | keeps different keys apart | 初始那版被 t3 那版挤掉 |
| `write` + `keep` 静默接受 | throws when write is handed keep | `expected [Function] to throw an error` |
| keep 失败也回滚 | leaves local state alone on a keep failure | 作者刚敲的字被抹成磁盘那份 |
| keep 槽跟着别人一起回滚 | does not drag a keep-failed slot | 同上，被无关的计划树失败连累 |
| keep 失败不把那一项放回合并器 | resends on the next flush | `retry()` 只发了一次，没有第二次 |
| 迟到的 `saved` 允许盖掉 `error` | does not let a late saved paper over an error | 状态停在 `saved` 而不是 `error` |
| `revision` 不上交 | hands the revision out on success | `[]` ≠ `[42]` |
| 失败句子丢掉「为什么」 | answers 哪一样东西·什么状态·为什么 | 少了「原因：…」整段 |
| keep 的状态句改成回滚那句 | says the words are still there | 说成「已经还原」，而字其实还在 |
| `delete` 借用 `update` 那句 | names what the action was | 删失败说成「改动没能存进包里」 |
| 没名字时仍拼一对空书名号 | falls back to the scope alone | `设定卡「」` ≠ `设定卡` |
| 失败原因直接甩 detail | translates each failure kind | 甩出 `boom`，没翻成人话 |

### 接线（`session.tsx`）

| 变异 | 测试 | 红在哪 |
|---|---|---|
| `insertConcept` 不发请求 | creates a concept under the id | 根本没有 POST |
| `updateConcept` 把整张卡发出去 | patches only the fields | body 多出 `type`（后端 `extra="forbid"`，多一个键是 422） |
| `deleteConcept` 不先 `flush` | sends the pending text before the delete | PUT 压根没发出去（`indexOf` 为 -1） |
| 级联对账去掉 | refuses to accept a cascade | `writeError` 是 null，没有报 |
| 卡片正文的合并 key 每次都不同 | coalesces a burst of typing | 三次敲键发了三个请求 |
| `flushCardWrites` 变成空操作 | puts an edited description into the package | 刷新读回来的还是旧的那份 |
| 写快照时盖掉初始 | writes a moment's own version | 初始被 t3 那版覆盖 |
| `setCardExistence` 两端都发 | sends one existence end as one key | body 多出 `existsFrom: null`（会误清另一端） |
| `clearCardVersion` 走错路由 | drops one moment's version at its own route | 删到了 t1 而不是 t3 |
| `insertRelation` 丢掉一端 | creates a relation with both ends | `bId` 变成了 `aId` |

### 一条等价变异（不是测试缺口）

**`flushPending` 开头的 `stopTimer()` 删掉，没有任何测试能红。**

查过了：`flush()` 已经把 `pending` 清空，残留定时器再触发也是空转；而作者接着
打字时 `slotPatch` 会先 `stopTimer()` 再重设。两条路都堵上了，**外部行为完全
一致**，所以任何测试都区分不出来。保留它是为了让「flush 之后没有待发项」这句话
在代码里成立，不是为了防某个已知的错。**如实记成等价变异，不硬凑一条测试去
「盖住」它**——凑出来的那条测的会是实现细节，不是行为。

---

## 一处照规格实现、但我认为规格有洞的地方（已上报）

**级联对账不一致时会回滚，而那时服务端已经真的删掉了。**

规格 5B：「成功后拿响应里的 `deleted` 对账——不一致就报错，不要悄悄吞掉。」
链的词汇表只有 `rollback` / `keep` 两档，所以「报错」的字面实现就是返回一个
failure，于是走默认回滚。

问题：这一步**只在 `deleted` 不一致时**触发，而那时删除已经在服务端落库了。回滚
会把那些卡恢复到屏幕上（本地状态反向对不上磁盘），横条那句话会说「没能从包里
删掉，刚才的改动已经还原」——**这句是假的，它删掉了**。

它只在前后端级联规则真的分家时才走到，属于 bug 探测器，所以**没有阻塞**：照字面
实现、测试也按这个钉住（`refuses to accept a cascade the two ends disagree about`）。
若本意是「响一声但别回滚」（服务端权威、提示作者重新载入），链上要多一档，
**我不自己加**。改动点是 `session.tsx` 里 `deleteConcept` / `deleteRelation` 的
`send` 一处，很小。

## 另外两处规格与代码打架（已上报，未自行修改）

1. **`write_busy` 那一行今天到不了。** 规格 4.2 给 `write_busy`(503) 写了专门的
   一句「包正被别的写入占着，稍后再试」，后端也确实发 `503 {"error":"write_busy"}`
   （`backend/app.py:258`）。但 `writes.ts` 的 `request()` 把 **502–504 一律**判成
   `unreachable`（那条规则是为 dev proxy 写的）。于是作者会被告知「连不上本机
   服务（后端没起来？）」，而后端明明答了话。**照规格把那一行留着**，没有去改传输层
   的判定——改它会连带影响资料那一片，是范围决定。

2. **`constraint_violated`(422) 不在规格 4.2 的表里。** 后端在
   `app.py:253/275` 用它，对卡片来说是**常见**失败（比如关系两端必须是不同的概念）。
   现在落到兜底那档，显示成「服务返回了 422：{detail}」。表里 `invalid_request`
   那一行（「服务拒绝了这次写入：{detail}」）更贴，但我**没有自己往共用措辞表里
   加行**——那张表是四片共用的。

## 一处规格字段，机制没用上

`register` 的 `read`（规格 2.2）在本实现里没有被调用：已确认值从 `initial` 起步、
由 `confirm` 推进，回滚用的是已确认值而不是当下值。**保留了这个字段**而不是删掉，
因为改签名会让 `wire-the-writes` 收编资料时对不上——而签名分叉正是这份规格要避免
的事。已在类型上就地写明。

---

## 端到端（真后端，不是假包）

```
PUT /cards/concept/k1/text {"timePointId":null,"text":"改过的那一份：…"}  → {"revision":1}
PUT /cards/concept/k1/text {"timePointId":"t3","text":"t3 改过的那一版。"} → {"revision":2}
（杀掉服务，用同一个包重开）
GET /work → 初始 = 改过的那一份：…    t3 那版 = t3 改过的那一版。    revision = 2
```

**本任务 PRD 的主验收条到这一波成立。**
