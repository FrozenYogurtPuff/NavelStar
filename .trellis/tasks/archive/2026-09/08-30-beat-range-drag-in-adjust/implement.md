# 执行计划：调整模式下正文拖动即改范围

先读 `prd.md`，再读 `design.md`，再看这里。**判据在 prd.md 的 AC 表，变异清单在本文件第 4 节。**

## 0. 动手前

- 分支基线：`wire-the-writes`。**不合 `main`。**
- 主改动文件 `frontend/src/PlainTextManuscript.tsx` **不在**集成冲突名单里，正常改。
- `frontend/src/variants/VariantAWrite.tsx` **在**名单里：本波只改 `:1763` 那**一个字符串字面量**。
  别顺手动别的，别格式化，也**别为了躲冲突去改结构**。
- `frontend/src/api/writes.ts`：**一行都不碰**。收尾时用 AC9 那条命令自证。

## 1. 有序清单

### 步骤 1 — 把 `beatModeActive` 上移（纯位置移动）

`PlainTextManuscript.tsx:1229` 的 `const beatModeActive = beatBands.some((band) => band.active);`
移到 `beginInitialBeatSelection`（`:1045`）**之前**。`beatBands` 是 prop（`:109` / `:236`），
上移没有任何依赖顺序问题,无行为变化。

**自检**：`npm run typecheck` 通过；测试数不变、全绿。这一步不该让任何测试变色。

### 步骤 2 — 守卫接管

`:1048`：

```ts
if (!initialBeatSelection || initialDragging !== null) return;
```

→

```ts
const takeoverActive = initialBeatSelection || beatModeActive;
if (!takeoverActive || initialDragging !== null || dragging !== null) return;
```

`initialDragging` 状态加 `mode: "initial" | "adjust"`（按 `initialBeatSelection` 取值）。

**这一步做完，AC1 的「commit 被调用」应当已经能过，但范围会因为步骤 3 还没做而不对。**

### 步骤 3 — 按下不画草稿 + pointerup 分叉

1. `beginInitialBeatSelection` 里那两行

   ```ts
   dragDraftRef.current = updates;
   onBeatRangesDraftRef.current?.(updates);
   ```

   只在 `mode === "initial"` 时执行。adjust 模式下按下不画草稿。

2. 记「有没有跨过段落」：~~`updatesAtEvent` 算出的 `current !== anchorParagraphIndex` 时置 `moved`~~
   **`paragraphIndex !== pressedParagraphIndex` 时置 `moved`（两个数都不许夹）**。
   **判据是段落序号，不是像素距离**（jsdom 里没有真实排版）。

   > **【实现回写 · 波5 · Pi 复评 F1】写成 `current !== anchorParagraphIndex` 是错的。**
   > 这两个都是夹过的数，按下点落在允许范围之外时会双双落到同一个边界值上，
   > 跨段完全不可见，一次真拖动被读成点击（详见 `design.md` 3.2 的回写和
   > `research/mutation-red-green.md` 的 F1 段）。变异 F1 就是把这一行改回本条原文，
   > 改回去必红。修在 commit `f5e8a11`。

3. `useEffect(initialDragging)` 的 `finish` 分叉（`design.md` 3.3 的伪码）：

   - `mode === "initial"` → **逐字保持原样**：`commit(updates, "initial", …)` + `onInitialBeatSelectionComplete`。
   - `mode === "adjust"` 且 `moved` → `commit(updates, "drag", …)`，**不调** `onInitialBeatSelectionComplete`。
   - `mode === "adjust"` 且 `!moved` → ~~`switchBeatToParagraph(anchorParagraphIndex, paragraphs)`~~
     **`switchBeatToParagraph(pressedParagraphIndex, paragraphs)`**，**不 commit**。
     （夹过的锚点切不中隔了两格的节拍，见 `design.md` 3.3 的回写与
     `research/task-doc-vs-source.md` 第 1 条。）

### 步骤 4 — 切换节拍并成一份实现

