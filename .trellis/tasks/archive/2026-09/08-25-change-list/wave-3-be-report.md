# 波 3 后端收工 · Agent Change List 持久化

## 基线

派工单给定基线 `547d76d`：

```text
547d76d Merge branch 'tap-be-w1-segments' into two-roots-integration
```

本波没有切换分支、合并或重写历史；工作内容建立在该基线之上。

## 交付

交付 commit：`7ad40fa feat: persist agent change proposals`

| 文件 | 说明 |
| --- | --- |
| `backend/change_set.py` | 新增 `change_set` / `change_item` 持久化、variant 分组、状态流转、作者 payload 编辑和暂存时 base 快照。 |
| `backend/agent_tools.py` | 新增正文提议与描述提议工具；工具只追加清单，不修改作品内容；返回「已记入清单第 N 条」。 |
| `backend/app.py` | 新增 5 条最小清单 REST 端点；每条均显式声明 `responses={200: {"model": X}}`，并保持 `response_model=None` 以适配现有动态返回模式。 |
| `backend/response_models.py` | 新增 `ChangeSetView` 与 `ChangeItemView` 响应模型。**获批扩围**：因为新增路由必须在 OpenAPI 中暴露结构化响应，不能绕过现有合同检查。 |
| `backend/tests/test_change_set.py` | 新增持久化、工具、base、variant、状态和端点测试。 |
| `backend/tests/test_contract.py` | **获批扩围**：在既有路由闭集中登记 5 条新路由，并把数组响应分支扩展到两个清单列表端点；闭集相等断言、无过滤、无豁免名单均保持不变。 |
| `frontend/src/api/schema.ts` | 仅由 `npm run api:generate` 生成，未手工编辑；用于让前端下一波直接消费本合同。 |

本波不提供批量 apply 端点。采用通过前端 `session.*` / `writeQueue` 的独立作品写入，再更新清单状态；4.4 的跨库事务限制已写在 `backend/change_set.py:189-190` 的 `update_status` 注释中。

## 完整端点合同

以下是下一波 change-list 前端唯一应依据的后端合同；字段名为 OpenAPI / JSON 实际名称（Pydantic 的 snake_case 字段会按项目 alias 输出 camelCase）。所有端点都接受可选 query `package`，未提供时使用应用默认 package。

### 1. 列出清单

```text
GET /change-sets?threadId=<thread-id>&package=<package-path>
```

- `threadId`：可选 query；存在时只返回该 thread 的清单。
- `package`：可选 query。
- body：无。
- 响应：`200 ChangeSetView[]`。
- 每项字段：
  - `id: string`
  - `threadId: string`
  - `roundId: string`
  - `createdAt: string`
  - `status: "pending" | "adopted" | "rejected" | "superseded" | "stale"`

### 2. 列出清单条目

```text
GET /change-sets/{set_id}/items?package=<package-path>
```

- path：`set_id: string`，清单 ID。
- `package`：可选 query。
- body：无。
- 响应：`200 ChangeItemView[]`。
- 每项字段：
  - `id: string`
  - `setId: string`
  - `position: integer`
  - `kind: string`
  - `target: object`
  - `payload: object`
  - `rationale: string`
  - `base: object`
  - `variantGroup: string`
  - `variantIndex: integer`
  - `editedByAuthor: boolean`
  - `status: "pending" | "adopted" | "rejected" | "superseded" | "stale"`

### 3. 获取单条条目

```text
GET /change-items/{item_id}?package=<package-path>
```

- path：`item_id: string`。
- `package`：可选 query。
- body：无。
- 响应：`200 ChangeItemView`，字段与上面的 `ChangeItemView` 完全相同：
  `id`, `setId`, `position`, `kind`, `target`, `payload`, `rationale`, `base`,
  `variantGroup`, `variantIndex`, `editedByAuthor`, `status`。
- 条目不存在时：`404`。

### 4. 更新条目状态

