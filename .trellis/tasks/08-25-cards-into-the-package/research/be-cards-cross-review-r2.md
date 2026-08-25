# 后端卡片交叉评审 · 第二轮（复审 `b6737ca fix(backend): close card cascade review gaps`）

base 含 `b6737ca`（HEAD `89329a2`）。基线：`ruff check backend` 通过 / `mypy backend` 通过（27 files）/
`python3 -m pytest backend -q` → **123 passed**。**未改任何文件**，全部变异实验做完即还原，`git status` 干净。

## 上一轮七条的判定

| | 结论 |
|---|---|
| F1 孤儿快照 / 影响面报大数 | **真修好了**，三个用例实测通过，连测试没打到的两条路也对 |
| F2 写路径零行为测试 | **只关上了一半**：8 个写函数覆盖 7 个，10 个接口覆盖 7 个 → **R2** |
| F3 一事务测试瞎 | **只关上了一半**：`_clear_card_snapshots` 仍然可以自 commit 而全绿 → **R1** |
| F4 `kind:id` 复合串 | 注释加了，但**注释到不了调用方** → **R3** |
| F5 顺序依赖 id 串 | 不修的理由**不成立**，且新注释与代码不符 → **R4** |
| F6 泄漏守卫漏卡片正文 | **真修好了** |
| F7 孤儿引用守卫没覆盖卡片 | **真修好了** |

---

## R1（P1）· `test_the_cascade_is_one_transaction` 仍然看不见 `_clear_card_snapshots`

`backend/tests/test_aggregate.py:118-134`（第 125 行删的是 `t1`，第 133 行是新加的那条断言）、
`backend/cards.py:379-380`

implementer 报告说做了变异验证。它验的是**存在区间**那个 action。我把**两个** action 分别验了一遍：

```
变异 B：_clear_card_existence_bounds 自 commit
  → FAILED backend/tests/test_aggregate.py::test_the_cascade_is_one_transaction
  → 1 failed, 122 passed                      ← implementer 验的就是这一个，确实红

变异 A：_clear_card_snapshots      自 commit
  → 123 passed                                ← 全绿，一个都没红
```

变异 A 我不止用运行期替换，**直接改了源码**再跑（改完立刻还原，`git status` 已确认干净）：

```python
def _clear_card_snapshots(conn, time_node_id):          # cards.py:379
    conn.execute("DELETE FROM card_snapshot WHERE time_point_id=?", (time_node_id,))
    conn.commit()                                        # MUTANT
```
→ `python3 -m pytest backend -q` → **123 passed**。

**为什么漏**：测试删的是 `t1`，而种子里**没有任何快照挂在 `t1` 上**——
全部快照挂点是 `(k1,t3) (k3,t3) (rel1,t3) (rel1,t5)`。
所以 `_clear_card_snapshots(conn, "t1")` 删 0 行，自不自己 commit 都一样。
新加的第 133 行 `k1.snapshots["t3"]` 断的是 `t3` 的快照，而这次删的是 `t1`，**它从头到尾就没被碰过**——
这条断言作为事务守卫是空转的。第 134 行 `rel2.existsFrom == "t1"` 才是真守卫（`rel2` 的区间起点确实是 `t1`）。

**真实破坏力**（同一个变异，改删 `t3`）：

```
失败前 card_snapshot: [(concept,k1,t3) (concept,k3,t3) (relation,rel1,t3) (relation,rel1,t5)]
删 t3 → 后面某个 action 抛错 → 回滚
失败后 t3 还在: True   revision: 0        ← 时间点回滚了
失败后 card_snapshot: [(relation,rel1,t5)]  ← 三段作者正文没回滚，永久没了
```

一次失败的删时点，时间轴完好如初，卡片上三段正文却被吃掉了，而 CI 全绿。

