# 技术设计：调整模式下正文拖动即改范围

## 1. 边界

| | 文件 | 性质 |
| --- | --- | --- |
| 主改动 | `frontend/src/PlainTextManuscript.tsx` | **不在**集成冲突名单里，可以正常改 |
| 提示语 | `frontend/src/variants/VariantAWrite.tsx` | **在**冲突名单里 → **只改一个字符串字面量** |
| 测试 | `frontend/src/beatRangeDrag.test.tsx` | 沿用 ui4 建好的 harness，不新建 |
| 零改动 | `frontend/src/api/writes.ts` | 本波不碰。集成时它只有一个一行就能解的假冲突，别把它变成真的 |

后端、`schema.ts`、`app.py`、`test_contract.py`：本波零改动。

## 2. 现有机制（改之前先认清，别另起一套）

初始选区模式已经有一整套完备的段落吸附拖动，本波**复用它，不复制它**：

```
beginInitialBeatSelection (:1045)        pointerdown：算 anchor 段、算 clamp 上下界、
  ├─ event.preventDefault()  (:1053)       存 originalUpdates / originalSpans、setInitialDragging
  ├─ resetFocus()                          （resetFocus 会 removeAllRanges，原生选区当场清空）
  ├─ paragraphIndexAtPoint (:836)
  ├─ clamp(paragraphIndex, minimum, maximum)
  └─ updatesForInitialRange (:987) ──→ rangeFromParagraphs (:723)   ← 吸附就在这里

useEffect(initialDragging) (:1121)       pointermove / pointerup / pointercancel（capture 相）
  ├─ move   → updatesAtEvent → onBeatRangesDraft
  ├─ finish → onBeatRangesCommit(updates, "initial", beatId)
  │           + onInitialBeatSelectionComplete
  └─ cancel → 回滚 originalUpdates + onInitialBeatSelectionCancel

useEffect(Escape) (:1189)                gated `if (!initialBeatSelection) return;`
```

`rangeFromParagraphs` 里那一行就是「吸附」的全部：

```ts
return { start: paragraphs[startIndex].from, end: paragraphs[endIndex].to };
```

**结论：需要的能力一条都不缺，缺的只是让调整模式走进这条路。**

## 3. 改动设计

### 3.1 入口守卫（核心，一处）

`:1229` 的 `const beatModeActive = ...` 现在定义在 `beginInitialBeatSelection` **之后**。
**先把它上移到 `beginInitialBeatSelection` 之前**（`beatBands` 是 prop——`:109` 声明、`:236` 解构，
所以上移无任何依赖顺序问题，纯位置移动，无行为变化）。
不上移的话守卫读的是 TDZ 期之后才赋值的闭包变量——今天能跑，但是个坑。

守卫改为：

```ts
const takeoverActive = initialBeatSelection || beatModeActive;
if (!takeoverActive || initialDragging !== null || dragging !== null) return;
```

加 `dragging !== null` 是为了不和已有的**横向起止控制柄**拖动抢指针。
（控制柄是 editor 的兄弟节点，本来就不会冒泡到 editor 的 `onPointerDown`；这一条是保险，成本一个词。）

### 3.2 按下时不画草稿（R2 的前半条）

今天 `beginInitialBeatSelection` 在 pointerdown 当场就 `onBeatRangesDraft(anchor..anchor)`。
调整模式下这会让**每一次点击**都先把范围闪成一段，再由切换覆盖回去——视觉抖动，且如果
pointerup 路径出任何岔子，范围就真的被压成一段了。

改为：**调整模式下 pointerdown 不画草稿**，第一次画草稿推迟到「段落序号真的变了」的那次 pointermove。
初始选区模式保持原样（它按下即成立一段是对的——那时节拍本来就没有范围）。

