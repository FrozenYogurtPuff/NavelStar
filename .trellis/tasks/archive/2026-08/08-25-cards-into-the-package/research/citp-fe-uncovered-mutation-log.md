# ⑩ 变异验证记录（`citp-fe-uncovered`）· 已撤回

> **这条判定已于 2026-08-28 整条撤回，代码不在仓库里了。**
>
> 作者在屏幕上看见实物后撤的：这条检查假定计划树是严格分解（拆开之后细节全归子节点），
> 而作者的树是父子共同持有——父节点自己也定位正文，持有开场，子节点各自往后接。
> 前提不成立，所以它对着一个完全正常的结构一直响。
>
> **不要照这份记录把它重造一遍。**为什么不该有这条检查，写在
> `frontend/src/model.ts` 的 `subtreeTimeOutsideOwn()` 文档注释里——那是下一个
> 人真会读到的地方。这份记录留着，是因为它记的是一次完整的往返：
> 只改文案 → 摆两个选项 → 选了加检查 → 定死四条语义 → 做出来 → 看见实物后撤回。
> 「只有做出来才知道它是噪音」这件事本身值得留档。
>
> 下面是撤回之前的原始记录，一字未改。

---

分支 `citp-fe-uncovered`。`npm run verify` 四步全绿，**559 → 569**。

作者第三轮 review 的 ⑩ 是一个**新判定**：「本节点包含子节点中未覆盖的时间节点 X」。
文案那半边已经在 `cards-into-the-package` 里合过了，这条线做的是判定本身。

每条新测试都做了一次变异：把它该守的东西改坏、跑、**读报错**，确认红的原因正是它要守的那件事。
过程中有两条测试因为「会被无关改动带红」而被改窄（见「改窄了的两条」一节）。

---

## 实现落点（两处，纯新增，一行都没重构）

| 处 | 改动 |
| --- | --- |
| `model.ts` `timeUncoveredByChildren()` | **新增**。与 `subtreeOutsideOwn` / `subtreeTimeOutsideOwn` 并列，不合并 |
| `variants/VariantA.tsx` `PlanDetails` 的 `hints` | 数组末尾**追加**一条句子，旧的两条一字未动 |

`git diff --stat` = 4 files, **255 insertions(+), 0 deletions**。`session.tsx` / `api/` 一个字没碰。

### 四条语义各自落在哪一行

| 语义 | 落点 |
| --- | --- |
| ① 本节点包含的时间节点 = 各处 `textRef` 经 `timeAt` 解析（含继承） | `const id = timeAt(work, node, ref)` |
| ② 覆盖 = 出现在子节点子树触及的时间点**集合**里（递归） | `covered = new Set(children.flatMap(subtreeOf)…)` + `!covered.has(id)` |
| ③ 叶节点整个豁免 | `if (children.length === 0) return []` |
| ④ 与 `subtreeTimeOutsideOwn` 并存 | 两个函数各自独立，`hints` 里两条句子并列 |

子节点那一边也走 `timeAt`：`n7` 自己一个时间都没写，靠继承坐在「名册被点」上，
它确实是 `n2` 那一刻的分解。只认写死的 id 的话 `n2` 会被误报（见 M4）。

### 文案

> 提示：本节点第 4 处对应正文落在「南市火后」，还没有子节点接手这一刻

名字用「」。**「未覆盖」是实现者的词，「还没有子节点接手」是作者的词**——
函数叫 `timeUncoveredByChildren`，但作者看见的句子里不出现「未覆盖」。

### 这棵 fixture 上它响在哪

| 节点 | 子节点 | 结果 |
| --- | --- | --- |
| `n1` 沈砚入巡夜司（t1） | `n2`（t2），其下 `n7` | **第 1 处「入司夜」没人接手** |
| `n2` 名册第三十七行（t2） | `n7`（无时间，继承 t2） | 静默——`n7` 靠继承坐在「名册被点」上 |
| `n3` 青绫私信（t3） | `n4`（t4） | **第 1 处「青绫抵司」没人接手** |
| `n8` 核心诡计（t5，五处） | 无 | 静默——叶节点豁免（③） |

---

## M1 · 本节点那一边不再走 `timeAt`（丢掉继承）

`const id = timeAt(work, node, ref)` → `const id = ref.timePointId`。

红 3 条：

```
FAIL  timeUncoveredByChildren > names which place, and the moment nobody took over
AssertionError: expected [] to deeply equal [ [ 1, '入司夜' ] ]
```

第 1 处不带自己的时间，继承节点级的「入司夜」；丢掉继承这一处就整个不见了。
另外两条是整棵 fixture 的钉子（`names the node and the moment…`）和 UI 那条——
`n3` 那一处在 fixture 里也是继承来的，所以它们跟着红，**这两条红在自己的断言上**。

