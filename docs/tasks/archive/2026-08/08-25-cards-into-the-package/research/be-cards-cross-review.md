# 后端交叉评审 · `198d546 feat(backend): persist concept and relation cards`

评审人 froyo（worktree `citp-be-cards-review`，base 含 `198d546`），**未改任何文件**。
基线：`ruff check backend` 通过 / `mypy backend` 通过 / `python3 -m pytest backend -q` → **120 passed**。

复现脚本在 `scratchpad/`（一次性，不入库），每条发现下面写了怎么自己重跑。

---

## 必查七条的结论

| # | 项 | 结论 |
|---|---|---|
| ① | 级联在一个事务里 | **实现对，测试是瞎的** → 见 F3 |
| ② | 初始描述没被动 | **通过**，实测 |
| ③ | `cards` 统计与实际一致 | **种子上一致；卡片删过之后不一致** → 见 F1 |
| ④ | `storage.py` 占位还在 | **通过**（`storage.py:676-677`，`cards.py:377` 后注册覆盖） |
| ⑤ | 返回原始时态数据 | **通过**，不是投影结果 |
| ⑥ | 没有 `disabled` 之类的列 | **通过**，三张新表零个状态位 |
| ⑦ | 概念与关系共用时态写入路径 | **通过** |

### ② 实测

删 `t3` 后：`concept.description` / `relation.description` 全量逐字比对 **完全未变**；
`card_snapshot` 只少了命中 `t3` 的 3 行（`k1/concept/t3`、`k3/concept/t3`、`rel1/relation/t3`），
`rel1/relation/t5` 原样保留；存在区间只有 `k5.exists_from='t3'` 与 `rel1.exists_from='t3'` 被置空，
其余 5 个端点原样。

### ⑤ 实测

`GET /work` 的一张关系卡：

```json
{"id":"rel1","aId":"k1","bId":"k5","type":"怀疑","directed":true,
 "description":"沈砚只见过墨点，还不知道有这个人。",
 "snapshots":{"t3":"…","t5":"…"},"existsFrom":"t3","existsUntil":null}
```

初始描述 + 各时刻版本 + 登场退场时间三样齐全，没有任何「按某一刻算好的文本」。投影留在前端，符合 design 1.5。

### ⑥ 实测

`PRAGMA table_info` 三张新表的列：
`concept(id,title,type,description,exists_from,exists_until)`、
`relation(id,a_id,b_id,type,directed,description,exists_from,exists_until)`、
`card_snapshot(card_id,card_kind,time_point_id,text)`。
按 `disab|active|valid|dead|enabled|hidden|state|status` 扫过一遍列名：**零命中**。

### ⑦ 实测

`write_card_text` / `delete_card_snapshot` / `set_card_existence` / `_update_card_fields` 四个函数都吃 `kind: CardKind`，
路由是 `/cards/{kind}/…` 一套。只有 `create_concept` / `create_relation` 分开——列不同，必须分。
初始描述**唯一**写入口是 `PUT /cards/{kind}/{id}/text` + `timePointId: null`；
`PATCH /concepts/{id}` 带 `description` 返回 422，没有第二条路。

---

## 发现（按严重度）

### F1 · 删卡片留下孤儿 `card_snapshot` 行，「删这个时间点会影响什么」因此报大数

`backend/cards.py:280-298`（`delete_card`）、`backend/cards.py:338-361`（`card_ids_referencing_time_nodes`）、
`backend/timeline.py:270` / `backend/timeline.py:281`

`card_snapshot` 按 design 1.1 **故意不设外键**（那是对 `time_node` 那一列说的），
但它对 `concept` / `relation` 也没有外键，而 `delete_card` 只删卡片本身那一行：

```python
conn.execute(f"DELETE FROM {_table(kind)} WHERE id=?", (card_id,))   # cards.py:296
```

删概念时关系走 `a_id`/`b_id` 的 `ON DELETE CASCADE` 一起消失，
**两者的 `card_snapshot` 行都留在库里**。`_load_cards` 按活着的卡片查 `snapshots`，所以 `GET /work` 看不见它们——
但 `card_ids_referencing_time_nodes` 是直接扫 `card_snapshot` 的，**看得见**。

