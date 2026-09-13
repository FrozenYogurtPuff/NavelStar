# 派工单 · 波1 S5 返修 r2（原实现者 Claude，`wtw-fe-w1-s5-schema`）

**基线**：你自己的 `f5b31de`，继续往上加，不要重开分支。
**上一轮**：独立复评 `msg_89256ff083b4`，**3 个 finding，我裁下来只有 1 条返修**。
报告原文、我的复核数据和裁定理由在
`git show wire-the-writes:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/research/fe-s5-review-r2.md`。
**不要新建 Trellis 任务，不进规划阶段。**

## 先说好的那部分

r1 那条 `_ChapterCreateBodyRequired` 评审通过，我自己也双向复现过（必填→可选红、可选→必填也红、
不变异全绿）。**这条不动。** 注释里那句「其余 create body 这一格还是空的」评审核过，属实。

## 唯一要返修的：值放宽，三条守卫都咬不动

```python
# backend/app.py，ChapterCreate
title: str          # 今天
title: str | int    # 变异
```

`npm run api:generate` 之后生成类型**确实变成** `title: string | number`
（`schema.ts` 的 shasum 从 `c5ffb7a9…` 变成 `11260dcc…`，漂移传到 TS 这一层了），
而 `npm run typecheck` **exit 0**。三条守卫全瞎，原因：

- 键集合、必填集合都一个字没变；
- `Chapter extends ChapterCreateBody` 是**单向**的，`string` 照样塞得进 `string | number`——
  **收窄它挡得住（r1 评审复现过 `int`→`str` 红），放宽它挡不住。**

## 怎么修：仍然是这份文件自己已有的一格

`contract.ts:73-82` 你自己写的那段doc就说了，每个 body 要钉两次：键集合，**以及「值靠领域对象钉住」**。
建章现在只有单向那一半。**反向这份文件早就在用**：`_StoryLineCreateBodyFitsTheDomain`（`:162`）
是显式补的第二个方向，`_WorkPatchBodyFitsTheDomain`（`:166`）干脆只写反向。

我验过的形状（插在 `_ChapterFitsItsCreateBody` 之后）：

```ts
type _ChapterCreateBodyValues = Assert<
  Same<
    Required<ChapterCreateBody>,
    Pick<Chapter, "id" | "volumeId" | "position" | "title">
  >
>;
```

`Required<>` 是为了把 `volumeId?` 的那个 `undefined` 剥掉——不剥的话它今天就红（误报）。
**具体写法你定**，我给的是形状；满足下面的判据就行。注释要说清「为什么单向不够」，
别只写「补一条值守卫」。

## 判据：三个数据点，都要原始输出

| # | 形态 | 后端 | `npm run typecheck` 必须 |
| --- | --- | --- | --- |
| 1 | 加守卫之前 | `title: str` → `str \| int` | **绿**（exit 0）——今天的洞，留证 |
| 2 | 加守卫之后 | 同一变异 | **红**，且红在你新加的那一行 |
| 3 | 加守卫之后 | **不变异** | **绿** ——不许误报 |

**这次不要求「只有那一行红」。** 已知重叠：r1 那条变异（`position` 必填→可选）
在新守卫下会让 `_ChapterCreateBodyRequired` 和新那条**两行一起红**，因为 `Required<>`
剥得掉 `?`、剥不掉 `| null`。这是预期的，不是缺陷，别为了消掉它去改 r1 那条。

## 还要就地留一句：有两类漂移 TS 这一层根本看不见

复评还构造出两条，**我裁的是不返修**，但**必须留痕**（写在新守卫那段注释里，或紧挨着）：

- `position: int` → `float`
- `title` 加 `Field(max_length=1)`

**这两条变异之后 `schema.ts` 一个字节都没变**（shasum 仍是 `c5ffb7a9…`，我复现过）。
所以它们不是「这三条守卫不够」——是**再加多少条类型断言都不可能红**，
`int`/`float` 都映射成 `number`，约束压根不进类型。

注释里要写出**能抓住它们的机制长什么样**，别只写「TS 看不见」：
`api:check` 今天字节比对的是**生成出来的 `schema.ts`**，而这两类漂移在生成那一步被抹平了；
**把 OpenAPI 文档本身也提交一份、也字节比对**就能抓住（`type: integer` vs `number`、
`maxLength` 都在那份 JSON 里），一条类型断言都不用加。
**这轮不做**：那会把 `api:check` 的敏感度扩到全仓每一次后端模型改动，是个有代价的决定，
要单独立一次改动、单独定它自己的红绿判据。**延后，不是不做。**

## 记录

变异记录追加到 `research/mutation-red-green.md`「三、S5 集成」**末尾**新起
「3.5 返修 r2：值类型守卫」，**不要动前面已有的任何内容**。
把 M2/M3 那两条「schema.ts 字节不变」的 shasum 对照也记进去——
那是「TS 够不着」这个判断的全部证据，比任何论证都硬。

## 硬规矩

- **不许合 `main`**，不许合任何分支，不许 push。做完停在自己分支上。
- **每跑绿一条判据就提交一次，不许攒。**
- 后端只在做变异时临时改，改完还原；不新增后端行为，不提交任何后端改动。
- **还原用 `git checkout HEAD -- <文件>`**：`git checkout <sha> -- <文件>` 会连索引一起写，
  之后裸 `git checkout -- <文件>` 还原的是那个旧版本、不是 HEAD。做完 `git status --porcelain` 要空。
- 不起 `npm run dev`（5173），不在 8000 上起后端，
  **任何情况下不许把 `demo.navelstar` 传给任何命令**。`api:generate` 是进程内导出，不起服务。
- 收工前跑一遍全量 `npm run verify`。

## 收工

报给 FC（`run_84e1a9fe64c3`），只要「sha + 三个判据的退出码 + 卡点」，不要贴正文。
