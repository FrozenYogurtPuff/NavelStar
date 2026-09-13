# 波 1 第二轮评审（复审返修）：三片写入路由

**通过。**

- 被复审提交：`1c9862c1c3db1027a05b80ae6e7ce7940972565e`（返修）；上一轮被评对象：`1595823`
- 第一轮报告：`git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/review-w1-write-routes.md`
- 复审范围：`frontend/src/api/contract.ts`、`frontend/src/api/writes.ts`、`frontend/src/api/writes.test.ts`
- 一句话结论：第一轮的两个 Finding 都**已修**，且修的是根因不是症状——第一轮那四条会漏的变异逐条重做全部当场红，回退修复后又逐条恢复静默。返修新加的 16 条契约断言与 20 条传输断言**每一条都单独证伪过**，不存在「加了一批同样不会失败的检查」。
- 评审者未改动任何实现或测试；下列变异均为临时修改，观察后已全部恢复，收尾时 `git diff 1c9862c` 为空。

---

## 一、逐条回应第一轮的 Finding

### F1 · 高：PATCH 类型契约会漏掉字段删除与「可选变必填」——**已修**

改法两处，缺一不可：

1. `writes.ts:113-117`，`Patch<>` 去掉自带的 `?`，改成同态映射，原样保留生成物的 required/optional；
2. `contract.ts:88-184`，键检查从单向 `keyof Body extends keyof Domain` 换成逐字写死的精确集合（`Same<>`，双向可赋值），并为每个 PATCH 端点补上「没有任何必填键」（`Empty<RequiredKeys<>>`）。

创建体的同一个洞（`Domain extends Body` 在删字段时照样成立）也一并补了精确键集合——这一步不做，等于把盲区从补丁体挪到创建体。

#### 第一轮那两条漏网变异，本轮重做

每次都真改后端模型 → `npm run api:generate` → `npm run typecheck`：

| 变异 | 第一轮 | 本轮 | 报错处 |
| --- | --- | --- | --- |
| `TimeNodePatch.title` 可选 → 必填 | **绿（漏）** | **红** rc=2 | `contract.ts:184` `_TimeNodePatchIsAllOptional` |
| 删掉 `TimeNodePatch.description` | **绿（漏）** | **红** rc=2 | `contract.ts:172` `_TimeNodePatchKeys` |
| 正向对照：`description` 改名 `details` | 红 | **红** | `:172` + `:213` |
| 无行为对照：后端只加一行注释 | — | **绿** rc=0 | — |

注意第一条只有 `_TimeNodePatchIsAllOptional` 报错、键集合断言不响——这正说明两条断言各管各的，不是互相顶替。

#### 把修复回退掉，漏网变异必须重新静默

| 回退 | 同时施加的漂移 | 观察 |
| --- | --- | --- |
| `Patch<>` 的 `?` 加回去 | `TimeNodePatch.title` 变必填 | **绿** rc=0 —— 修复本身在承力 |
| 键检查换回单向 `extends` | 删掉 `TimeNodePatch.description` | **绿** rc=0 —— 同上 |

#### 扩展变异（第一轮没做的方向，逐条确认）

| 变异 | 观察 | 报错处 |
| --- | --- | --- |
| `TimeNodePatch` 新增键 `color` | 红 | `:172` `_TimeNodePatchKeys` + `:213` |
| 删掉 `TimeNodeCreate.description` | 红 | `:110` `_TimeNodeCreateBodyKeys`（另 `writes.test.ts:479`） |
| `MaterialPatch.useWhen` 可选 → 必填 | 红 | `:180`（另 `VariantA.tsx:1289/:1318` 两个调用点） |
| 删掉 `BeatPatch.color` | 红 | `:163` |
| `BeatPatch.title` 可选 → 必填 | 红 | `:181` |
| 删掉 `PlanNodePatch.body` | 红 | `:166` |
| `PlanNodePatch.timePointId` 可选 → 必填 | 红 | `:182` |
| 删掉 `TextRefPatch.to` | 红 | `:169` |
| `TextRefPatch.timePointId` 可选 → 必填 | 红 | `:183` |
| `PlanNodeCreate` 新增键 `note` | 红 | `:101` + `:135` |
| `TextBody`（章节正文）新增键 | 红 | `:90` + `:154` |
| `MaterialCreate` 新增键 | 红 | `:92` + `:118` |
| `BeatBody`（创建体）新增键 | 红 | `:95` + `:120` |
| `TextRefCreate` 新增键 | 红 | `:107` + `:122` |
| `TimeNodePatch.title` 改类型 str→int | 红 | `:213` `_TimeNodePatchTakesTimeNodeValues` |
| `BeatPatch.color` 改类型 | 红 | `:198` |
| `MaterialPatch.body` 改类型 | 红 | `:193` |
| `PlanNodePatch.title` 改类型 | 红 | `:203` |
| `TextRefPatch.timePointId` 改类型 | 红 | `:208` |
| `TimeNodePatch` 的键**全部删光** | 红 | `:172` + `:213` |

