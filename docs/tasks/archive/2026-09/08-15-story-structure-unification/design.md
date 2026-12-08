# 技术设计：故事结构统一（跨子任务共享合同）

本文只定义**跨子任务共享**的类型、推导规则与不变式。各子任务的内部实现写在自己的 `design.md`。

## Boundaries

只重构 `frontend/` 的 fixture 模型、会话状态与交互承载，不接入后端持久化。现有 A · 工作台布局、纯文本正文编辑与 `✦` 协作流继续作为界面合同。

## 1 · 计划树

### 类型

```ts
type StoryLine = {
  id: string;
  title: string;
  color: string;
};

type NarrativePoint = {
  chapterId: string;
  beatId: string | null;       // null = 整章粒度
};

type TextRef = {               // UI 文案：对应正文
  id: string;
  from: NarrativePoint;
  to: NarrativePoint;          // from 与 to 相等即单点
  timePointId: string | null;  // UI 文案：对应时间；null = 继承节点级
};

type PlanNode = {
  id: string;
  lineId: string;              // 整棵子树同线
  parentId: string | null;     // null = 直接挂在根线上
  position: number;            // 同级顺序
  title: string;
  body: string;
  textRefs: TextRef[];         // 可为空；多处对应是常态而非例外
  timePointId: string | null;  // 节点级对应时间；未落笔节点唯一可存处
};
```

**没有 `kind` 判别字段。**不存在 folder。子线不是独立对象，就是 `children(node)`。

### 不变式

- `lineId` 在整棵子树上一致；移动节点跨线时整棵子树一起改。
- `position` 在同一 `(lineId, parentId)` 分组内唯一且连续。
- `textRefs[].from` 不得晚于 `to`（按全书线性序比较）。
- 允许 `textRefs` 为空、允许多段、允许段与段之间不相邻。

### 派生量（不存储）

| 派生量 | 函数 | 规则 |
| --- | --- | --- |
| 节点编号 | `nodeNumber(work, nodeId)` | 按 `position` 递归拼接，`2`、`2.1`、`2.1.1` |
| 父节点对应正文 | `derivedTextRefs(work, nodeId)` | 子树全部 `textRefs` 的并集，合并相邻后输出（「第 3、7、9–12、16 章」）。节点自身有 `textRefs` 时以自身为准 |
| 父节点对应时间 | `derivedTimeRange(work, nodeId)` | 子树全部对应时间的最早 – 最晚区间。节点自身有 `timePointId` 时以自身为准 |
| 某处正文的对应时间 | `timeAt(work, node, ref)` | `TextRef.timePointId ?? node.timePointId ?? 最近有值的祖先节点` |

父子不一致（手工值不覆盖子树）只产生提示，不阻止保存。

派生结果都带一个 `derived` 布尔，供界面决定是否灰显：

```ts
type ResolvedSpans     = { derived: boolean; spans: NarrativeSpan[] };
type ResolvedTimeRange = { derived: boolean; from: string; to: string };
```

标记放在整个结果上而不是逐项，因为「这个节点的值是自己填的还是推出来的」本来就是节点级判断。

### 线性序

`NarrativePoint` 的比较依赖一个全书线性序：

```ts
function narrativeIndex(work: Work, point: NarrativePoint): number   // -1 = 已失效
function spanRange(work: Work, span: NarrativeSpan): [number, number] | null
function spanCovers(work: Work, span: NarrativeSpan, point: NarrativePoint): boolean
```

由 `volumes → chapters → beats` 的顺序展开生成；不属于任何已知卷的章追加在最后，保证序是全序且确定。所有区间包含判断、时序图横轴、父节点包络合并都走这一组函数，不允许各处自行比较 id。

`spanRange` **两端各自展开再取并集**，不是「`from` 取起点、`to` 取终点」：

- 整章端点展开为该章的完整槽位区间，因此「节点对应第三章」自动覆盖第三章的每个节拍；
- 端点写反时结果与写正相同（早期实现按 from/to 固定取端，反向区间会丢掉一端的整章槽位，已由测试捕获）。

## 2 · 时间轴

### 时间轴是一棵树，顺序就是这棵树摊平的样子

```ts
type TimeNode = {
  id: string;
  parentId: string | null;     // null = 顶层
  position: number;            // 同级顺序
  kind: "point" | "folder";    // point = 一个时刻；folder = 一段时间
  title: string;
  description: string;
};
```

`Work` 只持有 `timeNodes: TimeNode[]`。**没有 `sequence` 字段**：故事先后由这棵树的先序遍历给出。

