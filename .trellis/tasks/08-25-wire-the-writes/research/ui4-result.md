# 界面验收第 4 批 · 交付

```
分支  wtw-fe-ui4    base  wire-the-writes (1fbc794)    未合并 main
提交  70b79e8  第 1 条 协作星标
      70f8b95  第 2 条 回归测试（当时是红的，故意的）
      d30e1ef  交付报告
      52edf6f  甲的实测数字
      8b50db1  第 2 条 落修（回车即分段）+ 后端镜像
```

`git diff --numstat 1fbc794..HEAD`（不含 `.trellis/`）：

```
frontend/src/PlainTextManuscript.tsx      +58  −3     第 1 条 实现
frontend/src/manuscript.test.tsx         +227 −37     第 1 条 测试
frontend/src/manuscript.ts                 +3  −3     第 2 条 根因（落修）
frontend/src/beatRangeDrag.test.tsx      +322         第 2 条 测试（新）
frontend/src/variants/VariantAWrite.tsx    +1  −1     提示文案跟着改口径
backend/tests/conftest.py                  +5  −2     镜像，跟着一起动
backend/tests/test_seed.py                +13         镜像的红（原先不可能红）
```

**状态**：两条都做完了。第 2 条的粒度口径作者已拍板**甲（回车即分段）**
（`ui4-ruling.md`），修已落，`npm run verify` 四步全绿：**24 个文件 / 772 条测试全过**。
后端生产代码一行没动；`backend/tests/` 里只有那条明写着「镜像前端」的切分函数和它的新测试。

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

## 落修（甲 · 回车即分段）

改了五处：

| 文件 | 改动 |
|---|---|
| `frontend/src/manuscript.ts:45` | `separator` 的 `+` → `*`。**根因那一行。** |
| `frontend/src/manuscript.ts:35` | `paragraphs()` 的 `split(/\n\s*\n+/)` → `split(/\n\s*/)` |
| `frontend/src/manuscript.ts:38` | docstring 原文是 "separated by one or more blank logical lines"，甲之下是错的，改成 "separated by a line break. One Enter starts a new one." |
| `backend/tests/conftest.py:49` | 镜像同步：`+` → `*`。没删、没 skip。docstring 里那个过期行号也对齐了。 |
| `frontend/src/variants/VariantAWrite.tsx:1763` | UI 文案，见「裁定要我一并交代的两条 · 二」 |

加了一条测试：`backend/tests/test_seed.py:113`
`test_paragraph_ranges_mirror_splits_on_a_single_newline`。
**为什么要加**：没有它，镜像那处改动**一个红都打不出来**——见变异表 M10。

`beatRangeDrag.test.tsx` 里那条地基测试按裁定第 3 条翻面了：原来断言「四行 = 一段」，
甲之下是「四行 = 四段」。这是口径变了，不是 bug。

第 2 条那两个红转绿了：`beatRangeDrag.test.tsx` 5 条全绿。

### 第 2 条的变异表

四处改动逐个退回，实跑，不是「我认为它会红」：

| 变异 | 结果 | 红在哪 |
|---|---|---|
| **M8** `manuscript.ts:45` 分隔符退回 `+` | 3 failed / 769 passed | `beatRangeDrag.test.tsx:265` `toHaveLength(4)`（报 `expected [ { index: +0, from: +0, to: 23 } ] to have a length of 4 but got 1`）；`:253` `expect(range).not.toBeNull()`（经 `:278`）；`:302` `aria-valuemax !== aria-valuemin` |
| **M9** `manuscript.ts:35` `paragraphs()` 退回 | **772 passed，一条没红** | **打不出红。** 这个函数全仓库**零调用点**——`grep -rnE "[^a-zA-Z.]paragraphs\("` 只有它自己的定义。它是死代码；改它只为两个切分函数别各说各话。**这一条我没有红可以给，如实报。** |
| **M10** `backend/tests/conftest.py:49` 镜像退回 `+` | 1 failed（另加基线那条） | `test_seed.py:120` `assert paragraph_ranges(typed) == [(0, 5), (6, 11), (12, 17), (18, 23)]`，报 `assert [(0, 23)] == [(0, 5), (6, ...17), (18, 23)]` |
| **M11** `VariantAWrite.tsx:1763` 文案退回 | **772 passed，一条没红** | **打不出红。** 全仓库没有测试断言这句提示文案（`grep "按整段吸附"` 只有它自己）。**如实报，没有替它补测试**——本仓库的既有测试不断言这类提示语，为它单开一条会和周围不一致。 |