```text
PATCH /change-items/{item_id}/status?package=<package-path>
```

- path：`item_id: string`。
- `package`：可选 query。
- body：严格对象：

```json
{
  "status": "pending | adopted | rejected | superseded | stale"
}
```

- 响应：`200 ChangeItemView`，字段与上面的 `ChangeItemView` 完全相同。
- 条目不存在时：`404`。
- 当状态设为 `adopted` 时，同一 `variantGroup` 中其他仍为可收口状态的条目变为 `superseded`；已有 `adopted` 或 `rejected` 的历史条目不回改。
- 该 endpoint 只更新协作清单状态，不在同一事务中修改 `work.sqlite3` 内容。

### 5. 作者编辑条目 payload

```text
PATCH /change-items/{item_id}/payload?package=<package-path>
```

- path：`item_id: string`。
- `package`：可选 query。
- body：严格对象：

```json
{
  "payload": {}
}
```

`payload` 是 JSON object；其具体字段由 `kind` 决定。

- 响应：`200 ChangeItemView`，字段与上面的 `ChangeItemView` 完全相同。
- 条目不存在时：`404`。
- 该操作设置 `editedByAuthor: true`；仅状态更新不会设置该标记。
- 该操作只编辑同一条条目，不创建新 variant；“再要一版”必须由 agent 再次调用写工具创建新条目。

## 工具写入与 variant 约定

本波提供两个后端写工具函数：

- `propose_text_change(package, thread_id, round_id, chapter_id, anchored_text, new_text, rationale)`：创建 `text.replace`（有锚点）或 `text.insert`（无锚点）提议，payload 为 `{ "text": new_text }`。
- `propose_description_change(package, thread_id, round_id, target, new_description, rationale, at)`：按 target 创建 `plan.node.body` 或 `card.description` 提议；卡片描述必须明确 `at`（`origin`、`now` 或时刻 id），计划节点不使用时刻。

两个工具都返回：

```json
{
  "message": "已记入清单第 N 条",
  "item": { "...": "ChangeItemView 字段" }
}
```

绝不返回「已修改」作为写入成功文案；工具只追加协作清单，不能改变作品 revision 或作品实体。

`variantGroup` 按 `(thread_id, kind, 规范化 target_json)` 派生，跨不同 `round_id` / `change_set` 仍属于同组；target 发生变化则是另一组。实现不做模糊匹配。`variantIndex` 从 1 开始，在同组内递增。

## `base` 的语义（前端必须按此实现）

`proposal_base` 对 `text.*` 存的是**整章正文**，对应实现 `backend/change_set.py:230`，不是锚定片段。锚定原文保存在 `target.anchor` 中。

因此 design §4.3 的四行判定发生在前端，不能把「原文已变」实现成「base 整章 != 当前整章」：作者只要在同一章别处改一个标点，整章字符串就会不同，错误地触发冲突。

正确口径是：

1. 从当前正文中统计 `target.anchor` 的命中数：`0`、`1` 或 `>1`；
2. 用 `base` 保存的整章正文定位锚点原来的位置；
3. 再判断该锚点对应的那一段是否被本地修改；
4. 依据锚点命中数和局部内容判断 design §4.3 的四种情况。

`base` 是定位与比较的历史整章上下文，`target.anchor` 才是当前正文中要查找的锚点。不要用整章整体相等性替代局部锚点判断。

## 判据 1–7 与反向证伪

### 判据 1 · 工具不改作品

**处置：绿。** 两个写工具只写协作数据库清单；作品 revision 和 `load_work` 结果不变。

证伪：把 `propose_text_change` 改为直接更新 chapter 后，`backend/tests/test_change_set.py:38` 的原文

```python
assert after_work == before_work
```

变红。已用 `cp` 备份/还原。

### 判据 2 · 工具成功文案

**处置：绿。** 返回文案使用「已记入清单第 N 条」，不使用「已修改」。

