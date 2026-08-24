# 写入 API 契约（波 2 三条线统一）

协调端定，2026-08-24。**三条线必须一致**，不许各发明一套。波 3 与 `08-15` 也照此。

## 通则

| 事 | 规则 |
| --- | --- |
| 新建 | `POST` 到父集合，body 含**前端生成的 ULID**。服务端只校验格式与唯一性 |
| id 重复 | 返回 **409**。这是唯一性校验，**不是**写入冲突保护，别把两件事混起来 |
| 部分更新 | `PATCH /<resource>/{id}`，body 全部字段可选 |
| 删除 | `DELETE /<resource>/{id}` |
| 重排 | **整组兄弟的完整顺序**，禁止「挪到第 N 位」。幂等、重放不漂，且把 `position` 唯一约束的中间状态挡在接口之外 |
| 冲突保护 | **没有**。不带 `expected_version`，不返回写入冲突 409 |
| 路径嵌套 | 只一层，且仅当父级用来标识子集合时才嵌套。**不许 `/parents/{pid}/children/{cid}`** |

## 请求体：只带这个端点要写的字段【2026-08-24 裁定】

契约里「完整 node」「完整 beat」指的是**服务端建这一行所需的全部字段**，不是 `types.ts` 里那个类型的全部字段。

所有写入模型用 `extra="forbid"`。多发字段返回 `invalid_request` / 422，**不静默忽略**。

具体地，`POST /plan-nodes` 的 body **不带 `textRefs`**：

- 新节点没有对应正文；真有也得走 `POST /plan-nodes/{node_id}/text-refs` 各自建行。
- 若服务端静默接受 `textRefs`，前端会得到「我发了、服务端回 200」而其实什么都没存的假象。
- 反过来，`forbid` 能当场挡住 `parentID` 这类拼写错；静默忽略则会让节点悄悄跑到根层去。**静默的错比响亮的错贵得多。**

**前端乐观更新手上那个对象要先剔除嵌套集合再发。** 这一条以前没写进契约，前端线只能靠撞 422 才发现——现在写死在这里。

同理适用于任何「父对象内嵌子集合」的形状：子集合一律走自己的端点。

## 响应形状

**所有写入返回 `{revision}`，外加客户端算不出来的东西——仅此而已。**

前端做乐观更新，它已经知道自己写了什么；派生值（`wordCount` 等）它自己能算（design 1.3）。回显整个 entity 等于给它两个真相。

| 写入类型 | 响应 |
| --- | --- |
| 创建 / 更新 / 重排 | `{revision}` |
| 删除（无级联） | `{revision, deleted: [id]}` |
| 删除（有级联） | `{revision, deleted: [...], cleared: {...}}` — 被清空引用的对象按类型分组给 id |

`deleted` 是必须的：前端要用它对齐乐观更新，级联范围它算不准。

## 逐线清单

### 正文与节拍

```
PUT    /chapters/{chapter_id}/text          {text}                          -> {revision}
POST   /chapters/{chapter_id}/beats         完整 beat（含 ULID、position）   -> {revision}
PATCH  /beats/{beat_id}                     可选 title/range/color/tailFollowing -> {revision}
PUT    /chapters/{chapter_id}/beats/order   {beatIds:[...]}                 -> {revision}
DELETE /beats/{beat_id}                                                     -> {revision, deleted:[id]}
```

### 故事计划

```
POST   /story-lines                         完整 line                        -> {revision}
PATCH  /story-lines/{id}                    可选 title/color                 -> {revision}
DELETE /story-lines/{id}                                                     -> {revision, deleted:[线与其全部节点、对应正文的 id]}
PUT    /story-lines/order                   {lineIds:[...]}                  -> {revision}

POST   /plan-nodes                          完整 node（含 lineId/parentId/position） -> {revision}
PATCH  /plan-nodes/{id}                     可选 title/body/timePointId      -> {revision}
DELETE /plan-nodes/{id}                                                      -> {revision, deleted:[整棵子树 id]}
PUT    /story-lines/{line_id}/node-order    {parentId: string|null, nodeIds:[...]} -> {revision}

POST   /plan-nodes/{node_id}/text-refs      完整 ref                          -> {revision}
PATCH  /text-refs/{id}                      可选 from/to/timePointId          -> {revision}
DELETE /text-refs/{id}                                                       -> {revision, deleted:[id]}
PUT    /plan-nodes/{node_id}/text-refs/order {textRefIds:[...]}              -> {revision}
```

**为什么节点重排挂在 `/story-lines/{line_id}/node-order` 而不是 `/plan-nodes/{parent_id}/children/order`**：根层节点的 `parentId` 是 `null`，没法出现在路径里。把 `parentId` 放进 body 就同时覆盖了根层与非根层，一条路由干完。

**计划节点没有跨 parent 移动。** 前端只有同级重排（`session.tsx:797` `reorderPlanNode` → `model.ts:317` `moveSiblingNode`）。不要造一个没人用的 move 接口。

### 时间轴

```
POST   /time-nodes                          完整 node（含 kind/parentId/position） -> {revision}
PATCH  /time-nodes/{id}                     可选 title/description            -> {revision}
PUT    /time-nodes/{id}/location            {parentId, orderedSiblingIds}     -> {revision}
POST   /time-nodes/{id}/dissolve                                              -> {revision}
GET    /time-nodes/{id}/delete-impact                                         -> 影响面计数
DELETE /time-nodes/{id}                                                       -> {revision, deleted:[...], cleared:{planNodes:[],textRefs:[],chapters:[],cards:[]}}
```

四条硬要求：

1. **`PATCH` 不许改 `parentId` / `position`。** 移动走 `location`——它跨 parent，不是纯重排，所以要「目标父级 + 该父级下的完整新顺序」一起给，仍然幂等全序。
2. **`dissolve` 与 `DELETE` 是两个独立路由**，不许合并成带 flag 的一个（`08-14` PRD:154）。解散只动分组，里面的时间点升到上一层原位，**快照与引用一律不碰**。
3. `delete-impact` 的响应里**卡片那两项恒为 0**（`08-15` 后端已推迟），但字段必须在——它回来时不该改本树。
4. **初始描述永不受删除影响**（`types.ts:159`）。

## 由实现方自己定的

路由挂哪个模块、用不用 `APIRouter` 分文件、领域函数怎么分层——自己定，在 `worker_done` 里说清楚即可。领域函数应当可以脱离 HTTP 直接测试。
