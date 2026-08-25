# 评审：波 2 故事计划线后端（`bb-be-w2-plan-tree`）

评审人 Claude（`bb-be-w2-plan-tree-review`）｜2026-08-24｜实现方 Pi
被评审范围：`git diff $(git merge-base backend-backfill bb-be-w2-plan-tree)..bb-be-w2-plan-tree`
（`ee266de` + `8b49f5c`，`backend/plan.py` 新增 265 行、`backend/app.py` +86、`backend/storage.py` +4、`backend/tests/test_plan.py` 新增 78 行）

**结论：有意见，需返修后复审。** 12 条问题，全部标「小问题」；无「改动过多」，不必另开 `-r2`。
其中 R11 / R12 已由协调端当场裁定（见各条）。

验证命令三条全绿：`ruff check backend` / `mypy backend`（17 files）/ `python3 -m pytest backend/tests` = **58 passed**。基线 `backend-backfill` 是 53 passed，差额 5 条正是新增的 `test_plan.py`；`git diff --stat backend/tests/` 只有一个新增文件，**既有测试一行未改，没有被改松**。

---

## 一、协调端点名要查的那处：负位次

### 先说结论

**手法本身和 spec 是同一种，异常回滚也是干净的；但并发下负位次会被提交进库，而且根因在 spec 里，不是这条线发明的。**

### 1.1 是不是一个事务，中途异常会不会留负数 —— 通过

`_set_order`（`plan.py:49`）与 `_insert_at`（`plan.py:66`）都用 `position=-1-position`，与 `database-guidelines.md:42` 写死的公式逐字一致。每个用例都是 `with open_package(package) as conn, conn:`，内层退出即 commit/rollback。

亲手构造了三种失败，每种都查库确认：

| 构造的失败 | 触发点 | 结果 |
| --- | --- | --- |
| `orderedIds` 里喂一个不存在的 id | 翻负**之前**的集合校验 | `PackageError`，零负数，`revision` 不涨 |
| 重复 ULID 建节点 | 翻负**之后**、`_insert_unique` 才失败 | `ConflictError`→409，零负数，`revision` 不涨 |
| 在翻负与重编号**之间**注入 `RuntimeError` | 代理 connection 让第一次 `executemany` 抛 | 零负数，新行未落库，`revision` 不涨 |

第二、三种是真正危险的路径（负数已经写下去了），`with conn:` 的回滚都兜住了。这一项没有问题。

### 1.2 与 `database-guidelines.md` 是不是同一种 —— 是

公式、顺序、「先翻负再写最终非负值」「不许中途直接跳到最终位次」「不许为了重排丢约束」——全部照做。没有另发明一套，与波 3 / `08-15` 不会打架。

### 1.3 负位次区间会不会撞 —— **会。这是 R1。**

---

## 二、逐条问题

### R1 [小问题] 并发写入会把负位次**提交**进库，`load_work` 原样发给前端

**复现（无 monkeypatch，纯多线程、真 sqlite 连接、真 use case）**：2 个线程各建 25 个根节点 + 2 个线程各重排 25 次，跑完查库：

```
rows: 13
NEGATIVE positions committed: 6   [(...F36, -6), (...F37, -5), (...F38, -4), (...F39, -3), (...F3A, -2), (...F3B, -1)]
contiguous 0..n-1 ? False
```

`load_work` 不过滤，负数直接进 `Work.nodes[].position`。`position` 就是这棵树顺序的语义本身（`frontend/src/types.ts:14-17`），作者一眼看得见。

也用单步注入把窗口坐实了：在 `_set_order` 的翻负 UPDATE 之前放行一次并发 `create_plan_node`，重排**正常返回 200**，而那个新节点带着 `position = -1` 留在库里。

**根因不是负位次手法，是事务开始得太晚，加上翻负的 WHERE 太宽：**

- **(a) 读在事务外。** Python `sqlite3` 是 deferred 事务：`with conn:` 进入时**不** BEGIN，它只管出口的 commit/rollback，BEGIN 推迟到第一条 DML。于是 `_set_order:56` 那句读兄弟列表的 SELECT 发生在事务外，`set(existing) != set(ordered_ids)` 这道校验用的是**过期快照**。
- **(b) 翻负的 WHERE 是整组，重编号只覆盖请求带的 id。** `plan.py:59` / `plan.py:79` 的 `UPDATE ... SET position=-1-position WHERE {where}` 会把这期间并发插进来的行一起翻负，而随后的 `executemany` 只按 `ordered_ids`（或 `siblings` 快照）重编号 —— 那些行就带着负数被提交。