**建议**：这条测试删一个**身上确实挂着快照**的时点（`t3`），或者在断言里核对 `card_snapshot` 的行数；
只加一条指向别的时点的断言挡不住。改完请把两个 action **各自**再变异一遍，两次都必须红。

---

## R2（P2）· 八个写函数覆盖了七个；`update_relation` 全套 123 个测试一次都没调用

`backend/cards.py:156`（`update_relation`）、`backend/tests/test_cards.py`

我没有数测试条数，而是给九个函数挂了计数器跑完整套（不改源码，pytest 插件）：

```
[OK  ] create_concept        calls=2   test_card_writes_round_trip…, test_deleting_card_cleans…
[OK  ] create_relation       calls=1   test_relation_create_delete_impact…
[OK  ] update_concept        calls=1   test_card_writes_round_trip…
[NONE] update_relation       calls=0   — 全套一次都没有 —
[OK  ] write_card_text       calls=4   三个测试
[OK  ] delete_card_snapshot  calls=1   test_card_writes_round_trip…
[OK  ] set_card_existence    calls=1   test_card_writes_round_trip…
[OK  ] delete_card           calls=3   两个测试
[OK  ] concept_delete_impact calls=2   test_relation_create_delete_impact…
```

再按 kind / 分支数一遍，实际跑到的只有：

```
_update_card_fields(kind='concept', keys=['title'])
delete_card(kind='concept')          x3
delete_card_snapshot(kind='concept')
set_card_existence(kind='concept', keys=['existsFrom','existsUntil'])
write_card_text(kind='concept', 挂时点)  x3
write_card_text(kind='relation', 挂时点)
```

**十个接口里三个没有行为测试**：

| 接口 | 状态 |
|---|---|
| `PATCH /relations/{id}` → `update_relation` | **零覆盖**（函数级零调用） |
| `DELETE /relations/{id}` → `delete_card(kind='relation')` | **零覆盖**（关系只经由删概念级联死过） |
| `PUT /cards/{kind}/{id}/text` 且 `timePointId: null` | **零覆盖**——而这是改写 `description`（初始描述）的**唯一入口** |

另外 `delete_card_snapshot` / `set_card_existence` 只跑过 `concept` 一侧，`relation` 一侧没跑过。

我把这三条手工跑了一遍，**都是对的，没有真 bug**：
`PATCH /relations` 单改 `type` / 单改 `directed` / 换 `bId` / 同时换两端 / 四个字段一起改都正确落库，
自环 422、未知概念 422、空 patch 422、不存在的关系 404，改关系时快照与存在区间不受影响；
`timePointId: null` 正确改写初始描述；`DELETE /relations/{id}` 正确带走自己的快照。

所以这不是「有 bug 没测出来」，是**「对不对全靠人跑，没有一行留在仓库里」**——
和上一轮 F2 是同一件事，只是范围从八个缩到三个。
`update_relation` 尤其值得补：`_update_card_fields`（`cards.py:160-191`）里
`assignments` 与 `values` 是两个独立的推导式各遍历一次 `columns`，靠顺序对齐；
关系一侧有四个字段、还带端点校验，正是最容易在重构里错位的地方，而现在没有任何测试盯着它。

---

## R3（P3）· F4 的注释到不了调用方

`backend/response_models.py:170`、`frontend/src/api/schema.ts:660-670`

加的是一个 Python `#` 注释：

```python
class Cleared(ResponseModel):        # response_models.py:166
    plan_nodes: list[str]
    text_refs: list[str]
    chapters: list[str]
    # Cards use `kind:id` because one field reports both card tables.
    cards: list[str]
```

`#` 注释进不了 OpenAPI。实测 `GET /openapi.json` 里 `Cleared.cards` 是：

```json
"cards": {"items": {"type": "string"}, "type": "array", "title": "Cards"}
```

与 `planNodes` / `textRefs` / `chapters` **逐字段完全一样**。生成到前端就是：

