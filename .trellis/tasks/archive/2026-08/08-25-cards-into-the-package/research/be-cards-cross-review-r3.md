# 后端卡片交叉评审 · 第三轮（复审 `c15abdd fix(backend): harden card cascade review tests`）

base 含 `c15abdd`（HEAD `a47a888`）。基线：`ruff check backend` 通过 / `mypy backend` 通过（27 files）/
`python3 -m pytest backend -q` → **124 passed**。**未改任何文件**；所有变异实验做完即还原，`git status` 干净。

## R1-R5 判定

| | 结论 |
|---|---|
| R1 事务测试 | 两个变异**确实都红**，但**红的原因与声称不符**，且五条断言里现在只剩一条有观测力 → **S1** |
| R2 写路径覆盖 | **关上了**：8/8 写函数、10/10 接口都有行为测试 |
| R3 `Field(description=...)` | 后端侧**做到了**；但**前端 DTO 没重新生成**，注释仍然到不了调用方 → **S2** |
| R4 排序 | **关上了**：`id` 确实只剩最终兜底；新引入的 `INNER JOIN` 有个副作用 → **S3** |
| R5 重建不诈尸 | **关上了**：变异实测红在那条断言本身 |

---

## S1（P2）· 事务测试：两个变异都红，但都红在同一条断言上；`:131` 与 `:134` 现在是空转的

`backend/tests/test_aggregate.py:118-134`（第 125 行删的是 `t3`）

### 先回答「两个变异各自红不红」——都红

我把两个 action 各自加 `conn.commit()`（**直接改源码**，改完还原，`git status` 已确认干净）：

```
变异 _clear_card_snapshots        自 commit → FAILED
变异 _clear_card_existence_bounds 自 commit → FAILED
```

### 但失败信息指向的不是 implementer 说的地方

答复说「区间那个报 `rel2.existsFrom` 被置空」。**两次实际的失败信息是同一条**：

```
>       assert next(card for card in work["concepts"] if card["id"] == "k1")["snapshots"]
E       assert {}
FAILED backend/tests/test_aggregate.py::test_the_cascade_is_one_transaction
```

`rel2.existsFrom` 从头到尾没红过。原因是**删 `t3` 根本碰不到 `rel2`**：

```
删 t3 会删的快照  : [(k1,t3) (k3,t3) (rel1,t3)]
删 t3 会置空的区间: [(k5, t3) (rel1, t3)]
rel2 的区间       : (rel2, t1)     ← 删 t3 完全碰不到它
```

区间 action 之所以被抓到，是**顺带**的：它注册在快照 action 后面（`cards.py:390`
`for _action in (_clear_card_snapshots, _clear_card_existence_bounds)`），
它的 `conn.commit()` 把前面那条快照 DELETE 一起冲了，`:133` 看见的是那个。

### 五条断言逐条的观测力实测

对五个 cascade action 逐个下毒（自 commit），看哪条断言会红：

```
下毒 _clear_card_snapshots        -> 变红: [:133 k1 还有快照]
下毒 _clear_card_existence_bounds -> 变红: [:133 k1 还有快照]
下毒 _clear_plan_node_time_point  -> 变红: [:133 k1 还有快照]
下毒 _clear_text_ref_time_point   -> 变红: [:133 k1 还有快照]
下毒 _clear_chapter_time_point    -> 变红: [:133 k1 还有快照]
```

**五个 action、五条断言，永远只有 `:133` 一条在工作。**
`:131`（`c1` 还指 `t1`）与 `:134`（`rel2.existsFrom == "t1"`）**一次都没红过**——
删 `t3` 清的是 `c3` 和 `k5`/`rel1`，不是 `c1` 和 `rel2`。

这是把删除对象从 `t1` 换成 `t3` 时的连带损失：上一轮 `:134` 是**唯一**有效的那条（我上一轮验过它确实红），
`:131` 也有效（删 `t1` 清的正是 `c1`）；这次换成 `t3` 之后两条一起失效，
换来 `:133` 生效。**净结果是从「盯住时间轴那三个 action、漏卡片」变成「只盯住跑在最前面的那一个」。**

### 后果：一次纯重构就能让 124 全绿而作者数据被毁

把 `cards.py:390` 的注册顺序对调成 `(_clear_card_existence_bounds, _clear_card_snapshots)`
——这是个不改任何行为的重构——再给区间 action 加 `commit()`：

