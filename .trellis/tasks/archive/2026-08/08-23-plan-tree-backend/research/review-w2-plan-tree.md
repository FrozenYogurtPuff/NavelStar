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

---
---

# 第 4 轮部分 —— `e68ef2c` 复审结论（协调端叫「第 4 轮」；本仓库里这是第三份评审报告）

2026-08-24 追加。轮次编号说明见文末「轮次对照」。**长版在 [`review-w2-plan-tree-r3.md`](./review-w2-plan-tree-r3.md)**，本节是给协调端读的结论页。

## 结论：不通过。全部条目都是「小问题」，没有一条够得上「改动过多」——不必另开 `-r4` 分支

协调端交办的 7 项**全部达标**，变异存活数明显下降。但发现**一条今天就能触发的、200 OK 的静默写坏**，以及本轮新修的行为又出现了 4 个没人守的缺口，因此不放行。

`ruff` / `mypy`（18 files）全绿，`67 passed`（上轮 62）。既有测试仍未被改松。

## 交办 7 项，逐项结论

| # | 项目 | 结论 | 标记 |
| --- | --- | --- | --- |
| 1 | **R3** 缺字段请求体 | ✅ **修好**。上轮 9 打 9 全 500 → 现在 **11 打 11 全 422**（含 2 个我另加的边角：`lineIds` 非 list、body 非 JSON 对象）。新模块 `backend/plan_request_models.py`，12 个端点全换 Pydantic | 已关闭 |
| 2 | **R4** `node-order` 缺 `parentId` | ✅ **修好**，且**故事顺序确认没被动**：缺键 → 422，顺序 `['n1','n3','n6']` 前后一致；显式 `parentId:null` 的根层重排仍走得通（200，顺序变 `['n6','n3','n1']`），没误伤 | 已关闭 |
| 3 | **R8** 重排测试分不出真假 | ✅ **修好**。新测试真断言了顺序（`actual_children == [A,"n2"]`），变异 M8（空操作重排）被杀。**但你的前提要更正**：种子里没有多孩子的计划节点（`n1→n2`、`n2→n7`、`n3→n4` 全是单孩子），实现方在测试里先建了第二个孩子再重排——当前种子下唯一的做法 | 已关闭 |
| 4 | **R9** `RequestError` 没接 handler | ⚠️ **接上了，留两条尾巴**。`constraint_violated` 生效、MRO 优先级也对；但 `_validate_id`（"id must be a ULID"）与 `_validate_point`（"beat does not belong to endpoint chapter"）仍抛裸 `PackageError`，继续报「包坏了」。各改一个异常类型即可 | **小问题** |
| 5 | **变异存活数** | ✅ **明显下降**。同一组 16 个：**7 存活 → 3 存活**；你点名的 **M5 / M8 / M9 / M10 四个全部被杀**。新增 5 个针对本轮修复的变异体里 M17/M18/M19/M20 也全死。总计 21 个变异体、**7 个存活**（名单见下） | **小问题** |
| 6 | **新发现三条** | ✅ **N2 修好**：503 `write_busy` / 0.29s（上轮 500 / 5.2s），且 `busy_timeout=250` **不误伤**——8 线程 240+ 次操作 **0 次** 503。✅ **N3 修好**：folder 在四条写路径全被拒，正常时刻（`t1`）不受影响。**`storage.py` 与 spec:42 按你说的归你，本评审不判** | 已关闭 |
| 7 | **commit body** | ✅ **达标**。R11 / R12 两条推后的**理由**都写清楚了，正是上轮缺的东西。唯一瑕疵：正文嵌了字面量 `\n\n` 而非真换行，纯手滑 | 已关闭 |

**额外复验**：`_write_package` 本轮动过（`BEGIN IMMEDIATE` 前多了 `PRAGMA busy_timeout=250`），所以按你的条件重验了事务边界——12 个写函数 `BEGIN IMMEDIATE` 之前**只有那句 PRAGMA**，被读语句抢跑的函数数量 **0**，锁仍证明先于任何读取持有；8 线程压测同时确认 `negatives=0 / contiguous=True`。

## 不通过的原因