> **【实现回写 · 波5】这一条要写成两半，只写按下那一半会被漏掉——本波就漏了。**
> 「推迟到那次 pointermove」不只是**晚一点画**，是 `move` 里也要有同一个守卫：
> `mode === "adjust" && !moved` 就**什么都不发**。手指落下总会抖出几个 `pointermove`，
> 每一个都会把当前节拍压成按下的那一段、顺手把前一个节拍清零；而松手走的是切换那条路，
> **它不回滚任何东西**，压过去的范围就留在屏幕上了。更直接的后果是切换本身会切错：
> `switchBeatToParagraph` 读的是当下的 `beatBands`，读到的正是刚被草稿压过的那一份。
> AC4 第一条一写出来就红在这里（当前节拍 B、点第 1 段却拿到 `["B"]`）。
> 修在 `PlainTextManuscript.tsx` 的 `move` 里，commit `39ce2f9`。

`initialDragging` 状态加一个字段承载这件事，例如 `mode: "initial" | "adjust"` 与 `moved: boolean`
（`moved` 用 ref 或 state 皆可，判据只有一个：~~**段落序号是否曾经不等于 anchor**~~
**当前段落序号是否曾经不等于按下那一段（两个数都不许夹）**）。

> **【实现回写 · 波5 · Pi 复评 F1】比的不能是夹过的数。**
> `anchor` 是 `clamp(paragraphIndex, minimum, maximum)` 的结果；`updatesAtEvent` 里的
> `current` 也夹过。两个夹过的数比，**按下点落在允许范围之外时会双双落到同一个边界值上**，
> 整段路程就此隐形：A/B/C/D 各占一段、正在调整 B（允许 `p0..p2`），在 p3 按下拖到 p2，
> `anchor` 和 `current` 都是 2，`moved` 始终 `false`，一次真拖动被读成点击，
> 反手切到 p3 所属的 D。
> 夹过的数**只能拿来算范围，不能拿来判身份**——这与 3.3 那条（切换认
> `pressedParagraphIndex`）是同一条口径的两半，当时只堵了切换那一半。
> 判据：`F1 · 按下点在允许范围之外时,跨段拖动仍然是拖动,不是点击`
> （`beatRangeDrag.test.tsx:558`），commit `f5e8a11`。

### 3.3 pointerup 分叉（R1 / R2 / R3）

`useEffect(initialDragging)` 的 `finish` 改成两条：

```
finish(event):
  if mode === "initial":              // 原样，一个字不改
      commit(updates, "initial", beatId); onInitialBeatSelectionComplete()
  else:                               // adjust
      if moved:  commit(updates, "drag", beatId)          // R1 + R7
      else:      switchBeatAtAnchorParagraph()             // R2 + R3，不 commit
```

`switchBeatAtAnchorParagraph()` = 把 `switchBeatAtCaret` 里**从段落序号找 band**那半段抽出来复用：

```ts
const hit = beatBands.find((band) => {
  const span = paragraphSpanForBand(band, paragraphs);
  return span !== null && paragraphIndex >= span.start && paragraphIndex <= span.end;
});
if (hit !== undefined) onBeatAtCaretRef.current?.(hit.id);
```

差别只在**段落序号从哪来**：老路从塌缩光标算，新路直接用 pointerdown 时已经算好的
~~`anchorParagraphIndex`~~ **`pressedParagraphIndex`**。同一件事只留一份实现——抽成一个
`switchBeatToParagraph(paragraphIndex, paragraphs)`，`switchBeatAtCaret` 也改成调它。

> **【实现回写 · 波5】读 `anchorParagraphIndex` 是错的，已按事实改成一个新字段。**
> `anchorParagraphIndex` 是**夹过**的（`clamp(paragraphIndex, minimum, maximum)`，
> 上下界是「隔壁的隔壁」的外沿）。拿它去切节拍，**点一个隔了两格以上的节拍会切到边界那个
> 节拍上**——相对被删掉的 `switchBeatAtCaret` 是倒退：那份读的是没夹过的光标段落。
> 所以 `InitialBeatDrag` 加了 `pressedParagraphIndex`（没夹过，专给切换用），
> 夹过的 `anchorParagraphIndex` 留给范围计算。两个用途，两个数。
> 判据：`AC4 · 切换认的是按下点那一段,不是被夹过的锚点`（`beatRangeDrag.test.tsx:485`）。

