# 技术设计：大纲下钻视图与结构编辑

共享类型与派生合同见父任务 `08-15-story-structure-unification/design.md`。本任务只改 `frontend/`，不接后端。

## 1. 状态与数据源

计划数据从冻结 fixture 进入 `SessionProvider`：

```ts
nodes: PlanNode[]
planWork: Work
planFocusId: string | null
```

- `nodes` 由 `work.nodes` 深拷贝播种，成为节点编辑的唯一源。
- `planWork` 用 `useMemo` 合并动态 `nodes`，并把 `beatsByChapter` 合并回 chapters；计划页、创作页反向提示和所有模型 helper 都只能读 `planWork`。
- `planFocusId === null` 表示当前主体层为选中故事线的根节点；非空表示主体层为该节点的 children。
- `nodeId` 继续表示详情面板选中的节点；它与 `planFocusId` 分开，parent 上下文的高亮由 `planFocusId` 推导。

会话提供以下命令：

```ts
insertPlanNode(lineId, parentId, position): string
ensureChildAndDrill(nodeId): void
reorderPlanNode(nodeId, targetPosition): void
deletePlanNode(nodeId): void
updatePlanNode(nodeId, patch): void
addTextRef(nodeId, span): void
updateTextRef(nodeId, refId, patch): void
removeTextRef(nodeId, refId): void
setPlanFocus(id): void
```

节点和对应正文 id 由会话级递增 ref 生成，不使用数组下标作为 React key。

## 2. 纯树操作

在 `model.ts` 提供纯函数并单测：

```ts
insertNodeAt(nodes, node, position): PlanNode[]
removeNodeSubtree(nodes, nodeId): { nodes: PlanNode[]; removedIds: Set<string> }
moveSiblingNode(nodes, nodeId, targetPosition): PlanNode[]
```

共同不变式：

- 只在相同 `lineId + parentId` 的 sibling group 内修改顺序。
- 每次操作后 sibling `position` 必须从 0 开始连续且唯一。
- `moveSiblingNode` 不修改 `parentId` 或 `lineId`；无效目标和 self no-op 返回行为等价结果。
- `removeNodeSubtree` 级联删除所有后代，并只压缩被删除根节点所在 sibling group。
- 编号始终通过 `nodeNumber(planWork, id)` 派生。

## 3. 层次投影

给定 `planFocusId`：

```ts
currentNodes = planFocusId
  ? childrenOf(planWork, focusNode)
  : rootNodesOf(planWork, lineId)

parentNodes = planFocusId
  ? siblingsOf(planWork, focusNode)
  : []
```

其中 `siblingsOf` 根据 `focusNode.parentId` 选择根节点或父节点的 children。上半部分只显示直接 parent 层，不堆叠所有祖先；完整路径由面包屑承担。

导航命令：

- **主体节点下钻**：已有 children 时 `planFocusId = node.id`；无 children 时先插入第一个 child，再设置 focus。
- **parent 上指箭头**：`planFocusId = focusNode.parentId`，`nodeId = focusNode.id`。
- **parent 节点本体**：`planFocusId = clicked.parentId`，`nodeId = clicked.id`。
- **parent 其他节点下钻**：先把 `planFocusId` 切到目标节点；若无 child 则创建第一个 child。进入已有子线时默认选择第一个 child，确保详情面板指向主体层的可编辑节点。
- **面包屑节点段**：回到该节点所在层，即 `planFocusId = crumb.parentId`，`nodeId = crumb.id`；故事线段回到根层。

删除后如果 `nodeId` 落在被删集合中，优先选择被删节点后的 sibling，其次前一个 sibling，再次 parent。若 `planFocusId` 被删，逐层回退到最近仍存在的 parent；没有则回根层。

## 4. 中栏结构

```text
面包屑：主线 / 2 青绫私信

parent context（下钻后出现，较轻）
1 ───── [2 ↑] ───── 3 ˅

current layer（主体）
+  2.1  ─ + ─  2.2  ─ + ─  2.3  +
```

### 节点卡热区

- 卡片本体任意非按钮区域：选中节点；标题区域保留键盘可访问的按钮语义。
- 当前层拖拽手柄：启动排序，避免拖拽与卡片点击、底部下钻按钮冲突。
- 当前层卡片 hover 右上角显示删除 `×`；按钮阻止冒泡并复用统一的级联确认回调。parent 卡不显示删除入口。
- 当前层底部：有 children 显示 `↓`，无 children 显示 `+`。
- parent 当前 owner 底部：显示上指箭头。
- parent 其他节点底部：有 children 显示 `↓`，无 children 显示 `+`。
- 所有底部按钮必须 `stopPropagation`。

### 视图布局与视觉层级