**返修点**：`BEGIN IMMEDIATE`（或等价地在读之前就取写锁），把校验挪进事务；同时把翻负的 `WHERE` 收窄到**精确等于**要重编号的那组 id。

### R2 [小问题] 重编号里的原生 `sqlite3.IntegrityError` 未捕获 —— 真服务器上是 500

同一次并发复现里漏出 **86 个未捕获 `sqlite3.IntegrityError`**（reorder 46 / create 40）。`_insert_unique`（`plan.py:27`）只包住了 INSERT 那一句；`_set_order:60` 与 `_insert_at:82` 的重编号 `executemany` 裸奔。唯一性冲突应当变成一个明确的响应，不该是 500。协调端已同意与 R1 一并修。

### R3 [小问题] 任何缺字段的请求体都是 500

12 个写端点全部收 `dict[str, Any]` 并直接下标必填键。用 `raise_server_exceptions=False` 的 TestClient（即真服务器行为）实测：

```
PUT  /story-lines/order        {}                     -> 500   (KeyError: 'lineIds')
POST /plan-nodes               缺 title               -> 500
POST /plan-nodes               position="x"           -> 500   (ValueError)
PUT  /story-lines/l1/node-order 缺 nodeIds            -> 500
POST /plan-nodes/n1/text-refs  缺 from                -> 500
```

这条线的其它错误形状都很讲究（`{"error": ..., "detail": ...}`，且 `08-14 prd:300` 要求不外泄正文），单单请求体校验漏了。给这 12 个端点写 Pydantic 请求模型是最省事的一刀（顺带把 OpenAPI 从 `{}` 补起来），也可以只把 `KeyError`/`ValueError` 映射成 422。

### R4 [小问题] `node-order` 缺 `parentId` 时静默当成根层

`app.py:106` 用 `data.get("parentId")`，缺键与显式 `null` 无法区分。契约里 `parentId` 是必填字段，**这个字段存在的全部理由**就是根层没法进路径、必须在 body 里说清楚（`write-api-contract.md`「为什么节点重排挂在 `/story-lines/{line_id}/node-order`」）。实测 `{"nodeIds": [...]}` 返回 200 并且真的重排了根层。缺键应当报错，不该猜。

### R5 [小问题] `delete_plan_node` 的 `deleted` 漏掉子树里的 `text_ref` id

实测：节点 A → 子节点 B → B 上挂一处对应正文 C，删 A 之后 C 在库里确实没了（外键级联），但响应是

```
deleted: [A, B]        # C 不在里面
```

而 `delete_story_line`（`plan.py:135`）是把 `ref_ids` 一起给的。同一个模块里两种口径。契约说 `deleted` 是必须的，理由是「前端要用它对齐乐观更新，级联范围它算不准」—— 那就不该让前端自己去推子树里还挂了哪些 ref。

### R6 [小问题] `delete_story_line` 的级联删除没有测试

它是本线最大的一次级联（一条线 → 全部节点 → 全部对应正文）。实测行为是对的：

```
deleted: [l1, n1, n2, n4, n7, n3, n6, ref-n1-1, ref-n2-1, ref-n3-1, ref-n4-1, ref-n7-1]
orphan nodes: 0   orphan refs: 0   line positions: [('l2', 0)]
```

但 `test_plan.py` 里一条都没有。`seeded` fixture 现成，补一条是几行的事。

> 备注：任务书说「`quality-guidelines.md` 写死了『每个级联删除都要有测试』」。核了一下，`.trellis/spec/backend/quality-guidelines.md` 目前还是空模板（各节都是「(To be filled by the team)」），全 `.trellis/spec/` 搜不到「级联删除」四个字。这条要求实际写在 prd 的验收项里。结论不变（该补测试），只是出处更正一下。

### R7 [小问题] 删中间节点后的重编号没有被测试覆盖

`test_three_level_subtree_delete_leaves_no_orphans` 断言了 `positions == list(range(len(positions)))`，但它删的是**追加在末尾**的那个节点，删完天然连续。证伪验证：把 `delete_plan_node` 里那句 `_set_order`（`plan.py:210`）整个拿掉，**这条测试仍然绿**。

实现本身是对的（手工删中间节点 `n1`：`[(n1,0),(n3,1),(n6,2)]` → `[(n3,0),(n6,1)]`），但测试挡不住它被删掉。

### R8 [小问题] 重排根本没有测试，PRD 明写的验收项落空

`reorder_plan_nodes` 与 `PUT /story-lines/{line_id}/node-order` **零测试**。prd 验收项第 1 条点名「拖拽重排……重开后仍在，且顺序与层级一致」。我手工跑了 HTTP，行为是对的：

