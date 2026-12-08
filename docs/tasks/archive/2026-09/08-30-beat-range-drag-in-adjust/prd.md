# 节拍范围：调整模式下正文拖动即改范围（波5）

用户裁定的方案是【甲】。乙、丙**不是被否决，是没被选中**——本文件不留它们的退路，
但定位报告 `../08-25-wire-the-writes/research/batch5-diagnosis.md` 里那三条实测证据保留，别删。

## 现状（实测，不是推断）

调整模式下在正文上按下拖动，**对节拍范围什么都不做**。

`PlainTextManuscript.tsx:1048` 的早退

```ts
if (!initialBeatSelection || initialDragging !== null) return;
```

发生在 `:1053` 的 `event.preventDefault()` **之前**。于是浏览器照常做它自己的原生划词，
`syncSelection()` 拿走原始字符偏移去喂改写面板，而**没有任何一条路径走到 `setBeatRanges`**。

在用户自己的构建上复现过（offset 19 按下拖到 26）：`getSelection()` 得到 `"些感觉\n其实还"`，
两个节拍仍是 14 / 12，松手后 API 仍回 `{0,14}` / `{15,28}`。

所以这一波的形状不是「少吸了几个字」，是**这个手势根本没接上范围**。改动点是那个早退条件，
不是补字符。

## Goal

调整模式下（`beatModeActive && !initialBeatSelection`），正文上的**按下拖动**接管为
「改当前节拍的范围」，复用已经在用的段落吸附路径
（`paragraphIndexAtPoint` → `updatesForInitialRange` → `rangeFromParagraphs`）。

范围 = **起点字符所在行的行首 ~ 终点字符所在行的行尾**。段落粒度沿用已定的【甲】：
一次回车就是一段。

## Requirements

### R1 拖动改范围

- 调整模式下，正文上 pointerdown → pointermove（跨段）→ pointerup，提交当前节拍的新范围。
- 范围整段吸附，两端都吸。
- 沿用初始选区那条路径已有的边界约束：当前节拍最多吃到**紧邻的前一个 / 后一个**节拍，
  不越过「隔壁的隔壁」（`previousPrevious.end + 1` ~ `nextNext.start - 1`）。
- 拖出去又拖回起始段再松手，提交的就是那一个段落的范围——这是拖动的结果，不是误判。

### R2 原地按下不写范围

- 一次**没有跨过段落**的按下-松开，**不提交任何范围**，只把当前节拍切到按下点所在的那个节拍。
- 判据是**段落序号有没有变过**，不是像素距离。理由：段落是本项目的最小语义单位，
  jsdom 里没有真实排版、像素阈值不可测。

### R3 切换节拍要按坐标重做

- 接管后 pointerdown 会 `preventDefault()`，原生光标**不再跟着这次按下走**。
  今天的 `switchBeatAtCaret`（`:1231`）读的正是那个塌缩光标，接管后它读到的是**上一次**的位置，
  会切到错误的节拍。
- 因此调整模式下的「点一下切换当前节拍」必须**从指针坐标重新实现**，
  不能继续依赖 `switchBeatAtCaret` 的光标判断。

### R4 拖动中 Escape 回滚，但留在模式里

- 调整模式下拖动途中按 Escape：把草稿回滚到 `originalUpdates`，**停留在调整模式**。
- 不调用 `onInitialBeatSelectionCancel`（那是初始选区模式的退出回调）。

### R5 退出调整模式后原生选区完好恢复（CONTROL 硬性要求）

- 退出调整模式的**下一次**按下拖动，必须能正常做原生划词、能正常送 AI 改写。
- 具体口径：调整模式下 editor 上的 pointerdown `defaultPrevented === true`；
  退出之后同样的 pointerdown `defaultPrevented === false`。两个方向都要断言。
- **`defaultPrevented === false` 只是必要条件。** 它证明「不再拦」，不证明「还能用」——
  接管代码可以在别处（`resetFocus` / `syncSelection` / 草稿清理）把选区弄坏，
  而 `defaultPrevented` 照样是 false。所以这条要求**同时**由 AC7 和 **AC7b** 守：
  AC7 守「不再拦」，AC7b 守「退出后划词这条链真的还通」。

### R6 模式本身要可发现（CONTROL 硬性要求）

