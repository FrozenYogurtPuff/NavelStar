# 复审（第 3 轮）：波 2 故事计划线后端（`bb-be-w2-plan-tree`）

评审人 Claude（`bb-be-w2-plan-tree-review`）｜2026-08-24｜实现方 Pi
前两轮：[第 1 轮](./review-w2-plan-tree.md)｜[第 2 轮](./review-w2-plan-tree-r2.md)
被复审提交：`e68ef2c`（`fix(backend): close plan-tree review gaps`）

**结论：不通过。** 你交办的 7 项**全部达标**，变异存活数也明显下降（同一组 16 个：7 → 3，你点名的 M5/M8/M9/M10 四个全被杀掉）。但发现**一条 200 OK 的静默写坏**，以及本轮新修的东西又出现了 4 个没人守的缺口——这一条我不能放过去。

`ruff` / `mypy`（18 files）全绿，`67 passed`（上轮 62，新增 5 条）。既有测试仍未被改松。

---

## 一、你交办的 7 项，逐项结论

### ✅ 1. R3 —— 修好了。上轮 9 打 9 全 500，现在 11 打 11 全 422

原样重跑上轮那九个，另加两个我自己加的边角：

```
PUT  /story-lines/order  {}                  -> 422   (上轮 500)
PUT  /l1/node-order  no nodeIds              -> 422   (上轮 500)
PUT  /n1/text-refs/order no textRefIds       -> 422   (上轮 500)
POST /plan-nodes  no title                   -> 422   (上轮 500)
POST /plan-nodes  position='x'               -> 422   (上轮 500)
POST /plan-nodes  no lineId                  -> 422   (上轮 500)
POST /n1/text-refs  no from                  -> 422   (上轮 500)
POST /story-lines  no color                  -> 422   (上轮 500)
PATCH /text-refs/{id}  from={} 无 chapterId   -> 422   (上轮 500)
PUT  /story-lines/order  lineIds 不是 list     -> 422   (新加)
POST /plan-nodes  body 根本不是 JSON 对象       -> 422   (新加)
```

新模块 `backend/plan_request_models.py`，12 个端点全部换成 Pydantic 模型。

### ✅ 2. R4 —— 修好了，而且**确认了故事顺序没被动**

`PlanNodeOrder.parentId: str | None` 无默认值 = 必填。实测：

```
PUT /story-lines/l1/node-order {"nodeIds":[...]}   (无 parentId)
  -> 422
  -> 顺序 before ['n1','n3','n6'] / after ['n1','n3','n6']  ——  未变 ✓
PUT 同上但显式 {"parentId": null, ...}
  -> 200，顺序变成 ['n6','n3','n1'] ——  根层重排仍然走得通 ✓
```

上轮是 200 且顺序真的被改了。这一轮既拒了，又没有误伤显式 `null` 的根层重排。

### ✅ 3. R8 —— 修好了。但**你的前提要更正**

新测试 `test_plan_node_reorder_persists_root_and_multi_child_order` 真的断言了顺序（`actual_children == [A, "n2"]`），不再是只断言连续。变异 M8（重排改成空操作）**被杀掉**。

**更正**：你要求「确认用了种子里那部真书的多孩子节点」——**种子里没有这样的节点**。seed 的计划树是 `n1→n2`、`n2→n7`、`n3→n4`、`n6` 独立，`l2` 是 `n5`/`n8`，**每个节点最多一个孩子**。所以实现方在测试里先 `create_plan_node` 建了第二个孩子再重排，是当前种子下唯一的做法，且隔离性更好。这条算达标。

（若希望以后有真实的多孩子样本，那是种子的事，不是本线的事。）

### ✅ 4. R9 —— 接上了，但**留了两条小尾巴**

`RequestError` handler 注册了，MRO 优先级也对：

```
PATCH /plan-nodes/nope        -> 404 {"error":"not_found"}
POST  跨线父子                 -> 422 {"error":"constraint_violated"}
POST  position 越界            -> 422 {"error":"constraint_violated"}
PUT   order 带不存在的 id       -> 422 {"error":"constraint_violated"}
```

**但还有两条路径继续报「包坏了」**，因为它们抛的仍是裸 `PackageError` 而不是 `RequestError`：

```
POST id 不是 ULID              -> 422 {"error":"invalid_package", "detail":"id must be a ULID"}
POST 节拍不属于该章             -> 422 {"error":"invalid_package", "detail":"beat does not belong to endpoint chapter"}
```