### 🔴 N5 [小问题] `PATCH /story-lines/{id}` 收显式 `null` → **200 OK 并把字符串 `"None"` 写进库**

**这是活的 bug，不是变异体。** 未改动的构建上直接可触发：

```
story_line l1 before: {'title': '主线', 'color': '#b45309'}
PATCH /story-lines/l1  {"color": null}   -> 200 {'revision': 1}
story_line l1 after :  {'title': '主线', 'color': 'None'}      ← 字面量字符串
PATCH /story-lines/l1  {"title": null}   -> 200；title 变成 'None'
```

根因：`StoryLinePatch` 把 `title`/`color` 声明成 `str | None = None`（`| None` 本意是「可缺省」），而 `update_story_line` 用 `values.append(str(data[key]))` 强转——`str(None)` 就是 `"None"`，顺利通过 `NOT NULL`。

对照组证明这不是设计意图：`POST /story-lines color=null` 拒了 422；`PATCH /plan-nodes title=null` / `body=null` 也拒了 422（`plan_node` 没做 `str()` 强转，`NOT NULL` 挡住了）。**只有 story_line 的 PATCH 会静默写坏。** 作者改个线名、前端顺手带上 `color: null`（乐观更新里很常见），线的颜色就变成字符串 `"None"`，服务端回 200 说成功了。这正是协调端说的「静默」那一类。

修法：PATCH 模型里非空字段不许收显式 `null`（或领域层拒 `None`），并去掉 `update_story_line` 的 `str()` 强转——它掩盖了类型错误。

### 🔴 N6 [小问题] PATCH 的「局部性」是本轮新引入的关键行为，三条路径**一条测试都没有**

`exclude_unset=True` 是「只改我发的字段」的唯一保障。当前行为是**对的**（逐条验过：改 title 不动 body/对应时间；改 timePointId 不动 from/to；改 title 不动 color）。**但把它拿掉，67 条测试全绿。** 三个变异体的实际后果：

| 变异 | 后果 | 测试反应 |
| --- | --- | --- |
| M22 `patch_plan_node` 去掉 `exclude_unset` | 局部 PATCH 变 422（`body NOT NULL` 挡住） | 🟢 全绿 |
| M23 `patch_text_ref` 去掉 `exclude_unset` | 局部 PATCH 变 **500**（`_validate_point(None)` → TypeError） | 🟢 全绿 |
| M24 `patch_story_line` 去掉 `exclude_unset` | **200 OK，`color` 写成字符串 `"None"`** | 🟢 全绿 |

M24 与 N5 是同一个洞的两面：一个今天就能从外部触发，一个等着下次有人碰这行代码。

### 🟡 N7 [小问题] M13 / M14 两轮未修，也未在 commit body 里说明推后

commit body 交代了 R11、R12，这两条没提，属于默默跳过。**M14 更要紧**：`_set_order` 的完整性校验是契约「**整组兄弟的完整顺序**，禁止挪到第 N 位」的**唯一执行点**，也是并发下把陈旧重排变成明确 4xx 而不是静默 no-op 的东西；换成「不匹配就按原样」，67 条全绿。**M13**：「整棵子树同线」在 `create` 上有测试（M12 被杀），在 `reorder` 上没有。

### 🟠 N8 [**待协调端裁定**] `extra="forbid"` 与契约里的「完整 node」打架

```
POST /plan-nodes  {id, lineId, parentId, position, title, body, textRefs: [], timePointId}
  -> 422 {"type":"extra_forbidden","loc":["body","textRefs"]}
同一 body 去掉 textRefs
  -> 200 {"revision": 1}
```

`types.ts:125-141` 的 `PlanNode` **就是带 `textRefs` 的**，而 `write-api-contract.md` 写「`POST /plan-nodes` 完整 node」。前端乐观更新时手上正好是这个对象。

- **A**：「完整 node」= types.ts 那个类型 → `extra="forbid"` 是 bug，服务端应忽略多余字段。
- **B**：「完整 node」= 服务端建这行所需的全部字段 → `forbid` 是对的（能挡 `parentID` 这类拼写错），但「前端只发服务端要的字段」这条**没写在契约里**，前端线只能靠撞 422 才发现。