把 `switchBeatAtCaret`（`:1231`）里「从段落序号找 band → `onBeatAtCaret(hit.id)`」抽成
`switchBeatToParagraph(paragraphIndex, paragraphs)`；`switchBeatAtCaret` 改成算出段落序号后调它。

然后**去掉 editor `onMouseUp`（`:1358`）里的 `switchBeatAtCaret()` 调用**，保留 `syncSelection()`。
理由见 `design.md` 3.4：接管后它只会读到脏光标；它的守卫范围恰好被新路径完全覆盖。

**已核实它全项目只有 `:1359` 这一个调用点**，去掉之后必然归零 —— 所以这一步是
**必须删掉 `switchBeatAtCaret`**，不是「如果没人用就删」。别留死代码。

### 步骤 5 — `reason` 加 `"drag"`

`:115` `reason: "start" | "end" | "initial"` → `… | "drag"`。
`VariantAWrite.tsx:1794` 的 `reason !== "start"` 分支（判断行 `:1798`）**不用改**——这是把冲突面改动压到只剩提示语的关键。

### 步骤 6 — Escape 分叉

`useEffect`（`:1189`）守卫改为 `if (!initialBeatSelection && !beatModeActive) return;`，
`onInitialBeatSelectionCancel` 只在 `initialBeatSelection` 时调（`design.md` 3.6）。

### 步骤 7 — 提示语（唯一碰冲突面的一步）

`VariantAWrite.tsx:1763` 那一个字符串。要同时讲清：正文上直接拖 = 改范围、点一下 = 切当前节拍、
按整段吸附；控制柄仍可用。**只改这一处。**

### 步骤 8 — 测试

> **【实现回写 · 波5】AC8 落不进这个文件，它在 `VariantAWrite.test.tsx`。**
> AC8 断言的是提示语，而提示语由 `VariantAWrite` 渲染，`beatRangeDrag.test.tsx` 的 harness 里
> 没有它。另外波4 有一条既有测试（「选中节拍后,提示语点明一次回车就是一段」）把整句**写死**了，
> 不改它这一波就是红的。所以 AC8 写在 `VariantAWrite.test.tsx:894`，并把波4 那条的期望
> 更新到新句。`VariantAWrite.test.tsx` **不在**零改动清单里（清单点的是 `VariantAWrite.tsx`
> 只许改 `:1763`），不违闸。

写进 `frontend/src/beatRangeDrag.test.tsx`（**不新建文件**）。已有的 harness 直接可用：
`installGeometry` / `atLine` / `drag` / `mount`，`LINE_HEIGHT = 20`、`LINE_LENGTH = 5`、
`TYPED_LINES`（4 行，lineStarts `[0,6,12,18]`）。

需要对 harness 做几处**追加**（不改已有断言）：

- `Harness` 的 `onBeatRangesCommit` 现在丢掉了 `reason` / `activeBeatId`——**捞出来存下**，AC5 要读。
- `Harness` 没有传 `onBeatAtCaret`——**补上并记录调用**，AC4 要读。
- `Harness` 没有传 `onSelectionChange`——**补上并记录最后一次调用**（含 `null`），AC7b 要读。
- `mount()` 现在只 `render` 一次，没有退出调整模式的办法。**把 `render` 的 `rerender` 带出来**
  （或给 `Harness` 一个能把 `activeId` 置空的入口）：`beatModeActive` 就是
  `beatBands.some(b => b.active)`（`PlainTextManuscript.tsx:1229`），
  **所有 band 都不 active 就是「退出调整模式」**。AC7 后半和 AC7b 都要它。
- 再加一个「按下即松开、中间不移动（或移动仍在同一行）」的 helper，`drag` 只覆盖跨行。

### 步骤 9 — 跑变异（第 4 节），逐条看见红

### 步骤 10 — 全量验证 + 影响面自证（第 3 节）

## 2. 每一步的自检

每步做完至少跑一次：

```bash
cd frontend && npx vitest run src/beatRangeDrag.test.tsx
```

## 3. 验证命令