两处都是**请求错**不是**包错**。`plan.py` 里 `_validate_id` 与 `_validate_point` 各改一个异常类型即可。

### ✅ 5. 变异矩阵 —— 存活数明显下降，你点名的四个全死

**同一组 16 个变异体（与上轮可比）：存活 7 → 存活 3。**

| 上轮存活的 | 本轮 |
| --- | --- |
| M5 `delete_plan_node` 不报子树 `text_ref` | 💀 被 `test_delete_plan_node_reports_descendant_text_refs` 杀掉 |
| M8 `reorder_plan_nodes` 空操作 | 💀 被 `test_plan_node_reorder_persists_root_and_multi_child_order` 杀掉 |
| M9 `_validate_time_point` 不校验存在 | 💀 被 `test_folder_cannot_be_used_as_time_point` 杀掉 |
| M10 删掉 404 handler | 💀 被 `test_domain_errors_use_honest_codes` 杀掉 |
| M11 不转换 `IntegrityError` | 🟢 仍活（有 `BEGIN IMMEDIATE` 后基本不可达，我上轮就说了优先级低） |
| **M13 `reorder` 去掉跨线父级校验** | 🟢 **仍活，两轮未修未提** |
| **M14 `_set_order` 去掉完整性校验** | 🟢 **仍活，两轮未修未提** |

本轮针对新修复加的 5 个变异体：M17（folder 校验）、M18（`RequestError` handler）、M19（busy 变回裸 500）、M20（`parentId` 变回可选）**全部被杀** ✓；M21（`PlanNodeCreate.title` 变可选）仍活。

**总计 21 个变异体，7 个存活。** 完整名单见第三节。

### ✅ 6a. N2 —— 修好了，而且没有误伤

```
另一个写者持锁 -> HTTP 503 {"error":"write_busy"} after 0.29s
              (上轮：500 "Internal Server Error" after 5.2s)
锁释放后       -> 200
```

`PRAGMA busy_timeout=250` 只有 250ms，我专门查了会不会把**正常并发**打成 503：

```
2 writers × 25   ok=49   503-busy=0 (0%)   stale-order=1    negatives=0 contiguous=True
8 writers × 30   ok=216  503-busy=0 (0%)   stale-order=24   negatives=0 contiguous=True
```

**0%**。250ms 对本线这种短事务绰绰有余，没有把正常写打成失败。

### ✅ 6b. N3 —— 修好了，四条写路径全拒

`types.ts:24-27` 原文：「A `folder` is a stretch of time, not a moment, so it can never be chosen as a 对应时间.」实测：

```
PATCH node timePointId='sf1' (folder) -> 422 constraint_violated "folders cannot be used as time points"
POST  node timePointId='sf2' (folder) -> 422
POST  ref  timePointId='sf3' (folder) -> 422
PATCH ref  timePointId='sf4' (folder) -> 422
PATCH node timePointId='t1'  (point)  -> 200   ← 正常时刻没被误伤
PATCH node timePointId='nope'         -> 404
```

### ✅ 6c. `storage.py` 与 spec:42 —— 按你说的，归你，本评审不判。

### ✅ 7. commit body —— 这轮写了，而且把推后的理由写清楚了

> R11 chapter/beat foreign keys remains deferred by coordination decision because this child has no chapter/beat deletion path and the shared schema migration is owned by the coordinating lines. R12 database-guidelines.md remains untouched because the coordinator reassigned that shared spec merge to the timeline implementation.

哪条推后、为什么，两条都交代了。这正是上轮缺的东西。

（唯一瑕疵：正文里嵌了字面量 `\n\n` 而不是真换行，纯手滑，不算问题。）

### 事务边界复验（因为 `_write_package` 本轮动过）

你说并发那处不用重跑「除非这一轮碰到了事务边界」。**碰到了**——`_write_package` 现在在 `BEGIN IMMEDIATE` 前多了一句 `PRAGMA busy_timeout=250`，并把 `OperationalError` 包了起来。所以重验了：

```
12 个写函数，BEGIN IMMEDIATE 之前的语句：全部是 ['PRAGMA busy_timeout=250']
被读语句抢在 BEGIN IMMEDIATE 之前的函数数量：0
块内什么都没做时，第二个写者 -> shut out: database is locked
```

PRAGMA 不读可变数据，边界完好。上面 8 线程那轮也顺带确认了 `negatives=0 / contiguous=True`。

---

## 二、不通过的原因

### 🔴 N5 [小问题] `PATCH /story-lines/{id}` 收显式 `null`，**200 OK 并把字符串 `"None"` 写进库**

