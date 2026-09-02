# 波1 执行计划

**先读 `prd.md`，再读 `design.md`。**

**岔路已于 2026-09-02 全部裁定，采纳的正是下面清单依据的那一组：
A-乙 / B-甲 / C-甲 / D=顶层 POST / E-甲 / F-甲。所以本篇一行都不用改。**
谁定的、为什么，见 `design.md` 开头的裁定表。**没有任何一条需要回来问。**

## 分工与顺序

| 段 | 谁 | 依赖 |
| --- | --- | --- |
| S0　后端建章端点 | **Pi** | 无。**先落，前端段依赖它的路由形状** |
| S1　`writes.ts` 三个包装 + 台账 | Claude | S0 的 body 形状 |
| S2　三个写入槽 | Claude | S1 |
| S3　`Session.lineId` 放宽（岔路 A） | Claude | 无，可与 S0 并行 |
| S4　界面四件 | Claude | S2 + S3 |

评审：前端 = Pi，后端 = Claude。**评审员不改代码，findings 回原实现者。**

## 每跑绿一条判据就提交一次

**不许攒。**（`08-30` 断电时一个实现者手里攒着 176 行没提交。）
一条判据 = 一笔提交，全在一条分支上——「可回滚」靠的是同一条分支，不是只有一笔提交。

---

## S0　后端建章端点（Pi）

- [x] S0.1　`manuscript.py` 加 `create_chapter(package, data)`，口径逐条对齐 `plan.py:156 create_story_line`：
      `_validate_id` / `_insert_at` 越界**拒绝不夹** / 一个事务 / 末尾 `_bump` 返回 revision。
- [x] S0.2　作用域谓词用 `volume_id IS ?`，**不是 `=`**。卷外的章 `volume_id` 是 NULL，`=` 一条都匹配不上。
- [x] S0.3　`app.py` 加 `POST /chapters`，`package: str | None = None` 照既有每条路由的样子透传 `selected_package`。
- [x] S0.4　pytest：建章落库 / revision 递增 / 空 id 拒 / 位置越界拒 / **卷外章与卷内章互不干扰**。
- [x] S0.5　`ruff check backend`、`mypy backend`、`python3 -m pytest backend/tests` 全过。

> **更正（2026-09-02，S0 评审查出，原文是我写错的）**：
> `UNIQUE(volume_id, position)` 对 NULL 确实不生效，**但 schema 另有 partial index
> `ux_chapter_no_volume_position`（`storage.py:116-117`，自 `b3286a4` 起，`test_schema.py:42` 盯着）兜住**。
> 原文写的「没有 schema 级保护」是错的。插入逻辑仍须自己保证顺序 ——
> S0.4 最后那条测试就是为了让这件事在测试里露出来。

## S1　`writes.ts`

- [ ] S1.1　`createStoryLine` / `patchWork` / `createChapter`，三个都走 `send()`，不另开 fetch。
- [ ] S1.2　删掉 `writes.ts:45-46` 台账里 `POST /story-lines` 和 `PATCH /work` 那两行
      —— 台账自己写了「Whoever adds one of these surfaces wires its write in the same PR」。
- [ ] S1.3　决定新的 `POST /chapters` 要不要进这张表（接了就不进；不进也要在提交说明里说一句）。

## S2　三个写入槽（F-甲）

- [ ] S2.1　照 `session.tsx:1523 planNodes` 的样子注册 `storyLines` / `chapters` / `workTitle`
      三槽（`read` / `restore` / `initial`）。
- [ ] S2.2　`planWork`（`session.tsx:798`）的合并加三处。
- [ ] S2.3　`createStoryLine` / `createChapter` / `setWorkTitle` 三个变更函数，形状照
      `insertPlanNode`（`session.tsx:1573`）：先本地落定，再把**落定之后的 position** 发出去。

## S3　岔路 A（`Session.lineId` → `string | null`）

- [ ] S3.1　`session.tsx:671` `useState<string | null>(initial.lineId)`；`:124` 类型放宽。
      **`:174 setLineId: (id: string) => void` 不动** —— 四个调用点传的都是真 id。
- [ ] S3.2　`ChronologyWorkbench.tsx:499` `?? ""`（渲染边界）、`:554` 传参处理、`:493` 不用动。
- [ ] S3.3　`VariantA.tsx:722` 的 `lineFilter` 跟着放宽；`activeLineId` 在**写入边界**硬判空。
- [ ] S3.4　**把三处旧理由一并处理**（`prd.md` 那一节）：`session.tsx:116-123`、`session.tsx:617`、
      `writes.ts:45-46`。改对，或删掉并写清为什么。

## S4　界面

- [ ] S4.1　`VariantA.tsx:746` `insert` 加守卫：没有故事线时**不发请求**，改成引导去建线（E-甲）。
- [ ] S4.2　空态引导（C-甲）：起名 / 建线 / 建章三个入口，扩写
      `VariantAWrite.tsx:118-119` 那一支，**不做模态向导**。
