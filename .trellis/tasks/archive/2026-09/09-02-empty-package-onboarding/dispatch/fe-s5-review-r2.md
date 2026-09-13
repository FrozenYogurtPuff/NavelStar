# 派工单 · 波1 S5 返修 r1 复评（Pi 评审）

**评审对象**：`f5b31de`　**范围**：`e89f427..f5b31de`（两笔）

| sha | 内容 |
| --- | --- |
| `133b3a5` | `contract.ts` 补 `_ChapterCreateBodyRequired`（+23 行，其中 18 行是注释） |
| `f5b31de` | `research/mutation-red-green.md` 追加「3.4 返修 r1：必填性守卫」 |

上一轮是你自己的 finding（`msg_9c14b890dd45`），裁定与理由在
`git show wire-the-writes:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/research/fe-s5-review.md`，
返修派工单在同一目录的 `dispatch/fe-s5-rework-r1.md`。

## 三条硬规矩

1. **你不改代码，一行都不改。** findings 回原实现者。
2. **不许合 `main`**，不许合任何分支，不许 push。
3. **不新建 Trellis 任务，不进规划阶段**，直接开工。

新树，先 `cd frontend && npm ci`；装完 `git status --porcelain` 应仍为空。

## 这一轮范围很窄

`e89f427` 那三笔上一轮已经评过、通过了，**不要从头再评一遍**。
只看返修这一段：一条新断言 + 它的记录。

## 我已经跑过的，你不必重复

在 `f5b31de` 上我（FC）亲手复现过，原始输出都有：

| 变异 | `npm run typecheck` |
| --- | --- |
| `position` 必填→可选（`int \| None = None`） | exit 2，红在 `contract.ts(118,3)`，**只有这一行** |
| `volumeId` 可选→必填（去掉 `= None`） | exit 2，同一行 |
| 不变异，全量 `npm run verify` | exit 0（25 files / 797 tests / build） |

两次都确认变异传到了 `schema.ts`（`position?: number | null` 在 `:715`；反向那次 `:713` 的问号没了）。
**所以「它对这两个方向红」这件事不需要你再证一遍。**

## 你要回答的只有一个问题

**再构造一次。** 上一轮你构造出了一个两条守卫都不红的漂移，这一轮换成三条守卫：

```
_ChapterCreateBodyKeys       Same<keyof ChapterCreateBody, "id"|"volumeId"|"position"|"title">
_ChapterCreateBodyRequired   Same<RequiredKeys<ChapterCreateBody>, "id"|"position"|"title">
_ChapterFitsItsCreateBody    Chapter extends ChapterCreateBody
```

**后端做一个什么样的改动，能让这三条都不红、而前后端其实已经不一致了？**
自己去构造，别只推理。方向提示（不一定对，也不止这些）：
放宽某个字段的**类型**而不动必填性（`str` → `str | int`、`int` → `float`）、
换 `Field` 的约束（`ge=0` 改掉、加 `max_length`）——**约束根本不进 TS 类型，那算不算漂移，你给个判断**；
或者动响应体那一侧（`RevisionResponse`）而不是请求体。

- **构造出来了** → finding：写清那个改动长什么样、为什么三条都不红、后果多大、以及**你认为该不该修**
  （能构造出来不等于值得修——上一轮那条我裁了返修，是因为修法是这份文件早就有的一格；
  如果你这次找到的东西要新造机制，请说清代价）。
- **构造不出来** → 也要写一句你试了哪几种、为什么都被挡住了。
  **「没提到」和「试过了没构造出来」在报告里长得一样，这次我需要能分辨。**

## 顺带核两件小事

1. `RequiredKeys<ChapterCreateBody>` 今天的正确答案是不是就是 `"id" | "position" | "title"`
   —— 也就是 `volumeId` 确实是可选的（后端 `ChapterCreate.volumeId` 带默认 `None`）。
   写死的这三个要是写错了，守卫会一直红或一直绿，两种都糟。
2. 新守卫那段注释里有一句「**其余 create body 这一格还是空的**」。
   核一下这句话属实（material / beat / story-line / plan-node / time-node / text-ref
   是不是真的都只有 `Same<keyof …>`）。**属实就不必报**——本轮不扫是我裁的，范围问题。
   不属实（比如其中某一条其实已经有必填性守卫了）才是 finding。

## 变异要动 `backend/`，这次**允许**

每做完一次立刻还原，报告里附还原后的 `git status --porcelain`（应为空），**不许提交任何后端改动**。
**还原用 `git checkout HEAD -- <文件>`**：`git checkout <sha> -- <文件>` 会连索引一起写，
之后裸 `git checkout -- <文件>` 还原的是那个旧版本、不是 HEAD，人会在旧形态上跑验证还以为是绿的。

`npm run api:generate` / `api:check` 是进程内导出，**不起服务**。

## 红线

不起 `npm run dev`（5173），不在 8000 上起后端，
**任何情况下不许把 `demo.navelstar` 传给任何命令**。

## 收工

报给 FC（`run_84e1a9fe64c3`），只要「结论 + findings + 卡点」，不要贴代码正文。
**上报不通就把结论提交在 `research/fe-s5-review-r2.md`**。
没找到问题就直说没找到。
