# 前端波1独立评审结论

评审对象：`129260f`，范围 `3191527..129260f`。
角色：独立评审；未修改实现代码、测试代码或后端，未合并、未 push。

## 结论

**有 findings，不通过。** `frontend` 的 `npm run verify` 全绿：api:check、typecheck、25 个测试文件 / 794 条测试、build 均通过；但以下两个功能问题必须返修后再复评。

## Findings

### F1（高）：建线后计划页的局部 `lineFilter` 没有切到新线

- 位置：`frontend/src/variants/VariantA.tsx:726-733, 762`；建线入口在 `frontend/src/session.tsx:1770-1795`。
- 问题：`PlanWorkbench` 用 `useState<string | null>(session.lineId)` 只在挂载时初始化 `lineFilter`。`createStoryLine` 只调用 `setLineId(id)`，没有更新 `lineFilter`；`activeLineId` 仍为旧的 `lineFilter`（空包为 `null`），所以新线建成后计划页仍处于“没有活动故事线”的状态。第 0 个插入位虽然存在，但 `insert` 会因为 `activeLineId === null` 直接 return，后续 `POST /plan-nodes` 不会发出。
- 最小复现：在空包计划页输入并确认“新建故事线”（可确认 `POST /story-lines` 和 `session.lineId` 已更新），随后点击“在第 1 个位置插入节点”，等待队列完成；观察 `fetch`，`POST /plan-nodes` 数量为 0。实际评审临时副本中的探针失败于 `Onboarding.test.tsx:198`：`expected [] to have a length of 1 but got +0`。
- 影响：AC3 的“建完切过去”在 session 状态层看似通过，但计划页实际没有切过去，作者紧接着无法开始排计划；这也使“空包建线后即可写计划”的主流程断裂。
- 建议：让计划页的活动线来源于会话当前线，或在建线 / `session.lineId` 变化时同步 `lineFilter`；必须保留空值在写入边界的硬守卫。

### F2（中）：建章始终写入卷外，违反非空包的既定落点规则

- 位置：`frontend/src/session.tsx:1804-1818`。
- 问题：`createChapter` 无条件设置 `const volumeId: string | null = null`，位置也只按卷外章节计数。设计已明确：第一章在空包中落到 `volumeId: null`；但非空包的 `+新建章` 应落在当前章所在的卷、并插在当前章之后；没有当前章或当前章无卷时才落到卷外。当前实现会把任何非空包中点击 `+新建章` 的章节都放到“未分卷”，且位置错误。
- 最小复现：使用包含至少一个卷和当前章的已有工作包，点击 `+新建章`，检查 `POST /chapters` body；实际 body 会是 `{ volumeId: null, position: <卷外章节数>, ... }`，而预期应是当前章的 `volumeId` 和当前章之后的位置。该路径没有新增测试覆盖。
- 影响：非空包的常驻 `+新建章` 会把章节放错结构位置；虽然空包 AC5/AC6 仍可能通过，但实现不满足设计 §2 / §4.1 的完整行为契约。

## 手写建章 body 契约复核

`frontend/src/api/writes.ts:488-494` 的 `ChapterCreateBody` 与 `design.md §4.1` 逐字段一致：

- `id: string`，必填；
- `volumeId: string | null`，必填且可空；
- `position: number`，必填；
- `title: string`，必填。

这部分不是 finding。该类型确实无法被本树的 `schema.ts` / `api:check` 自动验证，派工单已明确这是 S0 尚未落地时的已知边界；本次只确认其字段契约没有偏差。

## 我亲手复现的变异

全部在 `/tmp/navelstar-fe-review-mutations` 的前端副本中进行，改坏后运行针对性 Vitest，再恢复副本；评审工作树保持干净。

- M1：去掉空线插入守卫，恢复无条件 `insertPlanNode(activeLineId ?? "", ...)`。红；失败明确显示 `POST /api/plan-nodes` 的 body 含 `lineId: ""`，断言在 `VariantA.test.tsx:850`。
- M2：删除 `workTitleSlot.write(...)`。红；`Onboarding.test.tsx:79` 明确显示 PATCH 请求列表为空。
- M3：删除建线后的 `setLineId(id)`。红；`Onboarding.test.tsx:110` 显示实际值为 `null` 而非新线 id。
- M7：删除 `+新建章` 的 `onClick`。红；`Onboarding.test.tsx:127` 显示 `/chapters` 请求数量为 0。
- M8：删除“未分卷”桶。红；`Onboarding.test.tsx:155` 找不到树上的“新的一章”行。
- M9：删除空态引导分支。红；`Onboarding.test.tsx:175` 找不到 `empty-onboarding`。
- M10：将 `useState<string | null>(initial.lineId)` 改回 `initial.lineId ?? ""`。红；AC1 重新发出 body 含 `lineId: ""` 的 `POST /api/plan-nodes`。

M4/M5/M6 属后端段，按派工单未执行；AC4 不在本次前端评审范围。

## 验证与卡点

- `cd frontend && npm ci`：成功；随后 `git status --porcelain` 无受版本控制改动。
- `cd frontend && npm run verify`：成功，25 files passed、794 tests passed、build 成功。
- 未启动 dev server，未使用 5173 / 8000，未使用 `demo.navelstar`，未碰 `backend/`。
- 建章 body 的后端同步与 OpenAPI 生成属于后续 S0/S5 集成，按派工单不作为本次 finding；已逐字段完成人工契约复核。