```ts
function timeOrder(work: Work): {
  flat: TimeNode[];                    // 先序遍历，含 folder，供渲染
  points: TimeNode[];                  // 只含 point，按故事先后
  rankOf: Map<string, number>;         // pointId -> 在 points 中的下标
  subtree: Map<string, [number, number]>;  // folderId -> 它在 flat 中的闭区间
}
function pointRank(work: Work, timePointId: string | null): number  // null = -Infinity
```

与叙述侧完全同构：`narrativeOrder` 把 `卷 → 章 → 节拍` 摊平成线性位置，`timeOrder` 把 `文件夹 → 时间点` 摊平成线性先后。两边共用同一套「摊平 + 缓存 + 比较」写法。

### 为什么用树，而不是「扁平列表 + 区间」

先前的方案把段存成一段区间（先按 `sequence` 值，后改按端点），需要一条不变式来保证「段是连续的」，并要写代码校验它。

改成树之后，**这条不变式变成结构上不可能违反**：一个文件夹装的就是它的子项，摊平后必然挨着。作者无法表达出「装着 t1、t9、t17 但跳过中间」的分组，因为没有语法可以写出它。

| | 扁平列表 + 区间 | 树 |
| --- | --- | --- |
| 「段必须连续」 | 需要校验 | 结构自带，无从违反 |
| 空文件夹 | 不可能存在（没有点就没有区间） | 允许，可先占位再往里填 |
| 建立方式 | 需要「选中一段连续的时间点」这种新交互 | 新建 + 拖入，与文件管理器一致 |
| 顺序数量 | 一套（`sequence`） | 一套（树的先序） |
| 同级段重叠 | 需要校验 | 结构上不可能 |

### folder / leaf 在这里成立，在计划树上不成立

故事计划里废掉了 folder / leaf 的区分，理由是「第二幕」本身就是一条安排、同时还能继续拆，强行让它变成空壳是模型迁就实现。

时间轴上这个区分是对的，因为两者语义不同：

| 对象 | 是什么 |
| --- | --- |
| 计划节点「第二幕」 | 一条安排，**并且**能拆成子线 |
| 时间文件夹「卷一 · 青绫」 | **一段时间**，它不是一个时刻 |

设定与关系的快照只能挂在一个时刻上。文件夹不能被选作对应时间——这不别扭，因为它本来就不是时刻。

同一种形式在两处一对一错，取决于对象本身的语义，不是前后矛盾。

### 不变式

- **只有一套顺序**：树的先序遍历。不存在第二个排序字段。
- `position` 在同一 `parentId` 分组内唯一且连续。
- `kind: "folder"` 的节点**不可**被任何时间选择器选中；所有 selector 只提供「初始」与 `kind: "point"`。
- 允许空文件夹。
- 文件夹可以嵌套文件夹与时间点，二者可交错。
- 删除文件夹默认**只解散分组**：子项升到上一层的原位置，时间点及其快照、引用一律不动。连同内容一起删除是另一个明确入口，须列出影响面。
- 系统首项「初始」是合成值（`timePointId === null`），不在树中，不可删除，`pointRank` 为 `-Infinity`。

### 派生量

| 派生量 | 用途 |
| --- | --- |
| 时间点引用计数 | `{ nodes, textRefs, chapters, conceptSnapshots, relationSnapshots }`，用于列表徽章与「无引用」筛选 |
| 文件夹的区间标签 | 由子树中首尾两个时间点的标题生成 |

## 3 · 当前故事时间推导

创作页徽章与所有投影共用同一个函数。旧名「有效时点」全部替换。

```ts
function currentStoryTime(
  work: Work,
  at: NarrativePoint,
  override?: string | null,
): {
  id: string | null;           // null = 初始
  title: string;
  tier: "override" | "explicit" | "inherited" | "carried" | "initial";
  source: string;              // 面向作者的来源说明
  conflicts?: string[];        // tier 落空是因为冲突时列出竞争的时间点
}
```

四层加一个临时覆盖：

| 层 | 规则 |
| --- | --- |
| `override` | 本轮临时覆盖，不写回作品 |
| `explicit` | 覆盖该位置的 `TextRef.timePointId`（更精确者优先：节拍级 > 整章级）；其次是章上手工钉住的时间点 |
| `inherited` | 上述 `TextRef` 所属节点的 `timePointId`，再沿祖先节点向上 |
| `carried` | 沿**叙述顺序**向前，最近一个能解析出时间的位置 |
| `initial` | 初始 |

