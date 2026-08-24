# 前端评审：波 3 DTO 重生成

## 结论

**通过，无需返修。** 本轮是小范围生成物收口；未发现需要转回原实现方的小问题，也不存在改动过多问题。

## 核验环境与基线

- 当前工作树 `HEAD` 为 `5f9ce84 merge: 让生成的 DTO 追上后端`，确实包含被评审改动；相对合并前父提交的文件变更只有：
  - `frontend/src/api/schema.ts`
  - `.trellis/tasks/08-23-backend-backfill/research/w3-regen-dto.md`
- 工作树在评审前后均无未提交实现或测试改动。
- 前端依赖安装：`cd frontend && npm ci` 成功。
- 后端测试：`rtk proxy python3 -m pytest backend/tests`，**110 passed**（1 个既有 Starlette 弃用告警）。

## 逐条评审结果

### 1. `api:check` 一致性与有效性

**通过。** `cd frontend && npm run verify` 中的 `npm run api:check` 输出：

```text
src/api/schema.ts matches the backend's OpenAPI document.
```

随后在本地临时副本中向 `frontend/src/api/schema.ts` 插入一个注释字节，再运行 `npm run api:check`，命令以退出码 1 失败并输出：

```text
src/api/schema.ts is out of date with the backend's OpenAPI document.
Run: npm run api:generate
```

临时改动已还原，`schema.ts` 无残留差异。因此检查不是失效或恒绿。

### 2. 24 条端点的 200 响应具体类型

**通过。** 逐项核对生成的 `operations` 响应块，24 条均通过
`components["schemas"]["<具体模型>"]` 引用响应体，没有退化为
`{[key: string]: unknown}` / `{[key: string]: number}`：

| # | 方法与路径 | 200 响应模型 |
|---:|---|---|
| 1 | `GET /work` | `Work` |
| 2 | `GET /time-nodes/{id}/delete-impact` | `DeleteImpact` |
| 3 | `PUT /chapters/{id}/text` | `RevisionResponse` |
| 4 | `POST /chapters/{id}/beats` | `RevisionResponse` |
| 5 | `PUT /chapters/{id}/beats/order` | `RevisionResponse` |
| 6 | `PATCH /beats/{id}` | `RevisionResponse` |
| 7 | `DELETE /beats/{id}` | `DeletionResponse` |
| 8 | `POST /story-lines` | `RevisionResponse` |
| 9 | `PUT /story-lines/order` | `RevisionResponse` |
| 10 | `PATCH /story-lines/{id}` | `RevisionResponse` |
| 11 | `DELETE /story-lines/{id}` | `DeletionResponse` |
| 12 | `PUT /story-lines/{id}/node-order` | `RevisionResponse` |
| 13 | `POST /plan-nodes` | `RevisionResponse` |
| 14 | `PATCH /plan-nodes/{id}` | `RevisionResponse` |
| 15 | `DELETE /plan-nodes/{id}` | `DeletionResponse` |
| 16 | `POST /plan-nodes/{id}/text-refs` | `RevisionResponse` |
| 17 | `PUT /plan-nodes/{id}/text-refs/order` | `RevisionResponse` |
| 18 | `PATCH /text-refs/{id}` | `RevisionResponse` |
| 19 | `DELETE /text-refs/{id}` | `DeletionResponse` |
| 20 | `POST /time-nodes` | `RevisionResponse` |
| 21 | `PATCH /time-nodes/{id}` | `RevisionResponse` |
| 22 | `DELETE /time-nodes/{id}` | `CascadeDeletionResponse` |
| 23 | `PUT /time-nodes/{id}/location` | `RevisionResponse` |
| 24 | `POST /time-nodes/{id}/dissolve` | `RevisionResponse` |

响应模型自身也为具体结构：`RevisionResponse`（`revision: number`）、
`DeletionResponse`（`revision`、`deleted`）、`CascadeDeletionResponse`（另含
`cleared`）和 `DeleteImpact`（五个 number 计数）。生成文件中的 `[name: string]: unknown`
只位于响应 headers 索引签名，不是响应体类型。

### 3. `Work extends WorkDto` 断言是否有实际约束力

**通过。** `frontend/src/api/contract.ts` 未被修改，现有断言仍为：

```ts
type _WorkFitsTheTransportShape = Assert<Work extends WorkDto ? true : false>;
```

做了两次反证：

1. 临时新增 `frontend/src/api/__review_negctl.ts`，断言
   `Assert<Work extends WorkDto ? false : true>`；`npm run typecheck` 立即失败：
   `Type 'false' does not satisfy the constraint 'true'`。
2. 临时给 `frontend/src/types.ts` 的 `Work` 加入后端不存在的必填字段；
   `npm run typecheck` 失败，fixture 中明确报缺少该必填字段。

两次临时改动均已删除/还原，最终 `npm run typecheck` 再次通过。由此可确认该断言没有因 DTO 退化成宽泛索引签名而恒真。

### 4. 修改范围

**通过。** `git diff --name-only 5f9ce84^1 5f9ce84` 只有 `schema.ts` 与本研究记录；
`types.ts`、`contract.ts`、`session.tsx`、`withDeferredCards`、`withMockedPanels` 均未被本轮修改。

### 5. 是否偷偷接入写入

**通过。** `frontend/src/session.tsx` 仍只导入并调用 `fetchWork` 读取工作数据；未发现
POST/PUT/PATCH/DELETE 或其他写 API 调用。现有注释与实现保持阶段 0 的纯内存状态变更，design 3.4 阶段 1 未被提前接入。

### 6. 前端测试完整性

**通过。** `npm run verify` 全部通过：

- `api:check`：通过
- `typecheck`：通过
- `test:run`：15 个测试文件通过，**482 passed**
- `build`：成功

本轮 diff 未包含测试文件，因此没有删测试、改名、skip 或放松断言的迹象。

## 决策记录

- 采用“通过”结论：24 条 200 响应均为具体 schema 引用，且一致性检查与反证测试都有效。
- 不向后端报漏声明：未发现任何无类型 200 响应。
- 不要求修改 `contract.ts`：现有 `Work extends WorkDto` 断言已用负向编译实验确认确实咬合。
- 不要求接写入 API：本轮范围严格保持 DTO 重生成，写入接入留给 design 3.4 阶段 1。
