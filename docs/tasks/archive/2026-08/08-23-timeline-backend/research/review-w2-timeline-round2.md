# 复审：波 2 时间轴线后端（`bb-be-w2-timeline`，第 2 轮）

评审人 Claude（`bb-be-w2-timeline-review`）｜2026-08-24｜实现方 Pi
被评审范围：返修提交 `7d028ba`（在第 1 轮 `32603aa` 之上，`app.py` +64/−?、`timeline.py` +70/−?、`test_timeline_writes.py` +141、`test_no_content_leaks.py` +26/−4、`database-guidelines.md` 改写 2 行）
第 1 轮报告：[`review-w2-timeline.md`](./review-w2-timeline.md)

**结论：代码通过，测试面还差 3 条 P1。返修范围 = 3~4 个测试函数，不需要改一行实现。**

> 协调端交待「没意见就说通过」。我对**实现**确实没有意见了——9 条 + 你追加的三件全部落地，行为逐条验过没有正确性缺陷。但有一条不是覆盖率问题而是**测试本身在撒谎**：`test_patch_updates_fields_without_moving_node` 声称守着契约硬要求 1，实测它守不住——我把 `PATCH` 改成真能搬动节点，65 条全绿。这条我不能签「通过」。
> 若你判定「先合，测试紧接着补」，那是 owner 的取舍，我把它记成**已接受的欠账**而不是缺陷——但我自己的判断是再走一小轮，成本是 4 个测试函数。

三条验证命令全绿：`ruff check backend` / `mypy backend`（16 files）/ `python3 -m pytest backend/tests` = **65 passed**。

---

## 一、复审 7 项逐条结论

### 1｜变异矩阵重跑 —— ✅ **13 存活 → 7 存活**（变异体 32 → 40）

上一轮 13 个存活的，这一轮 **7 个被杀、6 个仍存活**；另加 8 个针对本轮改动的新变异体，**全部被杀**。

| 上一轮存活的变异体 | 本轮 |
| --- | --- |
| **挖空 `update_time_node()`（整条 PATCH 路由）** | 🔴 **KILLED**（1 failed） |
| `_validate_parent` 变 no-op | 🔴 KILLED |
| **`BEGIN IMMEDIATE` 拿掉** | 🔴 **KILLED** |
| **重复 id 校验删掉** | 🔴 **KILLED** |
| `dissolve` 的孩子拼在队尾 | 🔴 KILLED |
| `delete` 后幸存兄弟不重编号 | 🔴 KILLED |
| ULID 格式校验删掉 | 🟢 存活 |
| `kind` 校验删掉 | 🟢 存活 |
| `relocate` 不能移进自己子树的校验删掉 | 🟢 存活 |
| `relocate` 兄弟 id 去重校验删掉 | 🟢 存活（**等价变异，见 §三**） |
| `relocate` 跨父后源分组不补齐 | 🟢 存活 |
| `dissolve` 的「只有文件夹能解散」校验删掉 | 🟢 存活 |
| `PATCH` 模型加上 `parentId` | 🟢 存活 |

本轮新增的 8 个变异体（全部 🔴 KILLED）：`RequestValidationError` 处理器整个删掉 / 处理器保留 `input` 字段 / `extra="forbid"` 取消 / `TimeNodeLocation.parentId` 加回默认值 / `TimeNodeNotFoundError` 处理器删掉 / `TimeNodeConstraintError` 处理器删掉 / `DuplicateTimeNodeError` 处理器删掉 / `_node` 不再抛 NotFound。

加上第 1 轮已 killed 的 19 个逐个复跑，**无一回归**（`_park` / `_write_order` / 子树 CTE / 注册循环 / 完整组校验 / `dissolve` 不改 parent / `dissolve` 顺带清引用 / 级联不跑 / `cards` 字段 / `cleared` / 影响面造假 / `revision` 不涨，全部仍红）。

**总计 40 个变异体，33 killed，7 存活。**

### 2｜`IntegrityError` 收窄 —— ✅ 通过，且**兜底整个拿掉了**

`app.py` 里那个 `sqlite3.IntegrityError → 409 constraint_violation` 的全局处理器**已完全删除**（全 `backend/*.py` 搜不到 `IntegrityError`，只剩测试文件里的 `pytest.raises`）。取而代之的是三个精确的领域异常处理器。

**亲手验它不再遮蔽**：把 `create_time_node` 里那两行重复 id 校验摘掉——