**我不替协调端选。** 不论选哪个，建议在 `write-api-contract.md` 里写死一句，否则三条线各猜各的。
（本轮 `orca orchestration ask` 不可用——无活跃 Dispatch——故写在此处等裁定。）

### ⚪ 其余存活变异体 [小问题·低优先]

- **M21** `PlanNodeCreate.title` 改可选 → 全绿。`test_invalid_bodies_...` 里 `POST /plan-nodes` 那条先在 `position:"x"` 上失败了，没验到缺 title。补一个 case 即可。
- **M11** `_write_package` 不转换 `IntegrityError` → 全绿。有 `BEGIN IMMEDIATE` 后基本不可达，与上轮判断一致，**不要求补**。

## 21 个变异体，7 个存活

**死掉的 14 个**：M1（`BEGIN IMMEDIATE` 删掉）、M5、M6、M7、M8、M9、M10、M12、M15、M16、M17（folder）、M18（`RequestError` handler）、M19（busy 变回 500）、M20（`parentId` 变回可选）。

**活着的 7 个**：M11（低优先，不要求补）、**M13**（reorder 跨线校验）、**M14**（`_set_order` 完整性校验）、**M21**（缺 title）、**M22 / M23 / M24**（三条 PATCH 的 `exclude_unset`）。

## 下一轮返修清单

1. **N5** —— `PATCH /story-lines/{id}` 收显式 `null` 必须拒，别再 `str()` 强转。**今天就能触发的静默写坏，优先级最高。**
2. **N6** —— 三条 PATCH 路径的局部性各补一条测试（M22 / M23 / M24 必须变红）。
3. **N7** —— M14、M13 补测试；若决定推后，写进 commit body，别默默跳过。
4. **R9 收尾** —— `_validate_id` 与 `_validate_point` 改抛 `RequestError`。
5. **M21** —— 补一个「缺 title」的 case。
6. **N8** —— 等协调端裁定后再动。**M11 不要求补。**

全部是「小问题」，改完仍交回本终端（`bb-be-w2-plan-tree-review`）复审。

## 轮次对照

| 协调端叫法 | 本仓库报告 | 被评审的实现 |
| --- | --- | --- |
| 第 1 轮 | `review-w2-plan-tree.md`（本文件上半部分） | `ee266de` + `8b49f5c` 初版 |
| 第 2 轮 | `review-w2-plan-tree-r2.md` | `34eaab7` `a306061` `a98347e` 第 1 次返修 |
| 「第 4 轮」（= 本节） | `review-w2-plan-tree-r3.md` | `e68ef2c` 第 2 次返修 |

编号以**提交号**为准。本节里的「下一轮返修清单」指的是**下一次返修要做的事**，不是本轮结论。

## 评审过程说明（本轮）

- **本评审未改动任何被评审代码。** 21 个变异体、并发压测、语句序列记录全部在临时 detached worktree 里做，每个变异体跑完立即 `git checkout` 还原；末次 `git status --porcelain backend/` 为空，worktree 已删除。实现方的 worktree 全程未被触碰。

---
---

# 第 5 轮部分 —— `4f6e2ff` 复审结论（`fix(backend): reject null story-line patches`）

2026-08-24 追加。只验协调端点名的五处，未重跑全套评审。

## 结论：差一行。五处里四处半通过，**M13 仍然活着，而 commit body 声称它已被覆盖**

`ruff` / `mypy`（18 files）全绿，`70 passed`（上轮 67）。本轮只动了 `plan_request_models.py`（+8/-1）与 `test_plan.py`（+65），`plan.py`、`app.py` 未动。

| # | 项目 | 结论 | 标记 |
| --- | --- | --- | --- |
| 1 | **N5** 显式 null | ✅ **修好且可证伪** | 已关闭 |
| 2 | **N6** 三条 PATCH 的 `exclude_unset` | ✅ **达标**（一条测试三个独立断言段，M22/M23/M24 逐个被杀） | 已关闭 |
| 3 | **N7** M13 / M14 | ⚠️ **M14 修好；M13 仍活，且 commit body 声称已覆盖** | **小问题** |
| 4 | **M21** 缺 title | ✅ **补上了** | 已关闭 |
| 5 | **变异存活数** | ✅ **3 → 2**（可比的 16 组）；总 22 个存活 2 个 | — |

