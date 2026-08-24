# 复审（第 2 轮）：波 2 故事计划线后端（`bb-be-w2-plan-tree`）

评审人 Claude（`bb-be-w2-plan-tree-review`）｜2026-08-24｜实现方 Pi
第 1 轮报告：[`review-w2-plan-tree.md`](./review-w2-plan-tree.md)
被复审提交：`34eaab7` → `a306061` → `a98347e`（`fix(backend): park reordered siblings by id`）

**结论：不通过，需要第 3 轮。**

**你点名要查的那处（并发负位次）修得很干净，我用比上一轮更狠的复现都打不出来。** 但 12 条里有 **2 条根本没动**（R3、R4），另有 2 条只做了一半（R8、R9）；更要紧的是**变异矩阵里 7 个变异体活着**——其中 4 个正好压在这一轮新修的东西上，也就是「实现修好了但守它的测试拿不掉」，跟正文线栽的那个跟头是同一个形状。

`ruff` / `mypy` 全绿，`62 passed`。基线 `backend-backfill` 是 53，`git diff --stat backend/tests/` 是 `168 insertions(+)`、**零删除**——既有测试一行未改，**没有被改松**。

---

## 一、修好了的（逐条亲手验，不是读代码）

### ✅ R1 并发负位次 —— 彻底修好

**原样重跑第 1 轮那个复现**（2 建 + 2 重排 × 25 轮）：

| | 第 1 轮 | 第 2 轮 |
| --- | --- | --- |
| 提交进库的负位次 | **6** | **0** |
| 未捕获的原生 `sqlite3.*` | **86** | **0** |
| 根层位次连续 | ✗ | ✓ |
| 落库行数 | 13 / 53 | **53 / 53** |

那 12 个 `RequestError`（"order must contain every sibling exactly once"）是快照过期后的**正确 4xx 拒绝**，不是失败。

**再加码**：8 线程、三张表同时打（建节点 ×2 策略、重排、删除、建对应正文、重排对应正文、建线、重排线），跑 3 轮：

```
trial 0: invariant violations=0 | orphan nodes=0 orphan refs=0 | raw sqlite3 errors=0
trial 1: invariant violations=0 | orphan nodes=0 orphan refs=0 | raw sqlite3 errors=0
trial 2: invariant violations=0 | orphan nodes=0 orphan refs=0 | raw sqlite3 errors=0
```

（不变量口径：三张表零负位次 + 每个 parent 分组位次恰为 `0..n-1` + 零孤儿。）

### ✅ `_write_package` 真的覆盖全部写函数 —— 是 12 个，不是 8 个

自述说「八个写函数」。实际是 **12 个**，`grep` 与动态记录都确认全覆盖，`plan.py` 里唯一剩下的 `open_package` 就在 `_write_package` 自己体内。

不信汇总说法，**逐个函数记录了语句序列**，看 `BEGIN IMMEDIATE` 是不是第一条、它之前有没有读：

```
function               first stmt        BEGIN IMMEDIATE first?   reads before BEGIN
create_story_line      BEGIN IMMEDIATE   YES                      []
update_story_line      BEGIN IMMEDIATE   YES                      []
reorder_story_lines    BEGIN IMMEDIATE   YES                      []
delete_story_line      BEGIN IMMEDIATE   YES                      []
create_plan_node       BEGIN IMMEDIATE   YES                      []
update_plan_node       BEGIN IMMEDIATE   YES                      []
reorder_plan_nodes     BEGIN IMMEDIATE   YES                      []
delete_plan_node       BEGIN IMMEDIATE   YES                      []
create_text_ref        BEGIN IMMEDIATE   YES                      []
update_text_ref        BEGIN IMMEDIATE   YES                      []
reorder_text_refs      BEGIN IMMEDIATE   YES                      []
delete_text_ref        BEGIN IMMEDIATE   YES                      []
```

**锁是真的 IMMEDIATE**：在 `_write_package` 块内什么都还没做时，另一个连接的写就已经被 `database is locked` 挡在外面 —— 锁是 `BEGIN IMMEDIATE` 单独拿到的，不是被后面某条 DML 顺带拿到的。

### ✅ 回滚路径（新代码）重验