- 调整模式的提示语（`VariantAWrite.tsx:1763`）必须讲清新手势。旧句只讲控制柄：
  「上下拖动正文中的横向起止控制柄；范围按整段吸附，一次回车就是一段。」
- 新句要同时覆盖：正文上直接拖 = 改范围、点一下 = 切节拍、按整段吸附。

### R7 提交语义

- `onBeatRangesCommit` 的 `reason` 联合类型加一个 `"drag"`（现为 `"start" | "end" | "initial"`）。
- 消费端 `VariantAWrite.tsx:1794` 的 commit 回调里已有的 `reason !== "start"` 分支（判断行 `:1798`）
  因此自动覆盖 `"drag"`：
  拖了最后一个节拍的范围，就把尾随跟随关掉。**消费端不需要改这段逻辑。**

## Constraints

- **`frontend/src/api/writes.ts` 本波改动为零。** 已经确认过一次，继续成立。
- **6 个集成冲突面上格外克制**：本波只碰其中一个——`VariantAWrite.tsx`，且**只改一个字符串字面量**
  （R6 的提示语）。不做顺手的重构或格式化。但也**不为了躲冲突去改结构**。
- 主改动落在 `PlainTextManuscript.tsx`，它**不在**冲突名单里。
- 新测试写进已有的 `frontend/src/beatRangeDrag.test.tsx`（ui4 建好的 harness：
  `LINE_HEIGHT = 20`、`LINE_LENGTH = 5`、`Range.getClientRects()` 与 `caretPositionFromPoint` 的桩），
  不新建第二套。
- 不合 `main`。

## 用户明确接受的代价

- **调整模式下不能再用鼠标划词送 AI 改写。**退出调整模式后照常（R5 就是它的守卫）。
- **原地按下不写范围**（R2）：好处是误点不会把范围压成一段；代价是「想把范围设成正好一段」
  必须拖一下再拖回来。这条记进 `research/decisions-you-may-want-to-overturn.md`，随时可推翻。
- 接管期间 editor 不获得键盘焦点，调整模式下打字无处可去。**这不是本波新引入的**——
  初始选区模式今天已经是这个行为，本波只是保持一致。

## Acceptance Criteria

判据写成**可证伪**的形状。每一条 = 一个断言 + 一个**必须让它变红**的变异。
守卫存在不等于守卫守得住；下面每个 M 都要真的跑一遍、真的看见红。

- [x] **AC1 拖动改范围**：调整模式下跨段按下拖动松手 → `onBeatRangesCommit` 被调用，
      当前节拍范围变成拖过的那几段。 （2026-09-13 核过勾上：`frontend/src/beatRangeDrag.test.tsx`::「AC1 · 正文里按下并跨段拖动,落定的是这个节拍的新范围」，`expect(commits).toHaveLength(1)`。M1 照原文在 `73b009a` 的游离树里跑过——守卫改回只认初始选区（`takeoverActive = initialBeatSelection`）→ AC1 红，同一次共红 8 条。）
      **M1**：把 `:1048` 的早退条件改回 `if (!initialBeatSelection || ...)` → AC1 必红。
- [x] **AC2 两端整段吸附**：从第 2 行中间拖到第 3 行中间 → 提交的范围是第 2 段行首 ~ 第 3 段行尾。 （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC2 · 范围按整段吸附:松手在第 3 段的段首,范围也补齐到段尾」，`expect(latest().B).toEqual({ start: 6, end: 17 })`。M2 照原文跑过——`rangeFromParagraphs` 的 `end` 取段首 `.from`，即指针处的原始偏移 → AC2 红，另红波4 的两条。）
      **M2**：把 `rangeFromParagraphs` 换成指针处的原始字符偏移 → AC2 必红。
- [x] **AC3 不越过隔壁的隔壁**：拖过头时范围被 clamp 在 `previousPrevious.end + 1` ~ `nextNext.start - 1`。 （2026-09-13 核过勾上：`beatRangeDrag.test.tsx` 拆成上下两条——「AC3 上界 · 往下拖过头,止步于 nextNext 的外沿,不吃掉 D」`expect(latest().B?.end).toBeLessThan(18)`、「AC3 下界 · 往上拖过头,止步于 previousPrevious 的外沿,不吃掉 A」`expect(latest().C?.start).toBeGreaterThanOrEqual(6)`。M3 照 `implement.md` 第 4 节的回写版跑（`minimum` / `maximum` 两个常量本身放开；原文那一版夹的是锚点，咬不住上界）→ 两条都红。）
      **M3**：放开 clamp 的上下界 → AC3 必红。
