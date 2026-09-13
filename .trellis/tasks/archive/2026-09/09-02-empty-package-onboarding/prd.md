# 波1：空包开工引导 + 新建章接线

父任务：`.trellis/tasks/archive/2026-09/09-02-new-work-and-chapter`

## Goal

`python3 -m backend.seed <路径>`（不带 `--sample` / `--stress`）造出来的**空包**，
今天打开是「白着、且点一下就 404」。这一波让作者能在里面**起名、建第一条故事线、建第一章**，
并把 `VariantAWrite.tsx:372` 那个纯装饰的 `+新建章` 接上真写入。

## 行号对照（重要）

派工单里的行号取自 `main d035e74`，本树 `26003c2` 上已经偏移。**照本树的读：**

| 派工单（main） | 本树 `26003c2` | 是什么 |
| --- | --- | --- |
| `session.tsx:469` | **`session.tsx:625`** | `work.lines[0]?.id ?? null` —— 这一步没问题 |
| `session.tsx:460` | **`session.tsx:617`** | 返回类型上那句 `/** Null here, spelled "" … */` |
| `session.tsx:497` | **`session.tsx:671`** | `useState(initial.lineId ?? "")` ← **`null` 变 `""` 的唯一转换点** |
| `session.tsx:102` | **`session.tsx:124`** | `Session.lineId: string`；理由注释在 `:116-123` |
| `app.py:604` | **`app.py:385`** | `POST /story-lines`（现成） |
| `VariantAWrite.tsx:372` | 同 `:372` | `+新建章`，只有 `type="button"` 和样式，**没有 `onClick`** |

## 404 是怎么发生的（已核，不必重验）

`VariantA.tsx:539` 的 `<InsertSlot edge position={0} …/>` **无条件渲染**，
列表空的时候它照样在 → `onInsert(0)` → `VariantA.tsx:746`
`session.insertPlanNode(activeLineId, …)`，而 `activeLineId = focusNode?.lineId ?? lineFilter`，
`lineFilter` 初值就是 `session.lineId` = `""` → `createPlanNode({ lineId: "" })` →
`POST /plan-nodes` → 后端 `plan.py` `_require(conn, "story_line", "", …)` → **404 `no such story line`**。

## Requirements

### R1　空包不再能发出一个 `lineId === ""` 的写入

堵在哪由设计定（见 `design.md` 岔路 A），但**结果必须是：空包上任何插入动作都发不出请求**，
且界面给得出下一步（「先建一条故事线」）。

> **静默的空操作和悄悄失败的写入，在屏幕上是同一个样子。** ——所以 R1 的判据盯的是
> **请求形状**（有没有发、发的 body 长什么样），不是屏幕上那句话。

### R2　起作品名

`PATCH /work`（后端现成，`app.py:327`）。**前端包装不存在**，要新写。

### R3　建第一条故事线　【纯前端】

`POST /story-lines`（后端现成，`app.py:385`）。**前端包装不存在**，要新写。
建完要切过去——`session.lineId` 指向新线。

### R4　建第一章　【后端 Pi + 前端 Claude】

**后端根本没有建章这件事**：`chapters` 只有 `PUT /{id}/text`、`POST /{id}/beats`、
`PUT /{id}/beats/order`、`PUT /{id}/beat-ranges` 四条，`manuscript.py` 里也没有 `create_chapter`。
所以这一条是**新端点 + 存储 + 前端**三段。

### R5　`+新建章` 接线

`VariantAWrite.tsx:372`。今天它没有 `onClick`，自 `1427d33` 起就是装饰。

### R6　新章在侧栏看得见

**这条派工单里没有，是本轮查出来的。**
`VariantAWrite.tsx:124-136` 只遍历 `volumes.map`，再按 `volumeId === volume.id` 过滤 ——
**卷外的章一行都不渲染**。而 `pickers.ts:126-129` 反过来，明确写着
「Chapters outside any known volume stay reachable rather than vanish」。
空包里一个卷都没有，所以第一章**无论挂不挂卷，都要先把这个分歧解决掉**，
否则建章会成功、落库、然后在屏幕上消失——比 404 更难查。
处理口径见 `design.md` 岔路 B。

## Acceptance Criteria

每条都写成「**让 X 发生，测试必须红**」。只写「加一条关于空包的断言」不算数。

- [x] **AC1**　空包渲染计划页，点第 0 个插入位：**一个 `POST /plan-nodes` 都没有发出**。
      **红法**：把 R1 的守卫去掉，让 `insert` 恢复无条件调用 →
      这条必须红，且**红在「发出了一个 `body.lineId === ""` 的 POST」上**，不是红在文案上。
- [x] **AC2**　空包上改作品名 → 发出 `PATCH /work`，body 为 `{ title: <新名> }`。
      **红法**：把 R2 的 `send` 换成只改本地 state 的 no-op → 必须红在「一个请求都没发过」。
- [x] **AC3**　空包上建故事线 → 发出 `POST /story-lines`，body 带 `id`/`position`/`title`/`color`；
      **且 `session.lineId` 随即指向新线**。
      **红法**：把「建完切过去」那一句去掉 → 必须红在 `session.lineId` 仍不是新线的 id。
- [x] **AC4**　后端建章端点：落库、bump revision、返回 `revision`；
      位置越界按 `plan.py` `_insert_at` 的既有口径**拒绝而不是夹**（两边规则只该有一份）；
      空 id 拒绝。
      **红法**：把 id 校验去掉 → 「空 id 建章」那条必须红；把越界改成夹 → 越界那条必须红。
