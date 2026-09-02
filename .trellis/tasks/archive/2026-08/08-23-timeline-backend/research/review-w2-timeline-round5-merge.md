# 合并确认：波 2 时间轴线后端（`bb-be-w2-timeline`，第 5 轮）

评审人 Claude（`bb-be-w2-timeline-review`）｜2026-08-24｜实现方 Pi
被评审范围：`c9fe9f6`（合入 `backend-backfill`）+ `4f6e747`（解冲突并补跨线测试）
前四轮：[1](./review-w2-timeline.md)｜[2](./review-w2-timeline-round2.md)｜[3](./review-w2-timeline-round3.md)｜[4](./review-w2-timeline-round4.md)

## 结论：**通过。** 两条不阻塞的备注写在末尾。

`ruff check backend` / `mypy backend`（**18** files）/ `pytest backend/tests` = **90 passed**。
分支已是 `backend-backfill`（`87e21a5`）的后代，merge-base 即 base HEAD，无遗留分叉。

---

## 1｜全局脱敏处理器对正文线仍然生效 —— ✅

`RequestValidationError` 处理器是**两条线共用的一个**（`app.py:95`），只透传 `type` / `loc` / `msg`。给正文线的路由发了 10 个校验失败请求，每个都把作者内容塞在不同位置：

| 请求 | 泄漏正文 | 带 `input` 键 |
| --- | --- | --- |
| `PUT /chapters/c4/text` 多余字段承载正文 | ❌ | ❌ |
| `PUT /chapters/c4/text` `text` 类型错 + 正文 | ❌ | ❌ |
| `PUT /chapters/c4/text` 缺 `text`、正文在别处 | ❌ | ❌ |
| `PUT /chapters/c4/text` 带 `expected_version` | ❌ | ❌ |
| `PATCH /beats/{id}` 多余字段承载正文 | ❌ | ❌ |
| `PATCH /beats/{id}` `title` 类型错 | ❌ | ❌ |
| `PATCH /beats/{id}` `range` 结构错 | ❌ | ❌ |
| `PATCH /beats/{id}` `color` 类型错 | ❌ | ❌ |
| `POST /chapters/c4/beats` 多余字段承载正文 | ❌ | ❌ |
| `PUT /chapters/c3/beats/order` 类型错 | ❌ | ❌ |

**证伪两个梯度，两次都红，且正文线那条测试都在红名单里**：

| 改动 | 结果 |
| --- | --- |
| 处理器整个删掉 | 🔴 **4 failed**，含 `test_manuscript_request_validation_does_not_echo_author_content` |
| 只把 `input` 字段加回去 | 🔴 **2 failed**，同样含正文线那条 |

新增的 `test_manuscript_request_validation_does_not_echo_author_content` 打的是 `PUT /chapters/c4/text`；`PATCH /beats/{id}` 没有专门的测试，但共用同一个处理器，我上表那 4 个 `PATCH /beats` 构造是手验的。

## 2｜错误码词表是**对齐**，不是**改松** —— ✅

`test_manuscript.py` 相对 `backend-backfill` 变了 **122 行**，看着吓人。去掉全部空白做序列 diff，**15 个变更块里 14 个是换行补的括号**（`assert x == y` → `assert (\n x\n == y\n)`），真正的语义变更**只有一处**：

```python
-    assert response.json()["error"] == "id_conflict"
+    assert response.json()["error"] == "duplicate_id"
```

- 断言形式没变，仍是 `error` 码的**精确相等**，强度一致，只换了字面量。
- 测试名 `test_duplicate_id_is_a_409_not_a_write_conflict` 与它守的语义（409 + 一个区别于写入冲突的重复 id 码）原样保留。
- **16 个测试函数名逐个比对完全一致**，无删除、无改名、无 skip。
- 那 122 行的来源是 `ruff format`：`backend-backfill` 版跑 `ruff format --check` 报 “1 file would be reformatted”，合并后的版本报 “1 file already formatted”。是机械重排，不是手改。

**证伪两条，都红**，证明这些断言是**承重的**、不是走过场：

| 改动 | 结果 |
| --- | --- |
| 正文线 `DuplicateIdError` 处理器退回旧码 `id_conflict` | 🔴 `test_duplicate_id_is_a_409_not_a_write_conflict` |
| 正文线 `NotFoundError` 处理器从 404 改成 422 | 🔴 `test_missing_entities_are_404` |

合并后的词表（两条线共用）：

```
404 not_found            <- NotFoundError（正文线） / TimeNodeNotFoundError（时间轴）
409 duplicate_id         <- DuplicateIdError（正文线） / DuplicateTimeNodeError（时间轴）
422 constraint_violated  <- TimeNodeConstraintError
422 invalid_request      <- RequestValidationError（共用）
422 invalid_package      <- PackageError
404 package_not_found    <- PackageNotFoundError
409 unsupported_schema   <- FutureSchemaError
```

两个异常类映射到同一个码，正是词表该有的样子。

