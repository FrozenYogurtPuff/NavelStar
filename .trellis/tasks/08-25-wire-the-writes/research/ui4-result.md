# 界面验收第 4 批 · 交付

```
分支  wtw-fe-ui4    base  wire-the-writes (1fbc794)    未合并 main
提交  70b79e8  第 1 条 协作星标
      70f8b95  第 2 条 回归测试（现在是红的，故意的）
```

`git diff --name-only 1fbc794..HEAD`：

```
frontend/src/PlainTextManuscript.tsx     +61
frontend/src/manuscript.test.tsx         +264 −40
frontend/src/beatRangeDrag.test.tsx      +319（新）
```

**状态**：第 1 条做完、绿、变异证明齐。第 2 条复现了、定位了、回归测试按要求先跑成红了，
**修还没落**——卡在一个粒度口径上，见文末「阻塞」。

---

## 第 2 条（回归）· 两条现象同源，根因不在 `PlainTextManuscript.tsx`

### 结论先说

两条现象是**同一件事**的两个出口：

> `manuscriptParagraphRanges`（`frontend/src/manuscript.ts:45`）的分隔符是
> `/\n(?:[\t ]*\n)+/g`，**只按空行切段**。而作者是按回车换行写的——一次回车在
> `innerText` 里只有**一个** `\n`。于是整章文本在段落模型里是**一个段落**。

节拍范围「始终按整段吸附」（UI 自己就这么写的，`VariantAWrite.tsx:1763`）。
一个段落 = 一个档位，于是：

- **现象 A**：`updatesForBoundary` 里的 `clamp`（`PlainTextManuscript.tsx:770`）
  上下界都是 0，句柄拖到哪都返回 0 → 拖不动。
- **现象 B**：`updatesForInitialRange` 给前一个节拍算剩余时是
  `Math.min(previousSpan.end, startIndex - 1)`（`PlainTextManuscript.tsx:1021`）
  = `Math.min(0, -1)` = `-1`，`rangeFromParagraphs(paragraphs, 0, -1)` 的
  `endIndex < startIndex` → 返回 `null` → A 被整段清零，B 抢走全部。

**没有任何一次近期改动引入它。** 这是原始模型撞上了「人实际怎么敲字」。

### 复现

真浏览器（我自己 worktree 的 dev server，`localhost:5199`；38270 一个字没动）：

1. 新章，打四行，**每行之间按一次回车**（不是空行）。
2. 建节拍「夜试」，把四行都划给它 → 侧栏显示 **29 字**。
3. 建节拍「名册」，**不给它范围**（`range === null`），选中它进入选区模式。
4. 只拖第 3、4 两行。
5. → 夜试 **0 字**，名册 **29 字**。A 的四行全被夺走。（现象 B）
6. 回到夜试，看两个句柄的 DOM：
   `role="slider" aria-valuenow="1" aria-valuemin="1" aria-valuemax="1"`。
   一个档位，怎么拖都不动。（现象 A）

顺带在真浏览器里量准了「一次回车 = 一个 `\n`」这件事：对编辑器执行
`execCommand("insertParagraph")`，`innerHTML` 得到 `…<div>第二行文字</div><div>第三行文字</div>`，
而 `innerText` 是 `"…。\n第二行文字\n第三行文字"` —— 单个 `\n`。

jsdom 里的确定性复现是 `frontend/src/beatRangeDrag.test.tsx`，跑法：

```
cd frontend && npx vitest run src/beatRangeDrag.test.tsx
```

### 两个嫌疑提交都不是

按简报说的自己核了一遍，两个都排除，各有各的证据：

| 嫌疑 | 我查到的 | 判定 |
|---|---|---|
| `0ca8cee` | `git show --stat` 共 5 个文件，全在 `backend/` 加一个生成的 `api/schema.ts`。前端一行没动。 | 排除 |
| `542eca6` | 它对 `PlainTextManuscript.tsx` 的 hunk 只加了 `composingRef` / `commitEditorText` / 组合事件处理。没碰段落、没碰范围算术。 | 排除 |