```bash
# 全量
cd frontend && npm run verify        # api:check ✓ / typecheck ✓ / 全部测试 ✓ / build ✓

# AC9 影响面自证（两条都必须为空 / 只有一行）
git diff --stat -- frontend/src/api/writes.ts                 # 必须无输出
git diff -- frontend/src/variants/VariantAWrite.tsx | grep '^[+-]' | grep -v '^[+-][+-]'
                                                              # 必须只剩提示语那一对 +/-
```

后端本波零改动，不需要跑 `pytest` / `ruff` / `mypy`；**若它们出现在 diff 里，就是做错了。**

## 4. 变异清单（可证伪判据）

> **绿只有在红可达时才是信息。**下面每一条都要真的改一遍源码、真的跑、真的看见指定的测试变红，
> 然后**改回来**。只写断言不跑变异 = 这一波没验收。
> 在 `research/` 下留一份逐条的红/绿记录（哪条测试、什么报错），复评要看。

| # | 变异（改哪里 → 改成什么） | 必须变红的 AC |
| --- | --- | --- |
| M1 | `:1048` 守卫改回 `if (!initialBeatSelection \|\| initialDragging !== null) return;` | AC1 |
| M2 | `rangeFromParagraphs` 的返回改成指针处的原始字符偏移（去掉 `.from` / `.to` 吸附） | AC2 |
| M3 | ~~`beginInitialBeatSelection` 里的 `clamp(paragraphIndex, minimum, maximum)` 放开上下界~~ **改：`minimum` / `maximum` 两个常量本身放开**（见下方回写） | AC3 |
| M4 | 删掉坐标切换路径，`!moved` 时退回 `switchBeatAtCaret` 的光标判断 | AC4 前半（切到正确节拍） |
| M5 | 删掉 `moved` 判定，`mode === "adjust"` 一律 commit | AC4 后半（一次都没被调用） |
| M6 | adjust 的 commit reason 从 `"drag"` 改回 `"initial"` | AC5 |
| M7 | Escape 分叉里 adjust 也调 `onInitialBeatSelectionCancel` | AC6 |
| M8 | 守卫里去掉模式判断（`const takeoverActive = true`）**并同时把 `const active = beatBands[activeIndex];` 改成 `?? beatBands[0]`**，退出后仍然接管（见下方回写：只改前一半是一条永远绿的变异） | AC7 后半（退出后 `defaultPrevented === false`） |
| M9 | `VariantAWrite.tsx:1763` 提示语改回旧句 | AC8 |
| M10 | 在 editor 的 `onMouseUp` 里、`syncSelection()` **之前**插一句 `resetFocus()`（它内部就是 `nativeSelection.removeAllRanges()`） | **AC7b 必红，AC7 必须仍绿** |

**M10 为什么挪了位置——CONTROL 的字面写法在这里咬不动**：原话是「在退出路径上留一句
`selection.removeAllRanges()`」。但退出路径**跑在测试建选区之前**：AC7b 的顺序是
「退出 → 建 Range → `addRange` → `mouseUp`」，退出时清掉的是一个空选区，
`addRange` 随后把选区又建起来，AC7b 照样绿——**这条变异会证明不了任何事**。
所以把同一个清选区动作挪到它**确实在断言之前跑**的地方：editor 的 `onMouseUp`。
它保持了 CONTROL 要的性质（清选区动作、AC7 不受影响、只咬 AC7b），
只是站在了能咬到的位置上。**M10 存在的意义是证明 AC7 和 AC7b 不是同一条——
这个位置能证明，原位置不能。**

**若实现最后长出了一个「接管中」的 latch**（比如一个 `takeoverRef`，`syncSelection`
在它为真时早退）：**改用「删掉退出时清 latch 的那一行」作为 M10**，它更贴近真实回归。
两种都行，**红/绿记录里必须写清用的是哪一种、改的是哪一行**。