## 3｜七条 `/time-nodes/*` 改用 `selected_package()` 后行为不变 —— ✅

`selected_package()`（`app.py:87`）是把原来重复 12 遍的三行原样提成的一个 helper，逻辑逐字相同。手验 **12 条路由**（正文线 5 条 + 时间轴 6 条 + `/work`）在无默认包且不传 `package` 时**全部 400**；显式 `?package=` 仍正常（`POST /time-nodes` → 200、`delete-impact` → 200 且数字正确）；指向不存在的包仍是 404 `package_not_found`。

## 4｜两条线的测试都在，没有被删或改松 —— ✅

| 文件 | base | 合并后 | 差 |
| --- | --- | --- | --- |
| `test_aggregate` | 10 | 10 | 0 |
| `test_contract` | 10 | 10 | 0 |
| **`test_manuscript`** | **16** | **16** | **0** |
| `test_no_content_leaks` | 6 | 8 | +2 |
| `test_package` | 13 | 13 | 0 |
| `test_schema` | 8 | 8 | 0 |
| `test_seed` | 9 | 9 | 0 |
| `test_timeline_writes` | 0 | 16 | +16 |
| | **72** | **90** | **+18** |

`72 + 18 = 90` 对得上：16 条时间轴测试 + 2 条脱敏测试（时间轴一条、正文线一条）。正文线一条没少。

**合并后重跑时间轴 40 个变异体**（`app.py` 大改，确认没复活）：**37 killed / 1 存活 / 2 跳过**。跳过的两个是 `RequestValidationError` 的两个变异体——它们的源文本在合并中被重排了，我在第 1 项已用等价手改跑过，**两个都 killed**。唯一存活的仍是第 2 轮定性、协调端确认不补的**等价变异**（`relocate` 兄弟 id 去重）。与第 4 轮持平，**无一变异体因合并复活**。

## 5｜没有越界 —— ✅

`git diff --name-only backend-backfill...bb-be-w2-timeline` 共 6 个文件：

| 文件 | 是否本线份内 |
| --- | --- |
| `backend/timeline.py` | ✅ 本线自己的模块 |
| `backend/tests/test_timeline_writes.py` | ✅ 本线自己的测试 |
| `backend/app.py` | ✅ 共享组合根，合并解冲突必然要动 |
| `.trellis/spec/backend/database-guidelines.md` | ✅ 协调端第 1 轮指派给本线 |
| `backend/tests/test_no_content_leaks.py` | ✅ 协调端第 1 轮指派（共享脱敏测试） |
| `backend/tests/test_manuscript.py` | ⚠️ 正文线的测试文件，见备注 A |

**正文线与其它线的实现一行未动**：`backend/manuscript.py` / `storage.py` / `aggregate.py` / `response_models.py` / `seed/sample_work.json` 全部未改动。「不许碰 `chapter`/`beat` 写入接口」这条边界守住了。计划树线的 `backend/plan.py` 尚未进 `backend-backfill`，本次合并与它无交集。

---

## 备注（不阻塞合并）

### A｜顺手 `ruff format` 了正文线的测试文件，把 1 行改动放大成 122 行

真正的语义变更只有 `id_conflict` → `duplicate_id` 一处，其余 121 行是把 `test_manuscript.py` 整体跑了一遍 `ruff format`。两个代价：审阅时真改动被淹没（我是靠去空白序列 diff 才确认干净的）；正文线若还活着，这会跟它的在途改动大面积冲突。

不必回滚——已经合了再拆更乱。但**若正文线的 worktree 还开着，合并前值得知会一声**。

### B｜「缺 `package` 返回 400」这条行为在两条线上都没有测试

把 `selected_package()` 里那句 `raise HTTPException(400, ...)` 换成返回一个不存在的路径，**90 条全绿**。行为本身是对的（第 3 项 12 条路由手验过），但没有任何测试挡着。

**这不是合并引入的**：对 `backend-backfill` 自己的 `app.py` 做同一处改动，它的 **72 条也全绿**。是两条线都继承的既有洞。一条测试即可（无默认包时任取一条路由断 400），归谁补由协调端定。

### C｜两条脱敏测试的断言强度不一致

正文线那条用的是 `'"input"' not in response.text`（精确，我第 2 轮建议的形式），时间轴那条仍是 `"input" not in response.text`（宽松——`extra_forbidden` 的 msg 原文 “Extra inputs are not permitted” 本身就含这个子串）。当前 payload 触发的是 `missing`，碰巧不受影响。统一成前者更稳，一处编辑。

---

## 评审过程说明

- **本评审未改动任何被评审代码。** 实现方 worktree 与 `.git/worktrees` 全程未被触碰。
- 全部验证跑在 scratchpad 的 `git archive` 副本上（`tl5/` = 合并后原样，`bb/` = `backend-backfill` 对照，`h_*/` 与 `mwork5/` 为一次性变异拷贝），跑完即丢。
- 本文件是本轮唯一产物。