`542eca6` 那条不靠读 diff 定案——**把它的父提交整个拉出来跑了一遍**：
`git archive 542eca6^` 解到 scratchpad，软链 `node_modules`，把同一份复现测试放进去跑，
**结果一模一样**（A 被清零、句柄一个档位）。缺陷在 `542eca6` 之前就在。

再往上追：

```
git log -S 'const separator' -- src/manuscript.ts   →  只有 1427d33（就是它引入的那次）
git log --oneline -- src/PlainTextManuscript.tsx    →  这个文件有史以来只有 5 个提交
```

### 回归测试：先跑红，红在哪一行

`frontend/src/beatRangeDrag.test.tsx`，5 条。**两条红（要的就是红），两条对照绿，一条地基绿**：

```
✓ 按回车换行写的四行,在段落模型里只是一个段落
× 给没有范围的 B 划范围时,拖动没碰到的那部分 A 原样保住,绝不清零
✓ 对照 · 真有空行分段时,只拖后两段不会把前两段从 A 手里夺走
× 四行都属于 A 时,A 的结束句柄拖得动
✓ 对照 · 真有空行分段时,结束句柄有四个档位并且拖得动
```

红在哪：

| 现象 | 断言行 | 报错 |
|---|---|---|
| B（抢范围） | `beatRangeDrag.test.tsx:251` `expect(range).not.toBeNull();` | `expected null not to be null` |
| A（拖不动） | `beatRangeDrag.test.tsx:299` `expect(aria-valuemax).not.toBe(aria-valuemin)` | `expected '1' not to be '1'` |

**那两条对照是故意配的**：同样的几何桩、同样的合成拖动，只把文本换成真有空行分段的，
两件事全对。没有对照，上面的红只能证明「这条路根本没走进去」，不能证明缺陷存在
（`.trellis/spec/guides/can-this-check-fail.md`）。写对照的过程里确实逮到过一次假红：
几何桩装在 `render` 之后，句柄压根没渲染出来——因为它的位置是 `measureBeatVisuals`
在首帧 `useLayoutEffect` 里量的。改成 `render` 之前装桩，对照才转绿。

断言是按**不变量**写的，不是按具体行数：

> 拖动**没有碰到**的那部分，A 必须原样保住，绝不清零。

只拖第 3、4 行，那么第 1、2 行的字必须还在 A 范围内（`start ≤ 0` 且
`end ≥ 第二行末尾`）。段落粒度最终不管按整段算还是按行算，这条都成立——
所以这个骨架不用等口径拍板就能先红在这里。

### 爆炸半径（改段落粒度的话）

我最初上浮时说「后端完全在外面」，**这句话是错的，已当场更正**。用 `backend/*.py` 扫
漏掉了 `backend/tests/`：

| 文件 | 是什么 |
|---|---|
| `frontend/src/manuscript.ts:33` `paragraphs()` | 切分函数之一 |
| `frontend/src/manuscript.ts:45` `manuscriptParagraphRanges` 的 `separator` | 切分函数之二，根因 |
| `frontend/src/fixture.ts:475` | 种子文本 |
| `frontend/src/variants/VariantAWrite.tsx:1763` | UI 文案「范围始终按整段吸附」 |
| 既有前端测试 | 若干条按现粒度断言 |
| **`backend/tests/conftest.py:40`** | **跨语言镜像**：`paragraph_ranges`，同一条正则，docstring 明写 `"""Mirror of manuscriptParagraphRanges"""` |
| **`backend/tests/test_seed.py:90`** | 用上面那个镜像断言种子里的范围已按段对齐 |