```
python3 -m pytest backend -q  →  124 passed        ← 全绿

同一场景下的真实数据：
  失败前 存在区间起点: [(k5,t3) (rel1,t3) (rel2,t1)]
  删 t3 失败并回滚
  失败后 存在区间起点: [(rel2,t1)]                  ← k5 与 rel1 的登场时刻被永久抹掉
```

### 建议（已验证有效）

`:131` 的 `c1` 改成 `c3`、`:134` 的 `rel2` 改成 `k5`（或 `rel1`）。我把这两条按建议改后重跑同样的下毒矩阵：

```
现状（顺序 snapshots 在前）
  下毒 snapshots -> 红: [现有 :133]
  下毒 bounds    -> 红: [现有 :133, 建议 :134 (k5==t3)]
  下毒 chapter   -> 红: [现有 :133, 建议 :131 (c3==t3), 建议 :134 (k5==t3)]

注册顺序对调成 (bounds, snapshots) —— 纯重构
  下毒 bounds    -> 红: [建议 :134 (k5==t3)]        ← 现有断言全绿，建议断言抓到了
  下毒 chapter   -> 红: [现有 :133, 建议 :131, 建议 :134]
```

改完之后每条断言都不再空转，且**不再依赖注册顺序**。

---

## S2（P2）· R3 只走完一半：`frontend/src/api/schema.ts` 没重新生成

`backend/response_models.py:171-173`、`frontend/src/api/schema.ts:661-670`

后端侧**确实做到了**。`GET /openapi.json` 里：

```json
"cards": {"items": {"type":"string"}, "type":"array", "title":"Cards",
          "description": "Card identifiers encoded as kind:id because this field combines concepts and relations."}
```

而且它是**整份 OpenAPI 文档里唯一带 `description` 的属性**（我扫了全部 schema 的全部属性）。

但**提交在仓库里的 DTO 没跟着重生成**：

```ts
Cleared: {                       // frontend/src/api/schema.ts:661
    /** Plannodes */  planNodes: string[];
    /** Textrefs */   textRefs:  string[];
    /** Chapters */   chapters:  string[];
    /** Cards */      cards:     string[];    ← 与另外三个仍然逐字一样
};
```

`git log -- frontend/src/api/schema.ts` 最后一次改动是 `2992e9e`，**早于 `c15abdd`**。

R3 那条发现的原话是「注释只在读 `response_models.py` 的人眼前，而写这段前端代码的人读的是 `schema.ts`」——
换成 `Field(description=...)` 是对的做法，但**没有跑 `npm run api:generate`，成果就没有到达调用方**。
仓库自己的 `frontend/scripts/openapi.mjs` 把这件事写得很明白：

> `--check` regenerates into memory and fails if the committed file differs.
> Without that, "generated" quietly decays into "hand-edited once".

也就是说 `npm run api:check` 现在按定义就是不通过的。
我这个评审 worktree 没有 `node_modules`（跑 `npm run api:check` 报 `ERR_MODULE_NOT_FOUND: openapi-typescript`），
**我没有装、也没有生成**，所以拿不到重生成后的确切渲染文本；
但「后端文档已变、提交的 DTO 停留在 `2992e9e`」这一条是可直接核对的事实。

**建议**：在前端那棵树跑一次 `npm run api:generate` 并提交，或者至少确认 `npm run api:check` 能过。

---

## S3（P3）· 关系排序改用 `INNER JOIN concept` 之后，端点缺失的关系会被**静默吞掉**

`backend/cards.py:344-350`

```sql
SELECT r.* FROM relation r
JOIN concept a ON a.id=r.a_id
JOIN concept b ON b.id=r.b_id
ORDER BY a.title, b.title, r.type, r.id
```

改之前是 `SELECT * FROM relation ORDER BY id`——**不会漏行**。现在是内连接，端点缺一个就整条不返回。

实测（用裸 `sqlite3` 连接直接删掉一个概念，即 `foreign_keys` 关闭的「从外部改坏的包」）：

```
库里 relation 行数 = 4，GET /work 返回 = 2 条
被吞掉的: ['01JAAAA…', '01JZZZZ…']
```

**为什么值得提**：`database-guidelines.md` 对同类问题写过明确态度——

