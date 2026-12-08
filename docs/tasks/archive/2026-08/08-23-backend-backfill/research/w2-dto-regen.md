# 波 2 收口：重新生成传输层 DTO

前端实现，2026-08-24。分支 `bb-fe-w2-regen-dto`（base `backend-backfill`）。

## 做了什么

`cd frontend && npm ci && npm run api:generate`，只重新生成 `src/api/schema.ts`：6 行删、1345 行增。`contract.ts` **未改**——`Work extends WorkDto` 那条断言重新生成后照样成立，`WorkDto` 仍解析到 `components["schemas"]["Work"]`（不是 `never`、不是 `any`），断言仍然是有效的绊线。

`npm run verify` 四步全绿：`api:check` ✓ / `typecheck` ✓ / 328 tests in 14 files ✓ / `build` ✓。

## 端点盘点：一条不少

后端 OpenAPI 现在 19 个 path、24 个 operation。逐条对上任务书的清单：

| 分组 | 期望 | 实到 | 端点 |
| --- | --- | --- | --- |
| 读 | 1 | 1 | `GET /work` |
| 章正文与节拍 | 5 | 5 | `PUT /chapters/{id}/text`、`POST /chapters/{id}/beats`、`PATCH /beats/{id}`、`DELETE /beats/{id}`、`PUT /chapters/{id}/beats/order` |
| 线 / 节点 / 对应正文 | 12 | 12 | story-lines 4（POST / PATCH / DELETE / PUT order）、plan-nodes 4（POST / PATCH / DELETE / PUT `/story-lines/{id}/node-order`）、text-refs 4（POST / PATCH / DELETE / PUT order） |
| 时间节点 | 6 | 6 | `POST /time-nodes`、`PATCH`、`DELETE`、`PUT /{id}/location`、`POST /{id}/dissolve`、`GET /{id}/delete-impact` |

且路径、方法、嵌套层数与 `write-api-contract.md` 的「逐线清单」逐字一致——包括 `node-order` 挂在线上而不是父节点上、`dissolve` 与 `DELETE` 是两条独立路由。**没有本该有却没有的端点。**

## 但是：23 条写端点的响应体在 OpenAPI 里全是无类型对象

生成物里，除 `GET /work` 外每一条的 200 响应都是：

```ts
"application/json": { [key: string]: unknown };   // 18 条，返回注解 dict[str, Any]
"application/json": { [key: string]: number };    // 5 条，返回注解 dict[str, int]（时间轴）
```

原因在 `backend/app.py`：这 23 条路由既没有 `response_model=`，也没有 `responses={200: {"model": ...}}`，FastAPI 只能从 `-> dict[str, Any]` 推出一个「任意键的对象」。

`GET /work` 恰好示范了可用的写法（`app.py:174`）：

```python
@app.get("/work", response_model=None, responses={200: {"model": Work}})
```

`response_model=None` 保证 FastAPI 不做响应过滤（`test_contract.py:181` 解释了为什么必须不过滤：过滤会把 `aggregate.py` 后加的键静默丢掉），`responses={200: {"model": ...}}` 单独把形状写进 OpenAPI 文档。两件事可以分开。

这与 `write-api-contract.md` 承诺的响应体对不上——那里写死了 `{revision}` / `{revision, deleted:[...]}` / `{revision, deleted, cleared:{...}}` 三种形状，`delete-impact` 还是一组计数。运行时后端确实返回这些，只是**没有声明**。后果落在 design 3.4 阶段 1（逐片写入）：前端接写入时拿不到 `revision` 与 `deleted` 的类型，只能在调用点手写断言——那正是 design 3.5 分两层想消灭的东西。

**未修**：改这个要动 `backend/app.py`，超出本条任务的可动范围，已上报协调端。