最后一条是专门冲着真空写的：`Empty<RequiredKeys<T>>` 在 `T` 没有任何键时会真空为真。这个真空**利用不了**——键集合断言先一步红。两条断言互为补丁，这一点是站得住的。

### F2 · 中：新增传输测试没有守住严格请求体的完整键集合——**已修**

所有请求断言改成对整个 `sent(spy)` 做 `toEqual`（`url` / `method` / `body` / `contentType` 一起），既有卡片测试里同形状的三处一并收口。

#### 第一轮那两条漏网变异，本轮重做

| 临时错误实现 | 第一轮 | 本轮 |
| --- | --- | --- |
| `createPlanNode` 改发 `{}` | **绿（漏）** | **红**，点名 `posts a plan node to the flat collection, body as handed` |
| `patchTimeNode` 注入 `parentId: null, position: 0` | **绿（漏）** | **红**，点名 `patches title and description only — moving is a different route` |
| 无行为对照：`const id = encodeURIComponent` 改成包装函数 | 绿 | **绿** 33/33 |

---

## 二、返修**自己新加的检查**能不能失败（本轮重点）

第一轮的教训是「加了一批不会失败的检查」也能看起来像修好了。所以对返修引入的每一条新断言都单独做了一次证伪。

### 2.1 类型层：断言的两个方向都验过

`contract.ts` 本轮新增 11 条键集合断言 + 5 条「无必填键」断言。**16 条全部被至少一次变异单独驱红**（见上表：`:90 :92 :95 :101 :107 :110` 六条创建/正文键集合，`:160 :163 :166 :169 :172` 五条补丁键集合，`:180 :181 :182 :183 :184` 五条无必填键）。

同时把断言里**写死的期望列表**本身当作被测对象：

| 变异 | 观察 |
| --- | --- |
| `_TimeNodePatchKeys` 期望列表少写 `description` | **红** `:172` |
| `_MaterialPatchKeys` 期望列表多写 `color` | **红** `:160` |
| `_PlanNodeCreateBodyKeys` 期望列表少写 `timePointId` | **红** `:101` |

也就是说 `Same<>` 在「少一个」和「多一个」两个方向都会红，不是只挡一边。

再加一份独立探针（临时文件，观察后已删）直接测三个类型工具本身：

| 探针 | 期望 | 观察 |
| --- | --- | --- |
| `Same<"a"\|"b", "b"\|"a">` | 绿 | 绿 |
| `Same<"a"\|"b", "a">` | 红 | **红** |
| `Same<"a", "a"\|"b">` | 红 | **红** |
| `Empty<RequiredKeys<{a?: string; b?: number}>>` | 绿 | 绿 |
| `Empty<RequiredKeys<{a: string}>>` | 红 | **红** |
| `Empty<RequiredKeys<{a?: string; b: number}>>` | 红 | **红** |
| `Same<keyof TimeNodePatchBody, "title"\|"description">` | 绿 | 绿（形状确认） |
| `Same<RequiredKeys<PlanNodeCreateBody>, "id"\|"lineId"\|"parentId"\|"position"\|"title"\|"body">` | 绿 | 绿（**必填集合非空**，`Empty<>` 那条不是在空集上真空成立） |

`RequiredKeys` 的取值在真实类型上非空这一点是特意确认的——第一轮踩的正是「断言量化在空集合上」。

### 2.2 传输层：每一条收紧过的断言各挨一次错误实现

