# 统一故事结构模型

父任务：`08-15-story-structure-unification`（共享合同见其 `design.md`）

## Goal

把 `frontend/` 的计划与时间模型改成统一形状：没有 folder / leaf 二分，节点可对应多处互不相邻的正文，对应时间分节点级与正文处两级，编号与父节点属性全部由子树推导。

这是整棵任务树的地基，后续四个子任务都消费本任务定下的类型与 helper。

## Requirements

覆盖父任务源需求 1–5 与 15 的数据形状。

### 模型

- `PlanNode` 去掉一切 folder / leaf 判别，任何节点都可以有正文、有对应正文、有子节点。
- 新增 `position`，同一 `(lineId, parentId)` 分组内唯一且连续。
- `chapterIds: string[]` 替换为 `textRefs: TextRef[]`，每个 `TextRef` 是一段 `from → to` 的叙述区间，端点为 `(章, 可选节拍)`；`from === to` 表示单点。
- `TextRef` 带可空 `timePointId`，留空表示继承节点级 `timePointId`。
- `TimePoint` 新增 `sequence`，作为唯一顺序来源；不引入第二套排序字段。
- `Concept` 与新增的 `Relation` 共用同一组时态字段（初始描述、快照表、存在区间）。本任务只落类型与 fixture，界面留给 P4。

### 派生逻辑

- `narrativeIndex(work, point)`：把 `(章, 节拍)` 映射为全书线性序号。所有区间比较必须走它。
- `nodeNumber(work, nodeId)`：按 `position` 递归推导 `2`、`2.1`、`2.1.1`。
- `derivedTextRefs(work, nodeId)`：子树 `textRefs` 并集，合并相邻区间。
- `derivedTimeRange(work, nodeId)`：子树对应时间的最早 – 最晚区间。
- `timeAt(work, textRef)`：`TextRef.timePointId ?? 节点 ?? 最近有值的祖先`。
- 节点自身有值时以自身为准，推导值仅在自身为空时生效。

### Fixture

- 现有 `n1`–`n5` 改为新形状，保留 id。
- 至少一个节点带 **5 处互不相邻的对应正文**，且其中至少两处是节拍粒度、一处是跨章范围——用于验证需求 5。
- 至少一个节点**无对应正文但有对应时间**，用于验证未落笔节点。
- 至少三层嵌套，且中间层节点自身带正文内容（证明它不是空壳）。

### 迁移

- 现有引用 `chapterIds` 的位置（`planNodesForChapter`、计划详情、上下文 fixture）全部改用 `textRefs`。
- 本任务不改界面布局，只保证现有页面在新模型下仍能渲染；视图重做属于 P1。

## Acceptance Criteria

- [ ] `types.ts` 中 `PlanNode` 不含任何 folder / leaf 判别字段，`textRefs` 为数组。
- [ ] fixture 中存在一个挂 5 处互不相邻正文的节点，其中含节拍粒度与跨章范围。
- [ ] fixture 中存在无对应正文但有对应时间的节点，且能正常渲染。
- [ ] `nodeNumber` 对三层嵌套返回 `2.1.1` 形式的编号，且随 `position` 变化。
- [ ] `derivedTextRefs` 对父节点返回合并后的并集，相邻章合并为区间。
- [ ] `derivedTimeRange` 对父节点返回区间；父节点自身有对应时间时以自身为准。
- [ ] `narrativeIndex` 是全项目唯一的叙述位置比较入口，无处自行比较 id。
- [ ] `Concept` 与 `Relation` 共用同一组时态字段，投影函数只存在一份。
- [ ] 现有故事计划页与创作页在新模型下可正常渲染，无运行时报错。
- [ ] `npm run typecheck` 与 `npm run build` 通过。

## Out of Scope

- 大纲下钻视图、对应正文的编辑界面（P1）
- 时间轴分段与当前故事时间四层推导（P2）
- 时序图（P3）
- 关系卡界面与注入合同（P4）
- 后端持久化
