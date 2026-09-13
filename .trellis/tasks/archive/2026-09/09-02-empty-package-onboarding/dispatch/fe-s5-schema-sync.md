# 派工单 · 波1 S5：`schema.ts` 重生成 + 换掉手写的 `ChapterCreateBody`（Claude 实现）

**基线**：`93e2dfe`（分支 `wire-the-writes`，BE + FE 两棵树都已合进来）
**任务**：`.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding`，计划见 `implement.md` 的 **S5** 一节。
**不要新建 Trellis 任务，不进规划阶段**，任务指针的事你自己处理，直接开工。

## 为什么只能在这里做

两棵树各自都绿：前端树的后端没有 `/chapters`，`schema.ts` 也没有，两边都缺、正好对上；
后端树不许碰前端。**合到一起那一刻才红。** 我在这个基线上实跑过：

```
$ npm run api:check
src/api/schema.ts is out of date with the backend's OpenAPI document.
Run: npm run api:generate
（退出码 1）
```

这种失败最容易被算到最后一个动手的人头上，所以它单独成一步、单独派。

## 这是两步，必须同一笔做完

1. **`npm run api:generate`**，提交 `schema.ts`，跑全量 `npm run verify`。
2. **把 `frontend/src/api/writes.ts` 里手写的 `ChapterCreateBody` 换成生成类型**
   （`Body<"post_chapter_chapters_post">` 这一路，具体 operationId 以生成结果为准）。
   它是那个文件里**唯一**一个手写 body，实现者当时按派工单没法改，就地注明了「S0 落地后换掉」。

**第 2 步不做的话，第 1 步反而更危险**：`schema.ts` 一重生成，`api:check` 就开始逐字节盯着契约了，
于是**看起来**前后端已经对齐；可这个请求体走的是手写类型，不在比对范围内。
盲点会从「明摆着的临时措施」变成「藏在一片绿里的例外」。

## 判据：**守卫要真的咬得动**

`verify` 变绿不算数——它在你动手之前就该绿。这一步的判据是**契约漂移必须被抓住**：

- **红法**：在 `backend/` 里把建章请求体的某个字段改名或删掉（例如 `title` → `titl`），
  跑 `npm run api:generate` 后再跑 `npm run typecheck`。
  **必须红，而且红在 `writes.ts` 用那个字段的地方。**
- 换之前先做一遍同样的变异：**换之前 `typecheck` 是绿的**（因为它看的是手写类型）。
  两次都要记原始输出——「换完是绿的」不是信息，「换之前绿、换之后红」才是。
- 做完把后端和 `schema.ts` 都还原干净，`git status --porcelain` 要空。

变异记录写进 `research/mutation-red-green.md`（这个文件已经是合并后的两节结构，
你在末尾新起一节 `# 三、S5 集成`，不要动前两节）。

## 硬规矩

- **不许合 `main`**，不许合任何分支，不许 push。做完就停在你自己的分支上。
- **每跑绿一条判据就提交一次，不许攒。**
- 不起 `npm run dev`（5173），不在 8000 上起后端，
  **任何情况下不许把 `demo.navelstar` 传给任何命令**。`npm run verify` 不起服务，安全。
- 后端只在做变异时临时改，改完还原；这一步不新增后端行为。

## 收工

报给 FC（`run_84e1a9fe64c3`），只要「sha + 判据状态 + 卡点」，不要贴正文。

---

## 事后更正（FC，2026-09-02，实现落在 `e89f427` 之后写）

上面「判据」那一条里有**一句是我写错的**：

> ~~**必须红，而且红在 `writes.ts` 用那个字段的地方。**~~

`writes.ts` 的 `createChapter` 只是 `send("/chapters", "POST", body)`，**整个文件不出现建章那
四个字段名**，所以红本来就不可能落在那里。这句话是我在没核实调用形状的情况下写下的，
实现者照办会被逼着去改一个与守卫无关的地方。

**正确的落点是 `contract.ts`**——那份文件本来就是干这个的，`_ChapterTextBodyKeys`
一类断言早就在里面。实现者按它自己的规矩补了 `_ChapterCreateBodyKeys`（键集合）
与 `_ChapterFitsItsCreateBody`（值靠领域 `Chapter` 钉）。**方向我认，这条不返修。**

只换别名、不补这两条会怎样：红只剩 `session.tsx` 那一处对象字面量的巧合红
（调用点换个写法就没了）。所以补这两条不是顺手加戏，是这一步的判据本身。

FC 亲手复现过一遍（不是读记录）：后端 `ChapterCreate.title` → `titl`，`api:generate` 后，
**换之后** `typecheck` 退出码 2，红在 `contract.ts:95` / `contract.ts:188` / `session.tsx:1870`；
把 `writes.ts` + `contract.ts` 退回 `85e40bc` 的形态、后端同一处变异不动，
**换之前** `typecheck` 退出码 0。换之前绿、换之后红，成立。