> Trees are returned in pre-order via `_preorder`, which **appends orphans and cycles rather than dropping them**

而且 `storage.py:_migrate` 专门处理「a package damaged from outside」的情形，
说明这个项目对「坏包要看得见，不能装作没有」是有立场的。现在关系这一条走了相反的路：
包坏了，界面上那条关系直接消失，没有任何信号。

**可达性**：正常 API 路径下不可达（`_open_connection` 每次都开 `PRAGMA foreign_keys=ON`，
`a_id`/`b_id` 是 `NOT NULL … ON DELETE CASCADE`），所以严重度低。
但这是 R4 修复**新引入**的行为改变，代价很小就能避免：`LEFT JOIN` + `ORDER BY COALESCE(a.title,''), COALESCE(b.title,''), r.type, r.id`。
另外目前**没有任何测试盯着关系的排序**（我 grep 过 `test_cards.py` / `test_seed.py` / `test_contract.py`），
所以这条改动本身也是没有守卫的。

---

## R2 复审明细：关上了

用上一轮同一套计数器（pytest 插件，不改源码）跑完整套：

```
[OK] create_concept        calls=3       [OK] delete_card_snapshot  calls=1
[OK] create_relation       calls=1       [OK] set_card_existence    calls=1
[OK] update_concept        calls=1       [OK] delete_card           calls=4
[OK] update_relation       calls=1  ←新  [OK] concept_delete_impact calls=2
[OK] write_card_text       calls=7
```

**8 个写函数全部被调用**（上一轮 7/8，`update_relation` 零调用）。
接口侧按测试里实际发出的请求数：

| 接口 | 上一轮 | 这一轮 |
|---|---|---|
| `PATCH /relations/{id}` | 0 | 1 |
| `DELETE /relations/{id}` | 0 | 1 |
| `PUT …/text` `timePointId:null` | 0 | 1（relation 侧） |

**10/10 接口都有行为测试。**

**残余（低，不算发现）**：只是 kind 对称性没铺满——
`delete_card_snapshot` 与 `set_card_existence` 只跑过 `concept` 一侧，
`write_card_text(timePointId=None)` 只跑过 `relation` 一侧。
这三个函数都是靠 `_table(kind)` 走同一条代码路径，跑一侧等于覆盖了逻辑，补另一侧价值有限。

## R4 复审明细：关上了

`id` 已经不是主要排序来源。构造一组「端点完全相同、`type` 序与 `id` 序相反」的关系实测：

```
01JZZZZ…  type=aaa     ← 排在前面
01JAAAA…  type=zzz
```

`type` 压过 `id`，说明 `id` 确实只在全部语义列并列时兜底。
概念仍是 `ORDER BY title, id`，改名会移动位置——按协调者的口径这是合理的；
关系现在按端点标题排，所以改概念名也会带动关系列表重排，两边一致：

```
种子原样            : concepts [北衙 巡夜司 沈砚 程录事 青绫纸]
                      relations [rel2(沈砚→巡夜司) rel1(沈砚→程录事)]
把 k1 沈砚 -> 阿砚  : concepts [北衙 巡夜司 程录事 阿砚 青绫纸]
                      relations [rel2(阿砚→巡夜司) rel1(阿砚→程录事)]
```

`database-guidelines.md` 那句「Reading order never depends on an id string」现在满足了。

## R5 复审明细：关上了

`test_cards.py:61-68` 现在用**同一个 ULID**：建卡 → 写 `t3` 快照 → 删 → 用同一个 id 重建 → 断言 `snapshots == {}`。
变异验证（撤掉 `delete_card` 里的快照清理）：

```
3 failed, 121 passed
其中 test_deleting_card_cleans_snapshots_and_prevents_orphan_impact 红在：
>       assert rebuilt["snapshots"] == {}
E       AssertionError: assert {'t3': '不应诈尸'} == {}
```

红在那条断言本身，不再是空转。

## 这一轮没有发现的

- R2 / R4 / R5 有任何遗留 —— 没有
- `ruff` / `mypy` / 迁移 / 种子 —— 干净，124 passed
- F1（孤儿快照、影响面数字、诈尸）在这一轮有回归 —— 没有
- `Field(description=...)` 写错或影响运行时行为 —— 没有，`test_contract.py:232` 也加了断言盯着它
