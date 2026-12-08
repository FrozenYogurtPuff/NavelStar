# 波 1 补评审：三片写入路由

- 被评审提交：`1595823e47be0d57b06cdcbe37cd77caaced91da`
- 评审范围：`frontend/src/api/contract.ts`、`frontend/src/api/writes.ts`、`frontend/src/api/writes.test.ts`
- 结论：**需返修**。实现当前请求路径与响应复用方式基本符合契约，但有 2 个可证伪的质量门缺口：PATCH 类型契约会漏掉两类后端漂移，新增请求测试会放过会被 `extra="forbid"` 拒绝的错误请求体。
- 评审者未修改实现或测试；下述变异均为临时修改，观察结果后已恢复。

## Findings

### F1 · 高：PATCH 类型契约会漏掉字段删除与“可选变必填”

**结论：确认，需返修。** 位置：`frontend/src/api/writes.ts:105-109`、`frontend/src/api/contract.ts:104-152`。

`Patch<O, Domain>` 用显式的 `?` 把生成物中的所有字段重新变成可选字段；`contract.ts` 对键只检查 `keyof PatchBody extends keyof Domain`，这是单向子集检查。因此：

1. 后端把一个 PATCH 字段从可选改成必填时，`Patch<>` 会把生成物里的必填信息抹掉；
2. 后端直接删掉一个仍应可写的字段时，键集合只会变小，单向子集仍成立。

这两种变化都会让服务端与前端契约分叉，却不会让本提交承诺的 `npm run typecheck` 变红。实际影响不是理论上的：若 `TimeNodePatch.title` 变成必填，未来只改 `description` 的请求会收到 422；若 `description` 被删，波 4 尚未出现的调用点无法在本波当天报警。

#### 变异证据

每次都先改后端模型、再执行 `npm run api:generate`，然后运行 `npm run typecheck`：

| 变异 | 观察 |
| --- | --- |
| 正向对照：`TimeNodePatch.description` 改名为 `details` | **红**，退出码 2；`contract.ts:119` 与 `:149` 的断言报 `Type 'false' does not satisfy the constraint 'true'` |
| `TimeNodePatch.title: str \| None = None` 改为必填 `title: str` | **仍绿**，退出码 0 |
| 删除 `TimeNodePatch.description` | **仍绿**，退出码 0 |

建议让 `Patch<>` 保留生成物的 required/optional 修饰，并对每个 PATCH 端点断言**完整且精确**的可写键集合，同时单独断言 PATCH 没有 required key。只证明“现存键都属于领域对象”不足以证明“应有键一个没少”。

### F2 · 中：新增传输测试没有守住严格请求体的完整键集合

**结论：确认，需返修。** 位置：`frontend/src/api/writes.test.ts:321-336`、`:419-430`；相同的部分匹配还出现在 `:284-298`、`:338-346`、`:360-399`、`:403-443`。

后端请求模型是 `extra="forbid"`，所以请求体应按完整对象或完整键集合断言。当前若干测试只用 `toMatchObject`，或只断言某个禁用键不存在，因而会放过少字段或多字段的错误请求。

#### 变异证据

| 临时错误实现 | 对应测试观察 |
| --- | --- |
| `createPlanNode` 不再发送传入 body，改发 `{}` | `posts a plan node to the flat collection, body as handed` **仍绿**（1 passed）——空对象天然“不含 `textRefs`” |
| `patchTimeNode` 在正确 body 上额外注入 `parentId: null, position: 0` | `patches title and description only — moving is a different route` **仍绿**（1 passed）——嵌套 body 的 `toMatchObject` 忽略额外键 |
| 正向对照：`createPlanNode` 在正确 body 上注入 `textRefs: []` | **红**；`writes.test.ts:335` 的 `not.toContain("textRefs")` 明确失败 |

因此，“`POST /plan-nodes` 不带 `textRefs`”这一条有真实保护，但“创建体仍完整”没有；时间轴 PATCH 的“不带 `parentId` / `position`”则只有类型断言，传输测试没有保护实际发出的 JSON。建议对所有新包装函数的 `sent(spy)` 或至少 `sent(spy).body` 使用 `toEqual`，逐项列出完整请求体；删除响应测试可保留现有精确结果断言。

## 必查清单逐项结论

1. **死代码 — 确认。** 对 `frontend/src` 的 grep 未发现删节拍、节拍重排、故事线增删、`PATCH /work` 或 `GET /time-nodes/{id}/delete-impact` 的客户端包装函数；这些缺席路由已在 `writes.ts:37-59` 按 design 5.3 记账。提交新增的正文/节拍、计划树、时间轴函数目前只有测试调用，但分别已明确分配给 `implement.md` 波 2、波 3、波 4，因此不是无主端点。
2. **类型从生成物取 — 部分确认，需按 F1 返修。** 所有新增 create/order/location body 都走 `Body<O>`；PATCH 的键也从 `Body<O>` 来。后端字段改名的正向变异确实令 typecheck 变红，但字段删除和 optional→required 仍为绿，尚未达到“后端写入模型一变就当场红”的验收强度。
3. **没有另写删除套件 — 确认。** `DeletionResult<Extra>` 与同一个 `sendDeletion` 被卡片、计划节点、对应正文、时间节点删除共用；时间轴通过 `CascadeResult = DeletionResult<{ cleared: ClearedRefs }>` 扩展，没有 fork 第二套解析或错误措辞。
4. **请求体只带端点字段 — 实现确认，测试需按 F2 返修。** 当前 `createPlanNode` 原样发送生成的 `PlanNodeCreateBody`，该类型与类型断言均排除 `textRefs`；注入 `textRefs` 的变异会红。但空 body 变异仍绿，测试没有证明其余必需字段存在。
5. **时间轴 PATCH 不带移动字段 — 实现确认，测试需按 F2 返修。** `TimeNodePatchBody` 由对应 schema 操作取键，`contract.ts:162-164` 明确排除 `parentId` / `position`，当前函数也只转发 body；但实际发送层注入这两个键的变异没有让命名为该契约的测试变红。
6. **资料三函数收编生成类型 — 确认。** `MaterialCreateBody` 走 `Body<"post_material_materials_post">`，`MaterialPatch` 走生成操作键的 `Patch<>`，`createMaterial` 的逐字段 body 受前者约束；`deleteMaterial` 没有请求体，因此无 body 类型可取。
7. **过期注释 — 确认。** “材料路由尚未进入生成 schema / 仍需手写类型”的旧注释已删除，文件头改为当前契约与缺席路由记账。
8. **测试守真东西 — 部分确认，需按 F2 返修。** 正文精确 body、节拍 `range: null`、解散独立路由、删除 `deleted/cleared` 等断言有可观察对象；`textRefs` 注入也能红。但计划节点空 body 与时间轴 PATCH 额外移动字段都能保持绿，不能据此通过本门。

## 验证与对照

- `cd frontend && npm ci`：通过，0 vulnerabilities。
- 基线 `npm run typecheck`：通过。
- 基线 `npm run test:run -- src/api/writes.test.ts`：33/33 通过。
- 无行为重构对照：把 `const id = encodeURIComponent` 等价改成包装函数后，`writes.test.ts` 仍 33/33 通过；测试未绑死实现形状。
- 完整 `cd frontend && npm run verify`：通过；OpenAPI 生成物一致，typecheck 通过，19 个测试文件共 648/648 通过，Vite build 通过。
- 所有变异恢复后再次运行 typecheck 与 `writes.test.ts`：通过；写报告前工作区无实现/测试差异。