> **为什么必须重做而不能沿用 `switchBeatAtCaret`**：接管后 pointerdown 被 `preventDefault()`，
> 浏览器不再移动光标；`switchBeatAtCaret` 在 `onMouseUp` 上读 `window.getSelection()`，
> 读到的是**上一次**的位置 → 切到错误的节拍。这不是理论问题，是 `preventDefault` 的直接后果。

### 3.4 `switchBeatAtCaret` 的调用点（R3 的后半条）

editor 的 `onMouseUp`（`:1358`）现在是 `syncSelection(); switchBeatAtCaret();`。
接管之后调整模式下的切换已经由 pointerup 分叉负责，`switchBeatAtCaret` 在调整模式下
**只会读到脏光标**。它的守卫本来就是 `if (!beatModeActive || initialBeatSelection) return;`
——也就是**只在调整模式下才跑**。接管后这个条件恰好完全被新路径覆盖。

**已核实 `switchBeatAtCaret` 全项目只有这一个调用点（`:1359`）。**

处理：**保留 `onMouseUp` 的 `syncSelection()`，去掉 `switchBeatAtCaret()` 这个调用点**，
把该函数并入 3.3 抽出的 `switchBeatToParagraph`。去掉之后它的调用点必然归零，
**所以是「必须删掉」，不是「如果没人用就删」。**这样「点一下切节拍」全项目只剩一条实现路径。

### 3.5 `reason` 联合类型（R7）

`:115` `reason: "start" | "end" | "initial"` → `reason: "start" | "end" | "initial" | "drag"`。

消费端 `VariantAWrite.tsx:1794` 的 commit 回调里判断的是 `reason !== "start"`（判断行 `:1798`），
`"drag"` 自动落进「清掉尾随跟随」那支。已核实**全项目只有这一个非测试消费点**。
**消费端这段逻辑一个字不用改**，这也是把冲突面改动压到只剩提示语的原因。

### 3.6 Escape（R4）

`useEffect` (`:1189`) 的守卫 `if (!initialBeatSelection) return;` 改为
`if (!initialBeatSelection && !beatModeActive) return;`，处理体分叉：

```
Escape:
  if (initialDragging !== null) 回滚 originalUpdates + setInitialDragging(null)
  if (initialBeatSelection) onInitialBeatSelectionCancel()     // 只有初始模式才退出
  // 调整模式：回滚完就停在调整模式里，不调任何退出回调
```

### 3.7 退出后的原生选区（R5）

不需要额外做什么——**只要守卫是 `beatModeActive` 而不是别的**，模式一退出，
`beginInitialBeatSelection` 立刻早退，`preventDefault()` 不再发生，浏览器恢复原生划词。

已核实**没有**别的东西会挡路：`contentEditable` 是无条件的（`:1314`），
全文件没有 `user-select` / `select-none` 的开关。`resetFocus()` 的 `removeAllRanges()`
只清一次选区，不改变可选性。

所以 R5 的守卫是 AC7 那对双向断言：**这条测试的价值全在「退出之后」那一半**。

**但只有 AC7 不够——CONTROL 2026-08-30 加了 AC7b。** 上面那段推理（「没有别的东西会挡路」）
是**现在这份源码**的结论，不是**改完之后**的保证：接管要新增状态（草稿、latch、
`resetFocus` 的调用点），任何一个在退出后没清干净，`defaultPrevented` 都还是 false，
AC7 照样绿，而划词已经坏了。**AC7 测的是代理指标，AC7b 测那件事本身。**

