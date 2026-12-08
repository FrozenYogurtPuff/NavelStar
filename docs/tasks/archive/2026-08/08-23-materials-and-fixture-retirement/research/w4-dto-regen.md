# 波 4 DTO 重新生成 —— 前端核对报告

日期：2026-08-25 ｜ 分支：`bb-fe-w4-regen-dto`（base `backend-backfill`）

## 做了什么

```
cd frontend && npm ci && npm run api:generate && npm run verify
```

`npm run verify` 四步全绿：

| 步骤 | 结果 |
| --- | --- |
| `api:check` | `src/api/schema.ts matches the backend's OpenAPI document.` |
| `typecheck` | `tsc --noEmit` 无输出 |
| `test:run` | 16 files / **502 passed** |
| `build` | `✓ built in 517ms`（402.30 kB / gzip 123.39 kB） |

## `contract.ts` 未改动

`Work extends WorkDto` 那条真断言**仍成立**，`contract.ts` 一个字没动。

原因在 diff 里看得很清楚：`git diff --numstat` 是 `266 0 frontend/src/api/schema.ts` ——
**纯增量，零删除**。波 4 只往 OpenAPI 里加了新路径与新 schema，既有的
`components["schemas"]["Work"]` 一行没变。`title: string` 早在波 4 之前就已经在
DTO 与 `src/types.ts` 双边存在（`types.ts:264`），所以 `PATCH /work` 上线并没有
让两边分家。

## 五条新端点的 200 响应类型

后端确实用了 `response_model=None` + `responses={200: {"model": X}}`，
**五条全部生成出具体类型，没有一条是无类型对象**：

| 端点 | operation id | 200 响应类型 |
| --- | --- | --- |
| `POST /materials` | `post_material_materials_post` | `RevisionResponse` |
| `PATCH /materials/{id}` | `patch_material_materials__material_id__patch` | `RevisionResponse` |
| `DELETE /materials/{id}` | `remove_material_materials__material_id__delete` | `DeletionResponse` |
| `PUT /materials/order` | `put_material_order_materials_order_put` | `RevisionResponse` |
| `PATCH /work` | `patch_work_work_patch` | `RevisionResponse` |

新增的 component schema 都是实体结构，不是 `Record<string, never>` / `unknown`：

```ts
RevisionResponse: { revision: number };
DeletionResponse: { revision: number; deleted: string[] };

MaterialCreate:   { id: string; position: number; title: string;
                    useWhen: string; body: string };   // useWhen/body 有 default ""
MaterialPatch:    { title?: string | null; useWhen?: string | null;
                    body?: string | null };            // 三段式局部更新
MaterialOrder:    { materialIds: string[] };
WorkPatch:        { title: string };
```

**结论：没有一条需要退回后端补声明。**

## 顺带记下的两点（不改，只记账）

1. 四条资料写路由 + `PATCH /work` 都带 `query.package?: string | null`，
   与既有写路由一致，前端将来接线时不需要新的 package 传参约定。
2. `MaterialPatch` 三个字段都是 `?: T | null`，即"未传"与"显式清空"在 DTO
   层面**不可区分**。前端真正接线时（design 3.4 阶段 1，本轮未排期）需要确认
   后端对 `null` 的语义；此处只作记录，不做推断。

## 明确没碰

- 没接任何写入调用（design 3.4 阶段 1 未排期）
- 没改 `backend/**`、没改 `types.ts` 语义
- 没动 `withDeferredCards` / `withMockedPanels`
- 没合并、没碰 `main`