> **【实现回写 · 波5】M3 的落点不对：那一行只夹锚点，夹不住拖动目标。**
> `clamp(paragraphIndex, minimum, maximum)` 夹的是**锚点**；**拖动目标**的夹子在
> `updatesAtEvent` 里，min/max 是从 `paragraphs.slice(minimum, maximum + 1)` 重新算出来的。
> 实测：字面版只红了 `AC3 下界`，**`AC3 上界` 仍绿**；把 `minimum` / `maximum` 本身放开才两条都红。
> 连带结论：**AC3 必须拆成上下两条 `it`**，只写一条（且只测上界）会被字面写法骗过去。
>
> **【实现回写 · 波5】M8 字面写法咬不动，实测 16 passed，一条都没红。**
> 退出调整模式后没有 band 是 active，`beatBands.findIndex(...)` 回 `-1`，
> `beatBands[-1]` 是 `undefined`，函数在 `if (active === undefined || editor === null) return;`
> **早退**，`event.preventDefault()` 够不着。`beatModeActive` 与 `active !== undefined`
> 结构上是同一件事，守卫里的模式项与下游那次检查**互为冗余**。补上 `?? beatBands[0]`
> 之后 AC7 才红在 `expected true to be false`。
>
> 两条的红/绿证据见 `research/mutation-red-green.md`，成因见 `research/task-doc-vs-source.md`。

**M4 为什么在 jsdom 里真的会红**：harness 的 `caretPositionFromPoint` 是按指针 `clientY` 算行的，
和 `window.getSelection()` **分开控制**；接管后 `preventDefault` 让原生选区不跟着走，
所以退回光标路径读到的是测试从未更新过的那个选区 → 拿不到、或拿到错的 band id。

## 5. 评审闸门

- 实现：Claude（前端实现线）。评审：Pi（前端评审线）。**评审员不改代码，findings 回原实现者返修后复评。**
- 复评必看：
  1. 第 4 节**十条**变异的红/绿记录**在不在**、是不是逐条真跑过（记录落在
     `.trellis/tasks/archive/2026-09/08-30-beat-range-drag-in-adjust/research/` 下，逐条写明**哪条测试、什么报错**。
     **复评看不到这份记录就是没验收**，不接受一句「都跑过了」）；
  1b. **M10 那条必须同时记下 AC7 的绿**——「AC7b 红 + AC7 绿」是一条记录，不是两条。
     只记到「AC7b 红」不算数：那证明不了这两条 AC 不是同一条；
  2. `git diff --stat` 里有没有 `writes.ts`；
  3. `VariantAWrite.tsx` 的 diff 是不是只有提示语一处；
  4. `mode === "initial"` 那一支是不是**逐字未变**（初始选区模式零回归）；
  5. 「点一下切节拍」是不是真的只剩**一份**实现（`switchBeatAtCaret` 必须已被删掉——
     它改前只有 `:1359` 一个调用点，改后归零）。

## 6. 回滚点

改动集中在 `PlainTextManuscript.tsx` 的：一个守卫（步骤 2）、一个 finish 分叉（步骤 3）、
一次函数抽取（步骤 4）、一个类型联合（步骤 5）、一个 Escape 分叉（步骤 6），
外加 `VariantAWrite.tsx` 的一个字符串（步骤 7）。

~~**做成一个 commit，可整体 revert，不牵动任何别的线。**~~
**【协调者改口 · 波5】每跑绿一条判据就提交一次，不许攒。**「可整体 revert」由
「都在 `wtw-fe-w5-beat-drag` 这一个分支上」满足，不由「只有一个 commit」满足。
若中途发现 prd 有事实错误，
按老规矩：**按事实处理，并把与事实不符的地方写回任务书**——不要照着错的写。

## 7. 本波不做

- 不动 `writes.ts` / 后端 / `schema.ts` / `app.py` / `test_contract.py`。
- 不动初始选区模式的既有行为与 `onInitialBeatSelectionComplete` 的时机。
- 已延后（不是取消）：`TimelineWorkbench.test.tsx:122` 跨测试 PATCH 泄漏、`⟳ 此刻`、38270 四点复验。
- 不合 `main`。
