# 技术设计：章节与时间轴选取模态框

## Boundaries

只改 `frontend/`。不新增会话方法（除已有的 `insertTimeNodeAfter`），不接后端。两个 picker 是**只读选取**，写回由调用方用既有方法完成。

## 1 · 一个树选取组件，两种数据源

两个 picker 的差别只在「树从哪来」「哪些项可选」「行右侧显示什么」。搜索、折叠、祖先保留、空态、遮罩与 `Esc` 全部共用。

```ts
export type PickerRow = {
  id: string;
  label: string;
  depth: number;
  selectable: boolean;
  /** Rendered at the end of the row: reference counts, granularity hints. */
  hint?: string;
  /** Only expandable rows get a disclosure triangle. */
  expandable: boolean;
};

export function TreePicker(props: {
  title: string;
  rows: PickerRow[];
  selectedId: string | null;
  onPick: (id: string) => void;
  onClose: () => void;
  /** Rendered above the tree, e.g. 初始 in the timeline picker. */
  leading?: ReactNode;
  /** Rendered under the tree, e.g. ＋ 新建时间点. */
  footer?: ReactNode;
}): ReactElement;
```

行由调用方摊平后传入——与时间轴页一致的做法：**扁平数组 + `depth` 缩进，不用递归组件**。筛选就是过滤，折叠就是跳过一段区间，两者都不需要重写渲染。

### 折叠与搜索的交互

折叠状态存 `TreePicker` 本地 `Set<id>`。搜索时：

- 命中判定只看行自身的 `label`。
- **命中项的全部祖先一并保留**，否则树散成孤儿行——时间轴页踩过这个坑，`hits` 在空查询时恒为真也踩过，两条都在 `.trellis/spec/frontend/quality-guidelines.md` 里。
- 搜索期间忽略折叠状态，否则命中项可能藏在收起的分支里。

## 2 · 两个数据源

### 章节 picker

```ts
function chapterPickerRows(work: Work): PickerRow[]
```

`卷 → 章 → 节拍`，与 `buildNarrativeOrder` 同序（卷内按 `work.chapters` 顺序，无卷的章追加末尾）。

| 行 | selectable | hint |
| --- | --- | --- |
| 卷 | **false** | 章数 |
| 章 | true | 「整章」 |
| 节拍 | true | 字数或范围 |

id 用 `chapterId` 与 `chapterId:beatId`，与 `narrativeIndex` 的 key 同形，回传时 split 即得 `NarrativePoint`。

### 时间轴 picker

```ts
function timePickerRows(work: Work): PickerRow[]
```

直接消费 `timeOrder(work).flat`，已有 `depth`。

| 行 | selectable | hint |
| --- | --- | --- |
| 文件夹 | **false** | 内含时间点数 |
| 时间点 | true | `N 节点 · M 快照`（`timePointUsage`） |

「初始」不在树里（它是合成值），走 `leading` 插槽，`id` 用 `""`，回传时转成 `null`。

## 3 · 调用方

新增一个轻量 hook 管理"当前打开哪个 picker"，避免五处各写一套开关：

```ts
type PickerRequest =
  | { kind: "chapter"; current: NarrativePoint | null; onPick: (point: NarrativePoint) => void }
  | { kind: "time"; current: string | null; onPick: (id: string | null) => void };
```

放在 `VariantA` 层用 `useState<PickerRequest | null>`，通过 context 或 prop 下发。**倾向 context**：调用点分散在三个 surface（计划、创作、世界观），prop 钻透太深。

### 五个接入点

| # | 位置 | 改法 |
| --- | --- | --- |
| 1 | 新增一处对应正文 | 四个 `<select>` → 两个按钮（起点 / 终点），各调一次 chapter picker。选完起点后终点默认同值 |
| 2 | 节点的对应时间 | `<select>` → 按钮 + time picker |
| 3 | 每处对应正文的对应时间 | 同上，行内按钮 |
| 4 | 创作页徽章的本轮覆盖 | 自绘列表 → time picker；冲突列表与「去计划页」保留在徽章面板里 |
| 5 | 世界观页的查看时间点 | `<select>` → 按钮 + time picker |

第 2、3、5 处的「＋ 在 X 之后新建时间点」移到 picker 的 `footer` 插槽，调 `session.insertTimeNodeAfter`。

**第 4 处要小心**：徽章面板已经承载冲突选定与跳转，不能整个替换成 picker。只把"选一个时间点"那段列表换掉。

## 4 · 复用既有的模态框语法

`App.tsx` 的 `SearchLayer` 已经是一个遮罩弹层（`absolute inset-0 z-40` + `backdrop-blur` + 点遮罩关闭）。picker 沿用同一视觉与关闭行为，但**不复用它的实现**——那个是搜索占位，职责不同。

`Esc` 与遮罩关闭走与 `CurrentStoryTimePicker` 相同的 `useEffect` + `document` 监听写法。

## 5 · 验证

- `chapterPickerRows` / `timePickerRows` 是纯函数：覆盖层级顺序、可选性、无卷章节、空文件夹、hint 内容。
- `TreePicker` 组件测试：搜索保留祖先、空查询不误判、无结果空态、折叠、不可选项无按钮、`Esc` 与遮罩关闭。
- 接入点组件测试：新增对应正文走两次 picker 得到单点与范围；五处都不再有原生 `<select>`。
- 浏览器回归：`?fixture=stress` 下时间轴 picker 的 240 个时间点可搜可折可选。