## 1. N5 —— 修好，亲手发过

未改动的构建，逐条实发：

```
before: {'title': '主线', 'color': '#b45309'}
PATCH {'color': None}                -> 422   row 未变
PATCH {'title': None}                -> 422   row 未变
PATCH {'title': 'ok', 'color': None} -> 422   row 未变     ← 混合请求也没有半边落库
revision after three rejected patches: 0
PATCH {'color': '#123456'}           -> 200   真正的改色仍然工作
```

**证伪**：把 `StoryLinePatch` 的 `reject_null` field_validator 拿掉 → `test_story_line_patch_rejects_explicit_null_without_writing` 变红。

一句备注（不是问题）：`plan.py:175` 的 `values.append(str(data[key]))` 强转**仍在**，所以模型层的 validator 是唯一那道闸。外部的洞已经堵死且可证伪；若日后想加一层纵深，领域层也拒 `None` 即可。

## 2. N6 —— 达标。你担心的「一条盖三条」没有发生

实现方写的是**一条测试** `test_patch_routes_preserve_omitted_fields`，里面三个独立的断言段（story-line / plan-node / text-ref 各一段）。你的顾虑是「三种后果不同（422 / 500 / 200+写坏），一条测试可能只挡住一种」——我逐个变异验了，**三个变异体各自独立被它杀掉**：

| 变异 | 结果 | 杀死它的测试 |
| --- | --- | --- |
| M22 `patch_plan_node` 去掉 `exclude_unset` | 💀 | `test_patch_routes_preserve_omitted_fields` |
| M23 `patch_text_ref` 去掉 `exclude_unset` | 💀 | 同上 |
| M24 `patch_story_line` 去掉 `exclude_unset` | 💀 | 同上 |

功能保证到位。是否拆成三个测试函数只是可读性偏好，不构成缺陷。

## 3. N7 —— M14 修好；**M13 仍然活着，而且 commit body 说它已被覆盖**

commit body 原文：

> Add reorder regression tests for cross-line parents and incomplete sibling orders, **covering M13 and M14**.

**M14 确实被杀**（`test_reorder_rejects_cross_line_parent_and_incomplete_group` 的 incomplete 段）。**M13 没有。**

原因：新测试只断言了状态码与 `error` 码，没断言 `detail`。跨线那一发用的是 `{"parentId":"n1","nodeIds":["n2"]}`——把跨线校验拿掉之后，`_set_order` 按 `line_id='l2' AND parent_id='n1'` 去查，兄弟集合为空，于是**完整性校验替它抛了同样的 422 `constraint_violated`**，测试照样绿。

实测两个构建的差别：

```
baseline（校验在）
  PUT /story-lines/l2/node-order {"parentId":"n1","nodeIds":["n2"]} -> 422 "parent does not belong to the story line"
  PUT /story-lines/l2/node-order {"parentId":"n1","nodeIds":[]}     -> 422 "parent does not belong to the story line"
  revision: 0

M13 alive（校验拿掉）
  PUT /story-lines/l2/node-order {"parentId":"n1","nodeIds":["n2"]} -> 422 "order must contain every sibling exactly one"   ← 理由错了
  PUT /story-lines/l2/node-order {"parentId":"n1","nodeIds":[]}     -> 200 {"revision": 1}                                  ← 跨线请求被当空操作接受
  revision: 1
```

**实际危害不大**：最坏是一个跨线的空重排请求拿到 200 并把 revision 加一，没有数据损坏。**但这是第三轮 M13 没被关掉，而且这一次是被声称已关掉的**——如果不跑变异，它会就这么过去。

**修法一行**：在那条测试里加 `assert "parent does not belong" in cross_line.json()["detail"]`，或者把跨线那一发改用 `"nodeIds": []`。二选一即可，M13 就死了。

（若决定推后，请按你第三轮定的规矩写进 commit body，别再写成已覆盖。）