**守住了**：① 里那个「含继承」。

## M2 · 集合成员换成跨度包含

`!covered.has(id)` 换成「落在子树最早—最晚之间」。

```
FAIL  timeUncoveredByChildren > does not call a moment taken over just because the breakdown spans across it
AssertionError: expected [] to deeply equal [ [ 1, '名册被点' ] ]
```

子树从「三年前」跨到「结案前夜」，「名册被点」就在中间——但一个子节点都没站上去。
只红这一条。

**守住了**：② 判的是集合成员，不是跨度。

## M3 · 只看直接子节点，不再递归

`children.flatMap((child) => subtreeOf(work, child))` → `children`。

```
FAIL  timeUncoveredByChildren > lets a grandchild take the moment over, not just a direct child
AssertionError: expected [ { place: 1, timePointId: 't4' } ] to deeply equal []
```

孙节点站在「南市火后」，中间那层站在「名册被点」；不递归的话这一刻就没人接手了。
只红这一条。

**守住了**：② 里那个「递归」。

## M4 · 子节点那一边不再走 `timeAt`

`...item.textRefs.map((ref) => timeAt(work, item, ref))` → `...item.textRefs.map((ref) => ref.timePointId)`。

```
FAIL  timeUncoveredByChildren > counts a child that inherits the moment instead of naming one
AssertionError: expected [ { place: 1, timePointId: 't2' } ] to deeply equal []
```

整棵 fixture 那条钉子同时红，报错里直接看见多出来的那一行：

```
+     "名册第三十七行",
+     1,
+     "名册被点",
```

这正是作者会看见的噪音：`n7` 明明就在「名册被点」上，只是没写死。

**守住了**：覆盖判定这一边也含继承。

## M5 · 删掉叶节点豁免

删 `if (children.length === 0) return []`。

红 5 条，两条最要紧：

```
FAIL  timeUncoveredByChildren > stays quiet on a leaf, however many moments its places land on
AssertionError: expected [ …(5) ] to deeply equal []

FAIL  VariantA > says nothing about children on a node the author left whole
→ Found multiple elements with the text: /还没有子节点接手这一刻/
```

`n8` 五处各落一刻，一下报五条。整棵 fixture 那条从 2 行变 10 行。
**已有的那条测试**（`blames the node's own place when it has no child to blame`，
断言 `n8` 面板上不出现「子节点」）也红了——我这句里带「子节点」，
豁免一没就会漏到叶节点上去。

**守住了**：③ 叶节点整个豁免。

## M6 · 整个不判覆盖，每处都报

`!covered.has(id)` → `!covered.has("<一个永不出现的 id>")`。

```
FAIL  timeUncoveredByChildren > names the node and the moment, and fires nowhere else in the fixture
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]
```

红 4 条，全部红在「这一刻**是**被接手了，所以该静默」那半边断言上——
M1 的第 2 处、M3 的空断言、M4 的 `n2`。

**守住了**：报的是「没被接手的」，不是「全部」。

## M7 · 借用 `subtreeTimeOutsideOwn` 的前提，把两条判定并成一条

在函数开头加 `if (!node.timePointId) return []`。

```
FAIL  timeUncoveredByChildren > neither subsumes subtreeTimeOutsideOwn nor is subsumed by it
AssertionError: expected [] to deeply equal [ [ 1, '南市火后' ] ]
```

节点没声明节点级对应时间时，旧的整个不问，新的照样要问「南市火后谁接手」。
只红这一条。

**守住了**：④ 两者并存——谁都盖不住谁。

## M8a · 「第 N 处」从 1 起改成从 0 起

`place: index + 1` → `place: index`。

```
AssertionError: expected [ [ +0, '入司夜' ] ] to deeply equal [ [ 1, '入司夜' ] ]

FAIL  VariantA > names the place and the moment no child has taken over yet
→ Unable to find an element with the text: 提示：本节点第 1 处对应正文落在「青绫抵司」，还没有子节点接手这一刻
```

红的 6 条全部断言了「第 N 处」，红得都在点上。

**守住了**：序号是作者面板上那个「第 N 处」，不是数组下标。

## M8b · 面板上换成实现者的词

`，还没有子节点接手这一刻` → `，子节点中未覆盖`。

```
FAIL  VariantA > names the place and the moment no child has taken over yet
→ Unable to find an element with the text: …还没有子节点接手这一刻
```

只红这一条。注意这条变异会让叶节点那条负向测试（`/还没有子节点接手这一刻/` 查不到）
**变成空断言照样绿**——所以措辞必须由 M8b 这条正向测试钉住，两条是一对。