- 上一轮：`test_http_contract_and_duplicate_id` **仍然绿**（兜底把 PRIMARY KEY 冲突变成 409，测试只看状态码）
- 本轮：🔴 **变红**。测试现在断言 `duplicate.json()["error"] == "duplicate_id"`，而摘掉校验后落到的是裸 `IntegrityError`。

**收窄有没有留下可达的 500？没有。** 三组证据：

1. **随机流量 fuzz**：6 条路由按权重随机打 2500 次 × 3 个种子 = **7500 个请求**，状态码只有 `{200, 422}`，**0 个 5xx**；跑完查库负位次 0、分组全连续、悬空父指针 0。
2. **对抗性构造**：重复位次插入、`parentId` 指向自己、移进自己、`position=10^6`、空 `orderedSiblingIds`、连续两次解散——全部是干净的 404/422，无一 500。
3. **并发**（见第 6 项）：200 轮竞态，裸异常 0。

唯一能造出裸 `IntegrityError`（→500）的路径是**把领域校验摘掉**（如 `kind` 校验删掉 → `CHECK constraint failed: kind IN ('point','folder')`）。也就是说：领域校验现在是把它挡在 500 之外的**唯一**东西——这正是我上一轮要的形状（500 是报警，不再伪装成业务拒绝），但也意味着那几条校验**必须有测试**（见 §二 P3）。

### 3｜`location` 缺 `parentId` —— ✅ 通过

`TimeNodeLocation.parentId: str | None`（无默认值）。亲手发请求：

```
t1 before: {'id':'t1','parent_id':'sf2','position':0}
PUT /time-nodes/t1/location {"orderedSiblingIds":["sf1","sf2","sf4","t1"]}     ← 无 parentId 键
  -> 422 {"error":"invalid_request","detail":[{"type":"missing","loc":["body","parentId"],"msg":"Field required"}]}
t1 after : {'id':'t1','parent_id':'sf2','position':0}      ← 没被搬动 ✅

PUT /time-nodes/t1/location {"parentId":null,"orderedSiblingIds":[...]}        ← 显式 null 仍合法
  -> 200 {"revision":1}     t1 -> parent_id=None, position=3 ✅
```

「缺键」与「显式 `null`」现在区分开了，上一轮那个静默搬家没了。变异「`parentId` 加回默认值」→ 🔴 KILLED。

### 4｜请求错误脱敏 —— ✅ 通过

处理器只透传 `type` / `loc` / `msg`，`input` 被剥掉，形状统一成 `{"error":"invalid_request","detail":[…]}`。

**我没有只信那一条测试，而是找了 17 种能让 pydantic 报错的形状，逐个看响应里有没有提交上去的值**：

| 构造 | 泄漏作者内容 | 有 `"input"` 键 |
| --- | --- | --- |
| 少 `title`，`description` 是作者内容 | ❌ | ❌ |
| `title` 是作者内容、`description` 类型错 | ❌ | ❌ |
| 多余字段承载作者内容 | ❌ | ❌ |
| 畸形 JSON 承载作者内容 | ❌ | ❌ |
| `orderedSiblingIds` 是作者内容字符串 / 嵌套列表 | ❌ | ❌ |
| `id` 是 int / 是含作者内容的 dict | ❌ | ❌ |
| `title` 是列表、`position` 是字符串 / 浮点 / 超大整数 | ❌ | ❌ |
| 整个 body 是列表 / 是作者内容字符串 | ❌ | ❌ |
| `parentId` 是 dict | ❌ | ❌ |

**证伪**：处理器整个删掉 → 🔴 KILLED（3 failed）；只把 `input` 字段加回去 → 🔴 KILLED。两个梯度都变红，测试有牙。

> 一条**测试写法**上的提醒（不影响本轮结论）：新测试断言 `"input" not in response.text`。这条靠不住——`extra_forbidden` 的 `msg` 原文是 “Extra inputs are not permitted”，本身就含 `input` 这个子串。当前 payload 触发的是 `missing`（msg 为 “Field required”）所以碰巧过。要断得准就断 `"\"input\"" not in response.text` 或直接断 `set(detail[0]) == {"type","loc","msg"}`。

### 5｜`database-guidelines.md` 改写 —— ✅ 通过，三件都在

读了改写后的 `## Transactions and sibling reordering` 整节，你要的三件逐条核对：