## 4. M21 —— 补上了

`test_invalid_bodies_...` 新增了 `("post", "/plan-nodes", {"id": A, "lineId": "l1", "parentId": None, "position": 3})`（缺 title），M21 被杀。原来那条先在 `position:"x"` 上失败、验不到缺 title 的问题解决了。

## 5. 变异存活数 —— 没有回升，继续下降

**可比的 16 组：3 存活 → 2 存活。** 加上本轮为 N5 新加的 M25（拿掉 `reject_null`），总计 **22 个变异体、2 个存活**：

- **M11** `_write_package` 不转换 `IntegrityError` —— 协调端已明确**不要求补**，与前两轮判断一致。
- **M13** reorder 的跨线父级校验 —— 见上，唯一未关闭项。

新杀掉的：M14、M21、M22、M23、M24、M25。

## N8 —— 按协调端裁定 B 归档，本评审不再判

`extra="forbid"` 保留，「完整 node」指服务端建这行所需的字段；理由与条文见 `write-api-contract.md`「请求体：只带这个端点要写的字段」（`5b00666`）。前端发送前剔除嵌套集合，归前端线。commit body 也照此写了。

## 下一轮

只剩一条：**M13 的一行断言**。改完交回本终端复审。

---
---

# 最终确认 —— `e5e0a20`（`test(backend): make cross-line reorder guard falsifiable`）

2026-08-24。按协调端裁定，只跑 M13 一个变异。

## 结论：通过。可以合这条线

### 1. 实现零改动 —— 确认

```
git diff --stat 4f6e2ff..e5e0a20 -- backend/plan.py backend/app.py \
                                     backend/plan_request_models.py backend/storage.py
  (空)
git diff --stat 4f6e2ff..e5e0a20
  backend/tests/test_plan.py | 2 +-
  1 file changed, 1 insertion(+), 1 deletion(-)
```

改的是 `test_plan.py:244` 一行，采用改法 B：

```diff
-        "/story-lines/l2/node-order", json={"parentId": "n1", "nodeIds": ["n2"]}
+        "/story-lines/l2/node-order", json={"parentId": "n1", "nodeIds": []}
```

### 2. M13 变红 —— 确认

拿掉 `backend/plan.py:247-248` 的跨线父节点校验：

```
BASELINE           70 passed
M13 ALIVE          1 failed, 69 passed
                   FAILED test_plan.py::test_reorder_rejects_cross_line_parent_and_incomplete_group
RESTORED           70 passed
```

现在测试踩的正是那条唯一会返回 200 的路径：

```
校验拿掉后：PUT /story-lines/l2/node-order {"parentId":"n1","nodeIds":[]} -> 200 {"revision": 1}
```

上一轮那条用例给的是 `nodeIds: ["n2"]`，兄弟列表不完整，M14 的完整性校验先抛了同样的 `422 constraint_violated`，M13 根本没被触发。换成空列表就绕开了那层遮蔽——这正是 commit body 自己写下的诊断，与我实测一致。

### 3. commit body 纠正了上一轮的错话 —— 确认

> Correct the prior round's inaccurate coverage claim: the earlier cross-line reorder case supplied an incomplete sibling list, so M14 rejected it before M13 could be exercised. This round uses the complete empty sibling group for the foreign parent, making removal of `reorder_plan_nodes`' cross-line parent check return 200 and fail the test. The implementation is unchanged.

哪句话错了、为什么错、这一轮怎么才算真覆盖，三样都写清了。协调端裁定的第二件到位。

（`\n\n` 字面量仍有两处，协调端已明确记一笔、不为此 amend。）

## 变异体最终状态：22 个，存活 1 个

唯一存活的是 **M11**（`_write_package` 不转换 `IntegrityError`）——协调端已明确不要求补，理由是 `BEGIN IMMEDIATE` 之下这条路径在单写事务里基本不可达，与我前三轮的判断一致。

M13 关闭后，这条线上**所有被点名的评审项全部关闭**。

## 五轮评审的账

