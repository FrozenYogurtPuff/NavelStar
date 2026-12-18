# 临时状态：设定卡与关系卡的后端缺位，前端用种子数据顶着

> **已结（2026-12-08 标）。** 设定卡与关系卡的后端早已接上，前端不再用种子数据顶着（`withDeferredCards` 已删）。留着只作记录。

> 由 CONTROL 会话维护。2026-08-24 记。
> **这是一个已知的、有意为之的临时状态，不是缺陷。** 但它会骗人，所以记在这里。

---

## 现在是什么样

`backend-backfill` 的后端已经在跑，`GET /work` 从真的 `.navelstar` 包读数据。但**概念（concepts）与关系（relations）不归它**，后端对这两项返回空数组。

前端 `frontend/src/session.tsx:247` 有个补丁把 fixture 里的那两份塞回去：

```ts
function withDeferredCards(loaded: Work): Work {
  return { ...loaded, concepts: sampleWork.concepts, relations: sampleWork.relations };
}
```

所以「世界 · 设定」页面上是**混着的**：

| 页面上的东西 | 来源 | 改了会怎样 |
| --- | --- | --- |
| 卷、章、正文、时间轴、计划树、资料 | 真后端 | 存盘，刷新还在 |
| **设定卡、关系卡** | **fixture 种子** | **只在内存里，刷新就没** |

旁边还有个同类补丁 `withMockedPanels`，性质一样。

## 为什么是这样

两层原因叠加：

1. **边界本来就这么划的。** 概念、关系、快照 / 版本、存在区间、投影 `projectCard`、上下文清单 `buildContextList` 归 `08-15-relation-cards-injection`；其余归 `08-23-backend-backfill`。`time_node` 归 `backend-backfill`，`08-15` 只读它并注册级联钩子——因为快照以时间点 id 为键、存在区间指向时间点。
2. **用户于 2026-08-23 明确推迟了 `08-15` 的后端**：「relation-cards-injection可以先不建backend，等backend-backfill的feature施工后端，并入main后再更新进展，基于当前版本的后端进行处理。」

## 用户的决定（2026-08-24）

- **划分不变。** 卡片后端不并给 `backend-backfill`。
- **种子数据保留。** 设定页有东西看，优先于「一眼看得出没接后端」。

考虑过但否掉的方案：把卡片那两张表并给 `backend-backfill` 顺手做掉（地基、迁移、`time_node`、级联钩子机制都已经在它手里）。代价是卡片的领域含义要由它猜，而当初分两棵树正是为了避免这个。

## 什么时候消失

`backend-backfill` 并入 `main` 之后，`08-15-relation-cards-injection` 重开一轮，基于那时的真实后端补上卡片的表与接口。那一轮要做的收尾：

- 删掉 `session.tsx` 的 `withDeferredCards`
- 一并检查 `withMockedPanels` 是否也该退场
- 用 `backend-backfill` 交出的三样交接物：包布局、迁移怎么加、级联钩子怎么注册
  （见 `docs/tasks/08-23-work-package-and-read/research/handoff-to-08-15.md`）

代码注释已写明：去掉 `withDeferredCards` 之后世界观页仍能正确渲染，只是空的。
