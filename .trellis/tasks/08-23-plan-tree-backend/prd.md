# 故事计划持久化：线、节点、对应正文

父任务：[`08-23-backend-backfill`](../08-23-backend-backfill/prd.md)　对应 `docs/frontend-roadmap.md:58` 切片 6 的一部分。

## 顺序

依赖 `08-23-work-package-and-read` 收敛。与 `manuscript-save-and-beats`、`timeline-backend` 不互相依赖，可并行。

与 `timeline-backend` 有一处交界：计划节点与对应正文都持有 `timePointId`。**引用的清理归 `timeline-backend`**（删时间点时由它级联），本 child 只负责写入与读取这个字段本身。

## Goal

作者在故事计划页建的线、节点树、每个节点的多处对应正文，重开后一字不差——包括**顺序**与**层级**，因为节点编号 `2.1.1` 与「第 N / M 处」都是从顺序推导的。

## Requirements

### 后端

- `story_line` / `plan_node` / `text_ref` 三张表的写入（父任务 design 1.2）。
- 节点插入到精确位置；同级重排（`model.ts:317` `moveSiblingNode`）；级联删除整棵子树（`model.ts:340` `removeNodeSubtree`）。重排与级联都在**一个事务**里完成。
- 不变量校验：整棵子树同线；`position` 在同一 parent 下唯一且连续；`text_ref` 的 `position` 决定「第 N 处」。
- 章被删除后指向它的对应处失效（`08-14-first-version-scope/prd.md:136`）。本 child 只需保证外键/清理规则存在；建章删章的界面不在本树范围内。
- **不做**：节点编号、子树并集推导、子树时间区间——全是派生（父任务 design 1.3）。

### 前端

- `insertPlanNode` / `ensureChildAndDrill` / `reorderPlanNode` / `deletePlanNode` / `updateNode` / `addTextRef` / `updateTextRef` / `removeTextRef`（`session.tsx:354,375,391,417,428,441,460,797`）接上写调用，乐观更新 + 失败回滚。
- id 生成方式改成父任务 design 3.1 定下的形式（现在是 `n${seq}` / `ref-${nodeId}-${seq}`，`session.tsx:359,429`）。
- **`insertPlanNode` 与 `ensureChildAndDrill` 的同步返回 id 不得破坏**——`ensureChildAndDrill`（`session.tsx:375`）建完子节点立刻用它的 id 选中并下钻，改成异步会让下钻手感垮掉。

## Acceptance Criteria

- [ ] 建线、建节点、下钻建子节点、拖拽重排、删除子树，逐项重开后仍在，且顺序与层级一致。
- [ ] 节点编号在重开后仍是 `2`、`2.1`、`2.1.1`，因为顺序被完整保存了（编号本身仍是前端推导）。
- [ ] 一个节点挂五处互不相邻的对应正文，重开后五处都在、顺序一致、「第 N / M 处」显示正确。
- [ ] 对应正文的端点覆盖四种形态：单章、章范围、单节拍、节拍范围，各自重开后仍正确。
- [ ] 节点的对应时间、每一处对应正文自己的对应时间，重开后仍在。
- [ ] 制造一个跨线的父子关系的请求被服务端拒绝。
- [ ] 删除一个有三层子树的节点，整棵子树一起消失，不留孤儿。
- [ ] 断开后端时写入失败回滚，界面不出现「看起来成功了其实没存」。
- [ ] 下钻（`ensureChildAndDrill`）手感不变：建完子节点立刻选中，不闪、不等。
- [ ] 前后端验证命令全绿。