| 轮次 | 被评审提交 | 结论 |
| --- | --- | --- |
| 1 | `ee266de` `8b49f5c` | 12 条意见（含并发下负位次被提交进库） |
| 2 | `34eaab7` `a306061` `a98347e` | 并发修好；2 条未动、2 条半修、7 个变异体存活 |
| 3 | `e68ef2c` | 交办七项全达标；发现 `PATCH` 显式 null 静默写坏 |
| 4 | `4f6e2ff` | 只剩 M13；且 commit body 声称已覆盖但未覆盖 |
| 5 | `e5e0a20` | **通过** |

## 评审过程说明

- **本评审全程未改动任何被评审代码。** 本轮的 M13 变异在临时 detached worktree 里做，跑完 `git checkout` 还原（还原后 70 passed，`git status --porcelain` 为空），worktree 已删除。实现方的 worktree 全程未被触碰。

---
---

# 合并确认 —— `6da86cf`（`merge: integrate backend-backfill plan tree`）

2026-08-24。只验合并有没有弄坏东西，未重跑计划树逻辑本身。合并双亲：`e5e0a20`（计划树）+ `05faf6e`（主干）。

## 结论：通过。主干侧一个没丢，可以合

`ruff` / `mypy`（22 source files）全绿，**108 passed**。**`backend/app.py` 相对主干零删除行**，`backend/storage.py` 与主干**逐字相同**——那次方向反了的 `--ours` 没有留下任何痕迹。

## 1. 【最要紧】脱敏处理器：在，且三条线全覆盖，且可证伪

`create_app` 内注册的 app 级 `RequestValidationError` 处理器只回 `type` / `loc` / `msg`，`input` 永不外传。给三条线各发校验失败请求，body 里塞进一句正文：

```
正文线  PUT   /chapters/{id}/text          -> 422  正文泄漏=False  含 input 键=False  OK
正文线  PATCH /beats/{beat_id}             -> 422  正文泄漏=False  含 input 键=False  OK
时间轴  PATCH /time-nodes/{id}             -> 422  正文泄漏=False  含 input 键=False  OK
计划树  POST  /plan-nodes                  -> 422  正文泄漏=False  含 input 键=False  OK
计划树  PATCH /story-lines/{id}            -> 422  正文泄漏=False  含 input 键=False  OK
计划树  POST  /plan-nodes/{id}/text-refs   -> 422  正文泄漏=False  含 input 键=False  OK
泄漏的路由数: 0
```

响应长这样，只有结构字段：

```json
{"error":"invalid_request","detail":[{"type":"extra_forbidden","loc":["body","bogus"],"msg":"Extra inputs are not permitted"}]}
```

**证伪**：把处理器整段拿掉——

```
4 failed, 104 passed
  FAILED test_no_content_leaks.py::test_manuscript_request_validation_does_not_echo_author_content
  FAILED test_no_content_leaks.py::test_request_validation_does_not_echo_author_content
  FAILED test_timeline_writes.py::test_patch_updates_fields_without_moving_node
  FAILED test_timeline_writes.py::test_location_requires_explicit_parent_id
```

同时**六条路由全部开始回吐正文**（泄漏的路由数：0 → 6）。这条守卫是真的，不是摆设。

## 2. 共享设施确实是复用，不是各自一份

| | 结论 |
| --- | --- |
| `selected_package()` | 全仓**唯一一处定义**（`app.py:112`），计划树的 12 条路由都走它 |
| `StrictRequest` | 唯一一处 `extra="forbid"`（`app_requests.py:9`）。`plan_request_models.py` 已改成 `from .app_requests import StrictRequest`，原先自己那份 `RequestBody` 已删 |
| 错误码词表 | 计划树的异常改名成 `DuplicatePlanIdError` / `PlanConstraintError`，挂进主干共用的处理器：`duplicate_id` / `not_found` / `constraint_violated` / `write_busy` / `invalid_request` / `invalid_package`。时间轴的 `TimeNodeConstraintError` 与计划树的 `PlanConstraintError` 共用同一个 `constraint_violated` 处理器 |

## 3. `storage.py` 只有一个 `NotFoundError`

```
class BackendError / PackageError / PackageNotFoundError / NotFoundError / FutureSchemaError
```

