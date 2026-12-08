# 后端卡片交叉评审 · 第四轮（复审 `6c5e1a6 fix(backend): preserve card cascade and orphan relations`）

base 含 `6c5e1a6`（HEAD `9cefea3`）。基线：`ruff check backend` 通过 / `mypy backend` 通过（27 files）/
`python3 -m pytest backend -q` → **125 passed**。**未改任何文件**；变异实验做完即还原，`git status` 干净。

## 结论：**没有发现。S1 与 S3 都真的关上了，R2 / R4 / R5 无回归。**

---

## ① S1 —— 关上了，两个条件都满足

`backend/tests/test_aggregate.py:118-136`

### 条件一：每条断言都不再空转

五个 cascade action 逐个下毒（自 `conn.commit()`），三种注册顺序各跑一遍，看哪条断言会红：

```
=== 现顺序 (snapshots, bounds, plan_node, text_ref, chapter) ===
  下毒 _clear_card_snapshots        -> 红  [:133 k1 快照完整]
  下毒 _clear_card_existence_bounds -> 红  [:133, :136 k5.from==t3]
  下毒 _clear_plan_node_time_point  -> 红  [:133, :136]
  下毒 _clear_text_ref_time_point   -> 红  [:133, :136]
  下毒 _clear_chapter_time_point    -> 红  [:131 c3 还指 t3, :133, :136]

空转检测（每条断言至少被哪一次下毒抓到过）:
  :131 c3 还指 t3     -> 有观测力（_clear_chapter_time_point）
  :133 k1 快照完整    -> 有观测力（_clear_card_snapshots）
  :136 k5.from==t3    -> 有观测力（_clear_card_existence_bounds）
```

三条断言各自对应一个 action，**一一咬住，没有一条空转**。
（`:130` t3 还在 / `:132` revision==0 在这条测试里抓不到任何 action 级下毒——
`explode` 注册在最后、跑在 `DELETE FROM time_node` **之前**，那两条语句根本没执行到。
它们守的是「整个外层事务失败时节点与计数器也回滚」这另一个失效模式，不是 action 泄漏，
所以不算空转，只是这条测试里不承担 action 级的检测职责。我用「让 `_write_package` 的 except 分支
`commit()` 而不是 `rollback()`」验过整体回滚这条路是有守卫的。）

### 条件二：结论不依赖注册顺序

上一轮我证明「对调注册顺序 + 给 bounds 加 `commit()` → 124 全绿而 `k5`/`rel1` 的 `existsFrom` 被永久抹掉」。
**同一个场景现在红了**：

```
把 cards.py:390 的注册顺序对调成 (_clear_card_existence_bounds, _clear_card_snapshots)
再给 _clear_card_existence_bounds 加 conn.commit()

>       assert next(card for card in work["concepts"] if card["id"] == "k5")["existsFrom"] == "t3"
E       AssertionError: assert None == 't3'
FAILED backend/tests/test_aggregate.py::test_the_cascade_is_one_transaction
1 failed, 124 passed
```

真跑 pytest 的四格矩阵，**四格全红**：

```
[顺序=现状 下毒=snapshots] 1 failed
[顺序=现状 下毒=bounds   ] 1 failed
[顺序=对调 下毒=snapshots] 1 failed
[顺序=对调 下毒=bounds   ] 1 failed
```

对调之后 `_clear_card_existence_bounds` 单独下毒只红 `:136` 一条——
正是它自己那条断言在抓，不再是「靠跑在前面的那个顺带抓到」。**顺序依赖解除了。**

顺带一提，`:133` 从 `assert …["snapshots"]`（真值判断）收紧成了整份字典的相等比较，
连「快照被改写成别的内容」也一起挡住了，比我建议的更严。

---

## ② S3 —— 关上了，而且有守卫

`backend/cards.py:344-350`（`LEFT JOIN` + `COALESCE`）、`backend/tests/test_cards.py:60-68`

构造两条**端点缺失**的关系（裸 `sqlite3` 连接、`foreign_keys=OFF` 删掉共同的一端，即「从外部改坏的包」）：