```ts
Cleared: {                       // frontend/src/api/schema.ts:661
    /** Plannodes */  planNodes: string[];
    /** Textrefs */   textRefs:  string[];
    /** Chapters */   chapters:  string[];
    /** Cards */      cards:     string[];   // ← 唯一是 "kind:id" 的那个，没有任何提示
};
```

**判断：会让调用方写错。** 四个键在 DTO 里长得一模一样，前端拿 `cleared.cards` 去跟卡片 id 比对是最自然的写法，
而它比对的是 `"relation:rel2"`。注释只在读 `response_models.py` 的人眼前，
而写这段前端代码的人读的是 `schema.ts`。

**代价很小的修法**：`cards: list[str] = Field(description="`kind:id`, one field reports both card tables")`——
`Field(description=...)` 会进 OpenAPI，也会变成 `schema.ts` 里那个 `/** */` 块。
（保留 `kind:id` 编码本身我没有意见，现在也确实没有消费者，
`schema.ts:637` 的 `cleared` 还没被任何前端代码读。）

---

## R4（P3）· F5 的不修理由不成立，且新注释与代码不符

`backend/cards.py:341-343`（关系）、`backend/cards.py:325-327`（概念）

答复的理由是「设计表形状与产品范围未提供作者排序」。这答的是**另一个问题**。
`database-guidelines.md`「Ordering」那句是 **"Reading order never depends on an id string"**——
它管的是**顺序从哪来**，不是**作者能不能排**。同一节自己给了没有作者顺序时该怎么办的范例：
章节按所属卷的 `position` 排，**而不是按 `volume_id`**——照样没有「作者给章节跨卷排序」这个能力，
规范要求的是别拿 id 当序。

**现在还依不依赖 id：依赖，而且关系是完全依赖。**

- `cards.py:343` `ORDER BY id` —— **`id` 是唯一排序键**，前面没有任何别的列。
- `cards.py:327` `ORDER BY title,id` —— 主键是 `title`，`id` 在这里确实只是并列时的兜底。

所以新加的那条注释（`cards.py:341-342`）

> `# Relations likewise have no position field; keep a deterministic id tie-breaker …`

**说错了**：关系那条 `ORDER BY id` 里没有「tie」可 break，`id` 就是排序本身。
读注释的人会以为关系是按某个语义列排、id 只兜底，实际不是。

顺带，概念改名重排**依然复现**：

```
改名前: [k4, …, k2, k1, k5, k3]
把 k1 沈砚 -> 阿砚 后: [k4, …, k2, k5, k1, k3]     ← 只改了名字，位置变了
```

**结论：不加 `position` 我没意见**（那确实是产品范围问题），
但「产品没提供作者排序」不构成对这条规范的答复。二选一：
(a) 把关系的顺序改成从语义列推（例如按 `a_id` 所属概念的 `title`，再按 `b_id`），概念保持 `title` 主键；
或 (b) 明确记一笔「id 是 ULID，字典序即创建序，本项目允许拿它当展示序」，并把这条例外写进
`database-guidelines.md`——否则规范和代码就永久对不上。
无论选哪个，`cards.py:341-342` 那条注释都得改成实话。

---

## R5（P3）· `test_cards.py` 里那条「重建不诈尸」的断言是空转的

`backend/tests/test_cards.py:44-55`（尤其 `:49-54`）

测试名叫 `test_deleting_card_cleans_snapshots_and_prevents_orphan_impact`，
第 49-54 行读起来像在验「同 id 重建不会让旧快照复活」：

```python
assert client.delete("/concepts/k1").status_code == 200          # :47  删的是 k1
assert client.post("/concepts", json={"id": CONCEPT_ID, …})      # :49  建的是 CONCEPT_ID
rebuilt = next(… if item["id"] == CONCEPT_ID)                    # :53
assert rebuilt["snapshots"] == {}                                # :54
```

删的是 `k1`，建的是 `CONCEPT_ID`——**两个不同的 id**。一个从没存在过的新 id 当然没有快照，
这条断言在任何实现下都成立。变异验证坐实了这一点：

