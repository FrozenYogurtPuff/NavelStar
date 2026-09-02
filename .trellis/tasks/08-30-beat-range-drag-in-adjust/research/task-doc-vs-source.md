# 任务书与源码打架的地方（按事实处理，原样回写）

波5 前端实现线。规矩是「**按事实处理，并把与事实不符的地方写回任务书**」——
下面六条（第 6 条是 Pi 复评补的）都是照着事实实现/测试的，任务书对应处已就地标注。红/绿证据见
[`mutation-red-green.md`](./mutation-red-green.md)。

---

## 1. design.md 3.3：点击切节拍读的不该是 `anchorParagraphIndex`

**任务书写的**：`!moved` 时用 `initialDragging.anchorParagraphIndex` 找命中的节拍。

**事实**：`anchorParagraphIndex` 是**夹过**的（`PlainTextManuscript.tsx:1133`
`clamp(paragraphIndex, minimum, maximum)`，上下界是「隔壁的隔壁」的外沿）。
拿它去切节拍，**点一个隔了两格以上的节拍会切到边界那个节拍上**——
这相对被删掉的 `switchBeatAtCaret` 是**倒退**：那份实现读的是没夹过的光标段落。

**按事实做的**：给 `InitialBeatDrag` 加一个 `pressedParagraphIndex`（`:109`），存**没夹过**
的按下段落，切换只读它；夹过的 `anchorParagraphIndex` 留给范围计算。两个用途，两个数。

**守住它的判据**：`AC4 · 切换认的是按下点那一段,不是被夹过的锚点`
（`beatRangeDrag.test.tsx:485`）。当前节拍是 C 时锚点被夹到 1（B），点第 1 段：
读锚点得 `["B"]`，读按下点得 `["A"]`。M3-literal 和 M4 都咬得动这一条。

---

## 2. implement.md 第 4 节 M3：夹子不止那一处

**任务书写的**：「`beginInitialBeatSelection` 里的 `clamp(paragraphIndex, minimum, maximum)`
放开上下界」。

**事实**：那一行只夹**锚点**。**拖动目标**的夹子在 `updatesAtEvent` 里
（`:1195-1197`），min/max 是从 `initialDragging.paragraphs`（= `paragraphs.slice(minimum,
maximum + 1)`，`:1171`）重新算出来的。放开锚点那一行，上界方向的拖动**行为不变**。

**实测**：M3-literal 只红了 `AC3 下界`，`AC3 上界` 仍绿；把 `minimum`/`maximum` 本身
放开（M3-bounds）才两条都红。

**按事实做的**：AC3 拆成上下两条 `it`，两个方向各钉一条。只写一条（且只测上界）
会被清单字面写法骗过去。

---

## 3. implement.md 第 4 节 M8：字面写法咬不动，得补一半

**任务书写的**：「守卫里去掉模式判断（`const takeoverActive = true`），退出后仍然接管」。

**事实**：退出调整模式后没有 band 是 active，`beatBands.findIndex(...)` 回 `-1`，
`beatBands[-1]` 是 `undefined`，函数在 `:1100` 的
`if (active === undefined || editor === null) return;` **早退**，
`event.preventDefault()`（`:1101`）够不着。`beatModeActive` 与 `active !== undefined`
结构上是同一件事，守卫里的模式项与下游那次检查**互为冗余**。

**实测**：M8 字面版 16 passed（一条都没红）；再把
`const active = beatBands[activeIndex];` 改成 `?? beatBands[0]`（M8-reaches）之后，
`AC7` 红在 `expected true to be false`。

**回写建议**：M8 那一行应写成**两处一起改**，否则它是一条永远绿的变异——
「守卫存在」不等于「守卫守得住」。

---

## 4. implement.md 步骤 8：AC8 只能落在 `VariantAWrite.test.tsx`

**任务书写的**：新增测试都进 `frontend/src/beatRangeDrag.test.tsx`。

**事实**：AC8 断言的是提示语，而提示语由 `VariantAWrite` 渲染，
`beatRangeDrag.test.tsx` 的 harness 里根本没有它。另外波4 有一条既有测试
（`VariantAWrite.test.tsx`，「选中节拍后,提示语点明一次回车就是一段」）把整句**写死**了，
不改它这一波就是红的。

