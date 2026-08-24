# 生成的 DTO 现在断言不了任何东西 —— 后端没有响应模型

写给交叉评审与波 2。**这是后端的缺口，不是前端的选择**；按分工前端不动 `backend/`，所以只在这里记账并上报。

## 事实

`backend/app.py` 的 `get_work` 声明成 `-> dict[str, Any]`，整个 `backend/` 里没有一个 Pydantic `BaseModel`（`grep -rn BaseModel backend/` 为空）。因此 `/openapi.json` 里 `/work` 的 200 响应是：

```json
{ "type": "object", "additionalProperties": true, "title": "Response Get Work Work Get" }
```

任何生成器面对它只能吐出一个没有结构的开放对象。实际生成的 `frontend/src/api/schema.ts` 里就是：

```ts
content: {
    "application/json": {
        [key: string]: unknown;
    };
};
```

## 后果

父任务 design 3.5 要的是两层加一行类型层断言，价值写得很清楚：「生成的 DTO 与领域类型对不上时，`npm run typecheck` 当场红」。

现在断言不可能红：`{ [key: string]: unknown }` 是每一个 `Work` 都满足的类型，`Work` 少一个字段、`Beat.range` 变形、`Chapter.version` 消失——一律照过。**一个恒真的断言比没有断言更糟**，因为它看起来像保护。

`backend/tests/test_contract.py::test_top_level_shape_tracks_types_ts` 会挡住顶层键的漂移，但那是后端测试，而且只到顶层：`Beat` / `Chapter` 内部的字段不在它的覆盖里。

## 前端这一波做了什么

1. **生成链完整建起来了**，缺口填上的当天就自动变强，不需要回来重做：
   - `frontend/scripts/openapi.mjs` —— 导入 FastAPI app 导出 schema 再生成，不需要起服务。
   - `npm run api:generate` 重新生成；`npm run api:check` 在生成物与后端不一致时失败。
   - `npm run verify` = `api:check && typecheck && test:run && build`，就是给 CI 的那一条命令。
   - 已验证：手改一个字符，`api:check` 立刻失败。
2. `frontend/src/api/contract.ts` 里放了**两条**断言：
   - `_WorkFitsTheTransportShape` —— design 3.5 要的那条。今天恒真。
   - `_TransportShapeIsStillUntyped` —— **绊线**。它只在 DTO 仍是无结构开放对象时成立。后端一旦给 `GET /work` 加上响应模型，这一行**当场编译失败**，提示把它删掉、让上面那条真正生效。
3. `frontend/src/api/client.ts` 在边界处按 DTO 解析，并保留一个浅层运行时守卫，让形状不对时报「响应缺少 Work 需要的字段」，而不是三次渲染之后死在 `model.ts` 里。

## 要后端做的事

给 `GET /work` 一组 Pydantic 响应模型（`Work` / `Volume` / `Chapter` / `Beat` / `TimeNode` / `StoryLine` / `PlanNode` / `TextRef` / `Material`），`response_model=Work` 挂上去。改完后前端只需：

```bash
cd frontend && npm run api:generate   # schema.ts 长出真结构
# 删掉 contract.ts 里的 _TransportShapeIsStillUntyped，它已经编译失败了
```

在那之前，前后端形状一致这件事只由 `backend/tests/test_contract.py` 和肉眼保证。