| 要求 | 在不在 | 原文 |
| --- | --- | --- |
| **(a)** 显式 `BEGIN IMMEDIATE` 要在**读兄弟之前** | ✅ 在，且写了**为什么** | “execute `BEGIN IMMEDIATE` **before reading the sibling group**; Python's `with conn:` controls commit/rollback at exit but does not begin a transaction on entry. Taking the write lock before the read prevents validation against a sibling snapshot that can become stale before the first DML.” |
| **(b)** 停放范围**精确等于**要重编号的那组 id | ✅ 在 | “park exactly the request's affected row ids, one row at a time… The parking `WHERE` must identify only those ids that the operation will re-number.” |
| **「为什么整组翻负不行」的理由** | ✅ 在，且给了两条理由 + 实测数字 | “a concurrent insert not present in the request's validated order can otherwise be swept into the negative range and committed there, and cross-parent moves need to park the precise union of source and target rows. Six-thread create/move/dissolve/delete stress tests exposed 25/46/25 uncaught `IntegrityError`s when the precise-id parking was replaced by whole-group negative flipping.” |

「One way, used everywhere」的口径保住了，`position = -1 - position` 从「唯一写法」改成了被点名**禁止**的做法（“Do not flip an entire sibling group with `position = -1 - position`”）。波 3 与 `08-15` 照着做不会再踩同一个坑。

唯一可挑的是 `-1_000_000 - index` 前面挂了 “for example”，读起来像是可选的；但真正的约束（不相交区间 + `WHERE` 只含要重编号的 id）是硬写的，具体常数本就不该钉死。**不必再改。**

### 6｜正文线那个跟头 —— ✅ 时间轴**没有**踩，而且我按它的形状复现验证过

结构上：五个写用例（`create` / `update` / `relocate` / `dissolve` / `delete`）**全部**走同一个 `_write_package`，`BEGIN IMMEDIATE` 就在那里；只有只读的 `time_node_impact` 走 `open_package`。没有「只给 reorder 加」的余地。

但我没停在读代码。写了一套**「先读后写并带校验」竞态**测试，每个场景 40 轮 × 2 线程 = 200 轮，直接照正文线的失败形状打：

| 竞态场景 | 打的是哪条校验 | 原样 |
| --- | --- | --- |
| (a) 两线程同时建**同一个 id** | `create` 的重复 id 校验 | **0 坏轮**（恰好 1 个成功、1 个领域错、库里 1 行、无裸异常） |
| (b) 建 F 的子节点 ⟷ 删 F | `create` 的 `_validate_parent` | **0 坏轮**（无悬空 parent） |
| (c) 改名 X ⟷ 删 X | `update` 的存在性校验 | **0 坏轮**（无幽灵行） |
| (d) 同一组两个并发 relocate | `relocate` 的完整组校验 | **0 坏轮**（位次全连续） |
| (e) 建 F 的子节点 ⟷ 解散 F | `dissolve` 的 kind 校验 | **0 坏轮** |

**证伪（两个梯度，这是关键）**：

| 改动 | 结果 |
| --- | --- |
| 原样 | 0 / 200 坏轮 |
| `BEGIN IMMEDIATE` 全部拿掉 | 🔴 **16 / 200 坏轮**：10 次重复 id 击穿（裸 `UNIQUE constraint failed`）+ 6 次 `FOREIGN KEY constraint failed` |
| **只给 `relocate` 留 `BEGIN IMMEDIATE`，`create`/`update`/`dissolve`/`delete` 改回 deferred**（＝正文线的形状） | 🔴 **21 / 200 坏轮**：12 次重复 id 击穿 + 9 次 FK 击穿 |

也就是说：**正文线那个错误照搬到时间轴上会立刻现形，而时间轴现在的写法 0 坏轮。** 这一项是实证通过，不是读代码猜的。

另外顺手排了 `BEGIN IMMEDIATE` 自带的风险——写锁竞争会不会变成 `database is locked`（默认 busy timeout 5s，代码里没调）：16 线程 × 60 次全部挤在同一个根分组建节点，963 行落库、负位次 0、位次连续、**异常 0**。没有锁饥饿。

### 7｜既有测试有没有被改松 —— ✅ 没有

- 基线 `backend-backfill` 实测 **53 passed**，现在 **65 passed**，差额 12 = `test_timeline_writes.py` 新增 6 条（5 → 11）+ `test_no_content_leaks.py` 新增 1 条（6 → 7）。
- `git diff --stat backend/tests/` 只动了两个文件。`test_timeline_writes.py` 是本线自己的。
- 唯一被碰的既有测试文件 `test_no_content_leaks.py`：把两个版本去掉全部空白后做序列 diff，**只有插入、没有删除或替换**——插入内容就是那个新测试函数，加上 `forbidden` 元组换行时多的一个逗号。原有断言一字未动，`_secret_fragments()` 未被缩小，`forbidden` 元组的 5 个词（`request.body` / `response.body` / `sentry` / `telemetry` / `logging.basicConfig`）逐个仍在。

