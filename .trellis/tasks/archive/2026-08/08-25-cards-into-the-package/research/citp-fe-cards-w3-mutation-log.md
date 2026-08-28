# citp-fe-cards 波 3 · 卡片写入传输层：变异记录

本波**未完成**。规格 `wire-the-writes/research/write-path-contract.md` 不在树上，
写入机制（`writeQueue.ts` 与 `session.tsx` 的接线）一行未写。详见文末「阻塞」。

已交付的是**传输层**：`frontend/src/api/writes.ts` 的卡片端点包装 + 16 条测试。
这一层无论规格最后长什么样都不会变——它由后端端点与生成的 `schema.ts` 完全决定。

`npm run verify` 四步全绿，**559 → 575 tests**。

---

## 变异表

派工要求「每条新测试做一次变异并读报错，确认红的原因正是它要守的那件事」，
标准照上一条线（⑫）：它 12 条变异里自己判出两条「红了但红错了地方」。

**16 条变异，16 条红，全部是 `AssertionError`**——没有一条红在 TypeError、
ReferenceError 或「元素找不到」上。

| # | 变异 | 测试 | 红在哪 |
|---|---|---|---|
| 1 | `/concepts` → `/concept` | posts a concept | `url` `/api/concept` ≠ `/api/concepts` |
| 2 | 补丁体多带一个 `note` 键 | patches only the named fields | `body` 多出 `note: 'x'` |
| 3 | 关系 POST → PATCH | posts a relation | `method` `'PATCH'` ≠ `'POST'` |
| 4 | 关系补丁路径丢掉 id | patches a relation at its own id | `url` `/api/relations` ≠ `/api/relations/r1` |
| 5 | `timePointId ?? ""`（把「初始」的 null 压成空串） | writes 初始 as… | `body.timePointId` `""` ≠ `null` |
| 6 | 快照 DELETE 带上 `{}` 体 | drops one moment's version | `body` `{}` ≠ `undefined`、`contentType` 冒出 `application/json` |
| 7 | 存在区间两端都填 `?? null` | sends one existence end | `body` `{existsFrom:null,existsUntil:null}` ≠ `{existsUntil:null}` |
| 8 | `id = encodeURIComponent` → 恒等函数 | escapes ids | `url` `k/1 ?x` ≠ `k%2F1%20%3Fx` |
| 9 | 回程把 `deleted` 换成 `[]` | hands back the server's deleted list | `deleted` `[]` ≠ `['k1','rel1','rel2']` |
| 10 | 同上（关系） | deletes a relation the same way | `deleted` `[]` ≠ `['rel1']` |
| 11+12 | 删除守卫只剩 `revision === null`，不再查 `deleted` | refuses a 200 that has no deleted list / not all strings | `ok` `true` ≠ `false`（两条各自红） |
| 13 | 失败名改用状态码，不取后端的 `error` | carries the backend's own error slug | `kind` `'http_409'` ≠ `'card_constraint'` |
| 14 | unreachable 从 502–504 收成 `=== 502` | calls 503 unreachable | `kind` 不再是 `unreachable` |
| 15 | 抛出的原因换成固定文案 | calls a thrown fetch unreachable | `detail` `'写入失败。'` ≠ `'Failed to fetch'` |
| 16 | `revisionOf` 缺失时返回 0 而非 null | refuses a 200 with no revision | `ok` `true`/`revision: +0` ≠ `false` |

### 四条 diff 被省略的，单独复核过

`…(2)` / `…(3)` 这种折叠输出看不出红在哪个字段，所以 5 / 6 / 13 / 15 重跑一遍
读了完整 diff，确认差异行正是被守的那个键（上表「红在哪」列是复核后的结果，
不是从测试名推的）。

---

## 这一层为什么可以先做

派工把三件事定死了，它们都不依赖那份规格：

- 端点集合由后端决定，已核对齐：`POST/PATCH/DELETE /concepts`、`/relations`、
  `PUT /cards/{kind}/{id}/text`、`DELETE /cards/{kind}/{id}/snapshots/{tid}`、
  `PATCH /cards/{kind}/{id}/existence`，与 `session.tsx` 六个卡片变更函数一一对上；
- **请求体类型从 `operations[...]` 取，不手写**（派工原话）——文件里用一个
  `Body<O>` 条件类型把六个请求体全部抽出来，手写就是第二份说法；
- **不传 `failureMode`、不做整组端点**（`Concept`/`Relation` 无 `position`，已核）。

顺带把 `send` 拆成 `request` + `send` / `sendDeletion`：删除是唯一响应里不止
`revision` 的写入（`DeletionResponse` 带 `deleted`），不拆就要把「502–504 其实是
没人监听」「否则取后端的 error slug」这套判定抄第二遍。

`GET /concepts/{id}/delete-impact` **故意没做**：它喂的是「连带失效 N 条关系」
那个确认框，界面在规格第 7 节禁止本线触碰的文件里。没人调的端点没人测——这条
规矩是 `writes.ts` 自己在资料那段注释里立的。

---

## 阻塞（未完成的部分）

`research/write-path-contract.md` **不在仓库任何分支上**。全部 47 个分支逐个
`git ls-tree` 扫过；`wire-the-writes` 分支的 `.trellis/tasks/` 下只有 08-14 /
08-15 / 08-21 与 archive，没有它自己的任务目录。`design.md` 1.7 明确「不复述、
只指向」，所以树里也没有第二处写着这个机制。

已阻塞上浮三轮（`ask` thread `msg_d6af75b56e1c`，600s ×2 + 900s）并发过一条
`escalation`，均无回复。

**没做、也不该由我猜着做的三件事**（猜了就是 1.7 要防的第二份说法）：

1. **`failureMode` 的取值域**。卡片全走默认回滚我照办，但只要我给这个参数定了
   类型，就等于替正文/计划/时间轴另外三片写了契约。
2. **`writeQueue` 的粒度**：每片一条链 + 一个 epoch（资料现在的样子），还是全局
   一条链？这决定回滚的爆炸半径——一次卡片写入失败要不要连带回滚资料的乐观更新。
3. **资料迁不迁到新队列**。不迁，机制就有两份实现，正是 1.7 明令禁止的；迁，就
   动了资料的写入路径，是范围决定。

**规格到位后接手的人可以直接用的线索**：派工点名的两条证伪测试，在资料的写入
路径里都有现成原型——

- `session.tsx:963` `materialEpochRef`：回滚时自增，`send()` 前后各查一次；
- `writeMaterials` 的 `confirm` 回调：只在 `result.ok` 时推进
  `confirmedMaterialsRef`（注释原话：「`confirm` runs only when the service
  agreed, so `confirmedMaterialsRef` never drifts ahead of disk」）。

规格大概率就是把这一套抽成 `writeQueue.ts` 再给卡片复用。**但这是推测，不是规格。**

因此本任务 PRD 的主验收条——**改一段设定描述 → 刷新页面 → 改动还在**——到本波
结束仍不成立。卡片停在上一波交付的状态：读得到、刷新还在、改了不会存。