- 当前层与 parent 层都使用固定宽度节点卡和固定宽度连接槽；节点与连接槽组成 `w-max min-w-full justify-center` 的居中轨道，空间足够时整组均衡居中，空间不足时整组横向滚动，不允许被卡片外层的伸缩宽度拉断。
- 横向滚动容器为卡片 hover 浮起感预留顶部内边距，使用边框与阴影增强层次，避免实际位移造成上边缘和阴影被裁切。
- parent 连接线只作为参考，不渲染插入按钮；当前层连接槽仍承载 hover 插入与拖拽落点。
- 计划页本身固定在浏览器视口高度内，顶栏固定，左侧线树、中栏链条和右侧详情各自独立滚动；列表变长不能把页面整体撑高。
- 视觉上使用“参考层较轻、当前层醒目、详情层可编辑”的三级层级：当前卡片拥有更强边框与阴影，parent 卡片降低强调度，详情面板保持稳定的浅色编辑表面。

### 插入槽

当前层渲染 `nodes.length + 1` 个插入槽：首端、每对节点之间、尾端。槽位平时只保留连线，hover、keyboard focus 或拖拽经过时显示 `+` / drop indicator。parent 层不渲染插入槽。

空根层显示单一插入槽；空子线不会长期存在，因为首次 `+` 会先创建 child 再下钻。

### 拖拽

第一版使用原生 HTML5 drag-and-drop：

- 只有当前层卡片的拖拽手柄可启动。
- drop target 是插入槽，转换为目标 sibling position。
- parent 层没有 `draggable` 和 drop target。
- drag 状态只用于视觉反馈，最终数据更新统一走 `moveSiblingNode`。
- 原生浏览器拖拽图像替换为透明占位，React portal 在 `document.body` 中渲染半透明节点预览并根据 `dragover` 坐标跟随光标。
- 被拖节点降低不透明度，当前插入槽使用轻量脉冲反馈；预览卡只展示编号和节点名，不承载交互。

## 5. 节点详情与对应正文

详情面板改为受控输入：标题、正文、节点级对应时间全部写回 session。

对应正文列表使用节点自身 `textRefs`；当自身为空时显示 `derivedTextRefs` 的灰色推导结果。新增浮层用两组「章 + 可选节拍」选择 from/to，默认 `to = from`；结束位置在用户首次手动修改前跟随起始位置，修改后两端独立。两处及以上时渲染逐处对应时间 select，空值显示灰色继承结果。每处正文旁都显示独立的跳转按钮，跳转到该处的章节或节拍；不再提供节点级「去写对应正文」按钮。

`subtreeTimeRange` 计算排除节点级默认时间后的细节时间范围；`subtreeTimeDiffersFromOwn` 比较节点自身时间与该范围。二者不一致时详情面板只提示，不阻止保存。

跳转通过一次性 `WritingTarget` 传给创作页：章节级引用回到章节顶部，节拍级引用滚动到该节拍范围，但不会误开启节拍范围编辑模式。

新增 helper：

```ts
subtreeOutsideOwn(work, nodeId): NarrativeSpan[]
refOrdinalAt(work, node, point): { index: number; total: number } | null
```

前者用于父子覆盖不一致提示，后者用于创作页「第 N / M 处」。叙述位置比较全部复用 `spanRange` / `spanCovers`，禁止手工比较 chapter 或 beat id。

## 6. 创作页反向提示

`MarginPanel` 按当前章或当前节拍调用 `planNodesAt(planWork, point)`。每个命中节点用 `refOrdinalAt` 求序号；单处对应不显示 N/M，多处对应显示「第 N / M 处」。点击后：

```ts
setSurface("plan")
setLineId(node.lineId)
setPlanFocus(node.parentId)
setNodeId(node.id)
```

目标节点因此出现在主体层，而不是藏在下一层。

## 7. 风险与处理

| 风险 | 处理 |
| --- | --- |
| 某处仍读冻结 `work.nodes`，编辑后界面不刷新 | 计划页、反向提示及相关 helper 调用逐个核对为 `planWork` |
| `planWork` 没合并动态 beats，新增节拍后对应正文选择失效 | `planWork.chapters` 同时合并 `beatsByChapter` |
| 卡片点击、拖拽、下钻三个热区互相触发 | 独立拖拽手柄和底部按钮，按钮统一阻止冒泡 |
| parent 与 current 两层都可编辑导致状态歧义 | parent 禁止插入和拖拽，只允许节点选择与层次导航 |
| 删除后留下失效 focus | 删除命令集中修复 `nodeId` / `planFocusId`，并为回退规则写单测 |

## 8. 验证

- 纯函数测试：插入首中尾、同级移动前后、self no-op、级联删除、position 连续性、两个新 helper 的叙述位置边界。
- 组件测试：插入槽新增、首次创建子节点、parent 上钻、点击 parent 其他节点切换子线、删除确认。
- 手工回归：三层下钻与面包屑返回、parent 横向切换、当前层拖拽首中尾、五处对应正文增删、创作页跳转。
- 最终执行 `npm run typecheck`、`npm run test:run`、`npm run build`。
