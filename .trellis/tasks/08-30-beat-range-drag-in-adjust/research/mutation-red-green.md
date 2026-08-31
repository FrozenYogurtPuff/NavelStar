# 十条变异的红/绿记录（波5 前端实现线）

分支 `wtw-fe-w5-beat-drag`。每一条都**真改了源码、真跑了 vitest、真看见指定的测试变红**，
然后 `git checkout --` 改回；每跑完一条都确认过工作区干净（`git status --porcelain` 为空）。

跑法（复评可以照抄重跑）：

```bash
cd frontend
# 改一处 → 跑 → 改回
rtk proxy npx vitest run src/beatRangeDrag.test.tsx --reporter=verbose
rtk proxy npx vitest run src/variants/VariantAWrite.test.tsx --reporter=verbose
git checkout -- frontend/src/PlainTextManuscript.tsx
```

> `rtk proxy` 是必须的：不加它，hook 会去解析 vitest 的输出，报
> `[RTK:PASSTHROUGH] vitest parser: All parsing tiers failed`，看不到测试名和报错。

基线：未变异时 `src/beatRangeDrag.test.tsx` **16 passed**，
`src/variants/VariantAWrite.test.tsx` **54 passed**，全仓 **24 files / 786 tests 全绿**。

---

## M1 — 守卫改回只认初始选区模式

`frontend/src/PlainTextManuscript.tsx:1096`

```diff
-    if (!takeoverActive || initialDragging !== null || dragging !== null) return;
+    if (!initialBeatSelection || initialDragging !== null) return;
```

**结果：7 failed | 9 passed (16)。指定的 AC1 变红。**

| 测试 | 报错 |
| --- | --- |
| `AC1 · 正文里按下并跨段拖动,落定的是这个节拍的新范围` | `AssertionError: expected [] to have a length of 1 but got +0` |
| `AC2 · 范围按整段吸附:松手在第 3 段的段首,范围也补齐到段尾` | `AssertionError: expected { start: 6, end: 11 } to deeply equal { start: 6, end: 17 }` |
| `AC4 · 按下即松开、没跨段,是切换节拍,一个字的范围都不写` | `AssertionError: expected [] to deeply equal [ 'A' ]` |
| `AC4 · 切换认的是按下点那一段,不是被夹过的锚点` | `AssertionError: expected [] to deeply equal [ 'A' ]` |
| `AC5 · 调整模式落定的理由是 drag,不是 initial` | `AssertionError: expected undefined to be 'drag' // Object.is equality` |
| `AC7 · 接管只在调整模式里发生:退出之后按下不再被拦` | `AssertionError: expected false to be true // Object.is equality` |
| `AC7b · 退出之后浏览器自己的划词还能把选区交出来` | `AssertionError: expected [] to have a length of 1 but got +0` |

连坐面这么大是意料之中：这条守卫是整个调整模式接管的**入口**，关掉它，
下面每一条判据都退回「什么都没发生」。清单点名的 AC1 在其中。

---

## M2 — 去掉 `.to` 吸附，落到指针处的原始偏移

`frontend/src/PlainTextManuscript.tsx:755`（`rangeFromParagraphs` 的返回）

```diff
         start: paragraphs[startIndex].from,
-        end: paragraphs[endIndex].to,
+        end: paragraphs[endIndex].from,
```

桩里 `caretPositionFromPoint` 落在 `paragraphs[n].from` 上，所以 `.from` 就是
「指针处的原始字符偏移」，这正是清单要的那个变异。

**结果：3 failed | 13 passed (16)。指定的 AC2 变红。**

| 测试 | 报错 |
| --- | --- |
| `AC2 · 范围按整段吸附:松手在第 3 段的段首,范围也补齐到段尾` | `AssertionError: expected { start: 6, end: 12 } to deeply equal { start: 6, end: 17 }` |
| `给没有范围的 B 划范围时,拖动没碰到的那部分 A 原样保住,绝不清零`（波4 既有） | `AssertionError: expected 6 to be greater than or equal to 11` |
| `对照 · 真有空行分段时,只拖后两段不会把前两段从 A 手里夺走`（波4 既有） | `AssertionError: expected 7 to be greater than or equal to 12` |

