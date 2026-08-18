# 执行计划：时间轴页

五个阶段，每个阶段末尾是一个可提交的回滚点。

## 阶段 1 · 模型迁移

- [ ] `types.ts`：`TimeNode`（`kind: "point" | "folder"`）取代 `TimePoint` + `TimeSegment`；`Work.timeNodes` 取代 `timePoints` + `timeSegments`；删 `sequence`。
- [ ] `model.ts`：`buildTimeOrder` / `timeOrder`（WeakMap 缓存）/ `pointRank` / `timePointsOf(work)`。孤儿与成环节点追加末尾，不丢弃。
- [ ] `model.ts`：`project` 改签名为 `(work, card, timeId)`，比较改走 `pointRank`；`conceptText` 同步。
- [ ] `model.ts`：`derivedTimeRange` 改用 `pointRank`；删除 `segmentRange` / `pointsInSegment`。
- [ ] `model.ts`：`timeTitle` 从 `timeNodes` 里找 `kind === "point"`。
- [ ] `fixture.ts`：6 个时间点 + 3 个文件夹迁移成一棵树，保留现有 id（`t0`–`t5`）。
- [ ] `model.test.ts`：段相关的 4 个测试改写为树版本；补 `timeOrder` 的先序、孤儿、`pointRank` 的初始为 `-Infinity`。

**门槛**：`npm run typecheck` 干净；`npm run test:run` 全绿。此时界面行为不变。

## 阶段 2 · 会话化与数据源统一

- [ ] `session.tsx`：`timeNodes` 提为 state，进 `planWork`。
- [ ] `session.tsx`：新增 `chapterTimePoints` 覆盖层，进 `planWork` 的 chapters 映射。
- [ ] `session.tsx`：`insertTimeNode` / `renameTimeNode` / `moveTimeNode` / `dissolveFolder` / `removeTimeNode` / `removeFolderWithContents`。
- [ ] `moveTimeNode` 拒绝把文件夹移进自己的子树（成环），单测覆盖。
- [ ] `removeTimeNode` 清理 `PlanNode.timePointId`、`textRefs[].timePointId`、`chapterTimePoints`。
- [ ] **修数据源**：`VariantAWrite.tsx` 徽章下拉、`VariantA.tsx` 世界观时间选择，改读 `session.planWork`。

**门槛**：新建一个时间点后，计划页、创作页徽章、世界观页三处下拉**同时**出现它。这是本阶段唯一的验收动作。

## 阶段 3 · 页面骨架

- [ ] `TimelineWorkbench` 两栏，接到 `planPane === "timeline"`——「时间轴」按钮不再是死的。
- [ ] `TimelineList`：由 `timeOrder(work).flat` 扁平渲染 + 缩进，折叠状态存本地 `Set`。
- [ ] `TimelineDetail`：标题、描述、改名；时间点显示引用计数，文件夹不显示。
- [ ] 新建时间点 / 新建文件夹按钮；新建后立即可改名。
- [ ] 删除：时间点走影响面确认弹窗（四类计数）；文件夹默认解散，另一入口连内容删除。

**门槛**：能建空文件夹、能折叠、能删、能解散。

## 阶段 4 · 拖拽

- [ ] 行间插入槽（同级）与文件夹放入目标（成为末子项），两者视觉可区分。
- [ ] 拖动文件夹时整棵子树跟随。
- [ ] 拖入自己子树被拒绝且有反馈。

**门槛**：浏览器里拖一个时间点跨文件夹后，创作页徽章解析出的先后与页面显示一致——这是「从上往下读即故事先后」的关键验收。

## 阶段 5 · 规模与收尾

- [ ] 引用计数：`{ nodes, textRefs, chapters, conceptSnapshots, relationSnapshots }`。
- [ ] 页内筛选框 + 四种筛选标签；文件夹在子孙命中时保留。
- [ ] 「无引用」下批量删除。
- [ ] `stressFixture.ts`（200+ 时间点、多层文件夹）；`SessionProvider` 读 `?fixture=stress`。
- [ ] 各处时间选择器加「＋ 在「X」之后新建时间点」。
- [ ] 右侧详情的「此刻发生的计划节点」「此刻改变的设定与关系」+ 跳转。
- [ ] `App.tsx` 的 `SearchLayer` 改成「全书搜索尚未接入」。
- [ ] `npm run typecheck` / `test:run` / `build`；浏览器回归。

## 已知限制（写进代码注释，不写进界面承诺）

删除时间点不清理 `Concept.snapshots` / `Relation.snapshots` 中的对应键。这些键指向已删除的时间点后永远查不到，`project()` 按父任务合同忽略它们，不产生错误显示。设定卡变为可编辑时（`08-15-relation-cards-injection`）随之清理。

影响面弹窗仍如实显示快照计数——作者应当看到完整影响，即使这一类当前不做物理清理。

## 交给下游的合同

`timeOrder` / `pointRank` 稳定后，P3 时序图的纵轴直接消费，不再自行排序。