**这是活的 bug，不是变异体。** 未改动的构建上实测：

```
story_line l1 before: {'title': '主线', 'color': '#b45309'}
PATCH /story-lines/l1  {"color": null}   -> 200 {'revision': 1}
story_line l1 after :  {'title': '主线', 'color': 'None'}      ← 字面量字符串 "None"

PATCH /story-lines/l1  {"title": null}   -> 200；title 变成 'None'
```

根因：`StoryLinePatch` 把 `title` / `color` 声明成 `str | None = None`（`| None` 本意是「字段可缺省」），而 `update_story_line` 用 `values.append(str(data[key]))` 强转——`str(None)` 就是 `"None"`，顺利通过 `NOT NULL`。

对照组说明这不是设计意图：

```
POST  /story-lines   color=null  -> 422  (创建路径拒了)
PATCH /plan-nodes/n1 title=null  -> 422  (plan_node 没有 str() 强转，NOT NULL 挡住了)
PATCH /plan-nodes/n1 body=null   -> 422
```

**只有 story_line 的 PATCH 会静默写坏**，因为只有它做了 `str()` 强转。作者改个线名，前端顺手把 `color: null` 一起发出去（乐观更新里很常见），线的颜色就变成字符串 `"None"`，而且服务端回 200 说成功了。这正是你说的「静默」那一类。

修法：PATCH 模型里非空字段不许收显式 `null`（或在领域层拒 `None`），并去掉 `update_story_line` 的 `str()` 强转——它掩盖了类型错误。

### 🔴 N6 [小问题] PATCH 的「局部性」是本轮新引入的关键行为，**三条路径一条测试都没有**

`exclude_unset=True` 是「只改我发的字段」的唯一保障。现在的行为是对的（我逐条验过：改 title 不动 body/对应时间；改 timePointId 不动 from/to；改 title 不动 color）。**但把它拿掉，67 条测试全绿。**

三个变异体的实际后果，我逐个跑出来了：

| 变异 | 后果 | 测试反应 |
| --- | --- | --- |
| M22 `patch_plan_node` 去掉 `exclude_unset` | 局部 PATCH 变成 422（`body NOT NULL` 挡住了） | 🟢 全绿 |
| M23 `patch_text_ref` 去掉 `exclude_unset` | 局部 PATCH 变成 **500**（`_validate_point(None)` → TypeError） | 🟢 全绿 |
| M24 `patch_story_line` 去掉 `exclude_unset` | **200 OK，`color` 被写成字符串 `"None"`** | 🟢 全绿 |

M24 和 N5 是同一个洞的两面：一个今天就能从外部触发，一个等着下次有人碰这行代码。

### 🟡 N7 [小问题] M13 / M14 两轮未修，也未在 commit body 里说明推后

commit body 交代了 R11、R12，但这两条没提，属于默默跳过。

- **M14 更要紧**：`_set_order` 的完整性校验（`set(existing) != set(ordered_ids)` 就拒）是契约里「**整组兄弟的完整顺序**，禁止挪到第 N 位」的**唯一执行点**，也是并发下把陈旧重排变成明确 4xx 而不是静默 no-op 的东西。把它换成「不匹配就按原样」，67 条全绿。
- **M13**：「整棵子树同线」这条不变量在 `create_plan_node` 上有测试（M12 被杀），在 `reorder_plan_nodes` 上没有。

### 🟡 N8 [需你裁定，不是缺陷判定] `extra="forbid"` 与契约里的「完整 node」

新模型全部设了 `extra="forbid"`。实测：

```
POST /plan-nodes  {id, lineId, parentId, position, title, body, textRefs: [], timePointId}
  -> 422 {"type":"extra_forbidden","loc":["body","textRefs"]}
去掉 textRefs 的同一个 body
  -> 200 {"revision": 1}
```

而 `types.ts:125-141` 的 `PlanNode` **就是带 `textRefs: TextRef[]` 的**，`write-api-contract.md` 写的是「`POST /plan-nodes` 完整 node（含 lineId/parentId/position）」。前端乐观更新时手上正好是一个刚建好的 `PlanNode`（`textRefs` 为空数组），直接发出去会吃 422。

两种读法都能自圆其说，**我不替你选**：

- **A**：「完整 node」= `types.ts` 那个类型 → `extra="forbid"` 是 bug，服务端应忽略多余字段。
- **B**：「完整 node」= 服务端建这行所需的全部字段 → `extra="forbid"` 是对的（能挡 `parentID` 这种拼写错），但「前端只发服务端要的字段」这条要求**现在没写在契约里**，前端线只能靠撞 422 才发现。

