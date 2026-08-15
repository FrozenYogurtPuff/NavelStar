# 技术设计：故事计划文件夹树与结构侧栏

## Data shape

```ts
type PlanFolder = {
  kind: "folder";
  id: string;
  lineId: string;
  parentId: string | null;
  title: string;
  position: number;
};

type PlanLeaf = {
  kind: "leaf";
  id: string;
  lineId: string;
  parentId: string | null;
  title: string;
  body: string;
  chapterIds: string[];
  timePointId: string | null;
  position: number;
};

type PlanNode = PlanFolder | PlanLeaf;
```

folder 仍属于一条 line，使现有线筛选保持简单；跨线组织继续由“线”承担，不允许一个 folder 混装多条线。

## Tree rendering

递归组件先按 `parentId + lineId` 取 children，再按 position 排序：

- folder：本地 expanded state、chevron、folder icon、子项数量；不触发 `setNodeId`。
- leaf：可选择，展示正文摘要、时间 leaf 和挂章标签。

右侧详情通过 `kind === "leaf"` 类型收窄。session 的 `nodeId` 继续只保存 leaf id，fallback 选择第一个 leaf。

## Fixture migration

新增 folder id，把原 `n1`–`n5` 改为 leaf 并移动到对应 folder。保留叶节点业务引用，避免上下文 fixture 失效。

## Search placement

`StructureTree` 顶部先渲染搜索按钮，再渲染“作品结构/卷与章”标题和添加按钮；删除底部固定搜索块。搜索 session 与 overlay 不改。

## Dependency

本任务消费嵌套时间节点子任务提供的 `timeLeaves`/路径 helper，计划详情 selector 不直接遍历 `work.timePoints`。