- [x] **AC4 原地按下只切节拍、不写范围**：当前是节拍 2，在节拍 1 覆盖的段落里按下松开（不跨段） （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC4 · 按下即松开、没跨段,是切换节拍,一个字的范围都不写」，`expect(switched).toEqual(["A"])` 与 `expect(commits).toHaveLength(0)`；另一条「AC4 · 切换认的是按下点那一段,不是被夹过的锚点」。M4 照原文跑过——没跨段时退回读 `window.getSelection()` 的锚点折成段落再切 → 两条 AC4 都红；M5 照原文——删掉跨段判定、调整模式一律落定 → 同样两条红。）
      → `onBeatAtCaret` 收到节拍 1 的 id，且 `onBeatRangesCommit` **一次都没被调用**。
      **M4**：删掉坐标切换路径、退回 `switchBeatAtCaret` 的光标判断 → 「收到节拍 1 的 id」必红
      （桩里 `caretPositionFromPoint` 与 `getSelection()` 是分开控制的，接管后者不会跟着走）。
      **M5**：把跨段判定删掉、让原地按下也提交 → 「一次都没被调用」必红。
- [x] **AC5 提交带 `"drag"` 且清掉尾随跟随**：拖最后一个节拍 → commit 的 `reason` 是 `"drag"`。 （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC5 · 调整模式落定的理由是 drag,不是 initial」，`expect(commits.at(-1)?.reason).toBe("drag")`。M6 照原文跑过——reason 改回 `"initial"` → AC5 红，另红 F1 一条。「清掉尾随跟随」这一半靠的是 R7 说的消费端 `reason !== "start"` 分支，本条原文的判据只要求 reason。）
      **M6**：把 reason 改回 `"initial"` → AC5 必红。
- [x] **AC6 拖动中 Escape**：草稿回滚成 `originalUpdates`，且**没有**触发退出调整模式的回调。 （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC6 · 拖到一半按 Escape:范围回到原样,人留在调整模式里」，`expect(current()).toEqual(FOUR_BEATS)` 与 `expect(cancels).toHaveLength(0)`。M7 照原文跑过——Escape 分叉里调整模式也调 `onInitialBeatSelectionCancel` → AC6 红，只红这一条。）
      **M7**：让 Escape 分支照初始模式那样调 `onInitialBeatSelectionCancel` → 「没有退出」必红。
- [x] **AC7 退出后原生选区恢复**：调整模式下 editor 的 pointerdown `defaultPrevented === true`； （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC7 · 接管只在调整模式里发生:退出之后按下不再被拦」，`expect(tap(editor, 1, 1).defaultPrevented).toBe(true)` 与 `expect(tap(editor, 2, 1).defaultPrevented).toBe(false)`。M8 照 `implement.md` 回写版跑（`takeoverActive = true` 并且 `beatBands[activeIndex] ?? beatBands[0]`；只改前一半是永远绿的那一版）→ AC7 红，只红这一条。）
      退出调整模式后同一个 pointerdown `defaultPrevented === false`。
      **M8**：把守卫里的模式判断删掉（退出后仍然接管）→ 后半条必红。
