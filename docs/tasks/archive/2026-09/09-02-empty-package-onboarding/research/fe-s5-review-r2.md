# 波1 S5 返修 r1 复评（Pi）+ FC 复核与裁定

评审对象 `f5b31de`，范围 `e89f427..f5b31de`。派工单 `dispatch/fe-s5-review-r2.md`。
复评树 `wtw-fe-w1-s5-schema-r2-review` 与 r1 一样**没提交任何东西**（结论走收件箱回来的），
所以报告正文由 FC 落在这里。

## 评审结论（Pi 原话，`msg_89256ff083b4`）

> 结论：需返修。
>
> Findings：
> 1. `frontend/src/api/contract.ts:94-120` 的三条 Chapter create 守卫仍无法覆盖后端值类型漂移。实际构造并还原了两种变异：
>    - `backend/app.py:103` 的 `title: str` → `title: str | int`：`npm run api:generate` 生成 `title: string | number`，但 `npm run typecheck` 仍 exit 0，三条守卫全部不红。
>    - `backend/app.py:102` 的 `position: int` → `position: float`：OpenAPI/TS 仍为 `position: number`，`npm run typecheck` 仍 exit 0，三条守卫全部不红。
>    后果：后端接受/生成的值域可发生破坏性变化，而前端 contract check 仍显示一致；其中 `title` 的 union 会直接放宽客户端请求类型，`position` 的 `int`→`float` 在 TypeScript 的 `number` 表达下静默丢失整数约束。建议修复，但需新增能表达运行时值域/精确 OpenAPI schema 的检查机制，不能只再加一条现有 `extends` 守卫；请评估机制代价与边界。
>
> 2. `title` 增加 `Field(max_length=1)` 的约束变异也实际构造成功：生成的 TS 类型仍为 `title: string`，类型检查仍 exit 0。判断：这是后端运行时约束漂移，确实不在当前三条 TS 类型守卫的能力范围；但不应把它单独判作本轮必须修复的 finding，除非项目契约要求把 Pydantic Field 约束同步/验证到前端。若要求端到端约束同步，则需要新的 schema-constraint 机制，代价明显高于本返修的必填性修补。
>
> 顺带核对：`RequiredKeys<ChapterCreateBody>` 当前确实为 `"id" | "position" | "title"`，`volumeId` 可选；其余 create body 的对应段落目前确实只有 `Same<keyof ...>`，没有遗漏本轮范围外的必填性守卫。
>
> 验证/卡点：先执行 `cd frontend && npm ci`，成功且无漏洞；每次变异均立即执行 `git checkout HEAD -- backend/app.py frontend/src/api/schema.ts`，最终 `git status --porcelain` 为空。未运行全量 verify（派工单说明基线已由 FC 复现，本轮只要求重新构造漂移）。

派工单要求的「构造不出来也要说试了哪几种」他没用上——**三种都构造出来了**，
而且三种全部附了变异后的生成结果，不是只给推理。两件小事也都核了。

## FC 复核：三条我全部自己复现了，结论**要分家**

在 `wtw-fe-w1-s5-schema` @ `f5b31de` 上跑的，基线 `schema.ts` 的 shasum 是
`c5ffb7a93e695d141fed9656abb0a4e14c7e8729`。

| # | 后端变异 | 生成后的 `schema.ts` | `npm run typecheck` |
| --- | --- | --- | --- |
| M1 | `title: str` → `str \| int` | 变了：`title: string \| number`，hash `11260dcc…` | **exit 0**（三条守卫全瞎） |
| M2 | `position: int` → `float` | **一个字节都没变**，hash 仍 `c5ffb7a9…` | exit 0 |
| M3 | `title` 加 `Field(max_length=1)` | **一个字节都没变**，hash 仍 `c5ffb7a9…` | exit 0 |

**M2/M3 的 hash 与基线完全相同，这一条把三个 finding 劈成了两类**，也是这次裁定的全部依据：

- **M1 是守卫的洞。** 漂移**到了** TypeScript 这一层（生成类型真的变成 `string | number`），
  三条守卫却没咬住。这是 `contract.ts` 该管而没管的。
- **M2/M3 不是守卫的洞，是 TS 这一层根本看不见。** `int`/`float` 都映射成 `number`，
  `max_length` 压根不进类型。**再加多少条类型断言都不可能红**——不是这三条不够，
  是任何一条都不行。Pi 自己也说这需要「新增能表达运行时值域/精确 OpenAPI schema 的检查机制」，
  方向我认，但那不是往 `contract.ts` 里加断言能解决的，**也不该塞进 S5**。

## 裁定一：M1 **返修**，一条断言，仍然是这份文件自己的规矩

`contract.ts:73-82` 这份文件自己写着，每个 body 要钉**两次**：

> - **The key set, spelled out and exact.**
> - **The values, against the domain model.** That is what notices a field which kept its name and changed its type.