```
根层  {"parentId": null, "nodeIds": reversed}  -> 200 {"revision": 1}
子层  {"parentId": "n1", "nodeIds": reversed}  -> 200 {"revision": 2}
外线 id 混进来                                  -> 422 (拒绝)
```

同样零测试的还有：`create_story_line`、`reorder_story_lines`、`update_story_line`、`update_plan_node`、`update_text_ref`、`delete_text_ref`、以及 `_validate_point` 里「节拍不属于该章就拒绝」这条校验。12 个用例只有 5 条测试。

### R9 [小问题] 错误码：一切非重复 id 的失败都是 422 `invalid_package`

```
PATCH /plan-nodes/nope        -> 422 {"error": "invalid_package", "detail": "no such plan node"}
DELETE /story-lines/nope      -> 422 {"error": "invalid_package", "detail": "no such story line"}
跨线父子                       -> 422 {"error": "invalid_package", "detail": "parent and child must belong to the same story line"}
```

包是好的，错的是请求；`error` 码在撒谎，前端要靠它决定回滚哪一笔。契约没有钉死状态码（只钉了「409 只用于唯一性」，这一点实现是对的），所以这条是可讨论的，但至少「不存在」与「请求非法」应当和「包坏了」分开。

### R10 [小问题] `timePointId` 不校验存在性，能写进悬空 id

```
PATCH /plan-nodes/n1 {"timePointId": "does-not-exist"} -> 200；库里就存了这个字符串
```

`plan.py` 全文不碰 `time_node`（连读都没有），schema 里 `time_point_id` 也没有外键。边界规定「删时间点的清理归时间轴线」——那是**清理**；写入一个从来不存在的 id 是另一回事。要么读一下 `time_node` 校验存在（只读，不越界），要么明说这是有意为之。

### R11 [记账推后 —— 协调端 2026-08-24 已裁定] `text_ref` 缺 chapter / beat 外键

实测 `PRAGMA foreign_key_list(text_ref)` 只有 `node_id → plan_node.id` 一条；`from_chapter_id` / `to_chapter_id` / `from_beat_id` / `to_beat_id` 全裸。手工 `DELETE FROM chapter WHERE id='c1'` 无报错，当场留下 2 条悬空对应处。prd 写「本 child 只需保证外键/清理规则存在」。

schema 是 `backend-backfill` 就有的，不是本线写的。

**协调端裁定：本轮不修，记账推后，理由是本树没有任何删除章的代码路径（建章删章界面不在波 2 范围），这个外键现在保护的是一个不存在的操作；而补它要加 schema version 2 重建表，`MIGRATIONS` 是 timeline 线正在加的共享映射、被引用的 `chapter`/`beat` 又正被正文线改，三条线并行时动它冲突概率高、收益为零。触发条件写死：谁将来加「删除章 / 删除节拍」接口，必须在同一个 PR 里先补上这两组外键，不许先上接口后补约束。**协调端会把这条带条件的欠账写进本 prd 与父任务 design。

### R12 [spec 返修 —— 协调端 2026-08-24 已裁定] `database-guidelines.md:42` 要补两句

R1 的洞不是这条线发明的，是照 spec 写就会有：`database-guidelines.md:42` 只写了「一个事务里先翻负、再写最终非负值」，没写

- **(a)** 事务必须在**读兄弟列表之前**就开始（`with conn:` 进入时不 BEGIN，BEGIN 推迟到第一条 DML，于是校验用的是事务外的过期快照）；
- **(b)** 翻负的 `WHERE` 必须**精确等于**要重编号的那组 id（无差别翻负会把并发插进来的行带下水，而重编号覆盖不到它们）。

**协调端裁定：由本线实现方在返修 R1 时一并把 (a)(b) 写进 `database-guidelines.md:42`（发现方改得最准）；timeline 线与 manuscript 线的评审由协调端另行通知，本评审不管。**

---

## 三、通过的项（逐条核实，非读代码猜）

