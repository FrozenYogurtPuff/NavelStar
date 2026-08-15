# 技术设计：统一故事结构模型

共享类型定义见父任务 `design.md` 第 1、2、4 节。本文只写本任务的落地方式。

## 文件影响面

| 文件 | 改动 |
| --- | --- |
| `src/types.ts` | `PlanNode` 重构、新增 `TextRef` / `NarrativePoint` / `TimeSegment` / `Relation`、`TimePoint.sequence`、`Tensed` 抽出 |
| `src/model.ts` | 新增 `narrativeIndex` / `nodeNumber` / `derivedTextRefs` / `derivedTimeRange` / `timeAt` / `project`；改写 `planNodesForChapter` |
| `src/fixture.ts` | 迁移到新形状，补齐验收所需的样本 |
| `src/variants/VariantA.tsx` | 计划页最小适配：`chapterIds` → `textRefs` 的渲染 |
| `src/variants/VariantAWrite.tsx` | 创作页最小适配 |
| `src/session.tsx` | `nodeId` 语义不变（任何节点都可被选中），无需再 fallback 到「第一个 leaf」 |

## narrativeIndex

一次性展开全书顺序，缓存为数组与 Map：

```ts
// 展开顺序：volumes → chapters(按 volume 内顺序) → beats(按 start)
// 整章粒度的点取该章第一个位置，用于与节拍级点比较时保持稳定
function buildNarrativeOrder(work: Work): {
  index: Map<string, number>;   // key: `${chapterId}` 与 `${chapterId}:${beatId}`
  chapterSpan: Map<string, [number, number]>;
}
```

`TextRef` 覆盖判定即 `[idx(from), idx(to)]` 的闭区间包含。整章 `TextRef` 用 `chapterSpan` 展开成整章范围，使「节点对应整章」能覆盖该章内所有节拍级位置。

**精度标记**：判定命中时同时返回该 `TextRef` 是节拍级还是整章级，供 P2 的 `explicit` 层做「更精确者优先」。

## 编号推导

```ts
function nodeNumber(work: Work, nodeId: string): string
```

自底向上沿 `parentId` 收集每层在同级 `position` 排序中的序号，反转后以 `.` 连接。根级用阿拉伯数字，界面上再决定是否渲染为 `①`。编号不存储，`position` 变化即刻反映。

## 父节点并集

```ts
function derivedTextRefs(work: Work, nodeId: string): TextRef[]
```

深度优先收集子树全部 `textRefs`（不含节点自身），转成 `[start, end]` 数值区间，排序后合并**相邻或重叠**的区间（相邻判定按章序连续，不按 index 连续，避免章内节拍把两章误并）。返回的合成 `TextRef` 带 `derived: true` 标记，界面用它决定灰显。

`derivedTimeRange` 同理，收集子树 `timePointId` 与 `textRefs[].timePointId`，按 `sequence` 取 min/max。

自身有值时直接返回自身值，不做并集——这条规则让「手工覆盖」生效，也避免父子互相递归。

## 时态投影

`Concept` 与 `Relation` 通过 `Tensed` 交叉类型共享字段，`project()` 只接受 `Tensed`，不认识具体卡类型。快照查找按 `sequence` 向前扫，替换掉现有 `conceptText` 里硬编码的 `["t1","t2","t3","t4"]` 数组。

## Fixture 设计

| 样本 | 用途 |
| --- | --- |
| `n3` 核心诡计类节点 | 5 处对应正文：2 处节拍级、1 处跨章范围、2 处单章，互不相邻 |
| `n6` 未落笔节点 | `textRefs: []`，`timePointId: "t4"` |
| `n1 → n2 → n7` | 三层嵌套，`n2` 自身有 `body` 与 1 处对应正文 |
| `l1` / `l2` | 两条线，验证子树同线不变式 |

时间点补 `sequence: 1..4`。`TimeSegment` 本任务只落类型与一个示例段，管理界面在 P2。

## 兼容性

仍处于 fixture 阶段，无持久化数据，不需要迁移脚本。保留现有 id 只是为了让上下文清单等其它 fixture 引用不失效。

## 验证

- `typecheck` 是主要防线：`PlanNode` 去掉判别字段后，任何残留的 folder 分支都会编译失败。
- 项目当前没有测试运行器（`frontend/package.json` 只有 `dev` / `typecheck` / `build` / `preview`）。`narrativeIndex`、`nodeNumber`、`derivedTextRefs`、`project` 为纯函数，用 scratchpad 下的一次性 `tsx`/`node` 脚本跑边界用例：空子树、单节点、跨卷区间、节拍级与整章级混合。是否引入 vitest 另开任务决定，本任务不擅自加依赖。
- 浏览器回归：计划页与创作页能打开、切换章、选中节点无报错。