`with conn:` 换成了手写 `commit()` / `rollback()`，这是新代码，重跑了第 1 轮那三种失败注入：

| 构造的失败 | 负位次 | 根层完好 | revision |
| --- | --- | --- | --- |
| `orderedIds` 里喂不存在的 id | 0 | ✓ | 不涨 |
| 重复 ULID（**停放之后**才失败） | 0 | ✓ | 不涨 |
| 停放与最终编号之间注入崩溃（重排 / 建 / 删 各一次） | 0 | ✓ | 不涨 |

### ✅ R2 / R5 / R6 / R7 / R10（存在性）

- **R2** 三轮并发共 0 个原生 `sqlite3.*` 漏出；`_write_package` 把 `IntegrityError` 收成 `RequestError`。
- **R5** `delete_plan_node` 的 `deleted` 现在带上整棵子树的 `text_ref` id 了。**但没有测试守它（见 N1/M5）。**
- **R6** 新增 `test_delete_story_line_reports_nodes_and_refs`，变异 M6 变红 ✓
- **R7** 新增 `test_delete_middle_node_reindexes_remaining_siblings`，变异 M7 变红 ✓（第 1 轮那个盲点补实了）
- **R10** `_validate_time_point` 会校验存在性了，喂 `"nope"` 是 404。**但没有测试守它（M9），且不区分 point 与 folder（见 N3）。**

### ✅ 证伪 `BEGIN IMMEDIATE` —— 三种变异都真红，且**不飘**

| 变异 | 结果 | 变红的测试 |
| --- | --- | --- |
| M1 `BEGIN IMMEDIATE` 整行删掉（= 第 1 轮的 deferred 行为） | 🔴 | `test_concurrent_insert_and_reorder_never_commit_temporary_positions` |
| M2 降级成 `BEGIN DEFERRED` | 🔴 | 同上 |
| M3 挪到读兄弟列表**之后**（`_set_order` / `_insert_at` 里读完再 BEGIN） | 🔴 4 条 | 上面那条 + 三条删除/重排测试 |

**专门查了飘不飘**：M1 状态下把那条守护测试单独跑 **25 次，25 次全红**。不是概率性守护。

---

## 二、没修的（第 1 轮报过，这一轮原样不动）

### ❌ R3 [小问题·未修] 任何缺字段的请求体仍然是 500

12 个写端点仍然是 `dict[str, Any]` + 直接下标。用 `raise_server_exceptions=False`（即真服务器行为）实测 **9 打 9 全 500**：

```
PUT  /story-lines/order  {}                  -> 500
PUT  /l1/node-order  no nodeIds              -> 500
PUT  /n1/text-refs/order no textRefIds       -> 500
POST /plan-nodes  no title                   -> 500
POST /plan-nodes  position='x'               -> 500
POST /plan-nodes  no lineId                  -> 500
POST /n1/text-refs  no from                  -> 500
POST /story-lines  no color                  -> 500
PATCH /text-refs/{id}  from={} (no chapterId) -> 500
```

三个 commit 的 body 全是空的，没有任何「本条推后」的说明。这条要么做，要么明说为什么不做。

### ❌ R4 [小问题·未修] `node-order` 缺 `parentId` 仍然静默当根层

```
PUT /story-lines/l1/node-order  {"nodeIds":[...]}   (无 parentId)
  -> 200 {"revision": 1}
  -> 根层顺序真的被改成了 ['n6','n3','n1']
```

`app.py` 那行 `data.get("parentId")` 一字未动。`parentId` 存在的全部理由就是根层没法进路径、必须在 body 里说清楚；缺键应当报错，不该猜。

---

## 三、只做了一半的

### ⚠️ R8 [小问题·半修] 重排有测试了，但那条测试分不出「重排」和「什么都不做」

新增了 `test_plan_node_reorder_handles_root_and_child_groups`。两个问题：

**(a) 它只断言位次连续，从不断言顺序真的变了。** 变异 M8——把 `reorder_plan_nodes` 改成忽略请求的 `node_ids`、按库里现有顺序重写（一个彻底的空操作重排）——**全套 62 条测试仍然全绿**。

**(b) 子分组那半是死代码。** 测试里写着