后端**生产**代码确实在外面：`backend/manuscript.py` 的 `_validate_range` 只校验
`start/end` 是整数、`start ≥ 0`、`end > start`、`end ≤ text_length`，`_validate_no_overlap`
只查区间重叠，**没有段落概念**。`backend/seed.py` 里一个字面 `\n` 都没有。

镜像那条按协调方定的办：**同一次改动里一起改，不删、不加 skip。** 它变红是它该有的表现。

---

## 第 1 条 · 协作星标打字期间彻底不出现

### 判据

**这一次光标移动是不是打字造成的**，不是**距上一次输入过了多久**。
后者是个新的时间阈值，正在写的人只要停顿够久就又会被它戳一下——所以
**没有引入任何新阈值**，原来那 3 秒淡出一个字没动。

`caretMovedByInputRef`：打字（含输入法组合）把它置真并**当场**藏掉标记，不等 3 秒、
也不等下一次 `syncSelection`；鼠标点击、方向键、拖选把它置假，之后 3 秒淡出照旧。

### 三条边界，逐条交代

1. **输入法组合算打字，全程不出现。** `onCompositionStart` 里显式置真——必须显式写这一笔：
   候选串期间的 `input` 被 `composingRef` 挡掉了，走不到下面那条路，可光标确实被输入推着走。
   选候选字用的方向键也不会把标记放出来：组合期间浏览器发的 `key` 是 `Process`/229，
   落不进 `CARET_PLACEMENT_KEYS` 那张表。
2. **没有新时间阈值。** 见上。测试里专门干等了 60 秒（`advanceTimersByTime(60_000)`）
   钉这一条。
3. **`markerHovered` / `panelOpen` 两条豁免一个字没动。** 也有一条测试守着。

### 变异表 · 每条改动配一个能把点名测试打红的变异

七条全部实跑，不是「我认为它会红」：

| 变异 | 结果 | 红在哪 |
|---|---|---|
| M1 拿掉 `syncSelection` 里的判据门 | 4 failed / 28 passed | `manuscript.test.tsx:999, 1016, 1035, 1049` — `expect(marker()).toBeNull();` |
| M2 拿掉 `onCompositionStart` 里的 `markCaretMovedByInput()` | 1 failed / 31 passed | `:1066` `expect(marker()).toBeNull();` |
| M3 拿掉 `markCaretMovedByInput` 里的 `setMarkerVisible(false)` | 1 failed / 31 passed | `:1066` `expect(marker()).toBeNull();` |
| M4 拿掉 `onPointerDown` 里的 `markCaretPlacedDeliberately()` | 1 failed / 31 passed | `:1052` `expect(marker()).not.toBeNull();` |
| M5 整段拿掉 `onKeyDown` 那条分支 | 1 failed / 31 passed | `:1040` `expect(marker()).not.toBeNull();` |
| M6 拿掉 `onInput` 里的 `markCaretMovedByInput()` | 4 failed / 28 passed | `:999, 1016, 1035, 1049` `expect(marker()).toBeNull();` |
| M7 拿掉 `setPanelVisibility` 里的判据门 | 1 failed / 31 passed | `:1080` `expect(marker()).toBeNull();` |

M7 那条是实现过程中真踩的坑，不是补出来的：`syncSelection` 在 `!sameLocation` 时会调
`setPanelVisibility(false)`，而它原来无条件 `setMarkerVisible(true)`，把上一行刚藏起来的
标记又放回去了。所以 `setPanelVisibility` 也得跟着判据走，`closePanel` 则显式算「刻意」。

3 秒淡出那条测试用的是一次 `advanceTimersByTime(3_000)`，不是 `2_999 + 1`：
点击之后有两个定时器在排队，第二个是 React 调度器的，会在 2999ms 内触发并把淡出重排一次。
拆开推进会假绿。这一条在测试里写了注释。

---

## 验证

```
cd frontend && npm run typecheck     ✅ 干净
cd frontend && npx vitest run        24 文件 / 772 测试，2 failed
```