- [x] **AC5**　`+新建章` 按下去 → 发出建章请求，且 `session.chapterId` 指向新章。
      **红法天然存在**：今天这个按钮没有 `onClick`，**这条测试写完先是红的**，接上才绿。
      红态就是当前形态，不需要人为造。
- [x] **AC6**　空包上建完第一章，**侧栏里点得到它**。
      **红法**：把 R6 的渲染分支去掉 → 必须红在「侧栏里找不到这一章」。
- [x] **AC7**　空包上，起名 / 建线 / 建章三个入口都在。
      **红法**：把空态分支（`VariantAWrite.tsx:118-119` 那一支及其本波扩写）删掉 → 必须红。
- [x] **AC8**　`frontend`：`npm run verify` 全绿（api:check / typecheck / 全量测试 / build）。
      `backend`：`ruff` 干净、`mypy` 无 issue、`pytest` 全过。

- [x] **AC9**　空包上建完故事线，点第 0 个插入位 → **恰好一条** `POST /plan-nodes`，
  `body.lineId` 是新线的 id。红法：去掉建线到计划页活动线的同步，必须红在「一条都没发」。
  **与 AC1 成对**：AC1 管「没有线时不发」，AC9 管「有线了就得发」；只有 AC1 时，
  一个「永远不发」的守卫也能绿。（2026-09-02 评审 F1 补，[[fe-s1234-rework-r1.md]]）
- [x] **AC10**　非空包里 `+新建章` 落在**当前章那一卷**：`body.volumeId` 是当前章的 volumeId，
  `position` 是当前章 position + 1；没有当前章 / 当前章本就在卷外 → `volumeId: null` 落卷外末尾。
  红法：改回无条件 `volumeId: null` 必须红；**后半句也要有覆盖**，否则「无条件取第一个卷」也能绿。
  （2026-09-02 评审 F2 补）

> **勾框的含义是「实现 + 独立评审 + 返修都过了」**，不是「实现者说绿了」。
> **AC4**（后端）：`wtw-be-w1-create-chapter` @ `71d45a7` + 独立评审 `4f8ab98` + 返修，已收口。
> **其余九条**（前端）：`wtw-fe-w1-onboarding` @ `f7465fc`。
> 第一轮评审 `5497c52` 报两条 finding，返修后 `f8d9f1b`（AC9）/ `b2c54d4`（AC10）；
> 复评 `40f93e5` 的三条变异亲手复现，红在该红的断言上。
> 复评还报了一条 F1（孤儿章 / 显示桶口径），**已裁为不返修**，理由与波2 的前置条件写在
> `research/fe-s1234-review-r2-routing.md`。
>
> **S5**（`api:generate` + 换掉手写的 `ChapterCreateBody`）要两棵树合到一起才做得了，
> 已在 `wtw-fe-w1-s5-schema` @ `f444dbc` 收口，合入点 `04f1d01`。
> 两轮独立评审（`research/fe-s5-review.md` / `fe-s5-review-r2.md`），两轮返修：
> r1 补必填性守卫，r2 补值类型守卫的反方向。**契约漂移在 TS 这层的三个轴现在双向都钉住了**
> ——键集合、必填性、值类型；合前 FC 另做一遍对抗性验证（`volumeId` 放宽、字段改名、新增键）
> 全部红在该红的断言上。
> 复评另报的两条（`int`→`float`、`Field(max_length)`）**已裁为不返修**：变异后生成的
> `schema.ts` 一个字节都不变，再加多少条类型断言都不可能红。能抓住它们的机制
> （把 OpenAPI 文档本身也纳入字节比对）就地写进了 `contract.ts` 的注释，**延后，不是不做**。

## 必须一并处理的三处旧理由

**AC-P3 的清单。改对，或者删掉并写清为什么。不许留一个已经不成立的理由在源码里。**

1. **`session.tsx:116-123`** ——
   「The odd one out: 没有选中 is `""` here, not null. The plan page already renders an empty
   line correctly — `rootNodesOf` on an id no line has just comes back empty — so the pages that
   read this were left alone rather than widened for a case they already handle.」
   **这句只对「读」成立**，而它是在 wtw 把 insert 接上真请求**之前**写的。写的那一半已经不成立。
2. **`session.tsx:617`** —— `/** Null here, spelled "" by the time it reaches the session — see \`Session\`. */`
   它是第 1 条的引文。第 1 条改了，它必须跟着改。
3. **`writes.ts:45-46`** —— 那张 "Routes the server has that are deliberately absent here" 台账，
   把 `POST /story-lines` 和 `PATCH /work` 记成「`Session` has no story-line mutation of any kind」。
   本波正好把这两条加上。**台账自己就写了怎么办**：
   「Whoever adds one of these surfaces wires its write in the same PR.」——照它办，把这两行删掉；
   同时想清楚新的建章路由要不要进这张表。

## Constraints

1. **不许合 `main`**（`d035e74`）。基线 `wire-the-writes` = `26003c2`。
2. `session.tsx` / `VariantA*.tsx` 集成树也在动，**diff 收紧，别顺手重构**。
3. **每跑绿一条判据就提交一次，不许攒。**（`08-30` 那次断电，一个实现者手里攒着 176 行。）
4. 分工：前端实现 = Claude / 前端评审 = Pi；后端实现 = Pi / 后端评审 = Claude。
   R4 的后端段先落，前端段依赖它的路由形状。