```
破坏前 GET /work relations: [01JMMMM0, 01JNNNN0, rel2, rel1]
破坏后 库里 relation 行数 = 4，GET /work 返回 = 4 条
  库里: [01JMMMM0, 01JNNNN0, rel1, rel2]
  返回: [01JMMMM0, 01JNNNN0, rel1, rel2]
  被吞: 无
```

上一轮同样的构造是「库里 4 行、只回 2 条」。**不再吞行**，而且孤儿行的字段是完整的：

```json
{"id":"01JMMMM…","aId":"01JXXXX…","bId":"01JYYYY…","type":"缺 a 端",
 "description":"","snapshots":{},"existsFrom":null}
```

新测试 `test_loading_relations_keeps_damaged_orphan_rows_visible` 确实守得住——把 `LEFT JOIN` 改回 `JOIN`：

```
FAILED backend/tests/test_cards.py::test_loading_relations_keeps_damaged_orphan_rows_visible
>       assert {relation["id"] for relation in relations} == {"rel1", "rel2"}
E       AssertionError: assert set() == {'rel1', 'rel2'}
```

这也顺带把「关系排序」这段 SQL 纳入了测试覆盖——上一轮我提过它一条测试都没有。

---

## ③ 无回归

**R2 覆盖**：8 个写函数全部被调用，10 个接口全部有行为测试。

```
[OK] create_concept 3   [OK] update_relation 1   [OK] delete_card_snapshot 1   [OK] delete_card 4
[OK] create_relation 1  [OK] write_card_text 7   [OK] set_card_existence   1   [OK] concept_delete_impact 2
[OK] update_concept  1
```

接口侧（测试里实际发出的请求）：`post /concepts` ×3、`patch /concepts/{id}`、`delete /concepts/{id}` ×3、
`get /concepts/{id}/delete-impact` ×2、`post /relations`、`patch /relations/rel2`、`delete /relations/rel2`、
`put …/text` ×7（concept 4 / relation 3）、`delete …/snapshots/t3`、`patch …/existence` —— **10/10**。

**R4 排序**：`id` 仍然只作最终兜底。构造端点相同、`type` 序与 `id` 序相反的两条关系：

```
01JZZZZ0  type=aaa     ← 排在前面
01JAAAA0  type=zzz
-> type 优先于 id
```

概念仍按 `title` 排、关系按端点标题排，改概念名两边同步重排，行为一致。

**R5 那条测试仍不空转**：撤掉 `delete_card` 的快照清理 → 3 failed，其中

```
>       assert rebuilt["snapshots"] == {}
E       AssertionError: assert {'t3': '不应诈尸'} == {}
```

红在那条断言本身。

---

## 一条附带观察（**不是本轮返修的回归，也不在卡片范围内，不需要处理**）

下毒矩阵跑第三种顺序时——把**两个卡片 action 一起挪到注册表末尾**——出现：

```
=== 卡片挪最后 ===
  下毒 _clear_plan_node_time_point  -> ★全绿★
  下毒 _clear_text_ref_time_point   -> ★全绿★
```

原因是这条测试从来没有断言过 `n3.timePointId` 或 `ref-n8-3.timePointId`。
这两个 action 属于 `08-23` 的时间轴模块，**不是本轮卡片改动引入的**——
最初那版测试（删 `t1`）同样没有断言 `n1` 和 `ref-n8-1`。
而且这种顺序在现实中要求 `timeline.py` 不再 import `cards.py`（`timeline.py:21` 现在是 import 的），
属于改导入图才会发生的事，远不如我上一轮演示的「同一个元组内对调」那样是个随手的重构。

记在这里只是把矩阵结果说完整，**本轮不建议动**。

---

## 明确说「没有」的部分

- S1 / S3 有任何残留 —— **没有**
- R2 / R4 / R5 有回归 —— **没有**
- `LEFT JOIN` 改动引入新问题（排序被打乱、孤儿行字段缺失、正常路径行为变化）—— **没有**，
  种子包的 concepts / relations 顺序与改动前一致，125 passed
- `ruff` / `mypy` / 迁移 / 种子 —— **干净**