AC7b 落在 `syncSelection` 的出口 `onSelectionChangeRef.current?.(nextFocus)`（`:617`）上：
退出后由测试显式建一个跨段 Range 并 `addRange`，发 `mouseUp`，断言交出来的 selection
非空且跨段。jsdom 不会从指针事件生出原生选区，所以「划词」这一半必须由测试自己造——
断言的重点在**造完之后这条链还走不走得通**。判据全文与可行性核验见 `prd.md` 的 AC7b。

### 3.8 提示语（R6）

`VariantAWrite.tsx:1763` 一个字符串字面量。新句需覆盖三件事：在正文上直接拖 = 改范围、
点一下 = 切当前节拍、按整段吸附。控制柄仍然可用，也该留一句。

**只改这一处。** 这个文件在集成冲突名单里，别顺手动别的。

## 4. 数据流（改完之后）

```
调整模式 · 正文 pointerdown
  └─ preventDefault + resetFocus + 记 anchor 段 + clamp 上下界 + 存 originalUpdates
     （不画草稿）
        │
        ├─ pointermove 跨到别的段 ──→ moved = true ──→ updatesForInitialRange
        │   （「跨到别的段」比的是没夹过的段落序号，见 3.2 的 F1 回写）
        │                                              → rangeFromParagraphs（吸附）
        │                                              → onBeatRangesDraft
        │
        ├─ pointerup · moved ──→ onBeatRangesCommit(updates, "drag", beatId)
        │                        → VariantAWrite: session.setBeatRanges(updates)
        │                                       + reason !== "start" → 关掉尾随跟随
        │                        → PUT /chapters/{id}/beat-ranges（整组一个事务）
        │
        ├─ pointerup · !moved ─→ switchBeatToParagraph(pressed) → onBeatAtCaret(beatId)
        │                        （~~anchor~~：夹过的数切不中隔了两格的节拍，见 3.3 回写）
        │                        （不发任何写请求）
        │
        └─ Escape 途中 ────────→ 回滚 originalUpdates，留在调整模式
```

## 5. 取舍与记账

| 取舍 | 选了什么 | 代价 | 可推翻性 |
| --- | --- | --- | --- |
| 划词 vs 拖范围 | 调整模式下正文手势归范围 | 调整模式下不能划词送 AI 改写 | 用户已明确接受 |
| 点击判据 | **段落序号变没变**，不是像素距离 | 同一段内的拖动被当成点击 | 段落是本项目最小语义单位；像素阈值在 jsdom 里不可测 |
| 原地按下 | 不写范围 | 「范围正好一段」要拖出去再拖回来 | **记进 `decisions-you-may-want-to-overturn.md`** |
| 切换实现 | 从坐标重做，并入一份 | 多一个抽出来的函数 | `preventDefault` 之后没有第二条路 |
| 复用 vs 新建状态机 | 复用 `initialDragging`，加 `mode` 字段 | 状态名叫 `initial…` 却也管 adjust | 新建第二套 = 两份吸附逻辑，违反「同一件事只有一处」 |

## 6. 兼容 / 回滚

- **对后端零影响**：写的还是 `PUT /chapters/{id}/beat-ranges`，请求体形状不变。
- **对初始选区模式零影响**：`mode === "initial"` 那一支逐字保持原样，
  `onInitialBeatSelectionComplete` 的时机不动。
- **回滚点**：改动集中在 `PlainTextManuscript.tsx` 的一个守卫 + 一个 finish 分叉 + 一个 Escape 分叉，
  单个 commit 可整体 revert，不牵动任何别的线。
- **集成风险**：本波把冲突面上的改动压到「一个字符串字面量」。合并顺序无关紧要。

## 7. 明确不做

- 不为躲冲突改结构（CONTROL 原话）。
- 不重构 `writes.ts`、不重排 `PlainTextManuscript.tsx` 的其余部分、不做格式化。
- 不动初始选区模式的任何既有行为。
- 乙、丙两条线索不留退路（用户裁定甲）；但定位报告里那三条实测证据保留。