`12` 与 `17` 的差就是「有没有吸附」本身。另两条是波4 的既有守卫，吸附是全局的，
它们跟着红是对的。**AC1 仍绿**——它只断言「有没有真的长过去」，吸到哪个字是 AC2 的事，
两条判据没有互相顶替。

---

## M3 — 放开夹子（**任务书写的那一处只咬得住下界，上界在另一处**）

清单原文：「`beginInitialBeatSelection` 里的 `clamp(paragraphIndex, minimum, maximum)` 放开上下界」。
按事实，这一行只夹**锚点**；拖动目标的夹子在 `updatesAtEvent` 里，来自
`paragraphs.slice(minimum, maximum + 1)` 重新算出的 min/max。所以两版都跑了。

### M3-literal（清单字面版）— `:1133`

```diff
-    const anchor = clamp(paragraphIndex, minimum, maximum);
+    const anchor = paragraphIndex;
```

**结果：2 failed | 14 passed (16)。**

| 测试 | 报错 |
| --- | --- |
| `AC3 下界 · 往上拖过头,止步于 previousPrevious 的外沿,不吃掉 A` | `AssertionError: expected 0 to be greater than or equal to 6` |
| `AC4 · 切换认的是按下点那一段,不是被夹过的锚点` | `AssertionError: expected [] to deeply equal [ 'A' ]` |

**`AC3 上界` 仍绿**——上界那次拖动里锚点本来就没被夹到，字面变异咬不动它。

### M3-bounds（真正管住拖动目标的那一处）— `:1127-1132`

```diff
-    const minimum = previousPreviousSpan?.end !== undefined
-      ? previousPreviousSpan.end + 1
-      : 0;
-    const maximum = nextNextSpan?.start !== undefined
-      ? nextNextSpan.start - 1
-      : paragraphs.length - 1;
+    const minimum = 0;
+    const maximum = paragraphs.length - 1;
```

**结果：2 failed | 14 passed (16)。AC3 上下两条都红。**

| 测试 | 报错 |
| --- | --- |
| `AC3 上界 · 往下拖过头,止步于 nextNext 的外沿,不吃掉 D` | `AssertionError: expected 23 to be less than 18` |
| `AC3 下界 · 往上拖过头,止步于 previousPrevious 的外沿,不吃掉 A` | `AssertionError: expected 0 to be greater than or equal to 6` |

**结论：AC3 拆成上下两条 `it` 是必要的**，只写一条（且只测上界）会被 M3-literal 骗过去。
清单第 4 节这一行的落点与事实不符，回写见 `task-doc-vs-source.md`。

---

## M4 — 退回 `switchBeatAtCaret` 的光标判断

`frontend/src/PlainTextManuscript.tsx:1242-1248`：把坐标切换路径换成从
`window.getSelection()` 读锚点、`rangeOffset` 折成偏移、`closestParagraphIndex` 折成段落
（即被删掉的 `switchBeatAtCaret` 的判断方式）。

**结果：2 failed | 14 passed (16)。指定的 AC4 前半变红。**

| 测试 | 报错 |
| --- | --- |
| `AC4 · 按下即松开、没跨段,是切换节拍,一个字的范围都不写` | `AssertionError: expected [] to deeply equal [ 'A' ]` |
| `AC4 · 切换认的是按下点那一段,不是被夹过的锚点` | `AssertionError: expected [] to deeply equal [ 'A' ]` |

红成「一次都没切」而不是「切错了」：接管把 pointerdown `preventDefault()` 掉了，
原生选区根本没动过，`anchorNode` 不在编辑器里，整条路径直接掉头。
这与 `implement.md` 第 4 节「M4 为什么在 jsdom 里真的会红」的推断一致。

---

## M5 — 删掉 `moved` 判定，adjust 一律 commit

`frontend/src/PlainTextManuscript.tsx:1240`

```diff
-      if (initialDragMovedRef.current) {
+      if (true) {
```

**结果：2 failed | 14 passed (16)。指定的 AC4 后半变红。**

