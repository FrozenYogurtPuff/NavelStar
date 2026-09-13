# 派工单 · S1–S4 前端空包引导 + 新建章接线（Claude 实现）

**Active task**: `.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding`
**你的树**: `wtw-fe-w1-onboarding`　**代码基线**: `26003c2`（分支 `wire-the-writes` 的 HEAD 是它 + 纯文档提交）

## 先读，按这个顺序

1. `prd.md` —— 判据 AC1–AC8，**每条都写了红态怎么造**，以及「必须一并处理的三处旧理由」
2. `design.md` —— **开头那张裁定表先看**，五个岔口全定了，没有一条要回来问
3. `implement.md` §S1–S4（你的清单）+ 变异清单 M1–M10 + 十条评审闸门
4. `.trellis/spec/frontend/index.md` 及其指向的规范

## 范围

**S1 → S2 → S3 → S4。S0（后端 `POST /chapters`）是 Pi 的，你一行都不要碰。**

**你不用等 Pi。** 契约已经在 `design.md §4.1` 钉死了，两边各自照它实现：

```
POST /chapters   body: { id, volumeId: string | null, position: int, title: str }
                 → { revision: int }
```

**S3 与 S0 完全无关，可以最先做。** 如果你发现契约有实现不了的地方，
**回报给我，不要自己改形状** —— 改了就是两边对不上。

## 已裁定的五个岔口（读作前提，不是选项）

| | 结果 |
| --- | --- |
| **A-乙** | `session.tsx:671` 不再 `?? ""`，`Session.lineId` 放宽成 `string \| null`。**`:174 setLineId` 不动**，四个调用点传的都是真 id |
| **B-甲** | 第一章 `volumeId: null`，侧栏补「未分卷」桶，与 `pickers.ts:126-129` 对齐 |
| **C-甲** | **不做模态向导**。三件事都做成常驻能力，空包时摆到显眼处 + 一句引导文案 |
| **E-甲** | 空包上那个插入位**照旧渲染**，按下去不发请求，改成引导去建线 |
| **F-甲** | 三笔新写入各开一槽，照 `session.tsx:1523 planNodes` 的样子。**不许用 `create` 完 `reloadWork()` 抄近路** —— 那是在「只剩一份写入机制」旁边开第二条路径 |

## 两处最容易做成「看起来做了」的地方

- **S4.3**：`VariantAWrite.tsx:372` 的 `+新建章` 建完**必须切过去**（`setChapterId`）。
  **建完不切过去，和今天这个没有 `onClick` 的装饰按钮，在屏幕上是同一个样子。**
- **S3.4**：三处旧理由（`session.tsx:116-123`、`session.tsx:617`、`writes.ts:45-46`）
  **必须一并处理** —— 改对，或者删掉并写清为什么。留着一条被自己代码推翻的注释，
  就是给下一个人埋一次同样的坑。

## 一条判据的红态就是现在

**AC5（`+新建章` 真的建章）今天是红的** —— 那个按钮现在没有 `onClick`。
所以这条守卫不需要人工变异：**把你的实现 stash 掉它就该红**。
做不到红，说明测试没咬住按钮，是测试的问题不是实现的问题。

## 规矩

- **每跑绿一条判据就提交一次，不许攒。** 曾经有人在一次集群故障里丢掉 176 行未提交的代码。
- **判据要能证伪**：每条守卫写成「让 X 发生，测试必须红」。变异记原文——
  diff、命令、原始输出，写进 `research/mutation-red-green.md`。**绿只有在红可达时才是信息。**
- **不许合 `main`**，也不许合别的分支。合 `main` 永远等作者点头。
- **不许碰 `backend/`**，不许碰别的 worktree，不许直接联系别的树。
- 验证：`cd frontend && npm run verify`（api:check / typecheck / 全量测试 / build，**一个服务都不起**）。

## 环境红线（作者的机器上有活着的东西）

**作者正在 5173 / 8000 上跑他自己的实例，`demo.navelstar` 是他的真数据。**

- **不许起 `npm run dev`**（5173 写死在 `vite.config.ts:8`），**不许在 8000 上起后端**。
- 例行验证用 `npm run verify` 就够，它不起任何服务。
- 确实要手开界面，两个端口都自己换：
  ```
  python3 -m backend /tmp/wtw-fe-w1.navelstar --port 8123
  cd frontend && VITE_API_BASE=http://127.0.0.1:8123 npm run dev -- --port 5199
  ```
- 测试包一律建在 `/tmp/` 下、名字带上你的 worktree 名。
  **任何情况下不许把 `demo.navelstar` 传给任何命令** —— `seed` 会写它。

## 交回来什么

做完报给 FC（`run_84e1a9fe64c3`）：**提交 sha、判据逐条绿/红的证据位置、卡住的地方。**
不要贴代码正文，不要贴测试全文。前端评审由 Pi 做，我会按你交回的 sha 钉基线。