M10 那条红是**加了新测试才有的**。原来那条 `test_stored_beat_ranges_are_already_paragraph_aligned`
拦不住镜像漂移：种子正文里**一个单独的 `\n` 都没有**，切分规则怎么改它都是绿的。
镜像没有守卫就会悄悄跟前端分家，所以补了一条直接打在 `paragraph_ranges` 上的。

---

## 验证

```
cd frontend && npm run verify        ✅ 四步全绿，exit 0
  api:check  ✅
  typecheck  ✅
  test:run   ✅  24 文件 / 772 测试
  build      ✅  vite build 通过
```

对基线（23 文件 / 760 测试）：`+7` 星标测试、`+5` 拖动测试、`+1` 文件。

后端（不在 `verify` 里，单独跑）：

```
python3 -m pytest tests/test_seed.py     8 passed, 1 failed
python3 -m pytest                        126 passed, 2 failed
```

**那些红全部是基线既有的，不在本批范围。** 拿 `git archive 1fbc794` 解出基线副本
跑了同一遍对照，失败的是同样两条：`test_work_title_rejects_package_name_and_seed_cli_runs`
和 `test_work_title_and_stress_seed_entrypoints`（整文件单跑 `test_seed.py` 时则是
`test_seed_holds_cards_and_unowned_panels_remain_empty`，这套后端测试本身有顺序依赖）。
我对 `backend/` 的改动只有 `tests/conftest.py` 和 `tests/test_seed.py` 两个测试文件，
生产代码一行未改。

---

## 裁定要我一并交代的两条

### 一 · `fixture.ts` 的种子文本：**含义没变**，有实测

裁定里把它列为「含义变了」的一处。我量了，**它没变**：

```
种子 chapter3（fixture.ts 里唯一含真实换行的模板字符串，13 行 / 6 空行）
  旧模型段数: 7
  甲之下段数: 7
  切分完全相同: True
  含单个 \n 的行内换行: 0
```

原因是种子正文**只用空行分段**，没有任何「回车换行但不空行」的写法，所以两套规则
切出来的区间**逐个相同**。`fixture.ts` 一行没改，也不需要改。

（同理 `backend/seed.py`：字面 `\n` 有 0 处。）

### 二 · `VariantAWrite.tsx:1763` 那句文案：**改了**

原文「上下拖动正文中的横向起止控制柄；范围**始终按整段吸附**。」

**它不是错的，是变空了。** 甲之前，「按整段吸附」带真信息：段是空行隔开的块，
可能横跨很多行，所以「你抓不到半段」是个实实在在的约束。甲之后，段就是回车分出来的
那一行，这句话退化成「你抓不到半行」——仍然为真，但作者读到「段」时脑子里那个
「自然段」跟产品里的「段」已经不是一回事了。作者自己报缺陷时说的就是「四**行**」。

改成：「上下拖动正文中的横向起止控制柄；范围按整段吸附，**一次回车就是一段**。」

**为什么是这个改法，而不是把「段」全换成「行」**：这个界面里还有四处用「段落」
（`VariantAWrite.tsx:756`、`:1762`、`:1874`，以及两个句柄的 `aria-label`
「起始段落」「结束段落」）。只改一处会让词汇分家；全改是另一件事，动到无障碍标签，
超出这批范围。就地把「段」定义清楚，既不留错话，也不制造两套词。

**这处改动没有测试守着**（见变异表 M11），是判断，不是被验证的事实。

---

## 阻塞

**没有。** 唯一那条曾经的阻塞——「一次回车算不算一段」——作者已拍板甲，
口径在 `ui4-ruling.md`，本报告按它落的修。

有两件事只报不动，别把它们算进这批：

- **后端两条红是基线既有、不在本批范围。**
  `test_work_title_rejects_package_name_and_seed_cli_runs` 和
  `test_work_title_and_stress_seed_entrypoints`，另加 `test_seed.py` 单跑时的
  `test_seed_holds_cards_and_unowned_panels_remain_empty`。
  把 `1fbc794` 的 `backend/` 整个 checkout 到隔离目录跑过对照：
  base 125 passed / 2 failed / 1 skipped，失败的是同样这两个名字；
  我的分支一模一样。不是本批引入的，我没动它。
- **`paragraphs()`（`manuscript.ts:33`）全仓零调用方。** 它的切分规则我跟着改了
  口径（保持两条规则一致），但变异 M9 证明改回去零条测试变红——因为没人调用它。
  是死代码，删不删是另一件事，超出这批范围。

---

## 下一步

按裁定走评审：**前端评审是 Pi，不是 Claude**。评审员不改代码，findings 回我返修。
**没有合并 `main`。**