| 测试 | 报错 |
| --- | --- |
| `AC4 · 按下即松开、没跨段,是切换节拍,一个字的范围都不写` | `AssertionError: expected [] to deeply equal [ 'A' ]` |
| `AC4 · 切换认的是按下点那一段,不是被夹过的锚点` | `AssertionError: expected [] to deeply equal [ 'A' ]` |

先在「有没有切」上就红了，所以 `expect(commits).toHaveLength(0)` 那一句没跑到。
两句钉的是同一件事的两面（切了 / 没写范围），这条变异把整条点击路径吃掉了。

---

## M6 — adjust 的 reason 改回 `"initial"`

`frontend/src/PlainTextManuscript.tsx:1240-1246`（`initialDragMovedRef` 为真那一支里的 `"drag"`）

```diff
       if (initialDragMovedRef.current) {
         if (updates !== null) {
           onBeatRangesCommitRef.current?.(
             updates,
-            "drag",
+            "initial",
```

**结果：1 failed | 15 passed (16)。指定的 AC5 变红。**

| 测试 | 报错 |
| --- | --- |
| `AC5 · 调整模式落定的理由是 drag,不是 initial` | `AssertionError: expected 'initial' to be 'drag' // Object.is equality` |

只咬一条，说明 reason 这条判据是独立的。

---

## M7 — Escape 分叉里 adjust 也调 `onInitialBeatSelectionCancel`

`frontend/src/PlainTextManuscript.tsx:1298`

```diff
-      if (initialBeatSelection) {
-        onInitialBeatSelectionCancelRef.current?.();
-      }
+      onInitialBeatSelectionCancelRef.current?.();
```

**结果：1 failed | 15 passed (16)。指定的 AC6 变红。**

| 测试 | 报错 |
| --- | --- |
| `AC6 · 拖到一半按 Escape:范围回到原样,人留在调整模式里` | `AssertionError: expected [ 1 ] to have a length of +0 but got 1` |

红在 `cancels` 那一句上，前两句（范围回原样、一次都没落定）仍绿——
说明这条判据钉的确实是**模式边界**，不是回滚本身。

---

## M8 — 守卫里去掉模式判断（**字面版咬不动，记录两版**）

### M8-literal（清单字面版）— `:1095`

```diff
-    const takeoverActive = initialBeatSelection || beatModeActive;
+    const takeoverActive = true;
```

**结果：16 passed (16)。一条都没红。**

原因（读源码即得）：退出调整模式后没有任何 band 是 active，
`beatBands.findIndex((item) => item.active)` 回 `-1`，`beatBands[-1]` 是 `undefined`，
函数在 `:1100` 的 `if (active === undefined || editor === null) return;` **早退**，
`event.preventDefault()`（`:1101`）根本够不着。也就是说 `beatModeActive` 与
`active !== undefined` 在结构上是同一件事，守卫里的模式项与下游那次检查**互为冗余**——
只放开其中一项，行为不变。**这不是测试写歪了，是清单这条变异站错了位置。**

### M8-reaches（够得着 `preventDefault()` 的版本）— `:1095` + `:1098`

```diff
-    const takeoverActive = initialBeatSelection || beatModeActive;
+    const takeoverActive = true;
...
-    const active = beatBands[activeIndex];
+    const active = beatBands[activeIndex] ?? beatBands[0];
```

**结果：1 failed | 15 passed (16)。指定的 AC7 后半变红。**

| 测试 | 报错 |
| --- | --- |
| `AC7 · 接管只在调整模式里发生:退出之后按下不再被拦` | `AssertionError: expected true to be false // Object.is equality` |

这就是清单要的性质：「退出后仍然接管」→ 退出后 `defaultPrevented` 还是 `true` → AC7 红。
清单第 4 节 M8 那一行只写了一半，回写见 `task-doc-vs-source.md`。

---

## M9 — 提示语改回旧句

`frontend/src/variants/VariantAWrite.tsx:1763`

```diff
-                    : "在正文里上下拖动就改这个节拍的范围，点一下切到别的节拍；横向起止控制柄照旧可用。范围按整段吸附，一次回车就是一段。"}
+                    : "上下拖动正文中的横向起止控制柄；范围按整段吸附，一次回车就是一段。"}
```

**结果：2 failed | 52 passed (54)。指定的 AC8 变红。**