```
撤掉 delete_card 里的快照清理（cards.py:296-301）
  → 只有 test_relation_create_delete_impact_and_concept_cascade 红（靠的是 :41 那条直查 card_snapshot）
  → test_deleting_card_cleans_snapshots_and_prevents_orphan_impact 照样绿
```

真正守住 F1 的是 `test_cards.py:41`。**F1 本身是有守卫的**，这条不算漏洞——
问题是测试的名字承诺了它没做的事，将来有人重构掉 `:41` 会以为 `:49-54` 顶着。

（写不出「同 id 重建」是因为 `_require_ulid` 不让用 `k1` 重建。正确写法是：
建一个 ULID 卡 → 写快照 → 删 → 用**同一个 ULID** 再建 → 断言 `snapshots == {}`。
我按这个跑过，**实现是对的**：概念和关系两侧重建后 `snapshots` 都是 `{}`，`description` 也是空。）

---

## F1 的复审明细（三个用例都过）

**用例一 · 删卡片后它的快照行没了**

```
删之前: (concept,甲,t3) (concept,甲,t5) (concept,k1,t3) (concept,k3,t3)
        (relation,R,t3) (relation,R,t5) (relation,rel1,t3) (relation,rel1,t5)
DELETE /concepts/甲 → deleted: [甲, R]
删之后: (concept,k1,t3) (concept,k3,t3) (relation,rel1,t3) (relation,rel1,t5)
孤儿行: 无
```
`DELETE /relations/{id}` 单独走一遍也对（这条接口没有测试）：删完它自己的 `t3` 快照一起没了。

**用例二 · `delete-impact` 的 cards 与真实一致**

```
[干净的包]     真实受影响卡片=4  impact.cards=4  cleared.cards=4 条  快照行实删=4   一致
[先删过卡片]   真实受影响卡片=2  impact.cards=2  cleared.cards=2 条  快照行实删=2   一致
```
第二行就是上一轮报 `cards=3 / 实际 1` 的那个场景，现在对上了。

**用例三 · 同 id 重建不诈尸**

```
建卡 + 写 t3 快照 = {'t3': '甲在 t3 的秘密正文'}
DELETE /concepts/{id} → 200 ；POST /concepts/{同一个 id} → 200
重建后 snapshots = {}   description = ''        ← 没诈尸
关系侧同样走一遍：snapshots = {}                ← 没诈尸
```

补一句实现层面的观察，不算发现：`card_ids_referencing_time_nodes`（`cards.py:357-359`）
新加的「只统计还活着的卡片」过滤在 `delete_card` 修好之后是**冗余**的——
把它单独撤掉，123 个测试全绿，没有任何测试盯着它。冗余保险本身无害，
留着当第二道防线也说得通，只是它不承担任何已验证的职责。

## F6 / F7 复审

- **F6 已修**：`_secret_fragments()`（`test_no_content_leaks.py:35-37`）现在把
  `concepts[].description` / `snapshots` / `relations[].description` / `snapshots` 全收进来了，实测拿得到。
- **F7 已修**：`test_seeded_package_ships_no_orphan_references`（`test_contract.py:296-309`）
  补上了 `existsFrom` / `existsUntil` 落在真实时点、以及 `card_snapshot.time_point_id ⊆ points`。
  三处无外键的时点引用都被盖住了。

## 这一轮没有发现的

- F1 修复本身有任何遗漏 —— 没有，三个用例加两条测试没打到的路都对
- `update_relation` / `DELETE /relations` / `timePointId:null` 三条路有真 bug —— 没有，手工跑过全对
- 新加的 `delete_card` 快照清理误删别的卡片 —— 没有（id 跨表唯一，`_ensure_unique_id` 保证）
- `ruff` / `mypy` / 迁移 / 种子 —— 全部干净，123 passed