计划树自己那两个（`RequestError` / `EntityNotFoundError`）已从 `storage.py` 撤走，改成 `plan.py` 内的领域异常。全仓 `grep` 无第二份定义。`storage.py` 与主干逐字相同。

## 4. `database-guidelines.md` 是时间轴那一版

`git diff backend-backfill..HEAD -- .trellis/spec/backend/database-guidelines.md` **为空**——与主干逐字相同，计划树自己那版没有活下来。第 42 行含 (a)(b) 两条与「为什么整组翻负不行」的理由，还带着时间轴实测的证据（六线程压测下 25/46/25 个未捕获 `IntegrityError`）。

## 5. 测试：90 → 108，主干侧一条没少

逐个比对测试函数名（跨全部测试文件）：

- **主干有、合并后没了的：0 条。** 无删除、无改名。
- 新增 18 条，**全部在 `test_plan.py`**。
- 全仓无 `skip` / `xfail`（除 `conftest.py` 里既有的「types.ts 不在此 checkout」那条）。
- 唯一被碰的主干测试文件是 `test_no_content_leaks.py`，改动就是第 6 项那条精度修正，**且它仍在上面的证伪里变红**。

## 6. 顺手那两条：都做了

- **缺 `package` 返回 400**：`test_missing_package_path_is_a_clear_400` 已加，断言 400 + `"package path is required"`。
- **两条脱敏断言统一成精确的 `'"input"'`**：`test_no_content_leaks.py:61` 与 `:78` 都是 `assert '"input"' not in response.text`。

  这条值得说明**为什么它不是「改松」**：干净响应里就含 `"msg":"Extra inputs are not permitted"`，裸的 `"input" not in text` 会被 `inputs` 一词误伤成假阳性。改成带引号的 JSON 键才是真正在测「不回吐 `input` 字段」，且证伪时它照样变红。

## 7. 合并后重跑变异矩阵：无一复活

22 个变异体（锚点已按合并后的新名字更新：`PlanConstraintError` / `DuplicatePlanIdError` / `NotFoundError` / `StrictRequest`），**存活 1 个**：

- **M11**（`_write_package` 不转换 `IntegrityError`）—— 协调端已明确不要求补。

与合并前完全一致。**M13 合并后仍然被杀**（`1 failed`），没有因为合并回退。

## 8. 越界：一处，纯装饰性

`git diff --name-only backend-backfill...HEAD` 只有计划树自己的文件，**外加一个**：

```
.trellis/tasks/08-23-work-package-and-read/research/review-w1-foundation-audit.md | 2 +-
```

查清楚了：这个文件在计划树侧的任何提交里**都不存在**（`e5e0a20` / `4f6e2ff` / `ee266de` 上都没有），只存在于主干侧；而合并后的版本与**两个双亲都不同**——也就是说这一行改动是在解冲突时手改进去的（evil merge），默认的 `git log <file>` 看不见它。

改的内容是第 1 行**行尾两个空格被去掉**（markdown 的硬换行）：

```diff
-评审对象：`7974db2`（当前工作树包含其后续响应模型与前端交叉评审合并结果）␣␣
+评审对象：`7974db2`（当前工作树包含其后续响应模型与前端交叉评审合并结果）
```

大概率是跑 `git diff --check` 清行尾空白时顺手带上的。内容零损失、无代码影响，但它动的是**另一个 task（`08-23-work-package-and-read`）的评审文档**。据实记一笔，是否要求还原由协调端定。

**另外澄清一个看起来像丢东西、其实不是的**：`.trellis/tasks/08-23-backend-backfill/implement.md` 相对主干**尖端**少 19 行。查过了——那 19 行来自 `ea4062c`，是主干在这次合并的 merge-base（`05faf6e`）**之后**才提交的 docs commit。合并没有丢它，只是没包含它。

## 评审过程说明

- **本评审全程未改动任何被评审代码。** 脱敏证伪与 22 个变异体都在临时 detached worktree 里做，每次跑完 `git checkout` 还原（还原后 108 passed，`git status --porcelain` 为空），worktree 已删除。