一次一条错误实现，跑 `writes.test.ts`，看是不是**被点名的那条**红（结果一律 `1 failed | 32 passed`，除非该实现被多条测试共用）：

| 错误实现 | 被点名的测试 |
| --- | --- |
| `saveChapterText` 多带一个键 | `puts the whole chapter text at the chapter's own route` |
| `createBeat` 漏发 `color` | `posts a beat under its chapter, with the id the client generated` |
| `patchBeat` 多带一个键 | `patches a beat at its own id...` + `sends a beat that could not be placed...`（两条共用实现） |
| `createPlanNode` 改发 `{}` | `posts a plan node to the flat collection, body as handed` |
| `patchPlanNode` 多带一个键 | `patches a plan node at its own id` |
| `reorderPlanNodes` 多带一个键 | `reorders by sending one parent's complete order, root included` |
| `createTextRef` 漏发 `timePointId` | `posts a 对应正文 under its node...` |
| `patchTextRef` 多带一个键 | 同上 |
| `createTimeNode` 漏发 `description` | `posts a time node to the flat collection` |
| `patchTimeNode` 注入 `parentId`/`position` | `patches title and description only — moving is a different route` |
| `relocateTimeNode` 多带一个键 | `moves a node by naming the new parent and that parent's whole order` |
| `dissolveTimeNode` 带上请求体 | `dissolves through its own route, not a flag on delete` |
| `sendDeletion` 带上请求体 | 四条删除类测试同时红（共用实现） |
| `createRelation` 漏发 `description`（本次收口的卡片测试） | `posts a relation to /relations` |
| `putCardText` 多带一个键（本次收口） | `writes 初始 as timePointId null and a version as...` |
| `deleteConcept` 带请求体（本次收口） | `hands back the server's deleted list, not just the revision` |
| `deleteCardSnapshot` 改用 POST | `drops one moment's version at its own route, with no body`（证明 `method` 这一维在承力） |
| `send` 不再带 `Content-Type` | 12 条同时红（证明新加的 `contentType` 这一维在承力） |

新引入的 `contentType` 维度不是装饰，`method` 也没有因为并进 `toEqual` 而丢——最后两行是专门为此设计的对照。

### 2.3 断言总量没有偷偷缩水

`expect(` 从 58 条降到 48 条，`it(` 仍是 33 条。差额全部来自把原先分开写的 `.url` / `.method` / `.body` 三条并成一条整对象 `toEqual`——合并后的断言严格更强（多覆盖了 `contentType`，且对多余键敏感），2.2 的逐条证伪把每一维都单独验过了。没有任何一条检查被删掉。

---

## 三、返修有没有带来新问题

**没有发现。**

- **运行期零改动。** `writes.ts` 的实质改动只有 `Patch<>` 里去掉一个 `?`（纯类型）＋一段注释；`contract.ts` 全是 `type` 声明，不进 bundle；`writes.test.ts` 只改断言。`vite build` 产物哈希与返修前一致（`index-DUYHTEL7.js`）。
- **「为了修 A 而动了 B」的检查点：`Patch<>` 去掉 `?` 会不会误伤现有调用点？** 不会——生成物里五个补丁体的字段当前全是可选，同态映射如实保留，`npm run verify` 全绿。而当后端真的把某个补丁字段改成必填时，红的不只是契约断言，连 `VariantA.tsx:1289/:1318` 这些调用点也一起红（M13 观察到）。这是修复想要的方向，不是回归。
- **`_PlanNodeCreateTakesNoNestedRefs` 与 `_TimeNodePatchCannotMoveANode` 现在被精确键集合逻辑蕴含**，属于冗余。提交注释给了保留理由：它们能挡住「把期望列表放宽以求绿」这种改法，并且把规则连同原因写在了断言旁边。这个理由成立，不算死代码。
- **资料三函数确认不是缺口。** 专门试了 `createMaterial` 漏发 `useWhen`（全仓唯一一处手工拼装的 body）：`typecheck` 红（`writes.ts:331`），`materials.test.tsx` 也红。有守。

---

## 四、残留（不阻塞本轮，建议单开一件）

### R-1 · 中：卡片那三个 PATCH 体仍在 F1 的盲区里