| 评审点 | 结论 | 依据 |
| --- | --- | --- |
| 事务原子性 / 异常不留负位次 | ✅ | 三种失败注入，逐次查库，见 1.1 |
| 负位次公式与 spec 同一种 | ✅ | `plan.py:59,79` 对 `database-guidelines.md:42`，逐字一致 |
| 跨线父子被拒 | ✅ | `create_plan_node` 与 `reorder_plan_nodes` 都校验；证伪：拿掉 `plan.py:159` 那两行，`test_cross_line_parent_is_rejected` 变红 |
| 三层子树级联、不留孤儿 | ✅ | 递归 CTE + 外键级联；证伪：CTE 换成 `[node_id]` → 变红 |
| `position` 同 parent 下唯一且连续 | ✅ 实现对（测试覆盖不足见 R7） | 表级 `UNIQUE(line_id,parent_id,position)` + `ux_plan_node_root_position` 部分索引都在，作用域正确 |
| `text_ref` 的 position 决定「第 N / M 处」 | ✅ | 五处不相邻对应正文重排后顺序与 position 都对；证伪：`_set_order` 不写最终值 → 变红 |
| 四种端点形态（单章/章范围/单节拍/节拍范围） | ✅ | `test_all_four_endpoint_shapes_round_trip` 逐一覆盖；证伪：`_validate_point` 丢掉 beat → 变红 |
| 响应形状只有 `{revision}`（删除加 `deleted`） | ✅ | 12 个用例逐个核对（`deleted` 内容问题见 R5） |
| 重排走 `PUT /story-lines/{line_id}/node-order` 且 body 带 `parentId` | ✅ 路由对（缺键处理见 R4） | `app.py:105` |
| 无 `expected_version`、无写入冲突 409 | ✅ | 全文无 `expected_version`；409 只出自 `_insert_unique` 的唯一性映射 —— 这是合法的唯一性校验，不是写入冲突 |
| 路径嵌套只一层 | ✅ | `/plan-nodes/{id}/text-refs`、`/story-lines/{id}/node-order`，无 `/parents/{pid}/children/{cid}` |
| 不做派生（编号 / 子树正文并集 / 子树时间区间） | ✅ | `plan.py` 全文无任何推导，只存前端给的 `position`；唯一的 `UNION` 是删除用的递归 CTE |
| 不碰 `chapter` / `beat` 写入 | ✅ | 对这两张表只有 `_validate_point` 的 SELECT |
| 不碰 `time_node` 写入 | ✅ | 全文零引用（顺带导致 R10） |
| 既有测试没被改松 | ✅ | 53 → 58，`git diff --stat backend/tests/` 只有一个新增文件 |
| 新测试可证伪 | ⚠️ 5 条里 4 条真红 | 逐条回退实现验过；`test_three_level_subtree_delete_leaves_no_orphans` 对重编号有盲点，见 R7 |

**证伪明细**（每条都是回退实现、跑测试、再 `git checkout` 还原）：

| 回退掉的实现 | 目标测试 | 结果 |
| --- | --- | --- |
| `create_plan_node` 的同线校验 | `test_cross_line_parent_is_rejected` | 🔴 红（好） |
| 递归 CTE → `[node_id]` | `test_three_level_subtree_delete_leaves_no_orphans` | 🔴 红（好） |
| 删除后的 `_set_order` 重编号 | 同上 | 🟢 **仍绿（R7）** |
| `_set_order` 不写最终顺序 | `test_five_nonadjacent_text_refs_keep_author_order` | 🔴 红（好） |
| `_validate_point` 丢掉 beat | `test_all_four_endpoint_shapes_round_trip` | 🔴 红（好） |
| `_insert_unique` 不映射 `ConflictError` | `test_http_contract_and_duplicate_id_409` | 🔴 红（好） |
| 负位次翻转整个拿掉（全套） | 全 58 条 | 🔴 1 红 57 绿（`test_five_nonadjacent...`，够用） |

---

## 四、返修清单（给实现方，按优先级）

1. **R1 + R2 + R12** —— 一起改：`BEGIN IMMEDIATE`、翻负 `WHERE` 收窄到要重编号的那组 id、重编号的 `IntegrityError` 收口，然后把 (a)(b) 两条写进 `database-guidelines.md:42`。
2. **R3 + R4** —— 12 个写端点的请求体校验（Pydantic 请求模型最省事），`node-order` 的 `parentId` 缺键要报错。
3. **R5** —— `delete_plan_node` 的 `deleted` 补上子树里的 `text_ref` id，与 `delete_story_line` 对齐。
4. **R6 + R7 + R8** —— 补测试：`delete_story_line` 级联、删中间节点后的重编号、`reorder_plan_nodes`（根层与子层各一）、以及并发那条负位次回归测试。
5. **R9 + R10** —— 错误码分层；`timePointId` 要么校验存在要么明说不校验。
6. **R11** —— 不动代码，协调端记账。

改完交回本评审（`bb-be-w2-plan-tree-review`）复审。

---

## 五、评审过程说明

- **本评审未改动任何被评审代码。** 全部证伪与并发复现都在一个临时 detached worktree 里做，每次改完立即 `git checkout` 还原（末次 `git status --porcelain backend/` 为空），worktree 用完即删。实现方的 worktree 全程未被触碰。
- 本文件是本评审唯一写下的产物。
