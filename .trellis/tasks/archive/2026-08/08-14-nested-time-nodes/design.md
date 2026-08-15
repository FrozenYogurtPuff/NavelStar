# 技术设计：嵌套时间节点

## Data shape

采用 normalized flat tree，避免把递归 children 写进 fixture：

```ts
type TimeFolder = {
  kind: "folder";
  id: string;
  parentId: string | null;
  title: string;
  position: number;
};

type TimeLeaf = {
  kind: "leaf";
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  position: number;
  sequence: number;
};

type TimePoint = TimeFolder | TimeLeaf;
```

`position` 控制同级树显示；`sequence` 只存在于 leaf，控制故事时间先后。

## Model helpers

- `timeLeaves(work)`：类型收窄并按 sequence 排序。
- `timeChildren(work, parentId)`：按 position 返回 folder/leaf children。
- `timePath(work, id)`：返回 folder breadcrumb。
- `timeLeafById(work, id)`：只接受 leaf。
- `timeTitle`：null 返回“初始节点”，folder id 返回未知节点而不是被接受。
- `conceptText`：按 leaf sequence 向前寻找最近快照。

## UI

### Timeline page

在 `PlanWorkbench` 的 timeline pane 渲染递归 `TimeTreeItem`。folder 行只有 disclosure；leaf 行可选择。初始节点作为树顶部独立系统行。

### Effective node picker

使用扁平 chronological list：初始节点第一，其余 leaf 按 sequence。每个 leaf 可显示 folder path 作为辅助信息。`time.id` 而不是“是否 override”决定高亮，保证默认推导也高亮。

### Native selects

原型阶段使用 `<optgroup>` 或带路径前缀的 leaf option；folder 不生成 option。空字符串继续代表初始节点。

## Migration

fixture 保留 `t1`–`t4`，新增 folder id。章节与 snapshot 无需改引用。内部 `baseline` 存储字段不在本任务改名，所有用户可见文案改为“初始节点”。
