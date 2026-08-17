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

### 类型

```ts
type TimePoint = {
  id: string;
  title: string;
  description: string;
  sequence: number;            // 唯一顺序，即故事先后
};

type TimeSegment = {           // UI 文案：段 / 时代
  id: string;
  parentId: string | null;     // 可嵌套
  title: string;
  fromPointId: string;         // 闭区间的两个端点，按引用而不是按值
  toPointId: string;
};
```

### 段按端点存，不按 sequence 值存

段记住的是「从哪个时间点到哪个时间点」，区间由端点的 `sequence` 推出：

```ts
function segmentRange(work: Work, segment: TimeSegment): [number, number] | null
function pointsInSegment(work: Work, segment: TimeSegment): TimePoint[]
```

端点失效时 `segmentRange` 返回 `null`，不把区间悄悄放宽成看似合理的范围。

**理由**：`sequence` 会因插入而整体重排。若段存 `fromSequence/toSequence`，每插入一个时间点就要同步所有段（含嵌套子段）的两个数字，漏改即错位，且要构造「嵌套段 + 中间插入」才能触发，测试容易漏。

按端点存之后：

| 操作 | 段需要做什么 |
| --- | --- |
| 在段中间插入时间点 | **什么都不用做**，新点的 `sequence` 落在两端之间即自动属于该段 |
| 拖动时间点进出段 | **什么都不用做**，归属随新 `sequence` 自动得出 |
| 删除段的端点 | 端点收缩到段内相邻的时间点 |
| 删除段内最后一个时间点 | 该段一并删除（空段不存在） |

代价只有最后两条，且都集中在删除路径一处。

### 不变式

- **只有一套顺序。**`sequence` 同时是显示顺序与故事顺序。不存在第二个 `position`。
- 段是**连续区间**：段覆盖 `[fromPointId.sequence, toPointId.sequence]` 之间的全部时间点，不得跳过其中任何一个。
- 段的两个端点必须指向存在的时间点；不存在空段。
- 同级段之间不重叠；子段区间必须完全落在父段区间内。
- 段**不是**可选的时间引用。所有 selector 只提供「初始」与时间点。
- 段由「选中一段连续的时间点 → 归为一段」产生，不提供「先建空段再往里拖」的路径——前者天然满足连续性不变式。

系统首项「初始」是合成值（`timePointId === null`），不属于任何段，不可删除，逻辑上早于全部时间点。

### 派生量

| 派生量 | 用途 |
| --- | --- |
| 时间点引用计数 | `{ nodes, textRefs, conceptSnapshots, relationSnapshots }`，用于列表徽章与「无引用」筛选 |
| 段的区间标签 | 由 `fromPointId`/`toPointId` 对应的时间点标题生成 |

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
function project(card: Tensed, timeId: string | null, points: TimePoint[]):
  | { state: "not-yet" }        // timeId < existsFrom
  | { state: "ended" }          // timeId > existsUntil
  | { state: "active"; text: string; asOf: string | null }
```

`active` 时取 `sequence ≤ 当前` 的最近一份快照，没有则用初始描述；`asOf` 是该快照所属时间点，用于注入前缀。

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

fixture 保留现有 id（`t1`–`t4`、`n1`–`n5`、`c1`–`c4`、`b1`–`b6`），新增 `sequence`、`position`、段与 `TextRef` id。

## 7 · 验证策略

- 类型层面：`PlanNode` 无判别字段后，folder 相关的防御性分支应在编译期全部消失。
- `narrativeIndex` 与 `currentStoryTime` 应可脱离 UI 单独验证（含冲突分支与 `carried` 分支）。
- 时间轴需要一份 200+ 时间点的压力 fixture，验证折叠、筛选与滚动。
- 时序图两种模式各需一份含倒叙与多处对应的 fixture。