复现（`scratchpad/orphan_impact.py`）：

```
建 2 张概念 + 1 条关系，给概念 A 和关系各写一个 t5 快照
删概念 A（关系级联消失）
  实际还活着、在 t5 上有快照的卡片：1 张（种子里的 rel1）
  GET /time-nodes/t5/delete-impact  ->  {"cards": 3}      ← 对话框告诉作者 3 张
  DELETE /time-nodes/t5  cleared.cards ->
      ["concept:01JAAAA…", "relation:01JRRRR…", "relation:rel1"]   ← 两张卡不存在
```

为什么是问题：直接违反验收条 **「时间点删除影响面里的 `cards` 是真实数字」**。
作者在确认框里看到的数字，比真实受影响的卡片多——多的那部分是已经删掉的卡片的残留。
数据库里的行数也只增不减。

同一个根因的第二个后果（`scratchpad/writes.py` B 段）：**旧快照会复活**。
`_ensure_unique_id`（`cards.py:60-65`）只在实体表里查重，不看 `card_snapshot`，
所以用同一个 id 重建一张卡，上一张卡的快照原样回来：

```
DELETE /concepts/01JAAAA…        → 200
POST   /concepts {"id":"01JAAAA…","title":"甲的重生"}   → 200
GET /work 里这张新卡 snapshots = {"t3": "甲在 t3 的样子"}   ← 上一张卡的正文
```

前端发 ULID，日常不会撞 id；但撤销/重放同一条创建就会走到这条路。

建议方向（不改，供 implementer 判断）：`delete_card` 里补一条
`DELETE FROM card_snapshot WHERE card_kind=? AND card_id IN (被删的卡片)`，
概念那一支要连它级联掉的关系一起收；`card_ids_referencing_time_nodes` 顺带只统计还活着的卡片。

---

### F2 · 十个新写接口、八个写函数，一条行为测试都没有

`backend/cards.py`（整个写路径）、`backend/tests/test_contract.py:197-206`

`198d546` 的测试改动全在 `backend/tests/`，一共 25 行增、13 行删，内容是：
种子条数（`test_seed.py:30-35`）、OpenAPI 形状（`test_contract.py:197-206`）、
级联条数（`test_aggregate.py:57`、`test_timeline_writes.py:143-150`）、迁移号（`test_schema.py:88`）。

全仓库 grep：`create_concept` / `create_relation` / `update_concept` / `update_relation` /
`write_card_text` / `delete_card_snapshot` / `set_card_existence` / `delete_card` / `concept_delete_impact`
在 `backend/tests/` 下**一次调用都没有**；`test_contract.py:197-206` 只断言 OpenAPI 里这些路由的 200 schema 名字，
没有发过一个请求。

为什么是问题：这一轮的验收条是
「新建 / 改 / 删一张设定卡或关系卡，**刷新页面后改动仍在**」
「在某一刻写下的版本、删掉的版本、设置的存在区间，重开后一致」
「删一个概念前显示的『连带失效 N 条关系』与实际删掉的条数一致」——
三条都只能由写路径的行为测试来证，现在一条都没证。F1 之所以直到手工探测才暴露，就是这个原因。

我手工把写路径跑了一遍（`scratchpad/writes.py`），**除 F1 外没发现别的行为错误**，
校验都对：区间 `existsFrom > existsUntil` → 422；端点指向文件夹 → 422；指向不存在的时点 → 422；
显式 `null` 清空 → 200；空 patch → 422；自环关系 → 422；关系指向不存在的概念 → 422；
`kind` 与卡片种类对不上 → 404；路径里 `kind` 非法 → 422。
但这些全靠人跑，没有一行留在仓库里。

---

### F3 · `test_the_cascade_is_one_transaction` 看不见卡片，两个卡片 action 自己 commit 也不会红

`backend/tests/test_aggregate.py:118-132`

先说实现：`_clear_card_snapshots` / `_clear_card_existence_bounds`（`cards.py:367-374`）
只用传进来的 `conn`，不 commit、不另开连接，**符合 design 第 16 行的约束**。
正向验证（`scratchpad/pos_iso.py`）：注册一个抛异常的 action 后删 `t3`，
`card_snapshot` 4 行原样、全部存在区间端点原样——**隔离是真的**。

