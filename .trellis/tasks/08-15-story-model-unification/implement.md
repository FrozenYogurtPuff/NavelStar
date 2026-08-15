# 执行计划：统一故事结构模型

## 顺序

### 1 · 类型层

- [ ] `types.ts`：新增 `NarrativePoint`、`TextRef`、`TimeSegment`、`Tensed`、`Relation`。
- [ ] `types.ts`：`PlanNode` 去掉 `chapterIds`，加入 `position` 与 `textRefs`；确认没有任何 `kind` / folder 字段。
- [ ] `types.ts`：`TimePoint` 加 `sequence`；`Concept` 改为 `{ id; title; type } & Tensed`。
- [ ] `Work` 增加 `relations`、`timeSegments`。

**门槛**：`npm run typecheck` 此时应报出所有消费旧字段的位置，作为后续改动的清单。

### 2 · 派生 helper

- [ ] `model.ts`：`buildNarrativeOrder` + `narrativeIndex`（含 `chapterSpan` 与节拍级/整章级精度标记）。
- [ ] `model.ts`：`nodeNumber`。
- [ ] `model.ts`：`derivedTextRefs`（相邻合并按章序连续判定）。
- [ ] `model.ts`：`derivedTimeRange`。
- [ ] `model.ts`：`timeAt(work, textRef)`。
- [ ] `model.ts`：`project(card, timeId, points)`，替换 `conceptText` 里硬编码的 `["t1".."t4"]`。
- [ ] `model.ts`：改写 `planNodesForChapter` 走 `narrativeIndex` 区间包含。

**门槛**：scratchpad 一次性脚本跑通边界用例（空子树、单节点、跨卷区间、节拍级与整章级混合、父节点自身有值时不做并集）。

### 3 · Fixture

- [ ] `n1 → n2 → n7` 三层嵌套，`n2` 自身有 `body` 与 1 处对应正文。
- [ ] 一个节点带 5 处互不相邻对应正文：2 处节拍级、1 处跨章范围、2 处单章。
- [ ] 一个 `textRefs: []` 但有 `timePointId` 的未落笔节点。
- [ ] 所有 `TimePoint` 补 `sequence`；补一个示例 `TimeSegment`。
- [ ] 补 1–2 张 `Relation` 样本（本期不渲染，仅供 P4 与类型验证）。

### 4 · 现有界面最小适配

只做「能跑不报错」，不重做布局。

- [ ] `VariantA.tsx` `PlanWorkbench` / `NodeTree`：`chapterIds` 渲染改为 `textRefs`；节点前显示 `nodeNumber`；父节点显示灰色推导值。
- [ ] `VariantA.tsx` `WorldWorkbench`：`conceptText` 调用改为 `project`。
- [ ] `VariantAWrite.tsx`：`planNodesForChapter` 相关显示适配。
- [ ] `session.tsx`：移除「fallback 到第一个 leaf」这类假设（任何节点都可选）。

**注意**：`effectiveTime` 的四层重构属于 P2。本期只保证它在新字段下仍能编译运行，行为可暂时维持现状，但需在代码中留 `// P2: 四层推导` 标记。

### 5 · 收尾

- [ ] `npm run typecheck`
- [ ] `npm run build`
- [ ] 浏览器回归：创作页切章、计划页选中任意层级节点、世界观切时间点，均无报错。
- [ ] 确认界面上残留的「基线」文案清单（本期不改文案，交给 P2/P4 统一改，但要列出位置）。

## 回滚点

每个阶段结束提交一次。阶段 1 与阶段 2 是纯新增 + 类型报错，可随时丢弃；阶段 3–4 一旦通过 typecheck 即为可用状态。

## 交给下游的合同

完成后，以下 helper 视为稳定，P1–P4 直接消费，不再各自实现：

`narrativeIndex` · `nodeNumber` · `derivedTextRefs` · `derivedTimeRange` · `timeAt` · `project` · `planNodesForChapter`