- [ ] S4.3　`VariantAWrite.tsx:372` `+新建章` 接上 `onClick`；建完 `setChapterId` 切过去。
      **建完不切过去，和今天这个没有 `onClick` 的按钮，在屏幕上是同一个样子。**
- [ ] S4.4　侧栏补「未分卷」桶（B-甲），与 `pickers.ts:126-129` 对齐。

- [ ] S4.5　**非空包的建章落点**（`design.md:79-80`）：`session.tsx` 的 `createChapter`
  取当前章所在的卷，位置接在当前章之后；没有当前章、或当前章在卷外，才落卷外末尾。
  判据 AC10。

> **S4.5 是补的，2026-09-02，评审 F2 之后。这条是我的账。**
> `design.md:79-80` 早就写了非空包的落点规则，但 S4.1–S4.4 一条都没把它带下来，
> AC5 / AC6 两条判据也都只考空包。实现者照 `implement.md` 和判据做，做出来的就是
> 无条件落卷外——**缺口在执行清单里，不在实现里**。
> 教训与 S0 那次（Finding 2）同源：设计里裁定过的东西，没写进执行步骤和判据，
> 就等于没裁定过。**设计负责说清楚，清单负责让它被做到，判据负责让漏做变红**——
> 三样缺一样，它就会准时地漏掉。

> **S0 五条已勾**：实现 `71d45a7`（含 Finding 3 返修）+ 独立评审 `4f8ab98` 通过，`ruff` / `mypy` /
> `pytest backend/tests` 135 passed，三步齐了。
>
> **S1–S4 故意还空着，不是漏勾。** 前端 `129260f` 已完工、七条判据各有变异记录，
> 但**独立评审还在跑**（`wtw-fe-w1-onboarding-review`，基线钉 `129260f`）。
> 这个项目里勾一个框的含义是「实现 + 独立评审 + 返修都过了」，不是「实现者说做完了」。
> 评审出结论之前先勾上，等于把评审降级成一道追认手续。

---

## 变异清单（守卫必须咬得动）

**每一条都要在 `research/mutation-red-green.md` 里留下逐字记录**：diff、命令、
vitest/pytest 的原始输出、报错原文。**只写「跑过了」不算。**

| # | 变异 | 判据 |
| --- | --- | --- |
| **M1** | `VariantA.tsx:746` 去掉守卫，恢复无条件 `session.insertPlanNode(activeLineId, …)` | **AC1 必红**，且红在「发出了一个 `body.lineId === ""` 的 POST」上，不是红在文案上 |
| **M2** | `patchWork` 的 `send` 换成只改本地 state 的 no-op | **AC2 必红**，红在「一个请求都没发过」 |
| **M3** | 建线之后那句 `setLineId` 去掉 | **AC3 必红**，红在 `session.lineId` 仍不是新线的 id |
| **M4** | `create_chapter` 去掉 `_validate_id` | **AC4「空 id」那条必红** |
| **M5** | `_insert_at` 的越界从「拒」改成「夹」 | **AC4「越界」那条必红** |
| **M6** | S0.2 的 `volume_id IS ?` 改回 `=` | **AC4「卷外章与卷内章互不干扰」那条必红** |
| **M7** | `VariantAWrite.tsx:372` 的 `onClick` 摘掉 | **AC5 必红**。这一条的红态**就是今天的形态**，所以它天然可红：测试写完先红、接上才绿 |
| **M8** | 侧栏「未分卷」桶去掉 | **AC6 必红**，红在「侧栏里找不到这一章」 |
| **M9** | 空态分支（`VariantAWrite.tsx:118-119` 及本波扩写）删掉 | **AC7 必红** |
| **M10** | `session.tsx:671` 改回 `?? ""` | **AC1 或新增的空包类型判据必红**。若两边全绿，说明 A-乙 只改了类型没改行为，**回去重写** |

> **写变异之前先确认控制流真的走得到断言点**，而不只是「那一行存在」。
> 波 5 有两条变异是因为提前 return / 早退，改完一条测试都没红 —— 全绿不是通过，是变异写歪了。

---

## S5　集成：`schema.ts` 重生成（FC 自己排，2026-09-02）

**来源**：S0 评审 Finding 1。事实两条，我各自核过：
后端 `create_app().openapi()` 里有 `/chapters` 与 `ChapterCreate`；`frontend/src/api/schema.ts` 里
`"/chapters":` 出现 **0** 次；`package.json` 的 `verify` 第一步就是 `api:check`。