问题在守它的那条测试。它只断言三件事：时间节点还在、`c1` 还指着 `t1`、`revision == 0`——
**一个字都没提卡片**。而卡片的两个 action 注册在最前面
（`_actions` 顺序：`_clear_card_snapshots` → `_clear_card_existence_bounds` → 三个 timeline 的），
所以它们自己 commit 之后，后面 timeline 那三个 action 的改动仍会被 rollback 掉，
测试的三条断言照样成立。

按你说的做了证伪（`scratchpad/t1_cascade.py`，运行期替换 `cascade_registry._actions` 里的那一项，等价于改源码）：

```
[_clear_card_existence_bounds 自己 commit] 删 t1
  断言1 节点还在   : True
  断言2 c1 还指 t1 : True
  断言3 revision=0 : True
  -> 测试 GREEN（泄漏没被发现）
  真实卡片状态：rel2.exists_from = None（种子值 't1'，本该回滚）

[_clear_card_snapshots 自己 commit] 删 t3
  三条断言同样全 True -> GREEN
  真实卡片状态：t3 上的 card_snapshot 行 = 0（种子值 2，本该回滚）
```

为什么是问题：`database-guidelines.md` 明写
「`test_the_cascade_is_one_transaction` shows the expectation: either the whole change lands or nothing does」——
这条测试被当成级联原子性的执行式保证，但它对本轮新加的两个 action 没有观测力。
今天实现是对的，明天有人在 action 里加一句 commit（或改成另开连接），CI 不会拦。

建议方向：那条测试补上卡片侧的断言（`card_snapshot` 行数 + 存在区间端点），
或者把 `explode` 插到卡片 action **之前**再断言卡片状态。

---

### F4 · `cleared.cards` 是 `"kind:id"` 复合串，同级三个键是裸 id

`backend/cards.py:344`（`card_kind || ':' || card_id AS card_key`）、
`backend/timeline.py:281`、`backend/response_models.py:166-170`

```json
"cleared": {
  "planNodes": ["n1"], "textRefs": ["ref-n8-1"], "chapters": ["c1"],
  "cards": ["relation:rel2"]
}
```

`Cleared.cards: list[str]` 类型上通过，形状上是同一个对象里第四个键换了一种编码。
前端要用它就得自己 split 一次冒号，而 `concept` / `relation` 是两个不同集合，
拿到 `"relation:rel2"` 还得反过来分派。

为什么是问题：这是本轮新定的对外契约，现在没有消费者
（`frontend/src/api/schema.ts:376` 只生成了 `time-nodes/{node_id}/delete-impact`，`cleared` 还没人读），
所以现在改是免费的，等前端接上再改就是破坏性变更。
如果这个编码是有意的（一次返回两类卡片），至少该在 `Cleared` 的 docstring 或 design 里写明。

---

### F5 · 卡片顺序没有持久化，靠 `title` / `id` 排，改名会让列表在作者手下移动

`backend/cards.py:319`（`ORDER BY title,id`）、`backend/cards.py:333`（`ORDER BY id`）

`concept` / `relation` 两张表没有 `position` 列（design 1.1 的形状里就没有），
所以读顺序只能从内容里推。实测（`scratchpad/order.py`）：

```
fixture.ts 顺序          : ['k1','k2','k3','k4','k5']
GET /work 顺序           : ['k4','k2','k1','k5','k3']    ← 按 UTF-8 码位排 title
把 k1 的 title 沈砚 -> 阿砚
GET /work 顺序           : ['k4','k2','k5','k1','k3']    ← 只改了名字，位置变了
```

两个后果：

1. `frontend/src/variants/VariantA.tsx:1288` 在 `session.conceptId` 落空时取 `concepts[0]`，
   种子包下默认选中从「沈砚」变成「北衙」。
2. `frontend/src/pickers.ts:172-190` 按 `type` 分组时**不重排**，直接吃后端顺序，改名即抖动。
   （世界观主列表 `VariantA.tsx:1079-1080` 自己 `localeCompare(zh)` 重排，那一处不受影响——
   顺带一提，前端用拼音序、后端用码位序，两边本来也不是同一个顺序。）