F1 的修复覆盖了 11 个写入体（6 个创建/正文 + 5 个补丁），`contract.ts` 里**没有任何断言**的还有 6 个，全是卡片侧：`ConceptCreateBody`、`ConceptPatchBody`、`RelationCreateBody`、`RelationPatchBody`、`CardTextBody`、`CardExistenceBody`。

对它们逐条试了第一轮那四种漂移：

| 变异 | 观察 | 被谁挡住 |
| --- | --- | --- |
| 删掉 `ConceptPatch.type` | **绿 rc=0** | **无人守** |
| 删掉 `RelationPatch.aId` | **绿 rc=0** | **无人守** |
| 删掉 `CardExistencePatch.existsFrom` | **绿 rc=0** | **无人守** |
| 删掉 `ConceptCreate.description` | 红 | `writes.test.ts:81`、`session.tsx:972` 的对象字面量 |
| `ConceptPatch.title` 可选 → 必填 | 红 | `writes.test.ts:184` 传 `{}`、`session.tsx:990` |
| `ConceptPatch.title` 改类型 | 红 | 测试与调用点 |

所以卡片侧只剩**「删字段」**这一种漂移完全静默，而 `patchConcept` / `patchRelation` / `patchCardExistence` 三个都有活调用点（`session.tsx:990 / :1110 / :1397`）——后果是运行期 422，编译期一声不响。这正是 F1 的形状。

**为什么判为残留而非返修不合格：** 卡片写入来自 `ec16f0d`，不在第一轮的评审范围内，本次提交也没有把它变坏。但提交自己为 F2 越界进卡片测试时写下的理由是「同一条规矩不该在同一个文件里只执行一半」——同一句话对 F1 同样成立，而 `contract.ts` 现在恰好是只执行了一半。另外提交信息里「schema 层 23 种改法逐个试，全红」这句要读作「本次钉住的那 11 个体的 23 种改法」，卡片体不在其中。建议按同样的写法给这 6 个体补上精确键集合，三个补丁体再补「无必填键」。

### R-2 · 低：四条旧卡片测试没跟上新写法

`writes.test.ts:93-102`（`patchConcept`）、`:130-137`（`patchRelation`）、`:171-180`（`patchCardExistence`）、`:182-187`（转义）仍是分开断 `.url` / `.method` / `.body`，没有并成整对象 `toEqual`。文件头新立的规矩是「**请求体**一律断言完整键集合」，这一条它们没破（三处 body 都是 `toEqual`，`extra="forbid"` 的防线完好）。差别只在 `patchCardExistence` 那条没断 `method`、四条都没断 `contentType`。纯一致性问题。

---

## 五、第一轮必查清单里「部分确认」的两项，现在的结论

| 项 | 第一轮 | 本轮 |
| --- | --- | --- |
| 2 · 类型从生成物取，后端一改就当场红 | 部分确认（删字段、可选变必填仍绿） | **确认**——四类漂移（改名 / 删字段 / 加字段 / 改类型 / 可选变必填）在 11 个被钉住的体上逐个试过，全红；无行为对照保持绿 |
| 4 · 请求体只带端点字段 | 实现确认，测试待修 | **确认**——创建体发空对象、漏字段、多带键都会红 |
| 5 · 时间轴 PATCH 不带移动字段 | 实现确认，测试待修 | **确认**——注入 `parentId`/`position` 当场红，类型侧另有 `:172` 与 `:227` 两道 |
| 8 · 测试守的是真东西 | 部分确认 | **确认**——20 条传输断言逐条证伪 |

第 1、3、6、7 项第一轮已确认，本次提交未触及，结论不变。

---

## 六、验证与对照

- `cd frontend && npm ci`：通过，0 vulnerabilities。
- `cd frontend && npm run verify`：**全绿**——`api:check` 生成物与后端一致、`tsc --noEmit` 通过、19 个测试文件 648/648 通过、`vite build` 通过。（返修前后各跑一次，结果相同。）
- 反向变异总计：类型层 30 次（含 2 次「回退修复」对照、3 次期望列表自证、9 项类型工具探针），传输层 19 次（含 1 次无行为对照）。
- 所有变异恢复后：`git status --porcelain` 无输出，`git diff 1c9862c --stat` 为空——工作区与被评提交逐字节一致。
- 本轮唯一写入的文件是本报告；另按开工要求补了未纳入版本管理的 `.trellis/.developer`。