**冲突不猜。**同一位置被多个 `TextRef` 覆盖且显式时间不一致时，跳过该层继续向下，并在返回值里带上 `conflicts`，界面显示「此处有 N 处冲突标注」。

作者在徽章上选定其中之一时，**结果只作 `override`（本轮生效，不写回作品）**，并同时提供跳转到计划页查看这 N 处的入口。不写回的理由：冲突的根源是多个计划节点自身矛盾，在创作页静默改写计划数据会让作者事后无从追溯是谁改了哪个节点；正确的修法在计划页。

`carried` 层若朴素实现（每个位置向前线性扫描）在全书尺度是 O(n²)。实现须一次性预计算「每个 slot 的 carried 结果」前缀数组，与 `narrativeOrder` 一样按 `Work` 缓存在 `WeakMap` 上。

## 4 · 世界观时态投影

```ts
type Tensed = {
  description: string;                     // 初始描述
  snapshots: Record<string, string>;       // timePointId -> 该时刻起的整份描述
  existsFrom: string | null;               // null = 自始存在
  existsUntil: string | null;              // null = 一直存在
};

type Concept  = { id; title; type; } & Tensed;
type Relation = { id; aId; bId; type; directed: boolean } & Tensed;
```

概念与关系**共用同一套时态机制**，投影函数只写一份：

```ts
function project(work: Work, card: Tensed, timeId: string | null):
  | { state: "not-yet" }        // timeId 早于 existsFrom
  | { state: "ended" }          // timeId 晚于 existsUntil
  | { state: "active"; text: string; asOf: string | null }
```

先后一律用 `pointRank(work, id)` 比较，不再读 `sequence` 字段。`active` 时取 rank 不晚于当前的最近一份快照，没有则用初始描述；`asOf` 是该快照所属时间点，用于注入前缀。

约定：**「初始」（`timeId === null`）早于一切具名时间点**，因此 `existsFrom` 非空的卡在初始下判为 `not-yet`。指向已删除时间点的快照被忽略而不是报错——时间点删除会连带清快照，孤儿快照只可能是脏数据。

## 5 · 注入合同

上下文清单构建时，每张设定 / 关系卡按 `project()` 的结果处理：

| state | 清单中的呈现 | 默认是否注入 |
| --- | --- | --- |
| `not-yet` | 标记「此刻尚未出现」 | 否，可手工加入 |
| `ended` | 标记「此刻已不成立」 | 否，可手工加入 |
| `active` | 正常 | 是 |

注入文本前缀：`（截至：<asOf 的标题，或「初始」>）`。

计划节点进入上下文时，必须标注为**尚未在正文中发生的安排**，不得与已成立事实混排。

## 6 · 术语与迁移

| 旧 | 新 | 范围 |
| --- | --- | --- |
| 基线 | 初始 | 用户可见文案。字段一并改名 `Concept.baseline` → `Tensed.description`：`Tensed` 要被概念与关系共用，留一个只对概念成立的旧名会让共享类型说不通，而当前还没有持久化，改名无成本 |
| 有效时点 | 当前故事时间 | 函数与文案一起改，**在 P2 交付四层推导时**。P0 不提前改标签——新名字承诺的是新规则，规则没到位就改名会误导 |
| 落点 / 锚 | 对应正文 | 用户可见文案；内部类型名 `TextRef` |
| 时刻（节点字段） | 对应时间 | 用户可见文案。节点有 ≥2 处对应正文时，节点级字段显示为「默认对应时间」 |
| `chapterIds: string[]` | `textRefs: TextRef[]` | 模型迁移，无向后兼容包袱（仍是 fixture 阶段） |
| `PlanLine` | `StoryLine` | 类型名统一，避免与「计划节点」混读 |
| `TimePoint` + `TimeSegment` + `sequence` | `TimeNode`（`kind: point / folder`）+ 树的先序 | 段改成文件夹树后，「连续」由结构保证而非校验保证；`sequence` 随之取消 |

fixture 保留现有 id（`t0`–`t5`、`n1`–`n8`、`c1`–`c8`、`b1`–`b6`），新增 `position`、文件夹与 `TextRef` id。

## 7 · 验证策略

- 类型层面：`PlanNode` 无判别字段后，folder 相关的防御性分支应在编译期全部消失。
- `narrativeIndex` 与 `currentStoryTime` 应可脱离 UI 单独验证（含冲突分支与 `carried` 分支）。
- 时间轴需要一份 200+ 时间点的压力 fixture（单独存放，经 `?fixture=stress` 载入，不污染主 fixture），验证折叠、筛选与滚动。
- 时序图两种模式各需一份含倒叙与多处对应的 fixture。