证伪：把返回文案改成「已修改」后，`backend/tests/test_change_set.py:39` 的原文

```python
assert "已记入清单第 1 条" in text_result["message"]
```

变红。已用 `cp` 备份/还原。

### 判据 3 · `base_json` 在暂存时捕获

**处置：绿。** 工具先通过 `proposal_base` 从当前作品读取 base，再追加条目；采用时不重算。

证伪：把 proposal 的 base 改成错误固定值后，`backend/tests/test_change_set.py:55` 的原文

```python
assert stored["base"]["text"] == before
```

变红。已用 `cp` 备份/还原。

### 判据 4 · 同组采用后收口其他版本

**处置：绿。** adopted 条目之外，同组仍处于可收口状态的条目变为 `superseded`；`adopted` / `rejected` 历史不回改。

证伪：把同组更新语句的状态从 `superseded` 改为 `rejected` 后，`backend/tests/test_change_set.py:74` 的原文

```python
assert third_stored is not None and third_stored["status"] == "superseded"
```

变红。已用 `cp` 备份/还原。

### 判据 5 · 只有 payload 编辑设置作者标记

**处置：绿。** 初始条目和状态更新保持 `editedByAuthor: false`；作者 payload 编辑后变为 true。

证伪：让状态写入无条件设置 `edited_by_author=1` 后，`backend/tests/test_change_set.py:85` 的原文

```python
assert after_status is not None and after_status["edited_by_author"] is False
```

变红。已用 `cp` 备份/还原。

### 判据 6 · variant 分组键正确

**处置：绿。** 相同 thread、kind、规范化 target 跨清单共享 group，target 变化则换组；variant index 为 1、2、3……。

证伪：把 `_group` 输入从 `thread_id` 改为 `set_id` 后，以下两处均变红：

- `backend/tests/test_change_set.py:66`：

  ```python
  assert [item["variant_index"] for item in list_items(seeded)] == [1, 2, 3]
  ```

- `backend/tests/test_change_set.py:101`：

  ```python
  assert first["variant_group"] == second["variant_group"]
  ```

已用 `cp` 备份/还原。

### 判据 7 · 新路由在合同与 OpenAPI 中可见

**处置：绿。** 5 条路由登记在闭集合同中；数组响应正确引用 `ChangeSetView` / `ChangeItemView`，单项响应正确引用 `ChangeItemView`；所有路由都声明 `responses={200: {"model": X}}`；随后由 `npm run api:generate` 更新 schema。

证伪：移除 `/change-sets` 的显式响应模型声明后，`backend/tests/test_contract.py:268` 的原文

```python
assert response_schema["type"] == "array"
```

变红。已用 `cp` 备份/还原并重新生成 schema。

第一次 M1 变异脚本误造了 `backend/agent_tools.py:241` 的 SyntaxError（unmatched `)`），这不是有效证伪；随后用正确变异复验，得到判据 1 的 `backend/tests/test_change_set.py:38` 红证据。

## 验证

最终验证命令全部通过：

```text
python3 -m pytest backend/tests
261 passed

ruff check backend
通过

mypy backend
No issues found

cd frontend && npm run api:check
schema.ts matches the backend's OpenAPI document.

git diff --check
通过
```

## 收尾状态

commit `7ad40fa` 已用 `git cat-file -e 7ad40fa^{commit}` 验证存在。

本波提交只包含获准的 7 个文件；当前工作区剩余的未提交文件属于并行前端 worker，未触碰、未暂存、未提交：

```text
frontend/src/agent/CollabThread.test.tsx
frontend/src/agent/CollabThread.tsx
frontend/src/agent/offline.test.tsx
frontend/src/variants/VariantAWrite.tsx
```

本波无遗留实现项。后续待 `w7:p1` 带写死基线 sha 派发前端波次评审；在此之前不修改 `frontend/**`，不提前评审，不实现延后的波 4 结构类工具。