那 2 个 failed 就是上面第 2 条那两条**故意的红**。排掉这个文件：

```
npx vitest run --exclude 'src/beatRangeDrag.test.tsx'     767 passed / 0 failed
```

对基线（23 文件 / 760 测试）：`+7` 星标测试、`+5` 拖动测试、`+1` 文件。

`npm run verify` 四步现在跑不全绿——**因为第 2 条的修还没落**，这是简报要求的
「先红」状态。修落完之后补跑全绿并把数字更新到这一节。

---

## 给拍板用的实测数字（在隔离副本里量的，分支上 `manuscript.ts` 一个字没动）

等答复期间把**甲**实测了一遍，免得拿估计去让人拍板。做法同前：`git archive HEAD`
解到 scratchpad、软链 `node_modules`，在副本里改，分支不受影响。

**甲的改动量是两行**（`frontend/src/manuscript.ts`）：

```
:35   text.split(/\n\s*\n+/)        →  text.split(/\n\s*/)
:45   /\n(?:[\t ]*\n)+/g            →  /\n(?:[\t ]*\n)*/g      （+ → *）
```

结果：

| 量的东西 | 甲之下 |
|---|---|
| 第 2 条那两个红 | **都转绿** |
| 既有 767 条前端测试 | **一条没坏** |
| `npx tsc --noEmit` | 干净 |
| 全量 | 24 文件 / 772 测试，1 failed |
| 后端镜像 `test_stored_beat_ranges_are_already_paragraph_aligned` | 把 `conftest.py:46` 的 `+` 同步改成 `*` 之后，**仍然绿** |

那 1 个 failed 是 `beatRangeDrag.test.tsx:262` —— 我自己那条**地基**测试
`expect(manuscriptParagraphRanges(TYPED_LINES.text)).toHaveLength(1)`。它断言的是
**当前**模型（四行 = 一段），甲之下变成四段，所以它翻面是对的，跟着改口径即可。

后端镜像之所以不红：`backend/seed.py` 里**一个字面 `\n` 都没有**（数过，0 处），
种子正文本身不含换行，切分规则怎么改它的输出都一样。这一条跟先前
「选乙时那条镜像会变红」的预期不同——**甲之下它不红**。镜像照样要在同一次改动里
跟着改（保持它真的是镜像），但它不会挡路。

**乙没有实测**，因为它不是一个探针能量出来的：乙要另起一套「行范围」概念并改掉
`PlainTextManuscript.tsx` 里全部吸附调用点，等于把实现做完才能跑数字。所以上表只有甲。
如果作者倾向乙，我照做，但要先说一声那是个明显更大的改动面。

顺带一笔（不是我造成的，也不在我范围内）：`backend/tests/test_seed.py` 整文件跑是
`8 passed / 1 failed`，红的是 `test_seed_holds_cards_and_unowned_panels_remain_empty`
（`assert 0 == 5`）；单独跑那条镜像测试是绿的。我对 `backend/` 一行未改
（`git diff 1fbc794..HEAD -- backend/` 为空），所以这是分支基线上就有的、疑似测试间
串扰的问题。只报，不动。

---

## 阻塞

**一个，等作者拍板：段落粒度改成什么。**

甲、单个 `\n` 也算段落分隔（回车即分段）；
乙、保留空行分段，但节拍范围的吸附粒度改成按**行**。

两条都能把上面两个红转绿，但爆炸半径不同（尤其对 `backend/tests/conftest.py` 那条镜像
和既有前端断言）。协调方的指示是「先做第 1 条，别动 `manuscript.ts`」——所以
`manuscript.ts` 现在一个字没动，回归测试的断言按不变量写、两种粒度下都成立。

拍板之后我这边要做的：落修 → 两条红转绿 → 同一次改动里把后端镜像一起改 →
每条改动配变异并实跑 → `npm run verify` 四步全绿 → 更新本文档的「验证」和变异表。