- [x] **AC7b 退出后「划词」这条链真的还活着**（CONTROL 加的一条，2026-08-30）： （2026-09-13 核过勾上：`beatRangeDrag.test.tsx`::「AC7b · 退出之后浏览器自己的划词还能把选区交出来」，`expect(last).not.toBeNull()` 与 `expect(last?.text ?? "").toContain("\n")`。M10 用 `implement.md` 第 4 节的第一种写法（editor 的 `onMouseUp` 里、`syncSelection()` 之前先 `resetFocus()`）→ **只红 AC7b、AC7 仍绿**（19 条里红 1 条），「AC7 仍绿而 AC7b 红」这个组合跑出来了。）
      `defaultPrevented === false` 是那句承诺的**必要条件，不是充分条件**——接管代码可以在
      `resetFocus` / `syncSelection` / 草稿清理里把选区弄坏，而 `defaultPrevented` 照样是 false，
      AC7 照样绿。那就是「守卫存在但守不住」。
      判据：**调整模式下先真的拖一次**（接管路径跑过，不是空跑）→ 退出调整模式 →
      在正文里建一个**跨段**的原生选区 → 在 editor 上发 `mouseUp` →
      `onSelectionChange` 收到的 selection **非空**，且 `from < to`、
      `text` 里**含 `\n`**（即选区确实跨过了段落边界，进到了第二段）。
      **M10**：见 `implement.md` 第 4 节。**跑不出「AC7 仍绿而 AC7b 红」，就是 AC7b 写歪了，重写。**

      **为什么不是字面上的「拖一次然后读 `window.getSelection()`」**：jsdom 没有排版，
      指针事件**不产生**原生选区（现有 harness 正是因此才自己桩了 `caretPositionFromPoint`
      和 `getClientRects`）。字面写法在这里永远是空选区，红得与实现无关——那不是判据。
      所以「划词」由测试**显式建 Range 再 `addRange`**，断言落在这条链的**出口**
      （`onSelectionChange`，`PlainTextManuscript.tsx:617`）上。它证明的是同一件事：
      退出后选区**读得出、算得对、交得出去**。CONTROL 原话已经允许这个替换：
      「或者你们 harness 里等价的、能证明划词真的可用的那个断言」。

      **在 jsdom 里确实跑得通，已逐环节核过**（不是推断）：
      `:648 editor.textContent = text` ⇒ 编辑器只有**一个文本节点**（`installGeometry`
      的 `caretPositionFromPoint` 桩已经在用 `editor.firstChild`）；`rangeOffset` 走
      `probe.toString().length`，与排版无关；`Range.getClientRects` 已被 harness 桩掉，
      `rects.at(-1)` 有值；`getComputedStyle(editor).lineHeight` 在 jsdom 里是空串，
      `Number.parseFloat("") || 34` 兜住。整条 `syncSelection` 能走到 `:617`。
      用 `TYPED_LINES` 时，`setStart(node, 2)` / `setEnd(node, 9)` 就跨了段（`\n` 在 offset 5）。
- [x] **AC8 可发现**：调整模式提示语里能查到新手势的关键词，且**查不到**旧句。两个方向都断言。 （2026-09-13 核过勾上：`frontend/src/variants/VariantAWrite.test.tsx`::「提示语讲清了新手势:正文里拖=改范围、点一下=切节拍、按整段吸附」，`expect(hint).toContain("在正文里上下拖动就改这个节拍的范围")` 与 `expect(hint).not.toContain("上下拖动正文中的横向起止控制柄；范围按整段吸附")`。M9 照原文跑过——提示语改回旧句 → 这条和「选中节拍后,提示语点明一次回车就是一段」红。）
      **M9**：把提示语改回旧句 → AC8 必红。
- [x] **AC9 影响面**：`git diff --stat` 里**没有** `frontend/src/api/writes.ts`； （2026-09-13 核过勾上，人工闸门：波5 那一个提交 `d81bd44`「调整模式下正文按下拖动接管为改节拍范围」`git show --stat` 只有四个文件——`PlainTextManuscript.tsx`、`beatRangeDrag.test.tsx`、`VariantAWrite.test.tsx`、`VariantAWrite.tsx`，没有 `api/writes.ts`；`VariantAWrite.tsx` 只有 1 个 hunk、+1/−1，就是提示语那一行。）
      `VariantAWrite.tsx` 的 diff **只有提示语那一处**。（人工闸门，不是测试。）
- [x] **AC10 全量绿**：`cd frontend && npm run verify` 全过（api:check / typecheck / test / build）。 （2026-09-13 在 `73b009a` 上真跑：`git archive` 出来的导出树原样跑 `npm run verify`（`api:check` 的 `NAVELSTAR_CONFIG_HOME` 指到临时目录）→ api:check / typecheck / build 都过，vitest **89 个文件 / 2476 条全绿**。）

## Out of scope

- 不动 `writes.ts`、不动后端、不动 `schema.ts`。
- 不碰初始选区模式（`initialBeatSelection === true`）已有的行为，包括它的
  `onInitialBeatSelectionComplete` 时机。
- 不重构 `switchBeatAtCaret` 在**非**调整模式下的用法。
- 已延后（不是取消，等整体验收之后再说）：`TimelineWorkbench.test.tsx:122` 的跨测试 PATCH 泄漏、
  `⟳ 此刻` 的旧问题、38270 的四点复验。