### 另外核实的（回归，全部仍然通过）

第 1 轮通过的项逐个重跑，无一退化：10 个种子节点的级联穷举（影响面数字 == 实际清理、`cleared` id 精确、全库其余列零改动、初始描述不受影响）全部 `ALL OK`；解散不变量全对；假外部模块注册 3→5、子树每个节点都调到、抛异常整笔回滚、重复注册幂等；三条路由的写到一半失败零残留；6 线程混合 3 次跑全干净；262 节点压力档全流程 0 负位次。`aggregate.py` 仍与基线逐字节相同。

**T8（波 1 的设计理由 docstring）已恢复**：模块 docstring 重新写明了「解散刻意与删除分开、只提升子节点、不碰引用」「删除是一个事务，要么全清要么不动」「`cards` 在卡片模块落地前保持 0/空，响应形状为它稳住」，`delete_time_node` 里那句 `ON DELETE CASCADE` 的注释也回来了（`timeline.py:288-289`）。

**T9（行宽）已修**：`app.py` / `timeline.py` 的长行都收进了 100 字符。

**T6（错误码）已改**：`404 not_found` / `409 duplicate_id` / `422 constraint_violated` / `422 invalid_request` / `422 invalid_package`，六条路由逐个实测口径一致。

---

## 二、还差的（返修范围 = 测试，不动实现）

### P1-A [小问题] `test_patch_updates_fields_without_moving_node` **过得不是因为它守住了**

这条测试是契约硬要求 1（「`PATCH` 不许改 `parentId` / `position`」）唯一的守卫。它发的 payload 是

```python
json={"title": "改名", "description": "新描述", "parentId": "sf1", "position": 99}
```

同时带了 `parentId` **和** `position`。`extra="forbid"` 只要撞上其中**任意一个**就 422——于是这条测试在 `parentId` 变成合法字段之后**照样绿**。

实测（把 `PATCH` 改成真能搬动节点：`TimeNodePatch` 加 `parentId` + `update_time_node` 拼进 SET 子句）：

```
pytest backend/tests                              -> 65 passed          ← 全绿
PATCH /time-nodes/t1 {"parentId":"sf4"}           -> 200   t1: sf2 -> sf4   ← 真搬了
PATCH /time-nodes/t1 {"title":"改名","parentId":"sf4"} -> 200   真搬了
原测试那个 payload（带 position）                    -> 422   ← 只因为 position 是多余字段
同一 payload 去掉 position                          -> 200   t2: sf2 -> sf4   ← 搬了，且没有测试看得见
```

**一个声称守着硬要求、实际守不住的测试，比没有测试更糟**——它会让下一个人以为这里有保护。改法：把 `parentId` 与 `position` 拆成**两个独立请求**各断一次，或者断 `detail` 里被拒的字段名恰好是哪个。3 行的事。

### P1-B [小问题] 跨父移动后**源分组补齐**零测试——这是唯一会把负位次写进作品的口子

`relocate_time_node` 里那两行（`timeline.py:204-205`）：

```python
if old_parent != parent_id:
    _write_order(conn, old_parent, old_order)
```

把它拿掉，65 条**全绿**。而它的实际后果是：

```
before: sf2 的孩子 = [t1@0, t2@1, sf3@2]
T.relocate_time_node(p, "t1", parent_id="sf4", ordered_sibling_ids=["t1"])
after : sf2 的孩子 position = [-1000001, -1000000]      ← 负位次，已提交进库
```

`load_work` 不过滤负位次，直接进 `Work.timeNodes[].position`，作者一眼看得见。**这正是整个两轮评审在追的那一类缺陷**，而它现在只差一行就复现，且没有任何测试挡着。

根因是测试面：**现有 11 条测试里没有一次真正的跨父移动**。`test_create_patch_and_root_reorder_round_trip`（第 43 行）与并发测试（第 182 行）都是根层→根层，`test_location_rejects_incomplete_sibling_order` 是拒绝路径。跨父移动是本线独有的能力（契约明说计划树线没有跨 parent 移动），一条都没测。

补一条：把 `t1` 从 `sf2` 移进 `sf4`，断言**两个**分组的位次都是 `0..n-1`。

### P1-C [小问题] 「只有文件夹能解散」零测试，而它是 `08-14`「解散 ≠ 删除」的另一半

把 `dissolve_folder` 的 kind 校验拿掉，65 条**全绿**。实际后果比「多接受一个参数」严重得多：

