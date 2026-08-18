# 技术设计：时序图

共享合同见父任务 `design.md`。本文只写落地方式。

## Boundaries

只改 `frontend/`。不接后端。节点树 pane 与时间轴 pane 的行为不变，只在 `PlanPane` 上加一个值。

## 1 · 一个轴模型，两种数据源

两种模式的差别只在「树从哪来」和「一列的时刻怎么算」。轴的展开、祖先带、渲染全部共用。

```ts
export type ChartTier = "explicit" | "inherited" | "carried";

export type ChartMark = {
  timePointId: string | null;   // null = 初始
  tier: ChartTier;
  /** Line whose mark this is, for colour. null when nothing owns it. */
  lineId: string | null;
};

export type ChartColumn = {
  id: string;
  label: string;
  kind: "node" | "volume" | "chapter" | "beat";
  /** Depth in the source tree; drives the ancestry band. */
  depth: number;
  expandable: boolean;
  /** Distinct story times in this column, earliest first. Empty is legal. */
  marks: ChartMark[];
  /** Competing marks that made currentStoryTime skip a tier. */
  conflicts: number;
};

export type ChartBand = {
  id: string;
  label: string;
  depth: number;
  /** Inclusive column index range this ancestor spans. */
  from: number;
  to: number;
};

export type ChronologyAxis = {
  columns: ChartColumn[];
  bands: ChartBand[];
  /** Rows, earliest first. Index is the y coordinate. */
  rows: TimeNode[];
};

export function chronologyAxis(
  work: Work,
  mode: "node" | "chapter",
  options: { lineId?: string; expanded: ReadonlySet<string> },
): ChronologyAxis;
```

`rows` 就是 `timePointsOf(work)`，不额外排序——纵轴等距，行号即 `pointRank`。

### 展开状态

单一 `expanded: ReadonlySet<string>`，两种模式各存一份。

模式 B 的默认边界是「章」，也就是**卷默认在集合里**。初始化时把全部 `volume.id` 塞进去，之后折叠 / 展开就是普通的增删——不需要为「卷默认展开、章默认折叠」写两套语义。

### 边界摊平

与时间轴页的 `buildTimeOrder` 同一写法：先序遍历，遇到不在 `expanded` 里的项就停下、把它作为一列；在 `expanded` 里的项不占列，改为产出一条 `ChartBand`，然后继续遍历它的子项。

## 2 · 一列的时刻怎么算

PRD 那条规则（自身标注 + 内部内容解析出的时刻，去重）在两种模式下取数不同：

### 模式 A · 节点列

```
自身：node.timePointId，以及每个 textRef 经 timeAt 解析出的时刻
内部：折叠时并入子树所有节点的同样两项
```

`tier` 判定：`node.timePointId` 或 `ref.timePointId` 非空 → `explicit`；靠 `timeAt` 从祖先继承来的 → `inherited`。节点列不会产生 `carried`（那是叙述侧的概念）。

`lineId` 取该节点所属线。

### 模式 B · 位置列

```
对该列覆盖的每一个叙述位置，调用 currentStoryTime，收集结果去重
```

- 节拍列 → 该节拍一个位置
- 章列 → 它的每个节拍；无节拍则章本身一个位置
- 卷列 → 卷内每个章的上述展开

`tier` 直接取 `currentStoryTime` 的 tier，映射：`override`/`explicit` → `explicit`，`inherited` → `inherited`，`carried` → `carried`，`initial` → 归入 `carried`（同样是"没人标过"）。

`lineId` 取来源节点所属线；`carried` / `initial` 无来源 → `null`。

`conflicts` 取该列各位置 `conflicts` 的去重计数。

**性能**：`currentStoryTime` 内部已按 `Work` 缓存 carried 表，逐位置调用不会退化成 O(n²)。整轴构建按 `(work, mode, expanded)` 记忆化，`expanded` 变化才重算。

## 3 · 渲染

SVG，不引图表库。数据量是章数 × 时刻数，纯手写更可控且不多依赖。

```
<svg>
  纵轴刻度（时刻标题，左侧固定列）
  祖先带（每 depth 一行，横向色段）
  每一列：
    ├ 无 marks → 贯穿该列的浅色虚线
    ├ marks ≥ 2 → 一条窄竖线连接首尾
    └ 每个 mark → 一个点，按 tier 决定画法
  冲突列 → 列顶一个小警示
</svg>
```

墨迹强度（作者明确要求连线与空列虚线不能抢戏）：

| 元素 | 画法 |
| --- | --- |
| 点 · explicit | 实心，线色 |
| 点 · inherited | 线色 55% 不透明 |
| 点 · carried | 空心，1px 虚线描边，无填充 |
| 一列多点的连线 | **1px，线色 22% 不透明** |
| 空列虚线 | **1px dashed，中性色 10% 不透明** |
| 冲突标记 | 小三角，警示色 |

横轴列宽固定（约 56px），列数多时整图横向滚动——与节点链、时间轴页一致，不引虚拟化。

## 4 · 接线

- `types.ts`：`PlanPane` 加 `"chronology"`。
- `VariantA.tsx` 的 `PlanHeader`：加第三个按钮，顺序 `[节点树] [时序图] [时间轴]`。
- `PlanWorkbench`：按 `planPane` 三分支。
- 选中联动走已有的 `session.setNodeId` / `setLineId` / `setPlanFocus`；模式 B 点击一列则跳到该章（`session.setChapterId`）。

## 5 · Fixture

现有 fixture 已覆盖需要的形态，不必新增：

| 形态 | 样本 |
| --- | --- |
| 章内节拍时间不一致 | 第三章（雨停 / 南市火光 = 青绫抵司，未拆的信 = 三年前） |
| 多处对应且时间不同 | `n8` 核心诡计，5 处 5 个时刻 |
| 未落笔节点 | `n6` 当众揭穿（有时刻、无对应正文） |
| 三层嵌套 | `n1 → n2 → n7` |
| 空卷 | 无——`v2` 有两章。空卷列的虚线用测试内构造的 work 覆盖 |
| 冲突 | 无——fixture 是一本成立的书。用 `initialNodes` 种子构造，与徽章冲突测试同一做法 |

## 6 · 验证

- `chronologyAxis` 是纯函数，单测覆盖：两种模式的默认边界、展开一层 / 两层、卷折叠成列、章内不一致产生多 marks、未落笔节点在 A 出现在 B 不出现、空列产生空 marks、冲突计数。
- 组件测试覆盖：pane 可进入、`▸` 展开折叠、模式切换保持选中与各自展开集、无拖拽入口（断言轴上没有 `draggable`）。
- 浏览器回归：三档视觉可辨、连线与虚线墨迹确实淡、倒叙折返可见。
