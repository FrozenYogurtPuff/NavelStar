# R4 第 5 条 · 三处遗留箭头收口

用刚落地的 `<Chevron>` 收掉这三处。**`▼`/`►`（`<Caret>` 那族）仍然一个字都不要动。**

## 三处

| 位置 | 现在 | 有没有开合态 | 改成 |
| --- | --- | --- | --- |
| `VersionDiff.tsx:44` | `{open ? "▾" : "▸"}` | **有**（`useState(true)`，默认展开） | `<Chevron open={open} …/>` |
| `VariantAWrite.tsx:441` | `⌄` | **有**（`aria-expanded={open}`，弹层锚在它上面） | `<Chevron open={open} …/>` |
| `VariantAWrite.tsx:554` | `⌵` | 无 | `<Chevron …/>`（常态朝下） |

`className` 沿用各处原有的颜色（`text-[#a79b8d]` 等），不要改配色。

## ⚠ `VersionDiff.tsx:44` 有一个**方向会翻过来**，这是有意的

两种惯例本来就是相反的：

| | 收起 | 展开 |
| --- | --- | --- |
| 三角（树） | `▸` 朝右 | `▾` **朝下** |
| chevron（横栏） | `⌄` 朝下 | `⌃` **朝上** |

所以 `VersionDiff` 换成 `<Chevron open={open}/>` 之后，**展开态从「朝下」变成「朝上」**。

**这是对的，照做**：它和「计划检查」是同一种控件（整条横栏，点开在下方展开内容），
而「计划检查」刚被作者 review 过。两条同形状的横栏在展开时指向相反，
正是这次收口要消灭的那种不一致。

我已经把这一处单独报给 CONTROL 让作者过目——**你按上表实现，不要自己改方向**。

## ⚠ 别把默认态碰掉

`VersionDiff.tsx:25` 是 `useState(true)`——**默认展开是作者上一轮定的行为**。
只换符号，不要动这个初值。

## 测试

1. `VersionDiff` **默认展开**仍然成立（这条是防退化，作者上一轮的行为）
2. 三处都渲染 `<svg>` 而不是字符；断言这三个文件的 DOM 文本**不含** `▸`/`▾`/`⌄`/`⌵`
3. `VersionDiff` 展开态那个 svg 带 `rotate-180`，收起态不带

**照旧问一句「这条会不会靠缺席就通过」**——「不含某字符」这种断言，
把组件改成 `return null` 也能满足它，所以同一条测试里要有 svg 的**存在性**断言兜住。
（你上一条自己发现的正是这个，这次直接带上。）

## 手续

- 就地改，分支 `citp-fe-overflow`，不新开、不自增 `w`
- **`<Caret>` 的 9 个调用点、`ui.tsx` 里的 `CARET_OPEN`/`CARET_CLOSED` 一个字不要动**
- 交活前 `npm run verify` 四步，用 `orca orchestration send --type status`