另外 `database-guidelines.md`「Ordering」一节写着
**「Reading order never depends on an id string」**，`ORDER BY id` 这一条是直接踩上去的。

不是说本轮就得加 `position`（作者能不能给卡片排序是产品问题），
但「顺序从 `title` 推」这件事得是个明写的决定，而不是 `ORDER BY` 里的默认值。

---

### F6 · 防泄漏的 `_secret_fragments()` 没有把卡片正文算进去

`backend/tests/test_no_content_leaks.py:29-38`

`_secret_fragments()` 收集的是 `seed["title"]`、章节 `text`、`materials[].body`、`nodes[].body`。
这一轮种子新增了一整类作者正文——`concepts[].description`、`concepts[].snapshots`、
`relations[].description`、`relations[].snapshots`（`sample_work.json`，7 张卡共 8 段文本）——
**没有进这个列表**，所以 `test_a_mistyped_path_leaks_nothing` /
`test_a_future_schema_rejection_leaks_nothing` / `test_a_healthy_read_…` 这三条对新内容不设防。
也没有一条泄漏测试打新的卡片接口。

我手工验过，**当前没有真实泄漏**（`scratchpad/writes.py` C 段）：

```
PUT /cards/concept/{id}/text  多带一个未知字段 → 422
  {"error":"invalid_request","detail":[{"type":"extra_forbidden","loc":["body","bogus"],"msg":"…"}]}
  正文出现在响应里: False
text 传成对象（类型错） → 422，正文出现: False
POST /concepts 非 ULID + description 带正文 → 422
  {"error":"constraint_violated","detail":"card id must be a ULID"}，正文出现: False
```

所以这是**守卫的缺口，不是活的泄漏**。`08-14` PRD 那条规矩的原话是
「A guideline that says "do not log the manuscript" is worth nothing on its own; these tests are how the rule is held」——
新内容没进守卫，规矩对它就没被握住。

---

### F7 · `test_seeded_package_ships_no_orphan_references` 没跟着扩到卡片的时点引用

`backend/tests/test_contract.py:281-297`

这条测试逐一核对 `chapter.timePointId` / `node.timePointId` / `textRef.timePointId` 落在真实时点上。
卡片新增了三处同类引用——`concept.exists_from` / `exists_until`、`relation.exists_from` / `exists_until`、
`card_snapshot.time_point_id`——而且按 design 1.1 **这三处全都没有外键**，
正是最需要这条测试兜的地方，却没加进去。

种子本身是干净的（我核了 `t1` / `t3` / `t5` 都是真实 `kind='point'` 节点），
所以现在加进去是绿的；不加，将来种子里写错一个时点 id 就没人拦。

---

## 另外该看的三条

**种子 vs `frontend/src/fixture.ts`：一致。** `sample_work.json` 的 5 个概念（`k1`–`k5`）
与 2 条关系（`rel1`/`rel2`）与 fixture 同一批，逐字段比对——
`title` / `type` / `description` / 每条 `snapshots` 文本 / `existsFrom` / `existsUntil` 全部逐字相同，零差异。

**`database-guidelines.md` 那两条：没踩。** 三张新表都没有可空父 + `position` 的组合，
所以偏索引那条不适用；卡片没有同级重排，负数区间那条也不涉及，没有为了通过而摘掉任何约束。
（`ORDER BY id` 踩的是同一份文档「Ordering」一节的另一句，见 F5。）

**错误与日志不写正文或密钥：当前没有泄漏**，见 F6 的实测；缺的是守卫覆盖。

---

## 没有发现的（查过，是干净的）

- 初始描述在任何路径下被时点操作动到 —— 没有
- `disabled` / `active` / `valid` 之类的派生状态位混进 schema —— 没有
- 概念与关系分叉成两套 CRUD —— 没有
- `storage.py` 的 `"concepts": []` / `"relations": []` 占位被删 —— 还在，`cards.py:377` 是后注册覆盖
- `GET /work` 返回投影结果 —— 没有，是原始时态数据
- 卡片的 cascade action 自己 commit 或另开连接 —— 没有（`cards.py:367-374`）
- 迁移：`_migration_2` 号次、`schema_migration` 记录、`work.schema_version` 前滚 —— 都对