| 测试 | 报错 |
| --- | --- |
| `提示语讲清了新手势:正文里拖=改范围、点一下=切节拍、按整段吸附`（AC8，`VariantAWrite.test.tsx:894`） | `AssertionError: expected '▥巡夜录本机项目 · 巡夜录.navelstar✎创作⌘故事计划◌世界观已…' to contain '在正文里上下拖动就改这个节拍的范围'` |
| `选中节拍后,提示语点明一次回车就是一段`（波4 既有，本波跟着改了字面量） | `Unable to find an element with the text: 在正文里上下拖动就改这个节拍的范围，点一下切到别的节拍；横向起止控制柄照旧可用。范围按整段吸附，一次回车就是一段。…` |

第二条是波4 那条把整句写死的测试，本波把它的期望改成了新句，所以两条一起红。
中间那条 `不再说「始终按整段吸附」——那句话现在是空的` **仍绿**（新旧两句都不含那个词），
它单独看拦不住任何东西，AC8 那条才是。

---

## M10 — 在 `onMouseUp` 里、`syncSelection()` 之前插一句 `resetFocus()`

**用的是清单里的第一种写法**（不是 latch 那一种——本波的实现没有长出 latch）。

`frontend/src/PlainTextManuscript.tsx:1428`

```diff
-          onMouseUp={syncSelection}
+          onMouseUp={() => {
+            resetFocus();
+            syncSelection();
+          }}
```

**结果：1 failed | 15 passed (16) —— AC7b 红，AC7 仍绿。这是一条记录，不是两条。**

vitest 逐条输出（`--reporter=verbose`，原样抄回）：

```
 ✓ src/beatRangeDrag.test.tsx > 节拍范围 · 调整模式下正文里的按下 > AC7 · 接管只在调整模式里发生:退出之后按下不再被拦 7ms
 × src/beatRangeDrag.test.tsx > 节拍范围 · 调整模式下正文里的按下 > AC7b · 退出之后浏览器自己的划词还能把选区交出来 10ms
   → expected null not to be null
 FAIL  src/beatRangeDrag.test.tsx > 节拍范围 · 调整模式下正文里的按下 > AC7b · 退出之后浏览器自己的划词还能把选区交出来
AssertionError: expected null not to be null
      Tests  1 failed | 15 passed (16)
```

红在 AC7b 的第一句 `expect(last).not.toBeNull()` 上：`resetFocus()` 里的
`removeAllRanges()` 先把测试建好的选区清掉、并顺手推了一个 `null` 出去，
随后的 `syncSelection()` 在 `rangeCount === 0` 上早退，于是 `selections.at(-1)` 是 `null`。

**这一条证明的是 AC7 和 AC7b 不是同一条判据**：AC7 只看 pointerdown 有没有被拦
（它压根不发 `mouseup`，所以这条变异碰不到它），AC7b 看的是**放开手之后那条链还通不通**。
一条变异只咬得住其中一条，两条就不是互相顶替的。

---

## 汇总

| # | 变异 | 点名的 AC | 结果 |
| --- | --- | --- | --- |
| M1 | 守卫改回只认初始选区模式 | AC1 | 红（连带 6 条） |
| M2 | 去掉 `.to` 吸附 | AC2 | 红（连带波4 两条） |
| M3 | 放开夹子 | AC3 | 字面版红下界；`minimum`/`maximum` 版上下界都红 |
| M4 | 退回光标判断 | AC4 前半 | 红 |
| M5 | 删掉 `moved` 判定 | AC4 后半 | 红 |
| M6 | reason 改回 `initial` | AC5 | 红（只此一条） |
| M7 | Escape 也调 cancel | AC6 | 红（只此一条） |
| M8 | 守卫里去掉模式判断 | AC7 后半 | 字面版**咬不动**；加上 `?? beatBands[0]` 后红 |
| M9 | 提示语改回旧句 | AC8 | 红（连带波4 一条） |
| M10 | `onMouseUp` 里先 `resetFocus()` | **AC7b 红 + AC7 绿** | **红/绿组合已跑出** |

跑完全部变异后工作区已还原，`git status --porcelain` 为空；
全仓复跑 **24 files / 786 tests 全绿**。
