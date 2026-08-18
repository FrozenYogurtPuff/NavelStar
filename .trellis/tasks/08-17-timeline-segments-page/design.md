# 技术设计：时间轴页

共享类型与不变式见父任务 `design.md` 第 2 节。本文只写落地方式。

## Boundaries

只改 `frontend/`。不接后端。故事计划页的节点树 pane 与创作页除时间选择器外不动。

## 1 · 模型迁移

### 类型

`TimePoint` 与 `TimeSegment` 合并为 `TimeNode`；`Work.timePoints` / `Work.timeSegments` 合并为 `Work.timeNodes`。

`sequence` 字段删除。所有先后比较改走 `pointRank`。

### `timeOrder`：与 `narrativeOrder` 同构

```ts
const timeOrderCache = new WeakMap<Work, TimeOrder>();

function buildTimeOrder(work: Work): TimeOrder
```

先序遍历：按 `position` 取顶层节点，逐个访问，`folder` 递归进入其子项。产出 `flat`（含 folder，供渲染）、`points`（只含 point，即故事先后）、`rankOf`、`subtree`。

缓存策略与 `narrativeOrder` 一致：`WeakMap<Work>`。会话每次改动生成新 `planWork`，旧条目随之失效，无需手工清理。

**孤儿保护**：`parentId` 指向不存在或成环的节点，追加在末尾而不是丢弃——与 `buildNarrativeOrder` 处理无卷章节同一原则，保证序是全序。

### 受影响的调用点

| 位置 | 现在 | 改为 |
| --- | --- | --- |
| `project()` | 参数 `points: TimePoint[]`，比较 `.sequence` | 参数 `work`，比较 `pointRank` |
| `conceptText()` | 同上 | 同上 |
| `derivedTimeRange()` | 按 `.sequence` 排序取 min/max | 按 `pointRank` |
| `segmentRange` / `pointsInSegment` | 区间语义 | 删除，由 `subtreeOf` 风格的树函数取代 |
| `timeTitle()` | 查 `work.timePoints` | 查 `timeNodes` 中 `kind === "point"` |
| 4 处 selector 的 `[...timePoints].sort(...)` | 读字段排序 | 读 `timeOrder(work).points` |

## 2 · 会话化与数据源统一

### 会话状态

`timeNodes` 提为 `useState`，与 `nodes` 同等对待：

```ts
const [timeNodes, setTimeNodesState] = useState<TimeNode[]>(() => work.timeNodes.map(...));
const timeNodesRef = useRef(timeNodes);

const planWork = useMemo<Work>(() => ({
  ...work,
  nodes,
  timeNodes,          // ← 新增
  chapters: ...,
}), [nodes, timeNodes, beatsByChapter]);
```

### 修掉两处读 fixture 的位置

`VariantAWrite.tsx` 的徽章下拉与 `VariantA.tsx` 的世界观时间选择目前读 `work.timePoints`。改读 `session.planWork`，否则新建的时间点在这两处看不见。

这是本任务必须先做的一步：不做的话所有增删都在这两个界面上"不生效"，看起来像 bug。

### 会话方法

复用计划树已有的同级排序模式（`insertNodeAt` / `moveSiblingNode` 的形状），但时间轴需要**跨父移动**，计划树当初明确排除了这一条。因此新增：

```ts
insertTimeNode(kind, parentId, position): string
renameTimeNode(id, patch: { title?, description? }): void
moveTimeNode(id, targetParentId, targetPosition): void   // 允许换父
dissolveFolder(id): void                                  // 子项升到上一层原位
removeTimeNode(id): void                                  // 时间点：连带清引用
removeFolderWithContents(id): void                        // 另一入口
```

`moveTimeNode` 必须拒绝把文件夹移进自己的子树（否则成环）。这条用 `subtree` 判断，并有单测。

### 引用清理

删除时间点时要清的引用分布在四处：

```
PlanNode.timePointId
PlanNode.textRefs[].timePointId
Chapter.timePointId
Concept.snapshots[id] / Relation.snapshots[id]
```

前两处已在会话的 `nodes` 里。第三处需要新增一个 `chapterTimePoints: Record<string, string | null>` 覆盖层（`beatsByChapter` 的同类做法，很小），**必须做**——因为 `currentStoryTime` 的 explicit 层会读它，留下悬空引用会让徽章显示「未知时点」，是可见的错误。

第四处不做，且不构成缺陷：快照是 `Record<timePointId, string>`，指向已删除时间点的键**永远查不到**，父任务 `design.md` 第 4 节已明确「指向已删除时间点的快照被忽略而不是报错」。它是惰性垃圾，不产生错误显示。设定卡变为可编辑时（P4 关系卡任务）随之清理。

影响面计数照常显示全部四类——四类都读得到，作者应当看到完整影响。

## 3 · 页面

### 结构

```
PlanWorkbench
  ├ planPane === "tree"     → 现有 OutlineWorkbench（不动）
  └ planPane === "timeline" → TimelineWorkbench（新增）
        ├ TimelineList   左栏：筛选框 + 筛选标签 + 树 + 新建按钮
        └ TimelineDetail 右栏：选中项详情
```

### 渲染

由 `timeOrder(work).flat` 直接产出扁平数组，按 `depth` 缩进渲染——**不做递归组件**。理由：扁平数组天然支持后续的筛选（过滤即可）与虚拟化（若将来需要），递归组件两者都要重写。

折叠状态存在组件本地 `Set<folderId>`，折叠时跳过其 `subtree` 区间内的行。

文件夹与时间点靠缩进与展开三角区分，不用图标（作者已确认）。

### 拖拽

复用大纲视图的插入槽模式，但增加"拖入文件夹"：

- 行与行之间是**插入槽**（同级插入）
- 文件夹行本身是**放入目标**（成为其最后一个子项）

两者视觉上要能区分：插入槽是一条线，文件夹放入是整行高亮。

### 筛选

筛选是对 `flat` 的过滤。文件夹在其子孙有命中时保留（否则树会断），自身不参与文本匹配计数。

## 4 · 压力样本

`src/stressFixture.ts` 单独文件，导出一个 200+ 时间点、含多层文件夹的 `Work`。

`SessionProvider` 读 `new URLSearchParams(location.search).get("fixture") === "stress"` 决定用哪份。这是唯一入口，正式界面不放任何按钮。

## 5 · 搜索层占位

`App.tsx` 的 `SearchLayer` 删掉写死的 `hits`，改为一句「全书搜索尚未接入」。保留弹层与快捷键，避免作者以为搜索坏了。

## 6 · 验证

- `timeOrder` / `pointRank` / `moveTimeNode` 的成环拒绝 / `dissolveFolder` 的位置保持，都是纯函数或纯状态变换，用单测覆盖。
- 组件测试覆盖：空文件夹可建、折叠、拖入拖出、解散只删分组、删除影响面弹窗、四种筛选。
- 浏览器回归：拖动后创作页徽章的先后与页面一致（这是「从上往下读即故事先后」这条最关键的验收）。
