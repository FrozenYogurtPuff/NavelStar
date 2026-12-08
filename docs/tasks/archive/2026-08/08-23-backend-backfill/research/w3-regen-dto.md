# 波 3：重新生成 `schema.ts`，并核对写端点响应是否有类型

分支 `bb-fe-w3-regen-dto`，base `backend-backfill`。这是一条纯收口任务：把停在
`8b5faa4` 的生成物追平当前后端的 OpenAPI，不接任何写入调用。

## 做了什么

```
cd frontend && npm ci && npm run api:generate
```

`src/api/schema.ts` 从 365 行长到 1702 行（+1342 / -5）。删掉的 5 行不是内容变化，
是 `HTTPValidationError` / `NarrativePoint` 两个 component 在生成顺序里挪了位置。
`Work` 这个 component 本身**一个字段都没动**。

`npm run verify` 四步全绿：

| 步骤 | 结果 |
| --- | --- |
| `api:check` | `src/api/schema.ts matches the backend's OpenAPI document.` |
| `typecheck` | 通过（0 error） |
| `test:run` | 15 files / **482 passed** |
| `build` | `✓ built in 500ms`，`dist/assets/index-C5Uvo-m8.js 398.62 kB` |

`contract.ts` **没有改**，见下。

## `Work extends WorkDto` 仍然成立，而且不是空过

`typecheck` 绿只说明断言没红，说明不了断言还有没有咬合力——如果 `WorkDto` 退化成
`{[key: string]: unknown}`，`Work extends WorkDto` 会**恒真**地绿，断言就成了摆设。

所以补了一次反向对照：临时写入 `src/api/__negctl.ts`，把三元翻过来断言
`Work extends WorkDto ? false : true`，`tsc --noEmit` 立刻报

```
src/api/__negctl.ts(4,20): error TS2344: Type 'false' does not satisfy the constraint 'true'.
```

删掉该文件后 `tsc --noEmit` 重新退出 0。**断言是活的，`Work` 确实仍然装得进
`WorkDto`**，所以 `contract.ts` 不需要任何调整——后端 DTO 与 `types.ts` 没有分家。

上面那个 `__negctl.ts` 是一次性验证，已删除，不在提交里。

## 24 条端点的 200 响应逐条核对：全部有具体类型

判据是生成物里 `operations[<id>].responses[200].content["application/json"]` 必须解析成
`components["schemas"]["<Name>"]`，而不是 `unknown` / `Record<string, never>` /
`{[key: string]: unknown}`。全文件 `[key: string]: unknown` 出现 **0 次**（生成物里那
批 `[name: string]: unknown` 是 openapi-typescript 给每个响应加的 `headers` 索引签名，
与响应体无关）。

24 条全部 OK：

| # | 端点 | operationId 尾巴 | 200 类型 |
| --- | --- | --- | --- |
| 1 | `GET /work` | `get_work_work_get` | `Work` |
| 2 | `GET /time-nodes/{id}/delete-impact` | `..._delete_impact_get` | `DeleteImpact` |
| 3 | `PUT /chapters/{id}/text` | `put_chapter_text_...` | `RevisionResponse` |
| 4 | `POST /chapters/{id}/beats` | `post_beat_...` | `RevisionResponse` |
| 5 | `PUT /chapters/{id}/beats/order` | `put_beat_order_...` | `RevisionResponse` |
| 6 | `PATCH /beats/{id}` | `patch_beat_...` | `RevisionResponse` |
| 7 | `DELETE /beats/{id}` | `remove_beat_...` | `DeletionResponse` |
| 8 | `POST /story-lines` | `post_story_line_...` | `RevisionResponse` |
| 9 | `PUT /story-lines/order` | `put_story_line_order_...` | `RevisionResponse` |
| 10 | `PATCH /story-lines/{id}` | `patch_story_line_...` | `RevisionResponse` |
| 11 | `DELETE /story-lines/{id}` | `remove_story_line_...` | `DeletionResponse` |
| 12 | `PUT /story-lines/{id}/node-order` | `put_node_order_...` | `RevisionResponse` |
| 13 | `POST /plan-nodes` | `post_plan_node_...` | `RevisionResponse` |
| 14 | `PATCH /plan-nodes/{id}` | `patch_plan_node_...` | `RevisionResponse` |
| 15 | `DELETE /plan-nodes/{id}` | `remove_plan_node_...` | `DeletionResponse` |
| 16 | `POST /plan-nodes/{id}/text-refs` | `post_text_ref_...` | `RevisionResponse` |
| 17 | `PUT /plan-nodes/{id}/text-refs/order` | `put_text_ref_order_...` | `RevisionResponse` |
| 18 | `PATCH /text-refs/{id}` | `patch_text_ref_...` | `RevisionResponse` |
| 19 | `DELETE /text-refs/{id}` | `remove_text_ref_...` | `DeletionResponse` |
| 20 | `POST /time-nodes` | `post_time_node_...` | `RevisionResponse` |
| 21 | `PATCH /time-nodes/{id}` | `patch_time_node_...` | `RevisionResponse` |
| 22 | `DELETE /time-nodes/{id}` | `remove_time_node_...` | `CascadeDeletionResponse` |
| 23 | `PUT /time-nodes/{id}/location` | `put_time_node_location_...` | `RevisionResponse` |
| 24 | `POST /time-nodes/{id}/dissolve` | `post_time_node_dissolve_...` | `RevisionResponse` |

四个响应模型自身也都是具名结构，不是无类型对象：

- `RevisionResponse` = `{ revision: number }`
- `DeletionResponse` = `{ revision: number; deleted: string[] }`
- `CascadeDeletionResponse` = `{ revision: number; deleted: string[]; cleared: Cleared }`
- `DeleteImpact` = `{ timeNodes, planNodes, textRefs, chapters, cards }`（都是 `number`）

**没有一条需要报回后端。**

## 一处数目上的口径

派活文本一处写「23 条写端点」，另一处写「`GET /work`、`GET /time-nodes/{id}/delete-impact`，
加 22 条写端点」。实际是 **22 条写 + 2 条读 = 24 条**，与后一种说法逐字吻合，「23」是笔误。
上表按实际的 24 条列全。

## 边界

没有接任何写入调用（design 3.4 阶段 1 未排期）。没碰 `backend/**`、`types.ts`、
`withDeferredCards` / `withMockedPanels`。改动只有 `frontend/src/api/schema.ts` 一个生成物文件。