```python
children = [... if node["parentId"] == "n1"]
if len(children) > 1:
    reorder_plan_nodes(seeded, "l1", "n1", list(reversed(children)))
```

而 seed 里 `n1` 只有一个子节点 `n2`（`children of n1: ['n2']`），所以 `len(children) > 1` 恒为 False，**子分组重排一次都没跑过**。测试名字里的 "and child groups" 是空头支票。

我手工跑 HTTP 确认了实现本身是对的（根层与 `parentId:"n1"` 都真的重排），但测试挡不住它坏掉。

### ⚠️ R9 [小问题·半修] 404 修好了，但 `RequestError` 忘了注册 handler

「不存在」现在分开了，这一半是对的：

```
PATCH /plan-nodes/nope   -> 404 {"error":"not_found","detail":"no such plan node"}
DELETE /story-lines/nope -> 404 {"error":"not_found","detail":"no such story line"}
```

但这一轮**新建了 `RequestError` 类却没给它注册 exception handler**，于是它继续沿 MRO 落到 `PackageError` 上，所有请求非法仍然报「包坏了」：

```
POST 跨线父子            -> 422 {"error":"invalid_package", ...}
POST position 越界        -> 422 {"error":"invalid_package", ...}
PUT  order 带不存在的 id  -> 422 {"error":"invalid_package", ...}
POST 节拍不属于该章       -> 422 {"error":"invalid_package", ...}
POST id 不是 ULID        -> 422 {"error":"invalid_package", ...}
```

类都建好了，`app.py` 里加 3 行 handler 就完。现在这个状态是「做了一半」而不是「决定不做」。

---

## 四、这一轮的新问题

### 🔴 N1 [小问题] 变异矩阵：7 个变异体活着，其中 4 个正好压在这一轮新修的东西上

把每条路由/校验的实现体挖空，看有几条测试真的红：

| 变异 | 结果 | 说明 |
| --- | --- | --- |
| M4 停放改回第 1 轮的整组扫（`-1-position WHERE {where}`） | 🟢 活 | **不算缺口**，见下方说明 |
| **M5 `delete_plan_node` 不再报子树里的 `text_ref`** | 🟢 活 | **R5 的修复无人守**。`test_three_level_subtree_delete_leaves_no_orphans` 造的子树上一个 ref 都没挂 |
| **M8 `reorder_plan_nodes` 忽略请求顺序（空操作重排）** | 🟢 活 | R8，见上 |
| **M9 `_validate_time_point` 不再校验存在性** | 🟢 活 | **R10 的修复无人守** |
| **M10 删掉 `EntityNotFoundError` 的 handler（404 退回 422）** | 🟢 活 | **R9 的修复无人守** |
| M11 `_write_package` 不再转换 `IntegrityError` | 🟢 活 | R2 的修复无人守（有 `BEGIN IMMEDIATE` 后较难触发，优先级低） |
| **M13 `reorder_plan_nodes` 去掉跨线父级校验** | 🟢 活 | **「整棵子树同线」这条不变量只在 create 上有测试，reorder 上没有** |
| **M14 `_set_order` 去掉完整性校验（顺序不全就静默按原样）** | 🟢 活 | **「重排必须是整组兄弟的完整顺序」这条契约硬要求无人守** |
| M1 / M2 / M3 `BEGIN IMMEDIATE` 三种变异 | 🔴 死 | 见上，25/25 不飘 |
| M6 `delete_story_line` 不报 nodes+refs | 🔴 死 | |
| M7 `delete_plan_node` 去掉兄弟重编号 | 🔴 死 | |
| M12 create 去掉跨线父级校验 | 🔴 死 | |
| M15 `_validate_point` 丢掉 beat | 🔴 死 | |
| M16 重复 id 不再映射 `ConflictError` | 🔴 死 | |

**关于 M4，我不把它算作缺口**，理由要说清楚：`BEGIN IMMEDIATE` 一旦拿到写锁，事务期间没有第二个写者能插进来，所以「整组扫」在**本代码库里**已经观察不到差异了——它现在是纵深防御，不是可观测行为。spec 要求 id 精确停放主要是为了时间轴线那种同时动两个父分组的操作。写测试守一个观察不到的差异没有意义，这条我自己判了，不要求补。