不论选哪个，建议在 `write-api-contract.md` 里写死一句。

### ⚪ 其余存活变异体（低优先）

- **M21** `PlanNodeCreate.title` 改成可选 → 全绿。`test_invalid_bodies_...` 里 `POST /plan-nodes` 那条用的是 `position:"x"`，先在 position 上失败了，没验到缺 title。补一个 case 即可。
- **M11** `_write_package` 不转换 `IntegrityError` → 全绿。有 `BEGIN IMMEDIATE` 之后基本不可达，与上轮判断一致，不要求补。

---

## 三、变异矩阵全表（21 个）

| 变异 | 结果 | 杀死它的测试 |
| --- | --- | --- |
| M1 `BEGIN IMMEDIATE` 删掉 | 💀 | `test_concurrent_...` + `test_write_lock_timeout_...` |
| M5 `delete_plan_node` 不报子树 ref | 💀 | `test_delete_plan_node_reports_descendant_text_refs` |
| M6 `delete_story_line` 不报 nodes+refs | 💀 | `test_delete_story_line_reports_nodes_and_refs` |
| M7 `delete_plan_node` 去掉兄弟重编号 | 💀 | `test_delete_middle_node_reindexes_remaining_siblings` |
| M8 `reorder_plan_nodes` 空操作 | 💀 | `test_plan_node_reorder_persists_root_and_multi_child_order` |
| M9 `_validate_time_point` 不校验存在 | 💀 | `test_folder_cannot_be_used_as_time_point` |
| M10 删掉 404 handler | 💀 | `test_domain_errors_use_honest_codes` |
| M12 `create` 去掉跨线父级校验 | 💀 | `test_cross_line_parent_is_rejected` |
| M15 `_validate_point` 丢掉 beat | 💀 | `test_all_four_endpoint_shapes_round_trip` |
| M16 重复 id 不映射 `ConflictError` | 💀 | `test_http_contract_and_duplicate_id_409` |
| M17 folder 又能当时刻 | 💀 | `test_folder_cannot_be_used_as_time_point` |
| M18 删掉 `RequestError` handler | 💀 | `test_domain_errors_use_honest_codes` |
| M19 锁忙又变回裸 500 | 💀 | `test_write_lock_timeout_is_fast_typed_response` |
| M20 `parentId` 变回可选 | 💀 | `test_invalid_bodies_are_422_and_node_order_requires_parent_id` |
| **M11** 不转换 `IntegrityError` | 🟢 | — （低优先） |
| **M13** `reorder` 去掉跨线父级校验 | 🟢 | — |
| **M14** `_set_order` 去掉完整性校验 | 🟢 | — |
| **M21** `PlanNodeCreate.title` 可选 | 🟢 | — |
| **M22** `patch_plan_node` 去掉 `exclude_unset` | 🟢 | — |
| **M23** `patch_text_ref` 去掉 `exclude_unset` | 🟢 | — |
| **M24** `patch_story_line` 去掉 `exclude_unset` | 🟢 | — |

---

## 四、第 4 轮清单

1. **N5** —— `PATCH /story-lines/{id}` 收显式 `null` 必须拒，别再 `str()` 强转。**这是今天就能触发的静默写坏，优先级最高。**
2. **N6** —— 三条 PATCH 路径的局部性各补一条测试（M22 / M23 / M24 必须变红）。
3. **N7** —— M14（重排完整性校验）与 M13（reorder 上的跨线校验）补测试；若决定推后，写进 commit body，别默默跳过。
4. **R9 收尾** —— `_validate_id` 与 `_validate_point` 改抛 `RequestError`，别再报 `invalid_package`。
5. **M21** —— `test_invalid_bodies_...` 补一个「缺 title」的 case。
6. **N8** —— 等协调端裁定后再动。M11 不要求补。

改完仍交回本终端复审。

---

## 五、评审过程说明

- **本评审未改动任何被评审代码。** 21 个变异体、并发压测、语句序列记录全部在临时 detached worktree 里做，每个变异体跑完立即 `git checkout` 还原；末次 `git status --porcelain backend/` 为空，worktree 已删除。实现方的 worktree 全程未被触碰。
- 本文件是本轮唯一写下的产物。
- 本轮 `orca orchestration ask` / `worker_done` 均不可用（dispatch 已 settle），N8 的裁定请求写在本文件与交接回复里。