**守住了**：面向作者的句子用作者的词。

## M11 · 名字的括号从「」换成〈〉

```
FAIL  VariantA > names the place and the moment no child has taken over yet
→ Unable to find an element with the text: …落在「青绫抵司」…
```

只红这一条。

**守住了**：仓库通篇用「」。

## M10 · 删掉「排不进故事顺序就不报」

删 `&& timeOrder(work).rankOf.has(id)`。

```
FAIL  timeUncoveredByChildren > skips a place whose time cannot be placed in story order at all
AssertionError: expected [ [ 1, '未知时点' ], [ 2, '未知时点' ], …(1) ] to deeply equal [ [ 3, '南市火后' ] ]
```

时间文件夹 id 和已删掉的 id 都排不进故事顺序，它们不是「一刻」，没有「谁接手」可谈；
报出来作者只会看见「落在「未知时点」」。旧的 `subtreeTimeOutsideOwn` 滤在同一处。
只红这一条。

**守住了**：这一条本来没测试，是变异过程中补出来的。

## M12 · 新判定整个没接线

`...timeUncoveredByChildren(currentWork, node.id).map(` → `...[].map(`。

```
FAIL  VariantA > names the place and the moment no child has taken over yet
→ Unable to find an element with the text: 提示：本节点第 1 处对应正文落在「青绫抵司」，还没有子节点接手这一刻
```

只红这一条。叶节点那条负向测试在这里**是绿的**——负向测试在功能整个消失时必然绿，
它的红由 M5 验（豁免一删就 `Found multiple elements`）。

**守住了**：UI 上真的接了新判定，不是只写了函数。

---

## 改窄了的两条（「红了但红错了地方」）

### 1. `does not call a moment taken over just because the breakdown spans across it`

第一版里父节点那一处写成 `ref("p1", "c2")`——不带时间，靠继承拿到「名册被点」。
跑 M1（丢掉继承）时它跟着红了：**它的标题说的是「集合 vs 跨度」，红的原因却是「继承没了」**。
改成 `ref("p1", "c2", "c2", "t2")` 把时间写死，继承这件事交回给 M1 那条测试。
改窄后重跑 M1，只红 3 条（M1 自己 + 整棵 fixture 的钉子 + UI），这一条绿。

### 2. `lets a grandchild take the moment over, not just a direct child`

同样先修掉继承（`ref("p1","c6")` → `ref("p1","c6","c6","t4")`）。
但改完跑 M2（跨度包含）它**还是**红——第二条断言原本把孙节点挪到「结案前夜」，
于是「名册被点..结案前夜」这个跨度把「南市火后」包进去了，跨度实现照样静默。
这条测试守的是「递归」，不该被「集合换成跨度」带红。
把孙节点改挪到「三年前」（跨度「三年前..名册被点」不含「南市火后」），跨度实现在这里也会报，
于是它只对递归敏感。改窄后重跑 M2，只红 M2 自己那一条。

两条都是「红了，但红的理由不是它标题上写的那件事」——和上一条线（`citp-fe-window`）
判出的那两条同一类问题。

---

## 新测试清单（10 条）

`model.test.ts` — `describe("timeUncoveredByChildren")`，8 条：

| 测试 | 守 | 变异 |
| --- | --- | --- |
| names which place, and the moment nobody took over | ① 含继承 + 序号 | M1 / M8a |
| does not call a moment taken over just because the breakdown spans across it | ② 集合 ≠ 跨度 | M2 |
| lets a grandchild take the moment over, not just a direct child | ② 递归 | M3 |
| counts a child that inherits the moment instead of naming one | 覆盖那边也含继承 | M4 |
| stays quiet on a leaf, however many moments its places land on | ③ 叶节点豁免（`n8`） | M5 |
| skips a place whose time cannot be placed in story order at all | 排不进故事顺序不算一刻 | M10 |
| names the node and the moment, and fires nowhere else in the fixture | 整棵 fixture 的钉子 | M4 / M5 / M6 |
| neither subsumes subtreeTimeOutsideOwn nor is subsumed by it | ④ 并存 | M7 |

`variants/VariantA.test.tsx`，2 条：

| 测试 | 守 | 变异 |
| --- | --- | --- |
| names the place and the moment no child has taken over yet | 文案 + 节点名 + 时间节点名 | M8a / M8b / M11 / M12 |
| says nothing about children on a node the author left whole | ③ 叶节点在面板上也不响（`n8`） | M5 |

两条 UI 测试都断言到**具体的节点名与时间节点名**：选中「青绫私信」，
断言整句 `提示：本节点第 1 处对应正文落在「青绫抵司」，还没有子节点接手这一刻`——
名字拼错、序号错、括号换掉、措辞换掉，四种都红。
