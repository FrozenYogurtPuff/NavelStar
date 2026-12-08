# 技术设计：当前故事时间推导

共享合同见父任务 `design.md` 第 3 节。本文只写落地方式。

## Boundaries

只改 `frontend/` 的模型层与创作页徽章。不新增页面，不改计划页，不接后端。

## 接线现状（已勘察）

| 位置 | 现状 | 本任务怎么用 |
| --- | --- | --- |
| `VariantAWrite.tsx:631` | 已有 `referencePoint = { chapterId: chapter.id, beatId: session.beatId }` | 直接作为 `currentStoryTime` 的位置入参，无需新增取值逻辑 |
| `session.tsx:618` `useChapter()` | `effectiveTime(planWork, chapter)` → `derived`，再按 `timeOverride` 包一层 `time` | 换成 `currentStoryTime`，`override` 收进函数内部，`useChapter` 不再自己拼 `source` |
| `model.ts` `effectiveTime` | 章级三步，带 `// P2` 标记 | 删除，由 `currentStoryTime` 取代 |
| `VariantAWrite.tsx` 徽章 | 显示 `time.title` + `derived.source` | 增加层级说明与冲突提示 |

`useChapter()` 目前只有章，没有节拍。徽章要做到节拍粒度，需要把 `session.beatId` 一并纳入，因此 `useChapter` 返回的 `time` 改为按 `{ chapterId, beatId }` 计算。

## API

```ts
export type StoryTimeTier =
  | "override"
  | "explicit"
  | "inherited"
  | "carried"
  | "initial";

export type StoryTime = {
  id: string | null;          // null = 初始
  title: string;
  tier: StoryTimeTier;
  source: string;             // 面向作者的一句话
  /** 非空表示 explicit 层因同级冲突被跳过。 */
  conflicts?: {
    timePointId: string;
    nodeId: string;
    refId: string;
  }[];
};

export function currentStoryTime(
  work: Work,
  at: NarrativePoint,
  override?: string | null,   // undefined = 无覆盖；null = 本轮用初始
): StoryTime;
```

`override` 用 `undefined` 与 `null` 区分「没覆盖」和「覆盖成初始」，因为初始本身是合法取值。会话层现有的 `timeOverride: string | null`（`null` = 未覆盖、`""` = 用初始）需要在边界处转换，不把这套 sentinel 泄漏进模型。

## 分层实现

### explicit

1. 取覆盖 `at` 的全部 `TextRef`（走 `spanCovers`），连同其所属节点。
2. 按 `refPrecision` 分成 beat 级与 chapter 级两组。
3. **先看 beat 组**：其中 `timePointId` 非空的取值去重。
   - 恰好一个 → 命中，`source` = 「来自计划节点 <编号> <标题>」
   - 两个以上 → 记入 `conflicts`，**不再降级到 chapter 组**，直接跳到 `inherited`
   - 零个 → 看 chapter 组，同样规则
4. 两组都没有显式值时，看 `chapter.timePointId`（章钉住），`source` = 「本章钉住」。

冲突只在**同一精度组内**判定。beat 级与 chapter 级不一致不算冲突——那正是回忆段落的正常形态，beat 级本就该赢。

### inherited

对 `explicit` 阶段收集到的 ref 所属节点（按精度优先、编号稳定排序取第一个），走 `node.timePointId ?? ancestorsOf(...)` 找最近有值的祖先。命中时 `source` = 「继承自计划节点 <编号>」。

同样只在候选唯一时采用；多个节点给出不同继承值时记入 `conflicts` 并继续向下。

### carried

**预计算，不在渲染路径回扫。**

```ts
type CarriedTable = {
  /** slot index -> 该位置由 explicit/inherited 解析出的时间点 id */
  resolved: (string | null)[];
  /** slot index -> 沿叙述顺序向前继承的结果 */
  carried: (string | null)[];
};
```

构建方式：遍历 `narrativeOrder` 的全部 slot 一次，对每个 slot 跑 explicit + inherited；然后再扫一遍做前缀填充（`carried[i] = resolved[i] ?? carried[i-1]`）。整体 O(n × refs)，结果按 `Work` 缓存在 `WeakMap`，与 `narrativeOrder` 同样的缓存策略。

`source` = 「沿用<最近那个有解析结果的位置的标签>」，例如「沿用第三章」。需要记住来源 slot 才能生成这句话，因此表里再存一列 `carriedFrom: (number | null)[]`。

**注意**：`Work` 在会话里是 immutable 更新（`session.planWork` 每次改动产生新对象），所以 WeakMap 缓存天然随数据失效，不需要手工清理。

### initial

兜底，`source` = 「全书尚未标注时间」。

## 徽章改造

- 主按钮：`{title}`，`aria-label` 改为「当前故事时间：…」。
- 副行：`tier` 对应的来源句子。
- 冲突时：主按钮旁加一个警示 chip「N 处冲突」，展开面板顶部列出冲突的时间点及其来源节点，每项可点选。
- 点选冲突项 = `session.setTimeOverride(id)`，即走已有的本轮覆盖通道，**不写回 `planWork`**。
- 面板底部加「去计划页查看这 N 处」：`setSurface("plan")` + 选中第一个冲突节点（复用 P1 已有的跳转能力）。

## 文案清理

`VariantAWrite.tsx` 已知 4 处「有效时点」：`aria-label`、面板 `aria-label`、面板标题 Kicker、底部说明句。全部改为「当前故事时间」。改完 grep 复查。

## 验证

- `currentStoryTime` 是纯函数，主要用单元测试覆盖：四层各一组、beat 优先于 chapter、同级冲突跳层、空作品、全书无标注、ref 端点失效。
- 组件层用现有 `VariantA.test.tsx` 的方式补徽章渲染断言（层级文案、冲突 chip）。
- 浏览器回归：切章、切节拍、覆盖与重置、冲突面板。
