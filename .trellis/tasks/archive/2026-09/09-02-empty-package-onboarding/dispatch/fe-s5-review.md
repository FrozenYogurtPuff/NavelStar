# 派工单 · 波1 S5 独立评审（Pi 评审）

**评审对象**：`e89f427`　**范围**：`85e40bc..e89f427`（三笔）

| sha | 内容 |
| --- | --- |
| `c8d4dc3` | `npm run api:generate` 重生成 `schema.ts`（+63 行，补上合并后才出现的 `/chapters`） |
| `8dbf905` | `writes.ts` 手写的 `ChapterCreateBody` 换成生成类型；`contract.ts` 补两条断言 |
| `e89f427` | `research/mutation-red-green.md` 新起「三、S5 集成」，两次原始输出 |

**实现派工单**：`dispatch/fe-s5-schema-sync.md`（读到末尾，**有一段「事后更正」**，见下）。

## 三条硬规矩

1. **你不改代码，一行都不改。** findings 回原实现者。
2. **不许合 `main`**，不许合任何分支，不许 push。
3. **不新建 Trellis 任务，不进规划阶段**；任务指针的事你自己处理，直接开工。

新树，先 `cd frontend && npm ci`；装完 `git status --porcelain` 应仍为空。

## 先说一条已裁的，省得你往错地方使劲

实现派工单里我写过一句「**必须红，而且红在 `writes.ts` 用那个字段的地方**」——**这句是我写错的**。
`writes.ts` 的 `createChapter` 只是 `send("/chapters", "POST", body)`，整个文件不出现建章那四个
字段名。实现者没照抄，改在 `contract.ts` 补了两条断言，并在收工消息里把这处偏差指了出来。

**方向我认，已裁为不返修。这一条不必再报。**
你要核的是那两条守卫**咬不咬得动**，不是核它们该不该待在那里。

## 重点一：换之前绿、换之后红，你自己再做一遍——但**换个字段做**

我（FC）已经亲手跑过一遍 `title` → `titl`：换之后 `typecheck` 退出码 2，
红在 `contract.ts:95` / `contract.ts:188` / `session.tsx:1870`；把 `writes.ts` + `contract.ts`
退回 `85e40bc` 的形态、后端同一处变异不动，换之前退出码 0。

**「对 `title` 红」和「对任意契约漂移都红」是两件事。** 所以请你**换一个字段**独立再做一遍，
至少两种形状：

- **改名或删字段**：`position` 或 `volumeId` 挑一个（不要再用 `title`）；
- **只改类型不改名**：例如 `position: int` → `position: str`。
  这一种键集合那条断言看不见，只有 `_ChapterFitsItsCreateBody` 那条能咬——**它咬得动吗**？

两种都要附命令和原始输出（含退出码），并写明**红在哪一行**。红不起来就是 finding。

## 重点二：这两条守卫的洞在哪——这是我点名要你回答的一条

`_ChapterFitsItsCreateBody` 是 `Assert<Chapter extends ChapterCreateBody>`，**单向**。
单向是故意的（一章还有 `wordCount` / `beats` 这些建的时候不发的东西），注释里写了。

**问题：后端做一个什么样的改动，能让这两条守卫都不红、而前后端其实已经不一致了？**
自己去构造一个，别只推理。方向提示（不一定对，也不止这些）：把必填改成可选、
放宽某个字段的类型（`str` → `str | None`）、加一个后端必填而前端不发的字段。

- 构造出来了 → 是 finding，写清那个改动长什么样、为什么两条都不红、后果多大。
- 构造不出来 → 也要写一句为什么构造不出来。
  **「没提到」和「试过了没构造出来」在报告里长得一样，这次我需要能分辨。**

## 重点三：`volumeId` 换过来之后**变松了**

手写那一版是 `volumeId: string | null`，**必填**。
生成类型里是 `volumeId?: string | null`，**可选**（后端 `ChapterCreate.volumeId` 有默认 `None`）。
也就是说：调用点（`session.tsx:1868`，`e89f427` 上的行号）**少写一行 `volumeId`，`tsc` 不会红**，
而后端会默认 `None`——章悄悄落到卷外。这正是 AC10 要管的那件事。

**核一下这个洞今天有没有别的东西兜住。** 我看到 `VariantAWrite.test.tsx:974` 断言
`body.volumeId === "v1"`，**但这是我读出来的，不是我证出来的**：请你把调用点那一行
`volumeId: stored.volumeId,` 删掉，跑测试，看**红不红、红在哪一条**。

红了 → 写一句「洞在类型层，测试层兜住了，红在 X」，不是 finding。
红不起来 → 是 finding。

## 重点四：`schema.ts` 确实是生成物，不是手改的

`git diff` 里它 +63 行。核两件事：

1. `npm run api:check` 绿（它逐字节比对）；
2. 把 `schema.ts` 改一个字，`api:check` **必须红**——证明这条比对真的在跑，然后还原。

## 变异要动 `backend/`，这次**允许**

本轮红法绕不开改后端模型（`backend/app.py:98 class ChapterCreate`）。
**允许临时改，但**：每做完一次立刻还原，报告里附还原后的 `git status --porcelain` 输出（应为空）；
**不许提交任何后端改动**，不许改后端行为。

`npm run api:generate` / `api:check` 是 `python3 -c "from backend.app import create_app"` 进程内导出，
**不起服务**（脚本注释里写着 "no server has to be running"），安全。

## 红线

不起 `npm run dev`（5173），不在 8000 上起后端，
**任何情况下不许把 `demo.navelstar` 传给任何命令**。

## 收工

报给 FC（`run_84e1a9fe64c3`），只要「结论 + findings + 判据状态 + 卡点」，不要贴代码正文。
**上报不通就把结论提交在 `research/fe-s5-review.md`**（前两轮就是这么收到的）。
没找到问题就直说没找到。