```
refs to t2 before: 1
dissolve_folder(p, "t2")     # t2 是一个时间点，不是文件夹
  -> 成功。t2 的行数 = 0（原来 1）      ← 经由 dissolve 路由被静默删除
  -> refs to t2 after: 1                ← 引用悬空：dissolve 刻意不跑级联
```

也就是说这条校验一旦失效，`dissolve` 就变成**一个跳过级联清理的删除**——`08-14` PRD:154 那条要求（解散与删除是两个独立操作）会从另一个方向被击穿，而且留下悬空引用。两个 `dissolve` 测试用的都是 `sf2`（文件夹），没有一条打点。

补一条：`pytest.raises` 断 `dissolve_folder(seeded, "t2")` 被拒。2 行。

### P2 [小问题] 移进自己子树的校验零测试 —— 会造出真的环

拿掉后 65 条全绿。实测把 `sf2` 移进它自己的孩子 `sf3`：

```
after: cycles=['sf3', 'sf2']      ← 真环
```

`_preorder` 的策略是「附加环与孤儿而不是丢掉」（`database-guidelines.md:36`），所以数据不会消失，但时间轴的先后顺序变成未定义的——而先后顺序就是这棵树的全部语义。HTTP 层实测原样是 422 `constraint_violated`，行为对，只是没测试。

### P3 [小问题] `kind` 与 ULID 格式校验零测试 —— 现在它们是 500 的唯一防线

第 2 项说过：兜底拿掉之后，领域校验是把约束冲突挡在 500 之外的唯一东西。实测把 `kind` 校验拿掉：

```
create_time_node(..., kind="weird", ...)
  -> RAW sqlite3.IntegrityError: CHECK constraint failed: kind IN ('point','folder')   -> HTTP 500
```

两条各一行断言（`constraint_violated` + detail 关键词）即可。

### 不是问题：`relocate` 的兄弟 id 去重校验（等价变异）

`relocate: sibling-id dedupe check removed` 虽然存活，但**不是测试的洞**——把它拿掉之后，重复 id 会被下游的完整组校验用长度比较逮住：

```
relocate_time_node(p, "t1", parent_id="sf2", ordered_sibling_ids=["t1","t1","t2","sf3"])
  -> PackageError: ordered sibling ids must be the complete target sibling group
  -> 库里：位次全连续、无环、无孤儿
```

这是一层冗余防御，删掉它行为不变（只是错误消息换一个）。**不用补测试，也不建议删那行**——留着让错误消息更准。7 个存活变异体里，这一个不算。

---

## 三、返修清单（给实现方）

**不需要改任何实现代码。** 4 个测试函数、约 20 行：

1. **P1-A** —— `test_patch_updates_fields_without_moving_node` 把 `parentId` 与 `position` 拆成两个独立请求各断一次（或断被拒字段名）。
2. **P1-B** —— 加一条跨父移动测试：`t1` 从 `sf2` 移进 `sf4`，断言 `sf2` 与 `sf4` **两个**分组的位次都是 `0..n-1`。
3. **P1-C** —— 加一条 `dissolve_folder(seeded, "t2")` 被拒的测试。
4. **P2 + P3**（可一并）—— 移进自己子树被拒、`kind` 非法被拒、ULID 非法被拒，三条各一行。

顺手：把脱敏测试里的 `"input" not in response.text` 换成断 `detail` 条目的键集合（理由见第 4 项末尾）。

改完交回本评审（`bb-be-w2-timeline-review`）复审。补完这 4 条，40 个变异体的存活数应当降到 1（那个等价变异）。

---

## 四、评审过程说明

- **本评审未改动任何被评审代码。** 实现方的 worktree 与 `.git/worktrees` 全程未被触碰。
- 全部验证跑在 scratchpad 里 `git archive bb-be-w2-timeline` 出来的副本上（`tl2/` 原样；`mwork2/` 为 40 个变异体的一次性拷贝；`mutA/` `mutB/` `mutC/` `ms/` 为本轮四组定向证伪），跑完即丢，无需 `git checkout` 还原。基线 53 passed 来自另一份 merge-base 副本。
- 本轮新写的验证脚本：竞态套件（5 个场景 × 40 轮 × 2 线程）、随机流量 fuzz（6 路由 × 2500 请求 × 3 种子）、17 种脱敏形状探测、16 线程锁竞争探测。加上第 1 轮的级联穷举 / 解散不变量 / 假模块注册 / 压力档，全部重跑一遍。
- 本文件与 [`review-w2-timeline.md`](./review-w2-timeline.md) 是本评审写下的唯二产物。