**按事实做的**：AC8 写在 `VariantAWrite.test.tsx:894`，并把波4 那条的期望更新到新句。
`VariantAWrite.test.tsx` **不在**本波的零改动清单里（清单点的是
`VariantAWrite.tsx` 只许改 `:1763`），不违闸。

---

## 5. 实现缺口：调整模式下 `pointermove` 那一半原来没做（AC4 写出来才暴露）

不是任务书的错，是实现的错，记在这里是因为它改变了 `design.md` 3.2 的落点。

**design.md 3.2 只说了「按下时不画草稿」**，实现照做了（`:1162` `dragDraftRef.current = null`）。
但 `move` 那一支照旧无条件发草稿：手指落下总会抖出几个 `pointermove`，每一个都会把当前节拍
**压成按下的那一段**、顺手把前一个节拍清零；而松手走的是切换那条路，**它不回滚任何东西**，
压过去的范围就留在屏幕上了。

更直接的后果是**切换本身会切错**：`switchBeatToParagraph` 读的是当下的 `beatBands`，
读到的正是刚被草稿压过的那一份。AC4 第一条一写出来就红了，红的是实现：
当前节拍 B、点第 1 段（属于 A），拿到的是 `["B"]`——A 已被草稿清成 `null`，
B 反而盖到了第 1 段上。

**修法**（`:1214-1221`，commit `39ce2f9`）：`move` 里补上同一条口径——
`mode === "adjust"` 且 `!initialDragMovedRef.current` 就什么都不发。
`updatesAtEvent` 在跨段那一刻先把 `initialDragMovedRef` 置真，所以真正跨段的
**第一个** move 不会被这条挡掉。

**回写建议**：design.md 3.2 那一条应写成「按下**和还没跨段的移动**都不画草稿」——
只写按下那一半，实现会照着漏掉另一半（本波就漏了）。

---

## 6. 跨段判定：任务书写的「`current !== anchorParagraphIndex`」是错的（Pi 复评 F1）

**任务书写的**：`implement.md` 步骤 3 第 2 条——「`updatesAtEvent` 算出的
`current !== anchorParagraphIndex` 时置 `moved`」；`design.md:81` 的
「判据只有一个：段落序号是否曾经不等于 anchor」。实现照抄了。

**事实**：这两个数**都是夹过的**（`anchor` 是 `:1133` 的 `clamp`，`current` 是 `:1197` 的
`clamp`）。按下点落在允许范围之外时，两边会夹到**同一个边界值**上，
于是整段移动都发生在范围之外的那种拖动，**跨段完全不可见**。
A/B/C/D 各占一段、正在调整 B（允许 `p0..p2`）：在 p3 按下、拖到 p2，
`anchor` 和 `current` 都是 2，`moved` 始终 `false`，`finish` 走点击分支，
拿 `pressedParagraphIndex = 3` 切到了 D。一次跨了一整段的拖动既没落定范围，
还顺手换掉了当前节拍。

**这是第 1 条那个洞的另一半**：那边认出「夹过的数不能拿来判身份」并加了
`pressedParagraphIndex`，但只堵了**切换**那一侧，**移动判定**这一侧照抄了任务书。

**按事实做的**：`:1203` 改成 `paragraphIndex !== initialDragging.pressedParagraphIndex`
（两个数都没夹）。夹过的 `anchor` 仍然只管算范围——AC3 上下界那两条不动，
说明范围侧的夹子没被碰。

**守住它的判据**：`F1 · 按下点在允许范围之外时,跨段拖动仍然是拖动,不是点击`
（`beatRangeDrag.test.tsx:558`）。把那一行改回任务书原文，红在
`expected [ 'D' ] to deeply equal []`——红出来的值正是缺陷的形状。
红/绿见 [`mutation-red-green.md`](./mutation-red-green.md) 的 F1 段；修在 commit `f5e8a11`。

**教训**：`pressedParagraphIndex` 那条注释（`:104-109`）当时就写着「两个用途，两个数」，
但只在切换那一处兑现了。**同一条口径要在所有读它的地方走一遍**，
不然堵一半的洞看起来跟堵完了一模一样——本波的判据一条都没照见它。