**但评审给的严重性要改一版**：它写的是「前端树现在 `npm run verify` 是红的」。
不是。评审是在评审树里核的，那棵树同时有新路由和旧 `schema.ts`。
**前端树 `wtw-fe-w1-onboarding` 不含 `42cc37e`，它的后端也没有 `/chapters`，两边都缺、正好对上——
我实跑过，`api:check` 绿：「src/api/schema.ts matches the backend's OpenAPI document.」**

所以真实形状是：**两棵树各自都绿，合到一起那一刻才红。** 任何一棵树的 `verify` 都看不见它。
这种失败最容易被算到最后一个动手的人头上。

**主人不是前端树。** 在前端树里跑 `api:generate` 只会再生成一份缺同一个 key 的 `schema.ts`——
生成器读的是它自己那棵树的后端。**这活只能在两边共存的地方干**：
合完 BE + FE 之后跑一次 `npm run api:generate`，把 `schema.ts` 一起提交，再跑全量 `verify`。

**不要为此改任一棵树的评审基线。** 两棵树各自的评审照常按已钉的 sha 进行。

**S5 是两步，不是一步。** 只跑 `api:generate` 收不掉它：

1. `npm run api:generate`，提交 `schema.ts`，跑全量 `verify`。
2. **把 `frontend/src/api/writes.ts` 里手写的 `ChapterCreateBody` 换成生成类型**
   （`Body<"post_chapter_chapters_post">`）。FE 完工报告自己点了名：这是该文件**唯一**一个手写 body，
   实现者按派工单没改形状，就地注明了「S0 落地后换掉」。

**第 2 步不做的话，第 1 步反而更危险**：`schema.ts` 一重生成，`api:check` 就开始逐字节盯着契约了，
于是**看起来**前后端已经对齐；可这个请求体走的是手写类型，不在比对范围内。
换句话说，做完第 1 步，这个盲点从「明摆着的临时措施」变成「藏在一片绿里的例外」。
两步必须同一笔做完。

---

## 环境红线（作者机器上有活着的东西，2026-09-02）

**作者正在 5173 / 8000 上跑他自己的实例，`demo.navelstar` 是他的真数据。三条都不许碰。**

- **不许起 `npm run dev`**（`vite.config.ts:8` 写死 `port: 5173`），也**不许在 8000 上起后端**。
- **`npm run verify` 是安全的**——它跑 api:check / typecheck / 测试 / build，一个服务都不起。
  例行验证只用它，够了。
- **确实需要手动开界面时**，两个端口都自己改，别用默认：
  ```
  python3 -m backend /tmp/<你自己的>.navelstar --port 8123
  cd frontend && VITE_API_BASE=http://127.0.0.1:8123 npm run dev -- --port 5199
  ```
- **包一律建在 `/tmp/` 下、名字带上你的 worktree 名**。
  **任何情况下不许把 `demo.navelstar` 作为参数传给任何命令**——`seed` 会写它。

---

## 验证命令

```
前端  cd frontend && npm run verify     # api:check / typecheck / 全量测试 / build
后端  ruff check backend
      mypy backend
      python3 -m pytest backend/tests
```

**空包手验**（AC-P2，作者复验用）：

```
python3 -m backend.seed /tmp/空包.navelstar      # 不带 --sample / --stress
python3 -m backend --package /tmp/空包.navelstar # 按本仓既有启动方式
```
打开界面 → 起名 → 建第一条故事线 → 建第一章 → 在章里打字，**全程不碰命令行**。

---

## 评审闸门（十条）

1. **M1–M10 逐条有记录**：diff、命令、原始输出、报错原文，一条不缺。
2. **AC5 的红态是当前形态**：评审员要能在**不改任何实现**的情况下，
   把 AC5 那条测试单独跑出红来（把实现 stash 掉即可）。做不到就说明这条测试没咬住按钮。
3. **AC1 红在请求形状上**，不是红在某句文案上。改一个字就变红的断言不算守卫。
4. **三处旧理由都处理了**（`session.tsx:116-123` / `:617` / `writes.ts:45-46`），
   改对或删掉并写清为什么。**留一条已经不成立的理由在源码里，比没有理由更糟。**
5. **`setLineId` 的签名没被顺手放宽**（`session.tsx:174`）—— 四个调用点传的都是真 id，
   放宽它是纯粹的扩面。
6. **diff 收紧**：`session.tsx` / `VariantA*.tsx` 集成树同期在动。
   本波在这两个文件里的每一处改动，都能指回一条 AC。指不回去的就是顺手重构，删掉。
7. **后端 NULL 唯一性缺口有测试盯着**（S0.4 最后一条），不是只在注释里说了一句。
8. **前端三个包装都从 `send()` 走**，没有第二条 fetch 路径。
9. **写入没有绕开队列**（F-丙 被排除了）：建线/建章/改名之后没有直接 `reloadWork()` 抄近路。
10. **每条判据一笔提交**，提交说明说清这一笔跑绿了哪一条、以及对应变异红在哪。
