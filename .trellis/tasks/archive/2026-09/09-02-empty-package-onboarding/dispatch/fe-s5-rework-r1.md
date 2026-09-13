# 派工单 · 波1 S5 返修 r1（原实现者 Claude，`wtw-fe-w1-s5-schema`）

**基线**：你自己的 `e89f427`，继续往上加，不要重开分支。
**上一轮**：独立评审 `msg_9c14b890dd45`，结论 **1 个 finding**，报告与我的复核落在
`git show wire-the-writes:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/research/fe-s5-review.md`。
**不要新建 Trellis 任务，不进规划阶段。**

## 先说好的那部分

三笔改动本身评审通过了：`api:generate`、换生成类型、两条守卫的方向都对。
「红必须落在 `writes.ts`」是我派工单写错的前提，你指出来并改在 `contract.ts` —— **那是对的，已裁，不动。**
评审独立复现了改名变异、类型变异、`api:check` 变异、以及删掉调用点 `volumeId` 那一条，全部红在该红的地方。

**只有一条要返修。**

## F1（中）：必填变可选，两条守卫都咬不动

后端 `backend/app.py:101`：

```python
position: int = Field(ge=0)      # 今天
position: int | None = None      # 变异
```

`npm run api:generate` 之后 `schema.ts:715` 确实变成 `position?: number | null`
（变异传过去了，不是没生效），而 **`npm run typecheck` 退出码 0**。

我自己复现过，三个数据点都在报告里。为什么两条都瞎：

- `Same<keyof ChapterCreateBody, …>`：**`keyof` 包含可选键**，必填变可选，键集合一个字不变；
- `Chapter extends ChapterCreateBody`：那一格从 `number` 放宽成 `number | null | undefined`，
  领域里的 `number` 照样塞得进去 —— **放宽只会让 `extends` 更容易成立**，不会让它失败。

## 怎么修：一行，用这份文件自己已有的工具

**`contract.ts:54` 早就有 `RequiredKeys<T>`**，而且 `:219-223` 已经用它盯着五个 patch body
（`_MaterialPatchIsAllOptional` 那一组）。这不是新造机制，是这条漏了一格。
补上第三条断言，和 `_ChapterCreateBodyKeys` 并排放：

```ts
type _ChapterCreateBodyRequired = Assert<
  Same<RequiredKeys<ChapterCreateBody>, "id" | "position" | "title">
>;
```

`volumeId` 不在必填集合里 —— 那是**今天的事实**（后端 `volumeId: str | None = None`），
不是疏漏；写死这三个，等于把「今天哪几格必须发」也钉住了。
**具体写法你定**，我给的是形状；只要它满足下面的判据就行。

## 判据：**这条守卫要真的咬得动**，三个数据点都要有原始输出

| # | 形态 | 后端 | `npm run typecheck` 必须 |
| --- | --- | --- | --- |
| 1 | 加守卫之前 | `position` 必填→可选 | **绿**（退出码 0）——这是今天的洞，要留证 |
| 2 | 加守卫之后 | 同一变异 | **红**，而且**红在你新加的那一行**；只有它红 |
| 3 | 加守卫之后 | **不变异** | **绿** ——守卫本身不许误报 |

只有 #2 不算数；#1 和 #3 是把「它确实抓住了一个之前抓不住的东西」和
「它不是靠一直红来装作有用」这两件事分开。

**再加一条方向相反的**：把 `volumeId` 从后端的可选改成**必填**（`volumeId: str | None`，去掉 `= None`），
`api:generate` 后 typecheck **也必须红**在这条守卫上 —— 证明它两个方向都盯着，不是只挡一半。
做完还原。

变异做完，后端和 `schema.ts` 都还原干净，`git status --porcelain` **要空**。
**还原用 `git checkout HEAD -- <文件>`**：`git checkout <sha> -- <文件>` 会连索引一起写，
之后裸 `git checkout -- <文件>` 还原的是那个旧版本、不是 HEAD，人会在旧形态上跑验证还以为是绿的
（我这轮就踩过一次）。

## 还要留一句话：其余 create body 同样这一格是空的

`contract.ts` 里 material / beat / story-line / plan-node / time-node / text-ref 的 create body
**都只有 `Same<keyof …>`，没有必填性那一格**，同一个变异对它们同样看不见。

**本轮不扫它们**：不在 S5 范围（约束 2 要求 diff 收紧），而且一条一条补要各自定出今天正确的
必填集合、各自造一次变异才算数。**但要就地留一句注释**，写明这一格是空的、为什么这轮没扫，
让下一个人看得见 —— 不留痕的话，下一个人只会重新踩一遍。

## 记录

变异记录追加到 `research/mutation-red-green.md` 的「三、S5 集成」**末尾**新起一小节
（例如「3.4 返修 r1：必填性守卫」），**不要动前面已有的任何内容**。

## 硬规矩

- **不许合 `main`**，不许合任何分支，不许 push。做完停在自己分支上。
- **每跑绿一条判据就提交一次，不许攒。**
- 后端只在做变异时临时改，改完还原；不新增后端行为，不提交任何后端改动。
- 不起 `npm run dev`（5173），不在 8000 上起后端，
  **任何情况下不许把 `demo.navelstar` 传给任何命令**。`api:generate` 是进程内导出，不起服务。
- 收工前跑一遍全量 `npm run verify`。

## 收工

报给 FC（`run_84e1a9fe64c3`），只要「sha + 四个判据的退出码 + 卡点」，不要贴正文。