而 `Same<>` 的注释（`:46-49`）自己就论证过单向 `extends` 的毛病。
建章今天只有**单向**的 `Chapter extends ChapterCreateBody`——它挡得住收窄
（r1 评审复现过 `int`→`str` 红），**挡不住放宽**：`string` 塞得进 `string | number`。

**反向那一半这份文件早就在用**：`_StoryLineCreateBodyFitsTheDomain`（`:162`）是显式补的第二个方向，
`_WorkPatchBodyFitsTheDomain`（`:166`）干脆只写反向。建章这条**只拿了一半**。
所以这和 r1 是同一类裁定：不是新造机制，是这份文件既有的一格在建章这条上是空的。

**我把修法先验过了**（形状 `Same<Required<ChapterCreateBody>, Pick<Chapter, 四个键>>`，插在 `:213` 之后）：

| 形态 | 后端 | `npm run typecheck` |
| --- | --- | --- |
| 加守卫前 | M1 | **exit 0**（今天的洞） |
| 加守卫后 | M1 | **exit 2**，红在新加的那一行（`contract.ts(215,3)`），**只有它红** |
| 加守卫后 | 不变异 | **exit 0**（不误报） |
| 加守卫后 | r1 那条（`position` 必填→可选） | exit 2，`118` 与 `215` **两行都红** |

最后一行是**已知的重叠**，不是缺陷：`Required<>` 剥掉的是 `?`，剥不掉 `| null`，
所以放宽必填性同时也改了值。返修判据因此**不要求「只红一行」**，只要求 M1 红在新那条上。

## 裁定二：M2 / M3 **不返修**，记账延后

不是「不值得」，是**放错了层**。要抓它们得换一个判据的落点：
`api:check` 今天字节比对的是**生成出来的 `schema.ts`**，而 M2/M3 恰好在生成这一步被抹平了。
**能抓住它们的最小机制是：把 OpenAPI 文档本身也提交一份、也字节比对**——
`type: integer` vs `number`、`maxLength` 都在那份 JSON 里，
`openapi.mjs --check` 多比一个文件就行，一条类型断言都不用加。

**这轮不做**，理由是范围（S5 收的是「建章 body 换生成类型 + 契约漂移要红」，
不是重做 `api:check` 的判据），而且它会把 `api:check` 的敏感度扩到**全仓每一次后端模型改动**——
那是个有代价的决定，要单独立一次改动、单独定它自己的红绿判据。
**延后，不是不做**：返修时要在 `contract.ts` 就地留一句，写明 TS 这一层看不见这两类漂移、
以及能看见它们的那个机制长什么样。不留痕的话，下一个人只会重新构造一遍 M2 再报一次。

派工单：`dispatch/fe-s5-rework-r2.md`。回原实现者（`wtw-fe-w1-s5-schema`），评审员不改代码。

## 返修落地与合前的对抗性验证（以及为什么不派 r3 评审）

返修 `e4e0bae`（值守卫 `_ChapterCreateBodyValues`，`contract.ts:251`）+ `f444dbc`（3.5 记录）。
实现者交回的三个退出码与我派工时给的判据一致，延后那两条也就地留痕了，
而且比要求的更硬——除了「`schema.ts` 字节不变」的 shasum 对照，还附了 OpenAPI 文档层的对照
（`"type": "integer"` → `"number"`、`title` 多出 `"maxLength": 1`），
那正是「换一层就看得见」这个判断的直接证据。

**没有派第三轮评审**，改成 FC 自己做一遍对抗性验证。理由：这次的修法是我在派工**之前**
就验过三个数据点才给出去的形状（r1 那次是实现者自拟、评审后才发现洞），diff 是一个文件、
一条断言；而 TS 这一层的三个轴现在双向都钉住了，复评构造出的另外两类漂移已经证明
**根本到不了这一层**。剩下的风险只有「这条新断言自己有没有洞」，那我自己构造得动。

在 `f444dbc` 上跑的，三条**两轮评审都没试过**的变异：

| 变异 | `npm run typecheck` |
| --- | --- |
| `volumeId: str \| None` → `str \| int \| None`（放宽可选字段） | exit 2，红在 `contract.ts(252,3)`，**只有新守卫这一行** |
| `title` → `titl`（改名，AC 的头条） | exit 2，`95` / `118` / `213` / `252` 四条守卫加调用点 `session.tsx(1870,11)` 一起红 |
| 新增一个键 `mood: str \| None = None` | exit 2，`95`（键集合）与 `252`（值）同红 |

不变异全量 `npm run verify` exit 0（25 files / 797 tests / build），变异全部 `git checkout HEAD --`
还原，`git status --porcelain` 空，HEAD 仍 `f444dbc`。

第三条尤其值得记：`contract.ts` 的 doc 写着「Adding a key is red too, and deliberately」，
**这句话此前没有人构造过**——两轮评审都在试改已有的字段。现在它有原始输出了。

合入点 `04f1d01`（`git merge --no-ff`，合前 `git merge-tree --write-tree` 试合无冲突），
合后在协调者树上重跑全量 `npm run verify` **exit 0**（25 files / 797 tests / build）。
