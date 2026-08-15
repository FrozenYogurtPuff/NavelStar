# 技术设计：工作台交互与层级导航重构

## Boundaries

本任务只重构正式前端 `frontend/` 的模型 fixture、会话状态和交互承载，不接入后端持久化。现有 A · 工作台布局、普通纯文本正文和 `✦` 协作流继续作为界面合同。

## Shared Contracts

### Folder / leaf

时间轴与故事计划都采用显式 discriminant：

```ts
type TreeKind = "folder" | "leaf";
```

- folder：标题、父级、同级排序；只展开/折叠。
- leaf：可被选择，并携带相应业务字段。
- 所有 selector、有效时间推导和详情面板在类型与运行时都只接受 leaf id。

### Timeline ordering

文件夹层级用于浏览，不隐含故事先后。时间叶节点拥有独立的 `sequence`，所有有效节点列表和“更早快照”查找按 `sequence` 排序。“初始节点”作为系统合成节点排在任何叶节点之前。

### Beat boundary updates

handler 拖动生成一个原子更新集合，而不是只更新当前 beat：

```ts
type BeatRangeUpdate = {
  beatId: string;
  range: { start: number; end: number } | null;
};
```

共享边界移动时同时更新当前 beat 和紧邻 beat，段落所有权在两者之间转移；session 用单次 state update 应用全部范围，避免中间重叠帧。相邻 Beat 可被转移为 null；空范围 Beat 通过正文 pointer 驱动的初始标定状态机重新获得范围。

## Integration Order

1. 先完成 Beat 子任务，稳定正文事件与范围更新合同。
2. 完成时间节点子任务，提供 `selectableTimePoints`、层级路径和时间顺序 helper。
3. 故事计划子任务复用时间叶节点 selector，并改造自身 folder/leaf 树。
4. 统一更新产品文档和浏览器回归。

## Compatibility

- 保留现有 leaf id（`t1`–`t4`、`n1`–`n5`），避免章节、设定快照和上下文 fixture 全量迁移。
- 新增 folder id，不允许旧引用指向 folder。
- 内部 `Concept.baseline` 字段暂可保留，用户可见文案全部改为“初始节点”；后端合同确定时再做存储字段迁移。
- Beat 范围继续使用章节 UTF-16 offset 存储，但所有交互结果必须落在逻辑段落边界。

## Verification Strategy

- TypeScript 对 folder/leaf 的错误访问应在编译期暴露。
- 浏览器测试覆盖 Beat 共享边界、段落点击切换、页边退出、协作框外部关闭。
- 时间测试覆盖文件夹不可选、叶节点可选、初始节点第一、有效节点按 sequence 排序。
- 计划测试覆盖文件夹折叠、文件夹不打开详情、叶节点挂章与时间选择。