**其余 7 个（尤其 M5 / M8 / M9 / M10 / M13 / M14）要补测试。** 这一轮修了六样东西，其中四样修完没人守——下一次谁动这块代码，它们会静悄悄地退回去。这正是正文线四轮才收口的形状。

### 🟡 N2 [小问题] `BEGIN IMMEDIATE` 带来一个新的 500

锁拿不到时是**裸 500**，而且先挂 5 秒：

```
另一个写者持锁 -> HTTP 500 after 5.2s   (sqlite3.OperationalError: database is locked 未捕获)
锁释放后       -> HTTP 200 {"revision": 1}
```

这是本轮新代码引入的新失败模式。触发它需要另一个写者持锁超过 5 秒（默认 `sqlite3.connect` timeout），本线的事务都很短打不到；但 `database-guidelines.md` 明说「章正文很长且保存频繁」，正文线和本线共用同一个库。`_write_package` 应当把 `sqlite3.OperationalError` 一并收口成一个明确响应，别让原生 sqlite 错误变成 500 —— 这跟你们已经接受的 R2 是同一件事的另一半。

### 🟡 N3 [小问题] `timePointId` 收 folder 的 id 也认

`_validate_time_point` 只查存在，不查 `kind`：

```
PATCH /plan-nodes/n1 {"timePointId":"sf1"}   (sf1 是 folder) -> 200，库里就存了 sf1
PATCH /plan-nodes/n1 {"timePointId":"nope"}                  -> 404
```

`types.ts:34` 写着 `kind: "point" | "folder"`，字段名是 `timePointId`、语义是「对应时间」。收一个分组的 id 是错的。一行 `if row["kind"] != "point"` 的事。

### 🟡 N4 [记账，无需动作] `storage.py` 与 spec 的合并面

自述说「没有新增 `NotFoundError`，不与正文线在 `storage.py` 冲突」。核实：

- 确实没叫 `NotFoundError`，但**新增了 `RequestError` 与 `EntityNotFoundError` 两个类**到共享的 `storage.py`。
- 今天不冲突——`bb-be-w2-manuscript-beats` 与 `bb-be-w2-timeline` 目前**都还没碰过 `storage.py`**（我逐个 diff 过）。结论成立，但成立的原因是那两条线还没动，不是因为本线没动共享文件。
- **`.trellis/spec/backend/database-guidelines.md` 第 42 行两条线都改了**（本线 1 行、timeline 线 2 行），合并时必冲突。按协调端 2026-08-24 的裁定，以时间轴线的版本为准，**本评审不判它对错**。

---

## 五、第 3 轮返修清单

按重要性：

1. **R3** —— 12 个写端点的请求体校验。9 个正常的手滑请求现在全是 500。
2. **N1 补测试** —— M5 / M8 / M9 / M10 / M13 / M14 六个变异体必须变红。特别是：
   - `reorder_plan_nodes` 的测试要**断言顺序真的变了**，不能只断言位次连续；
   - 子分组那半要真跑（seed 里 `n1` 只有一个孩子，先建第二个孩子再重排）；
   - 「重排必须带整组完整顺序，不全就拒」要有测试（M14）；
   - `reorder` 上的跨线父级校验要有测试（M13）；
   - `delete_plan_node` 的 `deleted` 要有一条子树带 ref 的用例（M5）；
   - `timePointId` 存在性校验（M9）与 404（M10）各一条。
3. **R4** —— `node-order` 缺 `parentId` 要报错。
4. **R9 收尾** —— 给 `RequestError` 注册 handler（3 行），别让「请求非法」继续报「包坏了」。
5. **N2** —— `_write_package` 收口 `sqlite3.OperationalError`。
6. **N3** —— `timePointId` 校验 `kind == 'point'`。
7. M4 不用管，理由见 N1。R11 / R12 按协调端裁定，不用管。

改完仍交回本终端复审。

---

## 六、评审过程说明

- **本评审未改动任何被评审代码。** 变异矩阵、并发复现、锁序列记录全部在一个临时 detached worktree 里做，每个变异体跑完立即 `git checkout` 还原；末次 `git status --porcelain backend/` 为空，worktree 已删除。实现方的 worktree 全程未被触碰。
- 本文件是本轮唯一写下的产物。
